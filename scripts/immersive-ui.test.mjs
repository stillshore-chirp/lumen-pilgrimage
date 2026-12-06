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
    save() {}, restore() {}, rect() {}, clip() {},
    measureText(value) { return { width: Array.from(value).length * Number(this.font.match(/(\d+)px/)?.[1] ?? 40) }; } };
  constructor() { super(); this.context.canvas = this; }
  getContext() { return this.context; }
  hasAttribute(name) { return this.attributes.has(name); }
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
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
  const ray = (id, fraction = .5, vertical = .5) => {
    const diagnostic = menu.diagnostics(); const target = diagnostic.targets.find(target => target.id === id);
    assert.ok(target, 'requested target is on this page');
    const point = new Vector3((target.rect.x + target.rect.width * fraction) / 1280 * 1.5 - .75,
      .5625 - (target.rect.y + target.rect.height * vertical) / 960 * 1.125, 0).applyMatrix4(menu.elements[0].matrixWorld);
    return new Ray(viewer.position.clone(), point.sub(viewer.position).normalize());
  };
  const click = (id, side = 'right', fraction = .5) => {
    const source = { handedness: side }; const aim = ray(id, fraction);
    menu.start(source, aim); menu.select(source, aim); menu.end(source); return source;
  };
  return { menu, calls, recoveries, command, host, ray, click, value: () => value, setControls: next => { commands = next; },
    setRevision: next => { revision = next; }, setWorldRevision: next => { worldRevision = next; } };
}

