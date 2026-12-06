import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { BoxGeometry, Cache, Group, ImageBitmapLoader, InstancedMesh, Mesh, MeshStandardMaterial, Scene, Texture, TextureLoader } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const sourceRoot = new URL('../src/coast/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    return url.startsWith(sourceRoot) ? { ...result, format: 'module', source: stripTypeScriptTypes(
      String(result.source).replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) } : result;
  },
});
const { loadCoastScenery, disposeCoastScenery } = await import('../src/coast/world/coastSceneryAssets.ts');
hooks.deregister();

const names = [['moss01', 'moss02', 'moss03', 'moss04', 'moss05', 'moss06'], ['rockShelf'], ['rockBoulder'], ['fernA', 'fernB', 'fernC', 'fernD']];
const files = ['moss.glb', 'shelf.glb', 'boulder.glb', 'ferns.glb'];
const settle = async () => { await Promise.resolve(); await Promise.resolve(); };
function deferredLoads({ externalHandler = false } = {}) {
  const previous = GLTFLoader.prototype.loadAsync, requests = [];
  GLTFLoader.prototype.loadAsync = function (url) {
    // Exercise the actual registered parser hook without image/network/GPU work.
    // Other built-in plugins are unchanged and have no role in this owner test.
    let delivered;
    const images = Object.create(externalHandler ? TextureLoader.prototype : ImageBitmapLoader.prototype);
    images.load = (_url, onLoad) => { onLoad(delivered); };
    const plugin = this.pluginCallbacks.at(-1)({ textureLoader: images });
    assert.equal(plugin.name, 'CoastSceneryBitmapOwnership');
    return new Promise((resolve, reject) => requests.push({ file: url.split('/').at(-1), resolve, reject,
      image(value) { delivered = value; images.load('fixture-image', () => {}); } }));
  };
  return { requests, restore: () => { GLTFLoader.prototype.loadAsync = previous; } };
}
function pack(index, image) {
  const scene = new Scene(), texture = new Texture(image), geometry = new BoxGeometry(), material = new MeshStandardMaterial({ map: texture });
  const counts = { texture: 0, geometry: 0, material: 0 };
  for (const [name, resource] of Object.entries({ texture, geometry, material })) resource.addEventListener('dispose', () => { counts[name]++; });
  for (const name of names[index]) { const mesh = new Mesh(geometry, material); mesh.name = name; scene.add(mesh); }
  return { scene, counts, geometry, material };
}
function disposed(packs, count = 1) {
  for (const part of packs) assert.deepEqual(part.counts, { texture: count, geometry: count, material: count });
}

test('scenery pack failure releases resolved and late arrivals without touching another owner', async () => {
  const loads = deferredLoads(), parts = names.map((_, i) => pack(i)), unrelated = pack(0);
  try {
    const pending = loadCoastScenery(); const rejected = assert.rejects(pending, /Synthetic pack failure/);
    assert.deepEqual(loads.requests.map(row => row.file), files);
    loads.requests[0].resolve(parts[0]); await settle();
    loads.requests[1].reject(new Error('Synthetic pack failure')); await rejected;
    loads.requests[2].resolve(parts[2]); loads.requests[3].resolve(parts[3]); await settle();
    disposed([parts[0], parts[2], parts[3]]); disposed([unrelated], 0);
    assert.equal(parts[0].scene.children.length, 0);
  } finally { loads.restore(); for (const item of [parts[1], unrelated]) { item.geometry.dispose(); item.material.map.dispose(); item.material.dispose(); } }
});

test('scenery abort rejects before pending packs finish and releases late resources', async () => {
  const loads = deferredLoads(), parts = names.map((_, i) => pack(i)), controller = new AbortController();
  try {
    const pending = loadCoastScenery({ signal: controller.signal }); const rejected = assert.rejects(pending, /Synthetic abort/);
    loads.requests[0].resolve(parts[0]); await settle(); controller.abort(new Error('Synthetic abort')); await rejected;
    disposed([parts[0]]);
    for (let i = 1; i < parts.length; i++) loads.requests[i].resolve(parts[i]);
    await settle(); disposed(parts);
  } finally { loads.restore(); }
});

test('successful templates and borrowed instances share one idempotent disposal owner', async () => {
  const loads = deferredLoads(), parts = names.map((_, i) => pack(i));
  try {
    const pending = loadCoastScenery(); parts.forEach((part, i) => loads.requests[i].resolve(part));
    const scenery = await pending; disposed(parts, 0);
    assert.deepEqual(Object.keys(scenery), names.flat());
    const root = new Group(), mesh = new InstancedMesh(scenery.moss01.geometry, scenery.moss01.material, 1); let instances = 0;
    mesh.addEventListener('dispose', () => { instances++; }); root.add(mesh);
    disposeCoastScenery(scenery, root); disposeCoastScenery(scenery, root);
    disposed(parts); assert.equal(instances, 1); assert.equal(root.children.length, 0);
  } finally { loads.restore(); }
});

