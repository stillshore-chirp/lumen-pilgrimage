import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
    return nextResolve(internal ? `${specifier}.ts` : specifier, context);
  },
});
const { createApplianceCycle } = await import('../src/coast/world/residence/residenceApplianceCycle.ts');
const { FurnitureModel } = await import('../src/coast/world/residence/residenceFurnitureModel.ts');
const { createResidenceMaterials } = await import('../src/coast/world/residence/residenceMaterials.ts');
const { addServiceFurniture } = await import('../src/coast/world/residence/residenceFurnitureFixtures.ts');
hooks.deregister();

let seconds = 0;
const model = new FurnitureModel();
const materials = createResidenceMaterials();
const appliances = addServiceFurniture(model, materials, () => seconds);
model.finish();
after(() => {
  appliances.dispose();
  model.dispose();
  materials.dispose();
});
const controls = id => Object.fromEntries(appliances.sections.find(section => section.id === id).controls
  .map(control => [control.id, control]));
const source = id => appliances.audioSources.find(candidate => candidate.id === id);
const advance = duration => {
  seconds += duration;
  appliances.update(.05);
};

test('appliance cycle rejects invalid settings and emits each completion once', () => {
  let time = 0;
  const cycle = createApplianceCycle(() => time);
  for (const invalid of [-1, NaN, Infinity]) {
    cycle.set(invalid);
    cycle.start();
    assert.equal(cycle.running, false);
  }
  cycle.set(10);
  cycle.start();
  time = 2.4;
  cycle.advance();
  cycle.set(100);
  cycle.start();
  cycle.stop();
  assert.equal(cycle.remaining, 7.6);
  time = 50;
  cycle.advance();
  assert.equal(cycle.remaining, 7.6);
  cycle.start();
  time = 58;
  cycle.advance();
  cycle.advance();
  assert.equal(cycle.finished, true);
  assert.equal(cycle.completions, 1);
  assert.equal(cycle.remaining, 0);
});

test('microwave adds 10 seconds and 1 minute, pauses, resumes and clears at zero', () => {
  const microwave = controls('microwave');
  const voice = source('microwave');
  assert.equal(microwave.start.disabled(), true);
  microwave['add-10'].invoke();
  microwave['add-60'].invoke();
  assert.equal(microwave.time.read(), '01:10');
  assert.equal(microwave.status.read(), '時間設定済み');
  microwave.start.invoke();
  assert.ok(voice.level() > 0);
  assert.equal(microwave['add-60'].disabled(), true);
  microwave['add-60'].invoke();
  advance(20.25);
  assert.equal(microwave.time.read(), '00:50');
  microwave.stop.invoke();
  assert.equal(microwave.status.read(), '停止中');
  assert.equal(voice.level(), 0);
  advance(60);
  assert.equal(microwave.time.read(), '00:50');
  microwave.start.invoke();
  advance(49.75);
  assert.equal(microwave.time.read(), '00:00');
  assert.equal(microwave.status.read(), '加熱完了');
  assert.equal(voice.level(), 0);
  assert.equal(voice.completionCount(), 1);
  advance(20);
  assert.equal(voice.completionCount(), 1);
  for (let i = 0; i < 35; i++) microwave['add-60'].invoke();
  assert.equal(microwave.time.read(), '30:00');
  assert.equal(microwave['add-10'].disabled(), true);
  microwave.reset.invoke();
  assert.equal(microwave.status.read(), '待機中');
  assert.equal(microwave.start.disabled(), true);
});

