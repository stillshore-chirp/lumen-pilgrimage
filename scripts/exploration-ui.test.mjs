import assert from 'node:assert/strict';
import './exploration-lifecycle-cases.mjs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DataTexture, Group, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Texture } from 'three';
import { collectRuntimeSnapshots, currentFeatureIds, mergeSnapshots, validateMigration } from './exploration-catalog.mjs';
import { shaderPreparationFixture } from './scene-shader-preparation-fixtures.mjs';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/src/') && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) {
      const path = new URL(`${specifier}.ts`, context.parentURL);
      if (existsSync(path)) return nextResolve(path.href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export {};', shortCircuit: true };
    const result = nextLoad(url, context);
    // Supply Vite's public base constant so the real scene loader reaches the
    // controlled DOM allocation seam in CPU-only travel lifecycle tests.
    if (url.endsWith('/coast/world/coastSurface.ts')) return { ...result, format: 'module',
      source: stripTypeScriptTypes(String(result.source).replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) };
    return result;
  },
});
const { dispatchUICommand } = await import('../src/coast/ui/ExplorationDispatch.ts');
const { ExplorationRouteStack } = await import('../src/coast/ui/ExplorationRouteStack.ts');
const { ExplorationRegistry } = await import('../src/coast/ui/ExplorationRegistry.ts');
const { ExplorationViews, createExplorationOperationCatalog } = await import('../src/coast/ui/ExplorationViews.ts');
const { ExplorationUIHost, handleSceneEditingEscape } = await import('../src/coast/ui/ExplorationUIHost.ts');
const { createExplorationRuntimeBindings } = await import('../src/coast/ui/ExplorationRuntimeBindings.ts');
const { EXPLORATION_WORLDS } = await import('../src/coast/coastDestinations.ts');
const { CoastApp } = await import('../src/coast/CoastApp.ts');
const { CoastControls } = await import('../src/coast/CoastControls.ts');
const { CoastXR } = await import('../src/coast/CoastXR.ts');
const { projectImmersiveView } = await import('../src/xr/ImmersiveProjection.ts');
const { COAST_BOUNDS, coastWaterLevel, groundHeight } = await import('../src/coast/terrain.ts');
const { ImmersivePreferences } = await import('../src/xr/ImmersivePreferences.ts');
const { ImmersiveControls } = await import('../src/xr/ImmersiveControls.ts');
const { ImmersiveMenuAnchor } = await import('../src/xr/ImmersiveMenuAnchor.ts');
hooks.deregister();

function fixture(semantics = { kind: 'action' }) {
  let runs = 0;
  let enabled = true;
  let inHandler = false;
  let synchronous = false;
  const command = {
    id: 'test.operation', activation: 'transient-user', semantics,
    read: () => ({ label: '操作', availability: enabled ? { enabled: true }
      : { enabled: false, reason: { code: 'domain.blocked', message: '操作を利用できません。' } } }),
    invoke() { ++runs; synchronous = inHandler; return Promise.resolve(); },
  };
  const view = { id: 'watch.session', revision: 1, worldRevision: 1, title: '映像を見る', controls: [command], breadcrumb: [], status: [], close() {} };
  const invocation = (fields = {}) => ({ commandId: command.id, source: 'dom', gesture: 'trusted-dom', at: 1,
    viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, ...fields });
  return { command, view, invocation, get runs() { return runs; }, get synchronous() { return synchronous; },
    set enabled(value) { enabled = value; }, set inHandler(value) { inHandler = value; } };
}

test('dispatch invokes a permission-sensitive operation synchronously and leaves its completion asynchronous', async () => {
  const f = fixture();
  f.inHandler = true;
  const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation());
  f.inHandler = false;
  assert.equal(result.kind, 'invoked');
  assert.equal(f.runs, 1);
  assert.equal(f.synchronous, true);
  await result.completion;
});

test('stale view, world, command and unavailable operations cannot invoke an old closure', () => {
  const f = fixture();
  for (const fields of [{ viewId: 'old' }, { viewRevision: 0 }, { worldRevision: 0 }, { commandId: 'old' }]) {
    const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation(fields));
    assert.equal(result.kind, 'blocked');
    assert.equal(result.reason.code, 'ui.stale-invocation');
  }
  f.enabled = false;
  const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation());
  assert.equal(result.kind, 'blocked');
  assert.equal(result.reason.code, 'domain.blocked');
  assert.equal(f.runs, 0);
});

test('readonly outputs and invalid range or choice values have no side effects', () => {
  for (const [semantics, value] of [[{ kind: 'output' }, undefined], [{ kind: 'range', min: 0, max: 100, step: 1, unit: '%' }, 101],
    [{ kind: 'choice', options: [{ value: 'valid', label: '選択肢' }] }, 'invalid']]) {
    const f = fixture(semantics);
    assert.equal(dispatchUICommand(f.view, f.command.id, value, f.invocation()).kind, 'blocked');
    assert.equal(f.runs, 0);
  }
});

test('choice availability and missing gesture return their current recovery reason', () => {
  const f = fixture({ kind: 'choice', options: [{ value: 'blocked', label: '空間音響', availability: {
    enabled: false, reason: { code: 'audio.route-failed', message: 'ステレオを選んでください。', recoveryCommandId: 'audio.stereo' },
  } }] });
  const result = dispatchUICommand(f.view, f.command.id, 'blocked', f.invocation());
  assert.equal(result.kind, 'blocked');
  assert.equal(result.reason.recoveryCommandId, 'audio.stereo');
  const action = fixture();
  assert.equal(dispatchUICommand(action.view, action.command.id, undefined, action.invocation({ gesture: 'none' })).kind, 'blocked');
  assert.equal(action.runs, 0);
});

test('production catalog preserves the legacy bindings and separates additional XR settings without reading state or private UI fields', async t => {
  let reads = 0;
  const forbidden = () => { ++reads; throw new Error('Live state must not be read by catalog registration'); };
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: forbidden });
  t.after(() => originalStorage ? Object.defineProperty(globalThis, 'localStorage', originalStorage) : delete globalThis.localStorage);
  const domain = new Proxy({}, { get: forbidden });
  const context = {
    worldId: 'coast', world: domain, sound: domain, sections: [],
    time: forbidden, setTime: forbidden, quality: forbidden, qualityPending: forbidden, setQuality: forbidden,
    fieldOfView: forbidden, setFieldOfView: forbidden, canFly: forbidden, flying: forbidden, toggleFlight: forbidden,
    posture: forbidden, postureAvailability: forbidden, setPosture: forbidden, travel: forbidden, lastPlace: forbidden,
    monitor: forbidden, monitorLoading: forbidden, monitorFailed: forbidden, reloadMonitor: forbidden,
    immersive: forbidden, xrInteraction: domain, xrState: forbidden, toggleXR: forbidden, status: forbidden,
  };
  for (const world of EXPLORATION_WORLDS) {
    const result = createExplorationOperationCatalog({ ...context, worldId: world.id,
      ...(world.id === 'cinema' ? { cinema: domain } : {}), ...(world.id === 'lake' ? { lake: domain, koto: domain } : {}) }, { monitor: domain });
    const byId = new Map(result.entries.map(entry => [entry.id, entry]));
    for (const id of result.registeredCommandIds) assert.ok(byId.has(id), `Registered command ${id} must have safe metadata`);
    for (const destinationWorld of EXPLORATION_WORLDS) for (const place of destinationWorld.places) {
      const id = `travel.${destinationWorld.id}.${place.id}`;
      assert.ok(result.registeredCommandIds.includes(id));
      if (destinationWorld.id === 'sidereal' || destinationWorld.id === 'kasumi') assert.deepEqual(byId.get(id).featureBindings, []);
      assert.ok(byId.get(id).routes.some(route => route.kind === 'travel' && route.worldId === destinationWorld.id));
    }
    for (const id of ['nav.preferences.xr', 'nav.travel', 'nav.watch', 'nav.equipment', 'nav.preferences']) assert.ok(byId.get(id).routes.some(route => route.kind === 'home'));
    if (world.id === 'cinema') assert.ok(byId.get('nav.watch.screening').routes.some(route => route.kind === 'home'));
    assert.deepEqual(byId.get('settings.uiScale').options.map(option => option.value), ['100', '125', '150', '200']);
    assert.deepEqual(byId.get('exploration.posture').options.map(option => option.value), ['standing', 'crouch']);
    assert.deepEqual(byId.get('xr.menu.hand').options.map(option => option.value), ['left', 'right']);
    assert.deepEqual(byId.get('xr.menu.motion').options.map(option => option.value), ['system', 'reduced']);
    assert.equal(byId.get('xr.input.guide').kind, 'output'); assert.equal(byId.get('xr.input.guide').invokes, false);
    for (const id of ['xr.menu.hand', 'xr.menu.motion', 'xr.input.guide']) {
      assert.deepEqual(byId.get(id).routes, [{ kind: 'preferences', page: 'xr' }]);
      assert.deepEqual(byId.get(id).featureBindings, []);
    }
    for (const id of ['cinema.screen-light.strength', 'cinema.screen-light.reset']) {
      assert.equal(byId.has(id), world.id === 'cinema');
      if (world.id === 'cinema') {
        assert.deepEqual(byId.get(id).featureBindings, []);
        assert.deepEqual(byId.get(id).routes, [{ kind: 'watch', page: 'screening' }, { kind: 'environment', page: 'lighting' }]);
      }
    }
    assert.equal(byId.get('monitor.connect.code').sensitive, true);
    assert.equal(byId.get('monitor.connection.verification').invokes, false);
    assert.ok(byId.get('monitor.connect.local').routes.some(route => route.kind === 'browser-preparation' && route.task === 'capture'));
    assert.ok(byId.get('monitor.display.target').routes.some(route => route.kind === 'watch' && route.page === 'display'));
    JSON.stringify(result);
  }
  const legacyIds = currentFeatureIds(JSON.parse(readFileSync(new URL('../docs/interaction-catalog.json', import.meta.url), 'utf8')));
  assert.equal(legacyIds.length, 315, 'Additional commands must not expand the historical migration baseline');
  const runtime = await collectRuntimeSnapshots(), merged = mergeSnapshots(runtime.snapshots);
  assert.deepEqual(merged.issues, []);
  const migration = validateMigration(merged, legacyIds);
  assert.equal(migration.result, 'matched'); assert.equal(migration.covered, 315);
  assert.deepEqual(migration.missing, []); assert.deepEqual(migration.orphans, []); assert.deepEqual(migration.duplicates, []);
  for (const id of ['xr.menu.hand', 'xr.menu.motion', 'xr.input.guide', 'settings.sound.music', 'settings.sound.level.music', 'cinema.screen-light.strength', 'cinema.screen-light.reset']) {
    assert.ok(migration.additionalOperations.includes(id));
    assert.equal(merged.operations.find(operation => operation.id === id).classification, 'additional');
    assert.equal(legacyIds.includes(id), false);
  }
  assert.deepEqual(merged.operations.find(operation => operation.id === 'xr.session.entry').featureBindings,
    [{ featureId: 'xr.session.entry' }, { featureId: 'monitor.xr.entry' }]);
  assert.equal(reads, 0);
});

test('local scene operations add a local route only for the section they actually open', () => {
  const forbidden = () => { throw new Error('Domain state read'); };
  const section = { id: 'tap', title: '水栓', category: 'appliances', location: { roomId: 'K', markers: [] },
    controls: [{ id: 'start', kind: 'button', label: '開始', invoke: forbidden }] };
  const operation = (id, effect, routes) => ({ id, kind: 'scene-input', surface: 'scene-input', invokes: true,
    featureBindings: [{ featureId: id }], adapter: 'fixture', source: 'fixture#target', routes,
    sceneInteraction: { targetId: id, trigger: 'interact', effect,
      reach: { metric: 'horizontal-point', maxDistance: .86, conditions: [] } } });
  const context = { worldId: 'residence', world: {}, sound: {}, sections: [section] };
  const result = createExplorationOperationCatalog(context, { sceneOperations: [
    operation('fixture.door', { kind: 'direct' }, []),
    operation('fixture.tap', { kind: 'opens-section', sectionId: section.id }, [{ kind: 'device', sectionId: section.id, entry: 'local' }]),
  ] });
  const byId = new Map(result.entries.map(entry => [entry.id, entry]));
  assert.deepEqual(byId.get('fixture.door').routes, []);
  assert.equal(result.registeredCommandIds.includes('fixture.door'), false);
  assert.ok(byId.get('residence.control.tap.start').routes.some(route => route.kind === 'device' && route.entry === 'local' && route.sectionId === 'tap'));
  assert.equal(byId.get('residence.remote.room').options[0].value, '');
});

test('catalog whitelist does not evaluate command readers, semantic getters or extra descriptor and route getters', () => {
  let reads = 0;
  const forbidden = () => { ++reads; throw new Error('Private data read'); };
  const command = { id: 'safe', activation: 'none', read: forbidden, readSensitiveForUI: forbidden };
  Object.defineProperty(command, 'semantics', { get: forbidden });
  const descriptor = { id: 'safe', kind: 'output', surface: 'readout', featureBindings: [], adapter: 'fixture', source: 'fixture#safe', invokes: false };
  Object.defineProperty(descriptor, 'privateValue', { enumerable: true, get: forbidden });
  const route = { kind: 'home' };
  Object.defineProperty(route, 'privateValue', { enumerable: true, get: forbidden });
  const registry = new ExplorationRegistry(); registry.define(command, descriptor, [route]);
  assert.deepEqual(registry.catalog()[0].routes, [{ kind: 'home' }]);
  assert.equal(JSON.stringify(registry.catalog()).includes('privateValue'), false);
  assert.equal(reads, 0);
});

test('native runtime binding metadata and callbacks share identities without invoking during description', async () => {
  const calls = [];
  const bindings = createExplorationRuntimeBindings({ start: async value => { calls.push(['start', value]); }, look: () => calls.push(['look']),
    grab: () => { calls.push(['grab']); return true; }, interact: value => { calls.push(['interact', value]); return true; },
    history: () => calls.push(['history']), viewport: () => calls.push(['viewport']) });
  assert.deepEqual(calls, []);
  assert.deepEqual(bindings.operations.map(item => item.id), ['entry.exploration', 'exploration.look', 'exploration.grab', 'exploration.interact', 'travel.history', 'display.viewport']);
  await bindings.start('previous'); bindings.look(); assert.equal(bindings.grab(), true); assert.equal(bindings.interact('viewer'), true); bindings.history(); bindings.viewport();
  assert.deepEqual(calls, [['start', 'previous'], ['look'], ['grab'], ['interact', 'viewer'], ['history'], ['viewport']]);
});

test('route Back restores UI context while Close and world bind invalidate captured presses', () => {
  const routes = new ExplorationRouteStack();
  routes.open({ kind: 'equipment', page: 'devices', roomId: '01' });
  const before = routes.revision;
  routes.push({ kind: 'device', sectionId: 'lighting-01', entry: 'remote' }, 'nav.device.lighting-01', 180);
  const restored = routes.back();
  assert.equal(restored.route.roomId, '01');
  assert.equal(restored.focusId, 'nav.device.lighting-01');
  assert.equal(restored.scrollTop, 180);
  assert.equal(restored.equipmentScrollTop, undefined, 'Existing three-argument routes have no equipment scroll state');
  assert.ok(routes.revision > before);
  const world = routes.worldRevision;
  routes.bindWorld();
  assert.equal(routes.worldRevision, world + 1);
  routes.close();
  assert.equal(routes.current, undefined);
  assert.equal(routes.canGoBack, false);
});

test('a replacement world host rejects a captured press from an identically named old view', () => {
  const oldRoutes = new ExplorationRouteStack(), nextRoutes = new ExplorationRouteStack();
  oldRoutes.open({ kind: 'home' }); nextRoutes.open({ kind: 'home' });
  assert.equal(oldRoutes.revision, nextRoutes.revision);
  const f = fixture();
  const nextView = { ...f.view, worldRevision: nextRoutes.worldRevision };
  const oldPress = f.invocation({ worldRevision: oldRoutes.worldRevision });
  assert.equal(dispatchUICommand(nextView, f.command.id, undefined, oldPress).kind, 'blocked');
  assert.equal(f.runs, 0);
  assert.equal(dispatchUICommand(nextView, f.command.id, undefined, f.invocation({ worldRevision: nextRoutes.worldRevision })).kind, 'invoked');
  assert.equal(f.runs, 1);
});

