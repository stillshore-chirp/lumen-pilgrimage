import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { BufferAttribute, BufferGeometry, Float32BufferAttribute, MeshStandardMaterial, ShaderLib, Texture, TextureLoader } from 'three';

const sourceRoot = new URL('../src/', import.meta.url).href;
const surfaceURL = new URL('../src/coast/world/coastSurface.ts', import.meta.url).href;
// Small fixed-domain surface tests exercise the real generator/material/ownership
// without allocating the full landscape or launching a renderer/image request.
const terrainURL = 'data:text/javascript,' + encodeURIComponent(`
export const COAST_BOUNDS = {minX:0,maxX:2.34,minZ:0,maxZ:2.34};
export const LANDSCAPE_BOUNDS = COAST_BOUNDS;
export const coastTreadWear = (x,z) => (x+z)/7;
export const coastBedrock = (x,z) => x/4+z/9;
export const forestStreamDistance = (x,z) => (x-z)*(x-z)+.5;
export const groundHeight = (x,z) => .125*x*x-.0625*z+.2;
export const uplandSpillWetness = (x,z) => .2+x*.03;
export const smoothstep = (a,b,x) => { const t=Math.max(0,Math.min(1,(x-a)/(b-a))); return t*t*(3-2*t); };
`);
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL === surfaceURL && specifier === '../terrain') return { url: terrainURL, shortCircuit: true };
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    return url === surfaceURL ? { ...result, format: 'module', source: stripTypeScriptTypes(String(result.source)
      .replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) } : result;
  },
});
const { createCoastTerrain, createCoastTerrainSteps } = await import(surfaceURL);
const { computeVertexNormalsSteps } = await import('../src/coast/world/cooperativeNormals.ts');
const { drainBuild } = await import('../src/coast/cooperativeBuild.ts');
hooks.deregister();

const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
function equalBytes(actual, expected, message) {
  assert.equal(actual.byteLength, expected.byteLength, message);
  assert.equal(Buffer.compare(bytes(actual), bytes(expected)), 0, message);
}
function normalPair(geometry, batchSize = 128) {
  const reference = geometry.clone(), stepped = geometry.clone();
  reference.computeVertexNormals();
  const steps = computeVertexNormalsSteps(stepped, batchSize); let yields = 0;
  while (!steps.next().done) ++yields;
  equalBytes(stepped.getAttribute('normal').array, reference.getAttribute('normal').array, 'Every normal byte matches the independent installed Three implementation');
  assert.equal(stepped.getAttribute('normal').version, reference.getAttribute('normal').version);
  assert.equal(stepped.getAttribute('normal').count, reference.getAttribute('normal').count);
  reference.dispose(); stepped.dispose(); geometry.dispose();
  return yields;
}

test('cooperative normals match every Three normal byte across Uint32 indexed accumulation and normalization', () => {
  const width = 257, positions = new Float32Array(width * width * 3), indices = [];
  for (let z = 0; z < width; ++z) for (let x = 0; x < width; ++x) {
    const at = (z * width + x) * 3;
    positions[at] = x * .173; positions[at + 1] = Math.sin(x * .31) * Math.cos(z * .17) * 7 + x * .000013; positions[at + 2] = z * .719;
    if (x < width - 1 && z < width - 1) { const a = z * width + x, next = a + width; indices.push(a, next, a + 1, a + 1, next, next + 1); }
  }
  // Repeated/degenerate faces and shared vertices retain the original operation order too.
  indices.push(0, 0, 1, width * width - 1, width * width - 2, width * width - 1);
  const geometry = new BufferGeometry().setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
  assert.ok(normalPair(geometry) > 1000);
});

test('cooperative normals match existing dirty attributes and nonindexed/isolated/degenerate vertices', () => {
  const indexed = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([
    0, 0, 0, 1.2, .3, 0, 0, -.4, 1.7, 0, 0, 0, 12, 8, -3,
  ], 3));
  indexed.setIndex([0, 1, 2, 0, 0, 3]);
  indexed.setAttribute('normal', new Float32BufferAttribute(Array.from({ length: 15 }, (_, i) => i / 7 - 1), 3));
  normalPair(indexed, 2);
  const soup = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([
    0, 0, 0, .1, 2, 0, 3, 0, .2, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  ], 3));
  normalPair(soup, 1);
  normalPair(new BufferGeometry().setAttribute('position', new Float32BufferAttribute([], 3)), 2);
  const absent = new BufferGeometry();
  assert.equal(computeVertexNormalsSteps(absent).next().done, true); assert.equal(absent.getAttribute('normal'), undefined); absent.dispose();
});

