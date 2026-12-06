import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { BoxGeometry, Group, InstancedMesh, Mesh, MeshStandardMaterial, Scene, Texture } from 'three';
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
function deferredLoads() {
  const previous = GLTFLoader.prototype.loadAsync, requests = [];
  GLTFLoader.prototype.loadAsync = function (url) {
    return new Promise((resolve, reject) => requests.push({ file: url.split('/').at(-1), resolve, reject }));
  };
  return { requests, restore: () => { GLTFLoader.prototype.loadAsync = previous; } };
}
function pack(index) {
  const scene = new Scene(), texture = new Texture(), geometry = new BoxGeometry(), material = new MeshStandardMaterial({ map: texture });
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