test('editing Escape is consumed before the replacement dialog can receive its default cancel', () => {
  const order = [];
  const event = { key: 'Escape', defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; order.push('prevent'); }, stopPropagation() { order.push('stop'); } };
  assert.equal(handleSceneEditingEscape(event, true, () => {
    assert.equal(event.defaultPrevented, true);
    order.push('return-to-display');
  }), true);
  assert.deepEqual(order, ['prevent', 'stop', 'return-to-display']);
  assert.equal(handleSceneEditingEscape({ ...event, defaultPrevented: false }, false, () => assert.fail('Closed editor must not own Escape')), false);
  assert.equal(handleSceneEditingEscape({ ...event, key: 'Enter', defaultPrevented: false }, true, () => assert.fail('Another key must pass through')), false);
});

test('actual view placement exit clears controller mode and restores its display frame and control focus', () => {
  let mode = 'move'; const writes = [], focus = [];
  const monitor = { read: () => ({ display: { placementMode: mode } }), setPlacementMode(value) { mode = value; writes.push(value); } };
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], monitor: () => monitor, status: () => '' }, { restoreUiScale: false });
  const host = { revision: 1, worldRevision: 1, element: { style: { setProperty() {} } }, currentRoute: { kind: 'watch', page: 'placement' },
    back() { this.currentRoute = { kind: 'watch', page: 'display' }; views.routeChanged(this.currentRoute); },
    replace(route) { this.currentRoute = route; views.routeChanged(route); }, focusControl(id) { focus.push(id); } };
  views.build({ kind: 'home' }, host);
  views.finishPlacement();
  assert.equal(mode, null);
  assert.deepEqual(host.currentRoute, { kind: 'watch', page: 'display' });
  assert.deepEqual(focus, ['monitor.display.edit']);
  mode = 'rotate'; views.routeChanged({ kind: 'watch', page: 'placement' }); assert.equal(mode, 'rotate');
  views.routeChanged({ kind: 'preferences', page: 'display' }); assert.equal(mode, null);
  mode = 'scale'; host.currentRoute = { kind: 'watch', page: 'placement' }; host.back(); assert.equal(mode, null);
  assert.deepEqual(writes, [null, null, null]);
});

test('Home exposes VR and sharing first, and the same VR view exposes the optional vignette immediately', () => {
  const preferences = new ImmersivePreferences({ storage: null, mediaQuery: null });
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], monitor: () => undefined, status: () => '',
    xrInteraction: { readInteractionPreferences: () => preferences.read(), setVignette: value => preferences.setVignette(value) } }, { restoreUiScale: false });
  const host = { revision: 1, worldRevision: 1, element: { style: { setProperty() {} } }, refresh() {} };
  const home = views.build({ kind: 'home' }, host);
  assert.deepEqual(home.controls.slice(0, 2).map(command => [command.id, command.read().label]), [['nav.preferences.xr', 'VR設定'], ['nav.watch', '画面共有']]);
  const xr = views.build({ kind: 'preferences', page: 'xr' }, host);
  assert.deepEqual(xr.controls.slice(0, 2).map(command => command.id), ['xr.session.entry', 'xr.comfort.vignette']);
  const vignette = xr.controls[1]; assert.equal(vignette.read().value, false);
  assert.match(vignette.read().label, /視野制限.*ビネット/); assert.match(vignette.read().status, /周辺/);
  vignette.invoke(); assert.equal(preferences.read().vignette, true);
  preferences.dispose();
});

test('actual host exposes stack Back to shared views without replacing a custom Back callback', () => {
  const stack = new ExplorationRouteStack();
  const dialog = { open: false };
  const body = { dataset: {}, parentElement: dialog, scrollTop: 0 };
  let customBack;
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), {
    stack, dialog, body, structure: '', controls: new Map(), extension: undefined,
    heading: {}, breadcrumb: {}, backButton: {}, viewStatus: {}, context: {}, navigation: {}, resumeLook: {}, controlGrid: { replaceChildren() {} },
    editBar: { hidden: true }, entry: { setAttribute() {} },
    options: { isImmersive: () => true, isEditing: () => false, buildView: route => ({
      id: route.kind === 'environment' ? `environment.${route.page}` : route.kind,
      title: '操作', breadcrumb: [], controls: [], status: [], back: customBack, close() {},
      revision: stack.revision, worldRevision: stack.worldRevision,
    }) },
  });
  const render = () => { host.renderRoute(); return host.readView(); };
  stack.open({ kind: 'home' });
  assert.equal(render().canGoBack, false);
  assert.equal(host.backButton.hidden, true);
  stack.push({ kind: 'environment', page: 'overview' });
  assert.equal(render().canGoBack, true);
  assert.equal(host.backButton.hidden, false);
  stack.push({ kind: 'environment', page: 'sound' });
  assert.equal(render().canGoBack, true);
  assert.equal(host.readView().back, undefined, 'Stack Back must not be injected as a callback that recursively invokes host.back');
  host.back(); assert.equal(host.currentRoute.page, 'overview'); assert.equal(host.readView().canGoBack, true);
  host.back(); assert.equal(host.currentRoute.kind, 'home'); assert.equal(host.readView().canGoBack, false);
  let callbacks = 0;
  customBack = () => { ++callbacks; };
  assert.equal(render().canGoBack, true);
  assert.equal(host.readView().back, customBack);
  host.back(); assert.equal(callbacks, 1); assert.equal(host.currentRoute.kind, 'home');
  customBack = undefined;
  stack.open({ kind: 'device', sectionId: 'tap', entry: 'local' });
  assert.equal(render().canGoBack, false);
  assert.equal(host.backButton.hidden, true);
});

test('recovery opens the live reason target and never invokes choices or actions', () => {
  let remedy = 'mode', writes = 0, reads = 0;
  const source = { id: 'playback', activation: 'none', semantics: { kind: 'action' },
    read: () => { ++reads; return { label: '再生', availability: { enabled: false, reason: { code: 'BLOCKED', message: '状態を変更してください。', recoveryCommandId: remedy } } }; },
    invoke: () => { ++writes; } };
  const choice = { id: 'mode', activation: 'none', semantics: { kind: 'choice', options: [{ value: 'screening', label: '上映' }] },
    read: () => ({ label: '状態', value: 'service', availability: { enabled: true } }), invoke: () => { ++writes; } };
  const action = { id: 'disconnect', activation: 'none', semantics: { kind: 'action' },
    read: () => ({ label: '切断', availability: { enabled: true } }), invoke: () => { ++writes; } };
  const view = { id: 'watch.screening', revision: 2, worldRevision: 3, title: '映像を見る', breadcrumb: [], status: [], controls: [source, choice, action], close() {} };
  const focus = [], routes = [];
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), { currentModel: view,
    options: { recoveryRouteFor: id => id === 'mode' ? { kind: 'watch', page: 'screening' } : undefined },
    showMessage() {}, focusControl: id => focus.push(id),
    push(route) { routes.push(route); this.currentModel = { ...view, revision: 3, controls: [choice] }; },
  });
  const invocation = fields => ({ commandId: source.id, source: 'xr', gesture: 'xr-select', at: 1,
    viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, ...fields });
  assert.deepEqual(host.recover(source.id, invocation()), { kind: 'opened', commandId: 'mode' });
  assert.deepEqual(focus, ['mode']); assert.equal(writes, 0);
  remedy = 'disconnect';
  assert.deepEqual(host.recover(source.id, invocation()), { kind: 'opened', commandId: 'disconnect' });
  assert.equal(writes, 0, 'Opening an action remedy cannot disconnect, capture, play or mutate a setting');
  const beforeStale = reads;
  assert.equal(host.recover(source.id, invocation({ worldRevision: 0 })).kind, 'blocked');
  assert.equal(reads, beforeStale, 'Stale recovery does not read an old domain closure');
  remedy = 'mode'; host.currentModel = { ...view, controls: [source] };
  assert.deepEqual(host.recover(source.id, invocation()), { kind: 'opened', commandId: 'mode' });
  assert.deepEqual(routes, [{ kind: 'watch', page: 'screening' }]);
  assert.equal(host.readView().controls[0], choice); assert.equal(writes, 0);
});

test('route retirement clears old sensitive fields before detaching old DOM and replacing the shared model', () => {
  const stack = new ExplorationRouteStack(); stack.open({ kind: 'environment', page: 'sound' });
  const input = { value: 'SYNTHETIC-DRAFT' }, output = { value: 'SYNTHETIC-CONFIRMATION' }, order = [];
  const dialog = { open: false }, body = { dataset: {}, parentElement: dialog, scrollTop: 0 };
  const oldCommands = ['code', 'verification'].map(id => ({ id, activation: 'none', semantics: { kind: 'text', sensitive: true, readOnly: id === 'verification', autocomplete: 'off' },
    read: () => ({ label: id, availability: { enabled: true } }), readSensitiveForUI: () => assert.fail('Retirement must not read private values'),
    clearSensitive: () => { assert.equal(host.currentModel, oldView); order.push(`clear:${id}`); } }));
  const oldView = { id: 'watch.source', revision: 0, worldRevision: stack.worldRevision, title: '映像', breadcrumb: [], status: [], controls: oldCommands, close() {} };
  const nextView = { id: 'environment.sound', revision: stack.revision, worldRevision: stack.worldRevision, title: '音', breadcrumb: [], status: [], controls: [], close() {} };
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), { stack, dialog, body, structure: 'old', currentModel: oldView,
    controls: new Map([['code', { input }], ['verification', { output }]]), extension: undefined,
    heading: {}, breadcrumb: {}, backButton: {}, viewStatus: {}, context: {}, navigation: {}, resumeLook: {}, editBar: { hidden: true }, entry: { setAttribute() {} },
    controlGrid: { replaceChildren() { assert.equal(input.value, ''); assert.equal(output.value, ''); assert.equal(host.currentModel, oldView); order.push('detach'); } },
    options: { isImmersive: () => true, isEditing: () => false, buildView: () => nextView },
  });
  host.renderRoute();
  assert.deepEqual(order, ['clear:code', 'clear:verification', 'detach']);
  assert.equal(host.readView().id, nextView.id);
  assert.equal(host.controls.has('code'), false);
  assert.equal(input.value, '', 'The same live field is cleared even when an XR keyboard moved it outside its old form');
});

test('sensitive draft survives an ordinary refresh but retires on same-structure route or world revision changes', () => {
  const stack = new ExplorationRouteStack(); stack.open({ kind: 'watch', page: 'source' });
  const input = { value: '' }, dialog = { open: false }, body = { dataset: {}, parentElement: dialog, scrollTop: 0 };
  let clears = 0;
  const command = { id: 'code', activation: 'none', semantics: { kind: 'text', sensitive: true, autocomplete: 'off' },
    read: () => ({ label: '接続コード', availability: { enabled: true } }), clearSensitive: () => { ++clears; } };
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), { stack, dialog, body, structure: '', controls: new Map(), extension: undefined,
    heading: {}, breadcrumb: {}, backButton: {}, viewStatus: {}, context: {}, navigation: {}, resumeLook: {}, editBar: { hidden: true }, entry: { setAttribute() {} },
    controlGrid: { replaceChildren() {}, append() {} },
    renderControl: () => ({ element: {}, native: {}, input, update() {} }),
    options: { isImmersive: () => true, isEditing: () => false,
      buildView: () => ({ id: 'watch.source', revision: stack.revision, worldRevision: stack.worldRevision, title: '映像', breadcrumb: [], status: [], controls: [command], close() {} }) },
  });
  host.renderRoute(); input.value = 'SYNTHETIC-EDIT';
  host.renderRoute(); assert.equal(input.value, 'SYNTHETIC-EDIT'); assert.equal(clears, 0);
  stack.replace({ kind: 'watch', page: 'source' }); host.renderRoute(); assert.equal(input.value, ''); assert.equal(clears, 1);
  input.value = 'SYNTHETIC-EDIT'; stack.bindWorld(); host.renderRoute(); assert.equal(input.value, ''); assert.equal(clears, 2);
});

function qualityFixture(t, onApply, immersive = false) {
  const originals = Object.fromEntries(['requestAnimationFrame', 'cancelAnimationFrame', 'document']
    .map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const frames = [], xrFrames = [], feedback = [], applied = [], cancelled = new Set(), handles = new WeakMap();
  let nextHandle = 0;
  const queue = (callback, target) => { const handle = ++nextHandle; handles.set(callback, handle); target.push(callback); return handle; };
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  Object.defineProperty(globalThis, 'document', { configurable: true, writable: true, value: document });
  globalThis.requestAnimationFrame = callback => queue(callback, frames);
  globalThis.cancelAnimationFrame = handle => cancelled.add(handle);
  t.after(() => { for (const [key, descriptor] of Object.entries(originals)) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
  } });
  const session = Object.assign(new EventTarget(), { requestAnimationFrame: callback => queue(callback, xrFrames),
    cancelAnimationFrame: handle => cancelled.add(handle) });
  const app = Object.assign(Object.create(CoastApp.prototype), {
    quality: 'light', qualityTarget: undefined, qualityRequest: 0, disposed: false,
    renderer: { xr: { isPresenting: immersive, getSession: () => session } }, events: new AbortController(),
    uiHost: { refresh() { feedback.push({ applied: app.quality, requested: app.qualityTarget }); } },
    applyQuality(value) { app.quality = value; applied.push(value); onApply?.(app, value); },
  });
  const frame = async target => { for (const callback of target.splice(0)) if (!cancelled.has(handles.get(callback))) callback(0); await Promise.resolve(); };
  return { app, frames, xrFrames, feedback, applied, frame: () => frame(frames), xrFrame: () => frame(xrFrames) };
}

test('quality stays selectable while busy, displays the requested value and preserves the applied value until completion', async t => {
  const f = qualityFixture(t);
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [],
    quality: () => f.app.quality, qualityRequested: () => f.app.qualityTarget,
    qualityPending: () => f.app.qualityTarget !== undefined, setQuality: value => f.app.requestQuality(value),
  }, { restoreUiScale: false });
  const command = views.registry.get('settings.quality');
  const completion = command.invoke('high', {});
  assert.equal(command.read().availability.enabled, true);
  assert.equal(command.read().busy, true); assert.equal(command.read().value, 'high'); assert.ok(command.read().status);
  assert.equal(f.app.quality, 'light'); assert.deepEqual(f.applied, []);
  await f.frame(); await f.frame(); await completion;
  assert.equal(command.read().busy, false); assert.equal(command.read().value, 'high');
  assert.equal(f.app.quality, 'high'); assert.deepEqual(f.applied, ['high']);
});

test('returning to the applied quality cancels pending preparation and identical pending requests are harmless', async t => {
  const f = qualityFixture(t);
  const first = f.app.requestQuality('high'), generation = f.app.qualityRequest;
  await f.app.requestQuality('high');
  assert.equal(f.app.qualityRequest, generation); assert.equal(f.frames.length, 1);
  await f.app.requestQuality('light');
  assert.ok(f.app.qualityRequest > generation); assert.equal(f.app.qualityTarget, undefined);
  await f.frame(); await f.frame(); await first;
  assert.equal(f.app.quality, 'light'); assert.deepEqual(f.applied, []);
  assert.equal(f.app.qualityTarget, undefined);
  const superseded = f.app.requestQuality('high');
  await f.app.requestQuality('light');
  const latest = f.app.requestQuality('high');
  await f.frame(); await f.frame(); await Promise.all([superseded, latest]);
  assert.deepEqual(f.applied, ['high'], 'Only the final high request may apply after a high/light/high retarget');
  assert.equal(f.app.quality, 'high'); assert.equal(f.app.qualityTarget, undefined);
});

