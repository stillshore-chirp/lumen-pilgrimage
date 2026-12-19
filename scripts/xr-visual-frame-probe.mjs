import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { enterVisualSyntheticXR, observeVisualConsole } from './xr-visual-session-entry.mjs';

// Isolated synthetic application output only. No real XR session, media, personal
// profile or screen capture. Readbacks deliberately invalidate performance timing.
// Invoke with: node --experimental-transform-types scripts/xr-visual-frame-probe.mjs
export function installProbe(config) {
  const p = window.xrVisual = { config, rows: [], images: {}, ready: false, active: false, failure: null };
  const ids = new WeakMap(); let ordinal = 0;
  const id = value => { if (!value) return null; if (!ids.has(value)) ids.set(value, ++ordinal); return ids.get(value); };
  function state(gl) {
    return { read: id(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)), draw: id(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)),
      readBuffer: gl.getParameter(gl.READ_BUFFER), viewport: [...gl.getParameter(gl.VIEWPORT)],
      scissor: [...gl.getParameter(gl.SCISSOR_BOX)], scissorTest: gl.isEnabled(gl.SCISSOR_TEST),
      pack: id(gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING)), activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE),
      texture: id(gl.getParameter(gl.TEXTURE_BINDING_2D)), program: id(gl.getParameter(gl.CURRENT_PROGRAM)) };
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function encode(pixels, width, height) {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d'), image = context.createImageData(width, height);
    for (let y = 0; y < height; y++) image.data.set(pixels.subarray(y * width * 4, (y + 1) * width * 4), (height - y - 1) * width * 4);
    context.putImageData(image, 0, 0); return canvas.toDataURL('image/png');
  }
  function region(pixels, width, height, bounds) {
    const [x, y, w, h] = bounds, rgb = [0, 0, 0], values = [], linear = [];
    let alphaMin = 255, alphaBelow255 = 0;
    const decode = value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) {
      const at = (row * width + col) * 4, c = Array.from(pixels.subarray(at, at + 3));
      c.forEach((v, i) => rgb[i] += v);
      values.push(.2126 * c[0] + .7152 * c[1] + .0722 * c[2]);
      linear.push(.2126 * decode(c[0] / 255) + .7152 * decode(c[1] / 255) + .0722 * decode(c[2] / 255));
      alphaMin = Math.min(alphaMin, pixels[at + 3]); if (pixels[at + 3] < 255) alphaBelow255++;
    }
    values.sort((a, b) => a - b); const n = w * h, q = f => values[Math.floor((n - 1) * f)];
    return { boundsBottomUp: bounds, pixels: n, meanRGB: rgb.map(v => v / n),
      encodedLuma: { mean: values.reduce((a, b) => a + b, 0) / n, p10: q(.1), p50: q(.5), p90: q(.9) },
      meanRelativeLuminance: linear.reduce((a, b) => a + b, 0) / n, alphaMin, alphaBelow255,
      limitation: 'Fixed image rectangle includes all visible geometry; not a segmented carpet surface or HMD photometry' };
  }
  function surfaceSamples(app, eye, bounds) {
    const raycaster = new app.desktopGrab.ray.constructor(), opaque = [];
    app.world.scene.traverse(object => {
      if (!object.isMesh) return;
      for (let parent = object; parent; parent = parent.parent) if (!parent.visible) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (materials.some(material => material.visible && !material.transparent)) opaque.push(object);
    });
    const [left, bottom, width, height] = bounds, samples = [];
    for (let row = 0; row < 3; row++) for (let column = 0; column < 5; column++) {
      const x = Math.floor(left + width * (column + .5) / 5), y = Math.floor(bottom + height * (row + .5) / 3);
      raycaster.setFromCamera(eye.camera.position.clone().set((x + .5) / eye.width * 2 - 1, (y + .5) / eye.height * 2 - 1, 0), eye.camera);
      const hit = raycaster.intersectObjects(opaque, false).find(hit => {
        const material = Array.isArray(hit.object.material) ? hit.object.material[hit.face.materialIndex] : hit.object.material;
        return material.visible && !material.transparent;
      });
      const at = (y * eye.width + x) * 4;
      let worldNormal = null, instanceColor = null;
      if (hit) {
        const transform = hit.object.matrixWorld.clone();
        if (hit.instanceId !== undefined) {
          const local = transform.clone().identity(); hit.object.getMatrixAt(hit.instanceId, local); transform.multiply(local);
          if (hit.object.instanceColor) { const color = (Array.isArray(hit.object.material) ? hit.object.material[0] : hit.object.material).color.clone();
            hit.object.getColorAt(hit.instanceId, color); instanceColor = color.toArray(); }
        }
        worldNormal = (hit.normal ?? hit.face.normal).clone().transformDirection(transform.invert().transpose()).toArray();
      }
      samples.push({ pixelBottomUp: [x, y], rgba: Array.from(eye.pixels.subarray(at, at + 4)),
        object: hit?.object.name ?? null, worldPoint: hit?.point.toArray() ?? null, distance: hit?.distance ?? null,
        worldGeometricNormal: worldNormal, instanceColor,
        category: /Carpeted seating decks|Level cross aisles/.test(hit?.object.name ?? '') ? 'walking-surface'
          : /Tread risers|nosing|tread markers/.test(hit?.object.name ?? '') ? 'step-boundary'
            : /[Ss]eat|[Cc]ushion|[Bb]ackrest|[Aa]rmrest/.test(hit?.object.name ?? '') ? 'seat'
              : /[Ww]all|[Pp]anel|[Ll]ining|[Dd]rape/.test(hit?.object.name ?? '') ? 'wall' : 'other-opaque-geometry' });
    }
    return { samples, walkingSurfaceSamples: samples.filter(sample => sample.category === 'walking-surface').length,
      limitation: '15 sparse nearest-opaque geometry rays, not pixel-wide segmentation; transparent contact shadows may overlay the sampled material' };
  }
  // Legal within the current session callback. Resolve at identical coordinates;
  // do not inspect opaque attachments or retain runtime-owned view textures.
  function readEye(renderer, frame, view) {
    const gl = renderer.getContext(), layer = renderer.xr.getBaseLayer();
    const sub = 'framebuffer' in layer ? null : renderer.xr.getBinding().getViewSubImage(layer, view);
    const vp = 'framebuffer' in layer ? layer.getViewport(view) : sub.viewport;
    const { x, y, width: w, height: h } = vp, sw = x + w, sh = y + h;
    const before = state(gl), read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING);
    const pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING), texture = gl.getParameter(gl.TEXTURE_BINDING_2D);
    const source = sub ? gl.createFramebuffer() : layer.framebuffer, destination = gl.createFramebuffer(), image = gl.createTexture();
    let sourceBuffer;
    const pixels = new Uint8Array(w * h * 4);
    try {
      gl.bindTexture(gl.TEXTURE_2D, image); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, sw, sh);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, destination);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
      if (sub) gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sub.colorTexture, 0);
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('SOURCE_INCOMPLETE');
      sourceBuffer = gl.getParameter(gl.READ_BUFFER); gl.readBuffer(source ? gl.COLOR_ATTACHMENT0 : gl.BACK);
      gl.disable(gl.SCISSOR_TEST);
      gl.blitFramebuffer(x, y, sw, sh, x, y, sw, sh, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, destination); gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null); gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    } finally {
      if (sourceBuffer !== undefined) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source); gl.readBuffer(sourceBuffer); }
      if (sub) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source); gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0); }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); gl.bindTexture(gl.TEXTURE_2D, texture);
      if (before.scissorTest) gl.enable(gl.SCISSOR_TEST); else gl.disable(gl.SCISSOR_TEST);
      gl.deleteFramebuffer(destination); gl.deleteTexture(image); if (sub) gl.deleteFramebuffer(source);
    }
    return { pixels, width: w, height: h, viewport: [x, y, w, h], preserved: same(before, state(gl)),
      eye: view.eye, camera: renderer.xr.getCamera().cameras.find(camera => camera.viewport.x === x) };
  }
  const previous = [], initialMatrices = [], firstDeltaEyes = new Set();
  p.resetCapture = () => { previous.length = initialMatrices.length = 0; firstDeltaEyes.clear(); p.rows = []; p.images = {}; p.failure = null; p.active = true; };
  window.xrVisualHook = app => {
    if (p.ready) {
      if (p.active) { p.draws = []; for (const object of app.xr.menu?.elements ?? []) object.visible = false; }
      return;
    }
    p.ready = true; p.app = app;
    const renderer = app.renderer, mirror = app.immersiveMirror, original = mirror?.copy;
    app.world.scene.traverse(object => {
      if (!['Carpeted seating decks', 'Level cross aisles and stepped longitudinal aisles', 'Cinema seat transition',
        'Oiled natural oak with staggered boards'].includes(object.name)) return;
      const after = object.onAfterRender;
      object.onAfterRender = function(renderer, scene, camera, geometry, material, ...rest) {
        after.call(this, renderer, scene, camera, geometry, material, ...rest);
        if (!p.active || !renderer.xr.enabled || !renderer.getRenderTarget()?.isXRRenderTarget) return;
        const eye = renderer.xr.getCamera().cameras.indexOf(camera); if (eye < 0) return;
        const gl = renderer.getContext(), program = gl.getParameter(gl.CURRENT_PROGRAM), values = {};
        for (const name of ['cinemaLamps', 'cinemaLive', 'cinemaScreenLightStrength', 'darkness',
          'residenceNearAO', 'depthSparseProjection', 'depthUnprojectionXY', 'depthUnprojectionZW']) {
          const location = gl.getUniformLocation(program, name); if (location === null) continue;
          const value = gl.getUniform(program, location); values[name] = ArrayBuffer.isView(value) ? Array.from(value) : value;
        }
        p.draws.push({ object: this.name, eye, values });
      };
    });
    if (!mirror) { p.failure = 'PRODUCTION_MIRROR_MISSING'; return; }
    mirror.copy = function(frame) {
      if (!p.active || p.rows.length >= config.frames) return original.call(this, frame);
      try {
        if (frame.session !== renderer.xr.getSession() || !window.xrFixture) throw Error('SESSION_MISMATCH');
        const video = document.querySelector('video');
        if (video && !(config.allowSyntheticSharedVideo && video.srcObject === p.ownedMediaStream)) throw Error('MEDIA_PRESENT');
        const gl = renderer.getContext(), pose = frame.getViewerPose(renderer.xr.getReferenceSpace());
        p.captureStage = 'source-eyes';
        const eyes = pose.views.map(view => readEye(renderer, frame, view));
        p.captureStage = 'mirror';
        const mirrorBefore = state(gl), copied = original.call(this, frame), mirrorAfter = state(gl);
        const read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), buffer = gl.getParameter(gl.READ_BUFFER), pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
        const pc = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
        p.captureStage = 'pc-read';
        try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readBuffer(gl.BACK); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
          gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pc); }
        finally { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read); gl.readBuffer(buffer); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); }
        const row = { index: p.rows.length, mirrorCopied: copied, mirrorStatePreserved: same(mirrorBefore, mirrorAfter),
          rigMatrix: app.xr.rig.matrixWorld.toArray(), tracking: [...pose.transform.matrix], eyes: [], actualDraws: p.draws ?? [],
          darkness: app.seatTransition?.active === true, glError: gl.getError(), quality: app.quality,
          lighting: app.world.artificialLightingMode, outputColorSpace: renderer.outputColorSpace, exposure: renderer.toneMappingExposure };
        for (const [index, eye] of eyes.entries()) {
          p.captureStage = 'eye-metrics';
          const matrix = eye.camera.matrixWorld.toArray(); initialMatrices[index] ??= matrix;
          let max = 0, changed = 0, minX = eye.width, minY = eye.height, maxX = -1, maxY = -1;
          const deltaSamples = [];
          if (previous[index]) for (let at = 0; at < eye.pixels.length; at += 4) {
            const delta = Math.max(...[0, 1, 2].map(c => Math.abs(eye.pixels[at + c] - previous[index][at + c])));
            max = Math.max(max, delta);
            if (delta > 1) {
              changed++;
              if (config.captureFirstDelta) {
                const x = at / 4 % eye.width, y = Math.floor(at / 4 / eye.width);
                minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
                if (deltaSamples.length < 8) deltaSamples.push({ pixelBottomUp: [x, y],
                  previousRGBA: Array.from(previous[index].subarray(at, at + 4)), currentRGBA: Array.from(eye.pixels.subarray(at, at + 4)) });
              }
            }
          }
          const bounds = [Math.floor(eye.width * .25), Math.floor(eye.height * .12), Math.floor(eye.width * .5), Math.floor(eye.height * .35)];
          row.eyes.push({ eye: eye.eye, viewport: eye.viewport, statePreserved: eye.preserved,
            camera: matrix, projection: eye.camera.projectionMatrix.toArray(),
            matrixDelta: Math.max(...matrix.map((v, i) => Math.abs(v - initialMatrices[index][i]))),
            frameDelta: { maxRGB: max, fractionPixelsOver1: changed / (eye.width * eye.height),
              ...(config.captureFirstDelta ? { boundsBottomUp: changed ? [minX, minY, maxX - minX + 1, maxY - minY + 1] : null,
                samples: deltaSamples } : {}) },
            footRectangle: region(eye.pixels, eye.width, eye.height, bounds),
            middleRectangle: region(eye.pixels, eye.width, eye.height, [Math.floor(eye.width * .2), Math.floor(eye.height * .5),
              Math.floor(eye.width * .6), Math.floor(eye.height * .3)]),
            surfaceSamples: row.index === 0 ? surfaceSamples(app, eye, bounds) : undefined,
            middleSurfaceSamples: row.index === 0 ? surfaceSamples(app, eye, [Math.floor(eye.width * .2), Math.floor(eye.height * .5),
              Math.floor(eye.width * .6), Math.floor(eye.height * .3)]) : undefined });
          previous[index] = eye.pixels;
          if (config.captureFirstDelta && changed > 0 && !firstDeltaEyes.has(index)) {
            firstDeltaEyes.add(index);
            p.images[`first-delta-frame-${row.index}-${eye.eye}`] = { png: encode(eye.pixels, eye.width, eye.height),
              rgba: Array.from(eye.pixels), width: eye.width, height: eye.height };
          }
          if ([0, Math.floor(config.frames / 2), config.frames - 1].includes(row.index)) {
            p.images[`frame-${row.index}-${eye.eye}`] = { png: encode(eye.pixels, eye.width, eye.height),
              rgba: Array.from(eye.pixels), width: eye.width, height: eye.height };
          }
        }
        const left = eyes.find(eye => eye.eye === 'left'), canvas = renderer.domElement;
        const scale = Math.min(canvas.clientWidth / left.width, canvas.clientHeight / left.height);
        const dw = Math.max(1, Math.round(left.width * scale / canvas.clientWidth * gl.drawingBufferWidth));
        const dh = Math.max(1, Math.round(left.height * scale / canvas.clientHeight * gl.drawingBufferHeight));
        const dx = Math.floor((gl.drawingBufferWidth - dw) / 2), dy = Math.floor((gl.drawingBufferHeight - dh) / 2);
        let mirrorMax = 0, mismatch = 0;
        for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) {
          const fx = (x + .5) * left.width / dw, fy = (y + .5) * left.height / dh;
          const candidates = (n, max) => { const a = Math.min(max - 1, Math.floor(n)); return Math.abs(n - Math.round(n)) < 1e-6 && a > 0 ? [a, a - 1] : [a]; };
          let best = 255;
          for (const sx of candidates(fx, left.width)) for (const sy of candidates(fy, left.height)) {
            const at = ((y + dy) * gl.drawingBufferWidth + x + dx) * 4, from = (sy * left.width + sx) * 4;
            best = Math.min(best, Math.max(...[0, 1, 2].map(c => Math.abs(pc[at + c] - left.pixels[from + c]))));
          }
          mirrorMax = Math.max(mirrorMax, best); if (best > 0) mismatch++;
        }
        row.mirrorDifference = { maximumRGB: mirrorMax, fractionPixelsDifferent: mismatch / (dw * dh), destination: [dx, dy, dw, dh] };
        if ([0, config.frames - 1].includes(row.index)) p.images[`frame-${row.index}-pc-mirror`] = {
          png: encode(pc, gl.drawingBufferWidth, gl.drawingBufferHeight), rgba: Array.from(pc),
          width: gl.drawingBufferWidth, height: gl.drawingBufferHeight };
        p.rows.push(row);
        if (p.rows.length >= config.frames) p.active = false;
        return copied;
      } catch { p.failure = 'FRAME_CAPTURE_FAILED'; p.active = false; return false; }
    };
  };
}

