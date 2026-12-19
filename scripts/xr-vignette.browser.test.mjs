import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { createServer, preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { closeWorkspace, openView, openXRHome, selectXRTarget, startXR, uiControl } from './exploration-ui-helpers.mjs';

const evidenceDirectory = process.env.XR_VIGNETTE_EVIDENCE ?? fileURLToPath(new URL('../artifacts/xr-interaction/vr-vignette/', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');
let browser, development, production, devOrigin, origin;
before(async () => {
  await mkdir(evidenceDirectory, { recursive: true });
  development = await createServer({ configFile: false, logLevel: 'error', appType: 'custom',
    server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'vignette-direct-test',
      resolveId(id) { if (id === '/__vignette-module.js') return '\0vignette-direct-test'; },
      load(id) { if (id === '\0vignette-direct-test') return "export * from 'three'; export { ImmersiveVignette } from '/src/xr/ImmersiveVignette.ts';"; },
    }] });
  development.middlewares.use('/__vignette.html', (_request, response) => {
    response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Vignette direct test</title><link rel="icon" href="data:,">');
  });
  await development.listen(); devOrigin = `http://127.0.0.1:${development.httpServer.address().port}`;
  production = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${production.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chromium', args: [
    ...(process.env.XR_BROWSER_GPU === 'native' ? ['--enable-gpu'] : ['--enable-unsafe-swiftshader']),
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ] });
});
after(async () => { try { await browser?.close(); } finally { await development?.close(); await production?.close(); } });

