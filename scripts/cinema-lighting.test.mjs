import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import {
  BoxGeometry, Camera, Group, InstancedMesh, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  Box3, LessEqualDepth, PlaneGeometry, Raycaster, Scene, ShaderLib, Texture, UniformsUtils, Vector3,
} from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const source = new URL('../src/coast/world/cinema/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const local = context.parentURL?.startsWith(source) && specifier.startsWith('.') && !/\.(ts|js|json)$/.test(specifier);
    return nextResolve(local ? `${specifier}.ts` : specifier, context);
  },
});
const { createCinemaLighting } = await import('../src/coast/world/cinema/cinemaLighting.ts');
const {
  CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY, normalizeCinemaScreenLightStrength,
  readCinemaScreenLightStrength, saveCinemaScreenLightStrength,
} = await import('../src/coast/world/cinema/cinemaScreenLightStrength.ts');
const { cinemaFinishes, CINEMA_WEAVE_PERIOD, CINEMA_ACOUSTIC_PATTERN } = await import('../src/coast/world/cinema/cinemaFinishes.ts');
const { applyCinemaMetricBoxUv } = await import('../src/coast/world/cinema/cinemaMetricUv.ts');
const { cinemaSpeakerFinishes, CINEMA_SPEAKER_GRILLE } = await import('../src/coast/world/cinema/cinemaSpeakerFinishes.ts');
const { createCinemaSpeakerEquipment } = await import('../src/coast/world/cinema/cinemaSpeakerEquipment.ts');
const { createCinemaAuditorium } = await import('../src/coast/world/cinema/cinemaAuditorium.ts');
const { cinemaUpholsteryGeometry } = await import('../src/coast/world/cinema/cinemaUpholsteryGeometry.ts');
const { createCinemaSeats } = await import('../src/coast/world/cinema/cinemaSeats.ts');
const {
  bakeCinemaLightTransport, cinemaLightQuality, cinemaPictureOpening, cinemaProjectionFalloff, cinemaScreenLevels,
  CINEMA_LIGHT_BOUNCE, CINEMA_LIGHT_CROWN, CINEMA_ROOM_RETURN,
} = await import('../src/coast/world/cinema/cinemaLightTransport.ts');
const { CINEMA_SCREEN, cinemaGroundHeight } = await import('../src/coast/world/cinema/cinemaLayout.ts');
const { cinemaRoomPars } = await import('../src/coast/world/cinema/cinemaLightShaders.ts');
const { CINEMA_SCREEN_SUBSTRATE, cinemaScreenSubstrateBox } = await import('../src/coast/world/cinema/cinemaScreenSurface.ts');
hooks.deregister();

function probe(transport, quality, page, column, row) {
  const { probeColumns } = cinemaLightQuality[quality];
  const index = (row * transport.width + page * probeColumns + column) * transport.count;
  return transport.weights.subarray(index, index + transport.count);
}

