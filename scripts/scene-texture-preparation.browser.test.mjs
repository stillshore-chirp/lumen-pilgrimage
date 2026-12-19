import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { createServer } from 'vite';

const evidence = resolve(process.env.TEXTURE_PREPARATION_ARTIFACT_DIR
  || 'node_modules/.cache/lumen-local-setup/vr-usability/scene-texture-preparation-browser');
let browser, server, origin;
before(async () => {
  await mkdir(evidence, { recursive: true });
  server = await createServer({ configFile: false, logLevel: 'silent', appType: 'custom',
    cacheDir: join(evidence, '.vite'), optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'texture-preparation-direct-fixture',
      resolveId(id) { if (id === '/__texture-preparation.js') return '\0texture-preparation-direct-fixture'; },
      load(id) { if (id === '\0texture-preparation-direct-fixture') return "export * from 'three'; export { SceneTexturePreparation } from '/src/coast/SceneTexturePreparation.ts';"; },
    }] });
  server.middlewares.use('/__texture-preparation.html', (_request, response) => {
    response.setHeader('Content-Type', 'text/html');
    response.end('<!doctype html><title>Static texture preparation fixture</title><link rel="icon" href="data:,">');
  });
  await server.listen(); origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', args: [
    ...(process.env.XR_BROWSER_GPU === 'native' ? ['--enable-gpu'] : ['--enable-unsafe-swiftshader']),
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ] });
});
after(async () => { try { await browser?.close(); } finally { await server?.close(); } });

