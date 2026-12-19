import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { installSyntheticCapture, observePeers, waitForVideo } from './monitor-browser-fixtures.mjs';
import { installProbe } from './xr-visual-frame-probe.mjs';
import { cinemaSharedLightInvariants } from './xr-visual-cinema-output-invariants.mjs';
import { enterVisualSyntheticXR, observeVisualConsole } from './xr-visual-session-entry.mjs';

// Native canvas -> RTC -> actual Monitor receiver -> VideoTexture -> cinema.
// Only getDisplayMedia's picker is substituted. Never capture a personal screen.
const root = resolve(process.env.XR_SHARED_LIGHT_BUILD_ROOT ?? '.');
const originOverride = process.env.XR_SHARED_LIGHT_ORIGIN;
if (originOverride) assert.match(originOverride, /^http:\/\/127\.0\.0\.1:\d+$/);
const quality = process.env.XR_SHARED_LIGHT_QUALITY ?? 'light';
const lighting = process.env.XR_SHARED_LIGHT_LIGHTING ?? 'off';
const facing = process.env.XR_SHARED_LIGHT_FACING ?? 'rear';
const place = process.env.XR_SHARED_LIGHT_PLACE ?? 'center';
const component = process.env.XR_SHARED_LIGHT_COMPONENT ?? 'full';
const aisle = process.env.XR_SHARED_LIGHT_AISLE ?? 'none';
const strength = Number(process.env.XR_SHARED_LIGHT_STRENGTH ?? 1);
const pitch = Number(process.env.XR_SHARED_LIGHT_PITCH ?? -.35);
assert.ok(['light', 'high'].includes(quality) && ['on', 'off', 'auto'].includes(lighting));
assert.ok(['rear', 'screen', 'side'].includes(facing) && strength >= 0 && strength <= 5 && Number.isFinite(pitch));
assert.ok(['none', 'left', 'right'].includes(aisle) && Math.abs(pitch) <= 1.5);
assert.ok(['center', 'rear', 'front', 'accessible'].includes(place));
assert.ok(['full', 'direct', 'return'].includes(component));
const output = resolve(process.env.XR_SHARED_LIGHT_OUTPUT ?? `node_modules/.cache/lumen-local-setup/vr-usability/cinema-shared-light-${Date.now()}`);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

function solidInput() {
  window.captureFixture.mode = 'video-only'; window.captureFixture.width = 320; window.captureFixture.height = 180;
  window.captureFixture.cinemaFrame = 'black'; window.captureFixture.screenLightColor = '#000000';
  const capture = HTMLCanvasElement.prototype.captureStream, fill = CanvasRenderingContext2D.prototype.fillRect;
  HTMLCanvasElement.prototype.captureStream = function(...args) { const stream = capture.apply(this, args); window.cinemaSolidCanvas = this; return stream; };
  CanvasRenderingContext2D.prototype.fillRect = function(...args) {
    if (this.canvas === window.cinemaSolidCanvas) {
      this.save(); this.fillStyle = window.captureFixture.screenLightColor;
      fill.call(this, 0, 0, this.canvas.width, this.canvas.height); this.restore(); return;
    }
    return fill.apply(this, args);
  };
}