test('actual atlas shader decodes each spatial tap before bilinear and temporal interpolation', () => {
  const blend = cinemaRoomPars.match(/vec3 cinemaAtlasLinearBlend\(vec3 a, vec3 b, vec3 c, vec3 d, vec2 fraction\) \{([\s\S]*?)\n  \}/);
  assert.ok(blend);
  // vec3 multiplication/mix acts independently on each RGB component. Execute
  // that actual trusted GLSL expression for one channel, not a parallel model.
  const evaluate = new Function('a', 'b', 'c', 'd', 'fraction', 'mix', blend[1]);
  const actual = (values, x, y) => evaluate(...values, { x, y }, (a, b, t) => a + (b - a) * t);
  const expected = (values, x, y) => {
    const weights = [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];
    return values.reduce((sum, value, i) => sum + weights[i] * value ** 2, 0);
  };
  const fixtures = [
    [0, 1, .5, .25],
    [50, 43, 21, 20].map(value => value / 255), // saved center-floor neighbors
    [21, 20, 21, 20].map(value => value / 255), // saved clamped rear-floor row
    [.012, .012, .012, .012],
  ];
  for (const values of fixtures) for (const x of [0, .1777, .5, 1]) for (const y of [0, .507, .75, 1]) {
    const value = actual(values, x, y), linear = expected(values, x, y);
    assert.ok(Math.abs(value - linear) < 1e-15);
    const weights = [(1 - x) * (1 - y), x * (1 - y), (1 - x) * y, x * y];
    const encodedMean = values.reduce((sum, value, i) => sum + weights[i] * value, 0);
    const variance = values.reduce((sum, item, i) => sum + weights[i] * (item - encodedMean) ** 2, 0);
    assert.ok(value >= encodedMean ** 2 - 1e-15, 'decoding first removes the weighted-variance loss');
    assert.ok(Math.abs(value - encodedMean ** 2 - variance) < 1e-15);
    assert.ok(value >= Math.min(...values) ** 2 - 1e-15 && value <= Math.max(...values) ** 2 + 1e-15);
  }
  const center = fixtures[1], x = .1777, y = .507;
  const encodedMean = center[0] * (1 - x) * (1 - y) + center[1] * x * (1 - y)
    + center[2] * (1 - x) * y + center[3] * x * y;
  assert.ok(actual(center, x, y) > encodedMean ** 2 * 1.15, 'known center fixture retains a material lost-energy signal');
  const spatial = cinemaRoomPars.match(/vec3 cinemaAtlasSpatial\([\s\S]*?\n  \}/)?.[0];
  assert.ok(spatial);
  assert.equal((spatial.match(/texelFetch\(/g) ?? []).length, 4);
  for (const tap of ['texelFetch(image, first, 0)', 'texelFetch(image, ivec2(last.x, first.y), 0)',
    'texelFetch(image, ivec2(first.x, last.y), 0)', 'texelFetch(image, last, 0)']) assert.ok(spatial.includes(tap));
  assert.ok(spatial.includes('first = min(first, edge)') && spatial.includes('last = min(last, edge)'));
  assert.ok(spatial.includes('textureSize(image, 0) - ivec2(1)'), '1x1 black fallback clamps all four taps');
  assert.ok(spatial.includes('return cinemaAtlasLinearBlend(a, b, c, d, fraction)'));
  assert.ok(cinemaRoomPars.includes('clamp(coord * cinemaProbes - 0.5, vec2(0.0), cinemaProbes - 1.0)'));
  assert.ok(cinemaRoomPars.includes('min(first + ivec2(1), ivec2(cinemaProbes) - ivec2(1))'));
  assert.ok(cinemaRoomPars.includes('ivec2 origin = ivec2(int(page * cinemaProbes.x), 0)'));
  assert.ok(cinemaRoomPars.includes('cinemaAtlasSpatial(cinemaLightPrev, first + origin, last + origin, fraction)'));
  assert.ok(cinemaRoomPars.includes('cinemaAtlasSpatial(cinemaLightNext, first + origin, last + origin, fraction)'));
  assert.ok(cinemaRoomPars.includes('return mix(previous, latest, cinemaLightBlend)'), 'temporal blend remains in decoded light');
  const positionExpression = cinemaRoomPars.match(/vec2 local = ([^;]+);/);
  assert.ok(positionExpression);
  // The actual vec2 expression is componentwise; evaluate one axis with scalar
  // clamp/constructor equivalents and independently require exact texel centers.
  const position = new Function('coord', 'cinemaProbes', 'vec2', 'clamp', `return ${positionExpression[1]};`);
  const axis = (coord, count) => position(coord, count, value => value, (value, low, high) => Math.max(low, Math.min(high, value)));
  for (const quality of Object.values(cinemaLightQuality)) {
    for (const count of [quality.probeColumns, quality.probeRows]) {
      assert.equal(axis(-1, count), 0); assert.equal(axis(2, count), count - 1);
      for (let index = 0; index < count; index++) assert.ok(Math.abs(axis((index + .5) / count, count) - index) < 1e-14);
    }
    for (const page of [0, 1, 7, 8]) for (const coord of [-1, 0, .5, 1, 2]) {
      const local = axis(coord, quality.probeColumns), first = Math.floor(local);
      const last = Math.min(first + 1, quality.probeColumns - 1), origin = page * quality.probeColumns;
      assert.ok(first + origin >= origin && last + origin < origin + quality.probeColumns, 'outer taps never cross atlas pages');
      assert.equal(Math.min(first + origin, 0), 0); assert.equal(Math.min(last + origin, 0), 0, 'black 1x1 fallback maps every tap to its only texel');
    }
  }
});

test('actual incidence shader preserves baked reference-plane energy at grazing rear floors', () => {
  // Evaluate the scalar GLSL body itself, rather than a duplicate CPU model.
  // Only trusted repository shader algebra is translated; expected values below
  // come from the identity-normal and finite/back-facing physical invariants.
  const scalar = cinemaRoomPars.match(/float cinemaReferenceIncidence\(float actualCosine, float referenceCosine\) \{([\s\S]*?)\n  \}/);
  assert.ok(scalar);
  const evaluate = new Function('actualCosine', 'referenceCosine', 'isnan', 'isinf',
    scalar[1].replace(/\bmin\(/g, 'Math.min('));
  const correction = (actual, reference) => evaluate(actual, reference, Number.isNaN, value => !Number.isFinite(value));
  for (const cosine of [.00001, .004, .04, .159, .16, .4, 1]) assert.equal(correction(cosine, cosine), 1);
  for (const [actual, reference] of [[0, .04], [-.5, .04], [.4, 0], [.4, -.4], [1, .0000001],
    [NaN, .1], [.1, NaN], [Infinity, .1], [.1, Infinity], [-Infinity, .1]]) {
    assert.equal(correction(actual, reference), 0);
  }
  assert.equal(correction(.5, .1), 2.2, 'large normal changes retain the existing bounded correction');
  assert.equal(correction(.02, .04), .5);
  const quality = 'light', transport = bakeCinemaLightTransport(quality);
  const { probeColumns, probeRows } = cinemaLightQuality[quality];
  const column = probeColumns >> 1, row = probeRows - 1;
  const z = .35 + (53.9 - .35) * ((row + .5) / probeRows) ** 2;
  const x = ((column + .5) / probeColumns - .5) * 39.6;
  const deltaY = CINEMA_SCREEN.center - cinemaGroundHeight(x, z);
  const cosine = deltaY / Math.hypot(x * .52, deltaY, z);
  const reference = sum(probe(transport, quality, 0, column, row));
  assert.ok(reference > 0 && cosine > 0 && cosine < .16);
  assert.equal(reference * correction(cosine, cosine), reference, 'the form factor already includes its reference receiving cosine');
  assert.ok(reference * cosine / .16 < reference, 'the previous denominator floor incorrectly darkened this valid reference plane');
  assert.match(cinemaRoomPars, /cinemaReferenceIncidence\(dot\(n, towardScreen\), dot\(receiver, towardScreen\)\)/);
});

function sum(values, intensity = () => 1) {
  return values.reduce((total, value, index) => total + value * intensity(index), 0);
}

test('screen-light preference normalizes persisted input and tolerates unavailable storage', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let stored = null;
  try {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem(key) { assert.equal(key, CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY); return stored; },
      setItem(key, value) { assert.equal(key, CINEMA_SCREEN_LIGHT_STRENGTH_STORAGE_KEY); stored = value; },
    } });
    for (const input of [null, '', 'null', 'true', '"3"', '[]', '{}', 'invalid', 'NaN', '1e309']) {
      stored = input;
      assert.equal(readCinemaScreenLightStrength(), 1, `invalid stored value ${input}`);
    }
    for (const [input, expected] of [
      [-4, 0], [0, 0], [0.0249, 0], [0.025, 0.05], [0.35, 0.35], [1, 1],
      [1.23, 1.25], [1.44, 1.45], [4.9749, 4.95], [4.975, 5], [5, 5], [9, 5],
    ]) {
      assert.equal(normalizeCinemaScreenLightStrength(input), expected);
      stored = String(input);
      assert.equal(readCinemaScreenLightStrength(), expected, 'stored input uses the same step grid');
      saveCinemaScreenLightStrength(input);
      assert.equal(stored, String(expected), 'storage uses a stable decimal representation');
      for (let roundTrip = 0; roundTrip < 3; roundTrip++) {
        assert.equal(readCinemaScreenLightStrength(), expected);
        saveCinemaScreenLightStrength(readCinemaScreenLightStrength());
        assert.equal(stored, String(expected));
      }
    }
    for (const input of [NaN, Infinity, -Infinity, undefined, null, '2']) {
      assert.equal(normalizeCinemaScreenLightStrength(input, 0.35), 0.35);
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
    assert.equal(readCinemaScreenLightStrength(), 1);
    assert.doesNotThrow(() => saveCinemaScreenLightStrength(3));
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
      getItem() { throw new Error('read denied'); }, setItem() { throw new Error('write denied'); },
    } });
    assert.equal(readCinemaScreenLightStrength(), 1);
    assert.doesNotThrow(() => saveCinemaScreenLightStrength(3));
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else delete globalThis.localStorage;
  }
});

test('cinema reference white, black floor and intra-frame contrast follow projected APL', () => {
  assert.ok(Math.abs(cinemaScreenLevels(1, 1) - 48) < 1e-12);
  assert.ok(Math.abs(cinemaScreenLevels(0, 0) - 0.034) < 0.00001);
  const black = [0, 0.015, 0.05, 0.10, 0.50].map(mean => cinemaScreenLevels(0, mean));
  assert.deepEqual(black.map(value => +value.toFixed(3)), [0.034, 0.045, 0.072, 0.110, 0.414]);
  const contrasts = [0.015, 0.05, 0.10, 0.50].map(mean =>
    Math.round(cinemaScreenLevels(1, mean) / cinemaScreenLevels(0, mean)));
  assert.deepEqual(contrasts, [1041, 657, 431, 115]);
});