async function runFrameProbe() {
const layerType = process.env.XR_VISUAL_LAYER ?? 'base';
const world = process.env.XR_VISUAL_WORLD ?? 'cinema';
const place = process.env.XR_VISUAL_PLACE ?? 'center';
const lighting = process.env.XR_VISUAL_LIGHTING ?? 'on';
const quality = process.env.XR_VISUAL_QUALITY ?? 'light';
const source = process.env.XR_VISUAL_SOURCE ?? 'none';
const aisle = process.env.XR_VISUAL_AISLE ?? 'none';
const atriumView = process.env.XR_VISUAL_ATRIUM_VIEW ?? 'none';
// Fixed output comparisons in the existing ground-floor concourse. These are
// synthetic tracked poses, not a claim about traversability or real walking.
const atriumViews = {
  concourse: { x: 0, y: 1.65, z: 0, yaw: 0, pitch: 0 },
  reverse: { x: 0, y: 1.65, z: 0, yaw: Math.PI, pitch: 0 },
  'garden-close': { x: 0, y: 1.65, z: 2.63, yaw: Math.PI, pitch: .02 },
};
assert.ok(['none', ...Object.keys(atriumViews)].includes(atriumView));
const atriumPose = atriumView === 'none' ? null : atriumViews[atriumView];
assert.ok(!atriumPose || world === 'atrium' && place === 'concourse');
assert.ok(!atriumPose || Object.values(atriumPose).every(Number.isFinite)
  && Math.abs(atriumPose.x) <= 11.4 && atriumPose.z >= -60 && atriumPose.z <= 3 && atriumPose.y >= .5 && atriumPose.y <= 2);
const frames = Number(process.env.XR_VISUAL_FRAMES ?? 120);
assert.ok([undefined, '0', '1'].includes(process.env.XR_VISUAL_CAPTURE_FIRST_DELTA));
const captureFirstDelta = process.env.XR_VISUAL_CAPTURE_FIRST_DELTA === '1';
const pitch = atriumPose?.pitch ?? Number(process.env.XR_VISUAL_PITCH ?? -0.9);
const headHeight = atriumPose?.y ?? Number(process.env.XR_VISUAL_HEAD_HEIGHT ?? 1.15);
assert.ok(['base', 'projection'].includes(layerType));
assert.ok(['cinema', 'coast', 'residence', 'atrium', 'lake', 'overlook'].includes(world));
assert.match(place, /^[a-z0-9-]+$/);
assert.ok(['on', 'off', 'auto'].includes(lighting) && ['light', 'high'].includes(quality));
assert.ok(['none', 'black', 'white'].includes(source) && (world === 'cinema' || source === 'none'));
assert.ok(['none', 'left', 'right'].includes(aisle) && (world === 'cinema' || aisle === 'none'));
assert.ok(Number.isSafeInteger(frames) && frames >= 120 && frames <= 240);
assert.ok(Number.isFinite(pitch) && Math.abs(pitch) <= 1.5 && headHeight >= .5 && headHeight <= 2);
const root = resolve(process.env.XR_VISUAL_BUILD_ROOT ?? '.');
const existingOrigin = process.env.XR_VISUAL_ORIGIN;
if (existingOrigin) assert.match(existingOrigin, /^http:\/\/127\.0\.0\.1:\d+$/);
const output = resolve(process.env.XR_VISUAL_OUTPUT
  ?? `node_modules/.cache/lumen-local-setup/vr-usability/xr-visual-${Date.now()}`);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
await mkdir(output, { recursive: true });
let server, browser, page;
const bundles = [], errors = [], harnessSources = {}, runtimeSources = {};
const servedJavaScript = {}, pendingAssets = new Set();
for (const path of ['scripts/xr-visual-frame-probe.mjs', 'scripts/xr-visual-session-entry.mjs', 'scripts/simulated-xr.mjs']) harnessSources[path] = hash(await readFile(path));
for (const path of ['src/coast/CoastApp.ts', 'src/coast/world/cinema/cinemaLighting.ts',
  'src/coast/world/cinema/cinemaLightShaders.ts', 'src/coast/world/residence/residenceScreenOcclusion.ts',
  'src/coast/world/residence/residenceReflections.ts', 'src/coast/world/atrium/AtriumWorld.ts',
  'src/coast/world/atrium/atriumBatches.ts', 'src/coast/world/atrium/atriumLayout.ts', 'src/coast/world/atrium/atriumFrontPlan.ts',
  'src/xr/ImmersiveMirror.ts', 'src/xr/ImmersiveMenuAnchor.ts', 'package-lock.json']) {
  runtimeSources[path] = hash(await readFile(resolve(root, path)));
}
let result;
let stage = 'launch';
let entryDiagnostics;
let classifiedConsole;
try {
  stage = 'preview-launch';
  if (!existingOrigin) server = await preview({ root, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  stage = 'browser-launch';
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', chromiumSandbox: true,
    args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    ...(layerType === 'base' ? ['--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] : [])] });
  page = await browser.newPage({ viewport: { width: 960, height: 640 } }); page.setDefaultTimeout(90_000);
  classifiedConsole = observeVisualConsole(page);
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('response', response => {
    const url = new URL(response.url());
    if (url.hostname !== '127.0.0.1' || !/^\/assets\/[^/]+\.js$/.test(url.pathname)) return;
    const task = response.body().then(bytes => { servedJavaScript[url.pathname] = { bytes: bytes.length, sha256: hash(bytes) }; })
      .catch(() => { servedJavaScript[url.pathname] = { failure: 'ASSET_HASH_FAILED' }; });
    pendingAssets.add(task); task.finally(() => pendingAssets.delete(task));
  });
  await page.addInitScript(installSimulatedXR, { layerType, eyeWidth: 320, eyeHeight: 320, reuseAnimationFrame: true, sources: [] });
  await page.addInitScript(installProbe, { frames, captureFirstDelta });
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text();
    const hook = 'this.world.prepareRender?.(', time = 'this.world.update(this.elapsed,';
    assert.equal(source.split(hook).length, 2); assert.equal(source.split(time).length, 2);
    const body = source.replace(hook, 'window.xrVisualHook?.(this),' + hook).replace(time, 'this.world.update(42,');
    bundles.push({ path: new URL(route.request().url()).pathname, original: hash(source), instrumented: hash(body) });
    await route.fulfill({ response, body });
  });
  const origin = existingOrigin ?? `http://127.0.0.1:${server.httpServer.address().port}`;
  stage = 'navigation';
  await page.goto(`${origin}/?vr=pc&world=${world}&place=${place}&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.xrVisual?.ready);
  await page.evaluate(quality => window.xrVisual.app.requestQuality(quality), quality);
  stage = 'xr-entry';
  entryDiagnostics = await enterVisualSyntheticXR(page, 'xrVisual');
  stage = 'capture';
  await page.evaluate(async ({ lighting, pitch, headHeight, source, aisle, atriumPose }) => {
    const p = window.xrVisual, f = window.xrFixture;
    p.app.xr.closeMenu(); p.app.world.setArtificialLightingMode?.(lighting);
    if (source !== 'none') {
      const screen = p.app.world.theater.screen, texture = screen.material.map.clone();
      const value = source === 'white' ? 255 : 0;
      // Texture.clone shares Source; give the synthetic picture its own data so
      // the lighting module's shared black fallback/atlas inputs stay unchanged.
      texture.source = new texture.source.constructor({ data: new Uint8Array([value, value, value, 255]), width: 1, height: 1 });
      texture.needsUpdate = true; p.syntheticSource = texture;
      p.app.world.theater.cinema.project(texture, 16 / 9);
    }
    await f.mutate({ head: { pitch, y: headHeight }, frames: 12 });
    if (atriumPose) {
      const eyes = p.app.renderer.xr.getCamera().cameras, rig = p.app.xr.rig;
      const target = eyes[0].position.clone().set(atriumPose.x, atriumPose.y, atriumPose.z);
      rig.worldToLocal(target);
      const world = rig.matrixWorld.elements, rigYaw = Math.atan2(world[8], world[0]);
      await f.mutate({ head: { x: target.x, y: target.y, z: target.z, yaw: atriumPose.yaw - rigYaw,
        pitch: atriumPose.pitch }, frames: 12 });
    }
    if (aisle !== 'none') {
      const eyes = p.app.renderer.xr.getCamera().cameras;
      const target = eyes[0].position.clone().set(aisle === 'left' ? -6.66 : 6.66,
        (eyes[0].matrixWorld.elements[13] + eyes[1].matrixWorld.elements[13]) / 2,
        (eyes[0].matrixWorld.elements[14] + eyes[1].matrixWorld.elements[14]) / 2);
      p.app.xr.rig.worldToLocal(target);
      await f.mutate({ head: { x: target.x, y: target.y, z: target.z }, frames: 3 });
    }
    for (const object of p.app.xr.menu?.elements ?? []) object.visible = false;
    p.active = true;
  }, { lighting, pitch, headHeight, source, aisle, atriumPose });
  await page.waitForFunction(() => window.xrVisual.failure || window.xrVisual.rows.length >= window.xrVisual.config.frames, null, { timeout: 120_000 });
  result = await page.evaluate(() => ({ failure: window.xrVisual.failure, captureStage: window.xrVisual.captureStage,
    rows: window.xrVisual.rows, images: window.xrVisual.images }));
  const firstEyes = result.rows[0]?.eyes;
  result.actualWorldPose = firstEyes?.length === 2 ? {
    position: [12, 13, 14].map(index => (firstEyes[0].camera[index] + firstEyes[1].camera[index]) / 2),
    yaw: Math.atan2(firstEyes[0].camera[8], firstEyes[0].camera[10]),
  } : null;
  stage = 'persistence';
  for (const [name, image] of Object.entries(result.images)) {
    const rgba = Buffer.from(image.rgba); await writeFile(join(output, `${name}.rgba`), rgba);
    await writeFile(join(output, `${name}.png`), Buffer.from(image.png.split(',')[1], 'base64'));
    result.images[name] = { width: image.width, height: image.height, rawSha256: hash(rgba) };
  }
  result.validation = {
    completeStereoFrames: result.rows.length === frames && result.rows.every(row => row.eyes.length === 2),
    fixedEyeMatrices: result.rows.every(row => row.eyes.every(eye => eye.matrixDelta <= 1e-10)),
    fixedOutputWithinOneCodeValue: result.rows.every(row => row.eyes.every(eye => eye.frameDelta.maxRGB <= 1)),
    eyeReadStatePreserved: result.rows.every(row => row.eyes.every(eye => eye.statePreserved)),
    mirrorStatePreserved: result.rows.every(row => row.mirrorCopied && row.mirrorStatePreserved),
    mirrorRGBUnchanged: result.rows.every(row => row.mirrorDifference.maximumRGB === 0),
    noGLError: result.rows.every(row => row.glError === 0),
    noSeatTransitionCover: result.rows.every(row => !row.darkness),
    opaqueFootRectangle: result.rows.every(row => row.eyes.every(eye => eye.footRectangle.alphaMin === 255)),
    requestedAtriumWorldPose: !atriumPose || result.actualWorldPose !== null
      && result.actualWorldPose.position.every((value, index) => Math.abs(value - [atriumPose.x, atriumPose.y, atriumPose.z][index]) <= 1e-5)
      && Math.abs(Math.atan2(Math.sin(result.actualWorldPose.yaw - atriumPose.yaw), Math.cos(result.actualWorldPose.yaw - atriumPose.yaw))) <= 1e-5,
  };
  if (Object.values(result.validation).some(value => !value)) result.failure ??= 'DIRECT_OUTPUT_INVARIANT_FAILED';
  assert.equal(result.failure, null); assert.equal(result.rows.length, frames);
  await Promise.allSettled([...pendingAssets]);
} catch (error) { entryDiagnostics ??= error.entryDiagnostics;
  result = { ...result, failure: result?.failure ?? error.code ?? (stage === 'browser-launch' ? 'BROWSER_LAUNCH_FAILED' : 'PROBE_EXECUTION_FAILED'), stage }; }
finally { await Promise.allSettled([...pendingAssets]); await browser?.close(); await server?.close(); }
const manifest = { schema: 'lumen-xr-visual-frame-probe/1', conditions: { layerType, world, place, lighting, quality, frames,
  pitch, headHeight, worldSeconds: 42, eyeSize: 320, source, aisle, atriumView, requestedAtriumWorldPose: atriumPose, captureFirstDelta, buildRoot: root,
  existingOrigin, browser: browser?.version(),
  limitations: ['Synthetic XR with actual Three base/projection render', 'Readback trace is not performance data',
    'Mirror is pre-compositor left-eye image; HMD transfer/optics unobserved', 'Foot rectangle is unsegmented image region',
    'Menu/hint/launcher elements hidden before main render; vignette default OFF'] },
  sourceHashMeaning: 'Harness inputs come from cwd; runtime inputs come from XR_VISUAL_BUILD_ROOT. The caller must match that checkout to the immutable preview. Served JS and original bundle hashes identify actual executed assets.',
  harnessSources, runtimeSources, servedJavaScript, bundles, errors, classifiedConsole, entryDiagnostics, result };
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log(JSON.stringify({ output, failure: result.failure, frames: result.rows?.length,
  validation: result.validation,
  maxFrameRGBDelta: Math.max(0, ...(result.rows ?? []).flatMap(r => r.eyes.map(e => e.frameDelta.maxRGB))),
  maxEyeMatrixDelta: Math.max(0, ...(result.rows ?? []).flatMap(r => r.eyes.map(e => e.matrixDelta))),
  firstFoot: result.rows?.[0]?.eyes.map(e => e.footRectangle), errors }));
if (result.failure || errors.length) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await runFrameProbe();
