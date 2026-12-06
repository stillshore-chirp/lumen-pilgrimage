import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FloatType, HalfFloatType, LinearFilter, RepeatWrapping, Texture } from 'three';
import { SceneTexturePreparation } from '../src/coast/SceneTexturePreparation.ts';
import { dataTexture, imageTexture, StaticBitmap, texturePreparationFixture } from './scene-texture-preparation-fixtures.mjs';

function fixture(t, candidates, options) {
  const f = texturePreparationFixture(t);
  f.preparation = new SceneTexturePreparation(f.renderer, candidates, options);
  t.after(() => f.preparation.dispose()); return f;
}
function finish(f) { for (let i = 0; i < 100 && f.preparation.pending; ++i) f.preparation.advance(); return f.preparation.state; }

test('constructor does not upload; unique actual textures advance one at a time with measured indivisible time', async t => {
  const a = dataTexture(), b = dataTexture(), f = fixture(t, [a, a, b]);
  assert.equal(f.probe.calls.length, 0); assert.equal(f.preparation.coverage.unique, 2);
  f.probe.uploadMs = 11; const waiting = f.preparation.whenSettled();
  f.preparation.advance(); assert.deepEqual(f.probe.calls, [a]); assert.equal(f.preparation.state, 'pending');
  f.preparation.advance(); assert.equal(await waiting, 'ready'); assert.deepEqual(f.probe.calls, [a, b]);
  assert.deepEqual(f.preparation.timings, { uploadMaxMs: 11, uploadTotalMs: 22, attempts: 2 });
  assert.equal(f.preparation.coverage.actualVRAMMeasured, false); assert.equal(f.preparation.coverage.prepared, 2);
});

test('dynamic, render-target, XR and unsupported texture families never reach initTexture', t => {
  const flags = ['isVideoTexture', 'isRenderTargetTexture', 'isExternalTexture', 'isXRTexture', 'isCubeTexture',
    'isDataArrayTexture', 'isData3DTexture', 'isCompressedTexture', 'isCompressedArrayTexture', 'isCanvasTexture', 'isDepthTexture', 'isFramebufferTexture'];
  const textures = flags.map(flag => Object.assign(dataTexture(), { [flag]: true }));
  const callback = dataTexture(); callback.onUpdate = () => assert.fail('Dynamic update callback must not run');
  const dynamic = dataTexture(); dynamic.userData.dynamic = true;
  const f = fixture(t, [...textures, callback, dynamic]);
  assert.equal(f.preparation.state, 'ready'); assert.equal(f.preparation.coverage.excluded, flags.length + 2);
  f.preparation.advance(); assert.deepEqual(f.probe.calls, []);
});

test('unready images/data and zero versions settle partial without waiting or mutating needsUpdate', async t => {
  const f = texturePreparationFixture(t), image = imageTexture(), empty = dataTexture(), source = dataTexture(), clean = new Texture();
  image.image.complete = false; empty.image.data = null; source.source.dataReady = false;
  const versions = [image, empty, source, clean].map(texture => [texture.version, texture.source.version]);
  const preparation = new SceneTexturePreparation(f.renderer, [image, empty, source, clean]); t.after(() => preparation.dispose());
  assert.equal(await preparation.whenSettled(), 'partial'); assert.equal(preparation.coverage.deferred, 4);
  image.image.complete = true; preparation.advance(); assert.equal(preparation.state, 'partial');
  assert.deepEqual([image, empty, source, clean].map(texture => [texture.version, texture.source.version]), versions);
  assert.deepEqual(f.probe.calls, []);
});

test('ready HTML images and ImageBitmaps are eligible while unknown/canvas-like images remain deferred', t => {
  const f = texturePreparationFixture(t), image = imageTexture(), bitmap = new Texture(new StaticBitmap()), unknown = new Texture({ width: 4, height: 4 });
  bitmap.needsUpdate = unknown.needsUpdate = true;
  f.preparation = new SceneTexturePreparation(f.renderer, [image, bitmap, unknown]); t.after(() => f.preparation.dispose());
  assert.equal(finish(f), 'partial'); assert.deepEqual(f.probe.calls, [image, bitmap]); assert.equal(f.preparation.coverage.deferred, 1);
});

test('estimated cap includes exact mip extents and type bytes and skips rather than silently overallocating', t => {
  const f = texturePreparationFixture(t), image = imageTexture(4, 4), half = dataTexture(2, 2, HalfFloatType, Uint16Array), extra = dataTexture(1, 1);
  half.generateMipmaps = false;
  f.preparation = new SceneTexturePreparation(f.renderer, [image, half, extra], { byteBudget: 116 }); t.after(() => f.preparation.dispose());
  assert.equal(f.preparation.coverage.estimatedBytes, 116); assert.equal(f.preparation.coverage.budgetSkipped, 1);
  assert.equal(finish(f), 'partial'); assert.deepEqual(f.probe.calls, [image, half]);
  assert.equal(f.preparation.coverage.byteBudget, 116);
});

