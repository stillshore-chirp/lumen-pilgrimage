import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
const { ImmersiveMirror, fitImmersiveMirror } = await import('../src/xr/ImmersiveMirror.ts');

// A stateful GL boundary, including FBO-owned buffer selectors and texture-unit-owned bindings.
// Pixel fidelity/MSAA legality is independently exercised by the real WebGL browser gate.
function setup(kind = 'projection') {
  const names = ['READ_FRAMEBUFFER', 'DRAW_FRAMEBUFFER', 'READ_FRAMEBUFFER_BINDING', 'DRAW_FRAMEBUFFER_BINDING',
    'READ_BUFFER', 'DRAW_BUFFER0', 'VIEWPORT', 'CURRENT_PROGRAM', 'VERTEX_ARRAY_BINDING', 'ACTIVE_TEXTURE',
    'COLOR_WRITEMASK', 'COLOR_CLEAR_VALUE', 'TEXTURE_BINDING_2D', 'SAMPLER_BINDING', 'MAX_TEXTURE_SIZE',
    'SCISSOR_TEST', 'BLEND', 'DEPTH_TEST', 'STENCIL_TEST', 'CULL_FACE', 'RASTERIZER_DISCARD', 'DITHER',
    'SAMPLE_ALPHA_TO_COVERAGE', 'SAMPLE_COVERAGE', 'TEXTURE0', 'TEXTURE_2D', 'BACK', 'COLOR_ATTACHMENT0',
    'COLOR_BUFFER_BIT', 'NEAREST', 'TRIANGLES', 'VERTEX_SHADER', 'FRAGMENT_SHADER', 'COMPILE_STATUS',
    'LINK_STATUS', 'RGBA8', 'TEXTURE_MIN_FILTER', 'TEXTURE_MAG_FILTER', 'FRAMEBUFFER_COMPLETE'];
  const gl = Object.fromEntries(names.map(name => [name, name]));
  const originalRead = { id: 'original-read' }, originalDraw = { id: 'original-draw' };
  const opaque = { id: 'opaque-base', opaque: true };
  let read = originalRead, draw = originalDraw, active = 'TEXTURE7';
  let viewport = [13, 17, 79, 83], program = { id: 'original-program' }, vao = { id: 'original-vao' };
  let mask = [false, true, false, true], clear = [.25, .5, .75, .875], next = 0;
  const enabled = new Set([gl.BLEND, gl.CULL_FACE, gl.SCISSOR_TEST, gl.DITHER, gl.SAMPLE_COVERAGE]);
  const textureUnits = new Map([[gl.TEXTURE0, { id: 'unit0-texture' }], [active, { id: 'unit7-texture' }]]);
  const samplers = new Map([[gl.TEXTURE0, { id: 'unit0-sampler' }]]);
  const selectors = new Map([[originalRead, 'original-read-selector'], [opaque, 'opaque-selector'], [null, 'NONE']]);
  const attachments = new Map(), live = new Set(), calls = [];
  const object = type => { const value = { id: `${type}-${++next}`, type }; live.add(value); return value; };
  const release = value => live.delete(value);
  Object.assign(gl, {
    drawingBufferWidth: 1600, drawingBufferHeight: 1000,
    isContextLost: () => gl.lost === true,
    getParameter(name) {
      switch (name) {
        case gl.READ_FRAMEBUFFER_BINDING: return read;
        case gl.DRAW_FRAMEBUFFER_BINDING: return draw;
        case gl.READ_BUFFER: return selectors.get(read) ?? gl.COLOR_ATTACHMENT0;
        case gl.DRAW_BUFFER0: return selectors.get(draw) ?? gl.COLOR_ATTACHMENT0;
        case gl.VIEWPORT: return viewport.slice();
        case gl.CURRENT_PROGRAM: return program;
        case gl.VERTEX_ARRAY_BINDING: return vao;
        case gl.ACTIVE_TEXTURE: return active;
        case gl.COLOR_WRITEMASK: return mask.slice();
        case gl.COLOR_CLEAR_VALUE: return clear.slice();
        case gl.TEXTURE_BINDING_2D: return textureUnits.get(active) ?? null;
        case gl.SAMPLER_BINDING: return samplers.get(active) ?? null;
        case gl.MAX_TEXTURE_SIZE: return 16384;
        default: throw new Error('Unexpected state query');
      }
    },
    isEnabled: value => enabled.has(value), enable: value => enabled.add(value), disable: value => enabled.delete(value),
    activeTexture: value => { active = value; }, bindTexture: (_target, value) => textureUnits.set(active, value),
    bindSampler: (_unit, value) => samplers.set(gl.TEXTURE0, value),
    bindFramebuffer(target, value) { if (target === gl.READ_FRAMEBUFFER) read = value; else draw = value; },
    readBuffer: value => selectors.set(read, value), drawBuffers: values => selectors.set(draw, values[0]),
    viewport: (...value) => { viewport = value; }, useProgram: value => { program = value; },
    bindVertexArray: value => { vao = value; }, colorMask: (...value) => { mask = value; },
    clearColor: (...value) => { clear = value; }, clear: () => calls.push({ operation: 'clear', draw }),
    createProgram: () => object('program'), createVertexArray: () => object('vao'), createTexture: () => object('texture'),
    createFramebuffer: () => object('framebuffer'), createShader: () => object('shader'),
    deleteProgram: release, deleteVertexArray: release, deleteTexture: release, deleteFramebuffer: release, deleteShader: release,
    shaderSource() {}, compileShader() {}, attachShader() {}, linkProgram() {}, uniform1i() {}, texParameteri() {},
    uniform4i: (location, ...rectangle) => calls.push({ operation: location.name, rectangle }),
    getShaderParameter: () => true, getProgramParameter: () => true, getUniformLocation: (_program, name) => ({ name }),
    texStorage2D: (_target, _levels, _format, width, height) => calls.push({ operation: 'allocate', width, height }),
    framebufferTexture2D(target, _attachment, _textureType, texture) {
      const framebuffer = target === gl.READ_FRAMEBUFFER ? read : draw;
      assert.ok(framebuffer && !framebuffer.opaque, 'opaque attachments must never be inspected or modified');
      attachments.set(framebuffer, texture); calls.push({ operation: 'attach', framebuffer, texture });
    },
    isFramebuffer: value => value === opaque ? !gl.invalidBase : live.has(value),
    checkFramebufferStatus: target => target === gl.READ_FRAMEBUFFER && gl.incompleteSource ? 'INCOMPLETE' : gl.FRAMEBUFFER_COMPLETE,
    blitFramebuffer(...rectangle) {
      assert.deepEqual(rectangle.slice(0, 4), rectangle.slice(4, 8), 'MSAA resolve requires identical bounds, not only equal dimensions');
      assert.notEqual(draw, null, 'resolve must target a single-sample intermediate, not the antialiased canvas');
      calls.push({ operation: 'blit', read, draw, rectangle, sourceTexture: attachments.get(read) });
    },
    drawArrays() { calls.push({ operation: 'draw', draw }); if (gl.throwDraw) throw new Error('Injected copy failure'); },
    getError() { throw new Error('No per-frame error polling'); }, readPixels() { throw new Error('No CPU pixel readback'); },
  });
  const canvas = Object.assign(new EventTarget(), { clientWidth: 1280, clientHeight: 720 });
  const session = {}, left = { eye: 'left' }, right = { eye: 'right' };
  const rectangle = { x: 23, y: 31, width: 800, height: 1000 };
  const layer = kind === 'base' ? { framebuffer: opaque, getViewport: view => { assert.equal(view, left); return rectangle; } }
    : { textureArrayLength: 1 };
  const binding = { getViewSubImage(_layer, view) {
    assert.equal(view, left); return { colorTexture: frame.texture, imageIndex: 0, viewport: rectangle };
  } };
  const xr = Object.assign(new EventTarget(), { enabled: true, isPresenting: true, getSession: () => session,
    getReferenceSpace: () => ({}), getBaseLayer: () => layer, getBinding: () => binding });
  const renderer = { xr, domElement: canvas, getContext: () => gl,
    render() { throw new Error('Mirror must not render the scene'); }, setRenderTarget() { throw new Error('Public Three state must remain untouched'); } };
  const frame = { session, texture: { id: 'current-eye-1' }, getViewerPose: () => ({ views: [right, left] }) };
  const snapshot = () => ({ read, draw, viewport, program, vao, active, mask, clear, enabled: [...enabled].sort(),
    unit0: textureUnits.get(gl.TEXTURE0), unit7: textureUnits.get('TEXTURE7'), sampler0: samplers.get(gl.TEXTURE0),
    originalReadSelector: selectors.get(originalRead), opaqueReadSelector: selectors.get(opaque), defaultDrawSelector: selectors.get(null) });
  return { gl, xr, canvas, renderer, frame, layer, rectangle, calls, live, attachments, snapshot };
}