test('already-aborted scenery starts no asset requests', async () => {
  const loads = deferredLoads(), controller = new AbortController(); controller.abort();
  try { await assert.rejects(loadCoastScenery({ signal: controller.signal }), { name: 'AbortError' }); assert.equal(loads.requests.length, 0); }
  finally { loads.restore(); }
});

function bitmapFixture(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'ImageBitmap');
  class FixtureBitmap { closed = 0; close() { this.closed++; } }
  Object.defineProperty(globalThis, 'ImageBitmap', { configurable: true, value: FixtureBitmap });
  t.after(() => { if (previous) Object.defineProperty(globalThis, 'ImageBitmap', previous); else delete globalThis.ImageBitmap; });
  assert.equal(Cache.enabled, false, 'The project uses fresh uncached per-world image ownership');
  return () => new FixtureBitmap();
}

test('final scenery disposal closes only decoder-owned native bitmaps once after shared textures and instances', async t => {
  const bitmap = bitmapFixture(t), shared = bitmap(), unrelated = bitmap(), loads = deferredLoads();
  const parts = names.map((_, index) => pack(index, shared));
  let duckClosed = 0;
  try {
    const pending = loadCoastScenery();
    for (let i = 0; i < parts.length; i++) { loads.requests[i].image(shared); loads.requests[i].resolve(parts[i]); }
    const scenery = await pending;
    const clone = scenery.moss01.material.map.clone(); scenery.moss01.material.normalMap = clone;
    const root = new Group(), borrowed = new InstancedMesh(scenery.moss01.geometry, scenery.moss01.material, 1);
    const foreign = pack(0, unrelated); root.add(borrowed, foreign.scene);
    const duck = { close() { duckClosed++; } }; loads.requests[0].image(duck);
    const order = []; borrowed.addEventListener('dispose', () => order.push('instance'));
    const originalClose = shared.close.bind(shared); shared.close = () => { order.push('bitmap'); originalClose(); };
    assert.equal(shared.closed, 0);
    disposeCoastScenery(scenery, root); disposeCoastScenery(scenery, root);
    disposed(parts); assert.equal(shared.closed, 1); assert.equal(unrelated.closed, 0); assert.equal(duckClosed, 0);
    assert.deepEqual(order, ['instance', 'bitmap']);
    const afterRetirement = bitmap(); loads.requests[0].image(afterRetirement); loads.requests[0].image(afterRetirement);
    assert.equal(afterRetirement.closed, 1, 'A retired successful owner also releases a later decode exactly once');
  } finally { loads.restore(); }
});

for (const kind of ['failure', 'abort']) test(`scenery ${kind} closes decoded orphan, shared and late bitmaps once`, async t => {
  const bitmap = bitmapFixture(t), shared = bitmap(), orphan = bitmap(), late = bitmap(), unrelated = bitmap();
  const loads = deferredLoads(), controller = new AbortController(), parts = names.map((_, index) => pack(index, index === 3 ? late : shared));
  try {
    const pending = loadCoastScenery({ signal: controller.signal });
    const rejected = assert.rejects(pending, /Synthetic bitmap/);
    loads.requests[0].image(shared); loads.requests[0].resolve(parts[0]); await settle();
    // A decoded image can exist before its GLTF rejects, with no returned scene.
    loads.requests[1].image(orphan);
    if (kind === 'failure') loads.requests[1].reject(new Error('Synthetic bitmap failure'));
    else controller.abort(new Error('Synthetic bitmap abort'));
    await rejected; assert.equal(shared.closed, 1); assert.equal(orphan.closed, 1);
    loads.requests[2].image(shared); loads.requests[2].resolve(parts[2]);
    loads.requests[3].image(late); assert.equal(late.closed, 1); loads.requests[3].resolve(parts[3]);
    if (kind === 'abort') loads.requests[1].resolve(parts[1]);
    await settle(); assert.deepEqual([shared.closed, orphan.closed, late.closed, unrelated.closed], [1, 1, 1, 0]);
  } finally {
    loads.restore();
    if (kind === 'failure') { parts[1].geometry.dispose(); parts[1].material.map.dispose(); parts[1].material.dispose(); }
  }
});

for (const source of ['external-handler', 'global-cache']) test(`scenery does not close bitmap borrowed from ${source}`, async t => {
  const bitmap = bitmapFixture(t), shared = bitmap(), loads = deferredLoads({ externalHandler: source === 'external-handler' });
  const parts = names.map((_, index) => pack(index, shared)), previousCache = Cache.enabled;
  try {
    if (source === 'global-cache') Cache.enabled = true;
    const pending = loadCoastScenery();
    for (let i = 0; i < parts.length; i++) { loads.requests[i].image(shared); loads.requests[i].resolve(parts[i]); }
    const scenery = await pending; Cache.enabled = previousCache;
    disposeCoastScenery(scenery); disposed(parts); assert.equal(shared.closed, 0);
  } finally { Cache.enabled = previousCache; loads.restore(); }
});
