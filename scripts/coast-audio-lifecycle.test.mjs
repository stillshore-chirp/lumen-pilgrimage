import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { after, test } from 'node:test';

// Test the real lifecycle with CPU-only contexts. Graph/assets are separate seams;
// no renderer, OS audio service, network request or audio signal is produced.
const sourceRoot = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const internal = context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.\w+$/.test(specifier);
    return nextResolve(internal ? `${specifier}.ts` : specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!url.startsWith(sourceRoot) || !url.endsWith('.ts')) return result;
    return { ...result, format: 'module', source: stripTypeScriptTypes(String(result.source)
      .replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) };
  },
});
const { CoastAudio } = await import('../src/coast/CoastAudio.ts');
hooks.deregister();
const originalContext = globalThis.AudioContext;
after(() => {
  if (originalContext === undefined) delete globalThis.AudioContext;
  else globalThis.AudioContext = originalContext;
});

function deferred() {
  let resolve, reject;
  const promise = new Promise((pass, fail) => { resolve = pass; reject = fail; });
  return { promise, resolve, reject };
}

function fixture(options = {}) {
  const contexts = [], events = [];
  const loads = deferred();
  let gesture = false, failConstruction = options.failConstruction ?? false;
  globalThis.AudioContext = class {
    state = options.initialState ?? 'suspended';
    resumeGate = deferred();
    suspendGate = deferred();
    closeCount = 0;
    failResume = false;
    failSuspend = false;
    constructor() {
      events.push('construct');
      if (failConstruction) { failConstruction = false; throw new Error('fixture construction failed'); }
      contexts.push(this);
    }
    resume() {
      events.push({ kind: 'resume', gesture });
      if (this.failResume === 'throw') throw new Error('fixture resume failed');
      if (this.failResume) return Promise.reject(new Error('fixture resume failed'));
      if (options.holdResume) return this.resumeGate.promise.then(() => { this.state = 'running'; });
      this.state = 'running';
      return Promise.resolve();
    }
    suspend() {
      events.push('suspend');
      if (this.failSuspend === 'throw' || options.throwSuspend) throw new Error('fixture suspend failed');
      this.state = 'suspended';
      return options.holdSuspend ? this.suspendGate.promise : Promise.resolve();
    }
    close() { ++this.closeCount; this.state = 'closed'; events.push('close'); return Promise.resolve(); }
  };
  const audio = new CoastAudio();
  let graphs = 0, layers = 0, disconnected = 0;
  audio.ensureGraph = () => {
    if (audio.master) return;
    ++graphs; events.push('graph'); audio.master = {};
    audio.graphNodes.push({ disconnect() { ++disconnected; } });
  };
  audio.loadAsset = () => loads.promise;
  audio.beginLayers = () => { ++layers; events.push('layers'); };
  return { audio, contexts, events, loads,
    get graphs() { return graphs; }, get layers() { return layers; }, get disconnected() { return disconnected; },
    action() { gesture = true; try { return audio.start(); } finally { gesture = false; } },
  };
}

test('preparation retains one suspended context without resume, graph, assets or playback', async () => {
  const f = fixture();
  const first = f.audio.prepare(), second = f.audio.prepare();
  assert.equal(first, second);
  assert.equal(f.contexts.length, 1); assert.equal(f.audio.isRunning(), false);
  await first; await f.audio.prepare();
  assert.deepEqual(f.events, ['construct']); assert.equal(f.graphs, 0); assert.equal(f.layers, 0);
  f.audio.dispose(); assert.equal(f.contexts[0].closeCount, 1);
});

test('autoplay-permitted preparation suspends and shares readiness while leaving audio off', async () => {
  const f = fixture({ initialState: 'running', holdSuspend: true });
  const pending = f.audio.prepare();
  assert.equal(f.audio.prepare(), pending); assert.deepEqual(f.events, ['construct', 'suspend']);
  assert.equal(f.audio.isRunning(), false);
  f.contexts[0].suspendGate.resolve(); await pending;
  assert.equal(f.contexts[0].state, 'suspended'); f.audio.dispose();
});

test('prepared start calls resume in the action and resolves only after graph/assets/layers', async () => {
  const f = fixture(); await f.audio.prepare();
  const pending = f.action();
  assert.deepEqual(f.events.at(-1), { kind: 'resume', gesture: true });
  assert.equal(f.graphs, 0); assert.equal(f.audio.isRunning(), false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.graphs, 1); assert.equal(f.layers, 0); assert.equal(f.audio.isRunning(), false);
  f.loads.resolve({}); await pending;
  assert.equal(f.layers, 1); assert.equal(f.audio.isRunning(), true);
  const before = f.events.length; await f.audio.prepare();
  assert.equal(f.events.length, before, 'preparation must not suspend active playback');
  f.audio.dispose();
});

test('a start during preparation resumes synchronously and shares one graph with duplicate starts', async () => {
  const f = fixture({ initialState: 'running', holdSuspend: true, holdResume: true });
  const preparation = f.audio.prepare();
  const first = f.action(), second = f.action();
  assert.equal(first, second);
  assert.equal(f.events.filter(e => e?.kind === 'resume' && e.gesture).length, 2);
  assert.equal(f.contexts.length, 1); assert.equal(f.audio.isRunning(), false);
  f.contexts[0].suspendGate.resolve(); f.contexts[0].resumeGate.resolve(); f.loads.resolve({});
  await preparation; await first;
  assert.equal(f.graphs, 1); assert.equal(f.layers, 1); assert.equal(f.audio.isRunning(), true);
  f.audio.dispose();
});

