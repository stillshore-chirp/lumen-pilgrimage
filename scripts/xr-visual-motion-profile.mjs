import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { enterVisualSyntheticXR, observeVisualConsole } from './xr-visual-session-entry.mjs';
import { installXRVisualStateProfile } from './xr-visual-state-profile.mjs';
import { observeMotionMediaPeers, prepareMotionSharedMedia } from './xr-visual-shared-media.mjs';

// Derives the async timer/isolated-fixture method from xr-light-parity-performance.mjs.
// node --experimental-transform-types scripts/xr-visual-motion-profile.mjs
// No native XR, OS media, readPixels, gl.finish or screenshots. Callback cadence is
// synthetic browser RAF; it is never labelled as HMD display FPS.
const root = resolve(process.env.XR_MOTION_BUILD_ROOT ?? '.');
const originOverride = process.env.XR_MOTION_ORIGIN;
if (originOverride) assert.match(originOverride, /^http:\/\/127\.0\.0\.1:\d+$/);
const output = resolve(process.env.XR_MOTION_OUTPUT ?? `node_modules/.cache/lumen-local-setup/vr-usability/global-motion-${Date.now()}`);
const world = process.env.XR_MOTION_WORLD ?? 'residence';
assert.ok(['residence', 'cinema', 'atrium'].includes(world));
const place = { residence: 'living-theater', cinema: 'center', atrium: 'concourse' }[world];
const choices = (name, fallback, allowed) => {
  const values = [...new Set((process.env[name] ?? fallback).split(','))];
  assert.ok(values.length && values.every(value => allowed.includes(value))); return values;
};
const qualities = choices('XR_MOTION_QUALITIES', 'light', ['high', 'light']);
const mirrors = choices('XR_MOTION_MIRRORS', 'on', ['on', 'off']);
const clocks = choices('XR_MOTION_CLOCKS', 'normal', ['normal', 'frozen']);
const samples = Number(process.env.XR_MOTION_FRAMES ?? 60), warmFrames = 60, correctnessFrames = 12;
const eyeWidth = Number(process.env.XR_MOTION_EYE_WIDTH ?? 2064), eyeHeight = Number(process.env.XR_MOTION_EYE_HEIGHT ?? 2272);
const subpassTimers = process.env.XR_MOTION_SUBPASS_TIMERS === '1';
const stateProfile = process.env.XR_MOTION_STATE_PROFILE === '1';
const media = process.env.XR_MOTION_MEDIA ?? 'none';
assert.ok(['none', 'synthetic-1080p'].includes(media));
if (media !== 'none') assert.ok(world === 'cinema' && qualities.length === 1 && qualities[0] === 'high'
  && mirrors.length === 1 && mirrors[0] === 'on' && clocks.length === 1 && clocks[0] === 'normal');
assert.ok(process.env.XR_MOTION_SUBPASS_TIMERS === undefined || ['0', '1'].includes(process.env.XR_MOTION_SUBPASS_TIMERS));
assert.ok(process.env.XR_MOTION_STATE_PROFILE === undefined || ['0', '1'].includes(process.env.XR_MOTION_STATE_PROFILE));
assert.ok(Number.isSafeInteger(samples) && samples >= 60 && samples <= 120);
assert.ok([eyeWidth, eyeHeight].every(value => Number.isSafeInteger(value) && value >= 320 && value <= 2500));
const hash = value => createHash('sha256').update(value).digest('hex');

