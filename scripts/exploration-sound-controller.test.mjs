import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(internal ? `${specifier}.ts` : specifier, context);
} });
const { createExplorationSoundController, describeExplorationSoundOperations } = await import('../src/coast/ExplorationSoundController.ts');
const { DEFAULT_EXPLORATION_MIX } = await import('../src/coast/explorationSound.ts');
hooks.deregister();

function fixture(initial = {}) {
  let stored = { ...DEFAULT_EXPLORATION_MIX, environmentOn: null, footstepsOn: null, ...initial };
  let running = false;
  let complete, reject;
  const request = new Promise((resolve, fail) => { complete = () => { running = true; resolve(); }; reject = fail; });
  const writes = [], masters = [], mixes = [];
  let starts = 0, beforeStart = () => {};
  const controller = createExplorationSoundController({ worldId: 'cinema',
    audio: { start() { beforeStart(); starts++; return request; }, isRunning: () => running, setMix(mix) { mixes.push(mix); } },
    onMasterVolume: gain => masters.push(gain),
    storage: { read: () => stored, write: next => { stored = next; writes.push(next); } },
  });
  return { controller, request, complete, reject, mixes, writes, masters,
    get starts() { return starts; }, setStored(next) { stored = { ...stored, ...next }; },
    beforeStart(callback) { beforeStart = callback; }, suspend() { running = false; },
  };
}

test('sound intent is independent, publishes pending before synchronous start, and stays off after late completion', async () => {
  const f = fixture(), c = f.controller;
  assert.equal(f.starts, 0);
  assert.equal(c.read().environmentConfigured, false);
  assert.equal(c.read().footstepsConfigured, false);
  assert.equal(c.read().environmentOn, false);
  assert.equal(c.read().footstepsOn, false);
  f.beforeStart(() => assert.equal(c.read().pending, true, 'publish the request before a potentially expensive start'));
  c.toggleEnvironment();
  assert.equal(f.starts, 1);
  assert.equal(c.read().environmentOn, true);
  assert.equal(c.read().footstepsOn, true);
  c.toggleEnvironment();
  assert.equal(c.read().environmentOn, false);
  assert.equal(c.read().footstepsOn, true, 'explicit independent footsteps survive environment off');
  c.toggleFootsteps();
  assert.equal(c.read().resumeNeeded, false);
  f.complete(); await f.request; await Promise.resolve();
  assert.equal(c.read().environmentOn, false);
  assert.equal(c.read().footstepsOn, false);
  assert.equal(c.read().status, '');
  assert.equal(f.mixes.at(-1).environmentOn, false);
  assert.equal(f.mixes.at(-1).footstepsOn, false);
  c.dispose();
});

test('restore uses stored mix/master without resetting schema or starting during read, and refresh notices suspension', async () => {
  const f = fixture({ environmentOn: true, footstepsOn: false }), c = f.controller;
  for (let i = 0; i < 3; i++) c.read();
  assert.equal(f.starts, 0); assert.equal(f.writes.length, 0);
  const initialMixCount = f.mixes.length;
  c.refreshStored();
  assert.equal(f.mixes.length, initialMixCount, 'unchanged page-cache restoration does not retarget the active graph');
  const pending = c.resume('restore');
  assert.equal(f.starts, 1); assert.equal(c.read().status, '');
  f.complete(); await pending; await Promise.resolve();
  assert.equal(c.read().running, true);
  f.setStored({ master: 2.5, environmentOn: false, footstepsOn: true,
    levels: { ...DEFAULT_EXPLORATION_MIX.levels, footsteps: .3 } });
  c.refreshStored();
  assert.deepEqual(f.masters, [2.5]);
  assert.equal(c.read().master, 2.5);
  assert.equal(c.read().channels.find(x => x.kind === 'footsteps').gain, .3);
  assert.equal(c.read().environmentOn, false); assert.equal(c.read().footstepsOn, true);
  assert.equal(f.writes.length, 0);
  let notifications = 0; const off = c.subscribe(() => notifications++);
  c.refreshRuntime(); const old = notifications;
  c.refreshRuntime(); assert.equal(notifications, old);
  f.suspend(); c.refreshRuntime(); assert.equal(c.read().resumeNeeded, true);
  assert.equal(notifications, old + 1);
  off(); c.dispose();
});