test('16:9 screen fits landscape and portrait content without distorting it', () => {
  for (const aspect of [9 / 16, 1, 4 / 3, 16 / 9, 1.85, 2.39, 3]) {
    const [x, y] = cinemaPictureOpening(aspect);
    assert.ok(x <= 1 && y <= 1);
    assert.ok(Math.abs(x * (16 / 9) / y - aspect) < 1e-12);
  }
  assert.deepEqual(cinemaPictureOpening(16 / 9), [1, 1]);
  assert.deepEqual(cinemaPictureOpening(9 / 16), [81 / 256, 1]);
  assert.deepEqual(cinemaPictureOpening(2.39), [1, (16 / 9) / 2.39]);
  assert.deepEqual(cinemaPictureOpening(NaN), [1, 1]);
  assert.equal(cinemaProjectionFalloff(0.5, 0.5), 1);
  assert.ok(cinemaProjectionFalloff(0, 0) >= 0.75);
});

test('equal APL on opposite sides reverses the room wash at both qualities', () => {
  for (const quality of ['light', 'high']) {
    const { columns, probeRows } = cinemaLightQuality[quality];
    const transport = bakeCinemaLightTransport(quality);
    const band = Math.floor(probeRows / 2);
    const left = probe(transport, quality, 2, 0, band);
    const right = probe(transport, quality, 3, 0, band);
    const leftHalf = index => Number(index % columns < columns / 2);
    const rightHalf = index => 1 - leftHalf(index);
    const LL = sum(left, leftHalf);
    const LR = sum(left, rightHalf);
    const RR = sum(right, rightHalf);
    const RL = sum(right, leftHalf);
    assert.ok(LL > 1.8 * LR && RR > 1.8 * RL, quality);
    assert.ok(Math.abs(LL - RR) < 1e-7 && Math.abs(LR - RL) < 1e-7, quality);
  }
});

test('a bright frame falls off through the auditorium at each quality', () => {
  for (const quality of ['light', 'high']) {
    const { columns, rows, probeColumns, probeRows } = cinemaLightQuality[quality];
    const transport = bakeCinemaLightTransport(quality);
    const whiteField = index => cinemaProjectionFalloff(
      (index % columns + 0.5) / columns, (Math.floor(index / columns) + 0.5) / rows,
    );
    const wall = column => sum(probe(transport, quality, 2, column, probeRows >> 1), whiteField);
    const floor = row => sum(probe(transport, quality, 0, probeColumns >> 1, row), whiteField);
    const seat = (page, row) => sum(probe(transport, quality, page, probeColumns >> 1, row), whiteField);
    assert.ok(wall(1) > wall(probeColumns - 1) * 5, `${quality} sidewall falloff`);
    assert.ok(floor(1) > floor(probeRows - 1) * 25, `${quality} floor falloff`);
    const row = probeRows >> 1;
    assert.ok(seat(1, row) > seat(CINEMA_LIGHT_CROWN, row) * 1.65, `${quality} grazing seat light`);
    assert.ok(seat(CINEMA_LIGHT_CROWN, row) > 0, `${quality} seat crown receives its own light`);
  }
});

test('raised rear seat receivers still pick up shadows from preceding seat backs', () => {
  const quality = 'high';
  const { columns, rows, probeColumns, probeRows } = cinemaLightQuality[quality];
  const transport = bakeCinemaLightTransport(quality);
  const rearSeat = probe(transport, quality, 1, probeColumns >> 1, probeRows - 1);
  const screenColumn = (columns >> 1) - 1;
  const lower = rearSeat[screenColumn];
  const upper = rearSeat[(rows - 1) * columns + screenColumn];
  assert.ok(lower > 0 && lower < upper * 0.12);
});

test('detailed room return is localized and calibrated at center on the white field', () => {
  const transport = bakeCinemaLightTransport('high');
  const { columns, rows, probeColumns, probeRows } = cinemaLightQuality.high;
  const whiteFalloff = index => cinemaProjectionFalloff(
    (index % columns + 0.5) / columns, (Math.floor(index / columns) + 0.5) / rows,
  );
  const center = probe(transport, 'high', CINEMA_LIGHT_BOUNCE, probeColumns >> 1, probeRows >> 1);
  const left = probe(transport, 'high', CINEMA_LIGHT_BOUNCE, 0, probeRows >> 1);
  assert.ok(Math.abs(sum(center, whiteFalloff) - CINEMA_ROOM_RETURN) < 1e-7);
  assert.ok(sum(left, index => Number(index % columns < columns / 2))
    > sum(left, index => Number(index % columns >= columns / 2)));
  assert.ok(transport.weights.every(value => Number.isFinite(value) && value >= 0));
});