test('an older quality finally cannot clear a newer request and only the latest preparation applies', async t => {
  let next;
  const f = qualityFixture(t, (app, value) => { if (value === 'high') next = app.requestQuality('light'); });
  const first = f.app.requestQuality('high');
  await f.frame(); await f.frame(); await first;
  assert.equal(f.app.quality, 'high'); assert.equal(f.app.qualityTarget, 'light');
  await f.frame(); await f.frame(); await next;
  assert.deepEqual(f.applied, ['high', 'light']); assert.equal(f.app.qualityTarget, undefined);
});

test('quality preparation cannot apply or refresh after its app is retired', async t => {
  const f = qualityFixture(t);
  const completion = f.app.requestQuality('high'), feedback = f.feedback.length;
  f.app.disposed = true; ++f.app.qualityRequest;
  await f.frame(); await f.frame(); await completion;
  assert.deepEqual(f.applied, []); assert.equal(f.feedback.length, feedback); assert.equal(f.app.quality, 'light');
});

test('actual quality consumer progresses on XR with Window withheld and preserves latest-request cancellation', async t => {
  const f = qualityFixture(t, undefined, true);
  const superseded = f.app.requestQuality('high'); await f.app.requestQuality('light');
  const latest = f.app.requestQuality('high');
  assert.equal(f.frames.length, 0); assert.equal(f.app.quality, 'light');
  await f.xrFrame(); assert.equal(f.app.quality, 'light');
  await f.xrFrame(); await Promise.all([superseded, latest]);
  assert.deepEqual(f.applied, ['high']); assert.equal(f.app.qualityTarget, undefined); assert.equal(f.frames.length, 0);
});

test('actual startup consumer waits for XR presentation and does not prepare audio after retirement', async t => {
  const f = qualityFixture(t, undefined, true); let preparations = 0;
  f.app.audio = { prepare() { ++preparations; return Promise.resolve(); } };
  const first = f.app.prepareStart(); assert.equal(preparations, 0);
  await f.xrFrame(); assert.equal(preparations, 0);
  await f.xrFrame(); await first; assert.equal(preparations, 1); assert.equal(f.frames.length, 0);
  const retired = f.app.prepareStart(); f.app.disposed = true; f.app.events.abort(); await retired;
  await f.xrFrame(); assert.equal(preparations, 1);
});

for (const immersive of [false, true]) test(`travel cancellation settles actual candidate preparation without another ${immersive ? 'XR' : 'Window'} frame`, async t => {
  const f = qualityFixture(t, undefined, immersive), request = new AbortController();
  let audioPreparations = 0;
  f.app.audio = { prepare() { ++audioPreparations; return Promise.resolve(); } };
  const pending = f.app.prepareStart(request.signal);
  await (immersive ? f.xrFrame() : f.frame());
  request.abort(); await pending;
  assert.equal(f.app.events.signal.aborted, true);
  assert.equal(audioPreparations, 0, 'The retired candidate never begins audio preparation');
  // The fake Window queue retains cancelled handles; settlement above requires
  // no new frame. A later queued callback must remain unable to start audio.
  await (immersive ? f.xrFrame() : f.frame());
  assert.equal(audioPreparations, 0);
});

test('request cancellation also settles an already pending candidate audio preparation', async t => {
  const f = qualityFixture(t, undefined, true), request = new AbortController();
  let audioPreparations = 0, finish;
  f.app.audio = { prepare() { ++audioPreparations; return new Promise(resolve => { finish = resolve; }); } };
  const pending = f.app.prepareStart(request.signal);
  await f.xrFrame(); await f.xrFrame(); assert.equal(audioPreparations, 1);
  request.abort(); await pending;
  assert.equal(f.app.events.signal.aborted, true); assert.equal(f.frames.length, 0);
  finish(); await Promise.resolve(); assert.equal(audioPreparations, 1);
});

function travelPresentationFixture(t, immersive) {
  const f = qualityFixture(t, undefined, immersive), status = [], operations = [];
  let allocations = 0, oldDisposals = 0;
  const oldWorld = { dispose() { ++oldDisposals; } }, oldURL = new URL('https://fixture.invalid/?world=residence&place=living-theater&time=day');
  const allocate = () => { ++allocations; throw new Error('fixture-scene-allocation'); };
  // Stop the real CoastWorld loader at its first texture/canvas request, before
  // terrain construction. No network, renderer or full world is created here.
  globalThis.document.createElementNS = allocate; globalThis.document.createElement = allocate;
  Object.assign(f.app, { travelRequest: 0, world: oldWorld, currentUrl: oldURL,
    controls: { releaseInput() { operations.push('release-input'); } },
    desktopGrab: { release() { operations.push('release-grab'); } },
    showTravelStatus(_message, loading = false) { status.push(loading); operations.push(loading ? 'loading' : 'failed'); },
  });
  f.app.uiHost.close = () => operations.push('close');
  return { ...f, status, operations, oldWorld, oldURL,
    get allocations() { return allocations; }, get oldDisposals() { return oldDisposals; },
    start() { return f.app.changeWorld(new URL('https://fixture.invalid/?world=coast&place=inlet&time=day')); },
    frame: immersive ? f.xrFrame : f.frame };
}

for (const immersive of [false, true]) test(`actual travel requests loading before allocation and drops a superseded request on ${immersive ? 'XR' : 'Window'} frames`, async t => {
  const f = travelPresentationFixture(t, immersive), pending = f.start();
  assert.deepEqual(f.status, [true]); assert.equal(f.operations.at(-1), 'loading'); assert.equal(f.allocations, 0);
  if (immersive) assert.equal(f.frames.length, 0, 'XR travel does not wait for the Window clock');
  await f.frame(); assert.equal(f.allocations, 0); assert.deepEqual(f.status, [true]);
  ++f.app.travelRequest;
  await f.frame(); await pending;
  assert.equal(f.allocations, 0); assert.equal(f.oldDisposals, 0); assert.deepEqual(f.status, [true]);
  assert.equal(f.app.world, f.oldWorld); assert.equal(f.app.currentUrl, f.oldURL);
});

test('actual travel abort settles its presentation wait without allocating or changing the old world', async t => {
  const f = travelPresentationFixture(t, true), pending = f.start();
  await f.frame(); f.app.events.abort(); await pending;
  await f.frame();
  assert.equal(f.allocations, 0); assert.equal(f.oldDisposals, 0); assert.deepEqual(f.status, [true]);
  assert.equal(f.app.world, f.oldWorld); assert.equal(f.app.currentUrl, f.oldURL);
});

test('actual travel begins the real scene loader only after its second presentation callback', async t => {
  const f = travelPresentationFixture(t, true), pending = f.start();
  assert.equal(f.allocations, 0); await f.frame(); assert.equal(f.allocations, 0);
  await f.frame(); await pending;
  assert.equal(f.allocations, 1, 'The controlled texture request proves the real loader starts after presentation');
  assert.deepEqual(f.status, [true, false], 'The controlled allocation failure retains the existing rollback status');
  assert.equal(f.oldDisposals, 0); assert.equal(f.app.world, f.oldWorld); assert.equal(f.app.currentUrl, f.oldURL);
});

test('superseding actual travel aborts the pending cooperative world factory while keeping the old world', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  let signal, aborts = 0;
  t.mock.method(CoastWorld, 'create', options => {
    signal = options.signal;
    return new Promise((_, reject) => signal.addEventListener('abort', () => {
      ++aborts; reject(signal.reason);
    }, { once: true }));
  });
  const f = travelPresentationFixture(t, true), pending = f.start();
  await f.frame(); await f.frame();
  assert.ok(signal); assert.equal(signal.aborted, false);
  f.app.retireTravelRequest(); await pending;
  assert.equal(signal.aborted, true); assert.equal(aborts, 1);
  assert.equal(f.oldDisposals, 0); assert.equal(f.app.world, f.oldWorld);
  assert.equal(f.app.currentUrl, f.oldURL); assert.deepEqual(f.status, [true]);
});

test('a stale completed travel candidate releases its actual drawables as well as special resources', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const { Scene, Mesh, BoxGeometry, MeshBasicMaterial } = await import('three');
  const scene = new Scene(), geometry = new BoxGeometry(), material = new MeshBasicMaterial();
  scene.add(new Mesh(geometry, material));
  let release, special = 0, geometries = 0, materials = 0;
  geometry.addEventListener('dispose', () => ++geometries); material.addEventListener('dispose', () => ++materials);
  t.mock.method(CoastWorld, 'create', () => new Promise(resolve => { release = resolve; }));
  const f = travelPresentationFixture(t, true), pending = f.start();
  await f.frame(); await f.frame();
  assert.equal(typeof release, 'function'); f.app.retireTravelRequest();
  release({ scene, dispose() { ++special; } }); await pending;
  assert.deepEqual([special, geometries, materials, scene.children.length], [1, 1, 1, 0]);
  assert.equal(f.oldDisposals, 0); assert.equal(f.app.world, f.oldWorld); assert.equal(f.app.currentUrl, f.oldURL);
  assert.deepEqual(f.status, [true]);
});

function travelShaderFixture(t, options = {}) {
  const f = travelPresentationFixture(t, true), shader = shaderPreparationFixture(t, { xr: true, ...options });
  const clock = f.app.renderer.xr;
  shader.renderer.xr.getSession = clock.getSession;
  Object.assign(f.app, { renderer: shader.renderer, camera: shader.camera, xrSupported: true });
  const settings = [], destination = { scene: shader.scene, setQuality(value) { settings.push(['quality', value]); },
    setTimeOfDay(value) { settings.push(['time', value]); }, whenSceneryReady() { return Promise.resolve(); },
    texturePreparationCandidates() { return []; },
    dispose() { destination.disposals++; }, disposals: 0 };
  const uploads = [];
  shader.renderer.initTexture = texture => { uploads.push(texture); };
  // initTexture is an observation-only stub here. The texture helper's own
  // fixtures independently exercise actual unpack/binding restoration.
  Object.assign(shader.renderer.state, { activeTexture() {}, bindTexture() {}, unbindTexture() {}, pixelStorei() {} });
  const scene = { id: 'coast', world: destination }, controller = new AbortController();
  const url = new URL('https://fixture.invalid/?world=coast&place=inlet&time=night');
  f.app.travelBuildAbort = controller;
  const borrowedScene = new Scene(), rig = new Group(), monitorRoot = new Group(); borrowedScene.add(rig, monitorRoot);
  f.app.xr = { rig };
  let handoffs = 0;
  f.app.monitor = { grabTarget: { object: monitorRoot }, prepareWorldChange() { handoffs++; return Promise.resolve(() => {}); } };
  return { ...f, ...shader, settings, uploads, destination, controller, scene, url, borrowedScene, rig, monitorRoot, get handoffs() { return handoffs; } };
}
const settleTravel = async () => { for (let i = 0; i < 16; i++) await Promise.resolve(); };

test('native events route once to the committed world and stop on document disposal', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const target = new EventTarget(), canvas = new EventTarget(), log = [];
  Object.defineProperty(globalThis, 'window', { value: target, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
  const world = id => {
    const note = name => () => log.push(id + ':' + name);
    return { lockView: note('look'), runtimeBindings: { history: note('history') },
      onSceneKey: note('key'), onPlacementKey: note('placement'), onUserGesture: note('gesture'),
      onPageHide: note('hide'), onPageShow: note('show') };
  };
  const binding = { current: world('a'), lifetime: new AbortController() };
  CoastApp.bindNativeInput(canvas, binding);
  target.dispatchEvent(new Event('popstate'));
  binding.current = world('b');
  canvas.dispatchEvent(new Event('click'));
  target.dispatchEvent(new Event('pageshow'));
  target.dispatchEvent(new Event('keydown'));
  binding.lifetime.abort(null);
  target.dispatchEvent(new Event('pagehide'));
  canvas.dispatchEvent(new Event('click'));
  assert.deepEqual(log.sort(), ['a:history', 'b:gesture', 'b:key', 'b:look', 'b:placement', 'b:show']);
});

function prepareArrivalMatrices(f) {
  const record = f.app.travelShaders;
  assert.equal(record.geometry, undefined);
  f.app.advanceShaderPreparation(f.camera, true);
  assert.equal(record.matricesReady, true);
  assert.ok(record.geometry);
  assert.equal(f.uploads.length, 0);
  assert.equal(f.probe.compiles, 0);
}

test('actual Coast travel preparation uses cloned layers and scene quality/time, advancing only after old main and mirror', async t => {
  const f = travelShaderFixture(t), order = [], before = f.state();
  f.camera.layers.mask = 5;
  const record = f.app.beginCoastTravelPreparation(f.scene, f.url, f.controller.signal);
  t.after(() => { record.geometry?.dispose(); record.preparation?.dispose(); record.textures.dispose(); });
  assert.deepEqual(f.settings, [['time', 'night'], ['quality', 'light']]);
  assert.equal(record.camera.layers.mask, 5); assert.notEqual(record.camera, f.camera); assert.equal(f.app.quality, 'light');
  assert.deepEqual(f.state(), before); assert.equal(f.probe.compiles, 0);
  f.probe.compileHook = () => order.push('compile');
  const oldCallback = () => { order.push('main', 'mirror'); f.app.advanceShaderPreparation(f.camera, true); };
  const waiting = f.app.settleCoastTravelPreparation(record); await settleTravel();
  assert.equal(record.preparation.timings.batchObjectLimit, 512, 'Only the Coast consumer opts into the measured larger batch');
  oldCallback(); assert.deepEqual(order, ['main', 'mirror']);
  assert.equal(record.matricesReady, true);
  oldCallback(); assert.deepEqual(order, ['main', 'mirror', 'main', 'mirror', 'compile']);
  oldCallback(); f.probe.complete = true; oldCallback(); oldCallback();
  await waiting; assert.equal(record.preparation.state, 'ready'); assert.equal(f.probe.compiles, 2); assert.deepEqual(f.state(), before);
  assert.equal(f.frames.length, 0); assert.equal(f.xrFrames.length, 0); assert.equal(f.handoffs, 0);
  const appSource = readFileSync(new URL('../src/coast/CoastApp.ts', import.meta.url), 'utf8');
  const render = appSource.slice(appSource.indexOf('private readonly render ='));
  assert.ok(render.indexOf('this.renderer.render(') < render.indexOf('this.immersiveMirror?.copy(frame)'));
  assert.ok(render.indexOf('this.immersiveMirror?.copy(frame)') < render.indexOf('this.advanceShaderPreparation(viewer, immersive)'));
});

test('all authored Coast preparation poses match actual controls support and eye height without constructing controls', t => {
  const f = travelShaderFixture(t);
  for (const pose of EXPLORATION_WORLDS.find(world => world.id === 'coast').places) {
    const url = new URL(`https://fixture.invalid/?world=coast&place=${pose.id}&time=day`);
    const record = f.app.beginCoastTravelPreparation(f.scene, url, f.controller.signal);
    const camera = new PerspectiveCamera(); camera.rotation.order = 'YXZ';
    const controls = Object.assign(Object.create(CoastControls.prototype), { camera,
      navigation: { bounds: COAST_BOUNDS, groundHeight, waterLevel: coastWaterLevel }, cancelPostureView() {} });
    controls.placeCamera(pose);
    assert.deepEqual(record.camera.position.toArray(), camera.position.toArray(), pose.id);
    assert.deepEqual(record.camera.quaternion.toArray(), camera.quaternion.toArray(), pose.id);
    record.textures.dispose();
  }
});

for (const relation of ['nested', 'same-root']) test(`Coast preflight borrows ${relation} rig/monitor roots without duplicate objects or parent changes`, async t => {
  const f = travelShaderFixture(t), material = new MeshStandardMaterial(), controllerMesh = new Mesh(undefined, material);
  f.rig.add(controllerMesh);
  if (relation === 'nested') { f.rig.add(f.monitorRoot); f.monitorRoot.add(new Mesh(controllerMesh.geometry, material)); }
  else f.app.monitor.grabTarget.object = f.rig;
  const rigParent = f.rig.parent, monitorParent = f.monitorRoot.parent;
  let disposals = 0; material.addEventListener('dispose', () => { disposals++; });
  const record = f.app.beginCoastTravelPreparation(f.scene, f.url, f.controller.signal);
  t.after(() => { record.geometry?.dispose(); record.preparation?.dispose(); record.textures.dispose(); controllerMesh.geometry.dispose(); material.dispose(); });
  const rejected = assert.rejects(f.app.settleCoastTravelPreparation(record)); await settleTravel();
  const expected = relation === 'nested' ? 3 : 2;
  assert.equal(record.preparation.coverage.extraRootCount, relation === 'nested' ? 2 : 1);
  assert.equal(record.preparation.timings.drawableCount, expected);
  prepareArrivalMatrices(f);
  f.app.advanceShaderPreparation(f.camera, true);
  // r184 compiles drawables via traverse; traverseVisible is reserved for light
  // collection and deliberately empty on CompileBatch to avoid duplicate lights.
  const seen = f.probe.submissions.at(-1).objects;
  assert.equal(seen.length, expected); assert.equal(new Set(seen).size, expected);
  assert.equal(f.rig.parent, rigParent); assert.equal(f.monitorRoot.parent, monitorParent);
  f.controller.abort(); await rejected;
  assert.equal(f.rig.parent, rigParent); assert.equal(f.monitorRoot.parent, monitorParent); assert.equal(disposals, 0);
});

test('actual travel uploads at most one selected texture per callback before shader submission, retaining partial coverage', async t => {
  const f = travelShaderFixture(t), first = new DataTexture(new Uint8Array(4), 1, 1), second = new DataTexture(new Uint8Array(4), 1, 1), unready = new Texture();
  first.needsUpdate = second.needsUpdate = true;
  f.destination.texturePreparationCandidates = () => [first, second, unready];
  const record = f.app.beginCoastTravelPreparation(f.scene, f.url, f.controller.signal);
  t.after(() => { record.geometry?.dispose(); record.preparation?.dispose(); record.textures.dispose(); first.dispose(); second.dispose(); unready.dispose(); });
  const waiting = f.app.settleCoastTravelPreparation(record); await settleTravel();
  assert.equal(record.preparation, undefined); assert.equal(f.probe.compiles, 0);
  prepareArrivalMatrices(f);
  f.app.advanceShaderPreparation(f.camera, true); assert.deepEqual(f.uploads, [first]); assert.equal(f.probe.compiles, 0);
  f.app.advanceShaderPreparation(f.camera, true); assert.deepEqual(f.uploads, [first, second]); assert.equal(f.probe.compiles, 0);
  await settleTravel(); assert.equal(record.textures.state, 'partial'); assert.equal(record.textures.coverage.deferred, 1);
  assert.equal(record.textures.coverage.actualVRAMMeasured, false);
  f.probe.complete = true; for (let i = 0; i < 4; i++) f.app.advanceShaderPreparation(f.camera, true);
  await waiting; assert.equal(f.probe.compiles, 2); assert.equal(f.frames.length, 0); assert.equal(f.xrFrames.length, 0);
});

for (const boundary of ['abort', 'sessionend', 'contextloss', 'quality']) test(`texture-stage ${boundary} settles without uploading or starting shader work`, async t => {
  const f = travelShaderFixture(t), texture = new DataTexture(new Uint8Array(4), 1, 1); texture.needsUpdate = true;
  let disposals = 0; texture.addEventListener('dispose', () => { disposals++; });
  f.destination.texturePreparationCandidates = () => [texture];
  const record = f.app.beginCoastTravelPreparation(f.scene, f.url, f.controller.signal);
  t.after(() => { record.geometry?.dispose(); record.preparation?.dispose(); record.textures.dispose(); texture.dispose(); });
  const rejected = assert.rejects(f.app.settleCoastTravelPreparation(record));
  let quality;
  if (boundary === 'abort') f.controller.abort();
  else if (boundary === 'sessionend') f.renderer.xr.dispatchEvent({ type: 'sessionend' });
  else if (boundary === 'contextloss') { f.probe.lost = true; f.renderer.domElement.dispatchEvent(new Event('webglcontextlost')); }
  else quality = f.app.requestQuality('high');
  await rejected;
  f.app.advanceShaderPreparation(f.camera, true);
  assert.equal(record.geometry, undefined);
  assert.equal(record.preparation, undefined); assert.equal(f.uploads.length, 0); assert.equal(f.probe.compiles, 0);
  assert.equal(disposals, 0, 'The preparation queue never owns/disposes the world texture'); assert.equal(f.oldDisposals, 0);
  if (quality) { await f.frame(); await f.frame(); await quality; }
  assert.equal(f.frames.length, 0);
});

test('actual Coast shader failure rolls back before audio handoff or candidate App construction', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); t.mock.method(CoastWorld, 'create', async () => f.destination);
  f.probe.compileThrows = true;
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  assert.ok(f.app.travelShaders); assert.equal(f.handoffs, 0);
  prepareArrivalMatrices(f);
  f.app.advanceShaderPreparation(f.camera, true); await pending;
  assert.equal(f.app.travelShaders, undefined); assert.equal(f.destination.disposals, 1);
  assert.equal(f.oldDisposals, 0); assert.equal(f.app.world, f.oldWorld); assert.equal(f.app.currentUrl, f.oldURL);
  assert.equal(f.handoffs, 0); assert.deepEqual(f.status, [true, false]);
});