// Pixel tests exercise the shipped class and shader, without an application scene or replacement shader.
test('angular vignette preserves centre and camera state across real stereo/capture/transmission GPU draws', { timeout: 90_000 }, async t => {
  const context = await browser.newContext(); t.after(() => context.close());
  const page = await context.newPage(), errors = [];
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('console', message => {
    if (message.type() !== 'error') return;
    const text = message.text(), location = message.location();
    const category = /shader|compile|linkProgram|WebGLProgram/i.test(text) ? 'SHADER_COMPILE_OR_LINK'
      : /INVALID_|GL_INVALID|WebGL:/i.test(text) ? 'GL_INVALID'
      : /WebXR|XR render/i.test(text) ? 'WEBXR_RENDER'
      : /404|Failed to load resource/i.test(text) ? 'LOCAL_RESOURCE_404'
      : /module|import/i.test(text) ? 'MODULE_LOAD' : 'UNCLASSIFIED_CONSOLE_ERROR';
    let script = 'unknown';
    try { script = new URL(location.url).pathname.split('/').at(-1) || 'document'; } catch { /* No script URL. */ }
    errors.push({ category, script, line: location.lineNumber ?? null });
  });
  await page.goto(`${devOrigin}/__vignette.html`);
  const result = await page.evaluate(async () => {
    const T = await import('/__vignette-module.js');
    const renderer = new T.WebGLRenderer({ antialias: false }); renderer.setSize(768, 256);
    const scene = new T.Scene(); scene.background = new T.Color(1, 1, 1);
    const viewer = new T.PerspectiveCamera(), vignette = new T.ImmersiveVignette(); scene.add(vignette.object);
    const eyes = [0, 1].map(index => {
      const eye = new T.PerspectiveCamera(134, 1.5, .03, 1000);
      eye.rotation.y = index ? -.12 : .12;
      eye.projectionMatrix.elements[8] = index ? -.15 : .13;
      eye.projectionMatrix.elements[9] = index ? -.035 : .045;
      eye.projectionMatrix.elements[4] = .025;
      eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert(); eye.updateMatrixWorld(true);
      eye.viewport = new T.Vector4(index * 384, 0, 384, 256); return eye;
    });
    const cameras = new T.ArrayCamera(eyes), target = new T.WebGLRenderTarget(768, 256), capture = target.clone();
    // Match WebXRManager r184: XR output targets carry the renderer output colour space.
    target.texture.colorSpace = renderer.outputColorSpace; target.isXRRenderTarget = true;
    renderer.xr.cameraAutoUpdate = false; renderer.xr.getCamera = () => cameras;
    renderer.xr.enabled = true; renderer.xr.isPresenting = true;
    const mesh = vignette.object, gl = renderer.getContext(), records = [], drawConditions = [], images = {};
    let beforeCalls = 0, beforeTriangles = 0;
    const originalBefore = mesh.onBeforeRender;
    mesh.onBeforeRender = function (...args) { originalBefore.apply(this, args); beforeCalls = renderer.info.render.calls; beforeTriangles = renderer.info.render.triangles; };
    mesh.onAfterRender = function (_renderer, _scene, camera) {
      drawConditions.push({ eye: eyes.indexOf(camera), vertices: mesh.geometry.drawRange.count,
        submitted: renderer.info.render.calls - beforeCalls, triangles: renderer.info.render.triangles - beforeTriangles, depthWrite: gl.getParameter(gl.DEPTH_WRITEMASK),
        viewport: Array.from(gl.getParameter(gl.VIEWPORT)), xrTarget: renderer.getRenderTarget()?.isXRRenderTarget === true });
    };
    const cameraSnapshots = eyes.map(eye => ({ projection: eye.projectionMatrix.toArray(), matrix: eye.matrixWorld.toArray() }));
    function draw(label, destination = target, camera = cameras) {
      renderer.setRenderTarget(destination); renderer.render(scene, camera);
      const pixels = new Uint8Array(destination.width * destination.height * 4);
      renderer.readRenderTargetPixels(destination, 0, 0, destination.width, destination.height, pixels);
      const samples = eyes.map((eye, index) => [0, 38, 55].map(degrees => {
        const angle = degrees * Math.PI / 180;
        const ray = new T.Vector3(Math.sin(angle), 0, -Math.cos(angle)).transformDirection(eye.matrixWorldInverse);
        const clip = new T.Vector4(ray.x, ray.y, ray.z, 1).applyMatrix4(eye.projectionMatrix); clip.multiplyScalar(1 / clip.w);
        const x = index * 384 + Math.floor((clip.x + 1) * 192), y = Math.floor((clip.y + 1) * 128);
        if (x < index * 384 || x >= (index + 1) * 384 || y < 0 || y >= 256) throw new Error('Pixel probe outside eye viewport');
        return { angle: degrees, pixel: [x, y], red: pixels[(y * 768 + x) * 4] };
      }));
      records.push({ label, samples, viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
        depthWrite: gl.getParameter(gl.DEPTH_WRITEMASK), drawCalls: renderer.info.render.calls, error: gl.getError() });
      if (['off', 'moving', 'stopped'].includes(label)) {
        const canvas = document.createElement('canvas'); canvas.width = destination.width; canvas.height = destination.height;
        const context = canvas.getContext('2d'), image = context.createImageData(canvas.width, canvas.height);
        const stride = canvas.width * 4;
        for (let y = 0; y < canvas.height; y++) image.data.set(pixels.subarray(y * stride, (y + 1) * stride), (canvas.height - y - 1) * stride);
        context.putImageData(image, 0, 0); images[label] = canvas.toDataURL('image/png');
      }
      return pixels;
    }
    const off = draw('off'); vignette.update(2, true, true, viewer); draw('moving');
    draw('capture', capture);
    const override = new T.MeshBasicMaterial(); scene.overrideMaterial = override; draw('override'); scene.overrideMaterial = null;
    renderer.xr.enabled = false; draw('non-xr', target, eyes[0]); renderer.xr.enabled = true;
    draw('resumed-after-zero-range');
    // A real transmissive material forces Three's separate transmission target pass.
    const glass = new T.Mesh(new T.PlaneGeometry(.05, .05), new T.MeshPhysicalMaterial({ transmission: 1, roughness: 0, thickness: .01 }));
    glass.position.set(0, 0, -2); scene.add(glass); draw('transmission'); scene.remove(glass);
    vignette.update(2, true, false, viewer); draw('stopped');
    vignette.update(.01, false, true, viewer); const disabled = draw('disabled');
    const offMatches = off.every((value, index) => value === disabled[index]);
    const cameraUnchanged = eyes.every((eye, index) => JSON.stringify(cameraSnapshots[index]) === JSON.stringify({
      projection: eye.projectionMatrix.toArray(), matrix: eye.matrixWorld.toArray() }));
    const info = { records, drawConditions, images, offMatches, cameraUnchanged, vertexCount: mesh.geometry.attributes.position.count,
      offVisible: mesh.visible, offVertices: mesh.geometry.drawRange.count, glRenderer: gl.getParameter(gl.RENDERER) };
    vignette.dispose(); glass.geometry.dispose(); glass.material.dispose(); override.dispose(); target.dispose(); capture.dispose(); renderer.dispose();
    return info;
  });
  const imageFiles = [];
  for (const [label, image] of Object.entries(result.images)) {
    const name = `direct-${label}-stereo.png`;
    await writeFile(join(evidenceDirectory, name), Buffer.from(image.split(',')[1], 'base64')); imageFiles.push(name);
  }
  delete result.images;
  await writeFile(join(evidenceDirectory, 'direct-pixels.json'), JSON.stringify({
    classSha256: sha256(await readFile(new URL('../src/xr/ImmersiveVignette.ts', import.meta.url))),
    conditions: 'Production TS class, Three r184, two real eye viewports, canted/asymmetric/sheared projections, resolved RGBA8 target readback', browserErrors: errors, imageFiles, ...result,
  }, null, 2));
  assert.deepEqual(errors, []); assert.equal(result.offMatches, true); assert.equal(result.cameraUnchanged, true);
  assert.equal(result.vertexCount, 3); assert.equal(result.offVisible, false); assert.equal(result.offVertices, 0);
  for (const record of result.records) {
    if (['off', 'stopped', 'disabled'].includes(record.label)) assert.equal(record.drawCalls, 0, record.label + ': hidden mask submits no draws');
    assert.equal(record.error, 0, record.label); assert.equal(record.depthWrite, true, 'Three restores depth writes after each scene');
    if (['moving', 'resumed-after-zero-range', 'transmission'].includes(record.label)) {
      for (const samples of record.samples) {
        assert.ok(samples[0].red >= 250, `${record.label}: head centre stays transparent`);
        assert.ok(samples[1].red > 10 && samples[1].red < 245, `${record.label}: soft transition has intermediate luminance`);
        assert.ok(samples[2].red <= 5, `${record.label}: outer periphery becomes black`);
      }
      assert.deepEqual(record.viewport, [384, 0, 384, 256]);
    }
    if (['off', 'capture', 'override', 'non-xr', 'stopped', 'disabled'].includes(record.label))
      assert.ok(record.samples.flat().every(sample => sample.red >= 250), `${record.label}: no mask in capture/off target`);
  }
  assert.ok(result.drawConditions.filter(draw => draw.triangles > 0).every(draw => draw.xrTarget && draw.vertices === 3 && draw.depthWrite === false));
  assert.ok(result.drawConditions.some(draw => draw.vertices === 0 && draw.triangles === 0));
});