function observeSharedLight({ component }) {
  const previousHook = window.xrVisualHook;
  window.xrVisualHook = app => {
    previousHook(app);
    const p = window.xrVisual;
    if (p.sharedReady) return;
    p.sharedReady = true; p.lightPasses = []; p.projectCalls = 0; p.componentShaders = new Set();
    if (component !== 'full') {
      // Diagnostic-only separation of the existing receiver terms. This never
      // alters a served product module or a media/source/transport value.
      const materials = new Set();
      app.world.scene.traverse(object => {
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          if (!material?.isMeshStandardMaterial || materials.has(material)
            || !material.customProgramCacheKey().includes('|cinema-lit-surfaces-v1')) continue;
          materials.add(material);
          const compile = material.onBeforeCompile, key = material.customProgramCacheKey;
          material.customProgramCacheKey = () => key.call(material) + `|xr-shared-light-diagnostic-${component}`;
          material.onBeforeCompile = (shader, renderer) => {
            compile.call(material, shader, renderer);
            const statement = 'cinemaIncident += direct + cinemaScreenLightStrength * cinemaProjectorWhite * cinemaDiffuseReturn(cinemaWorld, cinemaNormal);';
            if (shader.fragmentShader.split(statement).length !== 2) {
              p.componentFailure = p.failure = 'DIAGNOSTIC_COMPONENT_SHADER_MISMATCH'; return;
            }
            const replacement = component === 'direct' ? 'cinemaIncident += direct;'
              : 'direct = vec3(0.0); cinemaIncident += cinemaScreenLightStrength * cinemaProjectorWhite * cinemaDiffuseReturn(cinemaWorld, cinemaNormal);';
            shader.fragmentShader = shader.fragmentShader.replace(statement, replacement);
            p.componentShaders.add(shader.fragmentShader);
          };
          material.needsUpdate = true;
        }
      });
      if (!materials.size) p.componentFailure = p.failure = 'DIAGNOSTIC_COMPONENT_RECEIVERS_MISSING';
    }
    const project = app.world.theater.cinema.project;
    app.world.theater.cinema.project = function(texture, aspect) {
      p.projectCalls++;
      p.latestProject = { present: Boolean(texture), isVideo: texture?.isVideoTexture ?? false,
        version: texture?.version ?? null, ownVideo: Boolean(texture && texture.image === app.monitor?.video), aspect };
      return project.call(this, texture, aspect);
    };
    const r = app.renderer, render = r.render;
    r.render = function(scene, camera) {
      const result = render.call(this, scene, camera);
      const material = scene.children.length === 1 ? scene.children[0].material : null;
      if (p.wantPasses && material?.uniforms) {
        const kind = material.uniforms.cinemaSamples ? 'tiles' : material.uniforms.cinemaWeights ? 'transport' : null;
        const target = this.getRenderTarget();
        if (kind && target && !target.isXRRenderTarget && !p.lightPasses.some(pass => pass.kind === kind)) {
          const bytes = new Uint8Array(target.width * target.height * 4);
          this.readRenderTargetPixels(target, 0, 0, target.width, target.height, bytes);
          const sums = [0, 0, 0]; for (let at = 0; at < bytes.length; at += 4) for (let c = 0; c < 3; c++) sums[c] += (bytes[at + c] / 255) ** 2;
          p.lightPasses.push({ kind, dimensions: [target.width, target.height],
            decodedRGBMean: sums.map(sum => sum / (target.width * target.height)), rgba: Array.from(bytes),
            decodeVideo: material.uniforms.cinemaDecodeVideo?.value ?? null,
            sourceVersion: material.uniforms.cinemaSource?.value?.version ?? null,
            sourceOwnVideo: material.uniforms.cinemaSource ? material.uniforms.cinemaSource.value.image === app.monitor.video : null,
            eye: material.uniforms.cinemaEye?.value.toArray() ?? null, view: material.uniforms.cinemaView?.value.toArray() ?? null });
        }
      }
      return result;
    };
    p.beginSample = () => { p.lightPasses = []; p.wantPasses = true; };
    p.saveEyes = () => { p.oracleEyes = r.xr.getCamera().cameras.map(eye => {
      const clone = eye.clone(); clone.parent = null; clone.matrixAutoUpdate = true; clone.matrixWorldAutoUpdate = true;
      clone.viewport = eye.viewport.clone();
      eye.matrixWorld.decompose(clone.position, clone.quaternion, clone.scale); clone.updateMatrixWorld(true); return clone;
    }); };
    p.captureOrdinaryEyes = () => {
      const old = { ratio: r.getPixelRatio(), size: [r.domElement.width, r.domElement.height], target: r.getRenderTarget(),
        xr: r.xr.enabled, scissorTest: r.getScissorTest() };
      const overlays = (app.xr.menu?.elements ?? []).map(object => ({ object, visible: object.visible }));
      // getViewport needs Vector4, so use the actual eye viewport's constructor.
      old.viewport = r.getViewport(p.oracleEyes[0].viewport.clone()); old.scissor = r.getScissor(p.oracleEyes[0].viewport.clone());
      const images = [];
      try {
        overlays.forEach(({ object }) => { object.visible = false; });
        r.xr.enabled = false; r.setRenderTarget(null); r.setPixelRatio(1); r.setSize(640, 320, false); r.setScissorTest(true);
        for (let index = 0; index < 2; index++) {
          const eye = p.oracleEyes[index], x = index * 320;
          r.setViewport(x, 0, 320, 320); r.setScissor(x, 0, 320, 320); app.world.prepareRender?.(r, eye);
          r.render(app.world.scene, eye);
          const gl = r.getContext(), prior = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), readBuffer = gl.getParameter(gl.READ_BUFFER), pack = gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING);
          const pixels = new Uint8Array(320 * 320 * 4);
          try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readBuffer(gl.BACK); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
            gl.readPixels(x, 0, 320, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels); }
          finally { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prior); gl.readBuffer(readBuffer); gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pack); }
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 320;
          const context = canvas.getContext('2d'), image = context.createImageData(320, 320);
          for (let y = 0; y < 320; y++) image.data.set(pixels.subarray(y * 1280, (y + 1) * 1280), (319 - y) * 1280);
          context.putImageData(image, 0, 0);
          images.push({ eye: index, width: 320, height: 320, rgba: Array.from(pixels), png: canvas.toDataURL('image/png'),
            matrix: eye.matrixWorld.toArray(), projection: eye.projectionMatrix.toArray() });
        }
        return images;
      } finally {
        overlays.forEach(({ object, visible }) => { object.visible = visible; });
        r.setRenderTarget(old.target); r.setPixelRatio(old.ratio); r.setSize(old.size[0] / old.ratio, old.size[1] / old.ratio, false);
        r.setViewport(old.viewport); r.setScissor(old.scissor); r.setScissorTest(old.scissorTest); r.xr.enabled = old.xr;
      }
    };
  };
}

