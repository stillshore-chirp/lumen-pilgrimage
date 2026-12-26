import { diagnoseCoastArrivalFailure, finishPointerLook, resumeExploration, closeWorkspace, expectSoundState, exitXR, openPurpose, openView, openXRHome, requestXR, requireView, selectXRTarget, selectNativeChoiceByKeyboard, setQuality, setTime, setWorldLighting, toggleSound, travelTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import { installSimulatedXR } from './simulated-xr.mjs';
import { prepareSimulatedXRMenu } from './simulated-xr-menu-setup.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';

const screenshotDirectory = process.env.COAST_SCREENSHOTS;
const chromeChannel = process.env.COAST_CHROME_CHANNEL || undefined;
const viewport = chromeChannel || screenshotDirectory ? { width: 1280, height: 800 } : { width: 768, height: 480 };
const lightWidth = Math.floor(viewport.width * 0.8);
const timeout = 65_000;
let server;
let browser;
let url;

before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  url = `http://127.0.0.1:${server.httpServer.address().port}/`;
  browser = await chromium.launch({
    channel: chromeChannel ?? 'chromium',
    args: ['--enable-unsafe-swiftshader'],
  });
  if (screenshotDirectory) await mkdir(screenshotDirectory, { recursive: true });
});

async function newPage() {
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(15_000);
  return page;
}

after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

async function capture(page, name, style) {
  if (screenshotDirectory) await page.screenshot({ path: join(screenshotDirectory, `${name}.png`), style });
}

function observeCameraWithoutAudio() {
  const cameraUniforms = new WeakSet();
  const gl = WebGL2RenderingContext.prototype;
  const getLocation = gl.getUniformLocation;
  const writePosition = gl.uniform3f;
  gl.getUniformLocation = function (program, name) {
    const location = getLocation.call(this, program, name);
    if (location && name === 'cameraPosition') cameraUniforms.add(location);
    return location;
  };
  gl.uniform3f = function (location, x, y, z) {
    if (cameraUniforms.has(location)) window.startupCameraPosition = [x, z, y];
    return writePosition.call(this, location, x, y, z);
  };
}

async function sampleRendering(page, quality) {
  if (!screenshotDirectory) return;
  const result = await page.locator('canvas.coast-view').evaluate(async canvas => {
    const gl = canvas.getContext('webgl2');
    const rendererInfo = gl.getExtension('WEBGL_debug_renderer_info');
    const frameTimes = [];
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await nextFrame();
    const start = await nextFrame();
    let previous = start;
    while (previous - start < 1800) {
      const now = await nextFrame();
      frameTimes.push(now - previous);
      previous = now;
    }
    const frameRate = frameTimes.length * 1000 / (previous - start);
    const slowFrameTime = frameTimes.slice().sort((a, b) => a - b)[Math.floor(frameTimes.length * 0.95)];
    return {
      renderer: rendererInfo && gl.getParameter(rendererInfo.UNMASKED_RENDERER_WEBGL),
      size: [canvas.width, canvas.height],
      frames: frameTimes.length,
      fps: Number(frameRate.toFixed(1)),
      p95FrameMs: Number(slowFrameTime.toFixed(1)),
    };
  });
  await writeFile(join(screenshotDirectory, `coast-${quality}-rendering.json`), JSON.stringify(result, null, 2) + '\n');
}

function installBrowserProbes({ blockAudioUntilGesture = false, measureFootsteps = false } = {}) {
  const records = new WeakMap();
  const probe = {
    context: null, analyser: null, pannerTargets: new WeakMap(), pad: null,
    decoded: 0, contexts: 0, resumeGestures: [], sourceStarts: 0, audioFetches: 0, ledger: [],
  };
  window.coastProbe = probe;
  const current = () => records.get(probe.context);
  Object.defineProperties(probe, {
    panners: { get: () => current()?.panners ?? [] },
    delays: { get: () => current()?.delays ?? [] },
    graphNodes: { get: () => current()?.nodes.size ?? 0 },
    graphConnections: { get: () => current()?.connections ?? 0 },
  });
  const register = (context, node) => {
    records.get(context)?.nodes.add(node);
    return node;
  };
  probe.snapshot = () => probe.ledger.map(record => ({
    id: record.id, state: record.context.state, nodes: record.nodes.size,
    edges: [...record.edges.values()].reduce((count, edges) => count + edges.length, 0),
    destinationEdges: [...record.edges.values()].reduce((count, edges) => count
      + edges.filter(edge => edge.destination === record.context.destination).length, 0),
    connections: record.connections, sourceStarts: record.sourceStarts,
    activeSources: [...record.sources.values()].filter(source => source.started && !source.stopped && !source.ended
      && record.context.state !== 'closed').length,
    sourceContextsClosed: [...record.sources.keys()].every(source => source.context.state === 'closed'),
    startsAtClose: record.startsAtClose, startsAfterClose: record.startsAfterClose,
    sources: record.sources.size, sourcesAtClose: record.sourcesAtClose, sourcesAfterClose: record.sourcesAfterClose,
    closeCalls: record.closeCalls, resumeCalls: record.resumeGestures.length,
    decoded: record.decoded, audioFetches: record.audioFetches,
  }));
  probe.peak = () => {
    const signal = new Float32Array(probe.analyser.fftSize);
    probe.analyser.getFloatTimeDomainData(signal);
    return Math.max(...signal.map(Math.abs));
  };
  const fetch = window.fetch;
  window.fetch = function (input, ...args) {
    const address = input instanceof Request ? input.url : String(input);
    const pathname = new URL(address, location.href).pathname;
    if (pathname.startsWith('/sound/') || /^\/(?:coast|residence|cinema|atrium|lake)-audio\//.test(pathname)
      || /^\/coast-overlook\/.*\.(?:ogg|wav)$/.test(pathname)) {
      probe.audioFetches++;
      if (current()) current().audioFetches++;
    }
    return fetch.call(this, input, ...args);
  };
  const nativeSourceStart = AudioBufferSourceNode.prototype.start;
  const nativeSourceStop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (...args) {
    probe.sourceStarts++;
    const record = records.get(this.context);
    if (record) {
      record.sourceStarts++;
      if (record.startsAtClose !== null || this.context.state === 'closed') record.startsAfterClose++;
    }
    const result = nativeSourceStart.apply(this, args);
    const source = record?.sources.get(this);
    if (source) source.started = true;
    return result;
  };
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const result = nativeSourceStop.apply(this, args);
    const source = records.get(this.context)?.sources.get(this);
    if (source) source.stopped = true;
    return result;
  };
  const soundFiles = new WeakMap();
  if (measureFootsteps) {
    const responseBytes = Response.prototype.arrayBuffer;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await responseBytes.call(this);
      if (this.url) soundFiles.set(bytes, new URL(this.url).pathname);
      return bytes;
    };
    const copy = AudioBuffer.prototype.copyToChannel;
    AudioBuffer.prototype.copyToChannel = function (data, ...args) {
      if (soundFiles.has(data.buffer)) soundFiles.set(this, soundFiles.get(data.buffer));
      return copy.call(this, data, ...args);
    };
    const start = AudioBufferSourceNode.prototype.start;
    let windowSample;
    let timer;
    probe.beginFootstepWindow = () => {
      windowSample = { peak: 0, steps: [] };
      timer = setInterval(() => { windowSample.peak = Math.max(windowSample.peak, probe.peak()); }, 12);
    };
    probe.endFootstepWindow = () => {
      clearInterval(timer);
      const result = windowSample;
      windowSample = undefined;
      return result;
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
      // Trace the material through decode and splitting, independent of device sample rate.
      const buffer = this.buffer;
      const material = soundFiles.get(buffer)?.split('/').at(-1);
      if (windowSample && !this.loop && buffer?.numberOfChannels === 1
        && ['sand.flac', 'gravel.flac', 'leaves.flac', 'wade.flac', 'stone.flac',
          'cedar.flac', 'tile.flac', 'carpet.flac', 'mat.flac'].includes(material)) {
        const data = buffer.getChannelData(0);
        let energy = 0, slope = 0;
        for (let i = 1201; i < data.length; ++i) {
          energy += data[i] ** 2;
          slope += (data[i] - data[i - 1]) ** 2;
        }
        windowSample.steps.push({
          material, time: this.context.currentTime, rate: this.playbackRate.value, duration: buffer.duration,
          texture: Math.sqrt(slope / energy),
        });
      }
      return start.apply(this, args);
    };
  }
  let trustedGesture = false;
  if (blockAudioUntilGesture) {
    const recordGesture = event => { trustedGesture ||= event.isTrusted; };
    window.addEventListener('click', recordGesture, true);
    window.addEventListener('keydown', recordGesture, true);
    probe.blockResumeAgain = async () => {
      trustedGesture = false;
      probe.context.testSuspended = true;
      await probe.context.suspend();
    };
  }
  const NativeAudioContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) {
      super(...args);
      const record = { id: ++probe.contexts, context: this, nodes: new Set(), edges: new Map(), sources: new Map(),
        panners: [], delays: [], connections: 0, sourceStarts: 0, startsAtClose: null, startsAfterClose: 0,
        sourcesAtClose: null, sourcesAfterClose: 0, closeCalls: 0, resumeGestures: [], decoded: 0, audioFetches: 0 };
      records.set(this, record);
      probe.ledger.push(record);
      probe.context = this;
      probe.analyser = super.createAnalyser();
      probe.analyser.fftSize = 1024;
      record.analyser = probe.analyser;
      this.testSuspended = blockAudioUntilGesture;
      if (this.testSuspended) void this.suspend();
    }
    get state() {
      const state = super.state;
      return this.testSuspended && state !== 'closed' ? 'suspended' : state;
    }
    close() {
      const record = records.get(this);
      record.closeCalls++;
      record.startsAtClose ??= record.sourceStarts;
      record.sourcesAtClose ??= record.sources.size;
      return super.close();
    }
    async resume() {
      const gesture = blockAudioUntilGesture ? trustedGesture : navigator.userActivation.isActive;
      probe.resumeGestures.push(gesture);
      records.get(this).resumeGestures.push(gesture);
      if (this.testSuspended && !gesture) {
        await new Promise(resolve => { this.releaseResume = resolve; });
        return;
      }
      await super.resume();
      this.testSuspended = false;
      this.releaseResume?.();
    }
    createGain() { return register(this, super.createGain()); }
    createBiquadFilter() { return register(this, super.createBiquadFilter()); }
    createConvolver() { return register(this, super.createConvolver()); }
    createDynamicsCompressor() { return register(this, super.createDynamicsCompressor()); }
    createAnalyser() { return register(this, super.createAnalyser()); }
    createBufferSource() {
      const source = register(this, super.createBufferSource());
      const state = { started: false, stopped: false, ended: false };
      const record = records.get(this);
      if (record.startsAtClose !== null || this.state === 'closed') record.sourcesAfterClose++;
      record.sources.set(source, state);
      source.addEventListener('ended', () => { state.ended = true; });
      return source;
    }
    createPanner() {
      const panner = register(this, super.createPanner());
      records.get(this).panners.push(panner);
      return panner;
    }
    createDelay(...args) {
      const delay = register(this, super.createDelay(...args));
      records.get(this).delays.push(delay);
      return delay;
    }
    async decodeAudioData(buffer, success, failure) {
      const decoded = await super.decodeAudioData(buffer, success, failure);
      if (measureFootsteps && soundFiles.has(buffer)) soundFiles.set(decoded.getChannelData(0).buffer, soundFiles.get(buffer));
      probe.decoded++;
      records.get(this).decoded++;
      return decoded;
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    const result = connect.call(this, destination, ...args);
    const record = records.get(this.context);
    if (record) {
      record.connections++;
      const edges = record.edges.get(this) ?? [];
      const output = args[0] ?? 0, input = args[1] ?? 0;
      if (!edges.some(edge => edge.destination === destination && edge.output === output && edge.input === input)) {
        edges.push({ destination, output, input });
        record.edges.set(this, edges);
      }
      if (destination === this.context.destination) connect.call(this, record.analyser);
    }
    if (this instanceof PannerNode) probe.pannerTargets.set(this, destination);
    return result;
  };
  AudioNode.prototype.disconnect = function (...args) {
    const result = disconnect.apply(this, args);
    const edges = records.get(this.context)?.edges;
    if (!edges) return result;
    const [destination, output, input] = args;
    const remaining = (edges.get(this) ?? []).filter(edge => {
      if (!args.length) return false;
      if (typeof destination === 'number') return edge.output !== destination;
      return edge.destination !== destination || output !== undefined && edge.output !== output
        || input !== undefined && edge.input !== input;
    });
    if (remaining.length) edges.set(this, remaining); else edges.delete(this);
    return result;
  };
  Object.defineProperty(navigator, 'getGamepads', {
    value: () => [probe.pad, null, null, null],
  });
}

async function expectUnusedPreparedAudio(page, { since = 0 } = {}) {
  await page.waitForFunction(() => window.coastProbe.context?.state === 'suspended');
  const unused = await page.evaluate(since => {
    const probe = window.coastProbe;
    const current = probe.snapshot().find(record => record.id === probe.contexts);
    return { generated: probe.ledger.length - since, live: probe.snapshot().filter(record => record.state !== 'closed').length,
      state: current.state, peak: probe.peak(), nodes: current.nodes, edges: current.edges,
      sourceStarts: current.sourceStarts, decoded: current.decoded, audioFetches: current.audioFetches, resumeCalls: current.resumeCalls };
  }, since);
  assert.deepEqual(unused, { generated: 1, live: 1, state: 'suspended', peak: 0, nodes: 0, edges: 0,
    sourceStarts: 0, decoded: 0, audioFetches: 0, resumeCalls: 0 },
  'Unused preparation creates only one current suspended silent context without beginning its graph, assets, sources or resume');
}

