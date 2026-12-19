import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, uiControl, setQuality, closeWorkspace } from './exploration-ui-helpers.mjs';

const buildRoot=resolve(process.env.XR_PARITY_BUILD_ROOT??fileURLToPath(new URL('../',import.meta.url)));
const motionModes=[...new Set((process.env.XR_PARITY_PERF_MOTIONS??'stationary,micro-head-motion').split(','))];
assert.ok(motionModes.length&&motionModes.every(mode=>['stationary','micro-head-motion'].includes(mode)),'Select known motion modes');
const label = process.env.XR_PARITY_PERF_LABEL ?? 'observation';
assert.match(label, /^[a-z0-9_-]+$/i);
const sourceBuildCommit = process.env.XR_PARITY_BUILD_COMMIT ?? null;
if (sourceBuildCommit) assert.match(sourceBuildCommit, /^[0-9a-f]{40}$/);
const selected = new Set((process.env.XR_PARITY_PERF_SCENARIOS ?? 'residence,atrium,lake').split(','));
assert.ok([...selected].every(id=>['residence','atrium','lake'].includes(id)),'Select known performance scenarios');
const sizes = (process.env.XR_PARITY_PERF_SIZES ?? '480x480,1600x1800').split(',').map(value => {
  assert.match(value, /^\d+x\d+$/); const dimensions = value.split('x').map(Number);
  assert.ok(dimensions.every(n => n > 0 && n <= 2000)); return dimensions;
});
const scenarios = [
  { id: 'residence', world: 'residence', place: 'foyer', mirror: true },
  { id: 'atrium', world: 'atrium', place: 'concourse' },
  { id: 'lake', world: 'lake', place: 'west-window' },
].filter(s => selected.has(s.id));
assert.ok(scenarios.length);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const started = new Date().toISOString();
const output = fileURLToPath(new URL(`../artifacts/xr-interaction/light-parity/performance-${label}-${started.replaceAll(':', '-')}/`, import.meta.url));
const sourceHashes = Object.fromEntries(await Promise.all(['scripts/xr-light-parity-performance.mjs', 'scripts/simulated-xr.mjs', 'package-lock.json']
  .map(async path => [path, hash(await readFile(new URL(`../${path}`, import.meta.url)))])));

// This driver owns world.update input time. It runs before the measured
// prepareRender -> main-render boundary and never clamps or rewrites a bad delta.
// Fresh mode pages hold 42s during setup, advance 60 warm steps then 40 measured
// steps at 1/90s, and hold while collecting results. Legacy timer callbacks retain
// their exact bytes; their worldSeconds field is updated with the supplied time.
function installMonotonicWorldClock() {
  const c=window.lightPerfClock={phase:'setup',step:0,previous:null,negativeDeltaCount:0,maxNegativeDelta:0,nonFiniteCount:0,phases:{},updates:[]};
  c.next=()=>{
    const advance=c.phase==='warm'||(c.phase==='measure'&&window.lightPerf?.measuring===true);
    if(advance)c.step++;
    const seconds=42+c.step/90;
    if(!Number.isFinite(seconds))c.nonFiniteCount++;
    const delta=c.previous===null?null:seconds-c.previous;
    if(delta!==null&&delta<0){c.negativeDeltaCount++;c.maxNegativeDelta=Math.max(c.maxNegativeDelta,-delta);}
    const phase=c.phases[c.phase]??={count:0,advanceCount:0,first:seconds,last:seconds};phase.count++;if(advance)phase.advanceCount++;phase.last=seconds;
    c.updates.push({phase:c.phase,elapsed:seconds,delta});c.previous=seconds;
    if(window.lightPerf)window.lightPerf.worldSeconds=seconds;
    return seconds;
  };
  c.snapshot=()=>({phase:c.phase,step:c.step,negativeDeltaCount:c.negativeDeltaCount,maxNegativeDelta:c.maxNegativeDelta,nonFiniteCount:c.nonFiniteCount,phases:c.phases,updates:c.updates});
}