test('lamp ramps, display resumption and emergency keep the picture state consistent', async t => {
  const room = new Group();
  const scene = new Scene();
  const camera = new Camera();
  const geometry = new PlaneGeometry();
  const standard = new MeshStandardMaterial();
  const permanent = new MeshBasicMaterial({ color: 0xa19070 });
  const cove = new MeshBasicMaterial({ color: 0xffffff });
  room.add(new Mesh(geometry, standard), new Mesh(geometry, permanent));
  const coveMesh = new Mesh(geometry, cove);
  coveMesh.userData.cinemaLightFixture = 'cove';
  room.add(coveMesh);
  const lights = createCinemaLighting(scene, room);
  const shader = { uniforms: {}, fragmentShader: '', vertexShader: '' };
  lights.screen.material.onBeforeCompile(shader);
  const {
    cinemaLive, cinemaSource, cinemaLamps, cinemaLightPrev, cinemaLightNext, cinemaLightBlend, cinemaProjectorWhite,
  } = shader.uniforms;
  const frame = new Texture();
  const permanentColor = permanent.color.clone();
  const projectionWhite = cinemaProjectorWhite.value;
  const roomShader = { uniforms: {}, fragmentShader: '', vertexShader: '' };
  standard.onBeforeCompile(roomShader);
  const strength = roomShader.uniforms.cinemaScreenLightStrength;
  assert.equal(strength.value, 1);
  assert.equal('cinemaScreenLightStrength' in shader.uniforms, false, 'the screen has no room-gain uniform');

  let target = null;
  let renders = 0;
  let readbacks = 0;
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const atlases = [];
  const renderer = {
    xr: { enabled: true },
    getRenderTarget: () => target,
    getActiveCubeFace: () => 0,
    getActiveMipmapLevel: () => 0,
    getContext: () => ({ getParameter: () => null, bindBuffer() {} }),
    setRenderTarget(value) { target = value; },
    render() {
      renders += 1;
      if (renders % 2 === 0) atlases.push(target);
    },
    async readRenderTargetPixelsAsync() { readbacks++; return new Uint8Array(4); },
  };
  try {
    lights.setFrame(frame, 16 / 9);
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLive.value, 1);
    assert.equal(target, null);
    assert.equal(renderer.xr.enabled, true);
    lights.setFrame(frame, 16 / 9);
    lights.prepareRender(renderer, camera);
    assert.equal(renders, 2);
    assert.equal(cinemaSource.value, frame);
    const readsBeforeAdjustment = readbacks;
    const materialVersion = standard.version;
    const heldAtlas = cinemaLightNext.value;
    for (const value of [0, 0.5, 5, 1]) {
      lights.setScreenLightStrength(value);
      assert.equal(strength.value, value, 'a held frame immediately exposes the new room gain');
      lights.prepareRender(renderer, camera);
    }
    assert.equal(renders, 2, 'adjustment does not regenerate the source or light atlas');
    assert.equal(readbacks, readsBeforeAdjustment, 'adjustment adds no readback');
    assert.equal(standard.version, materialVersion, 'adjustment does not rebuild materials');
    assert.equal(cinemaLightNext.value, heldAtlas);
    assert.equal(cinemaSource.value, frame);
    assert.equal(cinemaProjectorWhite.value, projectionWhite);
    assert.ok(permanent.color.equals(permanentColor));
    for (const invalid of [NaN, Infinity, -Infinity]) lights.setScreenLightStrength(invalid);
    assert.equal(strength.value, 1);

    now += 600;
    lights.prepareRender(renderer, camera);
    assert.equal(renders, 4);
    assert.equal(cinemaLightPrev.value, cinemaLightNext.value);
    lights.update(0.08, camera);
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLightBlend.value, 0, 'the room still shows the preceding frame on the first sampled update');
    assert.notEqual(cinemaLightPrev.value, cinemaLightNext.value);
    lights.update(0.093, camera);
    lights.prepareRender(renderer, camera);
    assert.ok(cinemaLightBlend.value > 0.25 && cinemaLightBlend.value < 0.6);
    lights.update(0.12, camera);
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLightBlend.value, 1, 'the new room field settles within the sampling interval');
    lights.update(0, camera);

    lights.setMode('screening');
    lights.update(4, camera);
    assert.ok(Math.abs(cinemaLamps.value.x - 0.46) < 1e-12);
    assert.ok(permanent.color.equals(permanentColor));
    lights.update(8, camera);
    assert.equal(cove.color.r, 0);
    assert.equal(cinemaProjectorWhite.value, projectionWhite);
    lights.setMode('emergency');
    assert.equal(cinemaLive.value, 0);
    lights.setScreenLightStrength(5);
    assert.equal(cinemaLive.value, 0, 'adjustment cannot revive stopped projection');
    assert.ok(cinemaLamps.value.z > 0);
    lights.prepareRender(renderer, camera);
    assert.equal(renders, 6);
    lights.setMode('service');
    assert.ok(cinemaLamps.value.z > 0 && cinemaLamps.value.y === 0);
    lights.update(8.325, camera);
    assert.ok(Math.abs(cinemaLamps.value.y - 0.56) < 1e-9);
    assert.ok(Math.abs(cinemaLamps.value.z - 0.48) < 1e-9);
    assert.equal(cinemaLive.value, 0);
    lights.update(8.65, camera);
    assert.ok(cinemaLamps.value.y > 1.11 && cinemaLamps.value.z < 1e-9);

    lights.setMode('arrival');
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLive.value, 1);
    const old = cinemaLightNext.value;
    let disposals = 0;
    for (const resource of new Set(atlases)) resource.addEventListener('dispose', () => disposals++);
    const atlasCount = new Set(atlases).size;
    lights.setQuality('high');
    assert.equal(strength.value, 5, 'quality changes retain room gain');
    assert.equal(cinemaLive.value, 0);
    assert.notEqual(cinemaLightNext.value, old);
    assert.equal(disposals, atlasCount);
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLive.value, 1);
    lights.setFrame(null);
    assert.equal(cinemaLive.value, 0);
    assert.notEqual(cinemaSource.value, frame);
    const beforeHidden = renders;
    lights.prepareRender(renderer, camera);
    assert.equal(renders, beforeHidden, 'a hidden source skips both light transport passes');
    lights.setFrame(frame, 16 / 9);
    lights.prepareRender(renderer, camera);
    assert.equal(cinemaLive.value, 1);
    assert.equal(renders, beforeHidden + 2);
    assert.equal(cinemaLightPrev.value, cinemaLightNext.value, 'resuming uses the fresh field immediately');
  } finally {
    lights.dispose();
    lights.setScreenLightStrength(0);
    assert.equal(strength.value, 5, 'retired lighting cannot change the gain');
    assert.ok(!scene.children.includes(lights.screen));
    geometry.dispose();
    standard.dispose();
    permanent.dispose();
    cove.dispose();
    frame.dispose();
  }
});

test('room ON/OFF controls both normal circuits while auto, safety and source state remain independent', () => {
  const room = new Group(), scene = new Scene(), geometry = new PlaneGeometry();
  const materials = Object.fromEntries(['cove', 'service', 'emergency'].map(kind => {
    const material = new MeshBasicMaterial({ color: 0xffffff }), mesh = new Mesh(geometry, material);
    mesh.userData.cinemaLightFixture = kind; room.add(mesh); return [kind, material];
  }));
  const safety = new MeshBasicMaterial({ color: 0xe4ad63 }); room.add(new Mesh(geometry, safety));
  const safetyColor = safety.color.clone(), source = new Texture(), camera = new Camera();
  const lights = createCinemaLighting(scene, room), shader = { uniforms: {}, fragmentShader: '', vertexShader: '' };
  lights.screen.material.onBeforeCompile(shader);
  const { cinemaLamps, cinemaSource, cinemaProjectorWhite, cinemaLive, cinemaSpill } = shader.uniforms;
  lights.setFrame(source, 16 / 9);
  const white = cinemaProjectorWhite.value, version = source.version;
  let time = 0;
  lights.update(time, camera);
  try {
    for (const [mode, expected] of [['arrival', [.92, 0, 0]], ['screening', [0, 0, 0]], ['service', [.12, 1.12, 0]]]) {
      lights.setArtificialLightingMode('auto'); lights.setMode(mode); time += 20; lights.update(time, camera);
      const automatic = cinemaLamps.value.toArray();
      expected.forEach((value, index) => assert.ok(Math.abs(automatic[index] - value) < 1e-10));
      const live = cinemaLive.value;
      lights.setArtificialLightingMode('on');
      assert.deepEqual(cinemaLamps.value.toArray(), [.92, 1.12, 0], `${mode} enables cove and normal ceiling lights`);
      assert.ok(materials.cove.color.r > .9 && materials.service.color.r > 1);
      const litSpill = cinemaSpill.value;
      lights.setArtificialLightingMode('off');
      assert.deepEqual(cinemaLamps.value.toArray(), [0, 0, 0], `${mode} disables both normal circuits`);
      assert.equal(materials.cove.color.r, 0); assert.equal(materials.service.color.r, 0);
      assert.ok(cinemaSpill.value < litSpill, 'physical screen wash follows the actual room illumination');
      lights.setArtificialLightingMode('auto');
      assert.deepEqual(cinemaLamps.value.toArray(), automatic, 'auto restores the selected operation mode');
      assert.equal(cinemaSource.value, source); assert.equal(source.version, version);
      assert.equal(cinemaProjectorWhite.value, white); assert.equal(cinemaLive.value, live);
      assert.ok(safety.color.equals(safetyColor), 'permanent step/exit guidance is not a normal circuit');
    }
    lights.setMode('emergency');
    const emergency = cinemaLamps.value.toArray();
    for (const mode of ['on', 'off', 'auto']) {
      lights.setArtificialLightingMode(mode);
      assert.deepEqual(cinemaLamps.value.toArray(), emergency);
      assert.equal(lights.artificialLightingMode, 'auto');
      assert.ok(materials.emergency.color.r > .9);
      assert.ok(safety.color.equals(safetyColor));
    }
  } finally {
    lights.dispose(); geometry.dispose(); safety.dispose(); source.dispose();
    Object.values(materials).forEach(material => material.dispose());
  }
});