test('the shared projection bounds reads, clips targets and never reads sensitive data while scrolling', () => {
  let reads = 0, sensitiveReads = 0;
  const commands = Array.from({ length: 13 }, (_, index) => ({ id: `control.${index}`, semantics: { kind: 'text', sensitive: true }, activation: 'none',
    read() { ++reads; return { label: '接続コード', availability: { enabled: true } }; }, readSensitiveForUI() { ++sensitiveReads; return 'SYNTHETIC-CODE'; } }));
  const view = { id: 'view', revision: 3, worldRevision: 2, title: '準備', breadcrumb: [], controls: commands, status: [], close() {} };
  const page = projectImmersiveView(view, 300.5);
  assert.equal(reads, 5); assert.equal(sensitiveReads, 0); assert.equal(page.scrollOffset, 300.5);
  assert.ok(page.targets.some(target => target.id === 'ui.close'));
  assert.ok(page.targets.some(target => target.id === 'ui.exit'));
  assert.equal(JSON.stringify(page).includes('SYNTHETIC-CODE'), false);
  for (const target of page.targets) {
    assert.ok(target.rect.height > 0 && target.rect.x + target.rect.width <= 1280);
    if (!target.id.startsWith('ui.')) assert.ok(target.rect.y >= page.viewport.y && target.rect.y + target.rect.height <= page.viewport.y + page.viewport.height);
  }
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

test('a stationary ray cannot overwrite stick focus or steal its trigger activation', t => {
  const f = fixture(t);
  f.setControls([f.command, { ...f.command, id: 'second.control' }]); f.menu.refresh();
  const ray = f.ray('test.control'), source = { handedness: 'right' };
  f.menu.point(ray); f.menu.handle(1, false); f.menu.point(ray);
  assert.equal(f.menu.diagnostics().focusId, 'second.control');
  f.menu.start(source, ray); f.menu.select(source, ray); f.menu.end(source);
  assert.equal(f.calls.at(-1).id, 'second.control');
  f.menu.point(f.ray('ui.close'));
  assert.equal(f.menu.diagnostics().focusId, 'ui.close', 'Deliberate ray movement takes ownership');
});

test('continuous fractional scrolling clips hits, cancels row capture and reaches the last item', t => {
  const f = fixture(t); f.setControls(Array.from({ length: 15 }, (_, index) => ({ ...f.command, id: `control.${index}` }))); f.menu.refresh();
  const source = { handedness: 'right' }, oldRay = f.ray('control.0');
  f.menu.start(source, oldRay); f.menu.scroll(17.25); f.menu.select(source, oldRay); f.menu.scroll(0);
  assert.equal(f.calls.length, 0); assert.equal(f.menu.diagnostics().scrollOffset, 17.25);
  const first = f.menu.diagnostics().targets.find(target => target.id === 'control.0');
  assert.equal(first.rect.y, 168); assert.equal(first.rect.height, 118.75);
  f.menu.scroll(1e6); const end = f.menu.diagnostics();
  assert.equal(end.scrollOffset, end.maxScroll); assert.ok(end.targets.some(target => target.id === 'control.14'));
  f.menu.scroll(1e6); assert.equal(f.menu.diagnostics().scrollOffset, end.maxScroll);
  f.menu.scroll(-1e6); assert.equal(f.menu.diagnostics().scrollOffset, 0);
});

test('after analog scrolling a fresh trigger selects the visible row under the stationary ray', t => {
  const f = fixture(t); f.setControls(Array.from({ length: 12 }, (_, index) => ({ ...f.command, id: `control.${index}` }))); f.menu.refresh();
  const source = { handedness: 'right' }, ray = f.ray('control.1'); f.menu.point(ray);
  f.menu.scroll(144); assert.equal(f.menu.hitReady, false, 'A held scroll admits no new row presses');
  f.menu.start(source, ray); f.menu.select(source, ray); assert.equal(f.calls.length, 0);
  f.menu.scroll(0); f.menu.point(ray); f.menu.start(source, ray); f.menu.select(source, ray); f.menu.end(source);
  assert.equal(f.calls.at(-1).id, 'control.2', 'Scrolling must not switch trigger ownership to a stale focus row');
});

test('hand and gaze can select a scroll position without dragging, and thumb dragging cannot invoke a row', t => {
  for (const source of [{ handedness: 'right', hand: {}, targetRayMode: 'tracked-pointer' }, { handedness: 'none', targetRayMode: 'gaze' }]) {
    const f = fixture(t); f.setControls(Array.from({ length: 15 }, (_, index) => ({ ...f.command, id: `control.${index}` }))); f.menu.refresh();
    const bottom = f.ray('ui.scroll-track', .5, .99);
    f.menu.start(source, bottom); f.menu.select(source, bottom); f.menu.end(source);
    assert.equal(f.menu.diagnostics().scrollOffset, f.menu.diagnostics().maxScroll); assert.equal(f.calls.length, 0);
    f.menu.scroll(-1e6); f.menu.scroll(0);
    const thumb = f.ray('ui.scroll-thumb'); f.menu.start(source, thumb);
    f.menu.drag(source, f.ray('ui.scroll-track', .5, 1));
    assert.equal(f.menu.diagnostics().scrollOffset, f.menu.diagnostics().maxScroll);
    f.menu.select(source, bottom); f.menu.end(source); assert.equal(f.calls.length, 0);
  }
});

test('Back restores the exact content offset and focused setting after a long editor', t => {
  const f = fixture(t);
  const choice = { ...f.command, id: 'choice', semantics: { kind: 'choice', options: Array.from({ length: 18 }, (_, i) => ({ value: String(i), label: `Option ${i}` })) } };
  f.setControls([...Array.from({ length: 5 }, (_, i) => ({ ...f.command, id: `control.${i}` })), choice,
    ...Array.from({ length: 2 }, (_, i) => ({ ...f.command, id: `tail.${i}` }))]); f.menu.refresh();
  f.menu.scroll(333.25); f.menu.scroll(0); f.click('choice'); assert.equal(f.menu.diagnostics().scrollOffset, 0);
  f.menu.scroll(1e6); f.menu.scroll(0); assert.ok(f.menu.diagnostics().targets.some(target => target.id === 'choice:17'));
  f.click('ui.back'); assert.equal(f.menu.diagnostics().scrollOffset, 333.25);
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
  f.menu.start(left, ray); f.menu.start(right, ray); pointers.update(frame, {}, f.menu, left);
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
  // The saved left movement role is preserved; only UI pointing is temporarily
  // admitted after the missing preferred hand delay and neutral barrier.
  for (const now of [0, 16, 300, 316, 332]) controls.sample(frame, {}, true, now);
  source.gamepad.axes[3] = 1;
  assert.ok(controls.sample(frame, {}, true).menuScroll > 0);
  assert.ok(controls.sample(frame, {}, true).menuScroll > 0, 'Held input continues scrolling');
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

test('managed hit admission waits for the fully opaque uploaded generation in both actual eye callbacks without observation enabled', t => {
  const f = fixture(t), mesh = f.menu.elements[0];
  f.menu.managePresentation();
  const presentation = { matrix: mesh.matrixWorld.clone(), width: 1.5, visible: true, opacity: .5,
    epoch: 1, inputEpoch: 2, inputReady: true };
  f.menu.applyPresentation(presentation);
  const eyes = [{}, {}], renderer = { xr: { isPresenting: true, getCamera: () => ({ cameras: eyes }) }, getRenderTarget: () => ({ isXRRenderTarget: true }) };
  const upload = () => mesh.material.map.onUpdate(mesh.material.map);
  upload(); mesh.onAfterRender(renderer, {}, eyes[0]); mesh.onAfterRender(renderer, {}, eyes[1]);
  assert.equal(f.menu.hitReady, false); f.click('test.control'); assert.equal(f.calls.length, 0);
  f.menu.applyPresentation({ ...presentation, opacity: 1 });
  assert.equal(f.menu.hitReady, false); upload(); mesh.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.hitReady, false);
  mesh.onAfterRender(renderer, {}, eyes[1]); assert.equal(f.menu.hitReady, true);
  f.click('test.control'); assert.equal(f.calls.length, 1);
  f.setRevision(3); f.menu.refresh(); assert.equal(f.menu.hitReady, false, 'old fully opaque eyes cannot authorize a new view');
  f.menu.applyPresentation({ ...presentation, opacity: 1 }); upload();
  mesh.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.hitReady, false);
  mesh.onAfterRender(renderer, {}, eyes[1]); assert.equal(f.menu.hitReady, true);
  f.menu.applyPresentation({ ...presentation, visible: false, opacity: 0 });
  assert.equal(f.menu.open, true, 'safety suspension retains logical UI ownership'); assert.equal(f.menu.visible, false); assert.equal(f.menu.hitReady, false);
});

test('the guide measures every glyph and continuously scrolls all thirteen meanings with fixed exit controls', async t => {
  const { immersiveGuide, IMMERSIVE_GUIDE_MEANINGS } = await import('../src/xr/ImmersiveRoles.ts');
  const guide = immersiveGuide({ menuHand: 'right', inputMode: 'single-controller-fallback', effectivePointHand: 'right', temporaryPointer: true });
  const f = fixture(t, { semantics: { kind: 'output' }, command: { id: 'xr.input.guide',
    read: () => ({ label: 'VRの操作方法', value: guide, availability: { enabled: false, reason: { code: 'WAIT', message: 'トリガーとグリップを離してください。' } } }) } });
  const context = f.menu.elements[0].material.map.image.getContext('2d'), lines = [];
  context.fillText = value => lines.push(value);
  f.click('xr.input.guide'); const meanings = new Set();
  for (let step = 0; step < 100; step++) {
    const diagnostic = f.menu.diagnostics();
    for (const id of diagnostic.guide.meaningIds) meanings.add(id);
    for (const id of ['ui.back', 'ui.close', 'ui.exit']) assert.ok(diagnostic.targets.some(target => target.id === id));
    if (diagnostic.scrollOffset === diagnostic.maxScroll) break;
    f.menu.scroll(288);
  }
  assert.deepEqual([...meanings].sort(), [...IMMERSIVE_GUIDE_MEANINGS].sort());
  context.font = '600 44px sans-serif';
  for (const paragraph of guide.split('\n\n')) for (const line of wrapImmersiveText(context, paragraph, 1088))
    assert.ok(lines.includes(line), 'each measured guide line reached the actual canvas sink');
  f.menu.scroll(0); f.click('ui.back'); assert.equal(f.menu.diagnostics().guide, undefined);
});

test('held scrolling is frame-rate independent and new geometry waits for both uploaded eyes without blocking motion', t => {
  const offsets = [];
  for (const rate of [72, 90, 120]) {
    const f = fixture(t); f.setControls(Array.from({ length: 30 }, (_, i) => ({ ...f.command, id: `row.${i}` }))); f.menu.refresh();
    for (let frame = 0; frame < rate; frame++) f.menu.scroll(720 / rate);
    offsets.push(f.menu.diagnostics().scrollOffset); f.menu.scroll(0);
  }
  assert.ok(offsets.every(offset => Math.abs(offset - 720) < 1e-8));
  const f = fixture(t); f.setControls(Array.from({ length: 30 }, (_, i) => ({ ...f.command, id: `row.${i}` }))); f.menu.refresh();
  const mesh = f.menu.elements[0], eyes = [{}, {}]; f.menu.managePresentation();
  const presentation = { matrix: mesh.matrixWorld.clone(), width: 1.5, visible: true, opacity: 1, epoch: 1, inputEpoch: 1, inputReady: true };
  const renderer = { xr: { isPresenting: true, getCamera: () => ({ cameras: eyes }) }, getRenderTarget: () => ({ isXRRenderTarget: true }) };
  const upload = () => mesh.material.map.onUpdate(mesh.material.map);
  f.menu.applyPresentation(presentation); upload(); for (const eye of eyes) mesh.onAfterRender(renderer, {}, eye);
  assert.equal(f.menu.hitReady, true);
  f.menu.scroll(20); assert.equal(f.menu.hitReady, false);
  f.menu.scroll(20); assert.equal(f.menu.diagnostics().scrollOffset, 40, 'An admitted hold never waits on its own content upload');
  f.menu.scroll(0); assert.equal(f.menu.hitReady, false);
  f.menu.applyPresentation(presentation); upload(); mesh.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.hitReady, false);
  mesh.onAfterRender(renderer, {}, eyes[1]); assert.equal(f.menu.hitReady, true);
});

test('long ordinary output details use measured glyph widths and retain every line through scrolling', t => {
  const value = '説明を確認して設定と現在の状態を読み取れます。'.repeat(14);
  const f = fixture(t, { semantics: { kind: 'output' }, command: { read: () => ({ label: '詳しい説明', value, availability: { enabled: true } }) } });
  const context = f.menu.elements[0].material.map.image.getContext('2d'), painted = [];
  context.fillText = text => painted.push(text); f.click('test.control');
  for (let i = 0; i < 100; i++) {
    const ui = f.menu.diagnostics(); if (ui.scrollOffset === ui.maxScroll) break;
    f.menu.scroll(288);
  }
  context.font = '600 44px sans-serif';
  for (const line of wrapImmersiveText(context, value, 1088)) assert.ok(painted.includes(line), 'Every measured line reaches the Canvas sink');
});

test('physical menu access hides the launcher and its hit while retaining contextual notices', t => {
  const f = fixture(t); f.menu.close();
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  f.menu.showHint(viewer, '', false);
  assert.equal(f.menu.elements[2].visible, false); assert.equal(f.menu.elements[1].visible, false);
  assert.equal(f.menu.diagnostics().launcher.visible, false);
  f.menu.showHint(viewer, '対象を切り替えます。', false);
  assert.equal(f.menu.elements[1].visible, true); assert.equal(f.menu.elements[2].visible, false);
  const point = new Vector3().setFromMatrixPosition(new Matrix4().fromArray(f.menu.diagnostics().launcher.matrix));
  const ray = new Ray(viewer.position.clone(), point.sub(viewer.position).normalize());
  const source = {};
  assert.equal(f.menu.testRay(ray), undefined); f.menu.start(source, ray);
  assert.equal(f.menu.select(source, ray), false);
  f.menu.showHint(viewer, '', true);
  const fallbackPoint = new Vector3().setFromMatrixPosition(f.menu.elements[2].matrixWorld);
  const fallbackRay = new Ray(viewer.position.clone(), fallbackPoint.sub(viewer.position).normalize());
  assert.equal(f.menu.testRay(fallbackRay).id, 'ui.open'); f.menu.start(source, fallbackRay);
  f.menu.showHint(viewer, '', false); f.menu.showHint(viewer, '', true);
  assert.equal(f.menu.select(source, fallbackRay), false, 'a retired launcher press cannot activate after reappearance');
  f.menu.start(source, fallbackRay); assert.equal(f.menu.select(source, fallbackRay), true);
});

test('fallback launcher waits for the current reason in both main eyes and retires an old input-epoch press', t => {
  const f = fixture(t); f.menu.close(); f.menu.managePresentation();
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  const reason = '左手で一時的に選択します。移動の設定は変更しません。';
  const state = { frameId: 1, inputEpoch: 1, presentationEpoch: 1, sessionEpoch: 1, worldRevision: 1 };
  f.menu.setMethodStatus(reason, true); f.menu.setFrameState(state); f.menu.showHint(viewer, reason);
  const point = new Vector3().setFromMatrixPosition(new Matrix4().fromArray(f.menu.diagnostics().launcher.matrix));
  const ray = new Ray(viewer.position.clone(), point.sub(viewer.position).normalize());
  const eyes = [{}, {}], renderer = { xr: { isPresenting: true, getCamera: () => ({ cameras: eyes }) }, getRenderTarget: () => ({ isXRRenderTarget: true }) };
  const notice = f.menu.elements[1]; notice.material.map.onUpdate(notice.material.map);
  assert.equal(f.menu.testRay(ray), undefined); notice.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.testRay(ray), undefined);
  notice.onAfterRender(renderer, {}, eyes[1]); assert.equal(f.menu.testRay(ray).id, 'ui.open');
  const source = {}; f.menu.start(source, ray);
  f.menu.setFrameState({ ...state, inputEpoch: 2 }); f.menu.showHint(viewer, reason);
  assert.equal(f.menu.testRay(ray), undefined);
  notice.onAfterRender(renderer, {}, eyes[0]); notice.onAfterRender(renderer, {}, eyes[1]);
  assert.equal(f.menu.select(source, ray), false, 'the old start cannot open the new input epoch');
  f.menu.start(source, ray); assert.equal(f.menu.select(source, ray), true);
});

