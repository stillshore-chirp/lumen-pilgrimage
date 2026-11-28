import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { Group, Matrix4, PerspectiveCamera, Quaternion, Ray, Scene, Vector3 } from 'three';

const sourceRoot = new URL('../src/', import.meta.url).href;
registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('.') && context.parentURL?.startsWith(sourceRoot) && !/\.[a-z]+$/i.test(specifier)) {
    const url = new URL(`${specifier}.ts`, context.parentURL);
    if (url.href.startsWith(sourceRoot) && existsSync(fileURLToPath(url))) return nextResolve(url.href, context);
  }
  return nextResolve(specifier, context);
}, load(url, context, nextLoad) {
  if (url.startsWith(sourceRoot) && url.endsWith('.css')) return { format: 'module', source: 'export {};', shortCircuit: true };
  return nextLoad(url, context);
} });
const { projectImmersiveView, clampRange } = await import('../src/xr/ImmersiveProjection.ts');
const { ImmersiveMenu, wrapImmersiveText } = await import('../src/xr/ImmersiveMenu.ts');
const { ImmersiveControls } = await import('../src/xr/ImmersiveControls.ts');
const { ImmersivePointers } = await import('../src/xr/ImmersivePointers.ts');

class FakeCanvas extends EventTarget {
  attributes = new Map(); width = 0; height = 0;
  context = { font: '40px sans-serif', fillText() {}, clearRect() {}, beginPath() {}, roundRect() {}, arc() {}, fill() {}, stroke() {}, moveTo() {}, lineTo() {},
    measureText(value) { return { width: Array.from(value).length * Number(this.font.match(/\d+/)?.[0] ?? 40) }; } };
  constructor() { super(); this.context.canvas = this; }
  getContext() { return this.context; }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, value); }
}
function installDocument(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { createElement: () => new FakeCanvas() };
  t.after(() => original ? Object.defineProperty(globalThis, 'document', original) : delete globalThis.document);
}
function fixture(t, options = {}) {
  installDocument(t);
  const calls = [], recoveries = []; let value = options.value ?? false; let revision = 2; let worldRevision = 4;
  const command = {
    id: 'test.control', activation: 'none', semantics: options.semantics ?? { kind: 'toggle' },
    read: () => ({ label: 'テスト操作', value, availability: options.disabled
      ? { enabled: false, reason: { code: 'BLOCKED', message: '現在の状態では使えません。別の方法へ進んでください。', recoveryCommandId: 'recover' } } : { enabled: true } }),
    invoke: () => {}, ...options.command,
  };
  let commands = [command];
  let active = true;
  const readView = () => active ? { id: 'test.view', revision, worldRevision, title: '操作', breadcrumb: ['操作', 'テスト'],
    controls: commands, status: [], canGoBack: options.canGoBack ?? false, back: options.customBack, close() {} } : undefined;
  const host = { readView, get currentView() { const v = readView(); return v && { id: v.id, revision: v.revision, worldRevision: v.worldRevision }; },
    openHome() { active = true; }, back() { if (options.customBack) options.customBack(); else calls.push({ id: 'back' }); },
    close() { active = false; }, textInputForCommand: options.textInputForCommand,
    recover(id, invocation) { recoveries.push({ id, invocation }); return options.recover?.(id, invocation)
      ?? { kind: 'blocked', reason: { code: 'RECOVERY_UNAVAILABLE', message: '利用方法を確認してください。' } }; },
    invoke(id, next, invocation) { calls.push({ id, next, invocation }); value = next; return { kind: 'invoked' }; } };
  const menu = new ImmersiveMenu();
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  menu.bindHost(host, options.session, () => calls.push({ id: 'exit' })); menu.showView(viewer);
  t.after(() => menu.dispose());
  const ray = (id, fraction = .5) => {
    const diagnostic = menu.diagnostics(); const target = diagnostic.targets.find(target => target.id === id);
    assert.ok(target, 'requested target is on this page');
    const point = new Vector3((target.rect.x + target.rect.width * fraction) / 1280 * 1.5 - .75,
      .5625 - (target.rect.y + target.rect.height / 2) / 960 * 1.125, 0).applyMatrix4(menu.elements[0].matrixWorld);
    return new Ray(viewer.position.clone(), point.sub(viewer.position).normalize());
  };
  const click = (id, side = 'right', fraction = .5) => {
    const source = { handedness: side }; const aim = ray(id, fraction);
    menu.start(source, aim); menu.select(source, aim); menu.end(source); return source;
  };
  return { menu, calls, recoveries, command, host, ray, click, value: () => value, setControls: next => { commands = next; },
    setRevision: next => { revision = next; }, setWorldRevision: next => { worldRevision = next; } };
}