test('normal cancellation borrows geometry, publishes no completed upload, and respects per-step write bounds', () => {
  const geometry = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([
    0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 1, 1,
  ], 3)); geometry.setIndex([0, 1, 2, 1, 3, 2]);
  let disposed = 0; geometry.addEventListener('dispose', () => ++disposed);
  const steps = computeVertexNormalsSteps(geometry, 1);
  assert.equal(steps.next().done, false);
  assert.equal(geometry.getAttribute('normal').version, 0);
  let writes = 0;
  const normals = geometry.getAttribute('normal'), setXYZ = normals.setXYZ;
  normals.setXYZ = function(...args) { ++writes; return setXYZ.apply(this, args); };
  while (true) { writes = 0; const step = steps.next(); assert.ok(writes <= 3); if (step.done) break; }
  assert.equal(normals.version, 1); assert.equal(disposed, 0);
  const cancelled = computeVertexNormalsSteps(geometry, 1); cancelled.next(); cancelled.return();
  assert.equal(disposed, 0, 'Only the construction owner disposes borrowed geometry'); geometry.dispose();
  assert.equal(disposed, 1);
});

function surfaceFixture(t, { throwLoad = 0 } = {}) {
  const geometries = new Set(), materials = [], textures = [], requests = [], disposals = new Map();
  const originalLoad = TextureLoader.prototype.load, originalAttribute = BufferGeometry.prototype.setAttribute;
  const originalMaterial = Object.getOwnPropertyDescriptor(MeshStandardMaterial.prototype, 'dispose');
  const disposeMaterial = MeshStandardMaterial.prototype.dispose;
  const watch = value => { value.addEventListener('dispose', () => disposals.set(value, (disposals.get(value) ?? 0) + 1)); return value; };
  const error = new Error('fixture-texture-failure');
  TextureLoader.prototype.load = function(url) {
    requests.push(url);
    if (requests.length === throwLoad) throw error;
    const texture = watch(new Texture()); textures.push(texture); return texture;
  };
  BufferGeometry.prototype.setAttribute = function(name, attribute) {
    if (!geometries.has(this)) { geometries.add(this); watch(this); }
    return originalAttribute.call(this, name, attribute);
  };
  MeshStandardMaterial.prototype.dispose = function() { materials.push(this); return disposeMaterial.call(this); };
  t.after(() => {
    TextureLoader.prototype.load = originalLoad; BufferGeometry.prototype.setAttribute = originalAttribute;
    if (originalMaterial) Object.defineProperty(MeshStandardMaterial.prototype, 'dispose', originalMaterial);
    else delete MeshStandardMaterial.prototype.dispose;
  });
  const rock = watch(new Texture()), sand = watch(new Texture()), time = { value: 7 };
  return { rock, sand, time, geometries, materials, textures, requests, disposals, error,
    steps: () => createCoastTerrainSteps(rock, sand, time),
    borrowedIntact() { assert.equal(disposals.get(rock) ?? 0, 0); assert.equal(disposals.get(sand) ?? 0, 0); assert.equal(time.value, 7); } };
}