function instrument() {
  const p = window.lightPerf = { ready: false, worldSeconds: 42, measuring: false, rows: [], queries: [], targets: new Set(), usedTargets: new Set(), serial: 0 };
  window.lightPerfHook = app => {
    if (p.ready) return;
    p.ready = true; p.app = app; p.renderer = app.renderer; p.scene = app.world.scene;
    const r = p.renderer, gl = r.getContext(), debug = gl.getExtension('WEBGL_debug_renderer_info');
    p.software = debug ? /SwiftShader|llvmpipe|software/i.test(gl.getParameter(debug.UNMASKED_RENDERER_WEBGL)) : null;
    p.timer = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const set = r.setRenderTarget;
    r.setRenderTarget = function(target, ...args) {
      if (target && !p.targets.has(target)) {
        p.targets.add(target); target.addEventListener('dispose', () => p.targets.delete(target));
      }
      if (p.current && target && !target.isXRRenderTarget) p.usedTargets.add(target);
      return set.call(this, target, ...args);
    };
    for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) {
      const original = gl[name];
      gl[name] = function(...args) {
        if (p.current) {
          const count = args[name.includes('Elements') ? 1 : 2], instances = name.endsWith('Instanced') ? args.at(-1) : 1;
          p.current.draws++; if (args[0] === gl.TRIANGLES) p.current.triangles += count * instances / 3;
        }
        return original.apply(this, args);
      };
    }
    const render = r.render;
    r.render = function(scene, camera) {
      if (p.current) {
        const target = this.getRenderTarget();
        const main = scene === p.scene && this.xr.enabled && this.xr.isPresenting && target?.isXRRenderTarget;
        if (main) p.current.mainPasses++;
        else { p.current.nestedPasses++; if (scene === p.scene) p.current.worldCaptures++; }
      }
      return render.call(this, scene, camera);
    };
    p.begin = () => {
      if (!p.measuring) return;
      if (!r.xr.isPresenting || p.current) throw Error('Invalid performance frame boundary');
      for (const object of p.presentation) object.visible = false;
      const now = performance.now();
      p.current = { index: p.rows.length, cpuMs: 0, draws: 0, triangles: 0, nestedPasses: 0, worldCaptures: 0, mainPasses: 0,
        intervalMs: p.lastBegin === undefined ? null : now - p.lastBegin, worldSeconds: p.worldSeconds,
        head: { x: window.xrFixture.head.x, y: window.xrFixture.head.y, z: window.xrFixture.head.z, yaw: window.xrFixture.head.yaw, pitch: window.xrFixture.head.pitch } };
      p.lastBegin = now;
      if (p.timer) gl.beginQuery(p.timer.TIME_ELAPSED_EXT, p.queries[p.rows.length]);
      p.cpuStart = performance.now();
    };
    p.end = () => {
      if (!p.current) return;
      p.current.cpuMs = performance.now() - p.cpuStart;
      if (p.timer) gl.endQuery(p.timer.TIME_ELAPSED_EXT);
      p.rows.push(p.current); p.current = undefined;
      p.presentation.forEach((object, i) => { object.visible = p.presentationVisible[i]; });
      const index = p.rows.length;
      if (index >= p.frameCount) { p.measuring = false; p.resolve(); return; }
      p.worldSeconds = 42 + index / 90;
      if (p.motion === 'micro-head-motion') {
        const base = p.baseHead;
        Object.assign(window.xrFixture.head, { x: base.x + .015 * Math.sin(index * .17), y: base.y + .006 * Math.sin(index * .23),
          yaw: base.yaw + .008 * Math.sin(index * .11), pitch: base.pitch + .004 * Math.sin(index * .19) });
      }
    };
    p.measure = motion => {
      if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(location.origin) || !window.xrFixture || p.app.xr.menuOpen
        || [...document.querySelectorAll('video')].some(video => video.srcObject || video.currentSrc)) throw Error('Performance scope is not isolated');
      p.motion = motion; p.rows = []; p.usedTargets.clear(); p.lastBegin = undefined; p.frameCount = 40; p.worldSeconds = 42;
      p.baseHead = { ...window.xrFixture.head };
      p.presentation = [p.app.xr.rig, ...(p.app.xr.menu?.elements ?? [])]; p.presentationVisible = p.presentation.map(object => object.visible);
      p.queries = p.timer ? Array.from({ length: p.frameCount }, () => gl.createQuery()) : [];
      return new Promise(resolve => { p.resolve = resolve; p.measuring = true; });
    };
    p.collect = () => {
      if (p.measuring) throw Error('Collect must run outside measured frames');
      const disjoint = p.timer ? gl.getParameter(p.timer.GPU_DISJOINT_EXT) : null;
      const available = p.queries.map(query => gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE));
      const gpuMs = p.queries.map((query, index) => available[index] ? gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6 : null);
      const targets = [...p.targets].map(target => {
        const bytesPerPixel = target.texture.type === 1016 ? 8 : target.texture.type === 1015 ? 16 : 4;
        const faces = target.isWebGLCubeRenderTarget ? 6 : 1, samples = target.samples || 1;
        const color = target.width * target.height * bytesPerPixel * faces * (target.texture.generateMipmaps ? 4 / 3 : 1);
        const depth = target.depthBuffer ? target.width * target.height * 4 * faces : 0;
        return { textureId: target.texture.id, xr: Boolean(target.isXRRenderTarget), active: p.usedTargets.has(target), width: target.width, height: target.height,
          samples: target.samples, type: target.texture.type, colorSpace: target.texture.colorSpace, mipmaps: target.texture.generateMipmaps,
          estimatedPayloadBytes: Math.round(color * (target.samples ? 1 + samples : 1) + depth * samples) };
      });
      const eyes = r.xr.getCamera().cameras.map(camera => ({ viewport: camera.viewport.toArray(), world: camera.matrixWorld.toArray(), projection: camera.projectionMatrix.toArray() }));
      return { rows: p.rows, gpuMs, available, disjoint, timerAvailable: Boolean(p.timer), software: p.software, targets, eyes,
        mainTarget: r.getRenderTarget() ? [r.getRenderTarget().width, r.getRenderTarget().height, r.getRenderTarget().samples] : null,
        drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], quality: p.app.quality, time: p.app.time,
        motion: p.motion, baseHead: p.baseHead, exclusions: 'Presentation nodes excluded for entire prepareRender/main-render window',
        elapsedSequence: '42 + sampleIndex/90 seconds; no time-freeze during motion', foveation: window.xrFixture.layer.fixedFoveation };
    };
    p.releaseQueries = () => { for (const query of p.queries) gl.deleteQuery(query); p.queries = []; };
  };
}