function installVignetteObservation() {
  const observed = new WeakSet();
  window.vignetteEvidence = { draws: [0, 0], drawConditions: [], states: [] };
  window.vignetteProbeHook = app => {
    const p = window.vignetteEvidence, renderer = app.renderer, mesh = app.xr.rig.getObjectByName('immersive-locomotion-vignette');
    window.vignetteProbe = { app, renderer, xr: app.xr, controls: app.controls, scene: app.world.scene, mesh };
    if (!mesh || observed.has(mesh)) return; observed.add(mesh);
    const before = mesh.onBeforeRender, after = mesh.onAfterRender;
    let triangles = 0;
    mesh.onBeforeRender = function (...args) { before.apply(this, args); triangles = renderer.info.render.triangles; };
    mesh.onAfterRender = function (...args) {
      after.apply(this, args);
      if (renderer.info.render.triangles <= triangles) return;
      const camera = args[2], eye = renderer.xr.getCamera().cameras.indexOf(camera);
      if (eye < 0 || eye > 1 || !renderer.xr.enabled || !renderer.xr.isPresenting) return;
      p.draws[eye]++;
      if (p.drawConditions.length < 8) p.drawConditions.push({ eye, frame: window.xrFixture.frames,
        strength: mesh.material.uniforms.strength.value, vertices: mesh.geometry.drawRange.count,
        viewport: Array.from(renderer.getContext().getParameter(renderer.getContext().VIEWPORT)),
        xrTarget: renderer.getRenderTarget()?.isXRRenderTarget === true });
    };
  };
}