test('washer exposes four modes and holds its state independently from the second machine', () => {
  const washer = controls('washer-front');
  const other = controls('washer-back');
  const voice = source('washer-front');
  const modes = ['wash', 'rinse', 'spin', 'dry'];
  const defaults = ['00:40', '00:30', '00:22', '01:00'];
  assert.deepEqual(washer.mode.options.map(option => option.value), modes);
  const levels = new Set();
  for (const [i, mode] of modes.entries()) {
    washer.mode.set(mode);
    washer.mode.set('invalid');
    assert.equal(washer.mode.get(), mode);
    assert.equal(washer.status.read(), `待機中・設定 ${defaults[i]}`);
    washer.power.set(true);
    assert.equal(washer.mode.disabled(), true);
    washer.mode.set(modes[(i + 1) % modes.length]);
    assert.equal(washer.mode.get(), mode);
    assert.equal(other.power.get(), false);
    levels.add(voice.level());
    advance(1);
    const elapsed = washer.status.read();
    washer.power.set(false);
    const stopped = washer.status.read();
    advance(80);
    assert.equal(washer.status.read(), stopped);
    assert.equal(voice.level(), 0);
    washer.power.set(true);
    assert.equal(washer.status.read(), elapsed);
    advance(60);
    assert.equal(washer.power.get(), false);
    assert.equal(washer.status.read(), '完了');
    assert.equal(voice.completionCount(), i + 1);
  }
  assert.equal(levels.size, 4);
});

test('each washer adjusts its configured and paused time within bounds and completes once', () => {
  const front = controls('washer-front');
  const back = controls('washer-back');
  const frontSound = source('washer-front');
  const backSound = source('washer-back');
  const frontCompletions = frontSound.completionCount();
  const backCompletions = backSound.completionCount();
  front.mode.set('spin');
  front['time--60'].invoke();
  assert.equal(front.status.read(), '待機中・設定 00:10');
  assert.equal(front['time--10'].disabled(), true);
  front['time--10'].invoke();
  assert.equal(front.status.read(), '待機中・設定 00:10');
  for (let i = 0; i < 61; i++) front['time-60'].invoke();
  assert.equal(front.status.read(), '待機中・設定 60:00');
  assert.equal(front['time-10'].disabled(), true);
  front['reset-time'].invoke();
  assert.equal(front.status.read(), '待機中・設定 00:22');
  front['time-10'].invoke();
  back['time-60'].invoke();
  assert.equal(back.status.read(), '待機中・設定 01:40');
  front.power.set(true);
  assert.equal(front.status.read(), '脱水中・残り 00:32');
  for (const id of ['time--60', 'time--10', 'time-10', 'time-60', 'reset-time']) {
    assert.equal(front[id].disabled(), true);
    front[id].invoke();
  }
  advance(3.4);
  front.power.set(false);
  assert.equal(frontSound.level(), 0);
  assert.equal(front.status.read(), '停止中・残り 00:29');
  front['time-60'].invoke();
  front['time--10'].invoke();
  assert.equal(front.status.read(), '停止中・残り 01:19');
  advance(100);
  assert.equal(front.status.read(), '停止中・残り 01:19');
  assert.equal(frontSound.completionCount(), frontCompletions);
  front['reset-time'].invoke();
  assert.equal(front.status.read(), '停止中・残り 00:22');
  front['time--60'].invoke();
  assert.equal(front.status.read(), '停止中・残り 00:10');
  back.power.set(true);
  front.power.set(true);
  advance(9.5);
  assert.equal(front.status.read(), '脱水中・残り 00:01');
  assert.equal(frontSound.completionCount(), frontCompletions);
  advance(.5);
  assert.equal(front.status.read(), '完了');
  assert.equal(frontSound.completionCount(), frontCompletions + 1);
  assert.equal(back.status.read(), '洗浄中・残り 01:30');
  assert.equal(backSound.completionCount(), backCompletions);
  advance(90.1);
  assert.equal(back.status.read(), '完了');
  assert.equal(backSound.completionCount(), backCompletions + 1);
  assert.equal(frontSound.completionCount(), frontCompletions + 1);
  front.power.set(true);
  assert.equal(front.status.read(), '脱水中・残り 00:32');
  front.power.set(false);
});