test('actual Coast travel waits for late scenery before constructing the shader inventory', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); let ready;
  f.destination.whenSceneryReady = () => new Promise(resolve => { ready = resolve; });
  t.mock.method(CoastWorld, 'create', async () => f.destination);
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  assert.equal(typeof ready, 'function'); assert.equal(f.app.travelShaders, undefined); assert.equal(f.probe.compiles, 0);
  const late = new Mesh(undefined, new MeshStandardMaterial()); f.destination.scene.add(late);
  f.probe.compileHook = (_renderer, scene) => { assert.ok(scene.children.includes(late)); };
  f.probe.compileThrows = true; ready(); await settleTravel();
  prepareArrivalMatrices(f);
  f.app.advanceShaderPreparation(f.camera, true); await pending;
  assert.equal(f.probe.compiles, 1); assert.equal(f.destination.disposals, 1); assert.equal(f.oldDisposals, 0);
});

test('actual scenery-ready wait aborts travel without a frame and later asset completion cannot begin preflight', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); let finishAssets;
  f.destination.sceneryReady = new Promise(resolve => { finishAssets = resolve; });
  f.destination.whenSceneryReady = function (signal) { return CoastWorld.prototype.whenSceneryReady.call(this, signal); };
  t.mock.method(CoastWorld, 'create', async () => f.destination);
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  assert.equal(f.app.travelShaders, undefined); f.app.retireTravelRequest(); await pending;
  finishAssets(); await settleTravel();
  assert.equal(f.app.travelShaders, undefined); assert.equal(f.probe.compiles, 0); assert.equal(f.handoffs, 0);
  assert.equal(f.destination.disposals, 1); assert.equal(f.oldDisposals, 0);
  assert.equal(f.frames.length, 0); assert.equal(f.xrFrames.length, 0);
});

test('actual Coast shader wait cancels without another frame and late callbacks cannot compile', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); t.mock.method(CoastWorld, 'create', async () => f.destination);
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  const record = f.app.travelShaders; assert.ok(record);
  f.app.retireTravelRequest(); await pending;
  assert.equal(record.preparation.state, 'disposed'); assert.equal(f.app.travelShaders, undefined);
  f.app.advanceShaderPreparation(f.camera, true); record.preparation.advance(record.camera);
  assert.equal(f.probe.compiles, 0); assert.equal(f.handoffs, 0); assert.equal(f.oldDisposals, 0);
  assert.equal(f.destination.disposals, 1); assert.equal(f.frames.length, 0); assert.equal(f.xrFrames.length, 0);
});

test('a new quality generation retires even a ready Coast preparation before world handoff', async t => {
  const f = travelShaderFixture(t), record = f.app.beginCoastTravelPreparation(f.scene, f.url, f.controller.signal);
  t.after(() => { record.geometry?.dispose(); record.preparation?.dispose(); record.textures.dispose(); });
  const preparation = f.app.settleCoastTravelPreparation(record); await settleTravel();
  prepareArrivalMatrices(f);
  f.probe.complete = true;
  for (let i = 0; i < 4; i++) f.app.advanceShaderPreparation(f.camera, true);
  await preparation;
  assert.equal(record.preparation.state, 'ready');
  const quality = f.app.requestQuality('high');
  assert.equal(f.controller.signal.aborted, true); assert.equal(f.app.travelShaderGenerationCurrent(record), false);
  assert.equal(record.preparation.state, 'cancelled'); assert.equal(f.app.quality, 'light');
  await f.frame(); await f.frame(); await quality;
  assert.equal(f.app.quality, 'high'); assert.equal(f.frames.length, 0);
});

test('a fresh output key while audio handoff waits reopens preparation and rolls back before candidate construction', async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); let finishHandoff;
  f.app.monitor.prepareWorldChange = () => new Promise(resolve => { finishHandoff = resolve; });
  t.mock.method(CoastWorld, 'create', async () => f.destination);
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  prepareArrivalMatrices(f);
  f.probe.complete = true;
  for (let i = 0; i < 4; i++) f.app.advanceShaderPreparation(f.camera, true);
  await settleTravel(); assert.equal(typeof finishHandoff, 'function');
  const record = f.app.travelShaders; assert.equal(record.preparation.state, 'ready');
  f.renderer.outputColorSpace = 'srgb-linear'; f.app.advanceShaderPreparation(f.camera, true);
  assert.equal(record.preparation.state, 'pending'); finishHandoff(() => {}); await pending;
  assert.equal(f.destination.disposals, 1); assert.equal(f.oldDisposals, 0); assert.equal(f.app.travelShaders, undefined);
  assert.deepEqual(f.status, [true, false]);
});

for (const boundary of ['sessionend', 'contextloss']) test(`actual Coast preparation ${boundary} settles without extra frames and keeps the old world`, async t => {
  const { CoastWorld } = await import('../src/coast/CoastWorld.ts');
  const f = travelShaderFixture(t); t.mock.method(CoastWorld, 'create', async () => f.destination);
  const pending = f.start(); await f.frame(); await f.frame(); await settleTravel();
  assert.ok(f.app.travelShaders);
  if (boundary === 'sessionend') f.renderer.xr.dispatchEvent({ type: 'sessionend' });
  else { f.probe.lost = true; f.renderer.domElement.dispatchEvent(new Event('webglcontextlost')); }
  await pending;
  assert.equal(f.app.travelShaders, undefined); assert.equal(f.destination.disposals, 1); assert.equal(f.oldDisposals, 0);
  assert.equal(f.handoffs, 0); assert.equal(f.frames.length, 0); assert.equal(f.xrFrames.length, 0);
});

function sceneFocusFixture(t) {
  class EventPort {
    listeners = new Map();
    addEventListener(type, listener) {
      this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
    }
    removeEventListener(type, listener) {
      this.listeners.set(type, (this.listeners.get(type) ?? []).filter(value => value !== listener));
    }
    dispatch(type, fields = {}) {
      const event = { type, target: this, defaultPrevented: false, repeat: false, ctrlKey: false, metaKey: false, altKey: false,
        preventDefault() { this.defaultPrevented = true; }, ...fields };
      for (const listener of this.listeners.get(type) ?? []) listener(event);
      return event;
    }
  }
  let document;
  class FocusElement extends EventPort {
    constructor(kind, inDialog = false) { super(); this.kind = kind; this.inDialog = inDialog; }
    isConnected = true;
    attributes = new Map();
    focusCalls = 0;
    setAttribute(name, value) { this.attributes.set(name, value); }
    getClientRects() { return [{}]; }
    focus() { ++this.focusCalls; document.activeElement = this; }
    closest(selector) {
      if (selector === 'dialog') return this.inDialog ? this : null;
      if (selector.startsWith('.coast-ui ')) return this.kind === 'button' ? this : null;
      if (selector.startsWith('button, a, input')) return ['button', 'input'].includes(this.kind) ? this : null;
      return null;
    }
  }
  const window = new EventPort(), body = new FocusElement('body'), canvas = new FocusElement('canvas');
  const entry = new FocusElement('button'), input = new FocusElement('input', true);
  let focused = true, placementMode = null, cleanups = 0;
  document = Object.assign(new EventPort(), { body, activeElement: body, pointerLockElement: null,
    visibilityState: 'visible', hasFocus: () => focused, exitPointerLock() { this.pointerLockElement = null; } });
  const globals = { window, document, Element: FocusElement, HTMLElement: FocusElement, navigator: { getGamepads: () => [] } };
  const originals = Object.entries(globals).map(([name, value]) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    return [name, original];
  });
  const camera = new PerspectiveCamera();
  const controls = new CoastControls(camera, canvas, { onMovementChange() {}, onLockChange() {}, onLockError() {} });
  t.after(() => {
    controls.dispose();
    for (const [name, original] of originals.reverse()) {
      if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name];
    }
  });
  const dialog = { open: false, close() { this.open = false; } }, editBar = { hidden: true };
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), { stack: new ExplorationRouteStack(),
    controls: new Map(), entry, returnFocus: null, dialog, editBar, resumeLook: { hidden: true }, currentModel: undefined, extension: undefined,
    structure: '', closing: false, options: { canvas, beforeOpen: () => controls.releaseInput(),
      beforeClose() { ++cleanups; placementMode = null; controls.releaseInput(); }, isImmersive: () => false },
    refreshHud() {}, renderRoute() {}, focusHeading() {},
  });
  const app = Object.assign(Object.create(CoastApp.prototype), { uiHost: host, monitor: undefined, seatTransition: undefined, loadingTravel: false });
  const xr = Object.assign(Object.create(CoastXR.prototype), { worldGrab: { bind() {}, release() {} },
    input: new ImmersiveControls(), menuAnchor: new ImmersiveMenuAnchor(), models: { hide() {} },
    rig: new Group(), camera: new PerspectiveCamera(), menu: undefined, vignette: { reset() {} },
    active: null, scenePresses: new Set(), poseEpoch: 0 });
  return { window, document, body, canvas, entry, input, camera, controls, host, app, xr, dialog, editBar,
    bind: () => xr.bind({ scene: new Scene(), camera, controls, ui: host }),
    key: (code, target = document.activeElement) => window.dispatch('keydown', { code, target }),
    up: (code, target = document.activeElement) => window.dispatch('keyup', { code, target }),
    frame() { if (!app.sceneInputBlocked()) controls.update(.05); },
    set focused(value) { focused = value; },
    get placementMode() { return placementMode; }, set placementMode(value) { placementMode = value; },
    get cleanups() { return cleanups; },
  };
}

test('inactive close and closed XR relocation preserve focus while retiring sensitive state, edit mode and held input', t => {
  const f = sceneFocusFixture(t), input = { value: 'SYNTHETIC-DRAFT' }, output = { value: 'SYNTHETIC-OUTPUT' };
  let cleared = 0, disposed = 0, removed = 0;
  f.host.returnFocus = f.entry;
  f.host.currentModel = { controls: [{ id: 'code', semantics: { kind: 'text', sensitive: true }, clearSensitive() { ++cleared; } }] };
  f.host.controls.set('code', { input, output });
  f.host.extension = { dispose() { ++disposed; }, element: { remove() { ++removed; } } };
  f.placementMode = 'move'; f.key('KeyW');
  f.host.close();
  assert.equal(f.document.activeElement, f.body);
  assert.equal(f.entry.focusCalls, 0); assert.equal(f.host.active, false);
  assert.equal(input.value, ''); assert.equal(output.value, ''); assert.equal(cleared, 1);
  assert.equal(disposed, 1); assert.equal(removed, 1); assert.equal(f.host.extension, undefined);
  assert.equal(f.placementMode, null); assert.equal(f.controls.keys.size, 0); assert.equal(f.cleanups, 1);
  f.canvas.focus(); f.bind(); f.xr.relocate();
  assert.equal(f.document.activeElement, f.canvas, 'A closed relocation must not use an old return-focus target');
  assert.equal(f.entry.focusCalls, 0); assert.equal(f.cleanups, 3);
});

