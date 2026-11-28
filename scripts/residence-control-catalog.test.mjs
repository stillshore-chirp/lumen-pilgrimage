import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Scene } from 'three';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(internal ? `${specifier}.ts` : specifier, context);
} });
const { createResidenceMaterials } = await import('../src/coast/world/residence/residenceMaterials.ts');
const { createResidenceFurniture } = await import('../src/coast/world/residence/residenceFurniture.ts');
const { createResidenceCurtains } = await import('../src/coast/world/residence/residenceCurtains.ts');
const { createResidenceLighting } = await import('../src/coast/world/residence/residenceLighting.ts');
const { createResidenceTheaterLights } = await import('../src/coast/world/residence/residenceTheaterLights.ts');
const { describeResidenceControls, describeResidenceSections } = await import('../src/coast/ResidenceControlTypes.ts');
hooks.deregister();

test('the real residence declarations register all 134 unique current controls without reading live state', () => {
  const materials = createResidenceMaterials();
  const furniture = createResidenceFurniture(materials);
  const curtains = createResidenceCurtains(materials);
  const theater = createResidenceTheaterLights(furniture.theater.screen);
  const lighting = createResidenceLighting(new Scene(), materials, furniture.obstacles, () => {}, theater);
  try {
    const sections = [...lighting.sections,
      ...curtains.sections.map(section => section.id === 'curtains-04'
        ? { ...section, controls: [...section.controls, furniture.shoji.control] } : section),
      ...furniture.appliances.sections];
    assert.equal(sections.length, 36);
    const forbidden = () => { throw new Error('catalog read live domain state'); };
    const inert = sections.map(section => ({ ...section, controls: section.controls.map(control => ({
      ...control, get: forbidden, read: forbidden, set: forbidden, invoke: forbidden,
      availability: forbidden, disabled: forbidden,
    })) }));
    const directory = describeResidenceSections(inert);
    assert.equal(directory.length, 36);
    assert.deepEqual(directory.map(section => section.id), sections.map(section => section.id));
    assert.equal(directory.find(section => section.id === 'curtains-04').roomId, '04');
    assert.deepEqual(directory.find(section => section.id === 'microwave').controlIds,
      ['add-10', 'add-60', 'start', 'stop', 'reset', 'time', 'status']);
    const catalog = describeResidenceControls(inert);
    assert.equal(catalog.length, 134);
    assert.equal(new Set(catalog.map(entry => entry.id)).size, 134);
    const actual = sections.flatMap(section => section.controls.map(control => `residence.control.${section.id}.${control.id}`));
    assert.deepEqual(catalog.map(entry => entry.id), actual);
    assert.equal(catalog.filter(entry => entry.kind === 'color').length, 1);
    assert.equal(catalog.filter(entry => !entry.invokes).length, 4);
    assert.ok(catalog.some(entry => entry.id === 'residence.control.curtains-04.shoji'));
    assert.ok(catalog.some(entry => entry.id === 'residence.control.lighting-LD.theater-color'));
    assert.ok(catalog.every(entry => !entry.id.includes('lighting-C1')));
    assert.ok(catalog.every(entry => entry.source === 'src/coast/ResidenceControlTypes.ts#describeResidenceControls'));
    assert.ok(catalog.every(entry => !('value' in entry)));
    const serialized = JSON.stringify(catalog);
    for (const privateField of ['"status":','"availability":','"read":','"get":']) {
      assert.equal(serialized.includes(privateField), false);
    }
  } finally {
    lighting.dispose(); theater.dispose(); curtains.dispose(); furniture.dispose(); materials.dispose();
  }
});