test('the shared projection bounds reads, never reads sensitive data, and retains utility targets on every page', () => {
  let reads = 0, sensitiveReads = 0;
  const commands = Array.from({ length: 13 }, (_, index) => ({ id: `control.${index}`, semantics: { kind: 'text', sensitive: true }, activation: 'none',
    read() { ++reads; return { label: '接続コード', availability: { enabled: true } }; }, readSensitiveForUI() { ++sensitiveReads; return 'SYNTHETIC-CODE'; } }));
  const view = { id: 'view', revision: 3, worldRevision: 2, title: '準備', breadcrumb: [], controls: commands, status: [], close() {} };
  const page = projectImmersiveView(view, 2);
  assert.equal(reads, 4); assert.equal(sensitiveReads, 0); assert.equal(page.pages, 4);
  assert.ok(page.targets.some(target => target.id === 'ui.close'));
  assert.ok(page.targets.some(target => target.id === 'ui.exit'));
  assert.equal(JSON.stringify(page).includes('SYNTHETIC-CODE'), false);
  for (const target of page.targets) assert.ok(target.rect.height >= 92 && target.rect.x + target.rect.width <= 1280);
});

test('either hand confirms exactly once; missing start, cancelled press, changed view and world all reject', t => {
  const f = fixture(t);
  for (const side of ['left', 'right']) f.click('test.control', side);
  assert.equal(f.calls.length, 2);
  const source = { handedness: 'left' }, ray = f.ray('test.control');
  f.menu.select(source, ray); assert.equal(f.calls.length, 2);
  f.menu.start(source, ray); f.menu.end(source); f.menu.select(source, ray); assert.equal(f.calls.length, 2);
  f.menu.start(source, ray); f.setRevision(3); f.menu.select(source, ray); assert.equal(f.calls.length, 2);
  f.menu.start(source, ray); f.setWorldRevision(5); f.menu.select(source, ray); assert.equal(f.calls.length, 2);
  f.menu.start(source, ray); f.menu.select(source, ray); f.menu.select(source, ray); assert.equal(f.calls.length, 3);
  assert.deepEqual(Object.fromEntries(['source', 'gesture', 'viewId', 'viewRevision', 'worldRevision', 'commandId'].map(key => [key, f.calls.at(-1).invocation[key]])),
    { source: 'xr', gesture: 'xr-select', viewId: 'test.view', viewRevision: 3, worldRevision: 5, commandId: 'test.control' });
});

test('XR Back uses shared stack capability and preserves editor, detail and custom-back priority', t => {
  const root = fixture(t);
  assert.equal(root.menu.diagnostics().targets.find(target => target.id === 'ui.back').enabled, false);
  root.click('ui.back'); assert.equal(root.calls.length, 0);
  const child = fixture(t, { canGoBack: true, value: 5, semantics: { kind: 'range', min: 0, max: 10, step: 1, unit: '%' } });
  assert.equal(child.menu.diagnostics().targets.find(target => target.id === 'ui.back').enabled, true);
  child.click('test.control'); child.click('ui.back');
  assert.equal(child.calls.length, 0, 'Back first leaves the range editor');
  child.click('ui.back'); assert.deepEqual(child.calls, [{ id: 'back' }]);
  const detail = fixture(t, { canGoBack: true, value: 'Public output', semantics: { kind: 'output' } });
  detail.click('test.control'); detail.click('ui.back');
  assert.equal(detail.calls.length, 0, 'Back first leaves the output detail');
  detail.click('ui.back'); assert.deepEqual(detail.calls, [{ id: 'back' }]);
  let customCalls = 0;
  const custom = fixture(t, { customBack: () => ++customCalls });
  assert.equal(custom.menu.diagnostics().targets.find(target => target.id === 'ui.back').enabled, true);
  custom.click('ui.back'); assert.equal(customCalls, 1);
  const rootEditor = fixture(t, { value: 5, semantics: { kind: 'range', min: 0, max: 10, step: 1, unit: '%' } });
  rootEditor.click('test.control');
  assert.equal(rootEditor.menu.diagnostics().targets.find(target => target.id === 'ui.back').enabled, true);
  rootEditor.click('ui.back');
  assert.equal(rootEditor.menu.diagnostics().targets.find(target => target.id === 'ui.back').enabled, false);
});