for (const layerType of ['base', 'projection']) test(`production ${layerType} XR toggles, locomotion and lifecycle leave no residual mask`, { timeout: 180_000 }, async t => {
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
  const page = await context.newPage(); page.setDefaultTimeout(30_000);
  const evidence = { layerType, bundles: [], states: [], errors: [], conditions: 'Built application; real controller fixture; actual per-eye shader draw observations; no personal browser' };
  page.on('pageerror', () => evidence.errors.push('PAGE_ERROR'));
  await context.addInitScript(installSimulatedXR, { layerType, eyeWidth: 320, eyeHeight: 320 });
  await context.addInitScript(installVignetteObservation);
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length - 1, 1, 'The existing render boundary must be unique');
    const body = source.replace(marker, 'window.vignetteProbeHook?.(this),' + marker);
    evidence.bundles.push({ path: new URL(route.request().url()).pathname, sourceSha256: sha256(source), observedSha256: sha256(body) });
    await route.fulfill({ response, body });
  });
  async function record(label) {
    const state = await page.evaluate(label => {
      const p = window.vignetteProbe, mesh = p.mesh, fixture = window.xrFixture;
      return { label, strength: mesh.material.uniforms.strength.value, visible: mesh.visible, vertices: mesh.geometry.drawRange.count,
        position: p.app.camera.position.toArray(), draws: window.vignetteEvidence.draws.slice(), frame: fixture.frames,
        session: fixture.requests, tracked: p.xr.hasTracking, menu: p.xr.menuOpen, url: location.search };
    }, label); evidence.states.push(state); return state;
  }
  async function requireClear(label) {
    await page.waitForFunction(() => window.vignetteProbe?.mesh.material.uniforms.strength.value === 0);
    const state = await record(label); assert.equal(state.visible, false); assert.equal(state.vertices, 0); return state;
  }
  const mutate = change => page.evaluate(change => window.xrFixture.mutate(change), change);
  let movementScreenshot = false;
  async function move() {
    await mutate({ side: 'left', axes: [0, 0], frames: 4 });
    await page.waitForFunction(() => !window.xrFixture.ui.handheld.rearming && !window.xrFixture.ui.open);
    const baseline = await record('before-move');
    await mutate({ side: 'left', axes: [0, -.65], frames: 6 });
    await page.waitForFunction(() => window.vignetteProbe.mesh.material.uniforms.strength.value > .05);
    const actual = await record('moving');
    if (!movementScreenshot) {
      await page.screenshot({ path: join(evidenceDirectory, `${layerType}-production-moving.png`) });
      movementScreenshot = true;
    }
    assert.ok(actual.position.some((value, axis) => Math.abs(value - baseline.position[axis]) > .001), 'Actual controller input moved the application camera');
    await page.waitForFunction(before => window.vignetteEvidence.draws.every((value, eye) => value > before[eye]), baseline.draws);
  }
  t.after(async () => {
    if (!page.isClosed()) evidence.drawConditions = await page.evaluate(() => window.vignetteEvidence?.drawConditions ?? []).catch(() => []);
    try { await writeFile(join(evidenceDirectory, `${layerType}-lifecycle.json`), JSON.stringify(evidence, null, 2)); } finally { await context.close(); }
  });
  await page.goto(`${origin}/?world=coast&place=inlet&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => Boolean(window.vignetteProbe?.mesh));
  await openView(page, 'preferences.xr');
  assert.equal(await uiControl(page, 'xr.comfort.vignette').getAttribute('aria-pressed'), 'false');
  await uiControl(page, 'xr.comfort.vignette').click();
  assert.equal(await uiControl(page, 'xr.comfort.vignette').getAttribute('aria-pressed'), 'true');
  await closeWorkspace(page); await page.reload({ waitUntil: 'commit' });
  await openView(page, 'preferences.xr');
  assert.equal(await uiControl(page, 'xr.comfort.vignette').getAttribute('aria-pressed'), 'true', 'Enabled preference survives reload');
  await closeWorkspace(page); await startXR(page);
  await page.waitForFunction(() => window.xrFixture.frames >= 5 && !window.xrFixture.ui.handheld.rearming);
  await requireClear('entered-stationary');
  await mutate({ head: { x: .15, yaw: .3, pitch: -.1 }, frames: 8 }); await requireClear('physical-head-only');
  await move(); await mutate({ side: 'left', axes: [0, 0], frames: 2 }); await requireClear('stopped');
  await move(); await mutate({ side: 'left', button: 4, pressed: true, frames: 1 }); await requireClear('menu-opened');
  await mutate({ side: 'left', button: 4, pressed: false, axes: [0, 0], frames: 3 }); await openXRHome(page);
  await selectXRTarget(page, 'nav.preferences'); await selectXRTarget(page, 'nav.preferences.xr');
  await selectXRTarget(page, 'xr.comfort.vignette'); await requireClear('disabled-through-xr-ui');
  assert.equal(await page.evaluate(() => window.vignetteProbe.xr.readInteractionPreferences().vignette), false);
  await selectXRTarget(page, 'xr.comfort.vignette'); await selectXRTarget(page, 'ui.close');
  await move(); await mutate({ head: { tracked: false }, frames: 2 }); await requireClear('tracking-lost');
  await mutate({ head: { tracked: true }, side: 'left', axes: [0, 0], frames: 5 }); await requireClear('tracking-restored');
  await move(); await mutate({ visibility: 'visible-blurred', frames: 2 }); await requireClear('visibility-lost');
  await mutate({ visibility: 'visible', side: 'left', axes: [0, 0], frames: 5 });
  await move(); await page.evaluate(() => window.xrFixture.session.end()); await requireClear('session-ended');
  await startXR(page); await mutate({ frames: 6 }); await requireClear('session-reentered');
  await move();
  const relocation = await page.evaluate(() => {
    const p = window.vignetteProbe; p.app.goTo('coast', 'forest');
    return { strength: p.mesh.material.uniforms.strength.value, visible: p.mesh.visible, vertices: p.mesh.geometry.drawRange.count };
  });
  assert.deepEqual(relocation, { strength: 0, visible: false, vertices: 0 });
  await mutate({ side: 'left', axes: [0, 0], frames: 5 }); await requireClear('world-relocated');
  assert.deepEqual(evidence.errors, []);
});

// Additional conditions are separate from the already accepted base/projection lifecycle cases.
test('production projection XR reference, blocked, snap, vertical and scene exchange', { timeout: 240_000 }, async t => {
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
  const page = await context.newPage(); page.setDefaultTimeout(30_000);
  const evidence = { bundles: [], states: [], errors: [],
    conditions: 'Built app/controller input. Blocked-input contrast temporarily replaces only navigation blocking callbacks; it does not represent a measured physical wall. World loading has a 90-second bound.' };
  page.on('pageerror', () => evidence.errors.push('PAGE_ERROR'));
  await context.addInitScript(installSimulatedXR, { layerType: 'projection', eyeWidth: 320, eyeHeight: 320 });
  await context.addInitScript(installVignetteObservation);
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length - 1, 1);
    const body = source.replace(marker, 'window.vignetteProbeHook?.(this),' + marker);
    evidence.bundles.push({ path: new URL(route.request().url()).pathname, sourceSha256: sha256(source), observedSha256: sha256(body) });
    await route.fulfill({ response, body });
  });
  const mutate = change => page.evaluate(change => window.xrFixture.mutate(change), change);
  async function snapshot(label) {
    const value = await page.evaluate(label => {
      const p = window.vignetteProbe;
      return { label, strength: p.mesh.material.uniforms.strength.value, visible: p.mesh.visible,
        vertices: p.mesh.geometry.drawRange.count, position: p.app.camera.position.toArray(), rigYaw: p.xr.rig.rotation.y,
        movement: p.controls.currentMovement, frame: window.xrFixture.frames, session: window.xrFixture.requests, url: location.search };
    }, label); evidence.states.push(value); return value;
  }
  async function clear(label) {
    await page.waitForFunction(() => window.vignetteProbe?.mesh.material.uniforms.strength.value === 0);
    const value = await snapshot(label); assert.equal(value.visible, false); assert.equal(value.vertices, 0); return value;
  }
  async function neutral() {
    await mutate({ side: 'left', axes: [0, 0], frames: 3 });
    await mutate({ side: 'right', axes: [0, 0], frames: 3 });
    await page.waitForFunction(() => !window.xrFixture.ui.handheld.rearming);
  }
  async function moving() {
    await neutral(); await mutate({ side: 'left', axes: [0, -.65], frames: 6 });
    await page.waitForFunction(() => window.vignetteProbe.mesh.material.uniforms.strength.value > .05);
    await snapshot('moving');
  }
  t.after(async () => {
    try {
      if (!page.isClosed()) evidence.drawConditions = await page.evaluate(() => window.vignetteEvidence.drawConditions).catch(() => []);
      await writeFile(join(evidenceDirectory, 'projection-extended-lifecycle.json'), JSON.stringify(evidence, null, 2));
    } finally { await context.close(); }
  });
  await page.goto(`${origin}/?world=coast&place=inlet&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => Boolean(window.vignetteProbe?.mesh));
  await openView(page, 'preferences.xr'); await uiControl(page, 'xr.comfort.vignette').click(); await closeWorkspace(page);
  await startXR(page); await neutral(); await clear('extended-entry');
  const beforeBlock = await snapshot('before-controlled-block');
  await page.evaluate(() => {
    const p = window.vignetteProbe; window.vignetteOriginalNavigation = p.controls.navigation;
    p.controls.navigation = { ...p.controls.navigation, blocksWalking: () => true, blocksFlight: () => true };
  });
  try {
    await mutate({ side: 'left', axes: [0, -.8], frames: 8 });
    const blocked = await clear('controlled-navigation-rejected-movement');
    assert.ok(blocked.position.every((value, axis) => Math.abs(value - beforeBlock.position[axis]) < 1e-6));
  } finally {
    await mutate({ side: 'left', axes: [0, 0], frames: 3 });
    await page.evaluate(() => { window.vignetteProbe.controls.navigation = window.vignetteOriginalNavigation; delete window.vignetteOriginalNavigation; });
  }
  const beforeSnap = await snapshot('before-snap-only');
  await mutate({ side: 'right', axes: [.9, 0], frames: 3 });
  const snapped = await clear('snap-only'); assert.ok(Math.abs(snapped.rigYaw - beforeSnap.rigYaw) > .2);
  assert.ok(snapped.position.every((value, axis) => Math.abs(value - beforeSnap.position[axis]) < 1e-6));
  await moving();
  await page.screenshot({ path: join(evidenceDirectory, 'projection-production-moving.png') });
  await mutate({ resetReference: true, frames: 2 }); await clear('reference-reset-with-stick-held'); await neutral();
  // Actual configured controller buttons: left Y toggles flight; right A supplies upward movement.
  await mutate({ side: 'left', button: 5, pressed: true, frames: 1 });
  await mutate({ side: 'left', button: 5, pressed: false, frames: 3 });
  const beforeVertical = await snapshot('before-artificial-ascent'); assert.equal(beforeVertical.movement, 'flight');
  await mutate({ side: 'right', button: 4, pressed: true, frames: 6 });
  await page.waitForFunction(() => window.vignetteProbe.mesh.material.uniforms.strength.value > .05);
  const vertical = await snapshot('artificial-ascent'); assert.ok(vertical.position[1] > beforeVertical.position[1] + .01);
  await page.evaluate(() => {
    window.vignetteOldScene = window.vignetteProbe.scene; window.vignetteOldSession = window.xrFixture.session;
    window.vignetteProbe.app.goTo('overlook', 'main-deck');
  });
  await page.waitForFunction(() => window.vignetteProbe?.scene !== window.vignetteOldScene
    && new URL(location.href).searchParams.get('world') === 'overlook' && window.vignetteProbe.xr.hasTracking,
  undefined, { timeout: 90_000 });
  const exchanged = await page.evaluate(() => ({ sceneChanged: window.vignetteProbe.scene !== window.vignetteOldScene,
    sessionRetained: window.xrFixture.session === window.vignetteOldSession }));
  assert.deepEqual(exchanged, { sceneChanged: true, sessionRetained: true }); evidence.exchange = exchanged;
  await clear('actual-world-scene-exchange-with-button-held');
  await mutate({ side: 'right', button: 4, pressed: false, frames: 5 }); await clear('new-world-neutral');
  assert.deepEqual(evidence.errors, []);
});