const summarize = values => {
  const sorted = values.filter(value => Number.isFinite(value)).sort((a, b) => a - b);
  return { n: sorted.length, mean:sorted.length?sorted.reduce((sum,value)=>sum+value,0)/sorted.length:null, median: sorted[Math.floor(sorted.length * .5)] ?? null, p95: sorted[Math.floor(sorted.length * .95)] ?? null,
    min: sorted[0] ?? null, max: sorted.at(-1) ?? null };
};
let server, browser;
const results = [], bundles = [];
let runtime;
await mkdir(output, { recursive: true });
try {
  server = await preview({ root:buildRoot, configFile:false, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  browser = await chromium.launch({ headless: true, args: ['--enable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
    '--disable-blink-features=WebXRLayers,WebXRLayersCommon,WebXRGPUBinding'] });
  runtime={node:process.version,chromium:browser.version(),headless:true,nativeGPURequested:true,fixtureObservation:false};
  for (const scenario of scenarios) for (const [eyeWidth, eyeHeight] of sizes) for(const motion of motionModes) {
    const page = await browser.newPage({ viewport: { width: 960, height: 640 } }); page.setDefaultTimeout(90_000);
    const errors = []; page.on('pageerror', () => errors.push('PAGE_ERROR'));
    let stage = 'load';
    try {
      await page.addInitScript(installSimulatedXR, { layerType: 'base', eyeWidth, eyeHeight, reuseAnimationFrame: true, sources: [], observeUI: false });
      await page.addInitScript(installMonotonicWorldClock);
      await page.addInitScript(instrument);
      await page.route('**/assets/CoastApp-*.js', async route => {
        const response = await route.fetch(), source = await response.text();
        const marker = 'this.world.prepareRender?.(', update = 'this.world.update(this.elapsed,';
        const after = /this\.xr\.observeMainRender\(this\.renderer,["']after["']\)/g;
        assert.equal(source.split(marker).length, 2); assert.equal(source.split(update).length, 2); assert.equal([...source.matchAll(after)].length, 1);
        const body = source.replace(marker, 'window.lightPerfHook?.(this),window.lightPerf?.begin(),' + marker)
          .replace(update, 'this.world.update(window.lightPerfClock.next(),')
          .replace(after, match => 'window.lightPerf?.end(),' + match);
        bundles.push({ path: new URL(route.request().url()).pathname, originalSha256: hash(source), observedSha256: hash(body) });
        await route.fulfill({ response, body });
      });
      await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?vr=pc&world=${scenario.world}&place=${scenario.place}&time=day`, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.lightPerf?.ready); await setQuality(page, 'light');
      stage = 'session-entry';
      const shell = await openView(page, 'preferences.xr'), button = uiControl(shell, 'xr.session.entry');
      await page.waitForFunction(() => { const button = document.querySelector('[data-ui-control="xr.session.entry"]'); return button && !button.disabled; });
      await button.click();
      if (await page.evaluate(() => window.xrFixture.requests) === 0) {
        await page.waitForFunction(() => { const button = document.querySelector('[data-ui-control="xr.session.entry"]'); return button && !button.disabled && !button.textContent.includes('描画準備をやり直す'); });
        await button.click();
      }
      await page.waitForFunction(() => window.lightPerf.renderer.xr.isPresenting && window.lightPerf.renderer.xr.getCamera().cameras.length === 2);
      await closeWorkspace(page);
      await page.evaluate(() => window.lightPerf.app.xr.closeMenu());
      if (scenario.mirror) {
        await page.evaluate(async () => {
          const p = window.lightPerf, f = window.xrFixture; let mirror;
          p.scene.traverse(o => { if (o.isMesh && o.material?.name === 'Optical silvered mirror') mirror = o; });
          if (!mirror) throw Error('Mirror target missing');
          mirror.geometry.computeBoundingBox(); const box = mirror.geometry.boundingBox.clone().applyMatrix4(mirror.matrixWorld);
          const center = box.getCenter(mirror.position.clone()), east = box.max.x - box.min.x < box.max.z - box.min.z;
          const target = { x: center.x + (east ? 1 : 0), y: 1.65, z: center.z + (east ? 0 : 1), yaw: east ? Math.PI / 2 : 0, pitch: -.05 };
          const eyes = p.renderer.xr.getCamera().cameras.map(camera => {const position=camera.position.clone().setFromMatrixPosition(camera.matrixWorld);return {x:position.x,y:position.y,z:position.z,yaw:Math.atan2(camera.matrixWorld.elements[8],camera.matrixWorld.elements[0])};}), h = f.head, average = ['x', 'y', 'z'].map(axis => eyes.reduce((sum, eye) => sum + eye[axis], 0) / eyes.length);
          const yaw = eyes[0].yaw - h.yaw, c = Math.cos(yaw), s = Math.sin(yaw);
          const origin = [average[0] - (c * h.x + s * h.z), average[1] - h.y, average[2] - (-s * h.x + c * h.z)];
          const d = [target.x - origin[0], target.y - origin[1], target.z - origin[2]];
          await f.mutate({ head: { x: c * d[0] - s * d[2], y: d[1], z: s * d[0] + c * d[2], yaw: target.yaw - yaw, pitch: target.pitch }, frames: 3 });
        });
      }
      const fixedHead = await page.evaluate(() => ({ ...window.xrFixture.head }));
      {
        stage = `${motion}-warm`;
        await page.evaluate(async head => { Object.assign(window.xrFixture.head,head);const c=window.lightPerfClock;c.phase='warm';await window.xrFixture.mutate({frames:60});c.phase='armed';if(c.step!==60)throw Error('Controlled warm step mismatch'); },fixedHead);
        const doorBefore=await page.evaluate(()=>window.lightPerf.scene.getObjectByName('Primary bedroom balcony sliding panel')?.matrixWorld.toArray()??null);
        stage = `${motion}-measure`;
        await page.evaluate(motion => {window.lightPerfClock.phase='measure';return window.lightPerf.measure(motion);},motion);
        await page.evaluate(()=>{window.lightPerfClock.phase='drain';});
        await page.evaluate(() => window.xrFixture.mutate({ frames: 8 }));
        let measurement = await page.evaluate(() => window.lightPerf.collect());
        for (let retry = 0; measurement.available.some(value => !value) && retry < 3; retry++) {
          await page.evaluate(() => window.xrFixture.mutate({ frames: 8 })); measurement = await page.evaluate(() => window.lightPerf.collect());
        }
        await page.evaluate(() => window.lightPerf.releaseQueries());
        measurement.worldUpdateClock=await page.evaluate(()=>window.lightPerfClock.snapshot());
        const doorAfter=await page.evaluate(()=>window.lightPerf.scene.getObjectByName('Primary bedroom balcony sliding panel')?.matrixWorld.toArray()??null);
        measurement.doorTransform={before:doorBefore,after:doorAfter,maxDelta:doorBefore&&doorAfter?Math.max(...doorBefore.map((value,index)=>Math.abs(value-doorAfter[index]))):null};
        measurement.elapsedSequence='Setup hold42; warm globalsteps1..60/90; measure61..100/90; armed/drain hold. Fresh page per scene/size/mode.';
        measurement.scenario = scenario; measurement.eyeDimensions = [eyeWidth, eyeHeight]; measurement.errors = errors.slice();
        measurement.stats = Object.fromEntries(['cpuMs', 'draws', 'triangles', 'nestedPasses', 'worldCaptures', 'mainPasses', 'intervalMs']
          .map(key => [key, summarize(measurement.rows.map(row => row[key]))]));
        measurement.stats.gpuMs = summarize(measurement.gpuMs);
        measurement.estimatedOffscreenPayloadBytes = measurement.targets.filter(target => !target.xr).reduce((sum, target) => sum + target.estimatedPayloadBytes, 0);
        measurement.gpuStatus = !measurement.timerAvailable ? 'timer-unavailable' : measurement.disjoint ? 'disjoint-invalid' : measurement.available.every(Boolean) ? 'measured' : 'incomplete';
        measurement.captureValid = measurement.worldUpdateClock.negativeDeltaCount===0&&measurement.worldUpdateClock.nonFiniteCount===0&&measurement.worldUpdateClock.step===100
          &&measurement.worldUpdateClock.phases.warm?.advanceCount===60&&measurement.worldUpdateClock.phases.measure?.advanceCount===40
          &&measurement.rows.every((row,index)=>Math.abs(row.worldSeconds-(42+(61+index)/90))<=1e-12)&&errors.length === 0 && measurement.software === false && measurement.rows.length === 40 && measurement.quality === 'light'
          && measurement.eyes.length === 2 && measurement.eyes.every((eye, index) => JSON.stringify(eye.viewport) === JSON.stringify([index * eyeWidth, 0, eyeWidth, eyeHeight]));
        const filename = `${scenario.id}-${eyeWidth}x${eyeHeight}-${motion}.json`;
        await writeFile(join(output, filename), JSON.stringify(measurement, null, 2));
        const summary = { scenario: scenario.id, eye: [eyeWidth, eyeHeight], motion, captureValid: measurement.captureValid, gpuStatus: measurement.gpuStatus,
          clockNegativeDeltaCount:measurement.worldUpdateClock.negativeDeltaCount,clockMaxNegativeDelta:measurement.worldUpdateClock.maxNegativeDelta,doorTransformMaxDelta:measurement.doorTransform.maxDelta,captureFrames:measurement.rows.filter(row=>row.worldCaptures>0).length,worldCaptureCalls:measurement.rows.reduce((sum,row)=>sum+row.worldCaptures,0),stats: measurement.stats, estimatedOffscreenPayloadBytes: measurement.estimatedOffscreenPayloadBytes, filename };
        results.push(summary); console.log(JSON.stringify({ event: 'performance-captured', output, ...summary }));
      }
    } catch {
      results.push({ scenario: scenario.id, eye: [eyeWidth, eyeHeight], motion, captureValid: false, stage, error: 'PERFORMANCE_CAPTURE_FAILED', errors });
      const clock=await page.evaluate(()=>window.lightPerfClock?.snapshot()??null).catch(()=>null);
      await writeFile(join(output, `${scenario.id}-${eyeWidth}x${eyeHeight}-${motion}-failure.json`), JSON.stringify({...results.at(-1),worldUpdateClock:clock}, null, 2));
    } finally { await page.close(); }
  }
} catch {
  results.push({ captureValid: false, error: 'ISOLATED_PERFORMANCE_RUNTIME_FAILED' });
} finally {
  await browser?.close(); await server?.close();
  await writeFile(join(output, 'manifest.json'), JSON.stringify({ started, label, sourceBuildCommit,buildRoot,motionModes,timingInstrumentFunctionSha256:hash(instrument.toString()),clockDriverFunctionSha256:hash(installMonotonicWorldClock.toString()),driverVersion:'fresh-mode-monotonic-v2',sourceHashes, runtime, bundles, results,
    scope: 'Production light quality on isolated native GPU with simulated base-layer XR; complete world.prepareRender through main renderer.render',
    measuredWindow: '40 warmed frames; async GPU timer queries only; no readback, inventory, DOM observation or synchronous GL queries inside measured window',
    limitations: ['Native HMD compositor and optics unmeasured', 'Fixture foveation is inert; no VRS cost claim', 'RT payload estimate excludes total GPU/driver memory',
      'CPU includes identical instrumentation overhead in paired v2 runs; prior mixed-clock driver records are a different workload', 'World-input clock observer runs outside the measured prepare/main span; all supplied elapsed values are recorded'] }, null, 2));
  console.log(JSON.stringify({ output, conditions: results.length, failed: results.filter(result => !result.captureValid).length }));
  if (results.some(result => !result.captureValid)) process.exitCode = 1;
}