test('source removal and tracking/visibility cancellation clear a captured press', t => {
  const f = fixture(t); const source = { handedness: 'right' }, ray = f.ray('test.control');
  f.menu.start(source, ray); f.menu.removeSource(source); f.menu.select(source, ray);
  f.menu.start(source, ray); f.menu.cancelPresses(); f.menu.select(source, ray);
  assert.equal(f.calls.length, 0);
});

test('actual pointer tracking loss cancels that hand before its pose recovers and preserves the other hand', t => {
  const f = fixture(t), lost = [];
  const pointers = new ImmersivePointers(new Group(), source => lost.push(source)); t.after(() => pointers.dispose());
  const left = { handedness: 'left', targetRayMode: 'tracked-pointer', targetRaySpace: { tracked: false } };
  const right = { handedness: 'right', targetRayMode: 'tracked-pointer', targetRaySpace: { tracked: true } };
  const ray = f.ray('test.control');
  const orientation = new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), ray.direction);
  const matrix = new Matrix4().compose(ray.origin, orientation, new Vector3(1, 1, 1));
  const frame = { session: { inputSources: [left, right] }, getPose: space => space.tracked ? {
    transform: { matrix: matrix.elements, position: ray.origin, orientation },
  } : null };
  f.menu.start(left, ray); f.menu.start(right, ray); pointers.update(frame, {}, f.menu);
  assert.deepEqual(lost, [left]);
  left.targetRaySpace.tracked = true;
  f.menu.select(left, ray); assert.equal(f.calls.length, 0, 'Recovered tracking cannot finish the retired press');
  f.menu.select(right, ray); assert.equal(f.calls.length, 1, 'The other hand retains its valid capture');
});

test('disabled controls expose full reason and recovery without invoking the disabled command', t => {
  const f = fixture(t, { disabled: true });
  f.click('test.control'); assert.equal(f.calls.length, 0);
  assert.ok(f.menu.diagnostics().targets.some(target => target.id === 'recovery-recover'));
  f.click('recovery-recover'); assert.equal(f.calls.length, 0);
  assert.equal(f.recoveries[0].id, 'test.control');
  assert.equal(f.recoveries[0].invocation.commandId, 'test.control');
});

test('XR recovery opens shared choice/range/color editors and focuses actions without invoking them', t => {
  for (const semantics of [{ kind: 'choice', options: [{ value: 'one', label: '選択肢' }] },
    { kind: 'range', min: 0, max: 10, step: 1, unit: '%' }, { kind: 'color' }, { kind: 'action' }]) {
    const recovery = { id: 'recover', activation: 'none', semantics,
      read: () => ({ label: '利用方法', value: semantics.kind === 'color' ? '#000000' : semantics.kind === 'choice' ? 'one' : 0,
        availability: { enabled: true } }), invoke() { throw new Error('Recovery invoked a command'); } };
    const f = fixture(t, { disabled: true, recover() {
      f.setControls([recovery]); f.setRevision(3); return { kind: 'opened', commandId: 'recover' };
    } });
    f.click('test.control'); f.click('recovery-recover');
    assert.equal(f.calls.length, 0);
    assert.equal(f.recoveries.length, 1);
    const targets = f.menu.diagnostics().targets;
    const expected = semantics.kind === 'choice' ? 'recover:one'
      : semantics.kind === 'range' || semantics.kind === 'color' ? 'recover:range:0' : 'recover';
    assert.ok(targets.some(target => target.id === expected));
    if (semantics.kind === 'action') {
      assert.equal(f.menu.diagnostics().focusId, 'recover');
      f.click('recover'); assert.equal(f.calls.length, 1); assert.equal(f.calls[0].id, 'recover');
    }
  }
});