test('effect-only vignette reports isolated stereo submission and optional GPU timing', { timeout: 180_000 }, async t => {
  const context = await browser.newContext(); t.after(() => context.close()); const page = await context.newPage();
  await page.goto(`${devOrigin}/__vignette.html`);
  const result = await page.evaluate(async requestedBackend => {
    const T = await import('/__vignette-module.js'), renderer = new T.WebGLRenderer({ antialias: false });
    const scene = new T.Scene(); scene.background = new T.Color(1, 1, 1);
    const viewer = new T.PerspectiveCamera(), vignette = new T.ImmersiveVignette(); scene.add(vignette.object);
    const eyes = [new T.PerspectiveCamera(), new T.PerspectiveCamera()], camera = new T.ArrayCamera(eyes);
    renderer.xr.enabled = true; renderer.xr.isPresenting = true; renderer.xr.cameraAutoUpdate = false; renderer.xr.getCamera = () => camera;
    renderer.info.autoReset = false;
    const gl = renderer.getContext(), timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    const rendererName = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    const results = [];
    for (const [eyeWidth, eyeHeight] of [[480, 480], [1600, 1800]]) {
      // The isolated manager has no real XR framebuffer owner; size before enabling its simulated presentation.
      renderer.xr.isPresenting = false; renderer.setSize(eyeWidth * 2, eyeHeight); renderer.xr.isPresenting = true;
      const target = new T.WebGLRenderTarget(eyeWidth * 2, eyeHeight, { colorSpace: renderer.outputColorSpace }); target.isXRRenderTarget = true;
      renderer.setRenderTarget(target);
      eyes.forEach((eye, index) => {
        eye.fov = 100; eye.aspect = eyeWidth / eyeHeight; eye.updateProjectionMatrix(); eye.updateMatrixWorld(true);
        eye.viewport = new T.Vector4(index * eyeWidth, 0, eyeWidth, eyeHeight);
      });
      for (const enabled of [true, false]) {
        vignette.update(3, enabled, enabled, viewer); for (let warm = 0; warm < 12; warm++) renderer.render(scene, camera);
      }
      for (const enabled of [false, true]) {
        vignette.update(3, enabled, enabled, viewer); renderer.info.reset();
        const observedDimensions = { framebuffer: [target.width, target.height],
          drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight],
          actualViewport: Array.from(gl.getParameter(gl.VIEWPORT)), scissorTest: gl.getParameter(gl.SCISSOR_TEST) };
        const query = timer ? gl.createQuery() : null, durations = [];
        if (query) gl.beginQuery(timer.TIME_ELAPSED_EXT, query);
        // No readback, GL state queries, screenshots or timer polling inside this measured interval.
        for (let frame = 0; frame < 40; frame++) {
          const start = performance.now(); renderer.render(scene, camera); durations.push(performance.now() - start);
        }
        if (query) gl.endQuery(timer.TIME_ELAPSED_EXT);
        let available = false;
        if (query) for (let attempt = 0; attempt < 120; attempt++) {
          await new Promise(resolve => requestAnimationFrame(resolve));
          if (gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) { available = true; break; }
        }
        const disjoint = timer ? Boolean(gl.getParameter(timer.GPU_DISJOINT_EXT)) : null;
        const gpuMillisecondsPerRender = query && available && !disjoint ? gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 / 40 : null;
        if (query) gl.deleteQuery(query);
        durations.sort((a, b) => a - b);
        results.push({ eyeWidth, eyeHeight, ...observedDimensions, enabled, renders: 40,
          cpuSubmitMilliseconds: { median: durations[20], p95: durations[37], total: durations.reduce((sum, value) => sum + value, 0) },
          gpuMillisecondsPerRender, timerExtension: Boolean(timer), queryAvailable: available, disjoint,
          calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, glError: gl.getError() });
      }
      target.dispose();
    }
    vignette.dispose(); renderer.dispose();
    return { requestedBackend, rendererName, softwareRenderer: /swiftshader|llvmpipe|software/i.test(rendererName), results };
  }, process.env.XR_BROWSER_GPU ?? 'software');
  await writeFile(join(evidenceDirectory, 'effect-only-performance.json'), JSON.stringify({
    conditions: 'Effect-only white background, production TS class, 12 warm renders per state; 40 renders per off/on; CPU submission timing, not full-scene FPS or HMD performance. GPU timer is optional and rejected on disjoint.',
    classSha256: sha256(await readFile(new URL('../src/xr/ImmersiveVignette.ts', import.meta.url))), ...result,
  }, null, 2));
  for (const record of result.results) {
    assert.deepEqual(record.framebuffer, [record.eyeWidth * 2, record.eyeHeight]);
    assert.deepEqual(record.drawingBuffer, [record.eyeWidth * 2, record.eyeHeight]);
    assert.deepEqual(record.actualViewport, [record.eyeWidth, 0, record.eyeWidth, record.eyeHeight]);
    assert.equal(record.scissorTest, false);
    assert.equal(record.glError, 0); assert.equal(record.calls, record.enabled ? 80 : 0); assert.equal(record.triangles, record.enabled ? 80 : 0);
    assert.ok(Number.isFinite(record.cpuSubmitMilliseconds.median));
    if (record.gpuMillisecondsPerRender !== null) assert.ok(Number.isFinite(record.gpuMillisecondsPerRender) && record.gpuMillisecondsPerRender >= 0);
  }
});

