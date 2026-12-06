import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { state, reset } from './fixtures/coast-world-build-parts.mjs';

const sourceRoot = new URL('../src/coast/', import.meta.url).href;
const worldURL = new URL('../src/coast/CoastWorld.ts', import.meta.url).href;
const fixtureURL = new URL('./fixtures/coast-world-build-parts.mjs', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === worldURL && (specifier.startsWith('./world/') || specifier === './terrain'))
      return { url: fixtureURL, shortCircuit: true };
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    return url.startsWith(sourceRoot) ? { ...result, format: 'module', source: stripTypeScriptTypes(String(result.source), { mode: 'transform' }) } : result;
  },
});
const { CoastWorld } = await import(worldURL);
const { disposeSceneDrawables } = await import('../src/coast/disposeSceneDrawables.ts');
hooks.deregister();

function scheduling(action) {
  const clock = Object.getOwnPropertyDescriptor(globalThis, 'performance'), scheduler = Object.getOwnPropertyDescriptor(globalThis, 'scheduler');
  let tick = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => ++tick * 3 } });
  Object.defineProperty(globalThis, 'scheduler', { configurable: true, value: { yield: action } });
  return () => {
    Object.defineProperty(globalThis, 'performance', clock);
    if (scheduler) Object.defineProperty(globalThis, 'scheduler', scheduler); else delete globalThis.scheduler;
  };
}
function allDisposed() { for (const row of state.owned) assert.equal(row.disposals, 1, row.name); }

test('world synchronous and cooperative assembly preserve component and scene order', async () => {
  reset(); const sync = new CoastWorld(), expectedEvents = [...state.events], expectedScene = sync.scene.children.map(value => value.name);
  sync.dispose(); disposeSceneDrawables(sync.scene); allDisposed();
  reset(); let turns = 0; const restore = scheduling(async () => { turns++; });
  let asyncWorld;
  try {
    asyncWorld = await CoastWorld.create(); assert.ok(turns > 5);
    assert.deepEqual(state.events, expectedEvents); assert.deepEqual(asyncWorld.scene.children.map(value => value.name), expectedScene);
    assert.equal(state.sceneryRequests, 1);
  } finally { asyncWorld?.dispose(); if (asyncWorld) disposeSceneDrawables(asyncWorld.scene); restore(); }
  allDisposed();
});

test('abort at a terrain checkpoint publishes no world and releases all partial owners once', async () => {
  reset(); const controller = new AbortController(); let published = false;
  const restore = scheduling(() => { controller.abort(); return new Promise(() => {}); });
  try {
    await assert.rejects(CoastWorld.create({ signal: controller.signal }).then(value => { published = true; return value; }), { name: 'AbortError' });
    assert.equal(published, false); assert.equal(state.sceneryRequests, 0); allDisposed();
  } finally { restore(); }
});

test('abort inside vegetation releases its partial geometry and the completed unpublished terrain', async () => {
  reset(); const controller = new AbortController();
  const restore = scheduling(async () => { if (state.events.includes('vegetation')) controller.abort(); });
  try {
    await assert.rejects(CoastWorld.create({ signal: controller.signal }), { name: 'AbortError' });
    assert.ok(state.events.includes('ocean')); assert.equal(state.sceneryRequests, 0); allDisposed();
  } finally { restore(); }
});

test('failure after unattached components releases scene and orphan roots together', () => {
  reset(); state.fail = 'flowers';
  assert.throws(() => new CoastWorld(), /Synthetic component failure/);
  assert.equal(state.sceneryRequests, 0); allDisposed();
});

test('already-aborted factory allocates no candidate resources', async () => {
  reset(); const controller = new AbortController(); controller.abort();
  await assert.rejects(CoastWorld.create({ signal: controller.signal }), { name: 'AbortError' });
  assert.equal(state.owned.length, 0);
});
