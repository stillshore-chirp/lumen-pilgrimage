import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4 } from 'three';
import { installSimulatedXR } from './simulated-xr.mjs';

function installFakeBrowser(t, options) {
  class Matrix {
    constructor(value = new Matrix4()) { this.value = value; }
    translate(x, y, z) { return new Matrix(this.value.clone().multiply(new Matrix4().makeTranslation(x, y, z))); }
    rotate(x, y, z) {
      const rad = Math.PI / 180;
      return new Matrix(this.value.clone().multiply(new Matrix4().makeRotationZ(z * rad))
        .multiply(new Matrix4().makeRotationY(y * rad)).multiply(new Matrix4().makeRotationX(x * rad)));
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
    setAttribute() {}
    getContext() { return new Context2D(); }
    toDataURL() { return 'data:image/png;base64,CPU_PLACEHOLDER'; }
  }
  const callbacks = [];
  const values = {
    window: { requestAnimationFrame(callback) { callbacks.push(callback); return callbacks.length; }, cancelAnimationFrame() {},
      flushFakeFrame() { callbacks.shift()(0); } },
    document: { createElement: () => new Canvas() }, navigator: { userActivation: { isActive: true } },
    DOMMatrix: Matrix, CanvasRenderingContext2D: Context2D, WebGL2RenderingContext: GL,
  };
  for (const [name, value] of Object.entries(values)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name]);
  }
  installSimulatedXR(options);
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
      textureVersion: 3, uploadedVersion: 3, mainEyeDraws: [1, 0] };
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
    assert.deepEqual(result.eyes.map(eye => eye.pose.x), [-.032, .032]);
    const stale = fixture.requestStereoCapture();
    draw({ ...observation, viewId: 'watch.source' });
    await assert.rejects(stale, /view changed/); assert.equal(reads, 2);
  });
});