function instrument(config) {
  const p = window.xrMotion = { ready: false, failure: null, active: false, rows: [], correctness: [], phase: 'setup' };
  const maxDelta = (a, b) => Math.max(...a.map((value, index) => Math.abs(value - b[index])));
  window.xrMotionHook = app => {
    if (p.ready) return;
    p.ready = true; p.app = app;
    const r = app.renderer, gl = r.getContext(), scene = app.world.scene;
    // Startup-only whitelist. Legacy baseline builds have no inventory; never
    // serialize scene objects, names, IDs, coordinates or arbitrary userData.
    const inventories = [];
    scene.traverse(object => { if (object.userData.atriumBatchInventory) inventories.push(object.userData.atriumBatchInventory); });
    if (inventories.length > 1) throw Error('BATCH_INVENTORY_SCOPE');
    p.atriumBatchInventory = null;
    if (inventories.length === 1) {
      const select = (value, keys) => Object.fromEntries(keys.map(key => {
        if (!Number.isSafeInteger(value?.[key]) || value[key] < 0) throw Error('BATCH_INVENTORY_VALUE');
        return [key, value[key]];
      }));
      const value = inventories[0], meshKeys = ['meshes', 'instancedMeshes', 'materials', 'geometries', 'logicalVertices', 'logicalIndices', 'geometryBufferBytes'];
      const groupKeys = ['groups', 'mergeableGroups', 'meshes', 'drawReduction'];
      p.atriumBatchInventory = { before: select(value.before, meshKeys), after: select(value.after, meshKeys),
        originalGrouping: select(value.originalGrouping, groupKeys), grouping: select(value.grouping, groupKeys) };
    }
    p.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const resources = () => ({ programs: r.info.programs.length, geometries: r.info.memory.geometries, textures: r.info.memory.textures });
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    p.software = debug ? /SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null;
    p.disjointBefore = null; p.contextLost = false;
    r.domElement.addEventListener('webglcontextlost', () => { p.contextLost = true; p.failure = 'CONTEXT_LOST'; });
    const update = app.world.update, prepare = app.world.prepareRender, render = r.render, copy = app.immersiveMirror.copy;
    app.world.update = function(elapsed, viewer) {
      const seconds = config.clock === 'frozen' ? 42 : elapsed;
      if (p.current) p.current.worldSeconds = seconds;
      return update.call(this, seconds, viewer);
    };
    app.world.prepareRender = function(...args) {
      p.presentation?.forEach(object => { object.visible = false; });
      if (p.current) { p.current.updateMs = performance.now() - p.cpuStart; p.prepareStart = performance.now(); }
      return prepare?.apply(this, args);
    };
    const endGPU = () => { if (p.activeGPU) { gl.endQuery(p.timer.TIME_ELAPSED_EXT); p.activeGPU = false; } };
    const startGPU = phase => {
      if (!p.timer || !p.current) return;
      let query;
      if (config.subpassTimers) {
        const index = p.segmentCounts[p.rows.length]++;
        if (index >= 48) throw Error('QUERY_SEGMENT_BUDGET');
        const entry = p.queryPools[p.rows.length][index]; entry.phase = phase; query = entry.query;
      } else query = p.querySets[p.rows.length][phase];
      gl.beginQuery(p.timer.TIME_ELAPSED_EXT, query); p.activeGPU = true; p.activePhase = phase;
    };
    r.render = function(sceneArg, camera) {
      const main = !p.inMain && sceneArg === scene && this.xr.enabled && this.xr.isPresenting && this.getRenderTarget()?.isXRRenderTarget;
      if (!main) {
        if (p.current && sceneArg === scene) p.current.nestedWorldRenders++;
        if (!p.current || !p.inMain || !config.subpassTimers) return render.call(this, sceneArg, camera);
        const material = sceneArg.overrideMaterial ?? (sceneArg.children.length === 1 ? sceneArg.children[0].material : undefined);
        const phase = material?.name === 'Residence near occlusion normal and depth' ? 'ao-depth'
          : material?.name === 'Residence near occlusion integration' ? 'ao-integrate'
            : material?.name === 'Residence near occlusion reconstruction' ? 'ao-filter'
              : sceneArg === scene ? 'reflection-world' : 'auxiliary-other';
        const outer = p.activePhase; endGPU(); startGPU(phase);
        try { return render.call(this, sceneArg, camera); }
        finally { endGPU(); startGPU(outer); }
      }
      p.inMain = true;
      if (p.current) {
        p.current.mainPasses++;
        const now = performance.now(); p.current.prepareMs = now - p.prepareStart;
        endGPU(); startGPU('main'); p.mainStart = performance.now();
      }
      try { return render.call(this, sceneArg, camera); }
      finally {
        if (p.current) { p.current.mainMs = performance.now() - p.mainStart; endGPU(); }
        p.inMain = false;
      }
    };
    app.immersiveMirror.copy = function(frame) {
      if (p.current) { startGPU('mirror'); p.mirrorStart = performance.now(); }
      let copied = false;
      try { if (config.mirror === 'on') copied = copy.call(this, frame); return copied; }
      finally {
        if (p.current) { p.current.mirrorMs = performance.now() - p.mirrorStart;
          p.current.mirrorCopied = copied; endGPU(); startGPU('tail'); }
      }
    };
    p.stateProfile = config.stateProfile ? window.createXRVisualStateProfile(r, scene, app.immersiveMirror) : undefined;
    p.presentation = [app.xr.vignette.object, ...(app.xr.menu?.elements ?? [])];
    // Install draw hooks outside timing. Synchronous GPU uniforms
    // are inspected only in the separate correctness phase, never measured frames.
    scene.traverse(receiver => {
      if (!receiver.isMesh || !(Array.isArray(receiver.material) ? receiver.material : [receiver.material])
        .some(material => material.isMeshStandardMaterial)) return;
      const after = receiver.onAfterRender;
      receiver.onAfterRender = function(renderer, sceneArg, camera, geometry, material, ...rest) {
        after.call(this, renderer, sceneArg, camera, geometry, material, ...rest);
        if (p.phase !== 'correctness' || !renderer.xr.enabled || !renderer.getRenderTarget()?.isXRRenderTarget) return;
        const eye = r.xr.getCamera().cameras.indexOf(camera); if (eye < 0 || p.gpuEyes[eye]) return;
        const program = gl.getParameter(gl.CURRENT_PROGRAM), values = {};
        for (const name of ['viewMatrix', 'projectionMatrix']) {
          const location = gl.getUniformLocation(program, name);
          const value = location === null ? null : gl.getUniform(program, location);
          values[name] = value === null ? null : Array.from(value);
        }
        p.gpuEyes[eye] = { receiver: this.name, eye,
          viewDelta: values.viewMatrix ? maxDelta(values.viewMatrix, camera.matrixWorldInverse.toArray().map(Math.fround)) : null,
          projectionDelta: values.projectionMatrix ? maxDelta(values.projectionMatrix, camera.projectionMatrix.toArray().map(Math.fround)) : null };
      };
    });
    function setPose(index) {
      const t = index / 90, b = p.baseHead;
      Object.assign(window.xrFixture.head, { x: b.x + .045 * Math.sin(t * 2.1), y: b.y + .02 * Math.sin(t * 2.8),
        z: b.z + .035 * Math.sin(t * 1.9), yaw: b.yaw + .35 * Math.sin(t * 1.3),
        pitch: b.pitch + .20 * Math.sin(t * 1.7), roll: b.roll + .05 * Math.sin(t * 2.3) });
    }
    function observe(frame) {
      const pose = frame.getViewerPose(r.xr.getReferenceSpace()), eyes = r.xr.getCamera().cameras;
      const expected = pose.views.map(view => app.xr.rig.matrixWorld.clone().multiply(eyes[0].matrix.clone().fromArray(view.transform.matrix)));
      const matrices = eyes.map(eye => eye.matrixWorld.toArray()), expectedMatrices = expected.map(matrix => matrix.toArray());
      const ipd = Math.hypot(...[12, 13, 14].map(index => matrices[0][index] - matrices[1][index]));
      const expectedIPD = Math.hypot(...[12, 13, 14].map(index => expectedMatrices[0][index] - expectedMatrices[1][index]));
      return { expectedDelta: Math.max(...matrices.map((matrix, index) => maxDelta(matrix, expectedMatrices[index]))), ipd, expectedIPD,
        viewports: eyes.map(eye => eye.viewport.toArray()),
        stereoRotationDelta: Math.max(...[0, 1, 2, 4, 5, 6, 8, 9, 10].map(index => Math.abs(matrices[0][index] - matrices[1][index]))),
        currentVsPreviousHead: p.lastEye ? maxDelta(matrices[0], p.lastEye) : null, eyes: matrices,
        head: { ...window.xrFixture.head }, rig: app.xr.rig.matrixWorld.toArray(), gpuEyes: p.gpuEyes.slice() };
    }
    p.run = () => {
      const videos = [...document.querySelectorAll('video')];
      const isolatedMedia = config.media === 'synthetic-1080p'
        ? videos.length === 1 && videos[0] === p.syntheticSharedMedia?.video && videos[0].srcObject === p.syntheticSharedMedia.stream
          && videos[0].videoWidth === 1920 && videos[0].videoHeight === 1080 && videos[0].srcObject.getAudioTracks().length === 0
        : videos.length === 0;
      if (p.active || app.xr.menuOpen || !isolatedMedia) throw Error('SCOPE_NOT_ISOLATED');
      p.baseHead = { ...window.xrFixture.head }; p.phase = 'warm'; p.index = 0; p.pathIndex = 0; p.active = true;
      p.resourcesAtStart = resources();
      p.defaultSamplesAtStart = gl.getParameter(gl.SAMPLES);
      p.contextAntialias = gl.getContextAttributes()?.antialias;
      p.querySets = p.timer && !config.subpassTimers ? Array.from({ length: config.samples }, () => Object.fromEntries(['pre', 'main', 'mirror', 'tail'].map(phase => [phase, gl.createQuery()]))) : [];
      p.queryPools = p.timer && config.subpassTimers ? Array.from({ length: config.samples }, () =>
        Array.from({ length: 48 }, () => ({ query: gl.createQuery(), phase: '' }))) : [];
      p.segmentCounts = Array(config.samples).fill(0);
      p.disjointBefore = p.timer ? gl.getParameter(p.timer.GPU_DISJOINT_EXT) : null;
      const originalCallback = app.render;
      return new Promise(resolve => {
        const stop = () => { p.active = false; p.phase = 'done'; r.xr.setAnimationLoop(originalCallback); clearTimeout(p.timeout); resolve(); };
        p.timeout = setTimeout(() => { p.failure = 'BOUNDED_FRAME_TIMEOUT'; stop(); }, 180_000);
        r.xr.setAnimationLoop((now, frame) => {
          if (!p.active) return;
          try {
            if (p.contextLost) { stop(); return; }
            p.presentation.forEach(object => { object.visible = false; }); p.gpuEyes = [];
            const measuring = p.phase === 'measure';
            if (measuring) {
              p.current = { index: p.rows.length, updateMs: 0, prepareMs: 0, mainMs: 0, mirrorMs: 0,
                mainPasses: 0, nestedWorldRenders: 0, callbackIntervalMs: p.lastCallback === undefined ? null : now - p.lastCallback };
              p.stateProfile?.beginFrame(p.rows.length);
              startGPU('pre'); p.cpuStart = performance.now();
            }
            originalCallback(now, frame);
            const cpuEnd = performance.now();
            if (measuring) {
              endGPU(); p.current.totalMs = cpuEnd - p.cpuStart;
              p.current.tailAndBoundaryMs = p.current.totalMs - p.current.updateMs - p.current.prepareMs - p.current.mainMs - p.current.mirrorMs;
              p.stateProfile?.endFrame();
              p.rows.push(p.current); p.current = undefined;
            }
            // Matrix/math observations run AFTER every CPU/GPU phase has ended.
            const observed = observe(frame); p.lastEye = observed.eyes[0];
            if (measuring) p.rows.at(-1).pose = { ...observed, gpuEyes: undefined };
            if (p.phase === 'correctness') p.correctness.push(observed);
            p.lastCallback = now; p.index++;
            if (p.phase === 'warm' && p.index >= config.warmFrames) {
              p.resourcesAfterWarm = resources();
              if (config.media !== 'none') { p.mediaBeforeMeasure = p.readSyntheticSharedMedia(); p.mediaMeasureStart = performance.now(); }
              p.phase = 'measure'; p.index = 0;
            }
            else if (p.phase === 'measure' && p.rows.length >= config.samples) {
              p.resourcesAfterMeasure = resources();
              if (config.media !== 'none') { p.mediaAfterMeasure = p.readSyntheticSharedMedia(); p.mediaMeasureDurationMs = performance.now() - p.mediaMeasureStart; }
              p.phase = 'correctness'; p.index = 0;
            }
            else if (p.phase === 'correctness' && p.correctness.length >= config.correctnessFrames) { stop(); return; }
            // Three samples the next frame's eye transforms before calling us.
            // Updating here, after this frame, keeps its eyes and app pose coherent.
            setPose(++p.pathIndex);
          } catch { p.failure = 'FRAME_PROFILE_FAILED'; p.current = undefined; endGPU(); p.stateProfile?.endFrame(true); stop(); }
        });
      });
    };
    p.collect = () => {
      const disjointAfter = p.timer ? gl.getParameter(p.timer.GPU_DISJOINT_EXT) : null;
      const available = [], gpuMs = [], gpuBreakdown = [], querySegments = [];
      for (const phases of p.querySets) {
        const ready = Object.fromEntries(Object.entries(phases).map(([phase, query]) => [phase, gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)]));
        available.push(ready); gpuMs.push(Object.fromEntries(Object.entries(phases).map(([phase, query]) =>
          [phase, ready[phase] && !p.disjointBefore && !disjointAfter ? gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 : null])));
      }
      if (config.subpassTimers) for (const [index, pool] of p.queryPools.entries()) {
        const entries = pool.slice(0, p.segmentCounts[index]);
        const segments = entries.map(entry => {
          const available = gl.getQueryParameter(entry.query, gl.QUERY_RESULT_AVAILABLE);
          return { phase: entry.phase, available, milliseconds: available && !p.disjointBefore && !disjointAfter
            ? gl.getQueryParameter(entry.query, gl.QUERY_RESULT) / 1e6 : null };
        });
        const grouped = {}, ready = { pre: true, main: true, mirror: true, tail: true }, phases = { pre: 0, main: 0, mirror: 0, tail: 0 };
        for (const segment of segments) {
          const key = ['pre', 'main', 'mirror', 'tail'].includes(segment.phase) ? segment.phase : 'main';
          ready[key] &&= segment.available;
          phases[key] = phases[key] === null || segment.milliseconds === null ? null : phases[key] + segment.milliseconds;
          grouped[segment.phase] = grouped[segment.phase] === null || segment.milliseconds === null ? null
            : (grouped[segment.phase] ?? 0) + segment.milliseconds;
        }
        available.push(ready); gpuMs.push(phases); gpuBreakdown.push(grouped); querySegments.push(segments);
      }
      return { rows: p.rows, correctness: p.correctness, available, gpuMs, gpuBreakdown, querySegments, stateProfile: p.stateProfile?.collect(),
        ...(config.media !== 'none' ? { mediaObservation: { before: p.mediaBeforeMeasure, after: p.mediaAfterMeasure, durationMs: p.mediaMeasureDurationMs } } : {}),
        timerAvailable: Boolean(p.timer),
        disjointBefore: p.disjointBefore, disjointAfter, software: p.software, failure: p.failure, contextLost: p.contextLost,
        dimensions: [gl.drawingBufferWidth, gl.drawingBufferHeight], actualQuality: app.quality,
        atriumBatchInventory: p.atriumBatchInventory,
        resources: { start: p.resourcesAtStart, afterWarm: p.resourcesAfterWarm, afterMeasure: p.resourcesAfterMeasure, end: resources() },
        baseLayer: 'framebuffer' in r.xr.getBaseLayer() ? 'base' : 'projection',
        xrTargetSamples: r.getRenderTarget()?.samples, defaultSamplesAtStart: p.defaultSamplesAtStart,
        contextAntialias: p.contextAntialias, mirrorState: app.immersiveMirror.state };
    };
    p.release = () => {
      for (const phases of p.querySets) for (const query of Object.values(phases)) gl.deleteQuery(query);
      for (const pool of p.queryPools) for (const entry of pool) gl.deleteQuery(entry.query);
      p.stateProfile?.dispose();
    };
  };
}