test('closing an actual workspace, native dialog or editing bar resumes its connected canvas without claiming a detached target', t => {
  const f = sceneFocusFixture(t);
  f.host.open({ kind: 'home' }, f.canvas); f.dialog.open = true; f.input.focus();
  f.host.close();
  assert.equal(f.document.activeElement, f.canvas); assert.equal(f.dialog.open, false); assert.equal(f.host.active, false);
  f.dialog.open = true; f.input.focus(); f.host.close();
  assert.equal(f.document.activeElement, f.canvas, 'A native dialog still owns focus retirement if the stack was already cleared');
  f.editBar.hidden = false; f.placementMode = 'rotate'; f.input.focus(); f.host.close();
  assert.equal(f.document.activeElement, f.canvas); assert.equal(f.editBar.hidden, true); assert.equal(f.placementMode, null);
  f.host.open({ kind: 'home' }, f.canvas); f.canvas.isConnected = false; f.input.focus(); f.host.close();
  assert.equal(f.document.activeElement, f.input, 'A detached canvas cannot claim focus');
  assert.equal(f.cleanups, 4);
});

test('startup XR binding leaves BODY ready for the first scene keys after delayed focus, and modal input remains exclusive', t => {
  const f = sceneFocusFixture(t);
  f.bind();
  assert.equal(f.document.activeElement, f.body); assert.equal(f.document.pointerLockElement, null);
  assert.equal(f.host.active, false); assert.equal(f.app.sceneInputBlocked(), false);
  f.focused = false; f.window.dispatch('focus');
  assert.equal(f.key('KeyF').defaultPrevented, false, 'An unfocused document cannot start a scene action');
  f.focused = true;
  assert.equal(f.key('KeyF').defaultPrevented, true); f.up('KeyF');
  assert.equal(f.controls.currentMovement, 'flight'); f.key('KeyF'); f.up('KeyF');
  assert.equal(f.key('Space').defaultPrevented, true); f.up('Space');
  const jumpHeight = f.camera.position.y;
  f.frame(); assert.ok(f.camera.position.y > jumpHeight, 'The first Space starts an actual jump');
  for (let frame = 0; frame < 60; ++frame) f.frame();
  assert.ok(Math.abs(f.camera.position.y - jumpHeight) < 1e-6);
  const eyeHeight = f.camera.position.y;
  assert.equal(f.key('KeyC').defaultPrevented, true); f.up('KeyC'); f.frame();
  assert.ok(Math.abs(f.camera.position.y - eyeHeight + .5) < 1e-6);
  f.key('KeyC'); f.up('KeyC'); f.frame();
  assert.ok(Math.abs(f.camera.position.y - eyeHeight) < 1e-6);
  for (const code of ['KeyW', 'KeyA', 'KeyS', 'KeyD']) {
    const before = f.camera.position.clone();
    assert.equal(f.key(code).defaultPrevented, true); f.frame(); f.up(code);
    assert.ok(Math.hypot(f.camera.position.x - before.x, f.camera.position.z - before.z) > .2, code);
  }
  f.key('KeyW'); f.host.open({ kind: 'home' }, f.entry); f.input.focus();
  assert.equal(f.controls.keys.size, 0, 'Opening the workspace releases a key held in the scene');
  const before = f.camera.position.clone();
  assert.equal(f.key('KeyW').defaultPrevented, false); f.frame();
  assert.equal(f.app.sceneInputBlocked(), true); assert.equal(f.controls.keys.size, 0);
  assert.deepEqual(f.camera.position, before);
  f.host.close(); f.frame(); assert.deepEqual(f.camera.position, before, 'Closing cannot resume a held movement');
  assert.equal(f.document.activeElement, f.canvas);
  assert.equal(f.key('KeyF').defaultPrevented, true); f.up('KeyF');
  assert.equal(f.key('KeyF').defaultPrevented, true); f.up('KeyF');
  assert.equal(f.key('Space').defaultPrevented, true); f.up('Space');
  assert.equal(f.controls.jumpQueued, true, 'Closing resumes all canvas scene actions consistently');
  f.up('KeyW'); f.key('KeyW'); f.frame(); f.up('KeyW');
  assert.ok(Math.hypot(f.camera.position.x - before.x, f.camera.position.z - before.z) > .2);
});

test('VR guidance appears once for an identical disabled reason and retains distinct preparation, failure and ready details', () => {
  let current, reads = 0;
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], monitor: () => undefined,
    xrState() { ++reads; return current; }, toggleXR() { assert.fail('Reading VR guidance must not start a session'); },
  }, { restoreUiScale: false });
  const host = { element: { style: { setProperty() {} } }, revision: 1, worldRevision: 1, close() {} };
  const cases = [
    { label: 'VRへの対応を確認中', availability: { enabled: false, reason: { code: 'xr.checking', message: '対応を確認しています。' } },
      busy: true, status: '対応を確認しています。', visible: ['対応を確認しています。'] },
    { label: 'VRの描画を準備中', availability: { enabled: false, reason: { code: 'xr.preparing', message: '描画を準備しています。' } },
      busy: true, status: '描画を準備しています。', visible: ['描画を準備しています。'] },
    { label: 'VRを開始', availability: { enabled: false, reason: { code: 'xr.unavailable', message: 'この環境ではVRを利用できません。', recoveryCommandId: 'nav.preferences.xr' } },
      busy: false, status: 'この環境ではVRを利用できません。', visible: ['この環境ではVRを利用できません。'] },
    { label: 'VRを開始', availability: { enabled: false, reason: { code: 'xr.error', message: 'VRを開始できませんでした。', recoveryCommandId: 'nav.preferences.xr' } },
      busy: false, status: '接続を確認して、もう一度試してください。', visible: ['接続を確認して、もう一度試してください。', 'VRを開始できませんでした。'] },
    { label: 'VRを開始', availability: { enabled: true }, busy: false, status: 'ヘッドセットを接続して開始してください。',
      visible: ['ヘッドセットを接続して開始してください。'] },
    { label: '描画準備をやり直す', availability: { enabled: true }, busy: false, status: '描画を準備できませんでした。再試行できます。',
      visible: ['描画を準備できませんでした。再試行できます。'] },
    { label: 'VRを終了', availability: { enabled: true }, busy: false, status: 'VRで探索しています。', visible: ['VRで探索しています。'] },
    { label: 'VRを開始', availability: { enabled: false, reason: { code: 'xr.detail', message: '接続を確認してください。' } },
      busy: false, status: '接続を確認してください。 詳細を開けます。', visible: ['接続を確認してください。 詳細を開けます。', '接続を確認してください。'] },
  ];
  for (const item of cases) for (const route of [{ kind: 'watch', page: 'source' }, { kind: 'preferences', page: 'xr' }]) {
    current = item; reads = 0;
    const model = views.build(route, host), command = model.controls.find(command => command.id === 'xr.session.entry');
    assert.ok(command); assert.equal(reads, 0, 'The containing view must not independently read and repeat the command state');
    assert.deepEqual(model.status, []);
    const state = command.read();
    assert.equal(reads, 1, 'Label, availability, pending state and detail come from one current snapshot');
    assert.equal(state.label, item.label); assert.equal(state.busy, item.busy);
    assert.equal(state.availability, item.availability, 'The structured reason and recovery reference remain intact');
    assert.deepEqual([state.status, !state.availability.enabled && state.availability.reason.message].filter(Boolean), item.visible);
    reads = 0;
    const projection = projectImmersiveView({ ...model, controls: [command] }, 0, undefined, command.id);
    assert.equal(reads, 1);
    assert.deepEqual(projection.rows.filter(row => row.id.startsWith('detail-')).map(row => row.label), [item.label, ...item.visible]);
    assert.equal(projection.targets.some(target => target.action.kind === 'recovery'),
      !item.availability.enabled && Boolean(item.availability.reason.recoveryCommandId));
  }
});

test('VR status presentation preserves fresh dispatch eligibility, synchronous activation and both catalog feature bindings', () => {
  let current = { label: 'VRを開始', availability: { enabled: false, reason: { code: 'xr.unavailable', message: 'VRを利用できません。' } },
    busy: false, status: 'VRを利用できません。' }, reads = 0, starts = 0;
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], monitor: () => undefined,
    xrState() { ++reads; return current; }, toggleXR() { ++starts; return Promise.resolve(); },
  }, { restoreUiScale: false });
  const host = { element: { style: { setProperty() {} } }, revision: 2, worldRevision: 3, close() {} };
  const catalog = views.registry.catalog(), ids = views.registry.registeredCommandIds();
  const descriptor = catalog.find(entry => entry.id === 'xr.session.entry');
  assert.deepEqual(descriptor.featureBindings, [{ featureId: 'xr.session.entry' }, { featureId: 'monitor.xr.entry' }]);
  assert.equal(descriptor.invokes, true); assert.equal(descriptor.kind, 'action');
  assert.ok(descriptor.routes.some(route => route.kind === 'preferences' && route.page === 'xr'));
  for (const page of ['source', 'session']) assert.ok(descriptor.routes.some(route => route.kind === 'watch' && route.page === page));
  const model = views.build({ kind: 'preferences', page: 'xr' }, host), command = views.registry.get('xr.session.entry');
  const invocation = { commandId: command.id, source: 'dom', gesture: 'trusted-dom', at: 1,
    viewId: model.id, viewRevision: model.revision, worldRevision: model.worldRevision };
  assert.equal(dispatchUICommand(model, command.id, undefined, invocation).reason.code, 'xr.unavailable');
  assert.equal(starts, 0); assert.equal(reads, 1);
  current = { label: 'VRを開始', availability: { enabled: true }, busy: false, status: '接続したヘッドセットで開始できます。' };
  reads = 0;
  const result = dispatchUICommand(model, command.id, undefined, invocation);
  assert.equal(result.kind, 'invoked'); assert.equal(starts, 1, 'The trusted input calls the backend before returning a completion');
  assert.equal(reads, 1); assert.ok(result.completion instanceof Promise);
  assert.equal(command.activation, 'transient-user');
  assert.deepEqual(views.registry.catalog(), catalog); assert.deepEqual(views.registry.registeredCommandIds(), ids);
});

test('action-labelled toggles preserve intent without a misleading visible on state in DOM or XR', t => {
  hostDOMFixture(t);
  const command = { id: 'audio.action', activation: 'none', semantics: { kind: 'toggle', stateText: 'none' },
    read: () => ({ label: '音声を再開', value: true, status: '再開操作が必要です。', availability: { enabled: true } }), invoke() {} };
  const view = { id: 'audio.view', revision: 1, worldRevision: 1, title: '音声', breadcrumb: [], controls: [command], status: [], close() {} };
  const host = Object.create(ExplorationUIHost.prototype); host.currentModel = view; host.options = { onControlFocus() {} };
  const rendered = host.renderControl(command); rendered.update(command);
  assert.equal(rendered.native.textContent, '音声を再開'); assert.equal(rendered.native.getAttribute('aria-pressed'), 'true');
  const xr = projectImmersiveView(view, 0);
  assert.equal(xr.rows[0].detail.includes('オン'), false); assert.equal(xr.targets[0].selected, undefined);
  assert.equal(xr.targets[0].action.value, false, 'Display policy does not rewrite the command intent');
  const ordinary = { ...command, id: 'ordinary.toggle', semantics: { kind: 'toggle' } };
  assert.equal(projectImmersiveView({ ...view, controls: [ordinary] }, 0).targets[0].selected, true);
});

function hostDOMFixture(t) {
  class ElementPort {
    constructor(tagName) { this.tagName = tagName; }
    children = [];
    dataset = {};
    attributes = new Map();
    writes = [];
    text = '';
    concealed = false;
    open = false;
    isConnected = true;
    scrollTop = 0;
    style = { setProperty() {} };
    listeners = new Map();
    append(...children) { for (const child of children) { child.remove(); child.parentElement = this; this.children.push(child); } }
    remove() {
      if (this.parentElement) this.parentElement.children.splice(this.parentElement.children.indexOf(this), 1);
      this.parentElement = undefined;
    }
    replaceChildren(...children) { for (const child of [...this.children]) child.remove(); this.append(...children); }
    setAttribute(name, value) { this.attributes.set(name, value); }
    getAttribute(name) { return this.attributes.get(name) ?? null; }
    addEventListener(type, listener) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]); }
    dispatch(type, fields = {}) {
      const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...fields };
      for (const listener of this.listeners.get(type) ?? []) listener(event);
      return event;
    }
    focus() { document.activeElement = this; this.dispatch('focus'); }
    matches(selector) { return selector === ':disabled' && this.disabled === true; }
    contains(element) { return this === element || this.children.some(child => child.contains(element)); }
    querySelector(selector) { return descendants(this).find(element => element !== this && element.tagName === selector) ?? null; }
    getClientRects() { return this.hidden ? [] : [{}]; }
    getBoundingClientRect() { return { height: 0 }; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    get textContent() { return this.text; }
    set textContent(value) { this.text = value; this.writes.push(['text', value]); }
    get hidden() { return this.concealed; }
    set hidden(value) { this.concealed = value; this.writes.push(['hidden', value]); }
  }
  class ButtonPort extends ElementPort {}
  class InputPort extends ElementPort {}
  class SelectPort extends ElementPort {
    options = [];
    value = '';
    add(option) { this.options.push(option); }
  }
  class OptionPort { constructor(text, value) { this.textContent = text; this.value = value; } }
  const document = { body: new ElementPort('body'), createElement: tag => tag === 'button' ? new ButtonPort(tag)
    : tag === 'input' ? new InputPort(tag) : tag === 'select' ? new SelectPort(tag) : new ElementPort(tag) };
  document.activeElement = document.body;
  const originals = Object.entries({ document, Element: ElementPort, HTMLElement: ElementPort,
    HTMLButtonElement: ButtonPort, HTMLInputElement: InputPort, HTMLSelectElement: SelectPort, Option: OptionPort }).map(([name, value]) => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
    return [name, original];
  });
  t.after(() => { for (const [name, original] of originals.reverse()) {
    if (original) Object.defineProperty(globalThis, name, original); else delete globalThis[name];
  } });
  const descendants = element => [element, ...element.children.flatMap(descendants)];
  return { document, descendants, ButtonPort };
}

function interactionSettingsFixture(t) {
  const preferences = new ImmersivePreferences({ storage: null, mediaQuery: null });
  t.after(() => preferences.dispose());
  let runtime = { menuHand: 'left', pointHand: 'right', inputMode: 'configured-controller',
    effectivePointHand: 'right', anchor: 'hand', rearming: false, guide: '左手でメニューと移動。\n右手で選択と旋回。', availability: { enabled: true } };
  let runtimeReads = 0, handSets = 0, motionSets = 0, vignetteSets = 0;
  const port = {
    readInteractionPreferences: () => preferences.read(),
    readInteractionRuntime() { ++runtimeReads; return runtime; },
    setMenuHand(hand) {
      ++handSets; preferences.setMenuHand(hand);
      runtime = { ...runtime, menuHand: hand, pointHand: hand === 'left' ? 'right' : 'left', rearming: true,
        availability: { enabled: false, reason: { code: 'xr.input-rearming', message: 'ボタンを離し、スティックを中央に戻してください。' } } };
    },
    setMenuMotion(motion) { ++motionSets; preferences.setMenuMotion(motion); },
    setVignette(enabled) { ++vignetteSets; preferences.setVignette(enabled); },
  };
  return { port, preferences, get runtime() { return runtime; }, set runtime(value) { runtime = value; },
    get runtimeReads() { return runtimeReads; }, get handSets() { return handSets; }, get motionSets() { return motionSets; }, get vignetteSets() { return vignetteSets; } };
}