test('retry re-enters start in the current gesture while sharing completion and reports only a current failure', async () => {
  const f = fixture({ environmentOn: true, footstepsOn: false }), c = f.controller;
  const first = c.resume('restore');
  const second = c.resume();
  assert.equal(first, second); assert.equal(f.starts, 2);
  assert.equal(c.read().pending, true);
  assert.equal(c.read().status, '音声を準備しています。');
  f.reject(new Error('private fixture error'));
  await assert.rejects(first); await Promise.resolve();
  assert.equal(c.read().pending, false);
  assert.match(c.read().status, /音声を再開/);
  assert.equal(JSON.stringify(c.read()).includes('private fixture error'), false);
  c.toggleEnvironment();
  assert.equal(c.read().resumeNeeded, false); assert.equal(c.read().status, '');
  c.dispose();
});

test('preview only enables unconfigured environment and gain mutations retain every other channel', async () => {
  const f = fixture(), c = f.controller;
  c.setMaster(3); c.setLevel('preview', .25);
  for (const invalid of [-1, NaN, Infinity, 3.01]) c.setMaster(invalid);
  for (const invalid of [-1, NaN, Infinity, 1.01]) c.setLevel('preview', invalid);
  c.setLevel('traffic', .1); // Not a cinema channel.
  assert.equal(c.read().master, 3); assert.deepEqual(f.masters, [3]);
  assert.equal(c.read().channels.find(x => x.kind === 'preview').gain, .25);
  assert.equal(f.mixes.at(-1).levels.traffic, 1);
  const pending = c.startForPreview();
  assert.equal(c.read().environmentOn, true); assert.equal(c.read().footstepsOn, true);
  f.complete(); await pending;
  c.dispose();
  const off = fixture({ environmentOn: false, footstepsOn: false });
  await off.controller.startForPreview();
  assert.equal(off.starts, 0); assert.equal(off.controller.read().environmentOn, false);
  off.controller.dispose();
});

test('retirement releases subscribers and prevents late effects without destroying world-owned audio', async () => {
  const f = fixture({ environmentOn: true, footstepsOn: false }), c = f.controller;
  let observed = 0; c.subscribe(() => observed++);
  const pending = c.resume();
  c.dispose(); c.dispose();
  const before = { observed, mixes: f.mixes.length, writes: f.writes.length, starts: f.starts };
  c.toggleEnvironment(); c.toggleFootsteps(); c.setMaster(2); c.setLevel('wind', .2); c.refreshStored(); c.refreshRuntime();
  f.complete(); await pending; await Promise.resolve();
  assert.deepEqual({ observed, mixes: f.mixes.length, writes: f.writes.length, starts: f.starts }, before);
});

test('sound catalogs enumerate real world channels without calling a controller or leaking values', () => {
  const union = new Map();
  for (const world of ['coast','overlook','residence','cinema','atrium','lake','sidereal','kasumi']) {
    for (const descriptor of describeExplorationSoundOperations(world)) {
      assert.ok(descriptor.source.startsWith('src/coast/ExplorationSoundController.ts#'));
      assert.equal(descriptor.invokes, true);
      for (const forbidden of ['value','status','read','invoke','availability','label']) assert.equal(forbidden in descriptor, false);
      assert.deepEqual(descriptor.featureBindings, descriptor.id.endsWith('.music') || descriptor.id.endsWith('.koto') ? [] : [{ featureId: descriptor.id }]);
      union.set(descriptor.id, descriptor);
    }
  }
  assert.equal(union.size, 17);
  assert.equal(union.get('settings.sound.level.crowd').kind, 'range');
});
