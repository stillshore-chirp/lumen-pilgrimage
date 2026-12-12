import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { BufferGeometry, Group, Material, MeshStandardMaterial, PerspectiveCamera, Texture, TextureLoader, Vector3 } from 'three';

const sourceRoot = new URL('../src/coast/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier))
      return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.startsWith(sourceRoot)) return { ...result, format: 'module', source: stripTypeScriptTypes(
      String(result.source).replaceAll('import.meta.env.BASE_URL', "''")
        + (url.endsWith('/coastVegetation.ts') ? '\nexport { CoastVegetation };' : ''), { mode: 'transform' }) };
    return result;
  },
});
const { drainBuild } = await import('../src/coast/cooperativeBuild.ts');
const { plantForest, plantForestSteps } = await import('../src/coast/world/coastForestVegetation.ts');
const { createCoastRoots, createCoastRootsSteps, createCoastTreeMeshesSteps } = await import('../src/coast/world/coastTreeMeshes.ts');
// Test-only export observes the real private class without adding a product API.
const { createCoastVegetationSteps, CoastVegetation } = await import('../src/coast/world/coastVegetation.ts');
hooks.deregister();

const jsonHash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

test('static tile transforms are shared across frames, including hidden levels and quality changes', () => {
  const parent = new Group(), vegetation = new CoastVegetation([]), camera = new PerspectiveCamera();
  const near = new Group(), far = new Group(), leaf = new Group(), origin = new Vector3(10, 2, 3);
  parent.add(vegetation);
  near.add(leaf);
  leaf.position.set(1, 2, 3);
  vegetation.addTile('Tree', origin, [{ group: near, limit: [10, 20] }, { group: far, limit: [30, 40] }]);
  const tile = vegetation.children[0];
  let visits = 0;
  const update = tile.updateMatrixWorld;
  tile.updateMatrixWorld = function (force) { visits++; update.call(this, force); };
  const position = object => new Vector3().setFromMatrixPosition(object.matrixWorld).toArray();
  parent.updateMatrixWorld();
  assert.deepEqual(position(leaf), [11, 4, 6]);
  assert.deepEqual(position(far), [10, 2, 3], 'Even the initially hidden level is ready');

  for (const [quality, distance, active] of [['light', 0, near], ['light', 15, far], ['high', 15, near],
    ['high', 100, undefined], ['light', 0, near]]) {
    vegetation.setQuality(quality);
    camera.position.copy(origin); camera.position.x += distance;
    vegetation.update(camera);
    parent.updateMatrixWorld(true);
    assert.equal(near.visible, active === near);
    assert.equal(far.visible, active === far);
    assert.deepEqual(position(leaf), [11, 4, 6]);
  }
  assert.equal(visits, 1, 'Scene force alone does not visit the tile again');

  parent.position.x = 5;
  vegetation.scale.setScalar(2);
  parent.updateMatrixWorld();
  assert.equal(visits, 2);
  assert.deepEqual(position(leaf), [27, 8, 12]);
  assert.deepEqual(position(far), [25, 4, 6]);
  parent.position.x = 7;
  assert.deepEqual(leaf.getWorldPosition(new Vector3()).toArray(), [29, 8, 12]);
  parent.position.x = 5;
  parent.updateMatrixWorld();
  assert.deepEqual(position(leaf), [27, 8, 12], 'Restore a branch queried while the parent was displaced');

  const added = new Group();
  vegetation.addTile('Added', new Vector3(2, 1, 0), [{ group: added, limit: [10, 20] }]);
  parent.updateMatrixWorld();
  assert.deepEqual(position(added), [9, 2, 0]);
});

test('preparation predicts only the existing LOD level without changing visibility or hysteresis history', () => {
  const vegetation = new CoastVegetation([]), near = new Group(), middle = new Group(), camera = new PerspectiveCamera();
  vegetation.addTile('Synthetic tile', new Vector3(), [{ group: near, limit: [10, 20] }, { group: middle, limit: [30, 40] }]);
  vegetation.setQuality('light'); camera.updateMatrixWorld();
  assert.deepEqual(vegetation.texturePreparationLevels(camera), [near]); assert.equal(near.visible, false); assert.equal(middle.visible, false);
  vegetation.update(camera); assert.equal(near.visible, true);
  camera.position.x = 10.3; camera.updateMatrixWorld(); vegetation.update(camera);
  camera.position.x = 10.5; camera.updateMatrixWorld();
  assert.deepEqual(vegetation.texturePreparationLevels(camera), [near], 'The .22 movement threshold retains the previously active level');
  camera.position.x = 10.9; camera.updateMatrixWorld();
  assert.deepEqual(vegetation.texturePreparationLevels(camera), [middle]); assert.equal(near.visible, true); assert.equal(middle.visible, false);
  vegetation.update(camera); assert.equal(near.visible, false); assert.equal(middle.visible, true);
  vegetation.setQuality('high'); camera.position.x = 15; camera.updateMatrixWorld();
  assert.deepEqual(vegetation.texturePreparationLevels(camera), [near]); assert.equal(middle.visible, true);
  camera.position.x = 100; camera.updateMatrixWorld(); assert.deepEqual(vegetation.texturePreparationLevels(camera), []);
  const material = new MeshStandardMaterial(), first = new Texture(), second = new Texture();
  vegetation.registerPreparationTextures(material, [first, second]);
  assert.deepEqual(vegetation.preparationTexturesFor(material), [first, second]);
  const unrelated = new Material(); assert.deepEqual(vegetation.preparationTexturesFor(unrelated), []);
  unrelated.dispose(); material.dispose(); first.dispose(); second.dispose();
});
function geometryHash(geometry) {
  const hash = createHash('sha256');
  for (const name of Object.keys(geometry.attributes).sort()) {
    const attribute = geometry.attributes[name], array = attribute.array;
    hash.update(JSON.stringify([name, attribute.itemSize, attribute.normalized, attribute.count]));
    hash.update(Buffer.from(array.buffer, array.byteOffset, array.byteLength));
  }
  const index = geometry.index?.array;
  if (index) hash.update(Buffer.from(index.buffer, index.byteOffset, index.byteLength));
  return hash.digest('hex');
}
function interleave(first, second) {
  let a, b;
  for (let count = 0; count < 200000; count++) {
    if (!a?.done) a = first.next();
    if (!b?.done) b = second.next();
    if (a.done && b.done) return [a.value, b.value];
  }
  assert.fail('the finite component builders must complete');
}