test('cinema screen light uses the same live range and reset before media preparation in desktop and XR task views', t => {
  const { document } = hostDOMFixture(t);
  let strength = 1, strengthSets = 0, mode = 'screening';
  const cinema = {
    get mode() { return mode; }, setMode(value) { mode = value; },
    get screenLightStrength() { return strength; },
    setScreenLightStrength(value) { strength = value; ++strengthSets; },
    samplePlaying: false, availability: () => ({ enabled: true }),
    readScreening: () => ({ duration: 0, position: 0, playing: false, status: { code: 'cinema.empty', message: '上映素材は未準備です。' } }),
  };
  const views = new ExplorationViews({ worldId: 'cinema', world: { artificialLightingMode: 'auto' },
    sound: { read: () => ({ status: '' }) }, cinema, sections: [], monitor: () => undefined,
    monitorLoading: () => false, monitorFailed: () => false, immersive: () => false,
    xrInteraction: interactionSettingsFixture(t).port,
    xrState: () => ({ label: 'VRを開始', availability: { enabled: true }, busy: false, status: '' }),
  }, { restoreUiScale: false });
  const host = new ExplorationUIHost({ canvas: {}, buildView: (route, owner) => views.build(route, owner),
    beforeOpen() {}, beforeClose() {}, isEditing: () => false, isImmersive: () => false,
    worldLabel: () => '映画館', movementLabel: () => '歩行', summary: () => '',
    appliedQuality: () => 'light', pendingQuality: () => undefined, lockView() {}, prepareBrowser() {},
  });
  t.after(() => host.dispose()); document.body.append(host.element);
  const rangeId = 'cinema.screen-light.strength', resetId = 'cinema.screen-light.reset';
  const invoke = (id, value, fields = {}) => {
    const view = host.readView();
    return host.invoke(id, value, { commandId: id, source: 'dom', gesture: 'trusted-dom', at: 1,
      viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, ...fields });
  };
  host.open({ kind: 'environment', page: 'lighting' });
  const range = views.registry.get(rangeId), native = host.controls.get(rangeId).native;
  assert.deepEqual(host.readView().controls.slice(0, 3).map(command => command.id), ['cinema.mode', rangeId, resetId]);
  assert.equal(native.type, 'range'); assert.equal(native.min, '0'); assert.equal(native.max, '500'); assert.equal(native.step, '5');
  assert.equal(native.value, '100'); assert.equal(native.disabled, false);
  assert.equal(native.getAttribute('aria-valuetext'), '100%');
  assert.equal(host.controls.get(rangeId).output.value, '100%');
  const caption = host.controls.get(rangeId).element.querySelector('label');
  assert.equal(caption.textContent, '映像に連動する場内光'); assert.equal(caption.htmlFor, native.id);
  assert.match(host.readView().status.join(' '), /映像の明るさ・音量は変わりません/);
  native.focus(); native.valueAsNumber = 245; native.dispatch('input');
  assert.equal(strength, 2.45); assert.equal(strengthSets, 1); assert.equal(native.value, '245');
  assert.equal(document.activeElement, native); assert.equal(host.controls.get(rangeId).output.value, '245%');
  let projection = projectImmersiveView(host.readView(), 0);
  assert.equal(projection.rows.find(row => row.id === rangeId).detail, '245%');
  assert.ok(projection.targets.some(target => target.id === resetId));
  projection = projectImmersiveView(host.readView(), 0, rangeId);
  assert.equal(projection.rows[0].label, '映像に連動する場内光  245%');
  assert.equal(projection.rows[0].rangeFraction, .49);
  assert.deepEqual(projection.targets.filter(target => target.action.kind === 'range').map(target => target.action.delta), [-5, undefined, 5]);
  assert.equal(invoke(rangeId, 250, { source: 'xr', gesture: 'xr-select' }).kind, 'invoked');
  assert.equal(strength, 2.5); assert.equal(native.value, '250');
  for (const value of [0, 500]) { assert.equal(invoke(rangeId, value).kind, 'invoked'); assert.equal(strength, value / 100); }
  const previousSets = strengthSets;
  for (const value of [-5, 505, NaN]) assert.equal(invoke(rangeId, value).reason.code, 'ui.invalid-range');
  assert.equal(invoke(rangeId, 100, { viewRevision: -1 }).reason.code, 'ui.stale-invocation');
  assert.equal(strengthSets, previousSets);
  host.open({ kind: 'watch', page: 'screening' });
  assert.equal(host.readView().controls.find(command => command.id === rangeId), range);
  assert.deepEqual(host.readView().controls.slice(0, 3).map(command => command.id), ['cinema.mode', rangeId, resetId]);
  assert.equal(host.controls.get(rangeId).native.value, '500');
  assert.equal(host.controls.has('monitor.prepare'), false);
  assert.equal(invoke('cinema.mode', 'emergency').kind, 'invoked');
  assert.equal(strength, 5); assert.equal(host.controls.get(rangeId).native.disabled, false);
  assert.equal(invoke(rangeId, 200).kind, 'invoked'); assert.equal(strength, 2);
  assert.equal(invoke(resetId, undefined, { source: 'xr', gesture: 'xr-select' }).kind, 'invoked');
  assert.equal(strength, 1); assert.equal(host.controls.get(rangeId).native.value, '100');
  assert.match(host.readView().status.join(' '), /非常・清掃中は効果を休止します/);
  for (const page of ['source', 'display', 'sound']) {
    host.open({ kind: 'watch', page });
    assert.equal(host.controls.has('monitor.prepare'), true, `${page} must retain monitor preparation`);
    assert.equal(host.controls.has(rangeId), false);
  }
});

test('world lighting outside the cinema does not expose cinema screen-light commands', t => {
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: { read: () => ({ status: '' }) }, sections: [], monitor: () => undefined },
    { restoreUiScale: false });
  const view = views.build({ kind: 'environment', page: 'lighting' }, { element: { style: { setProperty() {} } }, revision: 1,
    worldRevision: 1, close() {} });
  assert.deepEqual(view.controls.map(command => command.id), ['settings.lighting.on', 'settings.lighting.off', 'settings.lighting.auto']);
  assert.equal(views.registry.get('cinema.screen-light.strength'), undefined);
  assert.equal(views.registry.get('cinema.screen-light.reset'), undefined);
  assert.deepEqual(view.status, []);
});

test('the actual VR settings keep first-four priority, synchronous choices and focus without changing the task or media', t => {
  const { document } = hostDOMFixture(t), settings = interactionSettingsFixture(t);
  let sessionStarts = 0, mediaReads = 0, mediaChanges = 0;
  const resources = { connection: {}, stream: {}, track: {}, audioContext: {} };
  const monitor = { resources, read() { ++mediaReads; assert.fail('VR preferences do not inspect media state'); },
    disconnect() { ++mediaChanges; }, setPlacementMode() { ++mediaChanges; } };
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], monitor: () => monitor,
    status: () => '', xrInteraction: settings.port,
    xrState: () => ({ label: 'VRを終了', availability: { enabled: true }, status: 'VRで探索しています。', busy: false }),
    toggleXR() { ++sessionStarts; return Promise.resolve(); },
  }, { restoreUiScale: false });
  const host = new ExplorationUIHost({ canvas: {}, buildView: (route, owner) => views.build(route, owner),
    beforeOpen() {}, beforeClose() {}, isEditing: () => false, isImmersive: () => false,
    worldLabel: () => '海岸', movementLabel: () => '歩行', summary: () => '共有を視聴中',
    appliedQuality: () => 'light', pendingQuality: () => undefined, lockView() {}, prepareBrowser() {},
  });
  t.after(() => host.dispose()); document.body.append(host.element);
  host.openHome(); host.push({ kind: 'preferences', page: 'xr' });
  const model = host.readView(), hand = host.controls.get('xr.menu.hand').native;
  assert.equal(model.title, 'VR'); assert.deepEqual(model.breadcrumb, ['メニュー', '表示・操作', 'VR']);
  assert.deepEqual(model.controls.map(command => command.id), ['xr.session.entry', 'xr.comfort.vignette', 'xr.menu.hand', 'xr.menu.motion', 'xr.input.guide',
    'nav.preferences.display', 'nav.preferences.controls', 'nav.preferences.xr']);
  assert.equal(model.canGoBack, true); assert.equal(hand.value, 'left'); hand.focus();
  const invoke = (id, value, fields = {}) => {
    const current = host.readView();
    return host.invoke(id, value, { commandId: id, source: 'dom', gesture: 'trusted-dom', at: 1,
      viewId: current.id, viewRevision: current.revision, worldRevision: current.worldRevision, ...fields });
  };
  assert.equal(invoke('xr.menu.hand', 'right').kind, 'invoked');
  assert.equal(settings.handSets, 1); assert.equal(settings.preferences.read().menuHand, 'right');
  assert.equal(host.readView().id, model.id); assert.equal(host.revision, model.revision);
  assert.equal(document.activeElement, hand); assert.equal(hand.value, 'right'); assert.equal(hand.disabled, false);
  assert.equal(host.dialog.open, true); assert.equal(host.controls.get('xr.menu.motion').native.disabled, false);
  const vignette = views.registry.get('xr.comfort.vignette'), vignetteNative = host.controls.get(vignette.id).native;
  assert.equal(vignette.read().value, false); assert.equal(vignetteNative.getAttribute('aria-pressed'), 'false');
  const runtimeBeforeVignette = settings.runtime;
  assert.equal(invoke(vignette.id).kind, 'invoked');
  assert.equal(vignette.read().value, true); assert.equal(vignetteNative.getAttribute('aria-pressed'), 'true');
  const projected = projectImmersiveView(host.readView(), 1).targets.find(target => target.id === vignette.id);
  assert.equal(projected.selected, true); assert.equal(projected.action.kind, 'command');
  assert.equal(projected.action.commandId, vignette.id); assert.equal(projected.action.value, false);
  assert.equal(invoke(projected.action.commandId, projected.action.value, { source: 'xr', gesture: 'xr-select' }).kind, 'invoked');
  assert.equal(vignette.read().value, false); assert.equal(vignetteNative.getAttribute('aria-pressed'), 'false');
  assert.equal(settings.vignetteSets, 2); assert.equal(settings.runtime, runtimeBeforeVignette);
  assert.equal(host.readView().id, model.id); assert.equal(host.revision, model.revision);
  const guide = views.registry.get('xr.input.guide').read();
  assert.equal(guide.busy, true); assert.equal(guide.availability, settings.runtime.availability);
  assert.equal(guide.availability.reason.code, 'xr.input-rearming');
  assert.equal(invoke('xr.menu.hand', 'unknown').reason.code, 'ui.invalid-choice'); assert.equal(settings.handSets, 1);
  assert.equal(invoke('xr.menu.motion', 'reduced', { source: 'xr', gesture: 'xr-select' }).kind, 'invoked');
  assert.equal(settings.preferences.read().menuMotion, 'reduced'); assert.equal(settings.preferences.reducedMotion, true);
  assert.equal(settings.motionSets, 1); assert.equal(host.readView().id, model.id);
  assert.equal(invoke('xr.menu.hand', 'left', { viewRevision: -1 }).reason.code, 'ui.stale-invocation');
  assert.equal(settings.preferences.read().menuHand, 'right');
  assert.equal(invoke('xr.input.guide').reason.code, 'ui.not-actionable');
  assert.equal(sessionStarts, 0); assert.equal(mediaReads, 0); assert.equal(mediaChanges, 0); assert.equal(monitor.resources, resources);
  host.back(); assert.equal(host.readView().id, 'home'); host.close(); assert.equal(host.active, false);
  host.open({ kind: 'preferences', page: 'xr' });
  assert.equal(host.controls.get('xr.menu.hand').native.value, 'right');
  assert.equal(host.controls.get('xr.menu.motion').native.value, 'reduced');
});

test('the input guide projects one current XR snapshot and preserves each source reason without synthesizing capability', t => {
  const settings = interactionSettingsFixture(t);
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [], xrInteraction: settings.port }, { restoreUiScale: false });
  const guide = views.registry.get('xr.input.guide'), hand = views.registry.get('xr.menu.hand');
  const cases = [
    { inputMode: 'configured-controller', effectivePointHand: 'right', anchor: 'hand', rearming: false, availability: { enabled: true } },
    { inputMode: 'configured-controller', effectivePointHand: 'left', anchor: 'hand', rearming: true,
      availability: { enabled: false, reason: { code: 'xr.rearming', message: '操作を離してから続けてください。' } } },
    { inputMode: 'single-controller-fallback', effectivePointHand: 'left', anchor: 'viewer-fallback', rearming: false,
      availability: { enabled: false, reason: { code: 'xr.temporary-pointer', message: '片手でメニューを操作しています。' } } },
    { inputMode: 'hand', effectivePointHand: 'right', anchor: 'viewer-fallback', rearming: false, availability: { enabled: true } },
    { inputMode: 'gaze', effectivePointHand: undefined, anchor: 'viewer-fallback', rearming: false, availability: { enabled: true } },
    { inputMode: 'unavailable', effectivePointHand: undefined, anchor: 'hidden', rearming: false,
      availability: { enabled: false, reason: { code: 'xr.no-select', message: '選択に使える入力がありません。', recoveryCommandId: 'nav.preferences.xr' } } },
  ];
  for (const [index, state] of cases.entries()) {
    settings.runtime = { ...settings.runtime, ...state, guide: `入力方法${index + 1}\n保存した左右の設定は変わりません。` };
    const reads = settings.runtimeReads, snapshot = guide.read();
    assert.equal(settings.runtimeReads - reads, 1);
    assert.equal(snapshot.value, settings.runtime.guide); assert.equal(snapshot.availability, state.availability);
    assert.equal(snapshot.busy, state.rearming); assert.equal(guide.invoke, undefined);
    assert.equal(hand.read().availability.enabled, true, 'Input loss must not prevent selecting a preferred hand');
    assert.equal(hand.read().value, 'left', 'Temporary input capability cannot silently overwrite the saved preference');
  }
});

test('the actual VR control owns one polite message region, preserves descriptions and does not mutate repeated messages', t => {
  const { descendants, ButtonPort } = hostDOMFixture(t);
  let current, reads = 0;
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [],
    xrState() { ++reads; return current; }, toggleXR() { assert.fail('Rendering a notification must not start VR'); },
  }, { restoreUiScale: false });
  const host = Object.assign(Object.create(ExplorationUIHost.prototype), { options: {} });
  const command = views.registry.get('xr.session.entry'), rendered = host.renderControl(command);
  const elements = descendants(rendered.element), region = elements.find(element => element.getAttribute('role') === 'status');
  const reason = elements.find(element => element.dataset.uiReason === command.id);
  const status = elements.find(element => element.dataset.uiCommandStatus === command.id);
  const recovery = elements.find(element => element.dataset.uiRecovery === command.id);
  assert.equal(elements.filter(element => element.getAttribute('role') === 'status').length, 1);
  assert.equal(region.tagName, 'div'); assert.equal(region.getAttribute('aria-live'), 'polite');
  assert.equal(region.getAttribute('aria-atomic'), 'true'); assert.equal(region.hidden, false);
  assert.equal(reason.parentElement, region); assert.equal(status.parentElement, region);
  assert.equal(recovery.parentElement, rendered.native.parentElement, 'The recovery action stays with its input, outside the noninteractive notification');
  assert.equal(descendants(region).some(element => element instanceof ButtonPort), false);
  assert.equal(rendered.native.getAttribute('aria-describedby'), `${reason.id} ${status.id}`);
  const cases = [
    { state: { label: 'VRを確認中', availability: { enabled: false, reason: { code: 'xr.checking', message: '対応を確認しています。' } },
      busy: true, status: '対応を確認しています。' }, visible: ['対応を確認しています。'], disabled: true },
    { state: { label: 'VRを開始', availability: { enabled: true }, busy: false, status: '接続したヘッドセットで開始できます。' },
      visible: ['接続したヘッドセットで開始できます。'], disabled: false },
    { state: { label: 'VRの描画を準備中', availability: { enabled: false, reason: { code: 'xr.preparing', message: '描画を準備しています。' } },
      busy: true, status: '描画を準備しています。' }, visible: ['描画を準備しています。'], disabled: true },
    { state: { label: '描画準備をやり直す', availability: { enabled: true }, busy: false, status: '描画を準備できませんでした。再試行できます。' },
      visible: ['描画を準備できませんでした。再試行できます。'], disabled: false },
    { state: { label: 'VRを開始', availability: { enabled: false, reason: { code: 'xr.error', message: 'VRを開始できませんでした。', recoveryCommandId: 'nav.preferences.xr' } },
      busy: false, status: '接続を確認して再試行してください。' },
      visible: ['VRを開始できませんでした。', '接続を確認して再試行してください。'], disabled: true },
  ];
  for (const item of cases) {
    current = item.state; reads = 0; rendered.update(command);
    assert.equal(reads, 1); assert.equal(rendered.native.disabled, item.disabled);
    assert.equal(rendered.native.getAttribute('aria-busy'), String(item.state.busy));
    assert.deepEqual(region.children.filter(element => !element.hidden).map(element => element.textContent), item.visible);
    const writes = reason.writes.length + status.writes.length;
    rendered.update(command); rendered.update(command);
    assert.equal(reason.writes.length + status.writes.length, writes, 'Animation refreshes must not rewrite the same live text or visibility');
    assert.equal(region.hidden, false, 'The live region remains mounted when reason and status exchange responsibility');
  }
  for (const id of ['nav.preferences.xr', 'nav.watch']) {
    const other = host.renderControl(views.registry.get(id));
    assert.equal(descendants(other.element).some(element => element.getAttribute('role') === 'status' || element.getAttribute('aria-live')), false,
      'Other controls must not become competing live announcers');
  }
});

