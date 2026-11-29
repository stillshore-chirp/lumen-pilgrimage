import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { WebXRController } from 'three/src/renderers/webxr/WebXRController.js';
import { installSimulatedXR } from './simulated-xr.mjs';

function installFakeBrowser(t, options, serialized = false) {
  class Matrix {
    constructor(value = new Matrix4()) { this.value = value; }
    translate(x, y, z) { return new Matrix(this.value.clone().multiply(new Matrix4().makeTranslation(x, y, z))); }
    rotate(x, y, z) {
      const rad = Math.PI / 180;
      return new Matrix(this.value.clone().multiply(new Matrix4().makeRotationZ(z * rad))
        .multiply(new Matrix4().makeRotationY(y * rad)).multiply(new Matrix4().makeRotationX(x * rad)));
    }
    rotateAxisAngleSelf(x, y, z, degrees) {
      const axis = new Vector3(x, y, z).normalize();
      this.value.multiply(new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromAxisAngle(axis, degrees * Math.PI / 180)));
      return this;
    }
    toFloat32Array() { return new Float32Array(this.value.elements); }
  }
  class Context2D {
    fillText() {}
    createImageData(width, height) { return { data: new Uint8ClampedArray(width * height * 4) }; }
    putImageData() {}
  }
  class GL { drawElements() {} viewport() {} getUniformLocation() {} uniformMatrix4fv() {} }
  class Canvas extends EventTarget {
    localName = 'canvas';
    namespaceURI = 'http://www.w3.org/1999/xhtml';
    attributes = new Map();
    setAttribute(name, value) { this.attributes.set(name, value); }
    hasAttribute(name) { return this.attributes.has(name); }
    getContext() { return new Context2D(); }
    toDataURL() { return 'data:image/png;base64,CPU_PLACEHOLDER'; }
  }
  const callbacks = [];
  const values = {
    window: { requestAnimationFrame(callback) { callbacks.push(callback); return callbacks.length; }, cancelAnimationFrame() {},
      flushFakeFrame() { callbacks.shift()(0); } },
    document: {
      createElement(name) {
        if (this !== values.document) throw new TypeError('native-document-sentinel');
        const element = new Canvas(); element.localName = String(name).toLowerCase(); return element;
      },
      createElementNS(namespace, name) {
        if (this !== values.document) throw new TypeError('native-document-sentinel');
        if (name === 'invalid:qualified:name') throw new TypeError('native-namespace-sentinel');
        const element = new Canvas(); element.namespaceURI = namespace; element.localName = name.split(':').at(-1); return element;
      },
    }, navigator: { userActivation: { isActive: true } },
    DOMMatrix: Matrix, CanvasRenderingContext2D: Context2D, WebGL2RenderingContext: GL,
  };
  for (const [name, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  if (serialized) runInNewContext(`(${installSimulatedXR.toString()})`, {
    ...values, Event, EventTarget, DOMException, performance,
  })(options);
  else installSimulatedXR(options);
  return window.xrFixture;
}

test('XR fixture retains default stereo and exposes explicit HMD pose loss and roll', async t => {
  const fixture = installFakeBrowser(t);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const before = session.makeFrame().getViewerPose();
  assert.equal(before.views.length, 2);
  assert.ok(Math.abs(before.views[1].transform.matrix[12] - before.views[0].transform.matrix[12] - .064) < 1e-7);
  await fixture.mutate({ head: { tracked: false }, frames: 0 });
  assert.equal(session.makeFrame().getViewerPose(), null);
  await fixture.mutate({ head: { tracked: true, roll: .3 }, frames: 0 });
  const after = session.makeFrame().getViewerPose();
  assert.ok(Math.abs(after.transform.matrix[0] - Math.cos(.3)) < 1e-7);
  assert.ok(Math.abs(after.transform.matrix[1] - Math.sin(.3)) < 1e-7);
  assert.equal(fixture.head.roll, .3);
});

test('serialized XR fixture preserves viewer matrices and derives standard components for every stereo pose', async t => {
  const fixture = installFakeBrowser(t, 'base', true);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  for (const [yaw, pitch, roll] of [[.9, -.6, .4], [Math.PI, .1, -.2], [.1, Math.PI, .2], [-.1, .2, Math.PI]]) {
    await fixture.mutate({ head: { x: 3.2, y: 1.7, z: -4.6, yaw, pitch, roll }, frames: 0 });
    const pose = session.makeFrame().getViewerPose();
    const original = new Matrix4().makeTranslation(3.2, 1.7, -4.6)
      .multiply(new Matrix4().makeRotationY(yaw)).multiply(new Matrix4().makeRotationX(pitch)).multiply(new Matrix4().makeRotationZ(roll));
    const transforms = [pose.transform, ...pose.views.map(view => view.transform)];
    const expected = [original, original.clone().multiply(new Matrix4().makeTranslation(-.032, 0, 0)),
      original.clone().multiply(new Matrix4().makeTranslation(.032, 0, 0))];
    transforms.forEach((value, index) => {
      assert.deepEqual(Array.from(value.matrix), Array.from(new Float32Array(expected[index].elements)), 'Original supplied matrix remains identical');
      const p = value.position, q = value.orientation;
      assert.equal(p.w, 1);
      assert.ok(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-12);
      const reconstructed = new Matrix4().compose(new Vector3(p.x, p.y, p.z), new Quaternion(q.x, q.y, q.z, q.w), new Vector3(1, 1, 1));
      assert.ok(reconstructed.elements.every((entry, component) => Math.abs(entry - value.matrix[component]) < 1e-6));
    });
  }
});

test('XR fixture routes distinct nonidentity grip and target ray poses without changing the other hand', async t => {
  const fixture = installFakeBrowser(t, 'base', true);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const left = session.inputSources[0], right = session.inputSources[1];
  const rightBefore = Array.from(right.gripSpace.transform.matrix);
  const grip = new Quaternion().setFromAxisAngle(new Vector3(1, 2, 3).normalize(), 1.2);
  const ray = new Quaternion().setFromAxisAngle(new Vector3(-3, 2, 1).normalize(), -.8);
  await fixture.mutate({ side: 'left', gripSpace: { position: { x: -.4, y: 1.1, z: -.7 },
    orientation: { x: grip.x, y: grip.y, z: grip.z, w: grip.w } },
  targetRaySpace: { position: { x: -.2, y: 1.5, z: -.1 }, orientation: { x: ray.x, y: ray.y, z: ray.z, w: ray.w } }, frames: 0 });
  const frame = session.makeFrame();
  for (const [space, quaternion, position] of [[left.gripSpace, grip, [-.4, 1.1, -.7]], [left.targetRaySpace, ray, [-.2, 1.5, -.1]]]) {
    const actual = frame.getPose(space).transform.matrix;
    const expected = new Matrix4().compose(new Vector3(...position), quaternion, new Vector3(1, 1, 1));
    assert.ok(expected.elements.every((value, i) => Math.abs(value - actual[i]) < 1e-7));
  }
  assert.notEqual(left.gripSpace, left.targetRaySpace);
  assert.deepEqual(Array.from(right.gripSpace.transform.matrix), rightBefore);
  await fixture.mutate({ side: 'left', gripSpace: { tracked: false }, targetRaySpace: { emulatedPosition: true }, skipRendering: true, frames: 0 });
  assert.equal(frame.getPose(left.gripSpace), null);
  assert.equal(frame.getPose(left.targetRaySpace).emulatedPosition, true);
  assert.equal(left.skipRendering, true);
  assert.notEqual(frame.getPose(left.targetRaySpace), null, 'skipRendering hides only the controller body, not a valid ray pose');
});

test('XR fixture exposes an opt-in synthetic input clock and keeps observer lifetime local', async t => {
  const fixture = installFakeBrowser(t, 'base', true);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const records = [], stop = fixture.observeInput(record => records.push(record));
  await fixture.mutate({ side: 'left', button: 4, pressed: true, frames: 0 });
  await fixture.mutate({ select: true, side: 'right' });
  assert.deepEqual(records.map(record => record.kind), ['button', 'selectstart', 'select', 'selectend']);
  assert.ok(records.every((record, i) => Number.isFinite(record.at) && record.sequence === i + 1 && record.sessionEpoch === 1));
  assert.ok(records[0].sourceOrdinal !== records[1].sourceOrdinal);
  assert.deepEqual(Object.keys(records[0]).sort(), ['at', 'button', 'kind', 'pressed', 'sequence', 'sessionEpoch', 'side', 'sourceOrdinal']);
  assert.equal(session.inputSources[0].gamepad.buttons[4].pressed, true);
  stop(); stop();
  await fixture.mutate({ select: true });
  assert.equal(records.length, 4);
});

test('XR fixture retains projection while allowing aspect-matched quality sampling', async t => {
  const fixture = installFakeBrowser(t, { eyeWidth: 2048, eyeHeight: 1539 }, true);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const layer = new window.XRWebGLLayer(session, {}, {}), pose = session.makeFrame().getViewerPose();
  assert.equal(layer.framebufferWidth, 4096); assert.equal(layer.framebufferHeight, 1539);
  assert.deepEqual([layer.getViewport(pose.views[0]).x, layer.getViewport(pose.views[1]).x], [0, 2048]);
  assert.ok(pose.views.every(view => layer.getViewport(view).width === 2048 && layer.getViewport(view).height === 1539));
  assert.ok(Math.abs(pose.views[0].projectionMatrix[0] - 1.3) < 1e-7 && Math.abs(pose.views[0].projectionMatrix[5] - 1.73) < 1e-7);
  assert.ok(Math.abs(2048 / 1539 / (pose.views[0].projectionMatrix[5] / pose.views[0].projectionMatrix[0]) - 1) < .00003);
  assert.equal(fixture.frames, 0);
});

test('source descriptors distinguish controller, hand, gaze, absent grip and unknown profile capabilities', async t => {
  const fixture = installFakeBrowser(t, { sources: [{ side: 'left', kind: 'controller', profile: 'unmapped-synthetic', grip: false, buttonCount: 2 },
    { side: 'right', kind: 'hand' }, { side: 'none', kind: 'gaze' }] }, true);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const [controller, hand, gaze] = session.inputSources;
  assert.equal(controller.gripSpace, undefined); assert.equal(controller.gamepad.buttons.length, 2);
  assert.equal(controller.profiles[0], 'unmapped-synthetic'); assert.equal(controller.targetRayMode, 'tracked-pointer');
  assert.equal(hand.gamepad, undefined); assert.ok(hand.hand.get('wrist')); assert.equal(hand.gripSpace, undefined);
  const rendererController = new WebXRController(); rendererController.getHandSpace(); rendererController.connect(hand);
  rendererController.update(hand, session.makeFrame(), {});
  assert.equal(rendererController.getHandSpace().joints['index-finger-tip'].visible, true);
  assert.equal(rendererController.getHandSpace().inputState.pinching, false, 'The neutral synthetic hand does not invent a pinch');
  assert.equal(gaze.targetRayMode, 'gaze'); assert.equal(gaze.gamepad, undefined); assert.equal(gaze.hand, undefined);
  assert.equal(session.makeFrame().getPose(gaze.gripSpace), null);
  await fixture.mutate({ remove: ['right'], add: [{ side: 'right', kind: 'controller' }], frames: 0 });
  const replacement = session.inputSources.find(value => value.handedness === 'right');
  assert.notEqual(replacement, hand); assert.ok(replacement.gamepad); assert.ok(replacement.gripSpace);
});

test('unobserved fixture keeps the normal canvas path free of diagnostic attributes and pose snapshots', async t => {
  const fixture = installFakeBrowser(t, { observeUI: false }, true);
  const canvas = document.createElement('canvas');
  assert.equal(canvas.hasAttribute('data-xr-observe'), false);
  assert.equal(document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas').hasAttribute('data-xr-observe'), false);
  canvas.dispatchEvent(Object.assign(new Event('lumen-xr-menu-observation'), { detail: { phase: 'draw', open: true, viewId: 'home' } }));
  assert.equal(fixture.ui, undefined); assert.equal(fixture.uiMainDraw, undefined);
  assert.deepEqual(Object.keys(fixture.eyePoses), []);
  await assert.rejects(fixture.requestStereoCapture(), /not eligible/);
});

test('HTML createElementNS canvas gets the same explicit observation without changing document semantics', async t => {
  const fixture = installFakeBrowser(t, 'base', true);
  const canvas = document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas');
  assert.equal(canvas.hasAttribute('data-xr-observe'), true);
  const detail = { phase: 'update', open: false, viewId: 'home' };
  canvas.dispatchEvent(Object.assign(new Event('lumen-xr-menu-observation'), { detail })); assert.equal(fixture.ui, detail);
  assert.equal(document.createElementNS('http://www.w3.org/2000/svg', 'canvas').hasAttribute('data-xr-observe'), false);
  assert.equal(document.createElementNS('http://www.w3.org/1999/xhtml', 'div').hasAttribute('data-xr-observe'), false);
  assert.throws(() => document.createElementNS.call({}, 'http://www.w3.org/1999/xhtml', 'canvas'), /native-document-sentinel/);
  assert.throws(() => document.createElementNS('http://www.w3.org/1999/xhtml', 'invalid:qualified:name'), /native-namespace-sentinel/);
});

test('XR fixture emits legacy select order and replaces source identity only when requested', async t => {
  const fixture = installFakeBrowser(t);
  const session = await navigator.xr.requestSession('immersive-vr', {});
  const old = session.inputSources.find(source => source.handedness === 'left');
  const events = [];
  for (const name of ['selectstart', 'select', 'selectend']) session.addEventListener(name, event => events.push([name, event.inputSource]));
  await fixture.mutate({ select: true, side: 'left' });
  assert.deepEqual(events.map(([name]) => name), ['selectstart', 'select', 'selectend']);
  assert.ok(events.every(([, source]) => source === old));
  let change;
  session.addEventListener('inputsourceschange', event => { change = event; });
  await fixture.mutate({ remove: ['left'], add: ['left'], frames: 0 });
  const replacement = session.inputSources.find(source => source.handedness === 'left');
  assert.notEqual(replacement, old);
  assert.deepEqual(change.removed, [old]);
  assert.deepEqual(change.added, [replacement]);
  assert.deepEqual(replacement.gamepad.axes, [0, 0, 0, 0]);
});

test('XR readback is opt-in and excludes private views before any rendering access', async t => {
  const fixture = installFakeBrowser(t);
  fixture.ui = { open: true, viewId: 'watch.source' };
  await assert.rejects(fixture.requestStereoCapture(), /not eligible/);
  fixture.ui = { open: true, viewId: 'watch.screening' };
  await assert.rejects(fixture.requestStereoCapture(), /not eligible/);
  fixture.ui = { open: false, viewId: 'home' };
  await assert.rejects(fixture.requestStereoCapture(), /not eligible/);
});

test('XR readback reads requested resolved eye targets after rendering and restores read state', async t => {
  for (const layerType of ['base', 'projection']) await t.test(layerType, async t => {
    const fixture = installFakeBrowser(t, { layerType });
    fixture.eyePoses[0] = { x: -.032, y: 1.65, z: 0, yaw: 0, up: [0, 1, 0] };
    fixture.eyePoses[320] = { x: .032, y: 1.65, z: 0, yaw: 0, up: [0, 1, 0] };
    const session = await navigator.xr.requestSession('immersive-vr', {});
    let reads = 0, viewport = [0, 0, 2, 2], resolved = false, textures = [];
    const captureFramebuffer = {}, originalReadFramebuffer = {};
    let readFramebuffer = originalReadFramebuffer, readBuffer = 7, deleted = 0;
    const gl = { VIEWPORT: 1, RGBA: 2, UNSIGNED_BYTE: 3, READ_FRAMEBUFFER_BINDING: 5, READ_BUFFER: 6,
      READ_FRAMEBUFFER: 8, COLOR_ATTACHMENT0: 9, BACK: 10, TEXTURE_2D: 11,
      getParameter: key => key === 1 ? viewport : key === 5 ? readFramebuffer : readBuffer,
      getError: () => 0, checkFramebufferStatus: () => 36053,
      createFramebuffer: () => captureFramebuffer, deleteFramebuffer(value) { assert.equal(value, captureFramebuffer); ++deleted; },
      createTexture() { const texture = {}; textures.push(texture); return texture; }, bindTexture() {}, texStorage2D() {},
      framebufferTexture2D(_target, _attachment, _type, value) { assert.equal(value, textures[0]); },
      bindFramebuffer(_target, value) { readFramebuffer = value; }, readBuffer(value) { readBuffer = value; },
      readPixels(_x, _y, _width, _height, _format, _type, pixels) {
        assert.equal(resolved, true, 'Pixels are read only after the render callback completes its resolve');
        assert.equal(readFramebuffer, layerType === 'projection' ? captureFramebuffer : null);
        assert.equal(readBuffer, layerType === 'projection' ? 9 : 10);
        ++reads; pixels.set([10, 50, 200, 255]);
      } };
    if (layerType === 'projection') {
      const binding = new window.XRWebGLBinding(session, gl);
      binding.createProjectionLayer({ scaleFactor: 1, colorFormat: 12, depthFormat: 13 });
    } else new window.XRWebGLLayer(session, gl, {});
    const canvas = document.createElement('canvas');
    const observation = { phase: 'draw', open: true, viewId: 'home', viewRevision: 1, worldRevision: 2,
      textureVersion: 3, uploadedVersion: 3, mainEyeDraws: [1, 0], panel: { matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -1, 1] },
      handheld: { frameId: 1, inputEpoch: 8, presentationEpoch: 9, fullOpacityEpoch: 9, fullOpacityEyeEpochs: [9, 9], opacity: .5, hitReady: false } };
    const draw = next => canvas.dispatchEvent(Object.assign(new Event('lumen-xr-menu-observation'), { detail: next }));
    draw(observation); assert.equal(reads, 0);
    const capture = fixture.requestStereoCapture();
    session.requestAnimationFrame(() => {
      draw(observation); draw(observation); assert.equal(reads, 0);
      viewport = [320, 0, 2, 2]; draw({ ...observation, mainEyeDraws: [1, 1] });
      assert.equal(reads, 0); resolved = true;
    });
    window.flushFakeFrame();
    const result = await capture;
    assert.equal(reads, 2); assert.equal(deleted, layerType === 'projection' ? 1 : 0);
    assert.equal(readFramebuffer, originalReadFramebuffer); assert.equal(readBuffer, 7);
    assert.deepEqual(result.eyes.map(eye => eye.viewport[0]), [0, 320]);
    assert.ok(result.eyes.every(eye => eye.textureVersion === 3 && eye.drawCount === 1 && eye.frame === result.frame));
    assert.ok(result.eyes.every(eye => eye.presentation.opacity === .5 && eye.presentation.presentationEpoch === 9 && eye.presentation.hitReady === false));
    assert.deepEqual(result.eyes.map(eye => eye.pose.x), [-.032, .032]);
    const stalePresentation = fixture.requestStereoCapture();
    draw({ ...observation, handheld: { ...observation.handheld, presentationEpoch: 10 } });
    await assert.rejects(stalePresentation, /presentation changed/); assert.equal(reads, 2);
    const stale = fixture.requestStereoCapture();
    draw({ ...observation, viewId: 'watch.source' });
    await assert.rejects(stale, /view changed/); assert.equal(reads, 2);
  });
});