// This capture is restricted to this test's public, closed coast scene. It does not extend the UI capture allowlist.
test('production projection layer scene pixels show the vignette over actual stereo world output', { timeout: 120_000 }, async t => {
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } });
  const page = await context.newPage(); page.setDefaultTimeout(30_000);
  const evidence = { bundles: [], captures: [], errors: [],
    conditions: 'Fresh isolated context; fixed public coast/inlet/day scene, all menus and dialogs closed. Real projection layer color texture, read only after main renderer.render returned and MSAA resolved. Not a canvas screenshot or a UI allowlist capture.' };
  page.on('pageerror', () => evidence.errors.push('PAGE_ERROR'));
  await context.addInitScript(installSimulatedXR, { layerType: 'projection', eyeWidth: 320, eyeHeight: 320 });
  await context.addInitScript(installVignetteObservation);
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length - 1, 1);
    const body = source.replace(marker, 'window.vignetteProbeHook?.(this),' + marker);
    evidence.bundles.push({ path: new URL(route.request().url()).pathname, sourceSha256: sha256(source), observedSha256: sha256(body) });
    await route.fulfill({ response, body });
  });
  t.after(async () => {
    try { await writeFile(join(evidenceDirectory, 'projection-scene-readback.json'), JSON.stringify(evidence, null, 2)); }
    finally { await context.close(); }
  });
  const capture = async label => {
    const result = await page.evaluate(label => new Promise((resolve, reject) => {
      const p = window.vignetteProbe, renderer = p.renderer, canvas = renderer.domElement;
      function read(event) {
        if (event.detail.phase !== 'after') return;
        canvas.removeEventListener('lumen-xr-frame-observation', read);
        try {
          const url = new URL(location.href), fixture = window.xrFixture;
          const sceneSafe = url.searchParams.get('world') === 'coast' && url.searchParams.get('place') === 'inlet'
            && url.searchParams.get('time') === 'day' && p.scene === window.vignetteProbe.scene
            && p.xr.menuOpen === false && fixture.ui?.open === false && p.app.uiHost !== undefined
            && p.app.uiHost.active === false && p.app.uiHost.readView() === undefined && p.app.uiHost.modalOpen === false
            && document.querySelectorAll('dialog[open]').length === 0;
          if (!sceneSafe) throw new Error('SCENE_READBACK_CLOSED_PUBLIC_SCENE_REQUIRED');
          const manager = renderer.xr, frame = manager.getFrame(), reference = manager.getReferenceSpace();
          const pose = frame?.getViewerPose(reference), binding = manager.getBinding(), layer = manager.getBaseLayer();
          if (!pose || !binding || !layer || pose.views.length !== 2) throw new Error('SCENE_READBACK_PROJECTION_REQUIRED');
          const images = pose.views.map(view => binding.getViewSubImage(layer, view));
          if (!images[0].colorTexture || images[0].colorTexture !== images[1].colorTexture) throw new Error('SCENE_READBACK_SHARED_STEREO_TEXTURE_REQUIRED');
          const gl = renderer.getContext(), width = layer.textureWidth, height = layer.textureHeight;
          const before = { draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
            readBuffer: gl.getParameter(gl.READ_BUFFER), viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
            scissorTest: gl.getParameter(gl.SCISSOR_TEST), depthWrite: gl.getParameter(gl.DEPTH_WRITEMASK) };
          const errorBeforeRead = gl.getError(), framebuffer = gl.createFramebuffer();
          let pixels, framebufferStatus, errorAfterRead;
          try {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer);
            gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, images[0].colorTexture, 0);
            gl.readBuffer(gl.COLOR_ATTACHMENT0); framebufferStatus = gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER);
            pixels = new Uint8Array(width * height * 4);
            gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels); errorAfterRead = gl.getError();
          } finally {
            gl.bindFramebuffer(gl.READ_FRAMEBUFFER, before.read); gl.readBuffer(before.readBuffer); gl.deleteFramebuffer(framebuffer);
          }
          const afterViewport = Array.from(gl.getParameter(gl.VIEWPORT));
          const stateRestored = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) === before.draw
            && gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) === before.read && gl.getParameter(gl.READ_BUFFER) === before.readBuffer
            && afterViewport.every((value, index) => value === before.viewport[index])
            && gl.getParameter(gl.SCISSOR_TEST) === before.scissorTest && gl.getParameter(gl.DEPTH_WRITEMASK) === before.depthWrite;
          const errorAfterRestore = gl.getError(), output = document.createElement('canvas'); output.width = width; output.height = height;
          const context = output.getContext('2d'), image = context.createImageData(width, height), stride = width * 4;
          for (let y = 0; y < height; y++) image.data.set(pixels.subarray(y * stride, (y + 1) * stride), (height - y - 1) * stride);
          context.putImageData(image, 0, 0);
          let minimum = 255, maximum = 0;
          for (let index = 0; index < pixels.length; index += 4) for (let channel = 0; channel < 3; channel++) {
            minimum = Math.min(minimum, pixels[index + channel]); maximum = Math.max(maximum, pixels[index + channel]);
          }
          resolve({ label, sceneSafe, width, height, frame: fixture.frames + 1, appFrame: event.detail.frameId,
            strength: p.mesh.material.uniforms.strength.value, vertices: p.mesh.geometry.drawRange.count,
            viewports: images.map((image, index) => ({ eye: pose.views[index].eye, ...image.viewport })),
            actualViewport: afterViewport, framebufferStatus, errorBeforeRead, errorAfterRead, errorAfterRestore,
            stateRestored, minimum, maximum, resolvedProjectionTexture: true, png: output.toDataURL('image/png') });
        } catch { reject(new Error('SCENE_READBACK_FAILED')); }
      }
      canvas.addEventListener('lumen-xr-frame-observation', read);
    }), label);
    const { png, ...metadata } = result, image = Buffer.from(png.split(',')[1], 'base64');
    const filename = `projection-scene-${label}-stereo.png`; await writeFile(join(evidenceDirectory, filename), image);
    evidence.captures.push({ ...metadata, filename, pngSha256: sha256(image) });
    assert.equal(result.sceneSafe, true); assert.equal(result.stateRestored, true); assert.equal(result.resolvedProjectionTexture, true);
    assert.equal(result.width, 640); assert.equal(result.height, 320); assert.equal(result.framebufferStatus, 36053);
    assert.equal(result.errorBeforeRead, 0); assert.equal(result.errorAfterRead, 0); assert.equal(result.errorAfterRestore, 0);
    assert.deepEqual(result.viewports, [{ eye: 'left', x: 0, y: 0, width: 320, height: 320 }, { eye: 'right', x: 320, y: 0, width: 320, height: 320 }]);
    assert.ok(result.maximum - result.minimum > 20, 'The actual world output has visible scene variation');
    return result;
  };
  await page.goto(`${origin}/?world=coast&place=inlet&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => Boolean(window.vignetteProbe?.mesh));
  await startXR(page);
  await page.waitForFunction(() => window.xrFixture.frames > 5 && !window.xrFixture.ui.handheld.rearming && !window.xrFixture.ui.open);
  const off = await capture('off'); assert.equal(off.strength, 0); assert.equal(off.vertices, 0);
  await openXRHome(page); await selectXRTarget(page, 'nav.preferences'); await selectXRTarget(page, 'nav.preferences.xr');
  await selectXRTarget(page, 'xr.comfort.vignette'); await selectXRTarget(page, 'ui.close');
  await page.evaluate(() => window.xrFixture.mutate({ side: 'left', axes: [0, 0], frames: 4 }));
  await page.evaluate(() => window.xrFixture.mutate({ side: 'left', axes: [0, -.65], frames: 6 }));
  await page.waitForFunction(() => window.vignetteProbe.mesh.material.uniforms.strength.value > .85);
  const moving = await capture('moving'); assert.ok(moving.strength > .85); assert.equal(moving.vertices, 3);
  await page.evaluate(() => window.xrFixture.mutate({ side: 'left', axes: [0, 0], frames: 2 }));
  await page.waitForFunction(() => window.vignetteProbe.mesh.material.uniforms.strength.value === 0);
  const stopped = await capture('stopped'); assert.equal(stopped.strength, 0); assert.equal(stopped.vertices, 0);
  assert.deepEqual(evidence.errors, []);
});