async function expectAudioRetirement(page, { generated, live, neverStarted = [] }) {
  await page.waitForFunction(live => window.coastProbe.snapshot().filter(record => record.state !== 'closed').length === live, live);
  const ledger = await page.evaluate(() => window.coastProbe.snapshot());
  assert.equal(ledger.length, generated);
  assert.equal(ledger.filter(record => record.state !== 'closed').length, live);
  const retired = ledger.filter(record => record.state === 'closed');
  assert.ok(retired.every(record => record.destinationEdges === 0 && record.activeSources === 0 && record.sourceContextsClosed
    && record.closeCalls > 0 && record.startsAtClose === record.sourceStarts && record.startsAfterClose === 0
    && record.sourcesAtClose === record.sources && record.sourcesAfterClose === 0),
  'Every retired context is actually closed, disconnected from its output and incapable of later source activity');
  for (const id of neverStarted) {
    const record = retired.find(record => record.id === id);
    assert.ok(record, 'The failed attempt is a retired native context');
    assert.equal(record.sourceStarts, 0, 'The failed asset attempt never began a source');
  }
}

function installProjectionProbe() {
  const gl = WebGL2RenderingContext.prototype;
  const getLocation = gl.getUniformLocation;
  const uploadMatrix = gl.uniformMatrix4fv;
  const projectionLocations = new WeakSet();
  gl.getUniformLocation = function (program, name) {
    const location = getLocation.call(this, program, name);
    if (location && name === 'projectionMatrix') projectionLocations.add(location);
    return location;
  };
  gl.uniformMatrix4fv = function (location, transpose, matrix, ...range) {
    if (projectionLocations.has(location) && matrix[11] === -1) {
      const near = matrix[14] / (matrix[10] - 1);
      // Select the exploration camera rather than shadow and reflection passes.
      if (Math.abs(near - 0.12) < 0.0001 || Math.abs(near - 0.20) < 0.0001) {
        window.coastProjection = {
          fov: Math.atan(1 / matrix[5]) * 360 / Math.PI,
          aspect: matrix[5] / matrix[0],
        };
      }
    }
    return uploadMatrix.call(this, location, transpose, matrix, ...range);
  };
}

function setPad({ axes = [0, 0, 0, 0], pressed = [], connected = true } = {}) {
  window.coastProbe.pad = connected ? {
    connected,
    id: 'Standard pad (test)',
    index: 0,
    mapping: 'standard',
    timestamp: performance.now(),
    axes,
    buttons: Array.from({ length: 17 }, (_, index) => {
      const down = pressed.includes(index);
      return { pressed: down, touched: down, value: Number(down) };
    }),
  } : null;
}

function audioPosition() {
  const { positionX, positionY, positionZ, forwardX, forwardZ } = window.coastProbe.context.listener;
  return { x: positionX.value, y: positionY.value, z: positionZ.value, fx: forwardX.value, fz: forwardZ.value };
}

async function pointStickAt(page, x, z) {
  const pose = await page.evaluate(audioPosition);
  const distance = Math.hypot(x - pose.x, z - pose.z);
  const horizontal = Math.hypot(pose.fx, pose.fz);
  const dx = (x - pose.x) / distance, dz = (z - pose.z) / distance;
  const fx = pose.fx / horizontal, fz = pose.fz / horizontal;
  // Feed the intended walking vector through the controller's axial deadzone.
  const stick = axis => Math.sign(axis) * (0.16 + Math.abs(axis) * 0.84);
  await page.evaluate(setPad, { axes: [stick(-fz * dx + fx * dz), stick(-(fx * dx + fz * dz)), 0, 0] });
  return pose;
}