test('range and RGB editing reach exact values with one-step and point operations', t => {
  const f = fixture(t, { value: 5.2, semantics: { kind: 'range', min: 1, max: 89, step: .1, unit: '度' } });
  f.click('test.control'); f.click('test.control:increase:0'); assert.equal(f.value(), 5.3);
  f.click('test.control:range:0', 'left', 1); assert.equal(f.value(), 89);
  assert.equal(clampRange(1.26, 1, 89, .1), 1.3);
  const color = fixture(t, { value: '#000000', semantics: { kind: 'color' } });
  color.click('test.control'); color.click('test.control:range:0', 'left', 1);
  color.click('test.control:range:1', 'right', .5); color.click('test.control:range:2', 'left', 0);
  assert.equal(color.value(), '#ff8000');
});

test('an idle menu does not repaint/upload, and typography wraps without canvas maxWidth compression', t => {
  const f = fixture(t); const before = f.menu.diagnostics();
  for (let frame = 0; frame < 100; ++frame) f.menu.refresh();
  const after = f.menu.diagnostics();
  assert.equal(after.drawCount, before.drawCount); assert.equal(after.textureVersion, before.textureVersion);
  assert.deepEqual(wrapImmersiveText({ measureText: value => ({ width: value.length * 10 }) }, 'abcdefghij', 40), ['abcd', 'efgh', 'ij']);
});

test('sensitive text submits only through its explicit target and never appears in geometry diagnostics', t => {
  const input = { value: 'SYNTHETIC-ONLY' };
  const f = fixture(t, { semantics: { kind: 'text', sensitive: true, autocomplete: 'off', submitLabel: '接続' },
    command: { read: () => ({ label: '接続コード', availability: { enabled: true } }), readSensitiveForUI: () => input.value },
    textInputForCommand: () => input });
  assert.equal(f.calls.length, 0);
  assert.equal(JSON.stringify(f.menu.diagnostics()).includes('SYNTHETIC-ONLY'), false);
  f.click('test.control:submit', 'left');
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].next, 'SYNTHETIC-ONLY'); assert.equal(input.value, '');
  assert.equal(JSON.stringify(f.menu.diagnostics()).includes('SYNTHETIC-ONLY'), false);
});

test('left-only controllers can step menu focus after neutral; movement stays blocked until neutral rearm', () => {
  const controls = new ImmersiveControls();
  const source = { handedness: 'left', targetRayMode: 'tracked-pointer', profiles: ['meta-quest-touch-plus'], targetRaySpace: {},
    gamepad: { mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 6 }, () => ({ pressed: false, value: 0 })) } };
  const frame = { session: { inputSources: [source] }, getPose: () => ({}) };
  controls.sample(frame, {}, true); source.gamepad.axes[3] = 1;
  assert.equal(controls.sample(frame, {}, true).menuStep, 1);
  assert.equal(controls.sample(frame, {}, true).menuStep, 0);
  assert.ok(controls.sample(frame, {}, false).forward === 0);
  source.gamepad.axes[3] = 0; controls.sample(frame, {}, false); source.gamepad.axes[3] = -1;
  assert.equal(controls.sample(frame, {}, false).forward, 1);
});

test('panel hit geometry remains gravity aligned when opened while looking downward', t => {
  const f = fixture(t); const viewer = new PerspectiveCamera(); viewer.position.set(2, 1.2, 3); viewer.rotation.set(-1.1, .6, .3);
  f.menu.bringInFront(viewer);
  assert.equal(f.menu.elements[0].rotation.x, 0); assert.equal(f.menu.elements[0].rotation.z, 0);
  const up = new Vector3(0, 1, 0).applyQuaternion(f.menu.elements[0].quaternion);
  assert.ok(up.distanceTo(new Vector3(0, 1, 0)) < 1e-10);
});