test('metric panel UVs keep a 16 mm pitch after nonuniform and rotated instance transforms', () => {
  const geometry = new BoxGeometry();
  const origin = new Vector3();
  const u = new Vector3();
  const v = new Vector3();
  for (const scale of [[1, 1, 1], [2.91, 14, .18]]) {
    for (const angle of [0, .64]) {
      const matrix = new Matrix4().makeRotationY(angle).scale(new Vector3(...scale));
      const lengths = [0, 1, 2].map(axis => new Vector3().setFromMatrixColumn(matrix, axis).length());
      for (let face = 0; face < 6; face += 1) {
        const dimensions = face < 2 ? [lengths[2], lengths[1]] : face < 4 ? [lengths[0], lengths[2]] : [lengths[0], lengths[1]];
        origin.fromBufferAttribute(geometry.attributes.position, face * 4).applyMatrix4(matrix);
        u.fromBufferAttribute(geometry.attributes.position, face * 4 + 1).applyMatrix4(matrix);
        v.fromBufferAttribute(geometry.attributes.position, face * 4 + 2).applyMatrix4(matrix);
        const pitches = [u.distanceTo(origin), v.distanceTo(origin)]
          .map((length, axis) => length / (8 * 7.8125 * dimensions[axis]));
        for (const pitch of pitches) assert.ok(Math.abs(pitch - .016) < 1e-12);
      }
    }
  }
  geometry.dispose();
});

test('metric panel maps and bumps retain cinema lighting hooks across quality changes', () => {
  const finish = cinemaFinishes();
  const panel = finish.acoustic;
  assert.throws(() => applyCinemaMetricBoxUv(panel, 7.8125), /already configured/);
  assert.deepEqual(panel.map.repeat.toArray(), [1, 1]);
  assert.deepEqual(finish.seatFabric.map.repeat.toArray(), [1, 1]);
  assert.deepEqual(finish.drape.map.repeat.toArray(), [3.75, 4.25]);
  assert.deepEqual(finish.carpet.map.repeat.toArray(), [1, 1]);
  const legacy = new MeshStandardMaterial({ map: finish.drape.map });
  assert.throws(() => applyCinemaMetricBoxUv(legacy, 1), /unit sampler repeat/);
  const metricCompile = panel.onBeforeCompile;
  const metricKey = panel.customProgramCacheKey();
  const geometry = new BoxGeometry();
  const group = new Group();
  group.add(new InstancedMesh(geometry, panel, 1));
  const lights = createCinemaLighting(new Scene(), group);
  try {
    for (const high of [false, true, false, true]) {
      finish.setHighDetail(high);
      assert.equal(panel.bumpMap, high ? panel.map : null);
      if (high) assert.equal(panel.bumpScale, .0008);
      const shader = {
        uniforms: UniformsUtils.clone(ShaderLib.standard.uniforms),
        vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader,
      };
      panel.onBeforeCompile(shader, undefined);
      assert.equal(shader.vertexShader.split('uniform float cinemaMetricCycles;').length - 1, 1);
      assert.equal(shader.uniforms.cinemaMetricCycles.value, 7.8125);
      assert.ok(shader.vertexShader.includes('vMapUv = (mapTransform'));
      assert.ok(shader.vertexShader.includes('vBumpMapUv = (bumpMapTransform'));
      assert.ok(shader.vertexShader.includes('cinemaWorld ='));
      assert.ok(shader.fragmentShader.includes('cinemaArchitecturalLight'));
      assert.equal(panel.customProgramCacheKey(), `${metricKey}|cinema-lit-surfaces-v1`);
    }
  } finally {
    lights.dispose();
    assert.equal(panel.onBeforeCompile, metricCompile);
    legacy.dispose();
    geometry.dispose();
    const textures = new Set();
    for (const material of Object.values(finish)) if (material instanceof MeshStandardMaterial) {
      if (material.map) textures.add(material.map);
      material.dispose();
    }
    for (const texture of textures) texture.dispose();
    finish.box.dispose();
  }
});

test('speaker grille coverage has physical pitch, independent linear height and a single alpha premultiplication', () => {
  const finish = cinemaSpeakerFinishes();
  try {
    const [map, height] = finish.textures;
    assert.notStrictEqual(map.source, height.source);
    assert.deepEqual(map.repeat.toArray(), [1, 1]);
    assert.equal(map.colorSpace, '');
    assert.equal(height.colorSpace, '');
    assert.equal(map.premultiplyAlpha, false);
    assert.equal(finish.grille.premultipliedAlpha, true);
    assert.equal(finish.grille.transparent, true);
    assert.equal(finish.grille.depthWrite, false);
    assert.equal(finish.grille.depthTest, true);
    assert.equal(finish.grille.alphaTest, 0);
    assert.equal(finish.grille.alphaHash, false);
    const data = map.image.data;
    let alphaSum = 0;
    for (let index = 3; index < data.length; index += 4) alphaSum += data[index] / 255;
    const areaOpening = 1 - alphaSum / (512 * 512);
    const idealOpening = Math.PI * (CINEMA_SPEAKER_GRILLE.diameter / 2) ** 2 / CINEMA_SPEAKER_GRILLE.pitch ** 2;
    assert.ok(Math.abs(areaOpening - idealOpening) < .002);
    assert.equal(CINEMA_SPEAKER_GRILLE.period / CINEMA_SPEAKER_GRILLE.pitch, 8);
    for (const coated of [finish.cabinet, finish.metal, finish.grille, finish.backing]) assert.equal(coated.metalness, 0);
    assert.equal(finish.fixings.metalness, 1);
  } finally {
    for (const texture of finish.textures) texture.dispose();
    for (const material of [finish.cabinet, finish.metal, finish.grille, finish.backing, finish.fixings]) material.dispose();
  }
});

test('generated upholstery shades stay inside their intended byte range instead of wrapping to black', () => {
  const finish = cinemaFinishes();
  const map = finish.seatFabric.map;
  try {
    assert.strictEqual(map.source, finish.drape.map.source);
    let minimum = 255;
    let maximum = 0;
    for (let index = 0; index < map.image.data.length; index += 4) {
      const value = map.image.data[index];
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
      assert.equal(map.image.data[index + 3], 255);
    }
    // The generator's darker yarn is 143+32, its mottle is at least -11,
    // and its grain is nonnegative. Bright values may saturate, not wrap.
    assert.ok(minimum >= 164);
    assert.equal(maximum, 255);
  } finally {
    const textures = new Set();
    for (const material of Object.values(finish)) if (material instanceof MeshStandardMaterial) {
      if (material.map) textures.add(material.map);
      material.dispose();
    }
    for (const texture of textures) texture.dispose();
    finish.box.dispose();
  }
});