test('the actual host keeps one entry and one ordered dock while moving the shared workspace through editing and modal exits', t => {
  const { document, descendants } = hostDOMFixture(t);
  let mode = null, releases = 0;
  const done = { id: 'monitor.placement.done', activation: 'none', semantics: { kind: 'action' },
    read: () => ({ label: '配置を完了', availability: { enabled: true } }), invoke() {} };
  const canvas = document.createElement('canvas'); document.body.append(canvas);
  const host = new ExplorationUIHost({ canvas,
    worldLabel: () => '探索', movementLabel: () => '歩行', summary: () => '共有を視聴中',
    appliedQuality: () => 'light', pendingQuality: () => undefined,
    beforeOpen() { ++releases; mode = null; }, beforeClose() { ++releases; mode = null; },
    onRoute(route) { if (route.kind !== 'watch' || route.page !== 'placement') mode = null; },
    isEditing: () => mode !== null, isImmersive: () => false, lockView() {}, prepareBrowser() {},
    buildView: route => ({ id: route.kind === 'watch' ? `watch.${route.page}` : route.kind,
      title: '操作', revision: host.revision, worldRevision: host.worldRevision, breadcrumb: [], status: [],
      controls: route.kind === 'watch' && route.page === 'placement' ? [done] : [], close: () => host.close() }),
  });
  document.body.append(host.element);
  const initial = descendants(host.element), dock = initial.find(element => 'uiSceneDock' in element.dataset);
  const hud = initial.find(element => 'uiHud' in element.dataset), bar = initial.find(element => 'uiEditBar' in element.dataset);
  const entry = initial.find(element => 'uiEntry' in element.dataset), sharedBody = host.body;
  assert.deepEqual(dock.children, [bar, hud]); assert.equal(bar.parentElement, hud.parentElement);
  assert.ok('uiEditScroll' in bar.dataset); assert.equal(bar.hidden, true);
  assert.equal(host.dialog.parentElement, host.element, 'The one native modal remains outside the scene dock');
  const assertIdentities = () => {
    const nodes = descendants(host.element);
    for (const hook of ['uiSceneDock', 'uiHud', 'uiEditBar', 'uiEditScroll', 'uiEntry']) {
      assert.equal(nodes.filter(element => hook in element.dataset).length, 1, hook);
    }
    assert.equal(nodes.find(element => 'uiEntry' in element.dataset), entry);
    assert.deepEqual(dock.children, [bar, hud]); assert.equal(host.body, sharedBody);
  };
  host.open({ kind: 'watch', page: 'display' }, entry);
  assert.equal(host.dialog.open, true); assert.equal(sharedBody.parentElement, host.dialog); assertIdentities();
  for (const nextMode of ['move', 'rotate', 'scale']) {
    mode = nextMode; host.push({ kind: 'watch', page: 'placement' });
    assert.equal(mode, nextMode); assert.equal(host.dialog.open, false); assert.equal(bar.hidden, false);
    assert.equal(sharedBody.parentElement, bar); assert.equal(document.activeElement, bar);
    assert.equal(descendants(bar).filter(element => element.dataset.uiControl === done.id).length, 1);
    assertIdentities();
    host.push({ kind: 'home' });
    assert.equal(mode, null); assert.equal(host.dialog.open, true); assert.equal(bar.hidden, true);
    assert.equal(sharedBody.parentElement, host.dialog); assertIdentities();
  }
  mode = 'move'; host.push({ kind: 'watch', page: 'placement' }); host.close();
  assert.equal(mode, null); assert.equal(host.active, false); assert.equal(bar.hidden, true);
  assert.equal(document.activeElement, canvas); assertIdentities();
  assert.equal(releases, 2, 'Scene input ownership still releases on the original Open and Close boundaries');
  host.dispose(); assert.equal(document.body.children.includes(host.element), false);
});

function residenceUIFixture(t) {
  const dom = hostDOMFixture(t);
  let westOn = false, blocked = false, selected;
  const sectionLocation = { roomId: 'LD', markers: Array.from({ length: 6 }, (_, index) => [index, index, index, index]) };
  const westLocation = { roomId: 'LD', markers: [[15.36, 4.72, 15.36, 4.72]] };
  const views = new ExplorationViews({ worldId: 'residence', world: {}, sound: {}, monitor: () => undefined,
    xrInteraction: interactionSettingsFixture(t).port,
    xrState: () => ({ label: 'VRを開始', availability: { enabled: true }, busy: false, status: '' }), toggleXR: () => Promise.resolve(),
    monitorLoading: () => false, monitorFailed: () => false, reloadMonitor() {},
    sections: [{ id: 'lighting-LD', title: 'リビング・ダイニング', category: 'lighting', location: sectionLocation, controls: [
      { kind: 'button', id: 'on', label: '一括点灯', invoke() { westOn = true; } },
      { kind: 'toggle', id: 'west', label: 'ペンダント灯（西）', location: westLocation, get: () => westOn, set: value => { westOn = value; },
        availability: () => blocked ? { enabled: false, reason: { code: 'fixture.blocked', message: '現在は操作できません。' } } : { enabled: true } },
    ] }, { id: 'curtain-LD', title: 'リビングのカーテン', category: 'curtains', location: sectionLocation,
      controls: [{ kind: 'button', id: 'open', label: '開く', invoke() {} }] }],
  }, { restoreUiScale: false });
  const host = new ExplorationUIHost({ canvas: {}, buildView: (route, owner) => views.build(route, owner),
    beforeOpen() {}, beforeClose() {}, isEditing: () => false, isImmersive: () => false,
    worldLabel: () => '住戸', movementLabel: () => '歩行', summary: () => '', appliedQuality: () => 'light', pendingQuality: () => undefined,
    lockView() {}, prepareBrowser() {}, onControlFocus: id => views.focusControl(id),
  });
  dom.document.body.append(host.element);
  views.plan = { select(location, label) { selected = { location, label }; } };
  const invoke = (id, value, fields = {}) => {
    const view = host.readView();
    return host.invoke(id, value, { commandId: id, source: 'dom', gesture: 'trusted-dom', at: 1,
      viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, ...fields });
  };
  t.after(() => host.dispose());
  return { ...dom, host, views, invoke, get selected() { return selected; }, get westOn() { return westOn; },
    set blocked(value) { blocked = value; }, sectionLocation, westLocation };
}

test('equipment filters are outside the real device scrollport and Back restores both scroll positions, selection and focus', t => {
  const f = residenceUIFixture(t), { host, descendants } = f;
  host.open({ kind: 'equipment', page: 'devices', roomId: 'LD' });
  assert.ok('uiEquipmentDirectory' in host.body.dataset);
  const filters = descendants(host.element).find(element => 'uiEquipmentFilters' in element.dataset);
  assert.equal(filters.contains(host.controls.get('residence.remote.room').native), true);
  assert.equal(filters.contains(host.controls.get('residence.remote.category').native), true);
  assert.equal(host.equipmentList.contains(filters), false);
  assert.equal(host.equipmentList.contains(host.controls.get('nav.device.lighting-LD').native), true);
  assert.equal(host.equipmentList.contains(host.controls.get('residence.remote.plan').native), true);
  assert.equal(host.controls.get('residence.remote.room').native.value, 'LD');
  f.invoke('residence.remote.category', 'curtains');
  assert.equal(host.controls.get('residence.remote.category').native.value, 'curtains');
  assert.equal(host.controls.has('nav.device.lighting-LD'), false);
  assert.equal(host.equipmentList.contains(host.controls.get('nav.device.curtain-LD').native), true);
  f.invoke('residence.remote.category', 'lighting');
  const choice = host.controls.get('nav.device.lighting-LD').native;
  choice.focus(); host.body.scrollTop = 19; host.equipmentList.scrollTop = 180;
  f.invoke('nav.device.lighting-LD');
  assert.equal(host.currentRoute.kind, 'device'); assert.equal(host.equipmentList, undefined);
  assert.equal('uiEquipmentDirectory' in host.body.dataset, false);
  host.back();
  assert.equal(host.currentRoute.kind, 'equipment'); assert.equal(host.body.scrollTop, 19); assert.equal(host.equipmentList.scrollTop, 180);
  assert.equal(f.document.activeElement, host.controls.get('nav.device.lighting-LD').native);
  assert.equal(host.controls.get('residence.remote.room').native.value, 'LD');
  assert.equal(host.controls.get('residence.remote.category').native.value, 'lighting');
  host.push({ kind: 'preferences', page: 'xr' }); host.body.scrollTop = 73;
  host.push({ kind: 'watch', page: 'source' }); host.back();
  assert.equal(host.body.scrollTop, 73, 'Other views keep the existing body-scroll contract');
  assert.equal(host.equipmentList, undefined); assert.equal('uiEquipmentDirectory' in host.body.dataset, false);
});

test('accepted device activation restores its real plan scope after another hover without moving focus; blocked and stale presses do not', t => {
  const f = residenceUIFixture(t), { host } = f;
  host.open({ kind: 'device', sectionId: 'lighting-LD', entry: 'remote' });
  const west = host.controls.get('residence.control.lighting-LD.west').native;
  const bulk = host.controls.get('residence.control.lighting-LD.on').native;
  west.focus(); assert.equal(f.selected.location, f.westLocation);
  bulk.dispatch('pointerenter'); assert.equal(f.selected.location, f.sectionLocation);
  assert.equal(f.document.activeElement, west);
  assert.equal(f.invoke('residence.control.lighting-LD.west').kind, 'invoked');
  assert.equal(f.westOn, true); assert.equal(f.selected.location.markers.length, 1);
  assert.equal(f.selected.location, f.westLocation); assert.equal(f.selected.label, 'ペンダント灯（西）');
  assert.equal(f.document.activeElement, west);
  bulk.dispatch('pointerenter'); f.blocked = true;
  assert.equal(f.invoke('residence.control.lighting-LD.west').kind, 'blocked');
  assert.equal(f.westOn, true); assert.equal(f.selected.location, f.sectionLocation);
  f.blocked = false;
  assert.equal(f.invoke('residence.control.lighting-LD.west', undefined, { viewRevision: -1 }).kind, 'blocked');
  assert.equal(f.selected.location, f.sectionLocation); assert.equal(f.westOn, true);
  assert.equal(f.invoke('residence.control.lighting-LD.west', undefined, { source: 'xr', gesture: 'xr-select' }).kind, 'invoked');
  assert.equal(f.westOn, false); assert.equal(f.selected.location, f.westLocation); assert.equal(f.document.activeElement, west);
});


// The fixtures project real host events; domains remain independent of menu lifetime.
function menuHostFixture(t, commands, build, overrides = {}) {
  const dom = hostDOMFixture(t);
  const canvas = dom.document.createElement('canvas'); dom.document.body.append(canvas);
  const host = new ExplorationUIHost({ canvas,
    buildView: (route, owner) => build ? build(route, owner) : ({ id: 'shared-settings', title: '設定',
      controls: commands, revision: owner.revision, worldRevision: owner.worldRevision,
      breadcrumb: [], status: [], close: () => owner.close() }),
    beforeOpen() {}, beforeClose() {}, isEditing: () => false, isImmersive: () => false,
    worldLabel: () => '海岸', movementLabel: () => '歩行', summary: () => '',
    appliedQuality: () => 'light', pendingQuality: () => undefined, lockView() {}, prepareBrowser() {},
    ...overrides,
  });
  dom.document.body.append(host.element); t.after(() => host.dispose());
  return { ...dom, canvas, host };
}

test('travel shows world navigation before arrival actions and restores directory focus without relocating', t => {
  let journeys = 0;
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [],
    monitor: () => undefined, status: () => '', travel() { ++journeys; }, lastPlace: () => '',
  }, { restoreUiScale: false });
  const { host, document } = menuHostFixture(t, [], (route, owner) => views.build(route, owner));
  host.openHome(); host.push({ kind: 'travel' });
  assert.equal(host.readView().id, 'travel');
  assert.deepEqual(host.readView().controls.map(command => command.id), EXPLORATION_WORLDS.map(world => `nav.travel.world.${world.id}`));
  const world = EXPLORATION_WORLDS[0], worldButton = host.controls.get(`nav.travel.world.${world.id}`).native;
  worldButton.focus(); host.body.scrollTop = 120; worldButton.dispatch('click');
  assert.equal(journeys, 0, 'World navigation must not call the domain travel operation');
  assert.equal(host.readView().title, world.label);
  assert.deepEqual(host.readView().controls.map(command => command.id), world.places.map(place => `travel.${world.id}.${place.id}`));
  assert.equal(host.body.dataset.uiTravelStage, 'places');
  assert.ok(host.readView().controls.every(command => command.read().label.endsWith('へ移動')));
  const revision = host.revision; host.push({ kind: 'travel', worldId: world.id });
  assert.equal(host.revision, revision, 'Selecting the current route cannot add a history step');
  host.back(); assert.equal(host.body.scrollTop, 120);
  assert.equal(document.activeElement.dataset.uiControl, `nav.travel.world.${world.id}`);
  assert.equal(host.body.dataset.uiTravelStage, 'worlds');
  host.back(); assert.equal(host.readView().id, 'home');
});

test('DOM press identity rejects a route change even when the same control survives, then accepts a fresh keyboard or assistive activation', t => {
  let runs = 0;
  const command = { id: 'same.action', activation: 'none', semantics: { kind: 'action' },
    read: () => ({ label: '適用', availability: { enabled: true } }), invoke() { ++runs; } };
  const { host } = menuHostFixture(t, [command]); host.openHome();
  const native = host.controls.get(command.id).native;
  native.dispatch('pointerdown'); host.push({ kind: 'preferences', page: 'display' });
  assert.equal(host.controls.get(command.id).native, native, 'The test crosses revisions while retaining the DOM target');
  native.dispatch('click'); assert.equal(runs, 0);
  native.dispatch('keydown', { key: ' ', repeat: false }); host.refresh(); native.dispatch('click');
  assert.equal(runs, 1, 'Same-revision refresh keeps an in-progress keyboard press valid');
  native.dispatch('click', { detail: 0 }); assert.equal(runs, 2, 'Assistive activation needs no preceding pointer event');
  const writes = native.writes.length; host.refresh(); host.refresh(); assert.equal(native.writes.length, writes);
  native.dispatch('keydown', { key: 'Enter', repeat: false }); host.replace({ kind: 'preferences', page: 'controls' });
  native.dispatch('click'); assert.equal(runs, 2);
});