for (const nullBinding of [false, true]) test(`real Three static texture preupload preserves pixels and cache with slot0 ${nullBinding ? 'null' : 'bound'}`, { timeout: 45_000 }, async () => {
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('console', message => { if (message.type() === 'error') errors.push('CONSOLE_ERROR'); });
  try {
    await page.goto(`${origin}/__texture-preparation.html`);
    const result = await page.evaluate(async nullBinding => {
      const T = await import('/__texture-preparation.js');
      const tick = () => new Promise(resolve => requestAnimationFrame(resolve));
      const encode = bytes => btoa(String.fromCharCode(...bytes));
      const data = new Uint8Array([255, 32, 16, 255, 16, 255, 32, 255, 32, 16, 255, 255, 240, 210, 64, 255]);
      const a = new T.DataTexture(data, 2, 2); a.needsUpdate = true;
      const b = a.clone(); b.wrapS = T.RepeatWrapping; b.repeat.set(2, 1); b.needsUpdate = true;
      const half = new T.DataTexture(new Uint16Array(Array.from({ length: 16 }, (_, i) => T.DataUtils.toHalfFloat(i % 4 === 3 ? 1 : .15 + (i % 3) * .3))), 2, 2, T.RGBAFormat, T.HalfFloatType); half.needsUpdate = true;
      const floating = new T.DataTexture(new Float32Array([.8, .2, .1, 1, .1, .7, .3, 1, .2, .3, .9, 1, .6, .6, .2, 1]), 2, 2, T.RGBAFormat, T.FloatType); floating.needsUpdate = true;
      const canvas = document.createElement('canvas'); canvas.width = canvas.height = 8;
      const paint = canvas.getContext('2d'); paint.fillStyle = '#c03070'; paint.fillRect(0, 0, 8, 8); paint.fillStyle = '#30b070'; paint.fillRect(4, 0, 4, 8);
      const image = new Image(); image.src = canvas.toDataURL('image/png'); await image.decode();
      const picture = new T.Texture(image); picture.colorSpace = T.SRGBColorSpace; picture.needsUpdate = true;
      const bitmapImage = await createImageBitmap(canvas), bitmap = new T.Texture(bitmapImage); bitmap.needsUpdate = true;
      const textures = [a, b, half, floating, picture, bitmap];
      const ignoredCanvas = new T.CanvasTexture(canvas), ignoredVideo = new T.Texture(); ignoredVideo.isVideoTexture = true;
      const ignoredTarget = new T.WebGLRenderTarget(1, 1);
      const candidates = [...textures, ignoredCanvas, ignoredVideo, ignoredTarget.texture, a];
      const versions = textures.map(texture => [texture.version, texture.source.version]);
      const scene = new T.Scene(), geometry = new T.PlaneGeometry(.61, .8);
      textures.forEach((map, index) => {
        const mesh = new T.Mesh(geometry, new T.MeshBasicMaterial({ map, toneMapped: false }));
        mesh.position.set((index % 3 - 1) * .67, index < 3 ? .5 : -.5, 0); scene.add(mesh);
      });
      const camera = new T.OrthographicCamera(-1, 1, 1, -1, .1, 10); camera.position.z = 2;
      const oldMap = new T.DataTexture(new Uint8Array([19, 127, 53, 255]), 1, 1); oldMap.needsUpdate = true;
      const oldMaterial = new T.MeshBasicMaterial({ map: oldMap, toneMapped: false });
      const oldScene = new T.Scene(); oldScene.add(new T.Mesh(new T.PlaneGeometry(2, 2), oldMaterial));
      function run(warm) {
        const renderer = new T.WebGLRenderer({ antialias: false, preserveDrawingBuffer: true });
        renderer.setPixelRatio(1); renderer.setSize(48, 48); renderer.outputColorSpace = T.LinearSRGBColorSpace;
        renderer.toneMapping = T.NoToneMapping; document.body.append(renderer.domElement);
        const gl = renderer.getContext(), state = renderer.state;
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        const rendererText = String(debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
        const rendererClass = /swiftshader|llvmpipe|softpipe|software|warp|microsoft basic/i.test(rendererText) ? 'software'
          : /nvidia|radeon|\bamd\b|intel|apple|adreno|mali/i.test(rendererText) ? 'hardware' : 'unknown';
        let uploads = 0, oldFrames = 0, preparation, restored = true;
        const nativeSub = gl.texSubImage2D, nativeImage = gl.texImage2D;
        gl.texSubImage2D = function (...args) { uploads++; return nativeSub.apply(this, args); };
        gl.texImage2D = function (...args) { uploads++; return nativeImage.apply(this, args); };
        const sentinel0 = gl.createTexture(), sentinel3 = gl.createTexture(), ordinals = new WeakMap(); let serial = 0;
        const ordinal = value => { if (!value) return 0; if (!ordinals.has(value)) ordinals.set(value, ++serial); return ordinals.get(value); };
        const unpack = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL,
          gl.UNPACK_ALIGNMENT, gl.UNPACK_ROW_LENGTH, gl.UNPACK_IMAGE_HEIGHT, gl.UNPACK_SKIP_PIXELS, gl.UNPACK_SKIP_ROWS, gl.UNPACK_SKIP_IMAGES];
        const snapshot = () => {
          const active = gl.getParameter(gl.ACTIVE_TEXTURE), activeBinding = ordinal(gl.getParameter(gl.TEXTURE_BINDING_2D));
          state.activeTexture(gl.TEXTURE0); const zero = ordinal(gl.getParameter(gl.TEXTURE_BINDING_2D)); state.activeTexture(active);
          return JSON.stringify({ active, activeBinding, zero, unpack: unpack.map(parameter => gl.getParameter(parameter)),
            framebuffer: ordinal(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)), viewport: [...gl.getParameter(gl.VIEWPORT)] });
        };
        const seed = () => {
          state.bindTexture(gl.TEXTURE_2D, sentinel0, gl.TEXTURE0); if (nullBinding) state.unbindTexture();
          state.bindTexture(gl.TEXTURE_2D, sentinel3, gl.TEXTURE0 + 3);
          for (const [parameter, value] of [[gl.UNPACK_FLIP_Y_WEBGL, true], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true],
            [gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE], [gl.UNPACK_ALIGNMENT, 8], [gl.UNPACK_ROW_LENGTH, 11],
            [gl.UNPACK_IMAGE_HEIGHT, 13], [gl.UNPACK_SKIP_PIXELS, 1], [gl.UNPACK_SKIP_ROWS, 2], [gl.UNPACK_SKIP_IMAGES, 1]]) state.pixelStorei(parameter, value);
        };
        const pixels = () => { const bytes = new Uint8Array(48 * 48 * 4); gl.readPixels(0, 0, 48, 48, gl.RGBA, gl.UNSIGNED_BYTE, bytes); return bytes; };
        return { async execute() {
          try {
            renderer.render(oldScene, camera); oldFrames++; const oldPixels = pixels(), beforeWarm = uploads;
            let stateValue = 'not-requested', coverage, timings, callbacks = 0;
            if (warm) {
              preparation = new T.SceneTexturePreparation(renderer, candidates);
              for (; callbacks < 32 && preparation.pending; callbacks++) {
                await tick(); renderer.render(oldScene, camera); oldFrames++; seed();
                const before = snapshot(); preparation.advance(); restored &&= snapshot() === before;
              }
              stateValue = preparation.state; coverage = preparation.coverage; timings = preparation.timings;
            }
            const warmUploads = uploads - beforeWarm, beforeDraw = uploads;
            renderer.render(scene, camera); const output = pixels(), firstDrawUploads = uploads - beforeDraw;
            const beforeRepaint = uploads; renderer.render(scene, camera); const repaint = pixels(), repaintUploads = uploads - beforeRepaint;
            renderer.render(oldScene, camera); oldFrames++; const oldAfter = pixels();
            const oldSame = oldPixels.every((byte, index) => byte === oldAfter[index]);
            return { state: stateValue, coverage, timings, callbacks, oldFrames, restored, oldSame, warmUploads, firstDrawUploads, repaintUploads,
              pixels: encode(output), repaint: encode(repaint), memoryTextureCount: renderer.info.memory.textures,
              rendererClass, glError: gl.getError(), contextLost: gl.isContextLost(), checkShaderErrors: renderer.debug.checkShaderErrors };
          } finally {
            preparation?.dispose(); gl.deleteTexture(sentinel0); gl.deleteTexture(sentinel3);
            gl.texSubImage2D = nativeSub; gl.texImage2D = nativeImage;
            renderer.dispose(); renderer.forceContextLoss(); renderer.domElement.remove();
          }
        } };
      }
      try {
        const reference = await run(false).execute(), warmed = await run(true).execute();
        return { reference, warmed, threeRevision: T.REVISION,
          versionsPreserved: textures.every((texture, index) => texture.version === versions[index][0] && texture.source.version === versions[index][1]),
          sharedSource: a.source === b.source, distinctSamplers: a.wrapS !== b.wrapS, nativeXR: false,
          scope: 'Actual Three/WebGL2, 48px controlled outputs and static textures; no native XR, live media or VRAM measurement' };
      } finally {
        for (const texture of textures) texture.dispose(); ignoredCanvas.dispose(); ignoredVideo.dispose(); ignoredTarget.dispose(); oldMap.dispose();
        geometry.dispose(); for (const mesh of scene.children) mesh.material.dispose();
        oldScene.children[0].geometry.dispose(); oldMaterial.dispose(); bitmapImage.close();
      }
    }, nullBinding);
    const reference = Buffer.from(result.reference.pixels, 'base64'), warmed = Buffer.from(result.warmed.pixels, 'base64');
    const repaint = Buffer.from(result.warmed.repaint, 'base64');
    const comparisons = { exactRGBA: reference.equals(warmed), repaintRGBA: warmed.equals(repaint),
      sha256: createHash('sha256').update(reference).digest('hex'), bytes: reference.length };
    for (const row of [result.reference, result.warmed]) { delete row.pixels; delete row.repaint; }
    const sources = {};
    for (const path of ['src/coast/SceneTexturePreparation.ts', 'scripts/scene-texture-preparation.browser.test.mjs',
      'node_modules/three/src/renderers/WebGLRenderer.js', 'node_modules/three/src/renderers/webgl/WebGLTextures.js',
      'node_modules/three/src/renderers/webgl/WebGLState.js']) sources[path] = createHash('sha256').update(await readFile(resolve(path))).digest('hex');
    await writeFile(join(evidence, `${nullBinding ? 'null' : 'bound'}.json`), JSON.stringify({ ...result, comparisons, sources, errors }, null, 2));
    assert.deepEqual(errors, []); assert.equal(result.warmed.state, 'ready'); assert.equal(result.warmed.restored, true);
    assert.equal(result.warmed.coverage.prepared, 6); assert.equal(result.warmed.coverage.excluded, 3);
    assert.equal(result.warmed.warmUploads, result.reference.firstDrawUploads);
    assert.equal(result.warmed.firstDrawUploads, 0); assert.equal(result.warmed.repaintUploads, 0);
    assert.ok(result.reference.firstDrawUploads >= 6, 'Distinct-source and shared-source/different-sampler fixtures all upload');
    assert.equal(result.versionsPreserved, true); assert.equal(result.sharedSource, true); assert.equal(result.distinctSamplers, true);
    assert.equal(comparisons.exactRGBA, true); assert.equal(comparisons.repaintRGBA, true);
    for (const row of [result.reference, result.warmed]) { assert.equal(row.oldSame, true); assert.equal(row.glError, 0); assert.equal(row.contextLost, false); assert.equal(row.checkShaderErrors, true); }
  } finally { await page.close(); }
});