test('dimensioned grille UVs and alpha output retain the production lighting hook at both qualities', () => {
  const group = new Group();
  const finish = createCinemaSpeakerEquipment(group);
  const originalCompile = finish.grille.onBeforeCompile;
  const lights = createCinemaLighting(new Scene(), group);
  const geometries = new Set();
  const materials = new Set();
  try {
    let frontInstances = 0;
    let backingInstances = 0;
    group.traverse(mesh => {
      if (!(mesh instanceof InstancedMesh)) return;
      if (mesh.name === 'Opaque cinema speaker grille backing') backingInstances += mesh.count;
      if (mesh.name !== 'Recessed cinema speaker grilles') return;
      frontInstances += mesh.count;
      const { position, uv } = mesh.geometry.attributes;
      for (let index = 0; index < position.count; index += 1) {
        assert.ok(Math.abs(uv.getX(index) * .04 - position.getX(index)) < 1e-7);
        assert.ok(Math.abs(uv.getY(index) * .04 - position.getY(index)) < 1e-7);
      }
    });
    assert.equal(frontInstances, 48);
    assert.equal(backingInstances, 48);
    for (const high of [false, true, false, true, false]) {
      finish.setHighDetail(high);
      assert.equal(finish.grille.bumpMap, high ? finish.textures[1] : null);
      assert.equal(finish.grille.map, finish.textures[0]);
      const shader = { uniforms: UniformsUtils.clone(ShaderLib.standard.uniforms),
        vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
      finish.grille.onBeforeCompile(shader, undefined);
      assert.ok(shader.vertexShader.includes('cinemaWorld ='));
      assert.ok(shader.fragmentShader.includes('cinemaArchitecturalLight'));
      assert.equal(shader.fragmentShader.split('#include <opaque_fragment>').length - 1, 1);
      assert.equal(shader.fragmentShader.split('#include <premultiplied_alpha_fragment>').length - 1, 1);
    }
  } finally {
    lights.dispose();
    assert.equal(finish.grille.onBeforeCompile, originalCompile);
    group.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return;
      geometries.add(mesh.geometry); materials.add(mesh.material);
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
    for (const texture of finish.textures) texture.dispose();
    for (const material of materials) material.dispose();
    for (const geometry of geometries) geometry.dispose();
  }
});

test('auditorium owns the detached grille height texture through light quality and repeated disposal', () => {
  const originalDocument = globalThis.document;
  globalThis.document = { createElement() { return { getContext() {
    return new Proxy({}, { get: () => () => undefined });
  } }; } };
  let auditorium;
  try {
    auditorium = createCinemaAuditorium();
    auditorium.setQuality('high');
    const mesh = auditorium.group.getObjectByName('Recessed cinema speaker grilles');
    const map = mesh.material.map;
    const height = mesh.material.bumpMap;
    const cloth = auditorium.group.getObjectByName('Woven back cushions').material.map;
    const drape = auditorium.group.getObjectByName('Side drapery and folds').material.map;
    assert.ok(map && height && map !== height);
    let mapDisposals = 0;
    let heightDisposals = 0;
    let clothDisposals = 0;
    let drapeDisposals = 0;
    map.addEventListener('dispose', () => { mapDisposals += 1; });
    height.addEventListener('dispose', () => { heightDisposals += 1; });
    cloth.addEventListener('dispose', () => { clothDisposals += 1; });
    drape.addEventListener('dispose', () => { drapeDisposals += 1; });
    auditorium.setQuality('light');
    assert.equal(mesh.material.bumpMap, null);
    auditorium.dispose();
    auditorium.dispose();
    auditorium.setQuality('high');
    assert.equal(mesh.material.bumpMap, null);
    assert.equal(mapDisposals, 1);
    assert.equal(heightDisposals, 1);
    assert.equal(clothDisposals, 1);
    assert.equal(drapeDisposals, 1);
  } finally {
    auditorium?.dispose();
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
});

test('rounded upholstery retains the existing shape and normals while flat charts use physical metres', () => {
  const unit = new RoundedBoxGeometry(1, 1, 1, 1, .2);
  const point = new Vector3();
  const expected = new Vector3();
  let flatEdges = 0;
  let minimumCurvedScale = Infinity;
  let maximumCurvedScale = 0;
  try {
    for (const size of [[.610, .633, .160], [.593, .385, .142], [.610 * .98, .633, .160], [.593 * .98, .385, .142]]) {
      const geometry = cinemaUpholsteryGeometry(unit, size, .2, CINEMA_WEAVE_PERIOD);
      const { position, normal, uv } = geometry.attributes;
      try {
        for (let index = 0; index < position.count; index += 1) {
          expected.fromBufferAttribute(unit.attributes.position, index).multiply(new Vector3(...size));
          assert.ok(point.fromBufferAttribute(position, index).distanceTo(expected) < 1e-7);
          expected.fromBufferAttribute(unit.attributes.normal, index).divide(new Vector3(...size)).normalize();
          assert.ok(point.fromBufferAttribute(normal, index).distanceTo(expected) < 1e-7);
        }
        for (const group of geometry.groups) for (let offset = group.start; offset < group.start + group.count; offset += 3) {
          const axis = Math.floor(group.materialIndex / 2);
          const p = [0, 1, 2].map(vertex => new Vector3().fromBufferAttribute(position, offset + vertex));
          const du1 = (uv.getX(offset + 1) - uv.getX(offset)) * CINEMA_WEAVE_PERIOD;
          const dv1 = (uv.getY(offset + 1) - uv.getY(offset)) * CINEMA_WEAVE_PERIOD;
          const du2 = (uv.getX(offset + 2) - uv.getX(offset)) * CINEMA_WEAVE_PERIOD;
          const dv2 = (uv.getY(offset + 2) - uv.getY(offset)) * CINEMA_WEAVE_PERIOD;
          const determinant = du1 * dv2 - du2 * dv1;
          if (Math.abs(determinant) > 1e-15) {
            const edge1 = p[1].clone().sub(p[0]);
            const edge2 = p[2].clone().sub(p[0]);
            const u = edge1.clone().multiplyScalar(dv2).addScaledVector(edge2, -dv1).divideScalar(determinant);
            const v = edge2.clone().multiplyScalar(du1).addScaledVector(edge1, -du2).divideScalar(determinant);
            const a = u.lengthSq();
            const b = u.dot(v);
            const c = v.lengthSq();
            const discriminant = Math.hypot(a - c, 2 * b);
            minimumCurvedScale = Math.min(minimumCurvedScale, Math.sqrt(Math.max(0, (a + c - discriminant) / 2)));
            maximumCurvedScale = Math.max(maximumCurvedScale, Math.sqrt((a + c + discriminant) / 2));
          }
          for (let vertex = 0; vertex < 3; vertex += 1) {
            const a = offset + vertex;
            const b = offset + (vertex + 1) % 3;
            if (Math.abs(unit.attributes.normal.getComponent(a, axis)) < .999999
              || Math.abs(unit.attributes.normal.getComponent(b, axis)) < .999999) continue;
            const physical = point.fromBufferAttribute(position, a).distanceTo(expected.fromBufferAttribute(position, b));
            const mapped = Math.hypot(uv.getX(a) - uv.getX(b), uv.getY(a) - uv.getY(b)) * CINEMA_WEAVE_PERIOD;
            assert.ok(Math.abs(physical - mapped) < 1e-7);
            flatEdges += 1;
          }
        }
      } finally { geometry.dispose(); }
    }
    assert.equal(flatEdges, 240);
    // Curved native charts compress/stretch locally; these bounds describe the
    // existing four shapes rather than claiming an isometric spherical unwrap.
    assert.ok(minimumCurvedScale > .49 && maximumCurvedScale < 1.16);
  } finally { unit.dispose(); }
});

test('upholstery metadata belongs to each clone and does not alter the original unit metadata', () => {
  const unit = new RoundedBoxGeometry(1, 1, 1, 1, .2);
  const original = { source: 'unit cushion' };
  unit.userData = original;
  const first = cinemaUpholsteryGeometry(unit, [.610, .633, .160], .2, CINEMA_WEAVE_PERIOD);
  const second = cinemaUpholsteryGeometry(unit, [.58114, .385, .142], .2, CINEMA_WEAVE_PERIOD);
  try {
    assert.strictEqual(unit.userData, original);
    assert.deepEqual(unit.userData, { source: 'unit cushion' });
    assert.notStrictEqual(first.userData, second.userData);
    assert.notStrictEqual(first.userData, original);
    assert.notStrictEqual(second.userData, original);
    assert.deepEqual(first.userData.cinemaUpholstery.dimensions, [.610, .633, .160]);
    assert.deepEqual(second.userData.cinemaUpholstery.dimensions, [.58114, .385, .142]);
  } finally { first.dispose(); second.dispose(); unit.dispose(); }
});

test('seat-specific transforms preserve the drape and floor consumers and wall holes stay opaque at 512 pixels', () => {
  const finish = cinemaFinishes();
  const group = new Group();
  createCinemaSeats(group, finish);
  try {
    assert.notStrictEqual(finish.seatFabric.map, finish.drape.map);
    assert.strictEqual(finish.seatFabric.map.source, finish.drape.map.source);
    assert.deepEqual(finish.seatFabric.map.repeat.toArray(), [1, 1]);
    assert.deepEqual(finish.drape.map.repeat.toArray(), [3.75, 4.25]);
    assert.deepEqual(finish.carpet.map.repeat.toArray(), [1, 1]);
    assert.strictEqual(finish.carpet.map, finish.aisle.map);
    const sourceIndices = new Map();
    const cushionMetadata = new Set();
    group.traverse(mesh => {
      const indices = mesh.userData.cinemaSeatSourceIndices;
      if (!indices) return;
      if (mesh.name === 'Woven back cushions') {
        cushionMetadata.add(mesh.geometry.userData);
        mesh.geometry.computeBoundingBox();
        const size = mesh.geometry.boundingBox.getSize(new Vector3()).toArray();
        size.forEach((value, axis) => assert.ok(Math.abs(value
          - mesh.geometry.userData.cinemaUpholstery.dimensions[axis]) < 1e-7));
      }
      const collected = sourceIndices.get(mesh.name) ?? [];
      collected.push(...indices);
      sourceIndices.set(mesh.name, collected);
    });
    assert.equal(cushionMetadata.size, 4);
    for (const [name, count] of [['Woven back cushions', 1176], ['Stitched crown seams', 588]]) {
      const indices = sourceIndices.get(name).sort((a, b) => a - b);
      assert.deepEqual(indices, Array.from({ length: count }, (_, index) => index));
    }
    finish.setHighDetail(true);
    assert.equal(finish.seatFabric.bumpMap, finish.seatFabric.map);
    assert.equal(finish.seatFabric.bumpScale, .0002);
    assert.equal(finish.drape.bumpMap, null);
    assert.equal(finish.carpet.bumpScale, .018);
    assert.equal(finish.aisle.bumpScale, .020);
    assert.equal(finish.acoustic.bumpScale, .0008);
    const map = finish.acoustic.map;
    assert.equal(map.image.width, 512);
    assert.equal(map.image.height, 512);
    const cells = CINEMA_ACOUSTIC_PATTERN.cells;
    assert.equal(map.image.width / cells, 64);
    for (let index = 3; index < map.image.data.length; index += 4) assert.equal(map.image.data[index], 255);
    const coreAlong = axis => {
      let count = 0;
      for (let pixel = 0; pixel < 64; pixel += 1) {
        const x = axis === 0 ? pixel : 32;
        const y = axis === 1 ? pixel : 32;
        if (map.image.data[(y * 512 + x) * 4] < 110) count += 1;
      }
      return count;
    };
    const width = coreAlong(0);
    const height = coreAlong(1);
    assert.ok(width >= 18 && width <= 21 && Math.abs(width - height) <= 1);
  } finally {
    const geometries = new Set([finish.box]);
    const materials = new Set();
    const textures = new Set();
    group.traverse(mesh => {
      if (!(mesh instanceof Mesh)) return;
      geometries.add(mesh.geometry); materials.add(mesh.material);
      if (mesh instanceof InstancedMesh) mesh.dispose();
    });
    for (const material of Object.values(finish)) if (material instanceof MeshStandardMaterial) materials.add(material);
    for (const material of materials) { if (material.map) textures.add(material.map); if (material.bumpMap) textures.add(material.bumpMap); material.dispose(); }
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
  }
});


test('cinema screen substrate closes its back and edges inside the existing frame', () => {
  const originalDocument = globalThis.document;
  let auditorium;
  try {
    globalThis.document = { createElement() { return { getContext() {
      return new Proxy({}, { get: () => () => undefined });
    } }; } };
    auditorium = createCinemaAuditorium();
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
  }
  const scene = new Scene();
  scene.add(auditorium.group);
  const substrate = auditorium.group.getObjectByName('Opaque cinema screen substrate');
  const frame = auditorium.group.getObjectByName('Low-reflection proscenium and screen frame');
  const lighting = createCinemaLighting(scene, auditorium.group);
  let geometryDisposals = 0, materialDisposals = 0, hiddenDisposals = 0, instanceDisposals = 0;
  try {
    assert.ok(substrate instanceof InstancedMesh && frame instanceof InstancedMesh);
    assert.equal(substrate.count, 1);
    assert.ok(Array.isArray(substrate.material));
    const [surface, hiddenFront] = substrate.material;
    assert.ok(surface instanceof MeshStandardMaterial);
    assert.equal(hiddenFront.visible, false);
    assert.equal(surface.visible, true);
    assert.notStrictEqual(substrate.geometry, frame.geometry);
    assert.equal(frame.geometry.index.count, 36);
    assert.equal(frame.geometry.groups.length, 6);
    assert.equal(substrate.geometry.index.count, 36);
    assert.deepEqual(substrate.geometry.groups, [
      { start: 0, count: 30, materialIndex: 0 }, { start: 30, count: 6, materialIndex: 1 },
    ]);
    const visibleGroups = substrate.geometry.groups.filter(group => substrate.material[group.materialIndex].visible);
    assert.equal(visibleGroups.length, 1);
    assert.equal(visibleGroups[0].count, 30);
    for (let i = 30; i < 36; i++) {
      const vertex = substrate.geometry.index.getX(i);
      assert.equal(substrate.geometry.attributes.normal.getZ(vertex), 1);
      assert.equal(substrate.geometry.attributes.position.getZ(vertex), .5);
    }
    const projection = scene.getObjectByName('Thirty-metre cinema projection screen');
    assert.equal(projection.renderOrder, 0);
    assert.equal(substrate.renderOrder, -1);
    for (const material of [surface, projection.material]) {
      assert.equal(material.depthTest, true);
      assert.equal(material.depthWrite, true);
      assert.equal(material.depthFunc, LessEqualDepth);
      assert.equal(material.polygonOffset, false);
    }
    assert.ok(surface instanceof MeshStandardMaterial);
    assert.equal(surface.transparent, false);
    assert.equal(surface.opacity, 1);
    assert.equal(surface.emissive.getHex(), 0);
    assert.equal(surface.map, null);
    assert.equal(surface.roughness, .97);
    assert.equal(surface.color.getHex(), 0x101114);
    const shader = { uniforms: {}, vertexShader: ShaderLib.standard.vertexShader, fragmentShader: ShaderLib.standard.fragmentShader };
    surface.onBeforeCompile(shader, {});
    assert.ok(shader.fragmentShader.includes('cinemaIncident'));
    assert.ok(!shader.fragmentShader.includes('cinemaSource'));
    const [x, y, z, width, height, depth] = cinemaScreenSubstrateBox();
    const box = new Box3(new Vector3(x-width/2, y-height/2, z-depth/2), new Vector3(x+width/2, y+height/2, z+depth/2));
    assert.ok(Math.abs(box.max.z - (CINEMA_SCREEN.z - .0005)) < 1e-12);
    assert.ok(Math.abs(box.min.z - (CINEMA_SCREEN.z - .0017)) < 1e-12);
    assert.equal(depth, CINEMA_SCREEN_SUBSTRATE.thickness);
    assert.ok(width * height * depth > 0);
    // The actual frame instances retain their old dimensions and overlap the membrane by 1 mm.
    const matrix = new Matrix4(), local = new Box3(new Vector3(-.5,-.5,-.5), new Vector3(.5,.5,.5));
    const contacts = [];
    for (let i = 0; i < frame.count; i++) {
      frame.getMatrixAt(i, matrix);
      const actual = local.clone().applyMatrix4(matrix);
      if (actual.intersectsBox(box)) contacts.push(actual.intersect(box));
    }
    assert.equal(contacts.length, 4);
    for (const contact of contacts) {
      const size = contact.getSize(new Vector3());
      assert.ok(size.x > 0 && size.y > 0 && size.z > .00119);
      assert.ok(Math.abs(Math.min(size.x, size.y) - .001) < 2e-6);
    }
    scene.updateMatrixWorld(true);
    const ray = (origin, direction, objects = [scene]) => new Raycaster(new Vector3(...origin), new Vector3(...direction)).intersectObjects(objects, true);
    const physicalFront = ray([0, CINEMA_SCREEN.center, .65], [0,0,-1], [substrate]);
    assert.strictEqual(physicalFront[0].object, substrate);
    assert.equal(physicalFront[0].face.materialIndex, 1);
    assert.ok(Math.abs(physicalFront[0].point.z - box.max.z) < 1e-8);
    const front = ray([0, CINEMA_SCREEN.center, .65], [0,0,-1]);
    assert.equal(front[0].object.name, 'Thirty-metre cinema projection screen');
    assert.ok(Math.abs(front[0].point.z - CINEMA_SCREEN.z) < 1e-12);
    for (const [u,v] of [[0,0],[-1,0],[1,0],[0,-1],[0,1],[-1,-1],[1,1]]) {
      const px = u * (CINEMA_SCREEN.width/2 - .0001), py = CINEMA_SCREEN.center + v * (CINEMA_SCREEN.height/2 - .0001);
      const back = ray([px,py,-.35], [0,0,1]);
      assert.strictEqual(back[0].object, substrate);
      assert.ok(Math.abs(back[0].point.z - box.min.z) < 1e-8);
    }
    // All four thin edge faces exist even where the frame hides them from normal seats.
    for (const [origin, direction] of [
      [[box.min.x-.1,y,z],[1,0,0]], [[box.max.x+.1,y,z],[-1,0,0]],
      [[0,box.min.y-.1,z],[0,1,0]], [[0,box.max.y+.1,z],[0,-1,0]],
    ]) assert.strictEqual(ray(origin, direction, [substrate])[0].object, substrate);
    substrate.geometry.addEventListener('dispose', () => geometryDisposals++);
    surface.addEventListener('dispose', () => materialDisposals++);
    hiddenFront.addEventListener('dispose', () => hiddenDisposals++);
    substrate.addEventListener('dispose', () => instanceDisposals++);
  } finally {
    lighting.dispose();
    auditorium.dispose();
    auditorium.dispose();
  }
  assert.deepEqual([geometryDisposals, materialDisposals, hiddenDisposals, instanceDisposals], [1,1,1,1]);
  assert.equal(auditorium.group.children.length, 0);
});


test('floor grain preserves pile-scale contrast without coherent sinusoidal texture bands', () => {
  const finish = cinemaFinishes();
  try {
    const map = finish.carpet.map;
    assert.strictEqual(map, finish.aisle.map);
    assert.deepEqual([map.image.width, map.image.height], [128,128]);
    assert.deepEqual(map.repeat.toArray(), [1,1]);
    assert.equal(map.anisotropy, 4);
    const bytes = map.image.data, values = [];
    for (let i = 0; i < bytes.length; i += 4) {
      assert.equal(bytes[i], bytes[i+1]);
      assert.equal(bytes[i], bytes[i+2]);
      assert.equal(bytes[i+3], 255);
      values.push(bytes[i]);
    }
    assert.equal(Math.min(...values), 188);
    assert.equal(Math.max(...values), 207);
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    assert.ok(mean > 197 && mean < 199);
    // Regression frequencies of the former 73.5/147 mm mottling and 18.4/36.8 mm tuft waves.
    for (const [kx,ky] of [[4,2],[4,-2],[16,40],[16,56]]) {
      let real = 0, imaginary = 0;
      for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
        const value = values[y*128+x] - mean, phase = 2*Math.PI*(kx*x+ky*y)/128;
        real += value*Math.cos(phase); imaginary += value*Math.sin(phase);
      }
      assert.ok(2*Math.hypot(real,imaginary)/values.length < .5, `coherent floor band ${kx}/${ky}`);
    }
    finish.setHighDetail(true);
    assert.strictEqual(finish.carpet.bumpMap, map);
    assert.strictEqual(finish.aisle.bumpMap, map);
    assert.deepEqual([finish.carpet.bumpScale, finish.aisle.bumpScale], [.018,.020]);
    assert.deepEqual([finish.carpet.roughness, finish.aisle.roughness], [.98,.98]);
  } finally {
    const textures = new Set();
    for (const value of Object.values(finish)) {
      if (value instanceof MeshStandardMaterial) {
        if (value.map) textures.add(value.map);
        if (value.bumpMap) textures.add(value.bumpMap);
        value.dispose();
      } else if (value instanceof BoxGeometry) value.dispose();
    }
    for (const texture of textures) texture.dispose();
  }
});