await mkdir(output, { recursive: true });
const harnessSources = {}, runtimeSources = {}, bundles = [], servedJavaScript = {}, cases = [], errors = [], oracleComparisons = [];
for (const path of ['scripts/xr-visual-cinema-shared-light.mjs', 'scripts/xr-visual-cinema-output-invariants.mjs', 'scripts/xr-visual-frame-probe.mjs', 'scripts/xr-visual-session-entry.mjs',
  'scripts/monitor-browser-fixtures.mjs', 'scripts/simulated-xr.mjs']) harnessSources[path] = hash(await readFile(path));
for (const path of ['src/coast/CoastApp.ts', 'src/monitor/monitorView.ts', 'src/monitor/monitorObject.ts',
  'src/coast/world/cinema/CinemaWorld.ts', 'src/coast/world/cinema/cinemaLighting.ts', 'src/coast/world/cinema/cinemaLightShaders.ts',
  'src/coast/world/cinema/cinemaLightTransport.ts']) runtimeSources[path] = hash(await readFile(resolve(root, path)));
let browser, server, viewer, sender, entryDiagnostics, failure = null, stage = 'launch', classifiedConsole, validation = null;
async function setColor(color) {
  await sender.evaluate(color => { window.captureFixture.screenLightColor = color; }, color);
  await viewer.waitForFunction(color => {
    const video = document.querySelector('[data-monitor-video]'), sample = document.createElement('canvas'); sample.width = sample.height = 2;
    const context = sample.getContext('2d'); context.drawImage(video, 0, 0, 2, 2);
    const data = context.getImageData(0, 0, 2, 2).data, target = color === '#ffffff' ? 255 : 0;
    return [0, 1, 2].every(c => Math.abs(data[c] - target) < 12);
  }, color, { timeout: 10_000 });
  await viewer.evaluate(() => window.xrVisual.beginSample());
  await viewer.waitForFunction(() => window.xrVisual.lightPasses.length === 2, null, { timeout: 5_000 });
  // Finish the existing previous/next interpolation, using advancing world time.
  await viewer.waitForTimeout(160);
}
async function persistImages(label, images) {
  const records = {};
  for (const [key, image] of Object.entries(images)) {
    const name = `${label}-${key}`, raw = Buffer.from(image.rgba);
    await writeFile(join(output, `${name}.rgba`), raw);
    await writeFile(join(output, `${name}.png`), Buffer.from(image.png.split(',')[1], 'base64'));
    records[key] = { width: image.width, height: image.height, sha256: hash(raw) };
  }
  return records;
}
try {
  if (!originOverride) server = await preview({ root, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  const origin = originOverride ?? `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', chromiumSandbox: true,
    args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] });
  sender = await browser.newPage(); viewer = await browser.newPage({ viewport: { width: 960, height: 640 } });
  sender.setDefaultTimeout(20_000); viewer.setDefaultTimeout(20_000); classifiedConsole = observeVisualConsole(viewer);
  for (const page of [sender, viewer]) {
    page.on('pageerror', () => errors.push('PAGE_ERROR')); await page.addInitScript(observePeers);
    page.on('response', response => {
      const url = new URL(response.url()); if (url.hostname !== '127.0.0.1' || !/^\/assets\/[^/]+\.js$/.test(url.pathname)) return;
      void response.body().then(bytes => { servedJavaScript[url.pathname] = hash(bytes); }).catch(() => { servedJavaScript[url.pathname] = 'HASH_UNAVAILABLE'; });
    });
  }
  await sender.addInitScript(installSyntheticCapture); await sender.addInitScript(solidInput);
  await viewer.addInitScript(installSimulatedXR, { layerType: 'base', eyeWidth: 320, eyeHeight: 320, reuseAnimationFrame: true, sources: [], observeUI: false });
  await viewer.addInitScript(installProbe, { frames: 4, allowSyntheticSharedVideo: true });
  await viewer.addInitScript(observeSharedLight, { component });
  await viewer.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length, 2);
    const body = source.replace(marker, 'window.xrVisualHook?.(this),' + marker);
    bundles.push({ path: new URL(route.request().url()).pathname, original: hash(source), instrumented: hash(body) });
    await route.fulfill({ response, body });
  });
  stage = 'pages'; await sender.goto(`${origin}/?monitor=sender`); await viewer.goto(`${origin}/?vr=pc&world=cinema&place=${place}&time=day`);
  await viewer.waitForFunction(() => window.xrVisual?.sharedReady);
  await viewer.evaluate(async ({ quality, lighting, strength }) => {
    const app = window.xrVisual.app; await app.requestQuality(quality); await app.ensureMonitor();
    app.cinemaControls.setMode('screening'); app.cinemaControls.setScreenLightStrength(strength);
    app.world.setArtificialLightingMode(lighting); app.monitor.setDisplayTarget('world-screen'); app.uiHost.close();
  }, { quality, lighting, strength });
  stage = 'native-pairing';
  await sender.getByRole('button', { name: '共有する画面を選ぶ', exact: true }).click();
  await sender.waitForFunction(() => Boolean(document.querySelector('[data-monitor-pair-code]')?.textContent));
  const code = await sender.evaluate(() => document.querySelector('[data-monitor-pair-code]').textContent.trim());
  await viewer.evaluate(code => { void window.xrVisual.app.monitor.connectCode(code)
    .catch(() => { window.xrVisual.connectionFailed = true; }); }, code);
  await sender.getByRole('button', { name: 'この視聴先を許可', exact: true }).click();
  await waitForVideo(viewer, 0);
  await viewer.evaluate(() => { const p = window.xrVisual, video = document.querySelector('[data-monitor-video]');
    p.ownedMediaStream = video.srcObject; p.originalVideo = video; p.originalTracks = video.srcObject.getTracks(); p.originalPeers = window.monitorPeers.slice(); });
  stage = 'xr-entry'; entryDiagnostics = await enterVisualSyntheticXR(viewer, 'xrVisual');
  await viewer.evaluate(async ({ facing, pitch, aisle }) => {
    const p = window.xrVisual; await window.xrFixture.mutate({ head: { yaw: facing === 'rear' ? Math.PI : facing === 'side' ? Math.PI / 2 : 0,
      pitch, y: 1.65 }, frames: 6 });
    if (aisle !== 'none') {
      const eyes = p.app.renderer.xr.getCamera().cameras;
      const point = eyes[0].position.clone().set(aisle === 'left' ? -6.66 : 6.66,
        (eyes[0].matrixWorld.elements[13] + eyes[1].matrixWorld.elements[13]) / 2,
        (eyes[0].matrixWorld.elements[14] + eyes[1].matrixWorld.elements[14]) / 2);
      p.app.xr.rig.worldToLocal(point);
      await window.xrFixture.mutate({ head: { x: point.x, y: point.y, z: point.z }, frames: 4 });
    }
    p.saveEyes();
  }, { facing, pitch, aisle });
  for (const color of ['#000000', '#ffffff']) {
    stage = `xr-${color === '#ffffff' ? 'white' : 'black'}`; await setColor(color);
    await viewer.evaluate(() => window.xrVisual.resetCapture());
    await viewer.waitForFunction(() => window.xrVisual.failure || window.xrVisual.rows.length === 4, null, { timeout: 10_000 });
    const result = await viewer.evaluate(() => { const p = window.xrVisual; return { failure: p.componentFailure ?? p.failure, rows: p.rows, images: p.images,
      passes: p.lightPasses, project: p.latestProject, projectCalls: p.projectCalls, componentShaderSources: [...p.componentShaders],
      gain: p.app.cinemaControls.screenLightStrength,
      sameMedia: p.originalVideo === document.querySelector('[data-monitor-video]') && p.originalVideo.srcObject === p.ownedMediaStream
        && p.originalTracks.every(track => track.readyState === 'live' && p.ownedMediaStream.getTracks().includes(track))
        && p.originalPeers.every((peer, index) => window.monitorPeers[index] === peer && peer.connectionState === 'connected') }; });
    result.componentShaders = result.componentShaderSources.map(source => ({ onBeforeCompileFragmentHash: hash(source), characters: source.length }));
    delete result.componentShaderSources;
    result.images = await persistImages(stage, result.images); cases.push({ phase: 'xr', color, ...result });
    assert.equal(result.failure, null); assert.equal(result.sameMedia, true);
    if (component !== 'full') assert.ok(result.componentShaders.length > 0);
  }
  await viewer.evaluate(() => window.xrFixture.session.end());
  for (const color of ['#000000', '#ffffff']) {
    stage = `ordinary-${color === '#ffffff' ? 'white' : 'black'}`; await setColor(color);
    const result = await viewer.evaluate(() => ({ images: window.xrVisual.captureOrdinaryEyes(), passes: window.xrVisual.lightPasses,
      project: window.xrVisual.latestProject }));
    const images = Object.fromEntries(result.images.map((image, index) => [`eye-${index}`, image]));
    cases.push({ phase: 'ordinary-eye-oracle', color, passes: result.passes, project: result.project,
      images: await persistImages(stage, images), cameras: result.images.map(image => ({ matrix: image.matrix, projection: image.projection })) });
    const colorName = color === '#ffffff' ? 'white' : 'black', xr = cases.find(row => row.phase === 'xr' && row.color === color);
    for (let eye = 0; eye < 2; eye++) {
      const reference = await readFile(join(output, `xr-${colorName}-frame-0-${eye === 0 ? 'left' : 'right'}.rgba`));
      const ordinary = await readFile(join(output, `${stage}-eye-${eye}.rgba`));
      let maximumRGB = 0, sum = 0, changedOver1 = 0;
      for (let at = 0; at < reference.length; at += 4) {
        let pixelMax = 0; for (let c = 0; c < 3; c++) { const delta = Math.abs(reference[at + c] - ordinary[at + c]);
          sum += delta; pixelMax = Math.max(pixelMax, delta); }
        maximumRGB = Math.max(maximumRGB, pixelMax); if (pixelMax > 1) changedOver1++;
      }
      oracleComparisons.push({ color, eye, maximumRGB, meanAbsoluteRGB: sum / (320 * 320 * 3),
        fractionPixelsOver1: changedOver1 / (320 * 320),
        worldMatrixDelta: Math.max(...result.images[eye].matrix.map((value, index) => Math.abs(value - xr.rows[0].eyes[eye].camera[index]))),
        projectionDelta: Math.max(...result.images[eye].projection.map((value, index) => Math.abs(value - xr.rows[0].eyes[eye].projection[index]))) });
    }
  }
  if (component === 'full') {
    stage = 'output-invariants';
    validation = cinemaSharedLightInvariants({ cases, oracleComparisons,
      conditions: { facing, aisle, pitch, lighting, component, diagnosticShaderModified: false } });
    if (Object.values(validation).some(value => !value)) {
      const error = new Error('SHARED_LIGHT_OUTPUT_INVARIANT_FAILED'); error.code = 'SHARED_LIGHT_OUTPUT_INVARIANT_FAILED'; throw error;
    }
  }
} catch (error) { entryDiagnostics ??= error.entryDiagnostics; failure = error.code ?? 'SHARED_LIGHT_PROBE_FAILED'; }
finally { await browser?.close(); await server?.close(); }
await writeFile(join(output, 'manifest.json'), JSON.stringify({ schema: 'lumen-cinema-shared-light/1', root, originOverride,
  conditions: { quality, lighting, facing, place, aisle, strength, pitch, component,
    diagnosticShaderModified: component !== 'full', diagnosticProgramKeySuffix: component === 'full' ? null : `|xr-shared-light-diagnostic-${component}`,
    clock: 'normal production elapsed; no world-time freeze', source: 'native synthetic video-only RTC320x180 black/white' },
  browser: browser?.version(), harnessSources, runtimeSources, bundles, servedJavaScript, cases, oracleComparisons, validation, errors, classifiedConsole, entryDiagnostics, failure, stage,
  limitations: ['OS screen picker replaced; no real screen, owner content or audio graph inspected',
    'Synthetic XR base framebuffer and ordinary exact-eye oracle; no HMD photometry/compositor claim',
    'Sparse geometry rays and fixed image rectangles are not full surface segmentation', 'All readbacks are correctness diagnostics, never performance samples'] }, null, 2));
console.log(JSON.stringify({ output, failure, stage, cases: cases.map(row => ({ phase: row.phase, color: row.color, sameMedia: row.sameMedia,
  tileMean: row.passes.find(pass => pass.kind === 'tiles')?.decodedRGBMean,
  foot: row.rows?.[0]?.eyes.map(eye => eye.footRectangle), middle: row.rows?.[0]?.eyes.map(eye => eye.middleRectangle) })) }));
if (failure || errors.length) process.exitCode = 1;
