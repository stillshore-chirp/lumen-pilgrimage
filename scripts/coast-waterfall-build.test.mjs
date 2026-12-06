import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Color, Group, Mesh, ShaderMaterial, Texture, Vector3 } from 'three';

const root = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL?.startsWith(root) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier) ? `${specifier}.ts` : specifier, context);
} });
const { createWaterfalls, createWaterfallsSteps } = await import('../src/coast/world/coastWaterfall.ts');
const { createCascadeGeometry } = await import('../src/coast/world/coastCascadeGeometry.ts');
const { COAST_FALLS } = await import('../src/coast/terrain.ts');
const { disposeSceneDrawables } = await import('../src/coast/disposeSceneDrawables.ts');
hooks.deregister();

function inputs() {
  const borrowed = new Texture(), time = { value: 7.25 };
  const atmosphere = { sun: { value: new Vector3(.4, .7, .2) }, surfaceLight: { value: new Color(.8, .7, .6) },
    night: { value: 0 }, submersion: { value: 0 }, sky: { value: borrowed } };
  return { time, atmosphere, borrowed };
}
const bytes = value => Buffer.from(value.buffer, value.byteOffset, value.byteLength);
function equalGeometry(actual, expected) {
  assert.deepEqual(Object.keys(actual.attributes), Object.keys(expected.attributes));
  for (const name of Object.keys(expected.attributes)) {
    assert.equal(actual.attributes[name].itemSize, expected.attributes[name].itemSize);
    assert.equal(Buffer.compare(bytes(actual.attributes[name].array), bytes(expected.attributes[name].array)), 0, name);
  }
  assert.equal(Buffer.compare(bytes(actual.index.array), bytes(expected.index.array)), 0);
}

test('the first completed fall keeps the independent cascade primitive bytes, shared uniforms and child order', () => {
  const f = inputs(), fall = COAST_FALLS[0], expected = createCascadeGeometry(fall, 0), actual = createWaterfalls([fall], f.time, f.atmosphere);
  try {
    equalGeometry(actual.group.children[0].geometry, expected.geometry);
    assert.equal(actual.group.children[0].material.uniforms.uTime, f.time);
    assert.equal(actual.group.children[0].material.uniforms.uLight, f.atmosphere.surfaceLight);
    assert.deepEqual(actual.group.children.slice(-2).map(value => value.name), ['Ballistic cascade droplets', 'Drifting waterfall spray and spectral scattering']);
    actual.update(23.75); assert.equal(f.time.value, 23.75);
    assert.equal(actual.group.children[0].renderOrder, 1);
  } finally { expected.geometry.dispose(); disposeSceneDrawables(actual.group); f.borrowed.dispose(); }
});

for (const mode of ['return', 'throw']) for (const point of ['first-fall', 'final-spray']) test(`${mode} at ${point} releases shared candidate resources once without disposing borrowed inputs`, () => {
  const f = inputs(), oldAdd = Group.prototype.add, resources = new Map(); let borrowedDisposals = 0;
  f.borrowed.addEventListener('dispose', () => { borrowedDisposals++; });
  const watch = value => { if (!resources.has(value)) { resources.set(value, 0); value.addEventListener('dispose', () => resources.set(value, resources.get(value) + 1)); } };
  Group.prototype.add = function (...objects) {
    for (const object of objects) object.traverse(value => {
      if (!(value instanceof Mesh)) return;
      watch(value.geometry);
      for (const material of Array.isArray(value.material) ? value.material : [value.material]) {
        watch(material);
        if (material instanceof ShaderMaterial) for (const uniform of Object.values(material.uniforms)) if (uniform.value instanceof Texture) watch(uniform.value);
      }
    });
    return oldAdd.apply(this, objects);
  };
  const falls = COAST_FALLS.slice(0, 2), steps = createWaterfallsSteps(falls, f.time, f.atmosphere);
  try {
    const count = point === 'first-fall' ? 1 : falls.length + 1;
    for (let i = 0; i < count; i++) assert.equal(steps.next().done, false);
    assert.ok(resources.size > 2);
    if (mode === 'return') steps.return();
    else assert.throws(() => steps.throw(new Error('Synthetic waterfall cancellation')), /Synthetic waterfall cancellation/);
    steps.return();
    for (const calls of resources.values()) assert.equal(calls, 1);
    assert.equal(borrowedDisposals, 0); assert.equal(f.time.value, 7.25);
    assert.equal(f.atmosphere.surfaceLight.value.r, .8);
  } finally { steps.return(); Group.prototype.add = oldAdd; f.borrowed.dispose(); }
});