test('eye image preserves displayed aspect when XR drawing buffer differs from CSS aspect', () => {
  assert.deepEqual(fitImmersiveMirror(800, 1000, 1600, 1000, 1280, 720), [440, 0, 720, 1000]);
  assert.deepEqual(fitImmersiveMirror(1600, 900, 1600, 1000, 600, 1000), [0, 331, 1600, 338]);
  for (const [eyeW, eyeH, bufferW, bufferH, cssW, cssH] of [[800, 1000, 4013, 2079, 1279, 719], [1200, 900, 640, 960, 360, 640]]) {
    const [x, y, width, height] = fitImmersiveMirror(eyeW, eyeH, bufferW, bufferH, cssW, cssH);
    assert.ok(x >= 0 && y >= 0 && x + width <= bufferW && y + height <= bufferH);
    assert.ok(Math.abs(width / bufferW * cssW / (height / bufferH * cssH) - eyeW / eyeH) < .005);
  }
  for (const value of [0, -1, Infinity, NaN]) assert.equal(fitImmersiveMirror(value, 1, 1, 1, 1, 1), null);
});

for (const kind of ['base', 'projection']) test(`${kind} uses current LEFT source, equal-size intermediate and restores hostile caller state`, () => {
  const f = setup(kind), before = f.snapshot(), mirror = new ImmersiveMirror(f.renderer);
  assert.equal(mirror.copy(f.frame), true); assert.equal(mirror.state, 'active');
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.calls.filter(call => call.operation === 'blit').length, 1);
  assert.equal(f.calls.filter(call => call.operation === 'draw').length, 1);
  assert.equal(f.calls.find(call => call.operation === 'draw').draw, null);
  assert.deepEqual(f.calls.find(call => call.operation === 'blit').rectangle.slice(0, 8), [23, 31, 823, 1031, 23, 31, 823, 1031]);
  assert.deepEqual(f.calls.find(call => call.operation === 'allocate'), { operation: 'allocate', width: 823, height: 1031 });
  assert.deepEqual(f.calls.find(call => call.operation === 'eyeRectangle').rectangle, [23, 31, 800, 1000]);
  assert.deepEqual(f.calls.find(call => call.operation === 'displayRectangle').rectangle, [440, 0, 720, 1000]);
  if (kind === 'projection') {
    assert.equal(f.calls.find(call => call.operation === 'blit').sourceTexture, f.frame.texture);
    f.frame.texture = { id: 'current-eye-2' }; mirror.copy(f.frame);
    assert.equal(f.calls.filter(call => call.operation === 'blit').at(-1).sourceTexture, f.frame.texture);
    assert.equal(f.attachments.get(f.calls.find(call => call.operation === 'blit').read), null, 'runtime texture detached before return');
    assert.equal(f.calls.filter(call => call.operation === 'allocate').length, 1, 'same dimensions reuse owned image');
  }
  mirror.dispose(); mirror.dispose(); assert.equal(f.live.size, 0);
});