test('the nine water outlets run independently and the nearby controls stay within each room', () => {
  const water = appliances.audioSources.filter(voice => voice.kind === 'water');
  assert.equal(water.length, 9);
  for (const voice of water) controls(voice.id).flow.set(true);
  assert.ok(water.every(voice => voice.level() > 0));
  const kitchen = controls('kitchen-tap').flow;
  kitchen.set(false);
  assert.equal(water.filter(voice => voice.level() > 0).length, 8);
  assert.equal(source('kitchen-tap').level(), 0);
  for (const voice of water) controls(voice.id).flow.set(false);
  for (const [x, z, sectionId] of [
    [13.48, -9.03, 'microwave'], [14.52, -9.03, 'kitchen-tap'],
    [7.49, -8.56, 'washer-front'], [7.49, -9.22, 'washer-back'],
    [1.30, -8.30, 'ba-tub'], [1.14, -8.93, 'ba-vanity'],
    [4.38, -8.63, 'bb-shower'], [5.63, -9.00, 'bb-vanity'],
    [14.03, -15.01, 'mb-tub'], [14.50, -14.08, 'mb-shower'],
    [13.84, -12.81, 'mb-vanity'], [8.98, -10.96, 'wc-vanity'],
    [13.48, -10.02, undefined], [8.04, -8.56, undefined], [6.24, -9.00, 'bb-vanity'],
  ]) {
    assert.equal(appliances.nearby({ x, y: 1.64, z })?.sectionId, sectionId, `E${x}, N${-z}`);
  }
});


test('nearby water switches toggle their live remote control and water source without opening a section', () => {
  const locations = [
    [14.52, -9.03, 'kitchen-tap'], [1.30, -8.30, 'ba-tub'], [1.14, -8.93, 'ba-vanity'],
    [4.38, -8.63, 'bb-shower'], [5.63, -9.00, 'bb-vanity'], [14.03, -15.01, 'mb-tub'],
    [14.50, -14.08, 'mb-shower'], [13.84, -12.81, 'mb-vanity'], [8.98, -10.96, 'wc-vanity'],
  ];
  const water = appliances.audioSources.filter(voice => voice.kind === 'water');
  for (const voice of water) controls(voice.id).flow.set(false);
  for (const [x, z, id] of locations) {
    const position = { x, y: 1.64, z }, control = controls(id).flow;
    const nearby = appliances.nearby(position);
    assert.equal(nearby.sectionId, id);
    assert.ok(nearby.label.endsWith('水を出す'));
    assert.equal(nearby.invoke(), undefined, 'A local water switch does not request a device route');
    assert.equal(control.get(), true);
    assert.ok(source(id).level() > 0);
    assert.equal(water.filter(voice => voice.level() > 0).length, 1, 'Other outlets stay off');
    assert.ok(appliances.nearby(position).label.endsWith('水を止める'));
    // A stored local action reads the current domain value after remote changes.
    control.set(false);
    nearby.invoke();
    assert.equal(control.get(), true);
    nearby.invoke();
    assert.equal(control.get(), false);
    assert.equal(source(id).level(), 0);
  }
});

test('a nearby water switch checks current availability before changing flow', () => {
  const control = controls('kitchen-tap').flow;
  control.set(false);
  const nearby = appliances.nearby({ x: 14.52, y: 1.64, z: -9.03 });
  let available = false, evaluations = 0;
  control.availability = () => {
    evaluations++;
    return available ? { enabled: true } : { enabled: false, reason: { code: 'test.unavailable', message: 'Unavailable' } };
  };
  try {
    nearby.invoke();
    assert.equal(evaluations, 1);
    assert.equal(control.get(), false);
    assert.equal(source('kitchen-tap').level(), 0);
    available = true;
    nearby.invoke();
    assert.equal(evaluations, 2);
    assert.equal(control.get(), true);
  } finally {
    delete control.availability;
    control.set(false);
  }
});

test('nearby multi-action appliances keep their individual detail entry', () => {
  for (const [x, z, id] of [[13.48, -9.03, 'microwave'], [7.49, -8.56, 'washer-front'], [7.49, -9.22, 'washer-back']]) {
    const nearby = appliances.nearby({ x, y: 1.64, z });
    assert.equal(nearby.sectionId, id);
    assert.equal(nearby.label, `${appliances.sections.find(section => section.id === id).title}を操作`);
    assert.deepEqual(nearby.invoke(), { openSection: id });
  }
});