test('continuous range input and text entry survive ordinary refresh but cannot submit across a changed route', t => {
  let volume = 30, sets = 0, submissions = 0;
  const range = { id: 'sound.level', activation: 'none', semantics: { kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
    read: () => ({ label: '音量', value: volume, availability: { enabled: true } }), invoke(value) { volume = value; ++sets; } };
  const text = { id: 'text.entry', activation: 'transient-user', semantics: { kind: 'text', sensitive: false },
    read: () => ({ label: '入力', availability: { enabled: true } }), invoke() { ++submissions; } };
  const { host } = menuHostFixture(t, [range, text]); host.openHome();
  const slider = host.controls.get(range.id).input;
  slider.focus(); slider.dispatch('pointerdown');
  for (const value of [40, 45, 50]) { slider.valueAsNumber = value; slider.dispatch('input'); host.refresh(); }
  assert.equal(sets, 3); assert.equal(volume, 50); assert.equal(host.controls.get(range.id).input, slider);
  const input = host.controls.get(text.id).input; input.focus(); input.value = 'draft'; host.refresh();
  assert.equal(input.value, 'draft', 'A regular refresh cannot replace a typed draft');
  input.dispatch('keydown', { key: 'Enter', repeat: false });
  host.push({ kind: 'preferences', page: 'display' }); input.parentElement.dispatch('submit');
  assert.equal(submissions, 0, 'A form begun in the prior route cannot execute in the new route');
  slider.valueAsNumber = 80; slider.dispatch('input'); assert.equal(volume, 50);
  slider.dispatch('pointerdown'); slider.dispatch('input'); assert.equal(volume, 80);
  input.dispatch('keydown', { key: 'Enter', repeat: false }); input.parentElement.dispatch('submit');
  assert.equal(submissions, 1);
});


test('only an explicit home resume closes, focuses the canvas and requests look once in the same handler', t => {
  let locks = 0, immersive = false;
  const calls = [];
  const { host, canvas, document } = menuHostFixture(t, [], undefined, {
    beforeClose() { calls.push('close'); }, isImmersive: () => immersive,
    lockView() { ++locks; assert.equal(host.active, false); assert.equal(document.activeElement, canvas); calls.push('lock'); },
  });
  const resume = host.resumeLook;
  assert.ok('uiLook' in resume.dataset); assert.equal(resume.hidden, true);
  resume.dispatch('click'); assert.equal(locks, 0);
  host.openHome(); assert.equal(resume.hidden, false);
  resume.dispatch('click');
  assert.equal(locks, 1); assert.deepEqual(calls, ['close', 'lock']); assert.equal(resume.hidden, true);
  host.openHome(); host.close(); assert.equal(locks, 1, 'Close alone must never request pointer lock');
  host.openHome(); host.push({ kind: 'preferences', page: 'display' });
  assert.equal(resume.hidden, true); resume.dispatch('click'); assert.equal(locks, 1);
  host.close(); immersive = true; host.openHome();
  assert.equal(resume.hidden, true); resume.dispatch('click'); assert.equal(locks, 1);
  immersive = false; host.close(); host.openHome();
  resume.dispatch('keydown', { key: 'Enter', repeat: false }); resume.dispatch('click', { detail: 0 });
  assert.equal(locks, 2, 'Native keyboard activation has the same explicit resume action');
});


test('each travel stage keeps its hint and live loading or failure feedback without replacing controls on refresh', t => {
  let feedback = '';
  const views = new ExplorationViews({ worldId: 'coast', world: {}, sound: {}, sections: [],
    monitor: () => undefined, status: () => feedback, lastPlace: () => '',
  }, { restoreUiScale: false });
  const { host } = menuHostFixture(t, [], (route, owner) => views.build(route, owner));
  const world = EXPLORATION_WORLDS[0];
  for (const [route, stage, hint] of [
    [{ kind: 'travel' }, 'worlds', 'ワールドを選ぶと到着地点を表示します。この選択だけでは移動しません。'],
    [{ kind: 'travel', worldId: world.id }, 'places', '到着する場所を選んでください。'],
  ]) {
    feedback = ''; host.open(route);
    const initial = host.readView(), revision = host.revision, worldRevision = host.worldRevision;
    const ids = initial.controls.map(command => command.id);
    const first = host.controls.get(ids[0]).native;
    for (const value of ['目的地を読み込んでいます。', '目的地を読み込めませんでした。もう一度移動を試してください。', '']) {
      feedback = value; host.refresh();
      const model = host.readView();
      assert.deepEqual(model.status, value ? [hint, value] : [hint]);
      assert.equal(host.viewStatus.textContent, model.status.join(' '));
      assert.equal(host.viewStatus.hidden, false);
      assert.equal(host.body.dataset.uiTravelStage, stage);
      assert.equal(model.id, 'travel'); assert.equal(host.revision, revision); assert.equal(host.worldRevision, worldRevision);
      assert.deepEqual(model.controls.map(command => command.id), ids);
      assert.equal(host.controls.get(ids[0]).native, first, 'Feedback updates cannot replace the current input target');
    }
  }
});


test('cold watch readiness keeps the presented cinema target and captured invocation stable until an explicit sharing action', t => {
  let monitor, loading = true, failed = false, reloads = 0;
  const readyMonitor = { read: () => ({ connection: { active: false, localPairingPending: false, detail: '', localPairingDetail: '' },
    display: { placementMode: null } }) };
  const cinema = { mode: 'screening', screenLightStrength: 1, samplePlaying: false,
    readScreening: () => ({ duration: 0, position: 0, playing: false, status: { code: 'cinema.empty', message: '未準備です。' } }),
    availability: () => ({ enabled: true }) };
  const views = new ExplorationViews({ worldId: 'cinema', world: {}, sound: {}, sections: [], cinema,
    monitor: () => monitor, monitorLoading: () => loading, monitorFailed: () => failed,
    reloadMonitor() { ++reloads; loading = true; failed = false; }, immersive: () => true,
    xrState: () => ({ label: 'VRを終了', availability: { enabled: true }, status: '', busy: false }),
  }, { restoreUiScale: false });
  const { host } = menuHostFixture(t, [], (route, owner) => views.build(route, owner));
  host.open({ kind: 'watch', page: 'source' });
  const before = host.readView(), initial = projectImmersiveView(before, 0);
  const target = initial.targets.find(target => target.id === 'nav.watch.screening');
  assert.ok(target?.availability.enabled); assert.equal(host.controls.get('monitor.prepare').native.disabled, true);
  const captured = { source: 'xr', gesture: 'xr-select', at: 1, commandId: 'nav.watch.screening',
    viewId: before.id, viewRevision: before.revision, worldRevision: before.worldRevision };
  const native = host.controls.get('nav.watch.screening').native;
  loading = false; failed = true; host.refresh();
  assert.equal(views.registry.get('monitor.prepare').read().label, '視聴操作を再読み込み');
  assert.equal(host.revision, before.revision);
  assert.deepEqual(projectImmersiveView(host.readView(), 0).targets.find(item => item.id === target.id).rect, target.rect);
  host.controls.get('monitor.prepare').native.dispatch('click');
  assert.equal(reloads, 1); assert.equal(host.revision, before.revision);
  monitor = readyMonitor; loading = false; host.refresh();
  const ready = host.readView(), projection = projectImmersiveView(ready, 0);
  assert.equal(ready.revision, before.revision); assert.equal(ready.worldRevision, before.worldRevision);
  assert.deepEqual(ready.controls.map(command => command.id), before.controls.map(command => command.id));
  assert.equal(host.controls.get('nav.watch.screening').native, native);
  assert.deepEqual(projection.targets.find(item => item.id === target.id).rect, target.rect);
  assert.equal(host.controls.get('monitor.prepare').native.disabled, false);
  assert.equal(views.registry.get('monitor.prepare').read().label, '共有操作を開く');
  assert.equal(host.invoke('nav.watch.screening', undefined, captured).kind, 'invoked');
  assert.equal(host.readView().id, 'watch.screening', 'The original single cold selection reaches its own destination');
  host.back();
  assert.equal(host.readView().id, 'watch.source');
  assert.ok(host.readView().controls.some(command => command.id === 'monitor.connect.local'), 'Warm re-entry has no extra preparation action');
  monitor = undefined; loading = true; host.open({ kind: 'watch', page: 'source' });
  monitor = readyMonitor; loading = false; host.refresh();
  const secondReady = host.readView(), secondReadyRevision = host.revision;
  assert.deepEqual(secondReady.controls.map(command => command.id), ['monitor.prepare', 'nav.watch.screening', 'xr.session.entry']);
  host.controls.get('monitor.prepare').native.dispatch('click');
  assert.ok(host.readView().controls.some(command => command.id === 'monitor.connect.local'));
  assert.ok(host.revision > secondReadyRevision, 'Only this explicit action expands the second ready task');
  assert.equal(reloads, 1, 'Opening a ready task does not request another resource load');
  const connected = { read: () => ({ connection: { active: true, phase: 'connected', detail: '', localPairingDetail: '' },
    audio: { statusLabel: '停止中', detail: '音声は明示的な操作で開始します。' },
    display: { placementMode: null } }) };
  monitor = connected;
  const connectedView = views.build({ kind: 'watch', page: 'source' }, host);
  assert.equal(connectedView.id, 'watch.session');
  assert.ok(!connectedView.controls.some(command => command.id === 'monitor.prepare'));
  assert.ok(connectedView.controls.some(command => command.id === 'monitor.disconnect'));
  assert.ok(connectedView.controls.some(command => command.id === 'nav.watch.screening'));
});


test('cold source, display, sound and browser preparation routes retain their projected layout until the public ready action', t => {
  let monitor, loading = true;
  const available = { enabled: true };
  const readyMonitor = { audioActionLabel: '共有音声を再生', read: () => ({
    connection: { active: false, localPairingPending: false, detail: '', localPairingDetail: '' },
    display: { placementMode: null, target: 'floating', visible: true, visibilityLabel: '映像を表示',
      targets: [{ id: 'floating', label: '浮遊モニター', availability: available }], editAvailability: available, resetAvailability: available },
    audio: { playback: 'off', detail: '', volume: .5, mode: 'stereo', toggleAvailability: available,
      modes: [{ id: 'stereo', label: 'ステレオ', availability: available }] },
  }) };
  const cinema = { mode: 'screening', screenLightStrength: 1, samplePlaying: false,
    readScreening: () => ({ duration: 0, position: 0, playing: false, status: { code: 'cinema.empty', message: '未準備です。' } }),
    availability: () => available };
  const views = new ExplorationViews({ worldId: 'cinema', world: {}, sound: { read: () => ({ master: 1 }) }, sections: [], cinema,
    monitor: () => monitor, monitorLoading: () => loading, monitorFailed: () => false, immersive: () => true,
    xrState: () => ({ label: 'VRを終了', availability: available, status: '', busy: false }),
  }, { restoreUiScale: false });
  const { host } = menuHostFixture(t, [], (route, owner) => views.build(route, owner));
  for (const route of [
    { kind: 'watch', page: 'source' }, { kind: 'watch', page: 'display' }, { kind: 'watch', page: 'sound' },
    { kind: 'browser-preparation', task: 'capture', resume: 'watch' },
    { kind: 'browser-preparation', task: 'connection-code', resume: 'watch' },
    { kind: 'browser-preparation', task: 'screening-files', resume: 'watch' },
  ]) {
    monitor = undefined; loading = true; host.open(route);
    const before = host.readView(), firstProjection = projectImmersiveView(before, 0);
    const ids = before.controls.map(command => command.id), revision = host.revision;
    const rectangles = projection => projection.targets.map(({ id, rect }) => ({ id, rect }));
    monitor = readyMonitor; loading = false; host.refresh();
    assert.equal(host.revision, revision, JSON.stringify(route));
    assert.deepEqual(host.readView().controls.map(command => command.id), ids);
    assert.deepEqual(rectangles(projectImmersiveView(host.readView(), 0)), rectangles(firstProjection));
    if (route.kind === 'browser-preparation' && route.task === 'screening-files') {
      assert.equal(host.readView().id, 'watch.screening');
      assert.ok(!ids.includes('monitor.prepare'), 'Screening file preparation stays independent of sharing readiness');
    } else {
      assert.ok(ids.includes('monitor.prepare'));
      host.controls.get('monitor.prepare').native.dispatch('click');
      assert.ok(host.revision > revision);
      assert.ok(!host.readView().controls.some(command => command.id === 'monitor.prepare'));
      const expected = route.kind === 'watch' && route.page === 'display' ? 'monitor.display.target'
        : route.kind === 'watch' && route.page === 'sound' ? 'monitor.audio.volume' : 'monitor.connect.local';
      assert.ok(host.readView().controls.some(command => command.id === expected), `Public ready action opens ${expected}`);
    }
  }
});


test('cold preparation completion keeps its prior visible row extent without repeated layout reads and releases it with the task', t => {
  let busy = true, reads = 0;
  const prepare = { id: 'monitor.prepare', activation: 'none', semantics: { kind: 'action' },
    read: () => ({ label: busy ? '視聴操作を準備しています' : '共有操作を開く', busy,
      availability: busy ? { enabled: false, reason: { code: 'monitor.loading', message: '視聴操作を準備しています。' } } : { enabled: true } }), invoke() {} };
  const target = { id: 'nav.watch.screening', activation: 'none', semantics: { kind: 'action' },
    read: () => ({ label: '上映素材と場内設定', availability: { enabled: true } }), invoke() {} };
  const { host, descendants } = menuHostFixture(t, [prepare, target]); host.openHome();
  const row = host.controls.get(prepare.id).element, nav = host.controls.get(target.id).native;
  // This is the prior rendered border-box extent; direct browser input verifies actual geometry.
  row.getBoundingClientRect = () => { ++reads; return { height: 140.5 }; };
  const revision = host.revision;
  busy = false; host.refresh();
  assert.equal(row.style.boxSizing, 'border-box'); assert.equal(row.style.minBlockSize, '140.5px');
  assert.equal(host.controls.get(prepare.id).native.textContent, '共有操作を開く');
  assert.equal(host.controls.get(prepare.id).native.disabled, false);
  assert.equal(descendants(row).find(node => node.dataset.uiReason === prepare.id).hidden, true);
  assert.equal(host.revision, revision); assert.equal(host.controls.get(target.id).native, nav);
  host.refresh(); host.refresh(); assert.equal(reads, 1, 'Ordinary refreshes do not force another layout measurement');
  busy = true; host.refresh(); busy = false; host.refresh();
  assert.equal(reads, 1, 'A retry keeps the already reserved extent without another measurement');
  host.close(); host.openHome();
  const next = host.controls.get(prepare.id).element;
  assert.notEqual(next, row); assert.equal(next.style.minBlockSize, undefined, 'A later task is free to reflow at its own viewport and scale');
  busy = true; host.refresh(); next.isConnected = false;
  next.getBoundingClientRect = () => assert.fail('A detached preparation row cannot be measured');
  busy = false; host.refresh(); assert.equal(next.style.minBlockSize, undefined);
  next.isConnected = true; busy = true; host.refresh(); next.getClientRects = () => [];
  busy = false; host.refresh(); assert.equal(next.style.minBlockSize, undefined, 'An XR-hidden DOM row does not reserve a physical extent');
});


test('the XR preference observer changes visual comfort without retiring input roles or held objects', t => {
  const preferences = new ImmersivePreferences({ storage: null, mediaQuery: null });
  let inputChanges = 0, releases = 0, cancellations = 0, vignetteResets = 0;
  const xr = Object.assign(Object.create(CoastXR.prototype), {
    preferences, lastInteractionPreferences: preferences.read(), lastReducedMotion: preferences.reducedMotion,
    input: { setMenuHand() { ++inputChanges; }, rearm() { ++inputChanges; } },
    vignette: { reset() { ++vignetteResets; } }, worldGrab: { release() { ++releases; } },
    scenePresses: new Set(['held']), pointers: { clear() { ++cancellations; } },
    binding: { onMenuOpen() { ++cancellations; } }, menu: undefined,
  });
  const stop = preferences.observe(() => xr.onPreferencesChanged());
  t.after(() => { stop(); preferences.dispose(); });
  xr.setVignette(true); xr.setVignette(false);
  assert.equal(vignetteResets, 1, 'Disabling clears the overlay synchronously');
  assert.equal(inputChanges, 0); assert.equal(releases, 0); assert.equal(cancellations, 0);
  assert.equal(xr.scenePresses.size, 1, 'A visual setting cannot discard a scene press');
  xr.setMenuHand('right');
  assert.equal(inputChanges, 2); assert.equal(releases, 1); assert.equal(cancellations, 2);
  assert.equal(xr.scenePresses.size, 0, 'An actual role change still retires the previous input');
  xr.setMenuMotion('reduced');
  assert.equal(inputChanges, 4); assert.equal(releases, 2); assert.equal(cancellations, 4);
});
