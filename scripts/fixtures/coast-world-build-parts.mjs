import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture, Vector3 } from 'three';

// Tiny deterministic component stand-ins test only the real world's assembly,
// cancellation and ownership. Actual geometry builders have separate byte tests.
export const state = { events: [], owned: [], fail: undefined, sceneryRequests: 0, sceneryLoads: [], sceneryDisposals: 0, ignoreSceneryAbort: false };
export function reset() { state.events.length = 0; state.owned.length = 0; state.fail = undefined; state.sceneryRequests = 0;
  state.sceneryLoads.length = 0; state.sceneryDisposals = 0; state.ignoreSceneryAbort = false; }
function own(value, name) {
  const entry = { value, name, disposals: 0 }; state.owned.push(entry);
  value.addEventListener('dispose', () => { entry.disposals++; }); return value;
}
function mark(name) { state.events.push(name); if (state.fail === name) throw new Error('Synthetic component failure'); }
function mesh(name, map) {
  mark(name);
  const value = new Mesh(own(new BoxGeometry(), `${name}:geometry`), own(new MeshStandardMaterial({ map }), `${name}:material`));
  value.name = name; return value;
}
function group(name, map) { const value = new Group(); value.name = name; value.add(mesh(name, map)); return value; }
export const COAST_FALLS = [], COAST_REST_SITES = [], UPLAND_FALL = {}, SEA_LEVEL = 0;
export const COAST_SUN_DIRECTION = new Vector3(0, 1, 0), SEA_WATER_SCATTER = 0, STREAM_WATER_SCATTER = 0;
export const coastPlantingDistance = () => Infinity, coastTrailDistance = () => Infinity, forestStreamDistance = () => Infinity;
export const groundHeight = () => 0, groundSlope = () => 0, inlandWaterLevel = () => undefined;
export const smoothstep = () => 0, coastRandom = () => () => .5;
export function createCoastAtmosphere() { mark('atmosphere'); return { sky: { value: own(new Texture(), 'skyTexture') } }; }
export function* createCoastAtmosphereSteps() {
  const value = createCoastAtmosphere(); let complete = false;
  try { yield; complete = true; return value; } finally { if (!complete) value.sky.value.dispose(); }
}
export function createCoastBirdLife() { return { group: group('birds') }; }
export function createCoastSky() { return { dome: mesh('sky'), clouds: mesh('clouds'), dispose() {} }; }
export function* createCoastSkySteps() { return createCoastSky(); }
export function loadCoastTexture(name) { mark(name); return own(new Texture(), name); }
export function* createCoastTerrainSteps(rock) {
  const value = mesh('terrain', rock), mossRock = own(new Texture(), 'mossRock'); let complete = false;
  try {
    yield; yield;
    if (state.fail === 'terrain-after-checkpoint') throw new Error('Synthetic component failure');
    complete = true; return { mesh: value, mossRock, preparationTextures: [rock, mossRock], setQuality() {}, disposeTextures() {} };
  } finally { if (!complete) { value.geometry.dispose(); value.material.dispose(); mossRock.dispose(); } }
}
export const createCoastTerrain = () => {};
export function createForestRocks(map) { return group('forestRocks', map); }
function water(name) { const value = mesh(name); value.dispose = () => { state.events.push(`${name}:special-dispose`); }; return { mesh: value, setQuality() {} }; }
export const createCoastOcean = () => water('ocean'), createUplandLake = () => water('lake');
export function* createCoastOceanSteps() { return createCoastOcean(); }
export function* createCoastVegetationSteps() {
  const value = group('vegetation'); let complete = false;
  try { yield; complete = true; return Object.assign(value, { setQuality() {}, disposeTextures() {},
    texturePreparationLevels: () => [], preparationTexturesFor: () => [] }); }
  finally { if (!complete) { value.children[0].geometry.dispose(); value.children[0].material.dispose(); value.clear(); } }
}
export const createCoastVegetation = () => {};
export const createInariTrail = map => ({ group: group('trail', map) });
export function* createInariTrailSteps(map) { return createInariTrail(map); }
export const createForestWater = () => group('forestWater'), createCoastSeagrass = () => group('seagrass');
export const createCreekFlowers = () => group('flowers'), createCoastRestAreas = (_, map) => group('rest', map);
export const createUplandTrailDetails = (_, map) => group('details', map), createWaterfalls = () => ({ group: group('falls') });
export function* createWaterfallsSteps() { return createWaterfalls(); }
export function createCoastLighting() { mark('lighting'); return { setQuality() {}, dispose() {}, addScenery() { mark('scenery-lit'); } }; }
export function loadCoastScenery({ signal }) {
  state.sceneryRequests++;
  // Keep requests pending until world.dispose; real pack late/failure ownership
  // is tested against GLTFLoader in coast-scenery-assets.test.mjs.
  return new Promise((resolve, reject) => {
    state.sceneryLoads.push({ resolve, reject, signal });
    signal.addEventListener('abort', () => { if (!state.ignoreSceneryAbort) reject(signal.reason); }, { once: true });
  });
}
export function disposeCoastScenery(_scenery, root) {
  state.sceneryDisposals++;
  root?.traverse(value => { if (value.isMesh) { value.geometry.dispose(); value.material.dispose(); } }); root?.clear();
}
export const createCoastLandmarks = () => ({ group: group('landmarks') });