test('actual CoastXR rig applies posture delta, retains physical tracking, resets in place and anchors seat travel', async t => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let disposeRuntime = () => {};
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = new EventTarget();
  class Element extends EventTarget { closest() { return null; } }
  const doc = new EventTarget(); Object.assign(doc, { createElement: () => new FakeCanvas(), body: new Element(),
    activeElement: null, pointerLockElement: null, visibilityState: 'visible' });
  doc.hasFocus = () => true;
  globalThis.document = doc;
  const canvas = new Element(); doc.activeElement = canvas;
  const reference = new EventTarget();
  const session = new EventTarget(); Object.assign(session, { inputSources: [], visibilityState: 'visible' });
  const manager = new EventTarget();
  Object.assign(manager, { enabled: false, setReferenceSpaceType() {}, getReferenceSpace: () => reference,
    setSession: async () => {}, getCamera: () => ({ cameras: [] }) });
  session.end = async () => manager.dispatchEvent(new Event('sessionend'));
  const system = new EventTarget(); Object.assign(system, { isSessionSupported: async () => true, requestSession: async () => session });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { xr: system, getGamepads: () => [] } });
  t.after(() => {
    disposeRuntime();
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete globalThis.document;
    if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow); else delete globalThis.window;
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete globalThis.navigator;
  });
  const { CoastControls } = await import('../src/coast/CoastControls.ts');
  const { CoastXR } = await import('../src/coast/CoastXR.ts');
  const camera = new PerspectiveCamera();
  const controls = new CoastControls(camera, canvas, { onMovementChange() {}, onLockChange() {}, onLockError() {} }, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, spawn: { x: 0, z: 0, yaw: 0, pitch: 0 },
    groundHeight: () => 0, waterLevel: () => -Infinity, flightCeiling: 10,
  });
  const xr = new CoastXR(manager);
  xr.bind({ scene: new Scene(), camera, controls, openMenu() {}, onMenuOpen() {}, interaction: () => null,
    interact() {}, blocking: () => false, status: () => '' });
  disposeRuntime = () => { xr.dispose(); controls.dispose(); };
  let rawY = 1.2;
  const rawRotation = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .35);
  const rawMatrix = () => new Matrix4().compose(new Vector3(.15, rawY, .1), rawRotation, new Vector3(1, 1, 1)).toArray();
  let trackedMatrix = rawMatrix();
  const frame = { session, getViewerPose: () => ({ transform: { matrix: trackedMatrix } }), getPose: () => null };
  await xr.session.toggle();
  const initial = xr.update(frame, .016).position.clone();
  const beforeRaw = [...trackedMatrix];
  const beforeOrientation = xr.update(frame, .016).quaternion.clone();
  assert.equal(xr.requestPosture('crouch').changed, true);
  const low = xr.update(frame, .016).position.clone();
  assert.ok(Math.abs(low.y - initial.y + .5) < 1e-10);
  assert.deepEqual(trackedMatrix, beforeRaw, 'posture does not rewrite the physical tracked matrix');
  assert.ok(xr.update(frame, .016).quaternion.angleTo(beforeOrientation) < 1e-10);
  rawY += .12; trackedMatrix = rawMatrix();
  const physicallyMoved = xr.update(frame, .016).position.clone();
  assert.ok(Math.abs(physicallyMoved.y - low.y - .12) < 1e-10);
  reference.dispatchEvent(new Event('reset'));
  rawY = .9; trackedMatrix = rawMatrix();
  const reset = xr.update(frame, .016).position.clone();
  assert.ok(reset.distanceTo(physicallyMoved) < 1e-10, 'reference reset preserves the prior world head position');
  assert.equal(xr.requestPosture('standing').changed, true);
  assert.ok(Math.abs(xr.update(frame, .016).position.y - reset.y - .5) < 1e-10);
  controls.relocate({ x: 2, z: 3, yaw: 0, pitch: 0, seatedEyeHeight: 1 }); xr.relocate();
  const seat = xr.update(frame, .016).position.clone();
  assert.ok(Math.abs(seat.y - 1) < 1e-10); assert.ok(Math.abs(seat.x - 2) < 1e-10); assert.ok(Math.abs(seat.z - 3) < 1e-10);
  session.visibilityState = 'visible-blurred'; session.dispatchEvent(new Event('visibilitychange'));
  assert.equal(xr.readPostureAvailability('standing').enabled, false);
});

