import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as THREE from 'three';
import { borrowedAtmosphere, disposeOcean, equalBytes, finish, loadAtomicModules, trackAtomicResources } from './coast-sky-ocean-fixtures.mjs';

const { current: api } = await loadAtomicModules({ groundFixture: true });
const { coastRandom } = await import('../src/coast/terrain.ts');
const { runCooperativeBuild } = await import('../src/coast/cooperativeBuild.ts');

function expectedDepth() {
  const width = 680, height = 712, minX = -574, maxX = 574, minZ = -817, maxZ = 695;
  const depths = new Float32Array(width * height), bytes = new Uint8Array(width * height * 4);
  const dx = (maxX - minX) / width, dz = (maxZ - minZ) / height;
  for (let row = 0; row < height; ++row) for (let col = 0; col < width; ++col) {
    const x = minX + (col + .5) * dx, z = minZ + (row + .5) * dz;
    depths[row * width + col] = 0 - (.000007 * x * x + .000013 * z * z + .000002 * x * z - 2.19);
  }
  const pack = value => Math.round(Math.max(0, Math.min(1, value)) * 255);
  for (let row = 0; row < height; ++row) for (let col = 0; col < width; ++col) {
    const i = row * width + col, depth = depths[i];
    const slopeX = (depths[row * width + Math.min(col + 1, width - 1)] - depths[row * width + Math.max(col - 1, 0)]) / (2 * dx);
    const slopeZ = (depths[Math.min(row + 1, height - 1) * width + col] - depths[Math.max(row - 1, 0) * width + col]) / (2 * dz);
    bytes[i * 4] = pack(Math.sqrt(Math.max(0, (depth + 2) / 32)));
    bytes[i * 4 + 1] = pack(.5 + slopeX * .31); bytes[i * 4 + 2] = pack(.5 + slopeZ * .31);
    bytes[i * 4 + 3] = pack((depth + 1.5) / 7);
  }
  return bytes;
}

function assertOwnedDisposed(resources, borrowed = []) {
  for (const resource of [...resources.geometries, ...resources.materials, ...resources.textures]) {
    if (borrowed.includes(resource) || resource.isRenderTargetTexture) continue;
    assert.equal(resources.disposed.get(resource), 1, 'Each registered unfinished resource is disposed exactly once');
  }
  for (const resource of borrowed) assert.equal(resources.disposed.get(resource), undefined, 'Borrowed resources are never disposed');
}

function stopAt(steps, condition) {
  for (let count = 0; count < 100_000; count++) {
    const result = steps.next();
    assert.equal(result.done, false, 'The intended cancellation boundary precedes completion');
    if (condition(count)) return;
  }
  assert.fail('The bounded build did not reach its resource boundary');
}

test('Ocean checkpoints retain every packed depth byte and Three normal byte without a renderer', t => {
  const atmosphere = borrowedAtmosphere(), sand = new THREE.Texture(), time = { value: 3.25 };
  const resources = trackAtomicResources(t);
  const { value: ocean, yields } = finish(api.createCoastOceanSteps(time, atmosphere, sand));
  assert.ok(yields > 10_000, 'The bathymetry has bounded pixel checkpoints rather than one atomic map');
  const uniforms = ocean.mesh.material.uniforms;
  equalBytes(uniforms.uDepth.value.image.data, expectedDepth(), 'All RGBA bathymetry bytes include the original Float32 first pass');
  assert.deepEqual([uniforms.uDepth.value.image.width, uniforms.uDepth.value.image.height], [680, 712]);
  assert.deepEqual([uniforms.uWaterDetail.value.image.width, uniforms.uWaterDetail.value.image.height], [256, 256]);
  const geometry = ocean.mesh.geometry, reference = geometry.clone();
  reference.computeVertexNormals();
  equalBytes(geometry.attributes.normal.array, reference.attributes.normal.array, 'Every ocean normal matches independent Three accumulation');
  reference.dispose();
  assert.equal(uniforms.uTime, time); assert.equal(uniforms.uCoastSky, atmosphere.sky);
  assert.notEqual(uniforms.uSand.value, sand, 'Reflector retains its existing clone semantics');
  assert.equal(uniforms.uCoastNight, atmosphere.night);
  ocean.setQuality('high'); assert.equal(uniforms.uWaterDetailLevel.value, 1);
  ocean.setQuality('light'); assert.equal(uniforms.uWaterDetailLevel.value, 0);
  assert.equal(resources.disposed.has(sand), false); assert.equal(resources.disposed.has(atmosphere.sky.value), false);
  disposeOcean(ocean);
  atmosphere.sky.value.dispose(); sand.dispose();
});