const summarize = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b), n = sorted.length;
  return { n, median: sorted[Math.floor(n * .5)] ?? null, p95: sorted[Math.floor(n * .95)] ?? null,
    p99: sorted[Math.floor(n * .99)] ?? null, mean: n ? sorted.reduce((a, b) => a + b, 0) / n : null,
    max: sorted.at(-1) ?? null, over72HzScenario: n ? sorted.filter(value => value > 1000 / 72).length / n : null,
    over90HzScenario: n ? sorted.filter(value => value > 1000 / 90).length / n : null };
};
await mkdir(output, { recursive: true });
const harnessSources = {}, runtimeSources = {}, servedJavaScript = {}, bundles = [], results = [];
for (const path of ['scripts/xr-visual-motion-profile.mjs', 'scripts/xr-visual-session-entry.mjs',
  'scripts/xr-visual-state-profile.mjs',
  'scripts/xr-visual-shared-media.mjs', 'scripts/monitor-browser-fixtures.mjs',
  'scripts/simulated-xr.mjs', 'scripts/xr-light-parity-performance.mjs']) harnessSources[path] = hash(await readFile(path));
for (const path of ['src/coast/CoastApp.ts', 'src/coast/CoastXR.ts', 'src/xr/ImmersiveMirror.ts', 'src/xr/ImmersiveRenderQuality.ts',
  'src/coast/world/PlanarReflectionPass.ts', 'src/coast/world/residence/residenceScreenOcclusion.ts',
  'src/coast/world/residence/residenceReflections.ts', 'src/coast/world/cinema/cinemaLighting.ts',
  'src/coast/world/cinema/cinemaLightShaders.ts', 'src/coast/world/atrium/atriumFloor.ts',
  'src/coast/world/atrium/atriumLayout.ts', 'src/coast/world/atrium/atriumBatches.ts',
  'src/coast/world/atrium/AtriumWorld.ts', 'package-lock.json']) runtimeSources[path] = hash(await readFile(resolve(root, path)));