test('interleaved forest planting preserves local random streams and rejected attempts', () => {
  const path = (x, z) => Math.abs(x + 7) + Math.abs(z - 228), stream = (x, z) => Math.abs(x - 35) + Math.abs(z - 265);
  const expected = jsonHash(plantForest(path, stream));
  const [first, second] = interleave(plantForestSteps(path, stream), plantForestSteps(path, stream));
  assert.equal(jsonHash(first), expected); assert.equal(jsonHash(second), expected);
});

test('interleaved root records and normal checkpoints preserve exact geometry bytes', () => {
  const trees = [{ x: -20, y: 12, z: 179, width: 5.4, height: 17, yaw: .37, form: 'buttressed' },
    { x: 3, y: 19, z: 210, width: 4.2, height: 12, yaw: -.81, form: 'spreading' }];
  const origin = new Vector3(-18, 10, 180), expected = createCoastRoots(trees, origin);
  const [first, second] = interleave(createCoastRootsSteps(trees, origin), createCoastRootsSteps(trees, origin));
  try { assert.equal(geometryHash(first), geometryHash(expected)); assert.equal(geometryHash(second), geometryHash(expected)); }
  finally { expected.dispose(); first.dispose(); second.dispose(); }
});

test('return during tree normal construction releases orphan geometries exactly once', () => {
  const original = BufferGeometry.prototype.setAttribute, geometries = new Map();
  BufferGeometry.prototype.setAttribute = function (...args) {
    if (!geometries.has(this)) { geometries.set(this, 0); this.addEventListener('dispose', () => geometries.set(this, geometries.get(this) + 1)); }
    return original.apply(this, args);
  };
  const steps = createCoastTreeMeshesSteps('buttressed');
  try {
    for (let i = 0; i < 5000 && geometries.size === 0; i++) assert.equal(steps.next().done, false);
    assert.ok(geometries.size > 0, 'cancellation is exercised after allocation and before ownership transfer');
    steps.return(undefined);
    for (const count of geometries.values()) assert.equal(count, 1);
  } finally { steps.return(undefined); BufferGeometry.prototype.setAttribute = original; }
});

for (const interruption of ['return', 'throw']) test(`vegetation ${interruption} releases unpublished materials and borrowed-loader textures`, () => {
  const oldLoad = TextureLoader.prototype.load, oldValues = Material.prototype.setValues;
  const textures = new Map(), materials = new Map(), live = new MeshStandardMaterial(); let liveDisposals = 0;
  live.addEventListener('dispose', () => { liveDisposals++; });
  TextureLoader.prototype.load = function () {
    const texture = new Texture(); textures.set(texture, 0);
    texture.addEventListener('dispose', () => textures.set(texture, textures.get(texture) + 1)); return texture;
  };
  Material.prototype.setValues = function (...args) {
    if (!materials.has(this)) { materials.set(this, 0); this.addEventListener('dispose', () => materials.set(this, materials.get(this) + 1)); }
    return oldValues.apply(this, args);
  };
  let queries = 0;
  const distance = () => { if (interruption === 'throw' && ++queries === 20) throw new Error('Synthetic planting failure'); return Infinity; };
  const steps = createCoastVegetationSteps({ value: 0 }, distance, () => Infinity);
  try {
    if (interruption === 'return') { assert.equal(steps.next().done, false); steps.return(undefined); }
    else assert.throws(() => drainBuild(steps), /Synthetic planting failure/);
    assert.equal(textures.size, 2); assert.ok(materials.size >= 3);
    for (const count of textures.values()) assert.equal(count, 1);
    for (const count of materials.values()) assert.equal(count, 1);
    assert.equal(liveDisposals, 0, 'an unrelated live owner is untouched');
  } finally {
    steps.return(undefined); TextureLoader.prototype.load = oldLoad; Material.prototype.setValues = oldValues; live.dispose();
  }
});