test('copy failure restores state and detaches runtime texture; only a new session retries', t => {
  t.mock.method(console, 'warn', () => {});
  const f = setup(), before = f.snapshot(), mirror = new ImmersiveMirror(f.renderer);
  f.gl.throwDraw = true;
  assert.equal(mirror.copy(f.frame), false); assert.equal(mirror.state, 'unavailable');
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.attachments.get(f.calls.find(call => call.operation === 'blit').read), null);
  assert.equal(mirror.copy(f.frame), false); assert.equal(console.warn.mock.calls.length, 1);
  f.gl.throwDraw = false; f.xr.dispatchEvent(new Event('sessionend'));
  assert.equal(mirror.state, 'idle'); assert.equal(f.live.size, 0);
  assert.equal(mirror.copy(f.frame), true); mirror.dispose(); assert.equal(f.live.size, 0);
});

test('disabled, stale session and missing pose do no GL work; resize, context recovery and disposal release ownership', () => {
  const f = setup(), mirror = new ImmersiveMirror(f.renderer);
  f.xr.enabled = false; assert.equal(mirror.copy(f.frame), false); f.xr.enabled = true;
  assert.equal(mirror.copy({ ...f.frame, session: {} }), false);
  assert.equal(mirror.copy({ ...f.frame, getViewerPose: () => null }), false); assert.equal(f.calls.length, 0);
  assert.equal(mirror.copy(f.frame), true); const firstResources = new Set(f.live);
  f.rectangle.width = 900; mirror.copy(f.frame);
  for (const value of firstResources) assert.ok(!f.live.has(value));
  assert.equal(f.live.size, 5);
  f.gl.lost = true; f.canvas.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(f.live.size, 0); assert.equal(mirror.copy(f.frame), false);
  f.gl.lost = false; f.canvas.dispatchEvent(new Event('webglcontextrestored'));
  assert.equal(mirror.copy(f.frame), true);
  mirror.dispose(); assert.equal(f.live.size, 0); assert.equal(mirror.copy(f.frame), false);
});

