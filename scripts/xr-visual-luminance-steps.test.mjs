import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { STEP_CODES, linearStepInputs, classifyLuminanceRenderer, instrumentLuminanceAppBundle, installLuminanceSteps } from './xr-visual-luminance-steps.mjs';

test('renderer provenance distinguishes known software, explicit hardware vendors and unknown adapters', () => {
  const rows = [
    ['Google SwiftShader Device', 'software'], ['Mesa llvmpipe (LLVM 18)', 'software'], ['Mesa softpipe', 'software'],
    ['D3D11 WARP', 'software'], ['Microsoft Basic Render Driver', 'software'], ['Microsoft Basic Display Adapter', 'software'],
    ['Intel OpenSWR', 'software'], ['GDI Generic', 'software'], ['ANGLE (NVIDIA, WARP fallback)', 'software'],
    ['ANGLE (AMD, SwiftShader)', 'software'], ['Apple Software Renderer', 'software'], ['Adreno software rasterizer', 'software'],
    ['NVIDIA GeForce RTX', 'hardware'], ['AMD Radeon RX', 'hardware'], ['ATI Technologies', 'hardware'],
    ['Intel(R) Iris Xe', 'hardware'], ['Apple M2', 'hardware'], ['Qualcomm Adreno 740', 'hardware'],
    ['ARM Mali-G78', 'hardware'], ['Imagination PowerVR', 'hardware'],
    ['ANGLE (Unknown adapter)', 'unknown'], ['Microsoft D3D11 adapter', 'unknown'], ['Chromium WebGL', 'unknown'],
    ['compatibility renderer', 'unknown'], ['AMDness virtual adapter', 'unknown'], ['', 'unknown'], [null, 'unknown'], [undefined, 'unknown'],
  ];
  for (const [renderer, expected] of rows) {
    const actual = classifyLuminanceRenderer(renderer); assert.equal(actual, expected);
    if (expected === 'unknown') for (const requested of ['software', 'hardware']) assert.equal(actual === requested, false);
  }
});

test('linear inputs use independently specified sRGB reference anchors and literal output codes', () => {
  assert.equal(STEP_CODES.length, 33); assert.equal(STEP_CODES[0], 0); assert.equal(STEP_CODES[32], 32);
  const values = linearStepInputs();
  // IEC sRGB reference values, not the renderer's approximate OETF or its inverse.
  for (const [code, expected] of [[0, 0], [1, .0003035269835488375], [10, .003035269835488375],
    [11, .003346535763899161], [16, .005181516702338386], [32, .014443843596092545]]) assert.ok(Math.abs(values[code] - expected) < 1e-14);
  assert.ok(values.every((value, i) => Number.isFinite(value) && (i === 0 || value > values[i - 1])));
  assert.ok(values[10] < .0031308 && values[11] > .0031308, 'the steps straddle the OETF linear/nonlinear boundary');
});

test('native attachment rejects unavailable, inactive and synthetic sessions before touching GL', () => {
  const window = {}, context = { window };
  runInNewContext(`(${installLuminanceSteps.toString()})({})`, context);
  const api = window.xrLuminanceSteps;
  assert.throws(() => api.captureRegisteredNative(), /REGISTERED_DIAGNOSTIC_APP_REQUIRED/);
  const session = {}, renderer = { xr: { isPresenting: false, getSession: () => session },
    getContext() { assert.fail('rejected attachment must not touch GL'); } };
  assert.equal(api.registerApp({ renderer, immersiveMirror: { copy() {} } }), true);
  assert.throws(() => api.captureRegisteredNative(), /ACTIVE_SESSION_REFERENCE_REQUIRED/);
  renderer.xr.isPresenting = true;
  assert.throws(() => api.captureRegisteredNative(), /REAL_NATIVE_SESSION_REQUIRED/);
  window.xrFixture = {};
  assert.throws(() => api.captureRegisteredNative(), /REAL_NATIVE_SESSION_REQUIRED/);
});

test('existing App hook is explicit and session attachment has no session-start mechanism', async () => {
  assert.equal(instrumentLuminanceAppBundle('a;this.world.prepareRender?.(r,c);b'), 'a;window.xrLuminanceSteps?.registerApp(this),this.world.prepareRender?.(r,c);b');
  assert.throws(() => instrumentLuminanceAppBundle('missing'));
  const installer = installLuminanceSteps.toString();
  assert.ok(!installer.includes('requestSession('));
  assert.ok(installer.includes('session instanceof XRSession') && installer.includes('window.xrFixture'));
  assert.ok(installer.includes('frame.session !== session'));
  assert.ok(!installer.includes('getFramebufferAttachmentParameter'));
  assert.ok(installer.includes('row + 1, x, row, x + width, row + 1'), 'MSAA resolve uses identical bounds');
  const source = await readFile(new URL('./xr-visual-luminance-steps.mjs', import.meta.url), 'utf8');
  assert.ok(source.includes('WEBXR_OPAQUE_ATTACHMENT_INSPECTION_FORBIDDEN'));
  assert.ok(installer.includes("finish('MATCHING_XR_CALLBACK_TIMEOUT'), 5_000"));
});