test('context preparation does not wait for a restored start blocked on a gesture or assets', async () => {
  const f = fixture({ holdResume: true });
  const start = f.audio.start();
  await f.audio.prepare();
  assert.equal(f.audio.isRunning(), false); assert.equal(f.layers, 0);
  assert.equal(f.contexts.length, 1);
  f.audio.dispose(); await assert.rejects(start); f.loads.resolve({});
});

test('a rejected warmup suspension releases its context and supports a later preparation', async () => {
  const f = fixture({ initialState: 'running', holdSuspend: true });
  const failed = f.audio.prepare(); f.contexts[0].suspendGate.reject(new Error('fixture suspension failed'));
  await assert.rejects(failed); assert.equal(f.contexts[0].closeCount, 1);
  const retry = f.audio.prepare(); f.contexts[1].suspendGate.resolve(); await retry;
  assert.equal(f.contexts.length, 2); assert.equal(f.audio.isRunning(), false); f.audio.dispose();
});

test('construction and synchronous suspension exceptions are recoverable without an idle running context', async () => {
  const failed = fixture({ failConstruction: true });
  await assert.rejects(failed.audio.prepare()); await failed.audio.prepare();
  assert.equal(failed.contexts.length, 1); failed.audio.dispose();
  const suspended = fixture({ initialState: 'running', throwSuspend: true });
  await assert.rejects(suspended.audio.prepare());
  assert.equal(suspended.contexts[0].closeCount, 1); assert.equal(suspended.audio.isRunning(), false);
  suspended.audio.dispose(); assert.equal(suspended.contexts[0].closeCount, 1);
});

test('preparation failure superseded by a user start does not retire the active context', async () => {
  const f = fixture({ initialState: 'running', holdSuspend: true });
  const preparation = f.audio.prepare(); const start = f.action();
  f.contexts[0].suspendGate.reject(new Error('fixture suspension failed')); f.loads.resolve({});
  await assert.rejects(preparation); await start;
  assert.equal(f.contexts[0].closeCount, 0); assert.equal(f.audio.isRunning(), true); f.audio.dispose();
});

test('resume failure retires an incomplete start and retry creates one clean context', async () => {
  const f = fixture(); await f.audio.prepare(); f.contexts[0].failResume = true;
  await assert.rejects(f.action()); assert.equal(f.contexts[0].closeCount, 1); assert.equal(f.audio.isRunning(), false);
  f.loads.resolve({}); await f.action();
  assert.equal(f.contexts.length, 2); assert.equal(f.layers, 1); assert.equal(f.audio.isRunning(), true); f.audio.dispose();
});

test('a synchronous resume exception closes an unused context and does not poison retry', async () => {
  const f = fixture(); await f.audio.prepare(); f.contexts[0].failResume = 'throw';
  await assert.rejects(f.action()); assert.equal(f.contexts[0].closeCount, 1);
  f.loads.resolve({}); await f.action();
  assert.equal(f.audio.isRunning(), true); assert.equal(f.contexts.length, 2); f.audio.dispose();
});

test('a duplicate gesture resume failure rejects the shared start without starting layers', async () => {
  const f = fixture({ holdResume: true }); await f.audio.prepare();
  const first = f.action(); f.contexts[0].failResume = true;
  assert.equal(f.action(), first); f.loads.resolve({});
  await assert.rejects(first); assert.equal(f.layers, 0); assert.equal(f.contexts[0].closeCount, 1); f.audio.dispose();
});

test('asset failure releases a partial graph and the following action can recover', async () => {
  const f = fixture(); await f.audio.prepare();
  const first = f.action(); f.loads.reject(new Error('fixture asset failed'));
  await assert.rejects(first); assert.equal(f.contexts[0].closeCount, 1); assert.equal(f.disconnected, 1);
  f.audio.loadAsset = async () => ({}); await f.action();
  assert.equal(f.layers, 1); assert.equal(f.audio.isRunning(), true); f.audio.dispose();
});

test('an externally closed context is recreated and old completion cannot clear a new start', async () => {
  const f = fixture(); await f.audio.prepare();
  const old = f.action(); await new Promise(resolve => setImmediate(resolve));
  f.audio.lastBirdPhrase.set('old-context', 120);
  f.audio.nextPropagationUpdate = 120; f.audio.nextShoreSelection = 120;
  f.contexts[0].state = 'closed';
  const nextLoads = deferred(); f.audio.loadAsset = () => nextLoads.promise;
  const next = f.action(); f.loads.resolve({}); await assert.rejects(old);
  assert.equal(f.audio.pendingStart, next); assert.equal(f.contexts.length, 2);
  assert.equal(f.audio.lastBirdPhrase.size, 0);
  assert.equal(f.audio.nextPropagationUpdate, 0); assert.equal(f.audio.nextShoreSelection, 0);
  nextLoads.resolve({}); await next;
  assert.equal(f.layers, 1); assert.equal(f.audio.isRunning(), true); f.audio.dispose();
});

test('dispose during preparation closes once and late readiness cannot restore state', async () => {
  const f = fixture({ initialState: 'running', holdSuspend: true });
  const pending = f.audio.prepare(); f.audio.dispose(); f.audio.dispose();
  assert.equal(f.contexts[0].closeCount, 1); f.contexts[0].suspendGate.resolve();
  await assert.rejects(pending); await assert.rejects(f.audio.prepare()); await assert.rejects(f.action());
  assert.equal(f.graphs, 0); assert.equal(f.layers, 0); assert.equal(f.audio.isRunning(), false);
});

test('dispose rejects a start awaiting resume without waiting for a native resume promise', async () => {
  const f = fixture({ holdResume: true }); await f.audio.prepare();
  const pending = f.action(); f.audio.dispose();
  await assert.rejects(pending); f.loads.resolve({}); f.contexts[0].resumeGate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.layers, 0); assert.equal(f.contexts[0].closeCount, 1); assert.equal(f.audio.isRunning(), false);
});