test('terrain keeps ordered Float32 attributes/indices, exact Three normals, shaders, and sync ownership', t => {
  const f = surfaceFixture(t), terrain = createCoastTerrain(f.rock, f.sand, f.time), geometry = terrain.mesh.geometry;
  equalBytes(geometry.getAttribute('position').array, new Float32Array([
    0, .2, 0, 1.17, .3711125, 0, 2.34, .88445, 0,
    0, .126875, 1.17, 1.17, .2979875, 1.17, 2.34, .811325, 1.17,
    0, .05375, 2.34, 1.17, .2248625, 2.34, 2.34, .7382, 2.34,
  ]), 'Original row-major position writes');
  equalBytes(geometry.index.array, new Uint32Array([0, 3, 1, 1, 3, 4, 1, 4, 2, 2, 4, 5, 3, 6, 4, 4, 6, 7, 4, 7, 5, 5, 7, 8]), 'Original triangle order and winding');
  const coordinates = [0, 1.17, 2.34];
  equalBytes(geometry.getAttribute('coastTrail').array, new Float32Array(coordinates.flatMap(z => coordinates.map(x => (x + z) / 7))), 'Every trail attribute write');
  equalBytes(geometry.getAttribute('bedrock').array, new Float32Array(coordinates.flatMap(z => coordinates.map(x => x / 4 + z / 9))), 'Every bedrock attribute write');
  equalBytes(geometry.getAttribute('forestDamp').array, new Float32Array(coordinates.flatMap(z => coordinates.map(x => {
    const t = Math.max(0, Math.min(1, ((x - z) * (x - z) + .5) / 6.2));
    return Math.max(.2 + x * .03, 1 - t * t * (3 - 2 * t));
  }))), 'Every wetness attribute write');
  const reference = geometry.clone(); reference.deleteAttribute('normal'); reference.computeVertexNormals();
  equalBytes(geometry.getAttribute('normal').array, reference.getAttribute('normal').array, 'All actual surface normal bytes'); reference.dispose();
  assert.deepEqual(f.requests, ['forest-litter.webp', 'forest-rock.webp', 'forest-mud.webp', 'forest-relief.webp'].map(name => `/coast-materials/${name}`));
  assert.equal(terrain.mossRock, f.textures[1]); assert.equal(terrain.mesh.castShadow, true); assert.equal(terrain.mesh.receiveShadow, true);
  assert.deepEqual(terrain.preparationTextures, [f.rock, f.sand, ...f.textures]);
  assert.equal(Object.isFrozen(terrain.preparationTextures), true, 'Preparation metadata borrows every closed shader map without cloning');
  const shader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
  terrain.mesh.material.onBeforeCompile(shader, null);
  assert.equal(shader.uniforms.uStone.value, f.rock); assert.equal(shader.uniforms.uSand.value, f.sand);
  assert.equal(shader.uniforms.uCoastSurfaceTime, f.time); assert.equal(shader.uniforms.uMicroRelief.value, .52);
  assert.equal(terrain.mesh.material.roughness, .91); assert.equal(f.disposals.get(geometry) ?? 0, 0); assert.equal(f.materials.length, 0);
  terrain.setQuality('high'); assert.equal(shader.uniforms.uMicroRelief.value, 1.2);
  terrain.disposeTextures(); terrain.disposeTextures();
  for (const index of [0, 2, 3]) assert.equal(f.disposals.get(f.textures[index]), 1);
  assert.equal(f.disposals.get(terrain.mossRock) ?? 0, 0); f.borrowedIntact();
  geometry.dispose(); terrain.mesh.material.dispose(); terrain.mossRock.dispose();
});

for (const point of ['arrays', 'geometry', 'texture-1', 'texture-2', 'texture-3', 'texture-4', 'material']) {
  test(`terrain return cancels and disposes only owned resources at ${point}`, t => {
    const f = surfaceFixture(t), steps = f.steps(); let suspended = false, allMapsObserved = false;
    // This is the small domain above: at most a few dozen checkpoints.
    for (let i = 0; i < 100; ++i) {
      const step = steps.next(); assert.equal(step.done, false);
      const ready = point === 'arrays' ? true : point === 'geometry' ? f.geometries.size > 0 && f.textures.length === 0
        : point === 'material' ? allMapsObserved
          : f.textures.length === Number(point.slice(-1));
      if (f.textures.length === 4) allMapsObserved = true;
      if (ready) { suspended = true; break; }
    }
    assert.equal(suspended, true); steps.return(); steps.return();
    for (const geometry of f.geometries) { assert.equal(f.disposals.get(geometry), 1); assert.equal(geometry.index, null); assert.deepEqual(Object.keys(geometry.attributes), []); }
    for (const texture of f.textures) assert.equal(f.disposals.get(texture), 1);
    assert.equal(f.materials.length, point === 'material' ? 1 : 0); f.borrowedIntact();
  });
}

test('terrain thrown failures unwind the delegated normal pass and partially loaded maps', t => {
  const f = surfaceFixture(t, { throwLoad: 3 }), steps = f.steps();
  assert.throws(() => drainBuild(steps), error => error === f.error);
  for (const geometry of f.geometries) assert.equal(f.disposals.get(geometry), 1);
  for (const texture of f.textures) assert.equal(f.disposals.get(texture), 1);
  f.borrowedIntact();
});

test('terrain iterator.throw unwinds an unfinished delegated normal pass', t => {
  const f = surfaceFixture(t), steps = f.steps(), error = new Error('fixture-cancel-normal-pass');
  while (f.geometries.size === 0) assert.equal(steps.next().done, false);
  assert.equal(f.textures.length, 0);
  assert.throws(() => steps.throw(error), received => received === error);
  for (const geometry of f.geometries) { assert.equal(f.disposals.get(geometry), 1); assert.deepEqual(Object.keys(geometry.attributes), []); }
  assert.equal(f.textures.length, 0); f.borrowedIntact();
});