let browser, server, stage = 'launch';
try {
  if (!originOverride) server = await preview({ root, configFile: false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  stage = 'browser-launch';
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', chromiumSandbox: true,
    args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] });
  const origin = originOverride ?? `http://127.0.0.1:${server.httpServer.address().port}`;
  for (const quality of qualities) for (const mirror of mirrors) for (const clock of clocks) {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } }), errors = [], pending = new Set();
    const classifiedConsole = observeVisualConsole(page);
    page.setDefaultTimeout(90_000); let result, entryDiagnostics, sharedMedia, mediaSetup, mediaFinal;
    page.on('pageerror', () => errors.push('PAGE_ERROR'));
    page.on('response', response => {
      const url = new URL(response.url()); if (url.hostname !== '127.0.0.1' || !/^\/assets\/[^/]+\.js$/.test(url.pathname)) return;
      const task = response.body().then(bytes => { servedJavaScript[url.pathname] = { bytes: bytes.length, sha256: hash(bytes) }; })
        .catch(() => { servedJavaScript[url.pathname] = { failure: 'ASSET_HASH_FAILED' }; });
      pending.add(task); task.finally(() => pending.delete(task));
    });
    try {
      stage = 'setup';
      await page.addInitScript(installSimulatedXR, { layerType: 'base', eyeWidth, eyeHeight, reuseAnimationFrame: true, sources: [], observeUI: false });
      if (stateProfile) await page.addInitScript(installXRVisualStateProfile);
      if (media !== 'none') await page.addInitScript(observeMotionMediaPeers);
      await page.addInitScript(instrument, { samples, warmFrames, correctnessFrames, quality, mirror, clock, subpassTimers, stateProfile, media });
      await page.route('**/assets/CoastApp-*.js', async route => {
        const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
        assert.equal(source.split(marker).length, 2);
        const body = source.replace(marker, 'window.xrMotionHook?.(this),' + marker);
        bundles.push({ quality, mirror, clock, path: new URL(route.request().url()).pathname, original: hash(source), instrumented: hash(body) });
        await route.fulfill({ response, body });
      });
      await page.goto(`${origin}/?vr=pc&world=${world}&place=${place}&time=day`, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.xrMotion?.ready);
      await page.evaluate(quality => window.xrMotion.app.requestQuality(quality), quality);
      if (media !== 'none') {
        stage = 'shared-media-setup'; sharedMedia = await prepareMotionSharedMedia(browser, page, origin);
        mediaSetup = await sharedMedia.snapshot();
      }
      stage = 'entry';
      entryDiagnostics = await enterVisualSyntheticXR(page, 'xrMotion');
      stage = 'warm-measure-correctness';
      await page.evaluate(() => window.xrMotion.run());
      stage = 'collect'; result = await page.evaluate(() => window.xrMotion.collect());
      for (let attempt = 0; attempt < 3 && result.timerAvailable && result.available.some(phases => Object.values(phases).some(value => !value)); attempt++) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        result = await page.evaluate(() => window.xrMotion.collect());
      }
      if (sharedMedia) {
        mediaFinal = await sharedMedia.snapshot(); result.media = { setup: mediaSetup, final: mediaFinal };
        const { before, after } = result.mediaObservation;
        result.mediaObservation.counterDeltas = {
          totalVideoFrames: after.totalVideoFrames - before.totalVideoFrames,
          droppedVideoFrames: after.droppedVideoFrames - before.droppedVideoFrames,
          videoTextureVersion: after.projection.version - before.projection.version,
        };
      }
      await page.evaluate(() => window.xrMotion.release());
      const gpuTotals = result.gpuMs.map(phases => Object.values(phases).every(Number.isFinite) ? Object.values(phases).reduce((a, b) => a + b, 0) : null);
      result.stats = Object.fromEntries(['updateMs', 'prepareMs', 'mainMs', 'mirrorMs', 'tailAndBoundaryMs', 'totalMs', 'callbackIntervalMs', 'nestedWorldRenders']
        .map(key => [key, summarize(result.rows.map(row => row[key]))]));
      result.gpuStats = Object.fromEntries(['pre', 'main', 'mirror', 'tail'].map(phase => [phase, summarize(result.gpuMs.map(row => row[phase]))]));
      result.gpuStats.total = summarize(gpuTotals);
      if (subpassTimers) result.subpassStats = Object.fromEntries(['main', 'ao-depth', 'ao-integrate', 'ao-filter', 'reflection-world', 'auxiliary-other']
        .map(phase => [phase, summarize(result.gpuBreakdown.map(row => row[phase] ?? 0))]));
      result.gpuStatus = !result.timerAvailable ? 'unavailable' : result.disjointBefore || result.disjointAfter ? 'disjoint-invalid'
        : gpuTotals.every(Number.isFinite) ? 'valid' : 'incomplete';
      const allPoses = [...result.rows.map(row => row.pose), ...result.correctness];
      result.validation = { completeFrames: result.rows.length === samples && result.correctness.length === correctnessFrames,
        ...(stateProfile ? { stateProfileComplete: result.stateProfile?.frames.length === samples
          && result.stateProfile.frames.every(frame => !frame.failed && !frame.truncated && frame.balanced) } : {}),
        ...(media !== 'none' ? { sharedMediaIntact: [mediaSetup, mediaFinal, result.mediaObservation?.before && { receiver: result.mediaObservation.before },
          result.mediaObservation?.after && { receiver: result.mediaObservation.after }].every(sample => sample?.receiver.width === 1920
            && sample.receiver.height === 1080 && sample.receiver.sameVideo && sample.receiver.sameAVContainer && sample.receiver.sameLiveTracks
            && sample.receiver.sameConnectedPeers && sample.receiver.projection?.ownVideo && sample.receiver.atlas.active),
          sharedMediaAdvanced: result.mediaObservation?.after?.totalVideoFrames > result.mediaObservation?.before?.totalVideoFrames
            && result.mediaObservation.after.projection.version > result.mediaObservation.before.projection.version } : {}),
        mainRenderObserved: result.rows.every(row => row.mainPasses === 1),
        worldClockConsistent: result.rows.every((row, index) => Number.isFinite(row.worldSeconds)
          && (clock === 'frozen' ? row.worldSeconds === 42 : !index || row.worldSeconds >= result.rows[index - 1].worldSeconds)),
        expectedEyeMatrices: allPoses.every(row => row.expectedDelta <= 1e-10),
        coherentStereo: allPoses.every(row => Math.abs(row.ipd - row.expectedIPD) <= 1e-10 && row.stereoRotationDelta <= 1e-10),
        correctDimensions: result.dimensions[0] === eyeWidth * 2 && result.dimensions[1] === eyeHeight,
        eyeViewports: allPoses.every(row => row.viewports.every((viewport, eye) =>
          JSON.stringify(viewport) === JSON.stringify([eye * eyeWidth, 0, eyeWidth, eyeHeight]))),
        correctQuality: result.actualQuality === quality, hardwareRenderer: result.software === false,
        shadersWarmed: result.resources.afterWarm?.programs === result.resources.afterMeasure?.programs,
        contextIntact: !result.contextLost, mirrorCopyExpected: result.rows.every(row => row.mirrorCopied === (mirror === 'on')),
        correctnessGPUViews: result.correctness.every(row => row.gpuEyes.length === 2 && row.gpuEyes.every(eye =>
          Number.isFinite(eye.viewDelta) && eye.viewDelta <= 1e-5 && eye.projectionDelta === 0)) };
      if (!result.failure && Object.values(result.validation).some(value => !value)) result.failure = 'PROFILE_INVARIANT_FAILED';
    } catch (error) { entryDiagnostics ??= error.entryDiagnostics;
        result = { ...result, failure: result?.failure ?? error.code ?? 'PROFILE_EXECUTION_FAILED', stage,
          ...(error.mediaDiagnostics ? { mediaDiagnostics: error.mediaDiagnostics } : {}) }; }
    finally { await Promise.allSettled([...pending]); try { await page.close(); } finally { await sharedMedia?.close(); } }
    result.conditions = { world, place, quality, mirror, clock, samples, warmFrames, correctnessFrames, eyeWidth, eyeHeight, subpassTimers, stateProfile, media };
    result.errors = errors; result.classifiedConsole = classifiedConsole; result.entryDiagnostics = entryDiagnostics;
    const file = `${quality}-${mirror}-${clock}.json`; await writeFile(join(output, file), JSON.stringify(result, null, 2));
    results.push({ file, ...result.conditions, failure: result.failure, stage: result.stage, errors: result.errors,
      entryDiagnostics: result.failure ? entryDiagnostics : undefined, gpuStatus: result.gpuStatus, validation: result.validation,
      stats: result.stats, gpuStats: result.gpuStats, subpassStats: result.subpassStats });
    console.log(JSON.stringify({ output, ...results.at(-1) }));
  }
} catch { results.push({ failure: 'PROFILE_RUNTIME_FAILED', stage }); }
finally { await browser?.close(); await server?.close(); }
await writeFile(join(output, 'manifest.json'), JSON.stringify({ schema: 'lumen-xr-visual-motion-profile/1', browser: browser?.version(),
  root, originOverride, harnessSources, runtimeSources, servedJavaScript, bundles, results,
  scenario: `${world}/${place}/day; no artificial locomotion; deterministic continuous 6DOF head path; media=${media}`,
  motion: 'x45mm/y20mm/z35mm/yaw.35rad/pitch.20rad/roll.05rad sinusoidal; path index/90 is an input scenario, not measured HMD refresh',
  measuredWindow: 'Actual app callback update+prepare+main+mirror+tail; sequential async GPU queries. Pose math outside all measured spans.',
  limitations: ['Synthetic RAF cadence is not HMD FPS; compositor/reprojection/transport/optics unobserved',
    'No readback, gl.finish, DOM queries, GPU-state queries or scene enumeration during timing',
    'GPU uniform queries run only in separate correctness callbacks; no image flicker claim without output observation',
    'Optional subpass segmentation adds timer-boundary overhead; compare its attribution, not absolute baseline timing',
    'Optional state profile adds CPU clocks/counters only; frame allocation and clock calibration are outside measured spans, and raw GL arguments/state are never serialized',
    'Optional synthetic 1080p shared media requests60fps; total/dropped frame and VideoTexture version counters bound only the measured callbacks, capped source paint counts include warm/correctness, and none is displayed or HMD FPS',
    'The optional media project observer adds two binding assignments per project call; dimensions/frame/atlas snapshots and DOM ownership checks stay outside measured spans',
    'Frame-budget72/90Hz references are scenarios, not observed native display timing', 'Foveation fixture is inert'] }, null, 2));
if (results.some(result => result.failure || result.errors?.length)) process.exitCode = 1;