test('system keyboard reuses the live field and restores its owner on blur or session end without submitting', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const { ImmersiveTextInput } = await import('../src/xr/ImmersiveTextInput.ts');
  let inputs = 0;
  class Container {
    isConnected = true; children = [];
    append(input) { if (input.parentNode) input.parentNode.children = input.parentNode.children.filter(child => child !== input); this.children.push(input); input.parentNode = this; }
    insertBefore(input) { this.append(input); }
  }
  class Field extends EventTarget {
    isConnected = true; hidden = true; parentNode = null; nextSibling = null; style = { cssText: '' }; value = 'SYNTHETIC-ONLY'; attrs = new Map([['style', 'color:red']]);
    getAttribute(name) { return this.attrs.get(name) ?? null; }
    setAttribute(name, value) { this.attrs.set(name, value); }
    removeAttribute(name) { this.attrs.delete(name); }
    focus() { globalThis.document.activeElement = this; }
    remove() { this.isConnected = false; }
  }
  const parent = new Container(), body = new Container(), input = new Field(); parent.append(input);
  const doc = { body, activeElement: null }; globalThis.document = doc;
  const adapter = new ImmersiveTextInput(); t.after(() => { adapter.close(); if (original) Object.defineProperty(globalThis, 'document', original); else delete globalThis.document; });
  const session = new EventTarget(); session.isSystemKeyboardSupported = true;
  assert.equal(adapter.open(session, input, () => ++inputs), true);
  assert.equal(input.parentNode, body); assert.equal(body.children[0], input); assert.equal(input.hidden, false);
  input.dispatchEvent(new Event('input')); assert.equal(inputs, 1);
  input.dispatchEvent(new Event('blur')); assert.equal(inputs, 2); assert.equal(input.parentNode, parent); assert.equal(input.hidden, true);
  assert.equal(input.value, 'SYNTHETIC-ONLY', 'Done/blur is not a submit or a new draft copy');
  assert.equal(adapter.open(session, input, () => ++inputs), true); session.dispatchEvent(new Event('end'));
  assert.equal(input.parentNode, parent); assert.equal(input.hidden, true);
  session.isSystemKeyboardSupported = false; assert.equal(adapter.open(session, input, () => ++inputs), false);
  session.isSystemKeyboardSupported = true;
  const f = fixture(t, { session, semantics: { kind: 'text', sensitive: true, autocomplete: 'off' },
    textInputForCommand: () => input,
    command: { read: () => ({ label: '接続コード', availability: { enabled: true } }), readSensitiveForUI: () => input.value } });
  globalThis.document.body = body;
  f.click('test.control'); assert.equal(input.parentNode, body);
  f.setRevision(3); f.menu.refresh();
  assert.equal(input.parentNode, parent, 'A structural route change retires the old keyboard owner');
  assert.equal(input.hidden, true); assert.equal(f.calls.length, 0);
  f.click('test.control'); assert.equal(input.parentNode, body);
  f.setWorldRevision(5); f.menu.refresh();
  assert.equal(input.parentNode, parent, 'A world change retires the old keyboard owner');
  assert.equal(input.hidden, true); assert.equal(f.calls.length, 0);
});