test('visible fallback panels keep method text above the footer, wait for both real eyes, and restore feedback without an overlapping notice', t => {
  const f = fixture(t, { disabled: true }), mesh = f.menu.elements[0], notice = f.menu.elements[1], launcher = f.menu.elements[2];
  f.click('ui.back'); assert.equal(f.calls.length, 0, 'retain a disabled-action response before the method changes');
  const reason = '入力方法の案内を確認してください。', lines = [], context = mesh.material.map.image.getContext('2d');
  context.fillText = (value, x, y) => lines.push({ value, x, y });
  context.measureText = function (value) { return { width: Array.from(value).length * Number(this.font.match(/(\d+)px/)?.[1] ?? 40) }; };
  f.menu.managePresentation();
  const presentation = { matrix: mesh.matrixWorld.clone(), width: 1.5, visible: true, opacity: 1, epoch: 1, inputEpoch: 1, inputReady: true };
  f.menu.applyPresentation(presentation); f.menu.setMethodStatus(reason, true); f.menu.refresh();
  const footerTop = Math.min(...f.menu.diagnostics().targets.filter(target => target.id.startsWith('ui.')).map(target => target.rect.y));
  const status = lines.filter(line => line.y >= 750 && line.y < footerTop);
  assert.ok(status.some(line => line.value === reason), 'the pending method outranks retained feedback and disabled focus');
  assert.ok(status.every(line => line.y + 16 < footerTop), 'the internal status glyphs remain above the footer');
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  f.menu.showHint(viewer, reason); assert.equal(notice.visible, false); assert.equal(launcher.visible, false);
  const eyes = [{}, {}], renderer = { xr: { isPresenting: true, getCamera: () => ({ cameras: eyes }) }, getRenderTarget: () => ({ isXRRenderTarget: true }) };
  notice.material.map.onUpdate(notice.material.map); notice.onAfterRender(renderer, {}, eyes[0]); notice.onAfterRender(renderer, {}, eyes[1]);
  assert.equal(f.menu.hitReady, false, 'a hidden notice cannot authorize an input method');
  mesh.material.map.onUpdate(mesh.material.map);
  const reflection = { ...renderer, getRenderTarget: () => ({}) };
  mesh.onAfterRender(reflection, {}, eyes[0]); mesh.onAfterRender(reflection, {}, eyes[1]); assert.equal(f.menu.hitReady, false);
  mesh.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.hitReady, false);
  mesh.onAfterRender(renderer, {}, eyes[1]); assert.equal(f.menu.hitReady, true);
  lines.length = 0; f.menu.refresh();
  assert.ok(lines.some(line => line.value.includes('最初の画面です。')), 'retained disabled feedback returns after the method was really drawn');
  assert.equal(f.menu.hitReady, true, 'feedback repaint does not deadlock the completed method gate');
  const source = {}, ray = f.ray('test.control'); f.menu.start(source, ray); assert.equal(f.menu.feedbackKind, 'pressed');
  f.menu.end(source); assert.equal(f.calls.length, 0); assert.equal(f.menu.feedbackKind, 'hover', 'Releasing the press retains the current pointer hover');
  const nextReason = '新しい入力方法を確認してください。'; f.menu.setMethodStatus(nextReason, true); f.menu.refresh();
  assert.equal(f.menu.hitReady, false); mesh.material.map.onUpdate(mesh.material.map);
  mesh.onAfterRender(renderer, {}, eyes[0]); assert.equal(f.menu.hitReady, false); mesh.onAfterRender(renderer, {}, eyes[1]);
  assert.equal(f.menu.hitReady, true, 'a second method also admits input through the panel without a notice');
  f.menu.applyPresentation({ ...presentation, visible: false, opacity: 0 });
  f.menu.setMethodStatus(reason, true); f.menu.showHint(viewer, reason);
  assert.equal(f.menu.open, true); assert.equal(notice.visible, true); assert.equal(launcher.visible, true);
  assert.ok(notice.position.y - notice.geometry.parameters.height / 2 > launcher.position.y + launcher.geometry.parameters.height / 2,
    'the safety notice and launcher retain a vertical gap when the panel is hidden');
  notice.material.map.onUpdate(notice.material.map); notice.onAfterRender(renderer, {}, eyes[0]); notice.onAfterRender(renderer, {}, eyes[1]);
  const point = new Vector3().setFromMatrixPosition(new Matrix4().fromArray(f.menu.diagnostics().launcher.matrix));
  const closeRay = new Ray(viewer.position.clone(), point.sub(viewer.position).normalize());
  assert.equal(f.menu.testRay(closeRay).id, 'ui.close'); f.menu.start(source, closeRay); f.menu.select(source, closeRay);
  assert.equal(f.menu.open, false, 'fresh input can close a safety-hidden panel after its reason was drawn');
});