test('Atmosphere preserves normalized borrowed directions and half-float texture ownership', t => {
  const direction = new THREE.Vector3(.669, .556, -.493), moon = new THREE.Vector3(.25, .38, -.89);
  const before = direction.toArray(), moonBefore = moon.toArray();
  const resources = trackAtomicResources(t);
  const { value: atmosphere, yields } = finish(api.createCoastAtmosphereSteps(direction, { moonDirection: moon, starVisibility: .7, aerialDistanceScale: .9 }));
  assert.ok(yields >= 257);
  assert.deepEqual(direction.toArray(), before); assert.deepEqual(moon.toArray(), moonBefore);
  assert.deepEqual(atmosphere.sun.value.toArray(), direction.clone().normalize().toArray());
  assert.equal(atmosphere.sky.value.type, THREE.HalfFloatType);
  assert.deepEqual([atmosphere.sky.value.image.width, atmosphere.sky.value.image.height], [128, 64]);
  for (let i = 3; i < atmosphere.sky.value.image.data.length; i += 4) assert.equal(atmosphere.sky.value.image.data[i], THREE.DataUtils.toHalfFloat(1));
  assert.equal(resources.disposed.has(atmosphere.sky.value), false, 'Completed ownership transfers to the caller');
  atmosphere.setTimeOfDay('night'); assert.deepEqual(atmosphere.sun.value.toArray(), moon.clone().normalize().toArray());
  assert.equal(atmosphere.night.value, 1); atmosphere.setTimeOfDay('day'); assert.equal(atmosphere.night.value, 0);
  atmosphere.sky.value.dispose();
});

test('MilkyWay checkpoints preserve map extent, wrap and caller-owned PRNG prefixes', t => {
  const resources = trackAtomicResources(t);
  const { value: galaxy, yields } = finish(api.createCoastMilkyWaySteps());
  assert.ok(yields >= 4097);
  assert.deepEqual([galaxy.radiance.image.width, galaxy.radiance.image.height], [2048, 128]);
  assert.equal(galaxy.radiance.wrapS, THREE.RepeatWrapping);
  assert.equal(galaxy.uniforms.uGalaxyRadiance.value, galaxy.radiance);
  assert.equal(resources.disposed.has(galaxy.radiance), false);
  const positions = [], photometry = []; let calls = 0;
  const random = coastRandom(21791), steps = api.sampleGalacticStarsSteps(() => { calls++; return random(); }, positions, photometry);
  assert.equal(steps.next().done, false); assert.equal(calls, 0, 'The first checkpoint does not advance the borrowed generator');
  assert.equal(steps.next().done, false); assert.ok(calls >= 128 * 5);
  const prefix = { calls, positions: [...positions], photometry: [...photometry] };
  steps.return();
  assert.equal(calls, prefix.calls); assert.deepEqual(positions, prefix.positions); assert.deepEqual(photometry, prefix.photometry);
  galaxy.radiance.dispose();
});

for (const options of [.53, { nightCloudOpacity: .37, milkyWay: true }]) {
  test(`Sky preserves base-star draw order, cloud topology and borrowed atmosphere (${typeof options})`, t => {
    const atmosphere = borrowedAtmosphere(), resources = trackAtomicResources(t);
    const { value: sky, yields } = finish(api.createCoastSkySteps(atmosphere, options));
    assert.ok(yields > 20); assert.deepEqual(resources.loads, ['cumulus.webp']);
    const stars = sky.dome.children[0], random = coastRandom(21791), count = typeof options === 'number' ? 1900 : 4400;
    const positions = [], photometry = [];
    for (let i = 0; i < count; ++i) {
      const azimuth = random() * Math.PI * 2, y = .012 + random() * .988, horizontal = Math.sqrt(1 - y * y);
      positions.push(Math.cos(azimuth) * horizontal, y, Math.sin(azimuth) * horizontal);
      photometry.push(Math.pow(random(), 3.7), random());
    }
    equalBytes(stars.geometry.attributes.position.array.subarray(0, positions.length), new Float32Array(positions), 'Every base-star position retains PRNG/draw order');
    equalBytes(stars.geometry.attributes.photometry.array.subarray(0, photometry.length), new Float32Array(photometry), 'Every base-star photometry value retains PRNG order');
    assert.equal(sky.clouds.children.length, 13); assert.equal(sky.dome.material.uniforms.uCoastSky, atmosphere.sky);
    assert.equal(stars.material.uniforms.uCoastSky, atmosphere.sky);
    const day = sky.clouds.children.map(cloud => cloud.material.opacity);
    sky.setTimeOfDay('night');
    for (const [i, cloud] of sky.clouds.children.entries()) assert.equal(cloud.material.opacity, day[i] * (typeof options === 'number' ? options : options.nightCloudOpacity));
    sky.dispose(); assertOwnedDisposed(resources, [atmosphere.sky.value]); atmosphere.sky.value.dispose();
  });
}

