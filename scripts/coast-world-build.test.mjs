import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { Group, Mesh, MeshDepthMaterial, MeshStandardMaterial, PerspectiveCamera, ShaderMaterial, Texture } from 'three';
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
  const restore = scheduling(() => {
    if (state.events.includes('terrain')) { controller.abort(); return new Promise(() => {}); }
    return Promise.resolve();
  });
  try {
    await assert.rejects(CoastWorld.create({ signal: controller.signal }).then(value => { published = true; return value; }), { name: 'AbortError' });
    assert.equal(published, false); assert.equal(state.sceneryRequests, 0); allDisposed();
  } finally { restore(); }
});

test('abort before atmosphere completion never constructs birds or a public scene', async () => {
  reset(); const controller = new AbortController();
  const restore = scheduling(async () => { controller.abort(); });
  try {
    await assert.rejects(CoastWorld.create({ signal: controller.signal }), { name: 'AbortError' });
    assert.deepEqual(state.events, ['atmosphere']); assert.equal(state.sceneryRequests, 0); allDisposed();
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

test('abort at the waterfall checkpoint releases all completed parts before lighting or scenery starts', async () => {
  reset(); const controller = new AbortController();
  const restore = scheduling(async () => { if (state.events.includes('falls')) controller.abort(); });
  try {
    await assert.rejects(CoastWorld.create({ signal: controller.signal }), { name: 'AbortError' });
    assert.ok(state.events.includes('falls')); assert.ok(!state.events.includes('lighting'));
    assert.equal(state.sceneryRequests, 0); allDisposed();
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

test('texture candidates include closed terrain, selected LOD and shadow maps without exposing other hidden levels', () => {
  reset(); const world = new CoastWorld(), camera = new PerspectiveCamera();
  const visible = new Texture(), selectedMap = new Texture(), hiddenMap = new Texture(), depth = new Texture(), shader = new Texture(), bark = new Texture();
  const selected = new Group(), hidden = new Group(), selectedMaterial = new MeshStandardMaterial({ map: selectedMap });
  const caster = new Mesh(undefined, selectedMaterial); caster.castShadow = true; caster.customDepthMaterial = new MeshDepthMaterial({ alphaMap: depth });
  selected.add(caster); selected.visible = hidden.visible = false; hidden.add(new Mesh(undefined, new MeshStandardMaterial({ map: hiddenMap })));
  world.vegetation.add(selected, hidden);
  world.vegetation.texturePreparationLevels = () => [selected];
  world.vegetation.preparationTexturesFor = material => material === selectedMaterial ? [bark] : [];
  world.scene.add(new Mesh(undefined, new MeshStandardMaterial({ map: visible })), new Mesh(undefined, new ShaderMaterial({ uniforms: { ownMap: { value: shader } } })));
  try {
    const candidates = world.texturePreparationCandidates(camera);
    for (const texture of [...world.terrain.preparationTextures, visible, selectedMap, depth, shader, bark]) assert.ok(candidates.includes(texture));
    assert.equal(candidates.includes(hiddenMap), false); assert.equal(selected.visible, false); assert.equal(hidden.visible, false);
    assert.equal(new Set(candidates).size, candidates.length); assert.equal(Object.isFrozen(candidates), true);
  } finally { world.dispose(); disposeSceneDrawables(world.scene); bark.dispose(); }
  allDisposed();
});

test('explicit scenery readiness waits for landmark assembly and lighting without changing synchronous construction', async () => {
  reset(); const world = new CoastWorld(); let ready = false;
  const waiting = world.whenSceneryReady().then(() => { ready = true; });
  try {
    await Promise.resolve(); assert.equal(ready, false); assert.equal(state.sceneryLoads.length, 1);
    assert.ok(!world.scene.children.some(value => value.name === 'landmarks'));
    state.sceneryLoads[0].resolve({}); await waiting;
    assert.equal(ready, true); assert.ok(world.scene.children.some(value => value.name === 'landmarks'));
    assert.deepEqual(state.events.slice(-2), ['landmarks', 'scenery-lit']);
  } finally { world.dispose(); disposeSceneDrawables(world.scene); }
  assert.equal(state.sceneryDisposals, 1); allDisposed();
});

test('optional scenery failure preserves the completed world and resolves readiness through its fallback', async t => {
  reset(); let messages = 0; t.mock.method(console, 'error', () => { messages++; });
  const world = new CoastWorld();
  try {
    state.sceneryLoads[0].reject(new Error('Synthetic optional pack failure'));
    await world.whenSceneryReady(); assert.equal(messages, 1);
    assert.ok(!state.events.includes('landmarks')); assert.ok(world.scene.children.length > 0);
  } finally { world.dispose(); disposeSceneDrawables(world.scene); }
  allDisposed();
});

test('readiness cancellation settles without frames and disposed candidates cannot publish late scenery', async () => {
  reset(); state.ignoreSceneryAbort = true;
  const world = new CoastWorld(), controller = new AbortController(), waiting = world.whenSceneryReady(controller.signal);
  controller.abort(); await assert.rejects(waiting, { name: 'AbortError' });
  world.dispose(); disposeSceneDrawables(world.scene);
  assert.equal(state.sceneryLoads[0].signal.aborted, true);
  state.sceneryLoads[0].resolve({}); await world.whenSceneryReady();
  assert.equal(state.sceneryDisposals, 1); assert.ok(!state.events.includes('landmarks'));
  assert.equal(world.scene.children.length, 0); allDisposed();
});
