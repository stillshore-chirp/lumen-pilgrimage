import { closeWorkspace, expectSoundState, openPurpose, openView, requireView, selectNativeChoiceByKeyboard, setQuality, setTime, setWorldLighting, toggleSound, travelTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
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
    if (/^\/(?:coast|residence|cinema|atrium|lake)-audio\//.test(pathname)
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
  if (measureFootsteps) {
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
      // Dry footfalls and shallow-water steps use short 24 kHz mono buffers.
      const buffer = this.buffer;
      if (windowSample && !this.loop && buffer?.sampleRate === 24_000
        && buffer.numberOfChannels === 1 && buffer.duration <= 0.35) {
        const data = buffer.getChannelData(0);
        let energy = 0, slope = 0;
        for (let i = 1201; i < data.length; ++i) {
          energy += data[i] ** 2;
          slope += (data[i] - data[i - 1]) ** 2;
        }
        windowSample.steps.push({
          time: this.context.currentTime, rate: this.playbackRate.value, duration: buffer.duration,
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
}

async function walkTo(page, x, z, tolerance = 0.27) {
  await pointStickAt(page, x, z);
  try {
    await page.waitForFunction(([x, z, tolerance]) => {
      const listener = window.coastProbe.context.listener;
      return Math.hypot(listener.positionX.value - x, listener.positionZ.value - z) < tolerance;
    }, [x, z, tolerance]);
  } finally {
    await page.evaluate(setPad, { connected: false });
  }
}

function signalLevel() {
  const peak = window.coastProbe.peak();
  return peak > 0.001 && peak < 0.98 ? peak : 0;
}

async function canvasBrightness(canvas, area) {
  return canvas.evaluate((source, [x, y, width, height]) => new Promise(resolve => requestAnimationFrame(() => {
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

test('the coast renders, wades, dives, flies, spatializes audio, and resets rendering quality', { timeout }, async t => {
  const page = await newPage();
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
    if (path.includes('/coast-audio/') && response.ok()) recordings.add(path.split('/').at(-1));
  });
  page.on('request', request => {
    const target = new URL(request.url());
    if ((target.protocol === 'http:' || target.protocol === 'https:') && target.origin !== appOrigin) {
      externalRequests.add(target.origin);
    }
  });
  await page.addInitScript(installBrowserProbes, { measureFootsteps: true });
  try {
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

    await openView(page, 'environment.sound');
    const audioToggle = uiControl(workspace(page), 'settings.sound.environment');
    const audioRetry = uiControl(workspace(page), 'settings.sound.resume');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    let failWaveOnce = true;
    let releaseWaveFailure;
    const blockedWaveFailure = new Promise(resolve => { releaseWaveFailure = resolve; });
    await page.route('**/coast-audio/waves.ogg', async route => {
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
      'bush-warbler-calls.ogg', 'forest-birds.ogg', 'gull-calls.ogg', 'insects.ogg', 'rivulet.ogg',
      'shelter-birds.ogg', 'surf.ogg', 'thrush-calls.ogg', 'waterfall.ogg', 'waves.ogg', 'white-eye-calls.ogg',
    ]);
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

    await closeWorkspace(page);
    await page.getByRole('button', { name: '見回す' }).click();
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
    const wadingSteps = contacts.steps.filter(step => step.duration === 0.31).length;
    assert.ok(wadingSteps > 0, 'grounded wading plays its shallow-water sample');
    t.diagnostic(`Shallow-water samples during approach: ${wadingSteps}`);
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
    await page.evaluate(() => document.exitPointerLock());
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
  } finally {
    await page.close();
  }
});

test('sound settings align and follow fast travel without starting audio on a fresh visit', { timeout }, async () => {
  const page = await newPage();
  let documentHandle;
  const shell = workspace(page);
  const volume = uiControl(shell, 'settings.sound.master');
  const steps = uiControl(shell, 'settings.sound.level.footsteps');
  const birds = uiControl(shell, 'settings.sound.level.birds');

  function sliderLayout() {
    return ['settings.sound.master', 'settings.sound.level.footsteps', 'settings.sound.level.birds'].map(id => {
      const { x, width } = document.querySelector(`[data-ui-control="${id}"]`).getBoundingClientRect();
      return { x, width };
    });
  }
  async function goTo(label, world) {
    const places = { overlook: 'main-deck', residence: 'living-window', cinema: 'center', coast: 'inlet' };
    await travelTo(page, { world, place: places[world], destinationLabel: label });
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
    assert.ok(desktop.every(track => track.width > 0 && Math.abs(track.width - desktop[0].width) <= 1), JSON.stringify(desktop));
    assert.equal(new Set(desktop.map(track => Math.round(track.x))).size, 2, 'Desktop controls align within the two design columns');
    const actions = await uiControl(shell, 'settings.sound.environment').evaluate(node => {
      const buttons = [node, document.querySelector('[data-ui-control="settings.sound.footsteps"]')];
      return buttons.map(button => ({ width: button.getBoundingClientRect().width, height: button.getBoundingClientRect().height }));
    });
    assert.ok(actions.every(action => Math.abs(action.width - desktop[0].width) <= 1 && action.height >= 44));
    await capture(page, 'coast-sound-settings-desktop');

    for (const size of [{ width: 375, height: 740 }, { width: 667, height: 375 }]) {
      await page.setViewportSize(size);
      const compact = await page.evaluate(sliderLayout);
      assert.ok(compact.every(track => track.x === compact[0].x && track.width === compact[0].width));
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
      await page.getByText('歩行', { exact: true }).waitFor();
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

      await restore({ master: 1.43, levels: { water: 0, birds: 0, traffic: 0.54 } });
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

test('fast travel resets movement, connects the coast and overlook, and preserves rendered time of day', { timeout }, async () => {
  const page = await newPage();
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
    await travelTo(page, { world, place, time, destinationLabel: label });
    await canvas.waitFor();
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
    await page.goto(url, { waitUntil: 'commit' });
    const coastDay = await skyBrightness(canvas);
    await openView(page, 'environment.overview');
    assert.equal(await time.inputValue(), 'day');
    await toggleSound(page, 'environment', { close: false, from: false });
    await expectSoundState(page, 'environment', true);
    const environment = uiControl(dialog, 'settings.sound.environment');
    await page.waitForFunction(() => window.coastProbe.context?.state === 'running');
    await walkWithFocus('w', environment);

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

    await page.getByRole('button', { name: '見回す' }).click();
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
    await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor();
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
    assert.equal(await dialog.locator('[data-ui-command-status="travel.overlook.east-terrace"]').textContent(), '直近の移動先');
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    await setTime(page, 'day');
    const townDay = await skyBrightness(canvas);
    assert.ok(townNight > 6 && townNight < 28, `Overlook night sky: ${townNight}`);
    assert.ok(townDay > 129, `Overlook daylight sky: ${townDay}`);
    await capture(page, 'overlook-east-day');

    await arrive('入り江の浜', 'coast', 'inlet', 'day');
    await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor();
    await openView(page, 'environment.overview');
    assert.equal(await time.inputValue(), 'day');
    assert.deepEqual(errors, []);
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

test('the overlook plays quiet spatial audio and its upper deck can be reached and left on foot', { timeout }, async () => {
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
    await page.waitForFunction(() => window.coastProbe.decoded === 3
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
    await walkTo(page, 25.85, -4);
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
    await page.getByRole('button', { name: '見回す', exact: true }).click();
    await page.waitForFunction(() => document.pointerLockElement?.matches('canvas.coast-view'));
    await canvas.dispatchEvent('mousemove', { movementX: -666, movementY: 192 });
    await page.waitForFunction(() => {
      const { forwardX, forwardY, forwardZ } = window.coastProbe.context.listener;
      return Math.abs(forwardX.value + 0.94) < 0.03 && Math.abs(forwardY.value + 0.315) < 0.03
        && Math.abs(forwardZ.value + 0.133) < 0.03;
    });
    const landscape = '.coast-ui { visibility: hidden; }';
    await capture(page, 'inlet-shore-ledge-day', landscape);
    await page.evaluate(() => document.exitPointerLock());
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
    await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor();
    assert.equal(await page.getByRole('link', { name: '従来のゲームへ' }).count(), 0);

    await page.goto(`${url}?scene=expedition&world=overlook`, { waitUntil: 'commit' });
    await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor();
    assert.equal(await page.getByRole('link', { name: '従来のゲームへ' }).count(), 0);
  } finally {
    await page.close();
  }
});