for (const [name, create, target] of [
  ['atmosphere pixels', () => api.createCoastAtmosphereSteps(new THREE.Vector3(.669, .556, -.493)), () => true],
  ['atmosphere map', () => api.createCoastAtmosphereSteps(new THREE.Vector3(.669, .556, -.493)), r => r.textures.size > 0],
  ['galaxy pixels', () => api.createCoastMilkyWaySteps(), () => true],
  ['galaxy map', () => api.createCoastMilkyWaySteps(), r => r.textures.size > 0],
]) {
  for (const method of ['return', 'throw']) test(`${name} ${method} retires uncompleted ownership`, t => {
    const resources = trackAtomicResources(t), steps = create();
    stopAt(steps, () => target(resources));
    if (method === 'throw') assert.throws(() => steps.throw(new Error('EXPECTED_BUILD_CANCEL')), /EXPECTED_BUILD_CANCEL/);
    else steps.return();
    assert.equal(steps.next().done, true); assertOwnedDisposed(resources);
  });
}

for (const point of ['geometry', 'depth', 'detail', 'reflector', 'stereo']) {
  test(`Ocean cancellation at ${point} releases originals, clones and target without borrowed maps`, t => {
    const atmosphere = borrowedAtmosphere(), sand = new THREE.Texture(), resources = trackAtomicResources(t);
    const steps = api.createCoastOceanSteps({ value: 0 }, atmosphere, sand);
    stopAt(steps, () => {
      if (point === 'geometry') return resources.geometries.size > 0;
      if (point === 'depth') return [...resources.textures].some(texture => texture.image?.width === 680);
      if (point === 'detail') return [...resources.textures].some(texture => texture.image?.width === 256);
      return resources.materials.size > 0;
    });
    if (point === 'stereo') assert.equal(steps.next().done, false);
    steps.return();
    assertOwnedDisposed(resources, [atmosphere.sky.value, sand]);
    assert.equal(resources.targetsDisposed.length, point === 'reflector' || point === 'stereo' ? 1 : 0);
    atmosphere.sky.value.dispose(); sand.dispose();
  });
}

for (const point of ['galaxy', 'dome', 'stars', 'cloud-map', 'cloud-geometry', 'cloud-material']) {
  test(`Sky cancellation at ${point} releases only allocated dedicated resources`, t => {
    const atmosphere = borrowedAtmosphere(), resources = trackAtomicResources(t);
    const steps = api.createCoastSkySteps(atmosphere, { nightCloudOpacity: .53, milkyWay: true });
    stopAt(steps, () => {
      if (point === 'galaxy') return resources.textures.size > 0;
      if (point === 'dome') return resources.geometries.size >= 1;
      if (point === 'stars') return resources.geometries.size >= 2;
      if (point === 'cloud-map') return resources.loads.length > 0;
      if (point === 'cloud-geometry') return resources.geometries.size >= 3;
      return resources.materials.size >= 3;
    });
    assert.throws(() => steps.throw(new Error('EXPECTED_BUILD_CANCEL')), /EXPECTED_BUILD_CANCEL/);
    assert.equal(steps.next().done, true); assertOwnedDisposed(resources, [atmosphere.sky.value]); atmosphere.sky.value.dispose();
  });
}

test('an actual cooperative abort retires a nested Sky map before ownership transfers', async t => {
  const atmosphere = borrowedAtmosphere(), resources = trackAtomicResources(t), controller = new AbortController();
  const steps = api.createCoastSkySteps(atmosphere, { nightCloudOpacity: .53, milkyWay: true });
  await assert.rejects(runCooperativeBuild(steps, { signal: controller.signal, budgetMs: Number.MIN_VALUE,
    yieldTask: async () => { if (resources.textures.size > 0) controller.abort(); } }), { name: 'AbortError' });
  assert.equal(steps.next().done, true); assertOwnedDisposed(resources, [atmosphere.sky.value]); atmosphere.sky.value.dispose();
});

test('an exception after Reflector allocation releases its target and texture clones', t => {
  const atmosphere = borrowedAtmosphere(), sand = new THREE.Texture(), resources = trackAtomicResources(t);
  const steps = api.createCoastOceanSteps({ value: 0 }, atmosphere, sand);
  stopAt(steps, () => resources.materials.size > 0);
  assert.throws(() => steps.throw(new Error('EXPECTED_BUILD_CANCEL')), /EXPECTED_BUILD_CANCEL/);
  assertOwnedDisposed(resources, [atmosphere.sky.value, sand]); assert.equal(resources.targetsDisposed.length, 1);
  atmosphere.sky.value.dispose(); sand.dispose();
});