test('oversized runtime eyes are rejected without silently shrinking the MSAA resolve', t => {
  t.mock.method(console, 'warn', () => {});
  const f = setup(), mirror = new ImmersiveMirror(f.renderer);
  f.rectangle.width = f.rectangle.height = 8192;
  assert.equal(mirror.copy(f.frame), false); assert.equal(mirror.state, 'unavailable');
  assert.equal(f.live.size, 0); assert.equal(f.calls.length, 0); mirror.dispose();
});

test('64 MiB cap includes viewport-origin padding even when the eye rectangle itself fits', t => {
  t.mock.method(console, 'warn', () => {});
  const f = setup(), mirror = new ImmersiveMirror(f.renderer);
  Object.assign(f.rectangle, { x: 4096, y: 1, width: 4096, height: 4096 });
  assert.equal(mirror.copy(f.frame), false); assert.equal(mirror.state, 'unavailable');
  assert.equal(f.live.size, 0); assert.equal(f.calls.length, 0); mirror.dispose();
});

for (const kind of ['base', 'projection']) test(`${kind} incomplete source fails without copying stale pixels and restores state`, t => {
  t.mock.method(console, 'warn', () => {});
  const f = setup(kind), before = f.snapshot(), mirror = new ImmersiveMirror(f.renderer);
  assert.equal(mirror.copy(f.frame), true);
  f.calls.length = 0; f.gl.incompleteSource = true;
  assert.equal(mirror.copy(f.frame), false); assert.equal(mirror.state, 'unavailable');
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.calls.filter(call => ['blit', 'draw', 'clear'].includes(call.operation)).length, 0);
  if (kind === 'projection') assert.ok(f.calls.filter(call => call.operation === 'attach').at(-1).texture === null);
  mirror.dispose(); assert.equal(f.live.size, 0);
});

test('invalid base framebuffer handle is rejected before binding and does not become active', t => {
  t.mock.method(console, 'warn', () => {});
  const f = setup('base'), before = f.snapshot(), mirror = new ImmersiveMirror(f.renderer);
  f.gl.invalidBase = true;
  assert.equal(mirror.copy(f.frame), false); assert.equal(mirror.state, 'unavailable');
  assert.deepEqual(f.snapshot(), before);
  assert.equal(f.calls.filter(call => ['blit', 'draw', 'clear'].includes(call.operation)).length, 0);
  mirror.dispose(); assert.equal(f.live.size, 0);
});