test('actual CoastXR rig applies posture delta, retains physical tracking, resets in place and anchors seat travel', async t => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  let disposeRuntime = () => {};
  const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = new EventTarget();
  class Element extends FakeCanvas { closest() { return null; } }
  const doc = new EventTarget(); Object.assign(doc, { createElement: () => new FakeCanvas(), body: new Element(),
    activeElement: null, pointerLockElement: null, visibilityState: 'visible' });
  doc.hasFocus = () => true;
  globalThis.document = doc;
  const canvas = new Element(); doc.activeElement = canvas;
  const reference = new EventTarget();
  const session = new EventTarget(); Object.assign(session, { inputSources: [], visibilityState: 'visible' });
  const manager = new EventTarget();
  Object.assign(manager, { enabled: false, getSession: () => null, setFramebufferScaleFactor() {},
    setReferenceSpaceType() {}, getReferenceSpace: () => reference,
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
  const renderer = { xr: manager, domElement: canvas }, xr = new CoastXR(renderer);
  let sceneReads = 0;
  const sceneObservation = { monitorHeld: false, monitorVisible: true, monitorMatrix: null, worldHeld: true,
    worldTargets: [{ matrix: new Matrix4().makeTranslation(1, 2, 3).toArray(), visible: true }] };
  xr.bind({ scene: new Scene(), camera, controls, openMenu() {}, onMenuOpen() {}, interaction: () => null,
    interact() {}, blocking: () => false, status: () => '', worldRevision: () => 0,
    sceneInputObservation() { ++sceneReads; return sceneObservation; } });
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
  await t.test('scene values are observed only after opted-in main renders and model probes require both explicit gates', () => {
    const frames = [], results = []; canvas.addEventListener('lumen-xr-frame-observation', event => frames.push(event.detail));
    canvas.addEventListener('lumen-xr-model-probe-result', event => results.push(event.detail));
    const request = detail => canvas.dispatchEvent(new CustomEvent('lumen-xr-model-probe-request', { detail }));
    const valid = { request: 3, side: 'left', response: 'xr-standard-trigger-pressed' };
    let probeReads = 0; const original = xr.models.probe;
    xr.models.probe = function (...args) { ++probeReads; return original.apply(this, args); };
    t.after(() => { xr.models.probe = original; });
    xr.observeMainRender(renderer, 'after'); request(valid); assert.equal(sceneReads, 0); assert.equal(probeReads, 0);
    canvas.setAttribute('data-xr-model-probe', ''); request(valid); assert.equal(probeReads, 0);
    canvas.removeAttribute('data-xr-model-probe'); canvas.setAttribute('data-xr-observe', '');
    request(valid); assert.equal(probeReads, 0, 'normal observation and performance mode cannot read model nodes');
    xr.observeMainRender(renderer, 'before'); assert.equal(sceneReads, 0); assert.ok(Object.values(frames[0]).every(value => typeof value !== 'object'));
    xr.handheldDiagnostics(); assert.equal(sceneReads, 0, 'menu diagnostics never trigger scene input reads');
    xr.observeMainRender({ ...renderer }, 'after'); assert.equal(sceneReads, 0, 'another renderer cannot publish main-render evidence');
    xr.observeMainRender(renderer, 'after'); assert.equal(sceneReads, 1); assert.deepEqual(frames.at(-1).sceneInput, sceneObservation);
    canvas.setAttribute('data-xr-model-probe', '');
    request({ ...valid, request: NaN }); request({ ...valid, node: 'arbitrary-node' }); assert.equal(probeReads, 0);
    request(valid); assert.equal(probeReads, 1); assert.equal(results.length, 1); assert.equal(results[0].request, 3);
    assert.equal(results[0].observation, null, 'no loaded source is unconfirmed evidence'); assert.equal(results[0].frameId, frames.at(-1).frameId);
    canvas.removeAttribute('data-xr-observe'); xr.observeMainRender(renderer, 'after'); request(valid);
    assert.equal(sceneReads, 1); assert.equal(probeReads, 1);
  });
  session.visibilityState = 'visible-blurred'; session.dispatchEvent(new Event('visibilitychange'));
  assert.equal(xr.readPostureAvailability('standing').enabled, false);
  await t.test('inactive resource requests return only whitelisted counts and stop entirely after application disposal', async () => {
    await xr.session.stop(); const results = []; let resourceReads = 0, nodeReads = 0, frameReads = 0;
    canvas.addEventListener('lumen-xr-model-probe-result', event => results.push(event.detail));
    const originalResources = xr.models.probeResources, originalNode = xr.models.probe, originalFrame = xr.frameState;
    xr.models.probeResources = function () { resourceReads++; return originalResources.call(this); };
    xr.models.probe = function (...args) { nodeReads++; return originalNode.apply(this, args); };
    xr.frameState = function () { frameReads++; return originalFrame.call(this); };
    const request = detail => canvas.dispatchEvent(new CustomEvent('lumen-xr-model-probe-request', { detail }));
    const resource = { request: 8, kind: 'resources' };
    request(resource); assert.equal(resourceReads, 0);
    canvas.removeAttribute('data-xr-model-probe'); canvas.setAttribute('data-xr-observe', ''); request(resource); assert.equal(resourceReads, 0);
    canvas.setAttribute('data-xr-model-probe', '');
    request({ ...resource, side: 'left' }); request({ request: 9, side: 'left', response: 'xr-standard-trigger-pressed' });
    assert.equal(resourceReads, 0); assert.equal(nodeReads, 0); assert.equal(results.length, 0);
    request(resource); assert.equal(resourceReads, 1); assert.equal(results.length, 1);
    assert.deepEqual(results[0], { request: 8, kind: 'resources', resources: { liveSources: 0, retainedModelCache: 0,
      owned: { activeRoots: 0, geometries: 0, materials: 0, textures: 0 }, sharedIblTargets: 0 } });
    assert.equal(frameReads, 0, 'inactive count replies never read frame/input/session metadata');
    assert.equal(sceneReads, 1, 'inactive count replies never read scene or UI values');
    disposeRuntime(); disposeRuntime = () => {}; request(resource);
    assert.equal(resourceReads, 1); assert.equal(results.length, 1, 'disposed applications have no request listener');
  });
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
  for (const id of ids) {
    const projected = projectImmersiveView(view, view.controls.findIndex(command => command.id === id) * 144);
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
