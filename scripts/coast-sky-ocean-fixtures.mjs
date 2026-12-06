import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as THREE from 'three';

const sourceRoot = new URL('../src/', import.meta.url).href;
const worldRoot = new URL('../src/coast/world/', import.meta.url);
const baselineScheme = 'lumen-atomic-baseline:';
const names = ['coastOcean', 'coastAtmosphere', 'coastSky', 'coastMilkyWay'];
const terrainURL = new URL('../src/coast/terrain.ts', import.meta.url).href;
const groundURL = 'data:text/javascript,' + encodeURIComponent(`
export { coastRandom, SEA_LEVEL } from ${JSON.stringify(terrainURL)};
export const groundHeight = (x,z) => .000007*x*x+.000013*z*z+.000002*x*z-2.19;
`);

/** No renderer, network or DOM: all image requests return owned synthetic textures. */
export async function loadAtomicModules({ baselineRoot, groundFixture = false } = {}) {
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const old = context.parentURL?.startsWith(baselineScheme);
      const parent = old ? new URL(context.parentURL.slice(baselineScheme.length), worldRoot).href : context.parentURL;
      if (old && names.some(name => specifier === `./${name}`)) return { url: `${baselineScheme}${specifier.slice(2)}.ts`, shortCircuit: true };
      if (groundFixture && parent === new URL('coastOcean.ts', worldRoot).href && specifier === '../terrain') return { url: groundURL, shortCircuit: true };
      const nextContext = old ? { ...context, parentURL: parent } : context;
      if (parent?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, nextContext);
      return nextResolve(specifier, nextContext);
    },
    load(url, context, nextLoad) {
      if (url.startsWith(baselineScheme)) {
        assert.ok(baselineRoot, 'Independent baseline modules need an explicit immutable root');
        return { format: 'module', shortCircuit: true,
          source: stripTypeScriptTypes(readFileSync(join(baselineRoot, url.slice(baselineScheme.length)), 'utf8'), { mode: 'transform' }) };
      }
      const result = nextLoad(url, context);
      if (url === new URL('coastSurface.ts', worldRoot).href) return { ...result, format: 'module',
        source: stripTypeScriptTypes(String(result.source).replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) };
      return result;
    },
  });
  try {
    const current = {};
    for (const name of names) Object.assign(current, await import(new URL(`${name}.ts`, worldRoot).href));
    const baseline = {};
    if (baselineRoot) for (const name of names) Object.assign(baseline, await import(`${baselineScheme}${name}.ts`));
    return { current, baseline };
  } finally { hooks.deregister(); }
}

export const bytes = array => Buffer.from(array.buffer, array.byteOffset, array.byteLength);
export function equalBytes(a, b, message) {
  assert.equal(a.constructor, b.constructor, message);
  assert.equal(Buffer.compare(bytes(a), bytes(b)), 0, message);
}

/** Observe construction/disposal through existing Three APIs without changing generated values. */
export function trackAtomicResources(t) {
  const geometries = new Set(), materials = new Set(), textures = new Set(), targetsDisposed = [];
  const disposed = new Map(), loads = [];
  const originals = [];
  function wrap(prototype, name, wrapper) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    Object.defineProperty(prototype, name, { ...descriptor, value: wrapper(prototype[name]) });
    originals.push(() => { if (descriptor) Object.defineProperty(prototype, name, descriptor); else delete prototype[name]; });
  }
  const watchDispose = original => function (...args) {
    disposed.set(this, (disposed.get(this) ?? 0) + 1); return original.apply(this, args);
  };
  wrap(THREE.BufferGeometry.prototype, 'setAttribute', original => function (...args) { geometries.add(this); return original.apply(this, args); });
  wrap(THREE.Material.prototype, 'setValues', original => function (...args) {
    if (args[0] !== undefined) materials.add(this); return original.apply(this, args);
  });
  for (const prototype of [THREE.BufferGeometry.prototype, THREE.Material.prototype, THREE.Texture.prototype]) wrap(prototype, 'dispose', watchDispose);
  wrap(THREE.RenderTarget.prototype, 'dispose', original => function (...args) { targetsDisposed.push(this); return original.apply(this, args); });
  wrap(THREE.TextureLoader.prototype, 'load', () => function (path) {
    const texture = new THREE.Texture(); texture.name = String(path).split('/').at(-1);
    textures.add(texture); loads.push(texture.name); return texture;
  });
  const update = Object.getOwnPropertyDescriptor(THREE.Texture.prototype, 'needsUpdate');
  Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', { ...update, set(value) {
    if (value) textures.add(this); update.set.call(this, value);
  } });
  originals.push(() => Object.defineProperty(THREE.Texture.prototype, 'needsUpdate', update));
  t.after(() => { for (const restore of originals.reverse()) restore(); });
  return { geometries, materials, textures, disposed, targetsDisposed, loads };
}

export function borrowedAtmosphere() {
  const vector = value => ({ value }), color = () => vector(new THREE.Color(.2, .3, .4));
  return { sun: vector(new THREE.Vector3(.5, .6, -.4).normalize()), sky: vector(new THREE.DataTexture(new Uint16Array(4), 1, 1)),
    skyBakedSunY: vector(.6), solarColor: color(), night: vector(0), moonVisible: vector(1), surfaceLight: color(),
    nightHorizon: color(), nightZenith: color(), nightGlow: color(), nightGlowDirection: vector(new THREE.Vector3(0, 0, -1)),
    starVisibility: vector(1), aerialDistanceScale: vector(1), submersion: vector(0), setTimeOfDay() {} };
}

export function finish(steps) {
  let yields = 0;
  while (true) { const next = steps.next(); if (next.done) return { value: next.value, yields }; ++yields; }
}

export function disposeOcean(ocean) {
  const material = ocean.mesh.material;
  const maps = new Set(Object.values(material.uniforms).map(uniform => uniform.value).filter(value => value instanceof THREE.Texture));
  maps.delete(ocean.mesh.getRenderTarget().texture);
  maps.delete(material.uniforms.uCoastSky?.value);
  ocean.mesh.dispose(); ocean.mesh.geometry.dispose();
  for (const map of maps) map.dispose();
}