test('explicit data mipmaps and float pixels are counted without rewriting their parameters', t => {
  const texture = dataTexture(2, 2, FloatType, Float32Array); texture.generateMipmaps = false;
  texture.mipmaps = [{ width: 2, height: 2, data: new Float32Array(16) }, { width: 1, height: 1, data: new Float32Array(4) }];
  const f = fixture(t, [texture]); assert.equal(f.preparation.coverage.estimatedBytes, 80);
  assert.equal(finish(f), 'ready'); assert.equal(texture.type, FloatType); assert.equal(texture.mipmaps.length, 2);
});

test('same-source textures with distinct samplers remain distinct candidates and preserve versions', t => {
  const a = dataTexture(), b = a.clone(); b.wrapS = RepeatWrapping; b.minFilter = LinearFilter; b.needsUpdate = true;
  const f = fixture(t, [a, b, a]), versions = [a.version, b.version, a.source.version];
  assert.equal(a.source, b.source); assert.equal(finish(f), 'ready'); assert.deepEqual(f.probe.calls, [a, b]);
  assert.deepEqual([a.version, b.version, a.source.version], versions); assert.notEqual(a.wrapS, b.wrapS);
});

test('changed queued versions are skipped, and a ready snapshot immediately reports later invalidation', t => {
  const a = dataTexture(), b = dataTexture(), f = fixture(t, [a, b]);
  f.preparation.advance(); b.needsUpdate = true; assert.equal(finish(f), 'partial'); assert.deepEqual(f.probe.calls, [a]);
  assert.equal(f.preparation.coverage.invalidated, 1);
  const g = fixture(t, [dataTexture()]); g.preparation.advance(); assert.equal(g.preparation.state, 'ready');
  g.probe.calls[0].needsUpdate = true; assert.equal(g.preparation.state, 'partial'); assert.equal(g.preparation.coverage.invalidated, 1);
});

for (const nullBinding of [false, true]) for (const throws of [false, true]) {
  test(`upload finally restores active unit, slot0 binding, UNPACK and cache (null=${nullBinding},throw=${throws})`, t => {
    const f = fixture(t, [dataTexture()]); if (nullBinding) f.nullBinding();
    const before = f.snapshot(); f.probe.throws = throws; f.preparation.advance();
    assert.deepEqual(f.snapshot(), before); assert.equal(f.cacheConsistent(), true);
    assert.equal(f.preparation.state, throws ? 'failed' : 'ready');
    assert.equal(f.preparation.failure, throws ? 'upload-or-state' : undefined);
  });
}

for (const boundary of ['abort-before', 'abort-waiting', 'sessionend', 'contextloss', 'dispose']) {
  test(`${boundary} settles immediately, never disposes borrowed textures and has no later uploads`, async t => {
    const controller = new AbortController(), texture = dataTexture(); let disposals = 0;
    texture.addEventListener('dispose', () => disposals++);
    if (boundary === 'abort-before') controller.abort();
    const f = fixture(t, [texture], { signal: controller.signal }), waiting = f.preparation.whenSettled();
    if (boundary === 'abort-waiting') controller.abort();
    if (boundary === 'sessionend') f.renderer.xr.dispatchEvent({ type: 'sessionend' });
    if (boundary === 'contextloss') { f.probe.lost = true; f.renderer.domElement.dispatchEvent(new Event('webglcontextlost')); }
    if (boundary === 'dispose') f.preparation.dispose();
    assert.equal(await waiting, boundary === 'contextloss' ? 'failed' : boundary === 'dispose' ? 'disposed' : 'cancelled');
    f.preparation.advance(); assert.equal(f.probe.calls.length, 0); assert.equal(disposals, 0);
  });
}

test('synchronous cancellation inside an upload still restores state and cannot publish readiness', async t => {
  const controller = new AbortController(), f = fixture(t, [dataTexture()], { signal: controller.signal }), before = f.snapshot();
  f.probe.hook = () => controller.abort(); const waiting = f.preparation.whenSettled(); f.preparation.advance();
  assert.equal(await waiting, 'cancelled'); assert.deepEqual(f.snapshot(), before); assert.equal(f.preparation.coverage.prepared, 0);
});

test('context loss inside upload settles without restoring deleted handles', t => {
  const f = fixture(t, [dataTexture()]); f.probe.hook = () => { f.probe.lost = true; f.renderer.domElement.dispatchEvent(new Event('webglcontextlost')); };
  f.preparation.advance(); assert.equal(f.preparation.state, 'failed'); assert.equal(f.probe.restoredCallsAfterLoss, 0);
});

test('nonzero inherited UNPACK strides are zero during upload and restored through the state cache', t => {
  const f = fixture(t, [dataTexture()]), before = f.snapshot(); f.preparation.advance();
  const entry = f.probe.entryUnpack[0];
  for (const parameter of [f.gl.UNPACK_ROW_LENGTH, f.gl.UNPACK_IMAGE_HEIGHT, f.gl.UNPACK_SKIP_PIXELS, f.gl.UNPACK_SKIP_ROWS, f.gl.UNPACK_SKIP_IMAGES]) {
    assert.equal(entry.get(parameter), 0, 'Contiguous data uses canonical WebGL2 source strides');
  }
  assert.deepEqual(f.snapshot(), before); assert.equal(f.cacheConsistent(), true);
});