test('real display commands mark desktop FOV and UI scale unavailable in XR and shared dispatch blocks their setters', async () => {
  const { ExplorationViews } = await import('../src/coast/ui/ExplorationViews.ts');
  const { dispatchUICommand } = await import('../src/coast/ui/ExplorationDispatch.ts');
  let immersive = false, fieldOfView = 70, fovWrites = 0;
  const styles = new Map();
  const context = {
    worldId: 'coast', world: { artificialLightingMode: 'auto', setArtificialLightingMode() {} }, sections: [],
    sound: { read: () => ({ environmentOn: false, footstepsOn: false, master: 1, channels: [], resumeAvailability: { enabled: true }, status: '' }) },
    time: () => 'day', setTime() {}, quality: () => 'light', qualityPending: () => false, setQuality: async () => {},
    fieldOfView: () => fieldOfView, setFieldOfView(value) { ++fovWrites; fieldOfView = value ?? 70; },
    canFly: () => true, flying: () => false, toggleFlight() {}, posture: () => 'standing', postureAvailability: () => ({ enabled: true }), setPosture() {},
    travel() {}, lastPlace: () => 'inlet', monitor: () => undefined, monitorLoading: () => false, monitorFailed: () => false, reloadMonitor() {},
    immersive: () => immersive, xrState: () => ({ label: 'VRを開始', availability: { enabled: true }, status: '', busy: false }), toggleXR: async () => {}, status: () => '',
  };
  const host = { revision: 1, worldRevision: 1, element: { style: { setProperty(name, value) { styles.set(name, value); } } }, close() {}, push() {}, replace() {}, refresh() {} };
  const views = new ExplorationViews(context);
  const ids = ['settings.fov', 'settings.fov.reset', 'settings.uiScale'];
  const invocation = (view, id) => ({ source: immersive ? 'xr' : 'dom', gesture: immersive ? 'xr-select' : 'trusted-dom', at: performance.now(),
    viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, commandId: id });
  let view = views.build({ kind: 'preferences', page: 'display' }, host);
  for (const id of ids) assert.equal(views.registry.get(id).read().availability.enabled, true);
  assert.equal(dispatchUICommand(view, ids[0], 71, invocation(view, ids[0])).kind, 'invoked');
  assert.equal(fieldOfView, 71);
  assert.equal(dispatchUICommand(view, ids[2], '125', invocation(view, ids[2])).kind, 'invoked');
  assert.equal(styles.get('--ui-scale'), '1.25');
  assert.deepEqual(views.registry.get('settings.fov').semantics, { kind: 'range', min: 40, max: 95, step: 1, unit: '°' });
  assert.deepEqual(views.registry.get('settings.uiScale').semantics.options.map(option => option.value), ['100', '125', '150', '200']);
  const writesBeforeXR = fovWrites;
  immersive = true; view = views.build({ kind: 'preferences', page: 'display' }, host);
  for (const [index, id] of ids.entries()) {
    const command = views.registry.get(id), state = command.read();
    assert.equal(state.availability.enabled, false, `${id} must describe its actual platform scope`);
    assert.match(state.label, /通常画面/);
    assert.ok(state.availability.reason.code && state.availability.reason.message);
    const result = dispatchUICommand(view, id, index === 0 ? 80 : index === 2 ? '200' : undefined, invocation(view, id));
    assert.equal(result.kind, 'blocked');
  }
  assert.equal(fovWrites, writesBeforeXR); assert.equal(fieldOfView, 71); assert.equal(styles.get('--ui-scale'), '1.25');
  assert.equal(views.registry.get('settings.quality').read().availability.enabled, true, 'Real XR quality remains available');
  const projected = projectImmersiveView(view, 1);
  for (const id of ids) {
    const target = projected.targets.find(target => target.id === id);
    assert.ok(target); assert.equal(target.availability.enabled, false); assert.equal(target.action.kind, 'detail');
  }
});


test('toggle state is derived as a safe selected boolean without adding independent UI state', () => {
  let value = false;
  const control = { id: 'safe.toggle', activation: 'none', semantics: { kind: 'toggle' },
    read: () => ({ label: '切替', value, availability: { enabled: true } }), invoke() {} };
  const view = { id: 'toggle.view', revision: 1, worldRevision: 1, title: '切替', breadcrumb: [], controls: [control], status: [], close() {} };
  assert.equal(projectImmersiveView(view, 0).targets.find(target => target.id === control.id).selected, false);
  value = true;
  assert.equal(projectImmersiveView(view, 0).targets.find(target => target.id === control.id).selected, true);
});