async function walkTo(page, x, z, tolerance = 0.27, failureEvidence) {
  const initial = await pointStickAt(page, x, z);
  let failed = false;
  try {
    await page.waitForFunction(([x, z, tolerance, initial, observe]) => {
      const listener = window.coastProbe.context.listener;
      const distance = Math.hypot(listener.positionX.value - x, listener.positionZ.value - z);
      if (observe) {
        const now = performance.now();
        const record = window.coastProbe.walkEvidence ??= {
          initial, target: [x, z], tolerance, startedAt: now, polls: 0,
          minDistance: Infinity, maxPollGapMs: 0, finite: Object.values(initial).every(Number.isFinite), samples: [],
          inputAxes: window.coastProbe.pad?.axes?.slice(0, 4) ?? [],
        };
        const row = { elapsedMs: now - record.startedAt, x: listener.positionX.value,
          y: listener.positionY.value, z: listener.positionZ.value, distance };
        record.maxPollGapMs = Math.max(record.maxPollGapMs, record.last ? row.elapsedMs - record.last.elapsedMs : 0);
        record.polls += 1;
        record.finite &&= Object.values(row).every(Number.isFinite);
        if (distance < record.minDistance) {
          record.minDistance = distance;
          record.closest = row;
        }
        record.last = row;
        record.padConnectedAtLastPoll = Boolean(window.coastProbe.pad);
        if (record.samples.length < 64 && (!record.samples.length
          || row.elapsedMs - record.samples.at(-1).elapsedMs >= 250)) record.samples.push(row);
      }
      return distance < tolerance;
    }, [x, z, tolerance, initial, Boolean(failureEvidence)]);
  } catch (error) {
    failed = true;
    throw error;
  } finally {
    await page.evaluate(setPad, { connected: false });
    if (failed && failureEvidence) {
      // Observe the unchanged failed actuation; never steer again or change its deadline.
      let evidenceTimer;
      try {
        const evidence = await Promise.race([page.evaluate(() => {
          const probe = window.coastProbe, listener = probe.context.listener;
          const record = probe.walkEvidence;
          return { category: 'walk-wait-failed', ...record, startedAt: undefined,
            afterDisconnect: { x: listener.positionX.value, y: listener.positionY.value, z: listener.positionZ.value },
            padConnected: Boolean(probe.pad), axes: probe.pad?.axes?.slice(0, 4) ?? [],
            focused: document.hasFocus(), visibility: document.visibilityState === 'visible' ? 'visible' : 'hidden',
            contextState: ['running', 'suspended', 'closed', 'interrupted'].includes(probe.context.state)
              ? probe.context.state : 'unknown' };
        }), new Promise((_, reject) => {
          evidenceTimer = setTimeout(() => reject(new Error('WALK_EVIDENCE_TIMEOUT')), 2000);
        })]);
        if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${failureEvidence.name}.json`),
          JSON.stringify(evidence, null, 2) + '\n');
        const { samples, ...summary } = evidence;
        failureEvidence.report({ ...summary, sampleCount: samples?.length ?? 0,
          artifactWritten: Boolean(screenshotDirectory) });
      } catch {
        failureEvidence.report({ category: 'walk-failure-evidence-unavailable' });
      } finally {
        clearTimeout(evidenceTimer);
      }
    }
  }
}

function signalLevel() {
  const peak = window.coastProbe.peak();
  return peak > 0.001 && peak < 0.98 ? peak : 0;
}

async function canvasBrightness(canvas, area) {
  return canvas.evaluate((source, [x, y, width, height]) => new Promise(resolve => requestAnimationFrame(() => {
    // Select the surface presented in this animation frame, including handoffs.
    source = document.querySelector('canvas.coast-output') ?? source;
    const sample = document.createElement('canvas');
    sample.width = 16;
    sample.height = 8;
    const context = sample.getContext('2d');
    context.drawImage(source, source.width * x, source.height * y,
      source.width * width, source.height * height, 0, 0, sample.width, sample.height);
    const { data } = context.getImageData(0, 0, sample.width, sample.height);
    let total = 0;
    for (let i = 0; i < data.length; i += 4) total += data[i] + data[i + 1] + data[i + 2];
    resolve(total / (sample.width * sample.height * 3));
  })), area);
}

const skyBrightness = canvas => canvasBrightness(canvas, [0.35, 0.16, 0.30, 0.15]);

function observePosturePresentation() {
  const probe = { phase: 'loading', frames: [], xrFrames: [], inputs: [], latest: null, image: null, imageBand: null };
  window.posturePresentation = probe;
  let epoch = 0, frameAt = 0;
  const pendingInputs = [];
  const tick = at => {
    ++epoch; frameAt = at;
    for (const { row, event } of pendingInputs.splice(0)) {
      row.defaultPreventedAfterDispatch = event.defaultPrevented;
      row.afterDispatch = inputState(); row.afterDispatchFrameAt = at;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const inputState = () => {
    const canvas = document.querySelector('canvas.coast-view');
    return { hasFocus: document.hasFocus(), visibility: document.visibilityState,
      activeCanvas: document.activeElement === canvas, lockCanvas: document.pointerLockElement === canvas,
      lockPresent: document.pointerLockElement !== null,
      menuOpen: Boolean(document.querySelector('#exploration-ui-dialog')?.open) };
  };
  window.addEventListener('keydown', event => {
    if (!['KeyC', 'KeyD'].includes(event.code)) return;
    const canvas = document.querySelector('canvas.coast-view');
    const row = { phase: probe.phase, at: performance.now(), trusted: event.isTrusted, code: event.code,
      beforeMain: event.code === 'KeyC' && event.isTrusted && probe.latest ? structuredClone(probe.latest) : null,
      targetCanvas: event.target === canvas, targetTag: event.target instanceof Element ? event.target.tagName : null,
      repeat: event.repeat, ctrl: event.ctrlKey, meta: event.metaKey, alt: event.altKey,
      beforeDispatch: inputState(), defaultPreventedBeforeDispatch: event.defaultPrevented };
    probe.inputs.push(row);
    // Observe after the complete native event task, rather than between capture and bubble listeners.
    pendingInputs.push({ row, event });
  }, true);
  const states = new WeakMap(), locations = new WeakMap(), programs = new WeakMap();
  let serial = 0;
  const state = gl => {
    if (!states.has(gl)) states.set(gl, { program: null, target: null, viewport: null });
    return states.get(gl);
  };
  const prototype = WebGL2RenderingContext.prototype;
  const locate = prototype.getUniformLocation, use = prototype.useProgram;
  const bind = prototype.bindFramebuffer, viewport = prototype.viewport;
  const matrix = prototype.uniformMatrix4fv, vector = prototype.uniform3f;
  prototype.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (!programs.has(program)) programs.set(program, { serial: ++serial });
    if (location) locations.set(location, { program, name });
    return location;
  };
  prototype.useProgram = function (program) { state(this).program = program; return use.call(this, program); };
  prototype.bindFramebuffer = function (target, framebuffer) {
    if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) state(this).target = framebuffer;
    return bind.call(this, target, framebuffer);
  };
  prototype.viewport = function (x, y, width, height) {
    state(this).viewport = [x, y, width, height];
    return viewport.call(this, x, y, width, height);
  };
  prototype.uniformMatrix4fv = function (location, transpose, value, ...range) {
    const field = locations.get(location);
    if (field && ['viewMatrix', 'projectionMatrix'].includes(field.name)) {
      const offset = range[0] ?? 0;
      programs.get(field.program)[field.name] = Array.from(value).slice(offset, offset + 16);
    }
    return matrix.call(this, location, transpose, value, ...range);
  };
  prototype.uniform3f = function (location, x, y, z) {
    const field = locations.get(location);
    if (field?.name === 'cameraPosition') programs.get(field.program).cameraPosition = [x, y, z];
    return vector.call(this, location, x, y, z);
  };
  const observe = gl => {
    const current = state(gl), record = programs.get(current.program);
    const v = record?.viewMatrix, p = record?.projectionMatrix, vp = current.viewport;
    if (!v || !p || !vp || p[11] !== -1 || !frameAt) return;
    const xr = window.xrFixture.requests > window.xrFixture.ends;
    const near = p[14] / (p[10] - 1);
    const desktopMain = !xr && current.target === null && vp[0] === 0 && vp[1] === 0
      && vp[2] === gl.drawingBufferWidth && vp[3] === gl.drawingBufferHeight
      && (Math.abs(near - .12) < .0001 || Math.abs(near - .20) < .0001);
    const xrEye = xr && vp[1] === 0 && vp[2] === 320 && vp[3] === 480;
    if (!desktopMain && !xrEye) return;
    const position = [0, 1, 2].map(axis => -(v[axis * 4] * v[12]
      + v[axis * 4 + 1] * v[13] + v[axis * 4 + 2] * v[14]));
    const listener = window.coastProbe.context?.listener;
    const controls = window.postureControlReference;
    const body = controls?.camera.position;
    const eyeHeight = controls?.eyeHeight;
    const support = body && Number.isFinite(eyeHeight)
      ? controls.navigation.supportAt?.(body.x, body.z, body.y - eyeHeight + .025) : undefined;
    const row = { epoch, at: frameAt, observedAt: performance.now(), phase: probe.phase,
      position, view: [...v], projection: [...p], viewport: [...vp],
      drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], defaultTarget: current.target === null,
      cssViewport: [innerWidth, innerHeight], canvasCSS: [gl.canvas.clientWidth, gl.canvas.clientHeight], dpr: devicePixelRatio,
      program: record.serial, cameraUniform: record.cameraPosition ? [...record.cameraPosition] : null,
      listener: listener ? [listener.positionX.value, listener.positionY.value, listener.positionZ.value] : null,
      support: support ?? null, eyeHeight: eyeHeight ?? null, grounded: controls?.isGrounded ?? null,
      menuOpen: Boolean(document.querySelector('#exploration-ui-dialog')?.open),
      inputState: inputState(),
      movement: document.querySelector('[data-ui-movement]')?.textContent };
    const target = desktopMain ? probe.frames : probe.xrFrames;
    const previous = target.at(-1);
    // Many materials upload the same camera in a frame; keep one main row (or one row per XR eye).
    const sameFrame = xrEye ? target.findLastIndex(value => value.epoch === epoch && value.viewport[0] === vp[0])
      : previous?.epoch === epoch ? target.length - 1 : -1;
    if (sameFrame >= 0) target[sameFrame] = row; else target.push(row);
    if (target.length > 1600) target.shift();
    if (desktopMain) probe.latest = row;
    if (desktopMain && probe.imageBand && !probe.image && position[1] > probe.imageBand[0]
      && position[1] < probe.imageBand[1]) {
      probe.image = { phase: probe.phase, epoch, at: frameAt, pending: true };
      queueMicrotask(() => {
        try {
          // The microtask runs after the entire synchronous renderer call, not after this first material draw.
          probe.image.completedAt = performance.now();
          probe.image.completedEpoch = probe.latest.epoch;
          probe.image.completedPosition = [...probe.latest.position];
          probe.image.fullFrameDefaultTarget = state(gl).target === null;
          probe.image.pixelSize = [gl.canvas.width, gl.canvas.height];
          probe.image.scope = 'Canvas backing-buffer image after the complete main render; standing/low screenshots include the CSS page';
          probe.image.png = gl.canvas.toDataURL('image/png');
        }
        catch { probe.image.failed = true; }
        probe.image.pending = false;
      });
    }
  };
  for (const name of ['drawElements', 'drawArrays']) {
    const draw = prototype[name];
    prototype[name] = function (...args) { const result = draw.apply(this, args); observe(this); return result; };
  }
}

test('desktop C renders a continuous posture transition without changing tracked XR eyes', { timeout }, async () => {
  const page = await newPage();
  const evidence = { scope: 'Actual main-draw camera and listener; logical foot/physics have separate Controls CPU evidence',
    walkingScope: 'Two real input paths and finite rendered positions only; equal standing/crouched/Shift speeds are the unchanged Controls unit contract, not ratios between different terrain samples',
    bundles: [], transitions: [], walking: [], samplingCriteria: { durationMs: 180, endpointM: .001,
      monotonicM: .0001, intermediateCount: 3, intermediateSpacingM: .002,
      timingTolerance: 'Two observed frame intervals; not input latency', frameStep: '1.5*.5*dt/180+.002' } };
  const snapshot = () => page.evaluate(() => window.posturePresentation.latest);
  const mark = phase => page.evaluate(phase => {
    window.posturePresentation.phase = phase;
    return structuredClone(window.posturePresentation.latest);
  }, phase);
  const endpoint = y => page.waitForFunction(y => Math.abs(window.posturePresentation.latest.position[1] - y) < .001,
    y, { timeout: 4000 });
  const save = async () => {
    if (!screenshotDirectory) return;
    const { imagePng, ...observed } = await page.evaluate(() => {
      const { image, ...values } = window.posturePresentation;
      return { ...values, imagePng: image?.png ?? null, intermediateImage: image ? { ...image, png: undefined } : null };
    });
    // Preserve a completed frame before any later phase can fail and close the page.
    if (imagePng) await writeFile(join(screenshotDirectory, 'coast-posture-intermediate.png'), Buffer.from(imagePng.split(',')[1], 'base64'));
    await writeFile(join(screenshotDirectory, 'coast-posture-presentation.json'), JSON.stringify({ ...evidence, observed }, null, 2) + '\n');
  };
  const checkTransition = async (phase, before, target, { timing = true } = {}) => {
    const phaseMarkedBefore = before;
    const captured = await page.evaluate(phase => {
      const probe = window.posturePresentation;
      const input = probe.inputs.find(row => row.phase === phase && row.code === 'KeyC' && !row.repeat);
      return { input, frames: probe.frames.filter(row => row.phase === phase
        && input && row.observedAt >= input.at) };
    }, phase);
    if (captured.input?.beforeMain) before = captured.input.beforeMain;
    const samples = [before, ...captured.frames];
    const direction = Math.sign(target - before.position[1]);
    const middle = samples.filter(row => direction * (row.position[1] - before.position[1]) > .002
      && direction * (target - row.position[1]) > .002);
    const distinct = middle.filter((row, i) => i === 0 || Math.abs(row.position[1] - middle[i - 1].position[1]) > .002);
    // Only successive, actually observed phase frames define the frame allowance.
    // The static height reference may precede a screenshot or a protocol round trip.
    const phaseFrames = samples.slice(1);
    const gaps = phaseFrames.slice(1).map((row, i) => row.at - phaseFrames[i].at);
    const firstChanged = samples.find(row => Math.abs(row.position[1] - before.position[1]) > .0001);
    const final = samples.find(row => Math.abs(row.position[1] - target) < .001);
    const result = { phase, from: before.position[1], target, samples: samples.length, distinctMiddle: distinct.length,
      phaseMarkedBefore, commandBefore: captured.input?.beforeMain ?? null,
      firstChangedAt: firstChanged?.at ?? null, endpointAt: final?.at ?? null,
      firstChangedObservedAt: firstChanged?.observedAt ?? null,
      inputToObservedDrawMs: firstChanged && captured.input ? firstChanged.observedAt - captured.input.at : null,
      timingScope: 'RAF time measures interpolation; observedAt cuts real input/draw order, not physical display latency',
      changedToEndpointMs: firstChanged && final ? final.at - firstChanged.at : null,
      maximumFrameGapMs: gaps.length ? Math.max(...gaps) : null, input: captured.input };
    evidence.transitions.push(result);
    await save();
    assert.ok(captured.input?.beforeMain, 'The trusted C command records its preceding actual main frame');
    if (phase === 'reverse-up') assert.ok(before.position[1] < target - .08 && before.position[1] > target - .4,
      'The real reversal command, as well as its phase marker, arrives during the unfinished descent');
    assert.ok(firstChanged && final && distinct.length >= 3, 'Real intermediate main frames must be measured; missing samples cannot pass');
    assert.equal(result.input?.trusted, true, 'The transition begins with a real browser C key');
    for (const [i, row] of samples.entries()) {
      assert.ok(row.position.every(Number.isFinite) && row.defaultTarget, 'Finite default-target main camera');
      assert.ok(direction * (row.position[1] - before.position[1]) >= -.0001
        && direction * (target - row.position[1]) >= -.0001, 'The ordinary transition has no overshoot');
      if (row.listener) assert.ok(Math.hypot(...row.position.map((value, axis) => value - row.listener[axis])) < .001,
        'The rendered and audio-listener positions use the same presentation view');
      if (row.cameraUniform) assert.ok(Math.hypot(...row.position.map((value, axis) => value - row.cameraUniform[axis])) < .001,
        'Main shader cameraPosition agrees with the observed view matrix');
      if (i === 0) continue;
      const change = row.position[1] - samples[i - 1].position[1];
      assert.ok(direction * change >= -.0001, 'The ordinary one-direction transition is monotonic');
      assert.ok(Math.abs(change) <= 1.5 * .5 * (row.at - samples[i - 1].at) / 180 + .002,
        'Frame displacement respects the smoothstep maximum slope');
    }
    if (timing) assert.ok(result.maximumFrameGapMs !== null
      && Math.abs(result.changedToEndpointMs - 180) <= 2 * result.maximumFrameGapMs + 2,
      'Transition duration uses observed raw frame time, separate from input latency');
  };
  try {
    await page.route('**/assets/CoastApp-*.js', async route => {
      const response = await route.fetch(), source = await response.text();
      const marker = 'this.world.prepareRender?.(';
      assert.equal(source.split(marker).length - 1, 1, 'One existing pre-render boundary for read-only Controls observation');
      const body = source.replace(marker, 'window.postureControlReference=this.controls,' + marker);
      evidence.bundles.push({ originalSha256: createHash('sha256').update(source).digest('hex'),
        observationSha256: createHash('sha256').update(body).digest('hex') });
      await route.fulfill({ response, body });
    });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.addInitScript({ content: `(${installSimulatedXR.toString()})({layerType:'projection'});`
      + `(${installBrowserProbes.toString()})();(${observePosturePresentation.toString()})();` });
    // This probe samples the WebGL default framebuffer and its camera uniforms.
    await page.goto(url + '?renderer=webgl', { waitUntil: 'commit' });
    await page.waitForFunction(() => window.posturePresentation.latest && document.hasFocus());
    await toggleSound(page, 'environment', { from: false });
    await page.waitForFunction(() => window.coastProbe.context?.state === 'running');
    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    await page.waitForFunction(() => {
      const row = window.posturePresentation.latest;
      return row.listener && Math.hypot(...row.position.map((value, axis) => value - row.listener[axis])) < .001;
    });
    const standing = await snapshot(), lowY = standing.position[1] - .5;
    if (screenshotDirectory) await page.evaluate(([a, b]) => { window.posturePresentation.imageBand = [a, b]; }, [lowY + .12, lowY + .38]);
    await capture(page, 'coast-posture-standing');
    const downBefore = await mark('down'); await page.keyboard.press('c'); await endpoint(lowY);
    await checkTransition('down', downBefore, lowY);
    await capture(page, 'coast-posture-low');
    let before = await mark('up'); await page.keyboard.press('c'); await endpoint(standing.position[1]);
    await checkTransition('up', before, standing.position[1]);

    before = await mark('reverse-down'); await page.keyboard.press('c');
    await page.waitForFunction(y => {
      const probe = window.posturePresentation, current = probe.latest.position[1];
      if (!(current < y - .08 && current > y - .4)) return false;
      // Capture and mark in the existing frame predicate, without another
      // protocol round trip before the real reversal key is dispatched.
      probe.reversalBefore = structuredClone(probe.latest); probe.phase = 'reverse-up';
      return true;
    }, standing.position[1], { timeout: 4000 });
    await page.keyboard.press('c'); await endpoint(standing.position[1]);
    const reversal = await page.evaluate(() => window.posturePresentation.reversalBefore);
    evidence.reversal = { from: before, at: reversal };
    await save();
    assert.ok(reversal.position[1] < standing.position[1] - .08 && reversal.position[1] > lowY + .1,
      'The second real C key reverses an unfinished transition');
    await checkTransition('reverse-up', reversal, standing.position[1]);

    const menuEntry = await page.locator('[data-ui-entry]').boundingBox();
    assert.ok(menuEntry, 'The actual menu entry is visible before the transition');
    before = await mark('menu-down'); await page.keyboard.press('c');
    // Opening the menu clears queued input. Wait for the first rendered descent
    // so the click interrupts a transition that has actually started.
    await page.waitForFunction(([high, low]) => {
      const frame = window.posturePresentation.latest;
      return frame.phase === 'menu-down' && !frame.menuOpen
        && frame.position[1] < high - .002 && frame.position[1] > low + .002;
    }, [standing.position[1], lowY], { timeout: 4000 });
    // Premeasure the stationary target: locator stability waits otherwise open
    // the menu after the 180ms posture transition has already completed.
    await page.mouse.click(menuEntry.x + menuEntry.width / 2, menuEntry.y + menuEntry.height / 2);
    await endpoint(lowY);
    await checkTransition('menu-down', before, lowY);
    evidence.menuDuringTransition = await page.evaluate(lowY => window.posturePresentation.frames.some(row =>
      row.phase === 'menu-down' && row.menuOpen && row.position[1] > lowY + .002), lowY);
    await save();
    assert.equal(evidence.menuDuringTransition, true, 'A genuinely open menu does not freeze the unfinished visual transition');
    await closeWorkspace(page); await page.locator('canvas.coast-view').focus();
    await page.keyboard.press('c'); await endpoint(standing.position[1]);

    await mark('reduced-mid'); await page.keyboard.press('c');
    await page.waitForFunction(y => window.posturePresentation.latest.position[1] < y - .05
      && window.posturePresentation.latest.position[1] > y - .45, standing.position[1]);
    evidence.reducedMotion = { before: await snapshot(), changedAt: await page.evaluate(() => performance.now()) };
    await page.emulateMedia({ reducedMotion: 'reduce' }); await endpoint(lowY);
    evidence.reducedMotion.after = await snapshot();
    await save();
    assert.ok(evidence.reducedMotion.after.at - evidence.reducedMotion.changedAt < 180,
      'Changing reduced-motion during the transition retires the remaining visual interpolation');
    await page.keyboard.press('c'); await endpoint(standing.position[1]);
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    for (const posture of ['standing', 'crouch']) {
      // Each trial starts on the same open paving by ordinary travel. Its stone faces vary by ±1.5mm. At yaw -.64,
      // D400ms remains clear of the main-deck boundary, viewers, pavilion and upper deck.
      await travelTo(page, { world: 'overlook', place: 'main-deck', destinationLabel: '中央展望デッキ' });
      await page.waitForFunction(() => {
        const row = window.posturePresentation.latest;
        return document.querySelector('.exploration-world')?.textContent === '丘陵展望台'
          && row.movement === '歩行' && Math.hypot(row.position[0] + 7, row.position[2] + 20.9) < .001
          && Number.isFinite(row.support) && row.grounded && row.eyeHeight === 1.65
          && Math.abs(row.position[1] - row.support - 1.65) < .001;
      });
      await page.locator('canvas.coast-view').focus();
      if (posture === 'crouch') {
        const walkingStandingY = (await snapshot()).position[1];
        await page.keyboard.press('c'); await endpoint(walkingStandingY - .5);
      }
      await mark(`walk-${posture}`);
      await page.locator('canvas.coast-view').focus();
      await page.waitForFunction(() => document.hasFocus() && document.visibilityState === 'visible'
        && document.activeElement === document.querySelector('canvas.coast-view')
        && !document.querySelector('#exploration-ui-dialog')?.open, undefined, { timeout: 4000 });
      const admission = await page.evaluate(() => {
        const canvas = document.querySelector('canvas.coast-view');
        return { at: performance.now(), hasFocus: document.hasFocus(), visibility: document.visibilityState,
          activeCanvas: document.activeElement === canvas, lockCanvas: document.pointerLockElement === canvas,
          lockPresent: document.pointerLockElement !== null,
          menuOpen: Boolean(document.querySelector('#exploration-ui-dialog')?.open) };
      });
      const trial = { posture, admission };
      evidence.walking.push(trial);
      await save();
      assert.ok(admission.hasFocus && admission.visibility === 'visible' && admission.activeCanvas
        && !admission.menuOpen && (!admission.lockPresent || admission.lockCanvas), 'The real walking input has an available scene owner');
      const from = await snapshot();
      await page.keyboard.down('d');
      try {
        const inputAt = await page.evaluate(phase => window.posturePresentation.inputs.findLast(row => row.phase === phase && row.code === 'KeyD')?.at, `walk-${posture}`);
        if (Number.isFinite(inputAt)) await page.waitForFunction(at => window.posturePresentation.latest.at >= at + 400, inputAt, { timeout: 4000 });
      } finally { await page.keyboard.up('d'); }
      const input = await page.evaluate(phase => window.posturePresentation.inputs.findLast(row => row.phase === phase && row.code === 'KeyD'), `walk-${posture}`);
      const to = await snapshot();
      Object.assign(trial, { input, from, to, speed: Math.hypot(to.position[0] - from.position[0],
        to.position[2] - from.position[2]) / ((to.at - from.at) / 1000) });
      await save();
      assert.ok(input?.trusted && input.targetCanvas && !input.repeat && !input.ctrl && !input.meta && !input.alt
        && input.defaultPreventedAfterDispatch, 'The trusted D event reaches the normal Controls keyboard path');
      const expectedEyeHeight = posture === 'standing' ? 1.65 : 1.15;
      for (const row of [from, to]) {
        assert.ok(Number.isFinite(row.support) && row.grounded && row.eyeHeight === expectedEyeHeight,
          'Both stable postures use their expected eye height on an actual grounded support');
        assert.ok(Math.abs(row.position[1] - row.support - expectedEyeHeight) < .001,
          'Both stable eye heights keep their feet on the actual rendered paving support');
      }
    }
    await save();
    assert.ok(evidence.walking.every(row => row.speed > .2 && row.to.position.every(Number.isFinite)),
      'Both real walking inputs advance with finite rendered positions; speed equality is covered by the Controls unit');

    await travelTo(page, { world: 'overlook', place: 'main-deck', destinationLabel: '中央展望デッキ' });
    await page.waitForFunction(() => window.posturePresentation.latest.movement === '歩行'
      && Math.abs(window.posturePresentation.latest.position[1] - 347.65) < .001
      && Math.hypot(window.posturePresentation.latest.position[0] + 7, window.posturePresentation.latest.position[2] + 20.9) < .001);
    evidence.worldReset = await snapshot();
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.ui?.handheld?.rearming === false
      && window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
    const menu = await prepareSimulatedXRMenu(page);
    await openXRHome(page); await selectXRTarget(page, 'nav.preferences');
    await selectXRTarget(page, 'nav.preferences.controls');
    await selectXRTarget(page, 'exploration.posture');
    await page.evaluate(() => { window.posturePresentation.phase = 'xr-low'; });
    evidence.xrBefore = await page.evaluate(() => ({ head: { ...window.xrFixture.head }, eyes: structuredClone(window.xrFixture.eyePoses) }));
    await selectXRTarget(page, 'exploration.posture:crouch');
    evidence.xrAfter = await page.evaluate(() => ({ head: { ...window.xrFixture.head }, eyes: structuredClone(window.xrFixture.eyePoses) }));
    await save();
    assert.deepEqual(evidence.xrAfter.head, evidence.xrBefore.head, 'Virtual posture does not modify the supplied tracked head');
    for (const eye of [0, 320]) assert.ok(Math.abs(evidence.xrAfter.eyes[eye].y - evidence.xrBefore.eyes[eye].y + .5) < .002,
      'The simulated tracked XR eye keeps the existing half-metre virtual posture endpoint');
    const lowEyes = await page.evaluate(() => structuredClone(window.xrFixture.eyePoses));
    await page.evaluate(async () => { await window.xrFixture.mutate({ frames: 20 }); });
    const heldEyes = await page.evaluate(() => structuredClone(window.xrFixture.eyePoses));
    evidence.xrTransitionFrames = await page.evaluate(() => window.posturePresentation.xrFrames.filter(row => row.phase === 'xr-low'));
    await save();
    assert.ok(evidence.xrTransitionFrames.length >= 4, 'Both actual synthetic eye draws were observed');
    for (const row of evidence.xrTransitionFrames) {
      const eye = row.viewport[0], beforeY = evidence.xrBefore.eyes[eye].y, afterY = evidence.xrAfter.eyes[eye].y;
      assert.ok(Math.min(Math.abs(row.position[1] - beforeY), Math.abs(row.position[1] - afterY)) < .002,
        'Every sampled XR eye is at an immediate endpoint, without desktop intermediate offsets');
    }
    for (const eye of [0, 320]) assert.ok(Math.abs(heldEyes[eye].y - lowEyes[eye].y) < .0001,
      'No desktop visual residual is added to stationary tracked XR eyes');
    await exitXR(page);
    await menu.restore();
    // exitXR already observes session end; its last XR UI snapshot is no longer updated.
    await page.waitForFunction(() => window.posturePresentation.latest.phase === 'xr-low');
    evidence.desktopAfterXR = await snapshot();
    if (screenshotDirectory) {
      const image = await page.evaluate(() => window.posturePresentation.image);
      if (image?.png) await writeFile(join(screenshotDirectory, 'coast-posture-intermediate.png'), Buffer.from(image.png.split(',')[1], 'base64'));
      assert.ok(image?.png && !image.failed && image.fullFrameDefaultTarget && image.completedEpoch === image.epoch,
        'The intermediate image is the completed native main frame, captured after the whole render call');
    }
  } finally {
    try { await save(); } finally { await page.close(); }
  }
});

// Multiple cold constructions and timed movement/audio phases share a total budget;
// every existing individual input/wait deadline is unchanged.
test('the coast renders, wades, dives, flies, spatializes audio, and resets rendering quality', { timeout: 120_000 }, async t => {
  const diagnosticStart = performance.now();
  const reportStage = label => t.diagnostic(label + ' ELAPSED_MS=' + Math.round(performance.now() - diagnosticStart));
  const page = await newPage();
  const abort = () => { void page.close().catch(() => {}); };
  t.signal.addEventListener('abort', abort, { once: true });
  t.after(() => t.signal.removeEventListener('abort', abort));
  const errors = [];
  const recordings = new Set();
  const externalRequests = new Set();
  const appOrigin = new URL(url).origin;
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`${message.location().url}: ${message.text()}`);
  });
  page.on('response', response => {
    const path = new URL(response.url()).pathname;
    if (path.includes('/sound/') && response.ok()) recordings.add(path.split('/').at(-1));
  });
  page.on('request', request => {
    const target = new URL(request.url());
    if ((target.protocol === 'http:' || target.protocol === 'https:') && target.origin !== appOrigin) {
      externalRequests.add(target.origin);
    }
  });
  await page.addInitScript(installBrowserProbes, { measureFootsteps: true });
  try {
    reportStage('COAST_RENDER_STAGE=STARTUP_ASSETS');
    const sceneryAssets = Promise.all([
      'limestone.webp', 'sand.webp', 'cumulus.webp',
      'forest-litter.webp', 'forest-rock.webp', 'forest-mud.webp', 'forest-relief.webp',
      'forest-bark.webp', 'forest-bark-height.webp',
      'scenery/boulder.glb', 'scenery/ferns.glb', 'scenery/moss.glb', 'scenery/shelf.glb',
    ].map(file =>
      page.waitForResponse(response => new URL(response.url()).pathname.endsWith(`/coast-materials/${file}`))));
    const [, loadedAssets] = await Promise.all([page.goto(url, { waitUntil: 'commit' }), sceneryAssets]);
    const quality = uiControl(workspace(page), 'settings.quality');
    const flight = uiControl(workspace(page), 'exploration.flight');
    const canvas = page.locator('canvas.coast-view');
    await page.waitForFunction(width => document.querySelector('canvas.coast-view')?.width === width, lightWidth);
    for (const response of loadedAssets) {
      assert.ok(response.ok(), `Scenery asset request failed: ${response.url()}`);
      assert.equal(await response.finished(), null);
    }
    await openView(page, 'preferences.display');
    assert.equal(await quality.inputValue(), 'light');
    await closeWorkspace(page);
    await expectUnusedPreparedAudio(page);
    const fonts = await page.evaluate(() =>
      ['.exploration-world', '[data-ui-movement]', '[data-ui-entry]']
        .map(selector => Number.parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
    assert.ok(fonts.every(size => size >= 16), 'HUD text preserves the secondary text minimum');
    assert.ok(fonts[2] >= 20, 'The primary operation entry remains readable');
    // Purpose-view typography, target size and 4K/reflow are exercised by exploration-ui.browser.test.mjs.
    await capture(page, 'lagoon-light');

    reportStage('COAST_RENDER_STAGE=AUDIO_FAILURE_RECOVERY');
    await openView(page, 'environment.sound');
    const audioToggle = uiControl(workspace(page), 'settings.sound.environment');
    const audioRetry = uiControl(workspace(page), 'settings.sound.resume');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    let failWaveOnce = true;
    let releaseWaveFailure;
    const blockedWaveFailure = new Promise(resolve => { releaseWaveFailure = resolve; });
    await page.route('**/sound/swell.flac', async route => {
      if (failWaveOnce) {
        failWaveOnce = false;
        await blockedWaveFailure;
        await route.fulfill({ status: 200, body: '' });
        return;
      }
      await route.continue();
    });
    await audioToggle.click();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await workspace(page).locator('[data-ui-status]').textContent(), '音声を準備しています。');
    await audioToggle.click();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await openView(page, 'environment.sound');
    await toggleSound(page, 'footsteps', { close: false, from: true });
    assert.equal(await audioRetry.isEnabled(), false);
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('lumen-pilgrimage:sound')).environmentOn), false);

    await audioToggle.click();
    await toggleSound(page, 'footsteps', { close: false, from: false });
    await openView(page, 'environment.sound');
    releaseWaveFailure();
    await page.waitForFunction(() => document.querySelector('[data-ui-status]')?.textContent?.includes(
      '音声を開始できませんでした'));
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.isEnabled(), true);
    await audioRetry.click();
    await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
    assert.equal(await workspace(page).locator('[data-ui-status]').textContent(), '');
    await page.waitForFunction(signalLevel, undefined, { polling: 100 });
    await expectAudioRetirement(page, { generated: 2, live: 1, neverStarted: [1] });
    reportStage('COAST_RENDER_STAGE=AUDIO_RUNNING');
    const graph = () => ({
      contexts: window.coastProbe.snapshot().filter(record => record.state !== 'closed').length,
      contextId: window.coastProbe.contexts,
      contextState: window.coastProbe.context.state,
      decoded: window.coastProbe.decoded,
      delays: window.coastProbe.delays.length,
      panners: window.coastProbe.panners.map(node => [
        node.panningModel, node.distanceModel, node.rolloffFactor,
        node.positionX.value, node.positionY.value,
      ]),
    });
    const initialZ = await page.evaluate(() => {
      window.coastProbe.originalContext = window.coastProbe.context;
      window.coastProbe.originalPanners = window.coastProbe.panners.slice();
      return window.coastProbe.panners.map(node => node.positionZ.value);
    });
    const beforeSwitch = await page.evaluate(graph);
    const start = await page.evaluate(audioPosition);
    assert.equal(beforeSwitch.contexts, 1);
    assert.equal(beforeSwitch.contextState, 'running');
    assert.deepEqual([...recordings].sort(), [
      'bubbles', 'canal', 'crickets', 'fall', 'finch', 'foam', 'gravel', 'gull', 'leaves',
      'sand', 'splash', 'stroke', 'swell', 'thrush', 'wade', 'warbler', 'whiteeye', 'woods',
    ].map(name => name + '.flac'));
    assert.equal(beforeSwitch.decoded, recordings.size);
    assert.ok(await page.evaluate(() => window.coastProbe.panners.filter(node =>
      node.positionY.value > 18 && node.maxDistance >= 700 && node.panningModel === 'HRTF').length >= 3));
    const positions = beforeSwitch.panners.map((panner, i) => [...panner, initialZ[i]]);
    const reflected = positions.filter(([model, , rolloff, , y]) => model === 'HRTF' && rolloff > 0 && y < 0);
    assert.ok(reflected.length >= 2);
    assert.ok(beforeSwitch.delays > reflected.length, 'rock returns add delays beyond the water reflections');
    assert.ok(reflected.every(([, , , x, y, z]) => positions.some(([, , , dryX, dryY, dryZ]) =>
      x === dryX && -y === dryY && z === dryZ)), 'reflected sources mirror dry sources across the water');
    await page.waitForFunction(z => window.coastProbe.panners.some((node, i) =>
      Math.abs(node.positionZ.value - z[i]) > 0.4), initialZ);
    await sampleRendering(page, 'light');

    reportStage('COAST_RENDER_STAGE=QUALITY_HIGH');
    await setQuality(page, 'high');
    await openView(page, 'preferences.display');
    assert.equal(await quality.inputValue(), 'high');
    await closeWorkspace(page);
    assert.equal(await canvas.evaluate(node => node.width), viewport.width);
    const afterGraph = await page.evaluate(graph);
    assert.deepEqual({ ...afterGraph, panners: afterGraph.panners.map(voice => voice.slice(0, 3)) },
      { ...beforeSwitch, panners: beforeSwitch.panners.map(voice => voice.slice(0, 3)) });
    assert.ok(await page.evaluate(() => window.coastProbe.panners.every((node, i) =>
      node === window.coastProbe.originalPanners[i])));
    const afterSwitch = await page.evaluate(audioPosition);
    assert.ok(Math.hypot(start.x - afterSwitch.x, start.y - afterSwitch.y, start.z - afterSwitch.z) < 0.05);
    await capture(page, 'lagoon-high');
    await sampleRendering(page, 'high');
    await setQuality(page, 'light');

    reportStage('COAST_RENDER_STAGE=MIX_AND_RESUME');
    const volume = page.getByRole('slider', { name: '全体音量' });
    await toggleSound(page, 'environment', { close: false, from: true });
    await expectSoundState(page, 'environment', false);
    assert.equal(await workspace(page).locator('[data-ui-status]').textContent(), '');
    await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    assert.equal(await workspace(page).locator('[data-ui-status]').textContent(), '');
    await page.waitForFunction(signalLevel, undefined, { polling: 100 });
    await volume.press('Home');
    assert.equal(await volume.inputValue(), '0');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);
    await volume.press('End');
    await page.waitForFunction(signalLevel, undefined, { polling: 100 });
    await toggleSound(page, 'environment', { close: false, from: true });
    await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);
    assert.equal(await volume.inputValue(), '300');
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    await page.waitForFunction(signalLevel, undefined, { polling: 100 });
    assert.equal(await volume.inputValue(), '300');
    await page.evaluate(() => window.coastProbe.context.suspend());
    await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === false);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await workspace(page).locator('[data-ui-status]').textContent(), '');
    await audioRetry.click();
    await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
    await page.waitForFunction(() => window.coastProbe.context.state === 'running');
    assert.equal(await page.evaluate(() => window.coastProbe.decoded), beforeSwitch.decoded);

    reportStage('COAST_RENDER_STAGE=JUMP_AND_WADING');
    await closeWorkspace(page);
    await resumeExploration(page);
    await page.waitForFunction(() => document.pointerLockElement?.classList.contains('coast-view'));
    await page.keyboard.press('Space');
    await page.waitForFunction(y => window.coastProbe.context.listener.positionY.value > y + 0.45, start.y);
    await page.waitForFunction(y => Math.abs(window.coastProbe.context.listener.positionY.value - y) < 0.03, start.y);
    await page.evaluate(() => window.coastProbe.beginFootstepWindow());
    await page.keyboard.down('w');
    await page.waitForFunction(({ x, z }) => {
      const listener = window.coastProbe.context.listener;
      return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) > 0.8;
    }, start);
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '浅瀬');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '遊泳');
    const contacts = await page.evaluate(() => window.coastProbe.endFootstepWindow());
    const wadingSteps = contacts.steps.filter(step => step.material === 'wade.flac').length;
    assert.ok(wadingSteps > 0, 'grounded wading plays its shallow-water sample');
    t.diagnostic(`Shallow-water samples during approach: ${wadingSteps}`);
    reportStage('COAST_RENDER_STAGE=SWIMMING_AND_DIVING');
    const firstWater = await page.evaluate(audioPosition);
    await page.waitForFunction(z => window.coastProbe.context.listener.positionZ.value < z - 8.0, firstWater.z);
    await page.keyboard.up('w');
    await page.waitForFunction(() => window.coastProbe.context.listener.positionY.value < 0.75);
    const swimming = await page.evaluate(audioPosition);
    assert.ok(swimming.y > 0.4 && swimming.z < start.z - 10);
    await capture(page, 'lagoon-swim');
    await page.keyboard.down('c');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '潜水'
      && window.coastProbe.context.listener.positionY.value < -1.05);
    await page.keyboard.up('c');
    const submerged = await page.evaluate(audioPosition);
    await capture(page, 'lagoon-submerged');
    await page.keyboard.down('w');
    await page.waitForFunction(z => window.coastProbe.context.listener.positionZ.value < z - 2.1, submerged.z);
    await page.keyboard.up('w');
    assert.ok(await page.evaluate(() => window.coastProbe.context.listener.positionY.value < -0.8));
    await page.keyboard.press('Space');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '遊泳'
      && window.coastProbe.context.listener.positionY.value > 0.57);

    await page.evaluate(setPad, { pressed: [1] });
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '潜水'
      && window.coastProbe.context.listener.positionY.value < -0.53);
    await page.evaluate(setPad, { pressed: [0] });
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '遊泳'
      && window.coastProbe.context.listener.positionY.value > 0.57);
    await page.evaluate(setPad, { connected: false });
    const waterAfterDiving = await page.evaluate(audioPosition);
    reportStage('COAST_RENDER_STAGE=FLIGHT_AND_GAMEPAD');
    await page.keyboard.press('f');
    await page.keyboard.down('Space');
    await page.waitForFunction(y => window.coastProbe.context.listener.positionY.value > y + 4, waterAfterDiving.y);
    await page.keyboard.up('Space');
    await page.keyboard.press('f');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '遊泳');
    const afterSplash = await page.evaluate(audioPosition);
    assert.ok(Math.hypot(afterSplash.x - waterAfterDiving.x, afterSplash.z - waterAfterDiving.z) < 0.1);

    await page.keyboard.down('s');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '歩行');
    await page.keyboard.up('s');
    await canvas.evaluate(node => node.dispatchEvent(new MouseEvent('mousemove', { movementX: 220 })));
    await page.waitForFunction(fx => Math.abs(window.coastProbe.context.listener.forwardX.value - fx) > 0.15, start.fx);
    const walked = await page.evaluate(audioPosition);
    assert.ok(walked.y >= 1.55, 'returning to the beach restores walking height');

    await page.keyboard.press('f');
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '自由飛行');
    await page.keyboard.down('Space');
    const flightHeight = walked.y + (screenshotDirectory ? 9 : 3);
    await page.waitForFunction(y => window.coastProbe.context.listener.positionY.value > y, flightHeight);
    await page.keyboard.up('Space');
    const beforeDescent = await page.evaluate(audioPosition);
    await page.keyboard.down('c');
    try {
      await page.waitForFunction(y => window.coastProbe.context.listener.positionY.value < y - 0.5, beforeDescent.y);
    } finally {
      await page.keyboard.up('c');
    }
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    await finishPointerLook(page);
    await page.locator('[data-ui-entry]').waitFor();
    await capture(page, 'lagoon-flight');

    const flown = await page.evaluate(audioPosition);
    await page.evaluate(setPad, { axes: [0.55, -0.6, -0.5, 0], pressed: [1] });
    await page.waitForFunction(({ x, z, fx, y }) => {
      const listener = window.coastProbe.context.listener;
      return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) > 0.6
        && Math.abs(listener.forwardX.value - fx) > 0.12 && listener.positionY.value < y - 0.5;
    }, flown);
    await page.evaluate(setPad, { pressed: [3] });
    await page.waitForFunction(() => Boolean(document.querySelector('[data-ui-movement]')?.textContent) && document.querySelector('[data-ui-movement]').textContent !== '自由飛行');
    await page.evaluate(setPad, { connected: false });

    await expectAudioRetirement(page, { generated: 2, live: 1, neverStarted: [1] });
    assert.equal(await page.evaluate(() => window.coastProbe.context === window.coastProbe.originalContext), true);
    assert.equal(await page.evaluate(() => window.coastProbe.contexts), beforeSwitch.contextId,
      'The same recovered native context survives mix, resume, movement and quality changes');
    reportStage('COAST_RENDER_STAGE=RELOAD_DEFAULTS');
    await setQuality(page, 'high');
    await page.reload({ waitUntil: 'commit' });
    await page.waitForFunction(width => document.querySelector('canvas.coast-view')?.width === width, lightWidth);
    await openView(page, 'preferences.display');
    assert.equal(await quality.inputValue(), 'light');
    await openView(page, 'preferences.controls');
    assert.equal(await flight.getAttribute('aria-pressed'), 'false');
    await openView(page, 'environment.sound');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await volume.inputValue(), '300');
    await closeWorkspace(page);
    assert.deepEqual([...externalRequests], []);
    assert.deepEqual(errors, []);
    reportStage('COAST_RENDER_STAGE=COMPLETE');
  } finally {
    await page.close();
  }
});

test('sound settings align and follow fast travel without starting audio on a fresh visit', { timeout }, async t => {
  const page = await newPage();
  let documentHandle;
  const shell = workspace(page);
  const volume = uiControl(shell, 'settings.sound.master');
  const steps = uiControl(shell, 'settings.sound.level.footsteps');
  const birds = uiControl(shell, 'settings.sound.level.birds');

  function sliderLayout() {
    return ['settings.sound.master', 'settings.sound.level.footsteps', 'settings.sound.level.birds'].map(id => {
      const input = document.querySelector(`[data-ui-control="${id}"]`);
      const row = input.closest('.exploration-control'), value = input.parentElement;
      const label = row.querySelector('label'), output = value.querySelector('output');
      const rect = node => { const box = node.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom }; };
      return { id, ...rect(input), row: rect(row), label: rect(label), value: rect(value), output: rect(output),
        gap: Number.parseFloat(getComputedStyle(value).columnGap), labelMatches: label.htmlFor === input.id };
    });
  }
  async function goTo(label, world) {
    const places = { overlook: 'main-deck', residence: 'living-window', cinema: 'center', coast: 'inlet' };
    const coastReturn = world === 'coast';
    try { await travelTo(page, { world, place: places[world], destinationLabel: label, arrivalTimeout: coastReturn ? 25_000 : undefined }); }
    catch (error) { if (coastReturn) await diagnoseCoastArrivalFailure(page, t); throw error; }
    assert.equal(await page.evaluate(previous => document === previous, documentHandle), true,
      'Public world travel keeps the same document and its native audio ledger');
  }

  await page.addInitScript(installBrowserProbes);
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto(url, { waitUntil: 'commit' });
    documentHandle = await page.evaluateHandle(() => document);
    await openView(page, 'environment.overview');
    assert.equal(await volume.inputValue(), '100');
    assert.equal(await uiControl(shell, 'settings.sound.footsteps').count(), 0);
    assert.equal(await steps.isVisible(), false);
    assert.equal(await birds.isVisible(), false);
    await openView(page, 'environment.sound');
    assert.equal(await steps.count(), 1, 'The detailed view exposes one authoritative footsteps slider');
    assert.equal(await steps.inputValue(), '100');
    const desktop = await page.evaluate(sliderLayout);
    const actions = await uiControl(shell, 'settings.sound.environment').evaluate(node => {
      const buttons = [node, document.querySelector('[data-ui-control="settings.sound.footsteps"]')];
      const rect = element => { const box = element.getBoundingClientRect();
        return { x: box.x, width: box.width, height: box.height, right: box.right }; };
      return buttons.map(button => ({ ...rect(button), value: rect(button.parentElement),
        row: rect(button.closest('.exploration-control')) }));
    });
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'coast-sound-settings-desktop-geometry.json'), JSON.stringify({ desktop, actions }, null, 2) + '\n');
    assert.ok(desktop.every(track => track.width > 0 && Math.abs(track.width - desktop[0].width) <= 1), JSON.stringify(desktop));
    assert.equal(new Set(desktop.map(track => Math.round(track.x))).size, 1, 'Range inputs align within the shared value column');
    assert.ok(desktop.every(track => track.labelMatches && Math.abs(track.label.x - desktop[0].label.x) <= 1
      && track.label.right <= track.value.x + 1 && Math.abs(track.value.x - desktop[0].value.x) <= 1),
    'Each real label is linked to its range and stays in the aligned non-overlapping label column');
    assert.ok(desktop.every(track => Math.abs(track.x - track.value.x) <= 1 && track.height >= 44
      && Math.abs(track.right + track.gap - track.output.x) <= 1 && Math.abs(track.output.right - track.value.right) <= 1
      && Math.abs(track.value.right - track.row.right) <= 1), 'Range input plus its real output fills its value column');
    assert.ok(actions.every(action => Math.abs(action.width - action.value.width) <= 1 && action.height >= 44
      && Math.abs(action.x - action.value.x) <= 1 && Math.abs(action.value.x - action.row.x) <= 1
      && Math.abs(action.value.right - action.row.right) <= 1), 'Each toggle fills its own full row and retains its original target minimum');
    await capture(page, 'coast-sound-settings-desktop');

    for (const size of [{ width: 375, height: 740 }, { width: 667, height: 375 }]) {
      await page.setViewportSize(size);
      const compact = await page.evaluate(sliderLayout);
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, `coast-sound-settings-${size.width}-geometry.json`), JSON.stringify(compact, null, 2) + '\n');
      assert.ok(compact.every(track => track.x === compact[0].x && track.width === compact[0].width));
      assert.ok(compact.every(track => track.labelMatches && track.label.bottom <= track.value.y + 1
        && Math.abs(track.x - track.value.x) <= 1 && Math.abs(track.value.x - track.row.x) <= 1
        && Math.abs(track.right + track.gap - track.output.x) <= 1 && Math.abs(track.output.right - track.value.right) <= 1
        && Math.abs(track.value.right - track.row.right) <= 1 && track.height >= 44),
      'At compact widths the linked label stacks above a complete, equal-width range/output row');
      assert.ok(compact[0].width > 0 && compact[0].width <= size.width - 24);
      assert.equal(await shell.evaluate(panel => panel.scrollWidth <= panel.clientWidth), true);
      if (size.width > size.height) {
        await birds.scrollIntoViewIfNeeded();
        for (const utility of ['[data-ui-back]', '[data-ui-close]']) assert.ok(await shell.locator(utility).evaluate(node => {
          const bounds = node.getBoundingClientRect();
          return bounds.top >= 0 && bounds.bottom <= innerHeight
            && node.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2));
        }), 'The task utilities remain reachable while the sound list scrolls');
        await volume.scrollIntoViewIfNeeded();
        const masterVisible = await volume.evaluate(node => {
          const bounds = node.getBoundingClientRect();
          const body = node.closest('[data-ui-view]').getBoundingClientRect();
          return bounds.top >= body.top && bounds.bottom <= body.bottom;
        });
        assert.equal(masterVisible, true);
      }
      await capture(page, `coast-sound-settings-${size.width}`);
    }

    await page.setViewportSize({ width: 1280, height: 800 });
    await volume.press('End');
    await steps.press('ArrowLeft');
    await birds.press('Home');
    assert.equal(await volume.getAttribute('aria-valuetext'), '300%');
    await expectUnusedPreparedAudio(page);
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    await toggleSound(page, 'footsteps', { close: false, from: true });
    const beforeOverlook = await page.evaluate(() => window.coastProbe.contexts);
    await goTo('中央展望デッキ', 'overlook');

    // Observe automatic restoration before another trusted navigation click.
    await page.waitForFunction(() => window.coastProbe.context?.state === 'running');
    assert.equal(await page.evaluate(() => window.coastProbe.context.state), 'running');
    await expectAudioRetirement(page, { generated: beforeOverlook + 1, live: 1 });
    await openView(page, 'environment.overview');
    assert.equal(await uiControl(shell, 'settings.sound.environment').getAttribute('aria-pressed'), 'true');
    assert.equal(await steps.isVisible(), false);
    assert.equal(await volume.inputValue(), '300');
    await openView(page, 'environment.sound');
    assert.equal(await uiControl(shell, 'settings.sound.resume').isDisabled(), true);
    assert.equal(await steps.inputValue(), '99');
    assert.equal(await uiControl(shell, 'settings.sound.footsteps').getAttribute('aria-pressed'), 'false');
    assert.equal(await birds.inputValue(), '0');
    assert.equal(await page.getByRole('slider', { name: '交通音' }).isVisible(), true);
    assert.equal(await page.getByRole('slider', { name: '水音' }).count(), 0);
    await toggleSound(page, 'environment', { close: false, from: true });

    for (const [label, world] of [
      ['リビング南窓', 'residence'], ['中段中央（R09）', 'cinema'], ['入り江の浜', 'coast'],
    ]) {
      const beforeTravel = await page.evaluate(() => {
        const probe = window.coastProbe;
        return { contexts: probe.contexts, sourceStarts: probe.sourceStarts,
          audioFetches: probe.audioFetches, resumeCalls: probe.resumeGestures.length };
      });
      await goTo(label, world);
      await openView(page, 'environment.overview');
      await volume.waitFor();
      assert.equal(await steps.isVisible(), false);
      await openView(page, 'environment.sound');
      assert.equal(await volume.inputValue(), '300');
      assert.equal(await steps.inputValue(), '99');
      assert.equal(await uiControl(shell, 'settings.sound.environment').getAttribute('aria-pressed'), 'false');
      assert.equal(await uiControl(shell, 'settings.sound.footsteps').getAttribute('aria-pressed'), 'false');
      const afterTravel = await page.evaluate(() => {
        const probe = window.coastProbe;
        return { contexts: probe.contexts, sourceStarts: probe.sourceStarts,
          audioFetches: probe.audioFetches, resumeCalls: probe.resumeGestures.length };
      });
      assert.deepEqual(afterTravel, { ...beforeTravel, contexts: beforeTravel.contexts + (world === 'coast' ? 1 : 0) },
        'Muted travel starts no source, asset request or resume; only the coast creates one unused prepared context');
      await expectAudioRetirement(page, { generated: afterTravel.contexts, live: world === 'coast' ? 1 : 0 });
      if (world === 'coast') await expectUnusedPreparedAudio(page, { since: beforeTravel.contexts });
    }
    await toggleSound(page, 'footsteps', { close: false, from: false });
    await expectSoundState(page, 'footsteps', true);
    assert.equal(await uiControl(shell, 'settings.sound.environment').getAttribute('aria-pressed'), 'false');
    await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);
  } finally {
    await documentHandle?.dispose();
    await page.close();
  }
});

for (const [world, place, start, end] of [
  ['coast', 'inlet', [-12, 79], [-12, 83.5]],
  ['overlook', 'east-terrace', [29, -21.2], [29, -15]],
  ['residence', 'living-window', [21.89, -1.12], [18.4, -1.12]],
  ['cinema', 'center', [0.39, 33.45], [4.9, 33.45]],
]) {
  test(`${world} footsteps follow ground movement and have independent controls`, { timeout }, async t => {
    const page = await newPage();
    t.after(() => page.close());
    await page.addInitScript(installBrowserProbes, { measureFootsteps: true });
    await page.goto(`${url}?world=${world}&place=${place}`, { waitUntil: 'commit' });
    const steps = uiControl(workspace(page), 'settings.sound.level.footsteps');
    const silence = () => window.coastProbe.peak() < 0.00002;

    async function settleOutput() {
      const began = await page.evaluate(() => window.coastProbe.context.currentTime);
      await page.waitForFunction(time => window.coastProbe.context.currentTime - time > 0.65, began);
    }

    async function sample(action) {
      await page.waitForFunction(silence);
      await page.evaluate(() => window.coastProbe.beginFootstepWindow());
      await action();
      await page.waitForTimeout(260);
      return page.evaluate(() => window.coastProbe.endFootstepWindow());
    }

    await toggleSound(page, 'footsteps', { close: false, from: false });
    await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
    await page.waitForFunction(([x, z]) => {
      const listener = window.coastProbe.context.listener;
      return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) < 0.18;
    }, start);
    assert.equal(await uiControl(workspace(page), 'settings.sound.environment').getAttribute('aria-pressed'), 'false');
    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    if (world === 'cinema') {
      await page.keyboard.press('c');
      await page.getByText('歩行', { exact: true }).waitFor({ state: 'attached' });
    }

    const fullVolume = await sample(() => walkTo(page, ...end));
    assert.ok(fullVolume.steps.length >= 2 && fullVolume.peak > 0.0004 && fullVolume.peak < 0.65,
      JSON.stringify(fullVolume));
    await settleOutput();
    const stationary = await sample(async () => {});
    assert.equal(stationary.steps.length, 0);
    assert.ok(stationary.peak < 0.00002);

    await openView(page, 'environment.sound');
    await steps.fill('0');
    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    await settleOutput();
    const zeroVolume = await sample(() => walkTo(page, ...start));
    await toggleSound(page, 'footsteps', { close: false, from: true });
    await steps.fill('100');
    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    await settleOutput();
    const switchedOff = await sample(() => walkTo(page, ...end));
    assert.ok(zeroVolume.peak < 0.00002 && switchedOff.peak < 0.00002, JSON.stringify({ zeroVolume, switchedOff }));

    await toggleSound(page, 'environment', { close: false, from: false });
    await page.waitForFunction(() => window.coastProbe.peak() > 0.0001);
    assert.equal(await uiControl(workspace(page), 'settings.sound.footsteps').getAttribute('aria-pressed'), 'false');
    await toggleSound(page, 'environment', { close: false, from: true });
    await toggleSound(page, 'footsteps', { close: false, from: false });
    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    await settleOutput();

    if (world === 'overlook') {
      await walkTo(page, 33.6, -15);
      const path = await sample(() => walkTo(page, 33.6, -8));
      await walkTo(page, 25.85, -4);
      await walkTo(page, 25.85, -1.8);
      const stair = await sample(() => walkTo(page, 25.85, 3.24));
      const texture = ({ steps }) => steps.reduce((sum, step) => sum + step.texture, 0) / steps.length;
      const measurements = {
        deck: { steps: fullVolume.steps.length, peak: fullVolume.peak, texture: texture(fullVolume) },
        path: { steps: path.steps.length, peak: path.peak, texture: texture(path) },
        stair: { steps: stair.steps.length, peak: stair.peak, texture: texture(stair) },
      };
      assert.ok(path.steps.length >= 2 && path.peak > 0.0004 && Math.abs(texture(fullVolume) - texture(path)) > 0.002,
        JSON.stringify(measurements));
      assert.ok(stair.steps.length >= 2 && stair.peak > 0.0004
        && stair.steps.every(step => step.rate > Math.max(...fullVolume.steps.map(deck => deck.rate))),
      JSON.stringify(measurements));
      t.diagnostic(JSON.stringify(measurements));
      await walkTo(page, 25.85, -4);
      await walkTo(page, ...end);
    }

    const ground = await page.evaluate(audioPosition);
    await page.evaluate(setPad, { pressed: [3] });
    await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '自由飛行');
    await page.evaluate(setPad, { pressed: [0] });
    await page.waitForFunction(y => window.coastProbe.context.listener.positionY.value > y + 0.25, ground.y);
    await page.evaluate(setPad, { connected: false });
    const airborne = await sample(() => walkTo(page, ...start));
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    assert.equal(airborne.steps.length, 0);
    t.diagnostic(JSON.stringify({
      footfalls: fullVolume.steps.length, peak: fullVolume.peak, stationary: stationary.peak,
      volumeZero: zeroVolume.peak, off: switchedOff.peak, air: airborne.peak,
    }));
  });
}

test('saved sound waits for a genuine gesture under an autoplay block and ignores invalid values', { timeout },
  async () => {
    const page = await newPage();
    await page.addInitScript(installBrowserProbes, { blockAudioUntilGesture: true });
    await page.addInitScript(() => {
      localStorage.setItem('lumen-pilgrimage:sound', JSON.stringify({
        master: 1.75, environmentOn: true, footstepsOn: false, levels: { water: 0.2, birds: -1, insects: '0.5' },
      }));
    });
    try {
      await page.goto(url, { waitUntil: 'commit' });
      await page.waitForFunction(() => window.coastProbe.resumeGestures.length === 1);
      // Navigation is deliberately untrusted here so opening the observation view does not satisfy autoplay.
      await page.locator('[data-ui-entry]').dispatchEvent('click');
      await uiControl(workspace(page), 'nav.environment').dispatchEvent('click');
      await uiControl(workspace(page), 'nav.environment.sound').dispatchEvent('click');
      const disable = uiControl(workspace(page), 'settings.sound.environment');
      const retry = uiControl(workspace(page), 'settings.sound.resume');
      await retry.waitFor();
      assert.equal(await disable.isEnabled(), true);
      assert.equal(await retry.isEnabled(), true);
      assert.equal(await page.getByRole('slider', { name: '全体音量' }).inputValue(), '175');
      await page.evaluate(() => window.dispatchEvent(new MouseEvent('click')));
      assert.deepEqual(await page.evaluate(() => window.coastProbe.resumeGestures), [false]);

      await page.keyboard.press('w');
      await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
      assert.equal(await disable.getAttribute('aria-pressed'), 'true');
      assert.deepEqual(await page.evaluate(() => window.coastProbe.resumeGestures), [false, true]);
      assert.equal(await page.evaluate(() => window.coastProbe.contexts), 1);
      assert.equal(await page.getByRole('slider', { name: '水音' }).inputValue(), '20');
      assert.equal(await page.getByRole('slider', { name: '鳥の声' }).inputValue(), '100');
      assert.equal(await page.getByRole('slider', { name: '虫の声' }).inputValue(), '100');
      assert.deepEqual(await page.evaluate(() => window.coastProbe.resumeGestures), [false, true]);

      await page.evaluate(async () => {
        await window.coastProbe.blockResumeAgain();
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === false);
      assert.deepEqual(await page.evaluate(() => window.coastProbe.resumeGestures), [false, true, false]);
      await page.keyboard.press('w');
      await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
      assert.deepEqual(await page.evaluate(() => window.coastProbe.resumeGestures), [false, true, false, true]);
      assert.equal(await page.evaluate(() => window.coastProbe.contexts), 1);
    } finally {
      await page.close();
    }
  });

test('a simulated persisted pageshow reapplies saved sound without rebuilding the active audio graph', { timeout },
  async () => {
    const page = await newPage();
    const master = page.getByRole('slider', { name: '全体音量' });
    const footsteps = page.getByRole('slider', { name: '歩行音' });
    const water = page.getByRole('slider', { name: '水音' });
    const retry = uiControl(workspace(page), 'settings.sound.resume');

    async function restore(change) {
      await page.evaluate(change => {
        const key = 'lumen-pilgrimage:sound';
        const previous = JSON.parse(localStorage.getItem(key));
        localStorage.setItem(key, JSON.stringify({
          ...previous, ...change, levels: { ...previous.levels, ...change.levels },
        }));
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      }, change);
      if (change.master !== undefined) await page.waitForFunction(value =>
        document.querySelector('[data-ui-control="settings.sound.master"]')?.value === String(value * 100), change.master);
    }

    await page.addInitScript(installBrowserProbes);
    try {
      await page.goto(url, { waitUntil: 'commit' });
      await toggleSound(page, 'environment', { close: false, from: false });
      await page.waitForFunction(() => document.querySelector('[data-ui-control="settings.sound.resume"]')?.disabled === true);
      await page.waitForFunction(signalLevel, undefined, { polling: 100 });
      await restore({ master: 0, footstepsOn: false, levels: { footsteps: 0.37 } });
      assert.equal(await master.inputValue(), '0');
      assert.equal(await master.getAttribute('aria-valuetext'), '0%');
      assert.equal(await footsteps.inputValue(), '37');
      assert.equal(await uiControl(workspace(page), 'settings.sound.footsteps').getAttribute('aria-pressed'), 'false');
      await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);

      await restore({ master: 1.43, levels: { water: 0, birds: 0, insects: 0, traffic: 0.54 } });
      assert.equal(await master.inputValue(), '143');
      assert.equal(await water.inputValue(), '0');
      assert.equal(await water.getAttribute('aria-valuetext'), '0%');
      const changedAt = await page.evaluate(() => window.coastProbe.context.currentTime);
      await page.waitForFunction(changedAt => window.coastProbe.context.currentTime >= changedAt + 0.4
        && window.coastProbe.peak() < 0.00001, changedAt);
      await water.press('End');
      await page.waitForFunction(signalLevel, undefined, { polling: 100 });
      assert.deepEqual(await page.evaluate(() => {
        const saved = JSON.parse(localStorage.getItem('lumen-pilgrimage:sound'));
        return [saved.master, saved.levels.water, saved.levels.footsteps, saved.levels.traffic];
      }), [1.43, 1, 0.37, 0.54]);

      await restore({ environmentOn: false });
      await expectSoundState(page, 'environment', false);
      await page.waitForFunction(() => window.coastProbe.peak() < 0.00001);
      assert.equal(await page.evaluate(() => window.coastProbe.contexts), 1);

      await page.evaluate(() => {
        Object.defineProperty(window, 'localStorage', {
          get() { throw new DOMException('Storage denied', 'SecurityError'); },
        });
        window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
      });
      assert.equal(await master.inputValue(), '143');
      assert.equal(await footsteps.inputValue(), '37');
      assert.equal(await retry.isEnabled(), false);
    } finally {
      await page.close();
    }
  });

test('both worlds accept the first movement key when the browser finishes focusing after its focus event', { timeout }, async () => {
  const page = await newPage();
  await page.addInitScript(observeCameraWithoutAudio);

  try {
    for (const scene of ['', '?world=overlook']) {
      await page.goto(url + scene, { waitUntil: 'commit' });
      await page.waitForFunction(() => document.hasFocus() && window.startupCameraPosition);
      await page.evaluate(() => {
        // Simulate the browser announcing focus before hasFocus() starts returning true.
        Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => false });
        try {
          window.dispatchEvent(new Event('focus'));
        } finally {
          delete document.hasFocus;
        }
      });
      assert.equal(await page.evaluate(() => document.activeElement === document.body
        && document.hasFocus() && document.pointerLockElement === null), true);

      await openPurpose(page, 'preferences');
      await closeWorkspace(page);
      assert.equal(await page.locator('canvas.coast-view').evaluate(node => node === document.activeElement), true,
        'The real Close action returns focus to the scene without a test refocus');
      const closeState = await page.evaluate(() => ({ hasFocus: document.hasFocus(), visible: document.visibilityState,
        active: document.activeElement?.tagName, locked: Boolean(document.pointerLockElement),
        menu: document.querySelector('#exploration-ui-dialog').open, camera: window.startupCameraPosition }));
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, `coast-menu-close-${scene ? 'overlook' : 'coast'}.json`), JSON.stringify(closeState, null, 2) + '\n');
      assert.equal(closeState.hasFocus && closeState.visible === 'visible' && !closeState.locked && !closeState.menu, true);
      await page.keyboard.press('f');
      await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '自由飛行');
      await page.keyboard.press('f');
      await page.waitForFunction(() => document.querySelector('[data-ui-movement]')?.textContent === '歩行');
      const jumpStart = await page.evaluate(() => window.startupCameraPosition[2]);
      await page.keyboard.press('Space');
      await page.waitForFunction(y => window.startupCameraPosition[2] > y + .1, jumpStart);
      await page.waitForFunction(y => Math.abs(window.startupCameraPosition[2] - y) < .001, jumpStart);
      const spawn = await page.evaluate(() => window.startupCameraPosition);
      await page.keyboard.press('c');
      await page.waitForFunction(([x, z, y]) => {
        const [currentX, currentZ, currentY] = window.startupCameraPosition;
        return currentX === x && currentZ === z && Math.abs(currentY - y + 0.5) < 0.001
          && document.querySelector('[data-ui-movement]')?.textContent === 'しゃがみ';
      }, spawn);
      await page.keyboard.press('c');
      await page.waitForFunction(([, , y]) => Math.abs(window.startupCameraPosition[2] - y) < 0.001, spawn);

      for (const key of ['w', 'a', 's', 'd']) {
        const start = await page.evaluate(() => window.startupCameraPosition);
        await page.keyboard.down(key);
        try {
          await page.waitForFunction(([x, z]) => {
            const [currentX, currentZ] = window.startupCameraPosition;
            return Math.hypot(currentX - x, currentZ - z) > 0.2;
          }, start, { timeout: 5000 });
        } finally {
          await page.keyboard.up(key);
        }
      }
    }

    await openView(page, 'watch.source');
    const code = uiControl(workspace(page), 'monitor.connect.code');
    await code.focus();
    const beforeTyping = await page.evaluate(() => window.startupCameraPosition);
    await page.keyboard.down('w');
    try {
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    } finally {
      await page.keyboard.up('w');
    }
    await page.keyboard.type('asdc');
    assert.equal(await code.inputValue(), 'wasdc');
    assert.deepEqual(await page.evaluate(() => window.startupCameraPosition), beforeTyping);
  } finally {
    await page.close();
  }
});

// The finite cross-world journey includes two cold Coast constructions.
// The same 65s aggregate also expires on the unchanged baseline on this host.
test('fast travel resets movement, connects the coast and overlook, and preserves rendered time of day', { timeout: 120_000 }, async t => {
  const diagnosticStart = performance.now();
  const reportStage = label => t.diagnostic(label + ' ELAPSED_MS=' + Math.round(performance.now() - diagnosticStart));
  const page = await newPage();
  const abort = () => { void page.close().catch(() => {}); };
  t.signal.addEventListener('abort', abort, { once: true });
  t.after(() => t.signal.removeEventListener('abort', abort));
  const travel = page.locator('[data-ui-entry]');
  const dialog = workspace(page);
  const time = uiControl(dialog, 'settings.time');
  const flight = uiControl(dialog, 'exploration.flight');
  const canvas = page.locator('canvas.coast-view');
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(installBrowserProbes);
  await page.addInitScript(observeCameraWithoutAudio);

  async function arrive(label, world, place, time) {
    const stages = { 'coast.forest': 'COAST_FOREST', 'coast.ridge': 'COAST_RIDGE', 'coast.vermilion': 'COAST_VERMILION',
      'coast.lake': 'COAST_LAKE', 'overlook.main-deck': 'OVERLOOK_MAIN', 'overlook.west-terrace': 'OVERLOOK_WEST',
      'overlook.east-terrace': 'OVERLOOK_EAST', 'coast.inlet': 'COAST_INLET' };
    const stage = stages[`${world}.${place}`];
    if (stage) reportStage(`COAST_TRAVEL_STAGE=ARRIVE_${stage}`);
    const coastReturn = world === 'coast' && place === 'inlet';
    try { await travelTo(page, { world, place, time, destinationLabel: label, arrivalTimeout: coastReturn ? 25_000 : undefined }); }
    catch (error) { if (coastReturn) await diagnoseCoastArrivalFailure(page, t); throw error; }
    await canvas.waitFor();
    if (stage) reportStage(`COAST_TRAVEL_STAGE=ARRIVED_${stage}`);
  }

  async function walkWithFocus(key, focused, modal = true) {
    assert.equal(await dialog.isVisible(), modal, 'Movement ownership follows the actual workspace state');
    await focused.focus();
    const start = await page.evaluate(audioPosition);
    await page.keyboard.down(key);
    try {
      if (modal) {
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const blocked = await page.evaluate(audioPosition);
        assert.deepEqual([blocked.x, blocked.z], [start.x, start.z], 'Focused task controls exclude scene movement');
      } else await page.waitForFunction(({ x, z }) => {
        const listener = window.coastProbe.context.listener;
        return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) > .2;
      }, start);
    } finally { await page.keyboard.up(key); }
    assert.equal(await focused.evaluate(node => document.activeElement === node && document.pointerLockElement === null), true);
    if (!modal) return;
    await closeWorkspace(page);
    await canvas.focus();
    await page.keyboard.down(key);
    try {
      await page.waitForFunction(({ x, z }) => {
        const listener = window.coastProbe.context.listener;
        return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) > 0.2;
      }, start);
    } finally { await page.keyboard.up(key); }
    assert.equal(await canvas.evaluate(node => document.activeElement === node && document.pointerLockElement === null), true);
  }

  async function walkAcrossBench(keys, across, past) {
    await canvas.focus();
    try {
      for (const key of keys) await page.keyboard.down(key);
      for (const bounds of [across, past]) await page.waitForFunction(([left, right, near, far]) => {
        const [x, z] = window.startupCameraPosition ?? [];
        return x > left && x < right && z > near && z < far;
      }, bounds);
    } finally { for (const key of keys) await page.keyboard.up(key); }
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '歩行');
  }

  try {
    reportStage('COAST_TRAVEL_STAGE=STARTUP_AND_ENVIRONMENT_FOCUS');
    await page.goto(url, { waitUntil: 'commit' });
    const coastDay = await skyBrightness(canvas);
    await openView(page, 'environment.overview');
    assert.equal(await time.inputValue(), 'day');
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    const environment = uiControl(dialog, 'settings.sound.environment');
    await page.waitForFunction(() => window.coastProbe.context?.state === 'running');
    await walkWithFocus('w', environment);

    reportStage('COAST_TRAVEL_STAGE=QUALITY_AND_CONTROL_FOCUS');
    await setQuality(page, 'high');
    await openView(page, 'preferences.display');
    const quality = uiControl(dialog, 'settings.quality');
    assert.equal(await quality.inputValue(), 'high');
    await walkWithFocus('s', quality);
    await openView(page, 'preferences.display');
    await selectNativeChoiceByKeyboard(page, quality, 'light');
    await page.waitForFunction(() => document.querySelector('.coast-ui')?.dataset.uiAppliedQuality === 'light');
    assert.equal(await quality.inputValue(), 'light');

    await openView(page, 'preferences.controls');
    const guideDescription = uiControl(dialog, 'help.exploration');
    assert.equal(await guideDescription.isVisible(), true);
    assert.ok((await guideDescription.textContent())?.trim());
    await walkWithFocus('w', uiControl(dialog, 'nav.preferences.controls'));
    await openView(page, 'preferences.display');
    assert.equal(await guideDescription.count(), 0, 'Help is not retained in another active view');

    const fov = uiControl(dialog, 'settings.fov');
    await walkWithFocus('s', fov);
    await openView(page, 'preferences.display');
    assert.equal(await fov.inputValue(), '60');
    await openView(page, 'environment.overview');
    await time.selectOption('night');
    await walkWithFocus('d', time);
    const coastNight = await skyBrightness(canvas);
    assert.ok(coastNight > 5 && coastDay - coastNight > 65, `${coastDay} → ${coastNight}`);
    await capture(page, 'lagoon-night');

    reportStage('COAST_TRAVEL_STAGE=POINTER_LOCK_AND_MODAL_INPUT');
    await resumeExploration(page);
    await page.waitForFunction(() => document.pointerLockElement?.matches('canvas.coast-view'));
    await page.keyboard.press('t');
    await requireView(page, 'travel');
    await page.waitForFunction(() => document.pointerLockElement === null);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });

    await openPurpose(page, 'travel');
    const paused = await page.evaluate(audioPosition);
    await page.keyboard.down('w');
    try {
      await dialog.locator('[data-ui-close]').press('Space');
      await dialog.waitFor({ state: 'hidden' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const resumed = await page.evaluate(audioPosition);
      assert.deepEqual([resumed.x, resumed.z], [paused.x, paused.z]);
    } finally { await page.keyboard.up('w'); }
    await walkWithFocus('a', travel, false);

    await openView(page, 'preferences.controls');
    await flight.click();
    assert.equal(await flight.getAttribute('aria-pressed'), 'true');
    await closeWorkspace(page);
    reportStage('COAST_TRAVEL_STAGE=DESTINATIONS');
    for (const [label, id, x, z] of [
      ['密林の休憩所', 'forest', -28.05, 108.65],
      ['稜線', 'ridge', -109.9, 973.7],
      ['朱の参道', 'vermilion', 209, 904],
      ['湖畔', 'lake', 86.8, 701.5],
    ]) {
      await arrive(label, 'coast', id, 'night');
      await page.waitForFunction(([expectedX, expectedZ]) => {
        const { positionX, positionZ } = window.coastProbe.context.listener;
        return Math.hypot(positionX.value - expectedX, positionZ.value - expectedZ) < 0.10;
      }, [x, z]);
      assert.equal(await page.locator('[data-ui-movement]').textContent(), '歩行');
      await openView(page, 'preferences.controls');
      assert.equal(await flight.getAttribute('aria-pressed'), 'false');
      await closeWorkspace(page);
      if (id === 'forest') await walkAcrossBench(['s'], [-27.85, -27.2, 110.75, 111.26], [-27.8, -26.7, 111.65, 113]);
    }

    await arrive('中央展望デッキ', 'overlook', 'main-deck', 'night');
    await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor({ state: 'attached' });
    await openView(page, 'environment.overview');
    assert.equal(await time.inputValue(), 'night');
    await closeWorkspace(page);
    const townNight = await skyBrightness(canvas);
    await capture(page, 'overlook-night');
    await page.waitForFunction(() => {
      const [x, z] = window.startupCameraPosition ?? [];
      return Math.hypot(x + 7, z + 20.9) < 0.10;
    });
    await walkAcrossBench(['w', 'd'], [-0.72, 0.15, -22.24, -21.48], [2.04, 3.2, -22.55, -21.75]);
    await arrive('西テラス', 'overlook', 'west-terrace', 'night');
    await arrive('東テラス', 'overlook', 'east-terrace', 'night');
    await openPurpose(page, 'travel');
    await uiControl(dialog, 'nav.travel.world.overlook').click();
    await requireView(page, 'travel');
    await page.waitForFunction(() => document.querySelector('[data-ui-view="travel"]')?.dataset.uiTravelStage === 'places');
    assert.equal(await dialog.locator('[data-ui-command-status="travel.overlook.east-terrace"]').textContent(), '直近の移動先');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await setTime(page, 'day');
    const townDay = await skyBrightness(canvas);
    assert.ok(townNight > 6 && townNight < 28, `Overlook night sky: ${townNight}`);
    assert.ok(townDay > 129, `Overlook daylight sky: ${townDay}`);
    await capture(page, 'overlook-east-day');

    await arrive('入り江の浜', 'coast', 'inlet', 'day');
    await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor({ state: 'attached' });
    await openView(page, 'environment.overview');
    assert.equal(await time.inputValue(), 'day');
    assert.deepEqual(errors, []);
    reportStage('COAST_TRAVEL_STAGE=COMPLETE');
  } finally { await page.close(); }
});

test('world lighting changes lantern and deck illumination independently of time of day', { timeout: 90_000 }, async t => {
  const page = await newPage();
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const canvas = page.locator('canvas.coast-view');
  const lighting = workspace(page);
  const on = uiControl(lighting, 'settings.lighting.on');
  const off = uiControl(lighting, 'settings.lighting.off');
  const automatic = uiControl(lighting, 'settings.lighting.auto');
  const landscape = '.coast-ui { visibility: hidden; }';

  for (const [world, place, fixture, pool] of [
    ['coast', 'vermilion', [0.80, 0.59, 0.05, 0.06], [0.77, 0.75, 0.14, 0.12]],
    ['overlook', 'main-deck', [0.47, 0.645, 0.08, 0.04], [0.46, 0.82, 0.16, 0.12]],
  ]) {
    await page.goto(`${url}?world=${world}&place=${place}&time=night`, { waitUntil: 'commit' });
    await openView(page, 'environment.lighting');
    await automatic.waitFor();
    assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.auto"]').textContent(), '選択中');
    await closeWorkspace(page);
    await page.waitForFunction(() => document.fonts.status === 'loaded');
    const skyAtNight = await skyBrightness(canvas);
    const originalUrl = page.url();
    await openView(page, 'environment.lighting');
    await off.press('Space');
    await closeWorkspace(page);
    const darkFixture = await canvasBrightness(canvas, fixture);
    const darkPool = await canvasBrightness(canvas, pool);
    await capture(page, `${world}-light-off`, landscape);
    await setWorldLighting(page, 'on');
    const litFixture = await canvasBrightness(canvas, fixture);
    const litPool = await canvasBrightness(canvas, pool);
    await capture(page, `${world}-light-on`, landscape);
    assert.ok(litFixture - darkFixture > 4, `${world} fixture: ${darkFixture} → ${litFixture}`);
    assert.ok(litPool - darkPool > 4, `${world} surface: ${darkPool} → ${litPool}`);
    t.diagnostic(`${world} fixture ${darkFixture.toFixed(1)} → ${litFixture.toFixed(1)}, surface ${darkPool.toFixed(1)} → ${litPool.toFixed(1)}`);
    assert.equal(page.url(), originalUrl);
    await openView(page, 'environment.overview');
    assert.equal(await uiControl(lighting, 'settings.time').inputValue(), 'night');
    await openView(page, 'environment.lighting');
    assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.on"]').textContent(), '選択中');
    await closeWorkspace(page);
    assert.ok(Math.abs(await skyBrightness(canvas) - skyAtNight) < 5);
    if (world === 'overlook') {
      const city = [0.20, 0.35, 0.55, 0.12];
      await setQuality(page, 'high');
      const brightPaving = await canvasBrightness(canvas, pool);
      const cityWithLights = await canvasBrightness(canvas, city);
      await setWorldLighting(page, 'off');
      const dimPaving = await canvasBrightness(canvas, pool);
      assert.ok(brightPaving - dimPaving > 4, `High-quality deck surface: ${dimPaving} → ${brightPaving}`);
      assert.ok(Math.abs(await canvasBrightness(canvas, city) - cityWithLights) < 4, 'Deck switch keeps the city lights');
      await setWorldLighting(page, 'on');
    }
    await setTime(page, 'day');
    await openView(page, 'environment.lighting');
    assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.on"]').textContent(), '選択中');
    await openView(page, 'environment.overview');
    assert.equal(await uiControl(lighting, 'settings.time').inputValue(), 'day');
    await setWorldLighting(page, 'auto', { close: false });
    assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.auto"]').textContent(), '選択中');
    await closeWorkspace(page);
  }
  assert.deepEqual(errors, []);
});

test('first-person field of view changes the projection, persists across worlds, and resets to each world default',
  { timeout }, async () => {
    const page = await newPage();
    const slider = uiControl(workspace(page), 'settings.fov');
    const reset = uiControl(workspace(page), 'settings.fov.reset');
    await page.addInitScript(installProjectionProbe);

    async function expectFieldOfView(degrees) {
      await openView(page, 'preferences.display');
      const { width, height } = page.viewportSize();
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await page.waitForFunction(({ degrees, aspect }) => {
        const projected = window.coastProjection;
        return projected && Math.abs(projected.fov - degrees) < 0.01 && Math.abs(projected.aspect - aspect) < 0.01;
      }, { degrees, aspect: width / height });
      assert.equal(await slider.inputValue(), String(degrees));
      assert.match(await slider.getAttribute('aria-valuetext'), new RegExp(`^${degrees}(?:度|°)$`));
      assert.match(await slider.locator('..').locator('output').textContent(), new RegExp(`^${degrees}(?:度|°)$`));
    }

    try {
      await page.goto(url, { waitUntil: 'commit' });
      await expectFieldOfView(60);
      await slider.press('End');
      await expectFieldOfView(95);
      await slider.press('ArrowLeft');
      await expectFieldOfView(94);
      await page.setViewportSize({ width: viewport.width - 80, height: viewport.height + 50 });
      await expectFieldOfView(94);
      await setQuality(page, 'high');
      await expectFieldOfView(94);

      await travelTo(page, { world: 'overlook', place: 'main-deck', destinationLabel: '中央展望デッキ' });
      await expectFieldOfView(94);
      await reset.click();
      await expectFieldOfView(54);

      await page.goto(url, { waitUntil: 'commit' });
      await expectFieldOfView(60);
      await page.evaluate(() => Object.defineProperty(window, 'localStorage', {
        get() { throw new DOMException('Storage denied', 'SecurityError'); },
      }));
      await slider.press('Home');
      await expectFieldOfView(40);
      await reset.click();
      await expectFieldOfView(60);
    } finally {
      await page.close();
    }
  });

test('the overlook plays quiet spatial audio and its upper deck can be reached and left on foot', { timeout }, async t => {
  const page = await newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(installBrowserProbes);

  try {
    await page.goto(`${url}?world=overlook&place=east-terrace&time=night`, { waitUntil: 'commit' });
    await page.locator('[data-ui-entry]').waitFor();
    assert.equal(await page.evaluate(() => window.coastProbe.contexts), 0);
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    await page.waitForFunction(() => window.coastProbe.decoded === 6
      && window.coastProbe.panners.filter(panner => panner.panningModel === 'HRTF').length >= 6
      && window.coastProbe.peak() > 0.001 && window.coastProbe.peak() < 0.24);

    await page.waitForFunction(() => {
      const probe = window.coastProbe;
      const cricketPatches = [[7, -35], [-9, -31], [23, -31], [-19, -46], [17, -49]];
      const insects = cricketPatches.map(([x, z]) => probe.panners.find(node =>
        node.positionX.value === x && node.positionZ.value === z && node.positionY.value < 346
        && node.panningModel === 'HRTF'));
      const bus = probe.pannerTargets.get(insects[0]);
      if (!(bus instanceof GainNode) || !insects.every(node => probe.pannerTargets.get(node) === bus)) return false;
      const analyser = probe.context.createAnalyser();
      bus.connect(analyser);
      const signal = new Float32Array(analyser.fftSize);
      probe.insectPeak = () => {
        analyser.getFloatTimeDomainData(signal);
        return Math.max(...signal.map(Math.abs));
      };
      probe.insectGain = () => bus.gain.value;
      return true;
    });
    await page.waitForFunction(() => window.coastProbe.insectPeak() > 0.001);

    await toggleSound(page, 'environment', { close: false, from: true });
    await page.locator('[data-ui-entry]').waitFor();
    await page.waitForFunction(() => window.coastProbe.peak() < 0.0001);
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    await setTime(page, 'day');
    await page.waitForFunction(() => window.coastProbe.peak() > 0.001);
    await page.waitForFunction(() => window.coastProbe.insectGain() < 0.005
      && window.coastProbe.insectPeak() < 0.0001);

    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    const lower = (await page.evaluate(audioPosition)).y;
    await walkTo(page, 25.85, -4);
    await walkTo(page, 25.85, 4.2);
    assert.ok(Math.abs((await page.evaluate(audioPosition)).y - lower - 3.6) < 0.12);
    await walkTo(page, 25.85, 13.5);
    await walkTo(page, 21, 13.5);
    const upper = await page.evaluate(audioPosition);
    assert.ok(Math.abs(upper.y - lower - 7.2) < 0.12);
    await pointStickAt(page, upper.x, 9.5);
    await page.waitForFunction(() => window.coastProbe.context.listener.positionZ.value < 12.65);
    await page.waitForTimeout(360);
    await page.evaluate(setPad, { connected: false });
    const rail = await page.evaluate(audioPosition);
    assert.ok(rail.z > 12.30 && Math.abs(rail.y - upper.y) < 0.10);
    await walkTo(page, 21, 13.5);
    await walkTo(page, 25.85, 13.5);
    await walkTo(page, 25.85, -4, 0.27, {
      name: 'overlook-upper-deck-descent', report: evidence => t.diagnostic(JSON.stringify(evidence)),
    });
    assert.ok(Math.abs((await page.evaluate(audioPosition)).y - lower) < 0.12);

    await setTime(page, 'night');
    await travelTo(page, { world: 'overlook', place: 'upper-deck', time: 'night', destinationLabel: '2階展望デッキ' });
    await page.waitForFunction(expectedHeight => {
      const listener = window.coastProbe.context.listener;
      return Math.hypot(listener.positionX.value - 17.4, listener.positionZ.value - 13.35) < 0.10
        && Math.abs(listener.positionY.value - expectedHeight) < 0.10;
    }, upper.y);
    assert.equal(await page.evaluate(() => window.coastProbe.contexts), 1);
    await capture(page, 'overlook-upper-deck-night');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('captures the inlet spray in daylight and at night from the east coastal walk', {
  timeout: 90_000, skip: !screenshotDirectory,
}, async () => {
  const page = await newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.addInitScript(installBrowserProbes);
  try {
    await page.goto(`${url}?world=coast&place=inlet&time=day`, { waitUntil: 'commit' });
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    await page.waitForFunction(() => window.coastProbe.context.listener.positionZ.value > 70);

    await closeWorkspace(page);
    await page.locator('canvas.coast-view').focus();
    // Follow the existing east walk to the rise above the inlet's shore ledge.
    for (const [x, z] of [[4, 89], [22, 90], [39, 87], [49, 75], [57, 61]]) {
      await walkTo(page, x, z, 0.7);
    }
    await walkTo(page, 61.87, 50.8);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '歩行');
    assert.ok(Math.abs((await page.evaluate(audioPosition)).y - 12.04) < 0.20);

    const canvas = page.locator('canvas.coast-view');
    await setQuality(page, 'high');
    await resumeExploration(page);
    await page.waitForFunction(() => document.pointerLockElement?.matches('canvas.coast-view'));
    await canvas.dispatchEvent('mousemove', { movementX: -666, movementY: 192 });
    await page.waitForFunction(() => {
      const { forwardX, forwardY, forwardZ } = window.coastProbe.context.listener;
      return Math.abs(forwardX.value + 0.94) < 0.03 && Math.abs(forwardY.value + 0.315) < 0.03
        && Math.abs(forwardZ.value + 0.133) < 0.03;
    });
    const landscape = '.coast-ui { visibility: hidden; }';
    await capture(page, 'inlet-shore-ledge-day', landscape);
    await finishPointerLook(page);
    await page.waitForFunction(() => document.pointerLockElement === null);
    await setTime(page, 'night');
    await page.waitForURL(address => address.searchParams.get('time') === 'night');
    await capture(page, 'inlet-shore-ledge-night', landscape);

    await setTime(page, 'day');
    await page.waitForURL(address => address.searchParams.get('time') === 'day');
    await page.locator('canvas.coast-view').focus();
    await walkTo(page, 61.556, 47.037);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '歩行');
    await capture(page, 'inlet-shore-ledge-day-side', landscape);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('retired expedition URLs open exploration without exposing the old entry', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.goto(`${url}?scene=expedition`, { waitUntil: 'commit' });
    await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor({ state: 'attached' });
    assert.equal(await page.getByRole('link', { name: '従来のゲームへ' }).count(), 0);

    await page.goto(`${url}?scene=expedition&world=overlook`, { waitUntil: 'commit' });
    await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor({ state: 'attached' });
    assert.equal(await page.getByRole('link', { name: '従来のゲームへ' }).count(), 0);
  } finally {
    await page.close();
  }
});

test('music starts alone, releases its graph and remembers an independent level', { timeout }, async () => {
  const page = await newPage();
  const fetched = [];
  try {
    await page.addInitScript(installBrowserProbes);
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/sound/')) fetched.push(path);
    });
    await page.goto(url + '?world=sidereal', { waitUntil: 'commit' });
    const shell = await openView(page, 'environment.sound');
    const music = uiControl(shell, 'settings.sound.level.music');
    assert.equal(await music.inputValue(), '50');
    await music.focus();
    await music.press('ArrowLeft');
    assert.equal(await music.inputValue(), '49');
    assert.deepEqual(fetched, []);
    await toggleSound(page, 'music', { close: false, from: false });
    await expectSoundState(page, 'environment', false);
    await expectSoundState(page, 'footsteps', false);
    await page.waitForFunction(() => window.coastProbe.sourceStarts === 1 && window.coastProbe.peak() > 0.0001);
    assert.deepEqual(fetched, ['/sound/orbit.flac']);
    await music.fill('0');
    await page.waitForFunction(() => window.coastProbe.peak() < 0.000001);
    await toggleSound(page, 'music', { close: false, from: true });
    await page.waitForFunction(() => window.coastProbe.snapshot().every(entry => entry.state === 'closed'));
    await page.reload({ waitUntil: 'commit' });
    await expectSoundState(page, 'music', false);
    assert.equal(await music.inputValue(), '0');
    assert.deepEqual(fetched, ['/sound/orbit.flac']);
  } finally { await page.close(); }
});
