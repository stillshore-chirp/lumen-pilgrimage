import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { Scene } from 'three';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(internal ? `${specifier}.ts` : specifier, context);
}, load(url, context, nextLoad) {
  const result = nextLoad(url, context);
  if (url.startsWith(src) && url.endsWith('.ts') && result.source) return { ...result, format: 'module',
    source: stripTypeScriptTypes(result.source.toString().replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) };
  return result;
} });
const { createResidenceMaterials } = await import('../src/coast/world/residence/residenceMaterials.ts');
const { createResidenceFurniture } = await import('../src/coast/world/residence/residenceFurniture.ts');
const { createResidenceCurtains } = await import('../src/coast/world/residence/residenceCurtains.ts');
const { createResidenceLighting } = await import('../src/coast/world/residence/residenceLighting.ts');
const { createResidenceTheaterLights } = await import('../src/coast/world/residence/residenceTheaterLights.ts');
const { createResidenceDoors } = await import('../src/coast/world/residence/residenceDoors.ts');
const { RESIDENCE_DOORWAYS } = await import('../src/coast/world/residence/residencePlan.ts');
const { describeResidenceInteractions } = await import('../src/coast/world/residence/ResidenceWorld.ts');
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

test('the real nearby definitions expose 60 scene inputs with precise direct/local-section effects and no live reads', () => {
  const materials = createResidenceMaterials();
  const furniture = createResidenceFurniture(materials);
  const curtains = createResidenceCurtains(materials);
  const theater = createResidenceTheaterLights(furniture.theater.screen);
  const lighting = createResidenceLighting(new Scene(), materials, furniture.obstacles, () => {}, theater);
  const doors = createResidenceDoors();
  try {
    const sources = [lighting, curtains, doors, furniture.shoji, furniture.appliances];
    const sections = [...lighting.sections, ...curtains.sections.map(section => section.id === 'curtains-04'
      ? { ...section, controls: [...section.controls, furniture.shoji.control] } : section), ...furniture.appliances.sections];
    let calls = 0;
    const forbidden = () => { calls++; throw new Error('nearby metadata touched live state or action'); };
    for (const source of sources) {
      source.nearby = forbidden;
      Object.defineProperty(source, 'invoke', { enumerable: true, get: forbidden });
      Object.defineProperty(source, 'readSensitiveForUI', { enumerable: true, get: forbidden });
    }
    for (const section of sections) for (const control of section.controls) {
      for (const key of ['get', 'read', 'set', 'invoke', 'availability', 'disabled']) {
        if (key in control) Object.defineProperty(control, key, { configurable: true, get: forbidden });
      }
    }
    // Source exports must remain safe when unrelated enumerable readers exist.
    const safeSources = sources.map(source => ({ describeInteractions() {
      return source.describeInteractions().map(entry => Object.defineProperty(entry, 'value', { enumerable: true, get: forbidden }));
    } }));
    const catalog = describeResidenceInteractions(safeSources);
    assert.equal(calls, 0); assert.equal(catalog.length, 60);
    assert.equal(new Set(catalog.map(entry => entry.id)).size, 60);
    assert.ok(catalog.every(entry => entry.kind === 'scene-input' && entry.surface === 'scene-input' && entry.invokes));
    assert.ok(catalog.every(entry => entry.id === `residence.local.${entry.sceneInteraction.targetId}`));
    assert.ok(catalog.every(entry => entry.sceneInteraction.trigger === 'interact'));
    assert.ok(catalog.every(entry => entry.sceneInteraction.selection.policy === 'residence-priority'));
    assert.ok(catalog.every(entry => !('value' in entry)));
    const direct = catalog.filter(entry => entry.sceneInteraction.effect.kind === 'direct');
    const opens = catalog.filter(entry => entry.sceneInteraction.effect.kind === 'opens-section');
    assert.equal(direct.length, 57); assert.ok(direct.every(entry => entry.routes.length === 0));
    assert.equal(opens.length, 3);
    assert.deepEqual(opens.map(entry => entry.sceneInteraction.effect.sectionId), ['microwave', 'washer-front', 'washer-back']);
    const water = furniture.appliances.sections.filter(section => section.controls.length === 1
      && section.controls[0].kind === 'toggle' && section.controls[0].id === 'flow');
    assert.equal(water.length, 9);
    for (const section of water) {
      const entry = catalog.find(entry => entry.sceneInteraction.targetId === `open-device.${section.id}`);
      assert.equal(entry.sceneInteraction.effect.kind, 'direct');
      assert.deepEqual(entry.routes, []);
    }
    for (const entry of opens) assert.deepEqual(entry.routes, [{kind:'device',sectionId:entry.sceneInteraction.effect.sectionId,entry:'local'}]);
    assert.deepEqual(doors.describeInteractions().map(entry => entry.sceneInteraction.targetId), RESIDENCE_DOORWAYS.map(door => `door.${door.id}`));
    assert.deepEqual(curtains.describeInteractions().map(entry => entry.sceneInteraction.targetId), curtains.sections.map(section => `curtain.${section.location.roomId}`));
    const walls = lighting.describeInteractions().filter(entry => entry.sceneInteraction.targetId.startsWith('light-switch.'));
    assert.deepEqual(new Set(walls.map(entry => entry.sceneInteraction.reach.roomIds[0])), new Set(lighting.sections.map(section => section.location.roomId)));
    assert.ok(walls.every(entry => entry.sceneInteraction.reach.maxDistance === .95
      && entry.sceneInteraction.reach.conditions.includes('front-of-mount')));
    const shoji = catalog.find(entry => entry.sceneInteraction.targetId === 'shoji');
    assert.deepEqual(shoji.sceneInteraction.reach.conditions, ['north-of-sliding-leaf']);
    const balcony = catalog.find(entry => entry.sceneInteraction.targetId === 'balcony');
    assert.deepEqual(balcony.sceneInteraction.reach.conditions, ['not-opening-while-occupied']);
    const controls = describeResidenceControls(sections);
    assert.equal(controls.length, 134);
    const readonly = controls.filter(entry => !entry.invokes);
    assert.equal(readonly.length, 4);
    assert.ok(readonly.every(entry => entry.surface === 'readout' && !catalog.some(input => input.id === entry.id)));
    assert.throws(() => describeResidenceInteractions([{ describeInteractions: () => [{ ...readonly[0], routes: [],
      sceneInteraction: shoji.sceneInteraction }] }]), /must be actionable scene inputs/);
  } finally { lighting.dispose(); theater.dispose(); curtains.dispose(); furniture.dispose(); materials.dispose(); }
});