test('every remote appliance points to its generated fixture anchor in the owning room', async () => {
  const { RESIDENCE_ROOMS } = await import('../src/coast/world/residence/residencePlan.ts');
  assert.equal(appliances.sections.length, appliances.audioSources.length);
  for (const section of appliances.sections) {
    const voice = source(section.id);
    const room = RESIDENCE_ROOMS.find(room => room.id === section.location.roomId);
    assert.ok(room);
    const [point] = section.location.markers;
    assert.deepEqual(point, [voice.position.x, -voice.position.z, voice.position.x, -voice.position.z]);
    assert.ok(room.rectangles.some(([west, south, east, north]) =>
      point[0] >= west && point[0] <= east && point[1] >= south && point[1] <= north), section.id);
    assert.ok(appliances.group.getObjectByName(section.id));
  }
});

test('all 17 restricted appliance controls derive disabled, reason and execution from the same live state', () => {
  const restricted = appliances.sections.flatMap(section => section.controls.filter(control => control.availability)
    .map(control => ({ section: section.id, control })));
  assert.equal(restricted.length, 17);
  for (const id of ['washer-front', 'washer-back']) {
    const washer = controls(id);
    washer.power.set(false); washer.mode.set('wash'); washer['reset-time'].invoke();
    for (let i = 0; i < 61; i++) washer['time--60'].invoke();
    assert.equal(washer['time--10'].availability().reason.code, 'washer.minimum-duration');
    assert.equal(washer['time-10'].availability().enabled, true);
    for (let i = 0; i < 61; i++) washer['time-60'].invoke();
    assert.equal(washer['time-10'].availability().reason.code, 'washer.maximum-duration');
    washer['reset-time'].invoke();
    washer.power.set(true);
    const before = washer.status.read();
    for (const controlId of ['mode', 'time--60', 'time--10', 'time-10', 'time-60', 'reset-time']) {
      const control = washer[controlId], unavailable = control.availability();
      assert.equal(unavailable.enabled, false);
      assert.equal(unavailable.reason.code, 'appliance.running');
      assert.equal(unavailable.reason.recoveryCommandId, `residence.control.${id}.power`);
      assert.equal(control.disabled(), !unavailable.enabled);
      if (control.kind === 'select') control.set('dry'); else control.invoke();
    }
    assert.equal(washer.status.read(), before);
    assert.equal(washer.mode.get(), 'wash');
    washer.power.set(false);
    assert.equal(washer.mode.availability().enabled, true);
  }
  const microwave = controls('microwave');
  microwave.stop.invoke(); microwave.reset.invoke();
  assert.equal(microwave.start.availability().reason.code, 'microwave.time-not-set');
  assert.equal(microwave.stop.availability().reason.code, 'appliance.not-running');
  for (let i = 0; i < 30; i++) microwave['add-60'].invoke();
  assert.equal(microwave['add-10'].availability().reason.code, 'microwave.maximum-duration');
  microwave.start.invoke();
  const before = microwave.time.read();
  for (const id of ['add-10','add-60','start','reset']) {
    assert.equal(microwave[id].availability().reason.code, 'appliance.running');
    assert.equal(microwave[id].disabled(), true);
    microwave[id].invoke();
  }
  assert.equal(microwave.time.read(), before);
  assert.equal(microwave.stop.availability().enabled, true);
  microwave.stop.invoke(); microwave.reset.invoke();
  for (const { control } of restricted) assert.equal(control.disabled(), !control.availability().enabled);
});

test('residence safe descriptors come from actual controls without executing any live reader or operation', async () => {
  const { describeResidenceControls } = await import('../src/coast/ResidenceControlTypes.ts');
  const noRead = () => { throw new Error('catalog must not invoke live code'); };
  const sections = appliances.sections.map(section => ({ ...section, controls: section.controls.map(control => ({
    ...control, get: noRead, read: noRead, availability: noRead, disabled: noRead, set: noRead, invoke: noRead,
  })) }));
  const catalog = describeResidenceControls(sections);
  assert.equal(catalog.length, 32);
  assert.equal(new Set(catalog.map(entry => entry.id)).size, 32);
  for (const [index, control] of appliances.sections.flatMap(section => section.controls).entries()) {
    const entry = catalog[index];
    assert.equal(entry.featureBindings[0].featureId, entry.id);
    assert.equal(entry.invokes, control.kind !== 'output');
    assert.equal(entry.surface, control.kind === 'output' ? 'readout' : 'command');
    for (const forbidden of ['read','get','value','status','availability']) assert.equal(forbidden in entry, false);
  }
});
