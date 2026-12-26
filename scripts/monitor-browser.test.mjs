import { prepareSimulatedXRMenu } from './simulated-xr-menu-setup.mjs';
import { installSyntheticCapture, observePeers, observeVideoTextures, requestPairing, waitForVideo, scheduleAVSyncSource, stopAVSyncSource, startAVSyncObservation, stopAVSyncObservation } from './monitor-browser-fixtures.mjs';
import { finishPointerLook, resumeExploration, closeWorkspace, currentView, exitXR, openPurpose, openRemoteDevice, openView, openXRHome, requestXR, requireView, selectXRTarget, selectNativeChoiceByKeyboard, setQuality, setWorldLighting, setTime, toggleSound, travelTo as navigateTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { createServer, preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { runXRColorProbeBrowserTests } from './xr-color-probe-browser.mjs';
import { CINEMA_DESTINATIONS, cinemaGroundHeight } from '../src/coast/world/cinema/cinemaLayout.ts';

const timeout = 90_000;
const viewport = { width: 1024, height: 680 };
const screenshotDirectory = process.env.COAST_SCREENSHOTS;
const rendererRequestMode = process.env.MONITOR_BROWSER_GPU === 'native' ? 'native'
  : process.env.MONITOR_BROWSER_GPU === 'metal' ? 'metal' : 'default';
const videoSelector = '[data-monitor-video]';
let server;
let browser;
let url;

let monitorFailureSequence = 0;
async function recordMonitorFailure(page, category, read, input) {
  if (!screenshotDirectory) return;
  let timer;
  try {
    const snapshot = await Promise.race([
      page.evaluate(read, input).catch(() => ({ unavailable: true })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: true, rendererUnresponsive: true }), 2000); }),
    ]);
    await writeFile(join(screenshotDirectory, `monitor-failure-${++monitorFailureSequence}.json`),
      JSON.stringify({ category, snapshot })).catch(() => {});
  } finally { clearTimeout(timer); }
}
async function recordTravelFailure(page, target) {
  await recordMonitorFailure(page, 'TRAVEL_ACTION_FAILED', ({ world, place }) => {
    const worlds = ['coast', 'residence', 'cinema', 'overlook', 'atrium', 'lake'];
    const places = ['inlet', 'living-theater', 'center', 'main-deck'];
    const safeWorld = value => worlds.includes(value) ? value : 'other';
    const safePlace = value => places.includes(value) ? value : 'other';
    const dialog = document.getElementById('exploration-ui-dialog'), body = dialog?.querySelector('[data-ui-view]');
    const views = ['home', 'travel', 'watch.source', 'watch.session', 'watch.sound', 'watch.screening', 'preferences.xr',
      'preferences.display', 'environment.sound', 'environment.lighting'];
    const node = worlds.includes(world) && places.includes(place)
      ? dialog?.querySelector(`[data-ui-control="travel.${world}.${place}"]`) : null;
    const box = node?.getBoundingClientRect(), style = node ? getComputedStyle(node) : null;
    const current = new URL(location.href);
    return { requested: { world: safeWorld(world), place: safePlace(place) },
      current: { world: safeWorld(current.searchParams.get('world')), place: safePlace(current.searchParams.get('place')) },
      view: views.includes(body?.dataset.uiView) ? body.dataset.uiView : 'other',
      travelStage: ['worlds', 'places'].includes(body?.dataset.uiTravelStage) ? body.dataset.uiTravelStage : 'other',
      dialogOpen: dialog?.open === true,
      destination: { exists: Boolean(node), connected: node?.isConnected ?? false, disabled: node?.disabled ?? null,
        visible: Boolean(node?.getClientRects().length && style?.display !== 'none' && style?.visibility === 'visible'),
        bounds: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null },
      viewport: { width: innerWidth, height: innerHeight } };
  }, { world: target.world, place: target.place });
}
async function navigateMonitorWithEvidence(page, target) {
  try { return await navigateTo(page, target); }
  catch (error) { await recordTravelFailure(page, target); throw error; }
}

before(async () => {
  server = await preview({ logLevel: 'error',
    ...(process.env.MONITOR_TEST_DIST ? { build: { outDir: process.env.MONITOR_TEST_DIST } } : {}),
    preview: { host: '127.0.0.1', port: 0 } });
  url = new URL(`http://127.0.0.1:${server.httpServer.address().port}/`);
  browser = await chromium.launch({
    channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: [...(rendererRequestMode === 'native' ? ['--enable-gpu']
      : rendererRequestMode === 'metal' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  if (screenshotDirectory) {
    await mkdir(screenshotDirectory, { recursive: true });
    await writeFile(join(screenshotDirectory, 'monitor-browser-runner.json'), JSON.stringify({ browserVersion: browser.version(), rendererRequestMode, viewport }));
  }
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

test('the independent XR color probe preserves measured and unavailable results', { timeout }, async t => {
  await runXRColorProbeBrowserTests(t, { browser, url, screenshotDirectory });
});



function observeAudio() {
  const NativeContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  const contexts = [];
  let transitionCapture = null;
  function edges(node) { return node?.context.probe.edges.get(node) ?? []; }
  function reachable(root, stop) {
    const visited = new Set();
    const queue = root ? [root] : [];
    while (queue.length) {
      const node = queue.shift();
      if (visited.has(node) || node === stop) continue;
      visited.add(node);
      queue.push(...edges(node).map(edge => edge.node));
    }
    return [...visited];
  }
  function inspect(entry) {
    const source = entry.sources.at(-1);
    const outgoing = edges(source).map(edge => edge.node);
    const stereo = outgoing.find(node => node instanceof GainNode && node.channelCount === 2
      && node.channelCountMode === 'explicit' && !(edges(node)[0]?.node instanceof ChannelSplitterNode));
    const master = edges(stereo)[0]?.node;
    const single = outgoing.filter(node => node instanceof PannerNode || node instanceof GainNode
      && node.channelCountMode === 'explicit' && (node.channelCount === 1 || node.channelCount === 2
        && edges(node)[0]?.node instanceof ChannelSplitterNode))
      .map(node => ({ node, panners: reachable(node, master).filter(value => value instanceof PannerNode).length }))
      .filter(candidate => candidate.panners > 0).sort((a, b) => a.panners - b.panners)[0]?.node;
    const surround = outgoing.find(node => (node instanceof AudioWorkletNode
      || node instanceof GainNode && node.channelCount === 6 && node.channelInterpretation === 'speakers')
      && edges(node)[0]?.node instanceof ChannelSplitterNode);
    const singleNodes = reachable(single, master);
    const surroundNodes = reachable(surround, master);
    const modeLevel = nodes => nodes.find(node => node instanceof GainNode && edges(node).some(edge => edge.node === master));
    const surroundAttach = modeLevel(surroundNodes);
    const surroundMode = surroundNodes.find(node => node instanceof GainNode && node !== surroundAttach
      && edges(node).some(edge => edge.node === surroundAttach)) ?? surroundAttach;
    const splitter = edges(surround)[0]?.node;
    const channels = Array.from({ length: 6 }, (_, channel) => {
      const input = edges(splitter).find(edge => edge.output === channel)?.node;
      return reachable(input, master).filter(node => node instanceof PannerNode);
    });
    return { stereo, master, spatial: modeLevel(singleNodes), surround: surroundMode, surroundAttach,
      singlePanners: singleNodes.filter(node => node instanceof PannerNode), channels,
      active: reachable(source) };
  }
  function contributionRoutes(entry, routing) {
    // A provider keeps fixed path slots, including silent and retired panners.
    // Preserve their enumeration separately; position checks use connected dry
    // routes whose own gain and branch mode gain can currently contribute.
    const incoming = new Map();
    let truncated = entry.edges.size > 4096;
    for (const [node, links] of [...entry.edges].slice(0, 4096)) {
      if (links.length > 128) truncated = true;
      for (const edge of links.slice(0, 128)) {
        const inputs = incoming.get(edge.node) ?? [];
        inputs.push(node);
        incoming.set(edge.node, inputs);
      }
    }
    const describe = (panners, level) => {
      if (panners.length > 128) truncated = true;
      return panners.slice(0, 128).map(panner => {
        const inputs = incoming.get(panner) ?? [];
        const dryGain = Math.max(0, ...inputs.map(node => node instanceof GainNode ? Math.abs(node.gain.value) : 1));
        const modeGain = Math.abs(level?.gain.value ?? 0);
        return { pose: pannerPose(panner), dryGain, modeGain,
          contributing: inputs.length > 0 && dryGain > 1e-6 && modeGain > 1e-6 };
      });
    };
    const single = describe(routing.singlePanners, routing.spatial);
    const channels = routing.channels.map(panners => describe(panners, routing.surround));
    return { single, channels, truncated };
  }
  const pannerPose = ({ positionX, positionY, positionZ, panningModel }) =>
    [positionX.value, positionY.value, positionZ.value, panningModel];
  window.monitorSound = {
    outputReferences() {
      return contexts.filter(entry => entry.hasStream).flatMap(entry => [...entry.edges]
        .filter(([, edges]) => edges.some(edge => edge.node === entry.context.destination))
        .map(([node]) => ({ context: entry.context, node })));
    },
    sourceReferences() {
      return contexts.filter(entry => entry.hasStream).map(entry => ({ context: entry.context,
        source: entry.sources.at(-1), stream: entry.sources.at(-1)?.mediaStream }));
    },
    listener() {
      const listener = contexts.find(({ context, hasStream }) => !hasStream && context.state === 'running')?.context.listener;
      return listener && [listener.positionX.value, listener.positionY.value, listener.positionZ.value,
        listener.forwardX.value, listener.forwardY.value, listener.forwardZ.value];
    },
    placement() {
      const entry = contexts.find(({ hasStream }) => hasStream);
      if (!entry) return null;
      const listener = entry.context.listener;
      const [source] = inspect(entry).singlePanners;
      if (!source) return null;
      return {
        eye: [listener.positionX.value, listener.positionY.value, listener.positionZ.value],
        source: [source.positionX.value, source.positionY.value, source.positionZ.value],
      };
    },
    surroundReferences() {
      return contexts.filter(entry => entry.hasStream).map(entry => {
        const routing = inspect(entry);
        const node = edges(entry.sources.at(-1)).map(edge => edge.node).find(value =>
          (value instanceof AudioWorkletNode || value instanceof GainNode && value.channelCount === 6)
          && edges(value)[0]?.node instanceof ChannelSplitterNode);
        return { context: entry.context, node, splitter: edges(node)[0]?.node,
          formats: entry.workletFormats.get(node) ?? [], master: routing.master, mode: routing.surround, attach: routing.surroundAttach };
      });
    },
    beginSurroundTransition() {
      const entry = contexts.find(value => value.hasStream), routing = inspect(entry);
      const split = entry.context.createChannelSplitter(2); routing.master.connect(split);
      const analysers = [0, 1].map(channel => {
        const analyser = entry.context.createAnalyser(); analyser.fftSize = 32768;
        split.connect(analyser, channel); return analyser;
      });
      const source = entry.sources.at(-1), sourceSplit = entry.context.createChannelSplitter(2); source.connect(sourceSplit);
      const sourceAnalysers = [0, 1].map(channel => {
        const analyser = entry.context.createAnalyser(); analyser.fftSize = 32768;
        sourceSplit.connect(analyser, channel); return analyser;
      });
      transitionCapture = { context: entry.context, target: routing.surroundAttach.gain, automation: [], controlsAutomation: [],
        controlTargets: new Map([[routing.surround.gain, 'mode'], [routing.master.gain, 'master']]), split, analysers,
        source, sourceSplit, sourceAnalysers, master: routing.master, started: entry.context.currentTime };
      return transitionCapture.started;
    },
    surroundControlAutomation() { return transitionCapture.controlsAutomation.map(row => ({ ...row, args: [...row.args] })); },
    markSurroundTransitionRelease() {
      const capture = transitionCapture;
      const read = analyser => { const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data); return Array.from(data); };
      capture.baseline = { ears: capture.analysers.map(read), source: capture.sourceAnalysers.map(read) };
      capture.releaseTime = capture.context.currentTime;
      return capture.releaseTime;
    },
    finishSurroundTransition() {
      const capture = transitionCapture;
      const read = analyser => { const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data); return Array.from(data); };
      const result = { started: capture.started, releaseTime: capture.releaseTime, finished: capture.context.currentTime,
        sampleRate: capture.context.sampleRate, automation: capture.automation, controlsAutomation: capture.controlsAutomation, baseline: capture.baseline,
        pcm: { ears: capture.analysers.map(read), source: capture.sourceAnalysers.map(read) },
        scope: 'Actual scheduled mode-level ramps and bounded native PCM ring window; no render-thread CPU or physical dropout measurement' };
      capture.master.disconnect(capture.split); capture.split.disconnect(); capture.analysers.forEach(node => node.disconnect());
      capture.source.disconnect(capture.sourceSplit); capture.sourceSplit.disconnect(); capture.sourceAnalysers.forEach(node => node.disconnect());
      transitionCapture = null; return result;
    },
    holdSurroundModule: false,
    rejectSurroundModule: false,
    pinSurroundModuleRejection: false,
    surroundModuleRejections: 0,
    monitorResume: 'native',
    heldResumeInUserGesture: false,
    rejectedResumeInUserGesture: false,
    read() {
      return contexts.map(entry => {
        const { context, analyser, hasStream } = entry;
        const routing = inspect(entry);
        const routes = contributionRoutes(entry, routing);
        const data = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        return {
          hasStream,
          streamSources: context.probe.streamSources,
          state: context.state,
          time: context.currentTime,
          peak: Math.max(...data.map(Math.abs)),
          rms: Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length),
          stereo: routing.stereo?.gain.value,
          spatial: routing.spatial?.gain.value ?? 0,
          surround: routing.surround?.gain.value ?? 0,
          master: routing.master?.gain.value,
          panners: [...routing.singlePanners, ...routing.channels.flat()].map(pannerPose),
          surroundChannels: routing.channels.map(nodes => nodes.map(pannerPose)),
          spatialRoutes: routes.single,
          surroundRouteChannels: routes.channels,
          routesTruncated: routes.truncated,
          nodeCount: routing.active.length,
          trackedNodeCount: entry.edges.size,
          convolvers: routing.active.filter(node => node instanceof ConvolverNode).length,
          filters: routing.active.filter(node => node instanceof BiquadFilterNode)
            .map(node => ({ type: node.type, hz: node.frequency.value, q: node.Q.value })),
          delays: routing.active.filter(node => node instanceof DelayNode).map(node => node.delayTime.value),
        };
      });
    },
  };
  window.AudioContext = class extends NativeContext {
    constructor(...args) {
      super(...args);
      this.probe = {
        context: this, analyser: this.createAnalyser(), edges: new Map(), sources: [], hasStream: false, streamSources: 0,
        workletFormats: new Map(),
      };
      contexts.push(this.probe);
      if (this.audioWorklet) {
        const addModule = this.audioWorklet.addModule.bind(this.audioWorklet);
        this.audioWorklet.addModule = (module, ...options) => {
          if (!window.monitorSound.rejectSurroundModule && !window.monitorSound.holdSurroundModule) return addModule(module, ...options);
          return fetch(module).then(response => response.text()).then(text => {
            if (!text.includes("registerProcessor('monitor-surround'")) return addModule(module, ...options);
            if (window.monitorSound.rejectSurroundModule) {
              window.monitorSound.surroundModuleRejections++;
              if (!window.monitorSound.pinSurroundModuleRejection) window.monitorSound.rejectSurroundModule = false;
              throw new Error('Test-requested surround module rejection');
            }
            return addModule(module, ...options).then(() => new Promise(resolve => {
              window.monitorSound.releaseSurroundModule = () => { window.monitorSound.holdSurroundModule = false; resolve(); };
            }));
          });
        };
      }
    }
    get state() {
      if (this.probe?.hasStream && window.monitorSound.monitorResume !== 'native') return 'suspended';
      return super.state;
    }
    resume() {
      const mode = this.probe?.hasStream ? window.monitorSound.monitorResume : 'native';
      if (mode === 'reject') {
        window.monitorSound.rejectedResumeInUserGesture = navigator.userActivation.isActive;
        return Promise.reject(new DOMException('', 'NotAllowedError'));
      }
      if (mode === 'hold') {
        window.monitorSound.heldResumeInUserGesture = navigator.userActivation.isActive;
        return new Promise((resolve, reject) => {
          window.monitorSound.releaseMonitorResume = () => {
            window.monitorSound.monitorResume = 'native';
            return super.resume().then(resolve, reject);
          };
        });
      }
      return super.resume();
    }
    createMediaStreamSource(stream) {
      this.probe.hasStream = stream.getAudioTracks().length > 0;
      this.probe.streamSources++;
      const source = super.createMediaStreamSource(stream);
      this.probe.sources.push(source);
      return source;
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    if (destination === this.context.destination) connect.call(this, this.context.probe.analyser);
    const result = connect.call(this, destination, ...args);
    if (destination instanceof AudioNode && this.context.probe) {
      if (destination instanceof AudioWorkletNode && !this.context.probe.workletFormats.has(destination)) {
        const formats = [];
        this.context.probe.workletFormats.set(destination, formats);
        destination.port.addEventListener('message', ({ data }) => {
          if (data?.type === 'format' && Number.isInteger(data.channels) && formats.length < 64) formats.push(data.channels);
        });
        destination.port.start();
      }
      const map = this.context.probe.edges;
      const connections = map.get(this) ?? [];
      const output = args[0] ?? 0;
      const input = args[1] ?? 0;
      if (!connections.some(edge => edge.node === destination && edge.output === output && edge.input === input)) {
        connections.push({ node: destination, output, input });
        map.set(this, connections);
      }
    }
    return result;
  };
  AudioNode.prototype.disconnect = function (...args) {
    const result = disconnect.call(this, ...args);
    const map = this.context.probe?.edges;
    if (!map) return result;
    const [destination, output, input] = args;
    const remaining = (map.get(this) ?? []).filter(edge => {
      if (!args.length) return false;
      if (typeof destination === 'number') return edge.output !== destination;
      return edge.node !== destination || output !== undefined && edge.output !== output
        || input !== undefined && edge.input !== input;
    });
    if (remaining.length) map.set(this, remaining);
    else map.delete(this);
    return result;
  };
  for (const method of ['setValueAtTime', 'linearRampToValueAtTime', 'cancelScheduledValues']) {
    const original = AudioParam.prototype[method];
    AudioParam.prototype[method] = function (...args) {
      const result = original.apply(this, args);
      if (transitionCapture?.target === this && transitionCapture.automation.length < 64) {
        transitionCapture.automation.push({ method, args: [...args], observed: transitionCapture.context.currentTime });
      }
      const target = transitionCapture?.controlTargets.get(this);
      if (target && transitionCapture.controlsAutomation.length < 128) {
        transitionCapture.controlsAutomation.push({ target, method, args: [...args], observed: transitionCapture.context.currentTime });
      }
      return result;
    };
  }
}

function observeOwnedRendererEnvironment() {
  let captured = false;
  const observe = () => {
    const canvas = document.querySelector('canvas.coast-view');
    if (!canvas || captured) return;
    captured = true; observer.disconnect();
    requestAnimationFrame(() => {
      let rendererClass = 'unknown', contextLost = null;
      let bufferWidth = null, bufferHeight = null;
      try {
        // This canvas is attached by the already-created application renderer.
        // Raw driver strings stay local and are never retained or serialized.
        const gl = canvas.getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info');
        const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : '';
        if (/SwiftShader|llvmpipe|softpipe|software|\bWARP\b|Microsoft Basic/i.test(name)) rendererClass = 'software';
        else if (/\bNVIDIA\b|\bAMD\b|\bATI\b|\bIntel\b|\bQualcomm\b|\bAdreno\b|\bApple\b/i.test(name)) rendererClass = 'hardware';
        contextLost = gl?.isContextLost() ?? null; bufferWidth = gl?.drawingBufferWidth ?? null; bufferHeight = gl?.drawingBufferHeight ?? null;
      } catch { /* Keep the fixed unknown classification. */ }
      const snapshot = { rendererClass, contextLost, bufferWidth, bufferHeight, width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
      window.monitorBrowserEnvironment = snapshot;
      window.__recordMonitorEnvironment?.(snapshot).catch(() => {});
    });
  };
  const observer = new MutationObserver(observe);
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); observe();
}
let monitorEnvironmentSequence = 0;
const monitorAbortClosures = new Set();
async function newPage(testContext) {
  // A subsequent test must not create a renderer until an aborted owner's contexts have closed.
  await Promise.all([...monitorAbortClosures]);
  const page = await browser.newPage({ viewport });
  if (testContext) {
    // Node marks a timed-out test failed without cancelling its outstanding Playwright actions.
    // Close only this test's owned context so its body cannot keep rendering beside the next test.
    const closeOnAbort = () => {
      const closing = page.context().close().catch(() => { throw new Error('MONITOR_ABORT_CONTEXT_CLOSE_FAILED'); });
      monitorAbortClosures.add(closing);
      void closing.then(() => monitorAbortClosures.delete(closing), () => {});
    };
    testContext.signal.addEventListener('abort', closeOnAbort, { once: true });
    page.once('close', () => testContext.signal.removeEventListener('abort', closeOnAbort));
    if (testContext.signal.aborted) closeOnAbort();
  }
  page.setDefaultTimeout(12_000);
  if (screenshotDirectory) {
    await page.exposeFunction('__recordMonitorEnvironment', async value => {
      const numeric = key => Number.isFinite(value?.[key]) ? value[key] : null;
      const snapshot = { rendererClass: ['hardware', 'software', 'unknown'].includes(value?.rendererClass) ? value.rendererClass : 'unknown',
        contextLost: typeof value?.contextLost === 'boolean' ? value.contextLost : null,
        bufferWidth: numeric('bufferWidth'), bufferHeight: numeric('bufferHeight'), width: numeric('width'), height: numeric('height'), dpr: numeric('dpr') };
      await writeFile(join(screenshotDirectory, `monitor-environment-${++monitorEnvironmentSequence}.json`),
        JSON.stringify({ browserVersion: browser.version(), rendererRequestMode, ...snapshot })).catch(() => {});
    });
    await page.addInitScript(observeOwnedRendererEnvironment);
  }
  return page;
}

function observeMonitorColdStart() {
  const state = window.monitorColdStartPreparation = { entryAtMs: null, frames: [], contextLost: false,
    entryConnected: false, entryVisible: false };
  document.addEventListener('webglcontextlost', () => { state.contextLost = true; }, true);
  const observer = new MutationObserver(() => {
    const entry = document.querySelector('[data-ui-entry]');
    if (!entry || state.entryAtMs !== null) return;
    state.entryAtMs = performance.now(); observer.disconnect();
    const frame = timestamp => {
      state.frames.push({ timestampMs: timestamp, atMs: performance.now() });
      if (state.frames.length < 2) { window.requestAnimationFrame(frame); return; }
      const box = entry.getBoundingClientRect(), style = getComputedStyle(entry);
      state.entryConnected = entry.isConnected;
      state.entryVisible = entry.isConnected && box.width > 0 && box.height > 0
        && style.display !== 'none' && style.visibility !== 'hidden';
      state.contextLost ||= document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? false;
    };
    window.requestAnimationFrame(frame);
  });
  observer.observe(document, { childList: true, subtree: true });
}

async function waitForMonitorColdStart(page, category) {
  // This conditions only explicitly opted-in cold fixtures; actual UI actions retain their old bounds.
  try {
    await page.waitForFunction(() => window.monitorColdStartPreparation?.frames.length === 2, null, { timeout: 60_000 });
    const startup = await page.evaluate(() => window.monitorColdStartPreparation);
    assert.equal(startup.entryConnected && startup.entryVisible, true, 'two actual post-entry Window frames precede UI actuation');
    assert.ok(startup.frames[1].timestampMs > startup.frames[0].timestampMs, 'preparation observes distinct Window frames');
    assert.equal(startup.contextLost, false, 'cold preparation retains the actual context');
    return startup;
  } catch {
    await recordMonitorFailure(page, category, () => window.monitorColdStartPreparation ?? { unavailable: true });
    throw new Error(category);
  }
}

async function setSliderValue(page, name, value) {
  const previous = await workspace(page).isVisible() ? await currentView(page) : undefined;
  await openView(page, 'environment.sound');
  await page.getByRole('slider', { name, exact: true }).evaluate((slider, nextValue) => {
    slider.value = String(nextValue);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  if (previous) await openView(page, previous); else await closeWorkspace(page);
}

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

async function xrStatus(page) {
  const control = uiControl(page, 'xr.session.entry');
  const row = page.locator('.exploration-control').filter({ has: control });
  const messages = row.locator('[role="status"][aria-live="polite"]');
  await messages.waitFor({ state: 'visible' });
  assert.equal(await messages.count(), 1, 'The actual VR control row exposes one polite live status');
  assert.equal(await messages.getAttribute('aria-atomic'), 'true');
  assert.deepEqual(await control.evaluate(node => {
    const ids = (node.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const region = node.closest('.exploration-control').querySelector('[role="status"][aria-live="polite"]');
    return { descriptions: ids.length, distinct: new Set(ids).size === ids.length,
      associated: ids.every(id => region.contains(document.getElementById(id))) };
  }), { descriptions: 2, distinct: true, associated: true },
  'Both native descriptions remain associated with the single user-visible VR status region');
  return messages;
}



async function assertWorldLightingKeepsPlayback(viewer) {
  const lighting = await openView(viewer, 'environment.lighting');
  const video = viewer.locator(videoSelector);
  await video.evaluate(element => {
    window.lightingPlayback = { stream: element.srcObject, peer: window.monitorPeers[0] };
  });
  for (const [label, mode] of [['一括点灯', 'on'], ['一括消灯', 'off'], ['既定', 'auto']]) {
    const before = await video.evaluate(element => element.currentTime);
    const control = uiControl(lighting, `settings.lighting.${mode}`);
    await control.click();
    assert.equal(await lighting.locator(`[data-ui-command-status="settings.lighting.${mode}"]`).textContent(), '選択中');
    assert.equal(await video.evaluate(element => {
      const { stream, peer } = window.lightingPlayback;
      return element.srcObject === stream && window.monitorPeers.length === 1
        && window.monitorPeers[0] === peer && peer.connectionState === 'connected';
    }), true, `the same connection and stream survive ${label}`);
    await viewer.waitForFunction(({ selector, before }) => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return document.querySelector(selector).currentTime > before + .1 && audio?.peak > .001;
    }, { selector: videoSelector, before });
  }
  await closeWorkspace(viewer);
}

async function restoreMonitorTask(viewer, view, connected) {
  if (view === 'watch.source' || view === 'watch.session') {
    await openPurpose(viewer, 'watch');
    await requireView(viewer, connected ? 'watch.session' : 'watch.source');
  } else await openView(viewer, view);
}

async function screenPixels(viewer, file) {
  const restoreView = await workspace(viewer).isVisible() ? await currentView(viewer) : undefined;
  const media = await viewer.evaluateHandle(selector => {
    const video = document.querySelector(selector);
    return { video, stream: video.srcObject, tracks: video.srcObject?.getTracks() ?? [], peers: window.monitorPeers.slice() };
  }, videoSelector);
  try {
    if (restoreView) await closeWorkspace(viewer);
    const path = screenshotDirectory && file ? join(screenshotDirectory, `${file}.png`) : undefined;
    // The public Close returns to unobstructed scenery. A nonmodal placement bar
    // stays active; only its ordinary overlay is omitted from the scene sample.
    const screenshot = await viewer.screenshot({ path, style: '.coast-ui { visibility: hidden !important }' });
    assert.equal(await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return video === before.video && video.srcObject === before.stream
        && window.monitorPeers.length === before.peers.length
        && before.peers.every((peer, index) => window.monitorPeers[index] === peer)
        && (!before.stream || before.tracks.length === before.stream.getTracks().length
          && before.tracks.every(track => before.stream.getTracks().includes(track) && track.readyState === 'live'));
    }, videoSelector), true, 'Closing only the viewing task preserves its video, peer, stream and live tracks');
    return await viewer.evaluate(async encoded => {
    const binary = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([binary], { type: 'image/png' }));
    const { width, height } = bitmap;
    const sample = document.createElement('canvas');
    sample.width = width;
    sample.height = height;
    const context = sample.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = context.getImageData(0, 0, width, height);
    let count = 0;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const index = (y * width + x) * 4;
        if (data[index] < 180 || data[index + 1] > 60 || data[index + 2] < 145) continue;
        count += 1;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    return { count, width: right - left, height: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 };
  }, screenshot.toString('base64'));
  } finally {
    const connected = await media.evaluate(before => Boolean(before.stream));
    await media.dispose();
    if (restoreView) await restoreMonitorTask(viewer, restoreView, connected);
  }
}

let dragObservation = 0;

async function drag(viewer, frame, dx, dy) {
  const name = `monitor-drag-${++dragObservation}`;
  await viewer.evaluate(() => {
    window.monitorDragProbe?.abort.abort();
    const canvas = document.querySelector('canvas.coast-view');
    const abort = new AbortController(), events = [];
    window.monitorDragProbe = { abort, events };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'click']) {
      document.addEventListener(type, event => {
        if (events.length >= 80) return;
        const target = event.target;
        const command = target instanceof Element ? target.closest('[data-ui-control]')?.dataset.uiControl : undefined;
        // Only geometry and fixed command IDs are observed, never text or input values.
        queueMicrotask(() => events.push({ type, command, targetTag: target?.tagName,
          targetIsCanvas: target === canvas, pointerId: event.pointerId, button: event.button,
          buttons: event.buttons, x: event.clientX, y: event.clientY, trusted: event.isTrusted,
          prevented: event.defaultPrevented, capture: Number.isInteger(event.pointerId) && canvas.hasPointerCapture(event.pointerId) }));
      }, { capture: true, signal: abort.signal });
    }
  });
  let downAttempted = false, captured, trace;
  try {
    const beforePath = screenshotDirectory ? join(screenshotDirectory, `${name}-normal-before.png`) : undefined;
    const screenshot = await viewer.screenshot({ path: beforePath, scale: 'css' });
    const observed = await viewer.evaluate(async ({ encoded, frame, dx, dy }) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const sample = document.createElement('canvas');
      sample.width = bitmap.width; sample.height = bitmap.height;
      const context = sample.getContext('2d'); context.drawImage(bitmap, 0, 0); bitmap.close();
      const image = context.getImageData(0, 0, sample.width, sample.height);
      const canvas = document.querySelector('canvas.coast-view');
      const rect = element => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const geometry = ['canvas.coast-view', '.exploration-edit-bar', '.exploration-hud'].map(selector => {
        const element = document.querySelector(selector), style = getComputedStyle(element);
        return { selector, rect: rect(element), hidden: element.hidden, display: style.display, pointerEvents: style.pointerEvents };
      });
      const controls = [...document.querySelectorAll('.exploration-edit-bar [data-ui-control]')]
        .map(element => ({ id: element.dataset.uiControl, rect: rect(element) }));
      const identify = (x, y) => {
        const target = document.elementFromPoint(x, y);
        return { x, y, targetTag: target?.tagName, command: target?.closest('[data-ui-control]')?.dataset.uiControl,
          canvas: target === canvas };
      };
      const magenta = (x, y) => {
        const index = (Math.round(y) * image.width + Math.round(x)) * 4;
        return image.data[index] >= 180 && image.data[index + 1] <= 60 && image.data[index + 2] >= 145;
      };
      const left = frame.x - frame.width / 2, top = frame.y - frame.height / 2;
      const grid = (minimum, size, center) => [...new Set([
        minimum + 4, minimum + 8, minimum + 12, center,
        ...Array.from({ length: Math.max(0, Math.floor((size - 36) / 12) + 1) }, (_, index) => minimum + 18 + index * 12),
        minimum + size - 12, minimum + size - 8, minimum + size - 4,
      ])].filter(value => value > minimum && value < minimum + size);
      const candidates = [];
      for (const y of grid(top, frame.height, frame.y)) {
        for (const x of grid(left, frame.width, frame.x)) {
          const neighbourhood = [-2, 0, 2].flatMap(yOffset => [-2, 0, 2].map(xOffset => ({ x: x + xOffset, y: y + yOffset })));
          if (!neighbourhood.every(point => magenta(point.x, point.y) && document.elementFromPoint(point.x, point.y) === canvas)) continue;
          if (x + dx < 0 || x + dx >= innerWidth || y + dy < 0 || y + dy >= innerHeight) continue;
          const clearance = Math.min(x - left, left + frame.width - x, y - top, top + frame.height - y,
            ...geometry.filter(item => item.selector !== 'canvas.coast-view' && !item.hidden && item.display !== 'none')
              .map(({ rect: box }) => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height))));
          candidates.push({ x, y, clearance });
        }
      }
      candidates.sort((a, b) => b.clearance - a.clearance || a.y - b.y || a.x - b.x);
      return { viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, image: [image.width, image.height], geometry, controls,
        centroidHit: identify(frame.x, frame.y), candidateCount: candidates.length,
        candidateHits: candidates.slice(0, 12).map(point => ({ ...point, ...identify(point.x, point.y) })), start: candidates[0],
        mode: document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value,
        editing: canvas.classList.contains('monitor-editing'), delta: [dx, dy] };
    }, { encoded: screenshot.toString('base64'), frame, dx, dy });
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${name}-before.json`), JSON.stringify(observed, null, 2) + '\n');
    assert.deepEqual(observed.image, observed.viewport, 'The normal UI snapshot and mouse coordinates both use CSS pixels');
    assert.equal(observed.dpr, 1, 'The existing monitor geometry case uses its original DPR1 condition');
    assert.equal(observed.editing, true);
    assert.ok(['move', 'rotate', 'scale'].includes(observed.mode));
    assert.ok(observed.start, 'The visible UI must leave a real monitor surface exposed for ordinary dragging');
    const point = observed.start;
    await viewer.mouse.move(point.x, point.y);
    downAttempted = true;
    await viewer.mouse.down();
    captured = await viewer.evaluate(() => {
      const down = window.monitorDragProbe.events.findLast(event => event.type === 'pointerdown');
      const canvas = document.querySelector('canvas.coast-view');
      return { down, capture: Boolean(down && canvas.hasPointerCapture(down.pointerId)) };
    });
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${name}-down.json`), JSON.stringify(captured, null, 2) + '\n');
    assert.ok(captured.down?.targetIsCanvas && captured.down.trusted && captured.down.button === 0,
      'An ordinary primary pointerdown reaches the visible canvas surface');
    assert.equal(captured.capture, true, 'The production monitor ray hit must accept the drag and capture its pointer');
    // gotpointercapture may arrive with the next event; hasPointerCapture above is immediate.
    await viewer.mouse.move(point.x + dx, point.y + dy, { steps: 4 });
  } finally {
    if (downAttempted) await viewer.mouse.up();
    await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    trace = await viewer.evaluate(() => {
      const probe = window.monitorDragProbe;
      probe.abort.abort();
      const down = probe.events.findLast(event => event.type === 'pointerdown');
      return { events: probe.events, captureAfterUp: Boolean(down
        && document.querySelector('canvas.coast-view').hasPointerCapture(down.pointerId)) };
    });
    if (screenshotDirectory) {
      await writeFile(join(screenshotDirectory, `${name}-events.json`), JSON.stringify(trace, null, 2) + '\n');
      await viewer.screenshot({ path: join(screenshotDirectory, `${name}-normal-after.png`), scale: 'css' });
    }
  }
  assert.ok(trace.events.some(event => event.type === 'gotpointercapture' && event.pointerId === captured.down.pointerId && event.targetIsCanvas));
  assert.ok(trace.events.some(event => event.type === 'lostpointercapture' && event.pointerId === captured.down.pointerId && event.targetIsCanvas));
  assert.equal(trace.captureAfterUp, false);
  assert.equal(trace.events.filter(event => event.type === 'click' && event.command).length, 0,
    'A canvas drag must not activate an editing command underneath its old centroid');
}

async function waitForMix(viewer, { natural, monitor, spatial }) {
  await viewer.waitForFunction(({ natural, monitor, spatial }) => {
    const contexts = window.monitorSound.read();
    const scenery = contexts.find(context => !context.hasStream);
    const screen = contexts.find(context => context.hasStream);
    const matches = ({ peak, state }, audible) =>
      audible ? state === 'running' && peak > 0.001 : state === 'closed' || peak < 0.0001;
    if (!scenery || !screen || !matches(scenery, natural) || !matches(screen, monitor)) return false;
    if (spatial === undefined) return true;
    // The two native branch gains settle at 1 and 0 after crossfade.
    return spatial ? screen.spatial > 0.98 && screen.stereo < 0.02 : screen.stereo > 0.98 && screen.spatial < 0.02;
  }, { natural, monitor, spatial }, { polling: 100 });
}

test('separate tabs pair with approval, render native WebRTC media and control audio and placement', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  sender.on('pageerror', () => errors.push('sender'));
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    // Set the shared master before the monitor view is lazily created.
    await setSliderValue(viewer, '全体音量', 0);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();

    await requestPairing(sender, viewer);
    const captureRequest = await sender.evaluate(() => {
      const { activeGesture, options } = window.captureFixture;
      return { activeGesture, video: options.video, requestedAudio: Boolean(options.audio) };
    });
    assert.deepEqual(captureRequest, { activeGesture: true, video: { frameRate: { ideal: 60, max: 60 } }, requestedAudio: true });
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.deepEqual(await viewer.evaluate(() =>
      window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await sender.evaluate(() =>
      window.monitorPeers[0].getSenders().map(sender => sender.track.kind).sort()), ['audio', 'video']);

    const original = await screenPixels(viewer, 'monitor-video');
    assert.ok(original.count > 2_000, 'synthetic frame pixels are rendered in the scenery');
    assert.ok(Math.abs(original.width / original.height - 16 / 9) < 0.15, 'scene preserves the video aspect ratio');

    await closeWorkspace(viewer);
    await toggleSound(viewer, 'environment', { close: false, from: false });
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    assert.equal(await workspace(viewer).locator('[data-ui-control="monitor.audio.toggle"]').count(), 1);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().some(context => context.hasStream)), false);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await waitForMix(viewer, { natural: false, monitor: false });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '全体音量が0%' }).waitFor();
    await setSliderValue(viewer, '全体音量', 100);
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    // Simulate persisted pageshow to observe the master callback on an existing monitor.
    await viewer.evaluate(() => {
      const key = 'lumen-pilgrimage:sound';
      const saved = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...saved, master: 0 }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await waitForMix(viewer, { natural: false, monitor: false });
    await setSliderValue(viewer, '全体音量', 100);
    await waitForMix(viewer, { natural: true, monitor: true });
    await closeWorkspace(viewer);
    await toggleSound(viewer, 'environment', { close: false, from: true });
    await waitForMix(viewer, { natural: false, monitor: true });
    await toggleSound(viewer, 'environment', { close: false, from: false });
    await waitForMix(viewer, { natural: true, monitor: true });
    await toggleSound(viewer, 'footsteps', { close: false, from: true });
    await waitForMix(viewer, { natural: true, monitor: true });
    await toggleSound(viewer, 'footsteps', { close: false, from: false });
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await waitForMix(viewer, { natural: true, monitor: false });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');

    const volume = viewer.getByRole('slider', { name: 'モニター音量' });
    await volume.press('Home');
    await waitForMix(viewer, { natural: true, monitor: false });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声の音量が0%' }).waitFor();
    await volume.press('End');
    await waitForMix(viewer, { natural: true, monitor: true });

    const audioOutput = sender.getByRole('combobox', { name: '共有する音声' });
    await audioOutput.selectOption('pc');
    await sender.waitForFunction(() => !window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    const pcOnly = '配信元で「共有元のみ」が選ばれています。配信画面で「共有元と共有先」または「共有先のみ」を選んでください。';
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: pcOnly }).waitFor();
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    const description = await audioToggle.evaluate(button => button.getAttribute('aria-describedby').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent).join(' '));
    assert.ok(description.includes(pcOnly), 'The disabled native control describes the actual output restriction');
    await waitForMix(viewer, { natural: true, monitor: false });
    await audioOutput.selectOption('both');
    await sender.waitForFunction(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    await audioOutput.selectOption('viewer');
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /現在は「共有元と共有先」/ }).waitFor();
    await waitForMix(viewer, { natural: true, monitor: true });

    const audioMode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.sound');
    await audioMode.selectOption('spatial');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: true });
    await closeWorkspace(viewer);
    await setQuality(viewer, 'high');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: true });
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().length), 2);
    await setQuality(viewer, 'light');
    await openView(viewer, 'watch.display');
    const spatialBeforeDrag = await viewer.evaluate(() =>
      window.monitorSound.read().find(context => context.hasStream).panners[0]);
    assert.equal(spatialBeforeDrag[3], 'HRTF');

    const edit = uiControl(viewer, 'monitor.display.edit');
    const reset = uiControl(viewer, 'monitor.display.reset');
    await edit.click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    assert.equal(await workspace(viewer).isVisible(), false, 'Editing leaves the canvas interactive');
    await uiControl(viewer, 'monitor.placement.mode').selectOption('move');
    await drag(viewer, original, 72, -24);
    const moved = await screenPixels(viewer, 'monitor-moved');
    assert.ok(moved.x > original.x + 35 && moved.y < original.y - 10, 'the mouse drag repositions the scene object');
    await viewer.waitForFunction(previous => {
      const panner = window.monitorSound.read().find(context => context.hasStream)?.panners[0];
      return panner && Math.hypot(panner[0] - previous[0], panner[1] - previous[1], panner[2] - previous[2]) > 0.1;
    }, spatialBeforeDrag);
    await reset.click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('rotate');
    await drag(viewer, original, 105, -25);
    const rotated = await screenPixels(viewer, 'monitor-rotated');
    assert.ok(rotated.count > 1_000 && Math.abs(rotated.width - original.width) > 25,
      'mouse rotation changes the screen projection');
    await reset.click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('scale');
    await drag(viewer, original, 65, -20);
    const resized = await screenPixels(viewer, 'monitor-resized');
    assert.ok(resized.width > original.width * 1.20, 'mouse scaling increases the projected screen size');
    await reset.click();
    const restored = await screenPixels(viewer);
    assert.ok(Math.abs(restored.width - original.width) <= 4 && Math.abs(restored.x - original.x) <= 4,
      'reset restores the display position and size');
    assert.ok(await viewer.evaluate(() => document.pointerLockElement === null));

    await uiControl(viewer, 'monitor.placement.done').click();
    await requireView(viewer, 'watch.display');
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    await openView(viewer, 'watch.sound');
    await audioMode.selectOption('stereo');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: false });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.ok((await screenPixels(viewer)).count > 2_000);
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    await closeWorkspace(viewer);
    await viewer.bringToFront();
    await resumeExploration(viewer);
    await viewer.waitForFunction(() => document.pointerLockElement?.matches('canvas.coast-view'));
    await finishPointerLook(viewer);

    await button(sender, '共有を停止').click();
    await openView(viewer, 'watch.source');
    const viewerStatus = viewer.locator('[data-ui-status]');
    await viewerStatus.filter({ hasText: /切断|終了|停止/ }).waitFor();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    assert.ok(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')));
    assert.ok(await sender.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    assert.ok(await viewer.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    await waitForMix(viewer, { natural: true, monitor: false });
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('F carries a floating monitor on the desktop and leaves its video and sound at the released pose', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture), sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers), viewer.addInitScript(observeAudio), viewer.addInitScript(installSimulatedXR),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    const canvas = viewer.locator('canvas.coast-view');
    const mode = viewer.locator('[data-ui-movement]');
    const hint = viewer.locator('.coast-grab-hint[role="status"]');
    const pickup = hint.filter({ hasText: /^F 浮遊モニターを掴む$/ });
    const release = hint.filter({ hasText: /^F 浮遊モニターを置く$/ });
    const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
    const pose = () => viewer.evaluate(() => window.monitorSound.placement());
    const moveRight = async ({ eye }) => {
      await viewer.keyboard.down('d');
      try {
        await viewer.waitForFunction(previous => {
          const position = window.monitorSound.placement()?.eye;
          return position && Math.hypot(position[0] - previous[0], position[2] - previous[2]) > 0.65;
        }, eye);
      } finally {
        await viewer.keyboard.up('d');
      }
    };

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await openView(viewer, 'watch.source');
    const input = uiControl(viewer, 'monitor.connect.code');
    const initialMode = await mode.textContent();
    await input.press('f');
    assert.equal(await input.inputValue(), 'f');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    await input.clear();

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('spatial');
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => {
      const pose = window.monitorSound.placement();
      return pose && Math.hypot(...pose.source.map((value, i) => value - pose.eye[i])) > 3;
    });

    await openView(viewer, 'watch.display');
    const edit = uiControl(viewer, 'monitor.display.edit');
    await edit.click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    const beforeEdit = await pose();
    await canvas.focus();
    await viewer.keyboard.press('f');
    assert.equal(await uiControl(viewer, 'monitor.placement.mode').inputValue(), 'move');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    assert.ok(distance((await pose()).source, beforeEdit.source) < 0.02);
    await uiControl(viewer, 'monitor.placement.done').click();
    await requireView(viewer, 'watch.display');
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    for (const focusOrigin of ['keyboard', 'canvas']) {
      await edit.click();
      await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
      if (focusOrigin === 'canvas') await canvas.focus();
      else await uiControl(viewer, 'monitor.placement.mode').focus();
      await viewer.keyboard.press('Escape');
      await requireView(viewer, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false', 'Escape clears the actual placement mode');
      assert.equal(await edit.evaluate(node => node === document.activeElement), true, 'Escape restores the placement origin');
      assert.equal(await viewer.locator('.exploration-edit-bar').isVisible(), false);
      assert.equal(await workspace(viewer).isVisible(), true, 'One Escape returns to display without also closing the dialog');
    }
    for (const transition of ['another-purpose', 'close']) {
      await edit.click();
      await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
      await viewer.locator('[data-ui-entry]').click();
      await requireView(viewer, 'home');
      if (transition === 'another-purpose') {
        await uiControl(workspace(viewer), 'nav.preferences').click();
        await requireView(viewer, 'preferences.display');
      } else await closeWorkspace(viewer);
      assert.equal(await viewer.locator('.exploration-edit-bar').isVisible(), false);
      await openView(viewer, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false', 'Opening another purpose or closing clears placement');
    }
    await closeWorkspace(viewer);
    await canvas.focus();
    await pickup.waitFor();
    assert.equal(await viewer.evaluate(() => document.pointerLockElement), null);
    const initial = await pose();
    const initialPixels = await screenPixels(viewer);
    assert.ok(initialPixels.count > 2_000);

    await viewer.keyboard.press('f');
    await release.waitFor();
    await moveRight(await pose());
    const carried = await pose();
    const carriedPixels = await screenPixels(viewer, 'monitor-desktop-carried');
    assert.ok(distance(carried.source, initial.source) > 0.5, 'the spatial source travels with the player');
    assert.ok(carriedPixels.count > 2_000 && Math.abs(carriedPixels.x - initialPixels.x) < 24,
      'the rendered video stays in front of the moving player');

    await viewer.keyboard.press('f');
    await release.waitFor({ state: 'hidden' });
    const placed = await pose();
    assert.ok(distance(placed.source, carried.source) < 0.2, 'releasing keeps the carried world position');
    await moveRight(placed);
    const walked = await pose();
    const placedPixels = await screenPixels(viewer, 'monitor-desktop-placed');
    assert.ok(distance(walked.source, placed.source) < 0.02, 'the spatial source stays at the released position');
    assert.ok(placedPixels.count > 2_000 && placedPixels.x < carriedPixels.x - 32,
      'after release, walking shifts the stationary video across the view');
    assert.equal(await mode.textContent(), initialMode);

    // Reset to the wider default distance used by portrait canvases.
    await viewer.setViewportSize({ width: 540, height: 900 });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.reset').click();
    await closeWorkspace(viewer);
    await canvas.focus();
    await pickup.waitFor();
    const portrait = await pose();
    assert.ok(distance(portrait.source, portrait.eye) > 4.5);
    await viewer.keyboard.press('f');
    await release.waitFor();

    await requestXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.frames > 3 && window.xrFixture.xrDraws > 0);
    const immersive = await pose();
    await canvas.focus();
    await viewer.keyboard.press('f');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    assert.ok(distance((await pose()).source, immersive.source) < 0.02);
    await prepareSimulatedXRMenu(viewer);
    await exitXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.ends === 1);
    await canvas.focus();
    await pickup.waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('the audio toggle cancels and retries a pending start, and begins off after a new pairing', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    const audioStatus = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]');
    assert.equal(await audioToggle.isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'hold'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: '共有音声を開始しています。' }).waitFor();
    assert.equal(await audioToggle.isEnabled(), true);
    await audioStatus.filter({ hasText: '再試行してください' }).waitFor();
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.heldResumeInUserGesture), true);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);

    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'reject'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: '再試行してください' }).waitFor();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.rejectedResumeInUserGesture), true);

    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'hold'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: 'もう一度押すと取り消せます。' }).waitFor();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声の開始を取り消す');
    await audioToggle.press('Space');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    const resumedAt = await viewer.evaluate(async () => {
      await window.monitorSound.releaseMonitorResume();
      return window.monitorSound.read().find(context => context.hasStream).time;
    });
    await viewer.waitForFunction(resumedAt => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio.state === 'running' && audio.time > resumedAt + .15;
    }, resumedAt);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    const latePeak = await viewer.evaluate(() => window.monitorSound.read().find(context => context.hasStream).peak);
    assert.ok(latePeak < .0001, 'late context resume keeps the cancelled stream silent');

    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    const audible = () => window.monitorSound.read().some(context => context.hasStream && context.peak > .001 && context.state === 'running');
    await viewer.waitForFunction(audible);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await openView(viewer, 'watch.sound');
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().filter(context => context.hasStream).length), 1);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(audible);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('late native receiver audio attaches without restarting video and trusted recovery resumes the same context', { timeout }, async () => {
  const sender = await newPage(), viewer = await newPage();
  const evidence = { scope: 'Native WebRTC and final-destination Web Audio PCM; synthetic source and picker, no OS capture or physical hearing',
    stages: [], identities: {}, programmaticTrackEvents: null };
  const evidenceDirectory = join(process.cwd(), 'node_modules', '.cache', 'lumen-local-setup', 'vr-usability');
  async function observeStage(reason) {
    const observation = await viewer.evaluate(selector => {
      const video = document.querySelector(selector), stream = video?.srcObject;
      return {
        contexts: window.monitorSound.read().map(row => ({ state: row.state, hasStream: row.hasStream,
          rms: row.rms, peak: row.peak, sourceCount: row.streamSources })),
        audioTrackCount: stream?.getAudioTracks().length ?? 0,
        videoTrackCount: stream?.getVideoTracks().length ?? 0,
        peerCount: window.monitorPeers.length,
      };
    }, videoSelector);
    evidence.stages.push({ reason, ...observation });
  }
  function holdReceiverAudio() {
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      addEventListener(type, listener, options) {
        if (type !== 'track') return super.addEventListener(type, listener, options);
        return super.addEventListener(type, event => {
          if (event.track.kind === 'audio') window.releaseSharedAudioTrack = () => listener.call(this, event);
          else listener.call(this, event);
        }, options);
      }
    };
  }
  try {
    await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();(${observePeers.toString()})();` });
    await viewer.addInitScript({ content: `(${observePeers.toString()})();(${observeAudio.toString()})();(${holdReceiverAudio.toString()})();` });
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await viewer.waitForFunction(selector => {
      const video = document.querySelector(selector);
      return video?.srcObject && video.readyState >= 2 && !video.paused && window.releaseSharedAudioTrack;
    }, videoSelector);
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await audioToggle.click();
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声のトラックを待っています' }).waitFor();
    await observeStage('receiver-missing');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().filter(row => row.hasStream).length), 0,
      'context activation without a received audio track does not invent a media source');
    const media = await viewer.evaluateHandle(selector => {
      const video = document.querySelector(selector), stream = video.srcObject;
      window.programmaticTrackEvents = 0;
      stream.addEventListener('addtrack', () => { ++window.programmaticTrackEvents; });
      return { video, stream, peer: window.monitorPeers[0] };
    }, videoSelector);
    await viewer.evaluate(() => window.releaseSharedAudioTrack());
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await observeStage('ready-after-late-track');
    evidence.programmaticTrackEvents = await viewer.evaluate(() => window.programmaticTrackEvents);
    assert.equal(evidence.programmaticTrackEvents, 0,
      'the native AV container does not emit addtrack for the receiver script addition');
    evidence.identities.afterAttach = await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return { sameVideo: video === before.video, sameAVContainer: video.srcObject === before.stream, videoPlaying: !video.paused,
        samePeer: window.monitorPeers[0] === before.peer, peerConnected: before.peer.connectionState === 'connected',
        oneAudioTrack: video.srcObject.getAudioTracks().length === 1 };
    }, videoSelector);
    assert.ok(Object.values(evidence.identities.afterAttach).every(value => value === true));
    const audioOwner = await viewer.evaluateHandle(() => window.monitorSound.sourceReferences()[0]);
    await audioOwner.evaluate(async ({ context }) => { await context.suspend(); });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: 'ブラウザーの音声再生が停止' }).waitFor();
    await observeStage('context-suspended');
    assert.equal(await audioToggle.textContent(), '音声を再開');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await observeStage('ready-after-trusted-resume');
    evidence.identities.afterResume = await audioOwner.evaluate(before => {
      const current = window.monitorSound.sourceReferences()[0];
      return { sameContext: current.context === before.context, sameSource: current.source === before.source,
        sameAudioContainer: current.stream === before.stream };
    });
    assert.ok(Object.values(evidence.identities.afterResume).every(value => value === true),
      'recovery preserves the native source, context and track container');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().every(row => !row.hasStream || row.peak < .0001));
    await audioOwner.evaluate(async ({ context }) => { await context.suspend(); await context.resume(); });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await viewer.waitForFunction(() => window.monitorSound.read().every(row => !row.hasStream || row.peak < .0001));
    await observeStage('off-after-native-resume');
  } finally {
    try {
      await mkdir(evidenceDirectory, { recursive: true });
      await writeFile(join(evidenceDirectory, 'audio-late-receiver-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    } finally {
      await Promise.all([sender.context().close(), viewer.context().close()]);
    }
  }
});

// Eleven journey attempts retain one media identity through failures, history, desktop and XR.
// This aggregate workflow budget preserves the individual25s action bounds; it is not a latency criterion.
test('cooperative Coast construction preserves moving stereo XR and one live shared PCM source', { timeout: 180_000 }, async t => {
  const sender = await newPage(t), viewer = await newPage(t);
  viewer.setDefaultTimeout(25_000);
  const evidence = { scope: 'Synthetic capture over native RTC; actual stereo uniforms and final-destination PCM during cold Coast construction; no physical headset or hearing measurement',
    clockScope: 'Existing simulated XR callbacks while Window RAF is withheld; 250ms covers construction, preparation and first-world handoff, not FPS or physical comfort',
    bundles: [], observerErrors: [], errors: [] };
  sender.on('pageerror', () => evidence.errors.push('SENDER_PAGE_ERROR'));
  viewer.on('pageerror', () => evidence.errors.push('VIEWER_PAGE_ERROR'));
  function installConstructionObservation() {
    const probe = window.cooperativeAV = { phase: 'idle', rows: [], overflow: false, world: null,
      buildStart: null, buildEnd: null, firstCoastDraw: null, buildingCallbacks: 0, moving: false };
    const gl = WebGL2RenderingContext.prototype, bufferData = gl.bufferData;
    probe.bytes = 0;
    gl.bufferData = function (...args) {
      if (probe.moving && ArrayBuffer.isView(args[1])) probe.bytes += args[1].byteLength;
      return bufferData.apply(this, args);
    };
    probe.observeWorld = app => {
      probe.world = app.worldId;
      probe.beforeDraw = performance.now();
      const preparation = app.travelShaders;
      if (preparation) {
        // Numeric metadata only, immediately before the existing main render.
        // The callback's later preparation advance may finish after this snapshot.
        const scalars = value => Object.fromEntries(Object.entries(value ?? {})
          .filter(([, item]) => ['number', 'boolean', 'string'].includes(typeof item)));
        probe.preparation = { phase: 'before-main-render', shaderState: preparation.preparation?.state,
          shaderCoverage: scalars(preparation.preparation?.coverage), shaderTimings: scalars(preparation.preparation?.timings),
          textureState: preparation.textures?.state, textureCoverage: scalars(preparation.textures?.coverage),
          textureTimings: scalars(preparation.textures?.timings) };
      }
    };
    probe.observeBuild = async create => {
      probe.buildStart = performance.now(); probe.phase = 'building'; probe.moving = true;
      probe.holdWindow();
      try { return await create(); }
      finally { probe.buildEnd = performance.now(); probe.phase = 'built'; }
    };
    probe.start = () => {
      const fixture = window.xrFixture, session = fixture.session;
      const original = session.requestAnimationFrame;
      const windowRAF = window.requestAnimationFrame, windowCancel = window.cancelAnimationFrame;
      const queued = new Map(); let handle = -1;
      probe.window = { queued: 0, executed: 0, cancelled: 0, restored: false };
      probe.holdWindow = () => {
        window.requestAnimationFrame = callback => {
          const id = handle--;
          queued.set(id, time => { ++probe.window.executed; callback(time); });
          ++probe.window.queued; return id;
        };
        window.cancelAnimationFrame = id => {
          if (queued.delete(id)) ++probe.window.cancelled; else windowCancel.call(window, id);
        };
        window.requestAnimationFrame(() => {});
      };
      probe.restoreWindow = () => {
        if (probe.window.restored) return;
        probe.window.restored = true;
        window.requestAnimationFrame = windowRAF; window.cancelAnimationFrame = windowCancel;
        for (const callback of queued.values()) windowRAF.call(window, callback);
        queued.clear();
      };
      const head = { ...fixture.head };
      let lastPCM = -Infinity;
      const samples = new Float32Array(probe.source.context.probe.analyser.fftSize);
      probe.session = session; probe.inputSources = [...session.inputSources];
      probe.restore = () => { probe.restoreWindow(); probe.moving = false; session.requestAnimationFrame = original; Object.assign(fixture.head, head); };
      session.requestAnimationFrame = function (callback) {
        return original.call(this, (time, frame) => {
          if (probe.moving) {
            const seconds = (performance.now() - probe.buildStart) / 1000;
            // Supply only the synthetic fixture head; the application receives its normal XR pose.
            Object.assign(fixture.head, { x: head.x + Math.sin(seconds * 2) * .05,
              yaw: head.yaw + Math.sin(seconds * 1.7) * .18 });
          }
          const supplied = { x: fixture.head.x, y: fixture.head.y, z: fixture.head.z, yaw: fixture.head.yaw };
          const phase = probe.phase, draws = fixture.xrDraws;
          if (phase === 'building') ++probe.buildingCallbacks;
          const callbackStart = performance.now(), bytes = probe.bytes;
          callback(time, frame);
          const world = probe.world;
          // The fixture commits actual view-uniform observations after the callback returns.
          queueMicrotask(() => {
            if (!probe.moving || fixture.xrDraws === draws) return;
            const at = performance.now(), context = probe.source.context;
            if (world === 'coast' && probe.firstCoastDraw === null) probe.firstCoastDraw = at;
            let pcm = null;
            if (at - lastPCM >= 100) {
              lastPCM = at; context.probe.analyser.getFloatTimeDomainData(samples);
              let energy = 0;
              for (const sample of samples) energy += sample * sample;
              pcm = { rms: Math.sqrt(energy / samples.length), time: context.currentTime, running: context.state === 'running' };
            }
            const row = { at, callbackStart, bufferBytes: probe.bytes - bytes, beforeDraw: probe.beforeDraw, xrTime: time, phase, world, frame: fixture.frames,
              head: supplied, eyes: [0, 320].map(key => {
                const eye = fixture.eyePoses[key];
                return eye ? { x: eye.x, y: eye.y, z: eye.z, yaw: eye.yaw } : null;
              }), pcm, sameSession: fixture.session === session,
              sameInputs: session.inputSources.length === probe.inputSources.length
                && session.inputSources.every((source, i) => source === probe.inputSources[i]) };
            if (probe.rows.length < 4000) probe.rows.push(row); else probe.overflow = true;
          });
        });
      };
    };
  }
  async function save() {
    if (!screenshotDirectory || viewer.isClosed()) return;
    const observed = await viewer.evaluate(() => {
      const { rows, overflow, buildStart, buildEnd, firstCoastDraw, buildingCallbacks, window: windowClock } = window.cooperativeAV;
      return { rows, overflow, buildStart, buildEnd, firstCoastDraw, buildingCallbacks, windowClock,
        preparation: window.cooperativeAV.preparation ?? null };
    });
    await writeFile(join(screenshotDirectory, 'cooperative-coast-xr-av.json'), JSON.stringify({ ...evidence, observed }, null, 2) + '\n');
  }
  try {
    await Promise.all([sender.addInitScript(installSyntheticCapture), sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers), viewer.addInitScript(observeAudio),
      viewer.addInitScript(installSimulatedXR), viewer.addInitScript(installConstructionObservation)]);
    await viewer.route('**/assets/CoastApp-*.js', async route => {
      const response = await route.fetch(), source = await response.text();
      // Keep the case/world boundary but retain the build's original class and signal identifiers.
      const factory = /(case\s*['"]coast['"]\s*:\s*return\s*\{\s*id:\s*['"]coast['"]\s*,\s*world:\s*)await\s+([A-Za-z_$][\w$]*\.create\(\{\s*signal(?:\s*:\s*[A-Za-z_$][\w$]*)?\s*\}\))/g;
      const render = 'this.world.prepareRender?.(';
      const factoryCount = [...source.matchAll(factory)].length, renderCount = source.split(render).length - 1;
      if (factoryCount !== 1 || renderCount !== 1) {
        evidence.observerErrors.push('COOPERATIVE_OBSERVER_MARKER_MISMATCH');
        evidence.bundles.push({ originalSha256: createHash('sha256').update(source).digest('hex'), factoryCount, renderCount });
        // Complete the request even on diagnostic failure; never leave application boot waiting on a thrown route handler.
        await route.fulfill({ response });
        return;
      }
      const body = source.replace(factory, (_, prefix, expression) => `${prefix}await window.cooperativeAV.observeBuild(()=>${expression})`)
        .replace(render, 'window.cooperativeAV.observeWorld(this),' + render);
      evidence.bundles.push({ originalSha256: createHash('sha256').update(source).digest('hex'),
        observationSha256: createHash('sha256').update(body).digest('hex'), factoryCount, renderCount });
      await route.fulfill({ response, body });
    });
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href);
    try {
      await viewer.waitForFunction(() => window.cooperativeAV.world === 'residence', undefined, { polling: 25 });
      await viewer.locator('[data-ui-entry]').waitFor({ state: 'visible' });
    } finally {
      // Lazy application imports finish after navigation; also retain the explicit marker failure if readiness fails.
      assert.deepEqual(evidence.observerErrors, [], 'The actual built factory and render boundaries are each observed once');
      assert.equal(evidence.bundles.length, 1, 'One application bundle carries the read-only observer');
    }
    await requestPairing(sender, viewer); await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(() => {
      const prototype = window.AudioContext.prototype, original = prototype.createMediaStreamSource;
      prototype.createMediaStreamSource = function (...args) {
        const source = original.apply(this, args); window.cooperativeAV.source = source; return source;
      };
    });
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.target').selectOption('floating');
    await openView(viewer, 'watch.sound');
    await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('stereo');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await closeWorkspace(viewer); await requestXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    await prepareSimulatedXRMenu(viewer); await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.travel'); await selectXRTarget(viewer, 'nav.travel.world.coast');
    await viewer.evaluate(selector => {
      const probe = window.cooperativeAV, video = document.querySelector(selector);
      probe.media = { video, stream: video.srcObject, tracks: [...video.srcObject.getTracks()],
        peer: window.monitorPeers[0], source: probe.source, context: probe.source.context,
        videoTime: video.currentTime, audioTime: probe.source.context.currentTime };
      probe.start();
    }, videoSelector);
    const selected = selectXRTarget(viewer, 'travel.coast.inlet').then(() => null, error => error);
    await viewer.waitForFunction(() => new URL(location.href).searchParams.get('world') === 'coast'
      && new URL(location.href).searchParams.get('place') === 'inlet'
      && window.cooperativeAV.rows.filter(row => row.world === 'coast').length >= 8
      && window.cooperativeAV.rows.some(row => row.world === 'coast' && row.pcm?.running && row.pcm.rms > .001),
    undefined, { polling: 25, timeout: 25_000 });
    const result = await viewer.evaluate(selector => {
      const probe = window.cooperativeAV, { media } = probe, fixture = window.xrFixture;
      const video = document.querySelector(selector);
      return { rows: probe.rows, overflow: probe.overflow, buildStart: probe.buildStart, buildEnd: probe.buildEnd,
        firstCoastDraw: probe.firstCoastDraw, buildingCallbacks: probe.buildingCallbacks,
        requests: fixture.requests, ends: fixture.ends, windowClock: { ...probe.window },
        identities: { session: fixture.session === probe.session,
          peer: window.monitorPeers.length === 1 && window.monitorPeers[0] === media.peer && media.peer.connectionState === 'connected',
          stream: video === media.video && video.srcObject === media.stream,
          tracks: media.stream.getTracks().length === media.tracks.length
            && media.stream.getTracks().every(track => media.tracks.includes(track) && track.readyState === 'live'),
          source: probe.source === media.source && media.context.probe.sources.length === 1 && media.context.probe.sources[0] === media.source,
          context: probe.source.context === media.context && media.context.state === 'running' },
        videoAdvance: video.currentTime - media.videoTime, audioAdvance: media.context.currentTime - media.audioTime };
    }, videoSelector);
    await viewer.evaluate(() => window.cooperativeAV.restoreWindow());
    const selectionError = await selected;
    if (selectionError) throw selectionError;
    const building = result.rows.filter(row => row.phase === 'building');
    const boundaries = [result.buildStart, ...building.map(row => row.at), result.buildEnd];
    const gaps = boundaries.slice(1).map((at, i) => at - boundaries[i]);
    const sortedGaps = gaps.toSorted((a, b) => a - b);
    const untilCommit = result.rows.filter(row => row.at <= result.firstCoastDraw);
    const journeyBoundaries = [result.buildStart, ...untilCommit.map(row => row.at)];
    const journeyGaps = journeyBoundaries.slice(1).map((at, i) => at - journeyBoundaries[i]);
    const previousWorldDraw = untilCommit.findLast(row => row.world === 'residence');
    const firstDraw = untilCommit.at(-1);
    const handoff = previousWorldDraw && firstDraw?.world === 'coast' ? {
      firstDrawBufferBytes: firstDraw.bufferBytes,
      betweenCallbacksMs: firstDraw.callbackStart - previousWorldDraw.at,
      updateMs: firstDraw.beforeDraw - firstDraw.callbackStart,
      drawAndMirrorMs: firstDraw.at - firstDraw.beforeDraw,
    } : null;
    t.diagnostic(`XRFRAME ${JSON.stringify(handoff)}`);
    evidence.summary = { buildMs: result.buildEnd - result.buildStart, buildFrames: building.length,
      buildingCallbacks: result.buildingCallbacks,
      buildRenderGapsMs: gaps, maximumBuildRenderGapMs: Math.max(...gaps),
      p95BuildRenderGapMs: sortedGaps[Math.ceil(sortedGaps.length * .95) - 1],
      medianBuildRenderGapMs: (sortedGaps[Math.floor((sortedGaps.length - 1) / 2)] + sortedGaps[Math.ceil((sortedGaps.length - 1) / 2)]) / 2,
      firstNewWorldRenderAfterFactoryMs: result.firstCoastDraw - result.buildEnd,
      // Factory-to-first-world is loading duration; old-world frames may continue throughout it.
      journeyRenderGapsMs: journeyGaps, maximumJourneyRenderGapMs: Math.max(...journeyGaps),
      handoff, handoffRenderGapMs: previousWorldDraw ? result.firstCoastDraw - previousWorldDraw.at : null,
      identities: result.identities, videoAdvance: result.videoAdvance, audioAdvance: result.audioAdvance, windowClock: result.windowClock };
    await save();
    assert.equal(result.overflow, false);
    assert.ok(building.length >= 8, 'The actual factory advances through multiple rendered XR callbacks');
    assert.ok(gaps.every(gap => gap >= 0 && gap <= 250), 'Construction has no gross render stall above 250ms, including its first and last boundaries');
    assert.ok(journeyGaps.every(gap => gap >= 0 && gap <= 250), 'Preparation and handoff also preserve actual old/new render callbacks within the same gross-stall bound');
    assert.equal(result.windowClock.restored, false, 'Coast commits before restoring the Window frame clock');
    assert.ok(result.windowClock.queued >= 1, 'The controlled Window callback remains queued while XR progresses');
    assert.equal(result.windowClock.executed, 0);
    assert.ok(building.every(row => row.world === 'residence' && row.sameSession && row.sameInputs),
      'The original world, XR session and input sources remain active throughout construction');
    assert.ok(building.every(row => row.eyes.every(eye => eye && Object.values(eye).every(Number.isFinite))
      && Math.abs(Math.hypot(row.eyes[0].x - row.eyes[1].x, row.eyes[0].z - row.eyes[1].z) - .064) < .002),
    'Both actual eye uniforms remain finite with the tracked stereo separation');
    const first = building[0];
    assert.ok(Math.max(...building.map(row => Math.abs(row.head.yaw - first.head.yaw))) > .05,
      'The construction observation includes changing supplied head poses');
    const originYaw = first.eyes[0].yaw - first.head.yaw;
    const midpoint = row => [(row.eyes[0].x + row.eyes[1].x) / 2,
      (row.eyes[0].z + row.eyes[1].z) / 2];
    const initialCentre = midpoint(first);
    for (const row of building) {
      for (const [i, eye] of row.eyes.entries()) assert.ok(Math.abs((eye.yaw - first.eyes[i].yaw)
        - (row.head.yaw - first.head.yaw)) < .003, 'Each eye follows the actual changing head yaw');
      const dx = row.head.x - first.head.x, dz = row.head.z - first.head.z, centre = midpoint(row);
      assert.ok(Math.hypot(centre[0] - initialCentre[0] - (Math.cos(originYaw) * dx + Math.sin(originYaw) * dz),
        centre[1] - initialCentre[1] - (-Math.sin(originYaw) * dx + Math.cos(originYaw) * dz)) < .003,
      'The stereo midpoint follows the supplied head translation through the unchanged old-world rig');
    }
    assert.ok(handoff && Object.values(handoff).every(value => Number.isFinite(value) && value >= 0));
    assert.ok(building.filter(row => row.pcm).length >= 3);
    assert.ok(untilCommit.every(row => row.sameSession && row.sameInputs && row.eyes.every(eye =>
      eye && Object.values(eye).every(Number.isFinite))
      && Math.abs(Math.hypot(row.eyes[0].x - row.eyes[1].x, row.eyes[0].z - row.eyes[1].z) - .064) < .002),
    'Stereo rendering continues through resource preparation and the first new frame');
    const pcm = untilCommit.filter(row => row.pcm).map(row => row.pcm);
    assert.ok(pcm.length >= 3 && pcm.every(row => row.running && row.rms > .001)
      && pcm.at(-1).time > pcm[0].time + .1, 'The same final-destination PCM remains nonzero and its audio clock advances through handoff');
    assert.ok(Object.values(result.identities).every(Boolean), 'Commit preserves the live session, peer, stream, tracks, source and context');
    assert.equal(result.requests, 1); assert.equal(result.ends, 0);
    assert.ok(result.videoAdvance > .1 && result.audioAdvance > .1);
    assert.deepEqual(evidence.errors, []);
  } finally {
    await save().catch(() => {});
    if (!viewer.isClosed()) await viewer.evaluate(() => window.cooperativeAV?.restore?.()).catch(() => {});
    await viewer.close(); await sender.close();
  }
});

test('residence and cinema transfer one live WebRTC stream to a floating monitor in each destination', { timeout: 180_000 }, async t => {
  const sender = await newPage(t);
  const viewer = await newPage(t);
  viewer.setDefaultTimeout(25_000);
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
      viewer.addInitScript(installSimulatedXR),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href);
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    const active = await screenPixels(viewer, 'residence-television');
    assert.ok(active.width > viewport.width * .4 && active.width < viewport.width * .55,
      'the shared video fills the enlarged television from the theater travel position');
    assert.ok(Math.abs(active.width / active.height - 16 / 9) < .15);
    const video = viewer.locator(videoSelector);
    await video.evaluate(element => { window.originalMonitorStream = element.srcObject; });

    await viewer.evaluate(() => {
      const prototype = window.AudioContext.prototype;
      const createSource = prototype.createMediaStreamSource;
      prototype.createMediaStreamSource = function (...args) {
        const source = createSource.apply(this, args);
        window.monitorTravelAudioSource = source;
        return source;
      };
    });
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await openView(viewer, 'watch.sound');
    await mode.selectOption('television');
    await viewer.waitForFunction(() => {
      const contexts = window.monitorSound.read().filter(context => context.hasStream);
      const audio = contexts[0];
      const video = document.querySelector('[data-monitor-video]');
      return contexts.length === 1 && audio.streamSources === 1 && audio.state === 'running'
        && video.srcObject === window.originalMonitorStream && audio.master > 0
        && audio.spatial > .98 && audio.peak > .001 && !audio.routesTruncated
        && audio.spatialRoutes.some(({ pose: source, contributing }) => contributing
          && Math.abs(source[0] - 19.99) < .02 && Math.abs(source[2] + 6.49) < .02 && source[3] === 'HRTF');
    });

    await openView(viewer, 'watch.sound');

    await mode.selectOption('surround');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.surround > .98 && audio.stereo < .02 && audio.spatial < .02 && audio.peak > .001;
    });
    const routes = await viewer.evaluate(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return { channels: audio.surroundRouteChannels, truncated: audio.routesTruncated };
    });
    assert.equal(routes.truncated, false);
    const speakers = routes.channels.map(channel => channel.filter(route => route.contributing).map(route => route.pose));
    assert.equal(speakers.length, 6);
    assert.ok(speakers.every(channel => channel.length >= 1), 'each speaker channel has a contributing spatial route');
    assert.ok(speakers.every(channel => channel.every(source => source[3] === 'HRTF')));
    assert.ok(speakers.slice(0, 4).every(channel => channel.some(source => source[2] < -6)));
    assert.ok(speakers.slice(4).every(channel => channel.some(source => source[2] > -2)));

    await closeWorkspace(viewer);
    await assertWorldLightingKeepsPlayback(viewer);
    await closeWorkspace(viewer);

    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await openView(viewer, 'watch.display');
    await target.selectOption('floating');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'surround');
    const floating = await screenPixels(viewer);
    assert.ok(floating.count > 2_000 && Math.abs(floating.y - active.y) > 12,
      'the same video is visible at the floating monitor position');
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    assert.ok(Math.abs((await screenPixels(viewer)).width - active.width) <= 4);
    assert.equal(await video.evaluate(element => element.srcObject === window.originalMonitorStream), true);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);

    await openView(viewer, 'watch.sound');

    await mode.selectOption('stereo');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.stereo > .98 && audio.spatial < .02 && audio.surround < .02 && audio.peak > .001;
    });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await openView(viewer, 'watch.sound');
    await mode.selectOption('surround');
    await setSliderValue(viewer, '全体音量', 125);
    await uiControl(viewer, 'monitor.audio.volume').evaluate(input => {
      input.value = '50';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await viewer.evaluate(selector => {
      const video = document.querySelector(selector);
      const audioSource = window.monitorTravelAudioSource;
      window.sharedMonitor = {
        video, peer: window.monitorPeers[0], canvas: document.querySelector('.coast-view'),
        stream: video.srcObject, tracks: video.srcObject.getTracks(),
        audioSource, audioContext: audioSource.context,
      };
    }, videoSelector);

    let inXR = false;
    async function selectDestination(label) {
      const destinations = { '中央展望デッキ': ['overlook', 'main-deck'], '中段中央（R09）': ['cinema', 'center'], '入り江の浜': ['coast', 'inlet'] };
      const [world, place] = destinations[label];
      if (inXR) {
        await prepareSimulatedXRMenu(viewer);
        await openXRHome(viewer);
        await selectXRTarget(viewer, 'nav.travel');
        await selectXRTarget(viewer, `nav.travel.world.${world}`);
        await selectXRTarget(viewer, `travel.${world}.${place}`);
      } else {
        const shell = await openPurpose(viewer, 'travel');
        await uiControl(shell, `nav.travel.world.${world}`).click();
        const destination = uiControl(shell, `travel.${world}.${place}`);
        assert.ok((await destination.textContent()).includes(label));
        try { await destination.click(); }
        catch (error) { await recordTravelFailure(viewer, { world, place }); throw error; }
      }
    }

    async function travelTo(label, world, place) {
      await selectDestination(label);
      await waitForArrival(world, place);
    }

    async function waitForArrival(world, place) {
      await viewer.waitForURL(address => address.searchParams.get('world') === world
        && address.searchParams.get('place') === place && address.searchParams.get('time') === 'day');
      const title = { cinema: '映画館シアター（大）', coast: '入り江と山道', residence: '都心の70階住戸' };
      await viewer.locator('.exploration-world').filter({ hasText: title[world] }).waitFor({ state: 'attached' });
      await viewer.waitForFunction(() => document.activeElement === document.querySelector('.coast-view'));
      assert.equal(await viewer.locator('.coast-view').count(), 1);
      if (!inXR) await openView(viewer, 'watch.display');
    }

    async function assertLiveMedia(beforeTravel, muted = false) {
      assert.equal(await viewer.evaluate(selector => {
        const { video, peer, canvas, stream, tracks, audioSource, audioContext } = window.sharedMonitor;
        return video === document.querySelector(selector) && video.srcObject === stream
          && canvas === document.querySelector('.coast-view') && window.monitorPeers.length === 1
          && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && stream.getTracks().length === tracks.length
          && stream.getTracks().every(track => tracks.includes(track) && track.readyState === 'live')
          && window.monitorTravelAudioSource === audioSource && audioSource.context === audioContext
          && audioContext.state === 'running' && audioContext.probe.sources.length === 1
          && audioContext.probe.sources[0] === audioSource;
      }, videoSelector), true, 'the receiver, tracks, media element, canvas, audio source and context are preserved');
      await viewer.waitForFunction(({ selector, beforeTravel, muted }) => {
        const video = document.querySelector(selector);
        const audio = window.monitorSound.read().filter(context => context.hasStream);
        return video.currentTime > beforeTravel + .1 && audio.length === 1 && audio[0].streamSources === 1
          && audio[0].state === 'running' && (muted ? audio[0].peak < .0001 : audio[0].peak > .001);
      }, { selector: videoSelector, beforeTravel, muted });
    }

    async function assertFloatingSound() {
      await viewer.waitForFunction(() => {
        const audio = window.monitorSound.read().find(context => context.hasStream);
        const routes = audio?.spatialRoutes.filter(route => route.contributing) ?? [];
        return audio?.spatial > .98 && audio.stereo < .02 && audio.surround < .02 && audio.peak > .001
          && audio.master > 0 && !audio.routesTruncated
          && routes.length === 2 && routes.every(route => route.pose[3] === 'HRTF'
            && route.pose.slice(0, 3).every(Number.isFinite))
          && Math.hypot(...routes[0].pose.slice(0, 3).map((value, axis) => value - routes[1].pose[axis])) > .25;
      });
      try {
        await viewer.evaluate(() => {
          const { audioSource, audioContext } = window.sharedMonitor;
          const edges = node => audioContext.probe.edges.get(node) ?? [];
          const layout = edges(audioSource).map(edge => edge.node).find(node => node instanceof GainNode
            && node.channelCount === 2 && node.channelCountMode === 'explicit'
            && edges(node).some(edge => edge.node instanceof ChannelSplitterNode));
          const splitter = edges(layout).find(edge => edge.node instanceof ChannelSplitterNode)?.node;
          const feeds = [0, 1].map(channel => edges(splitter).find(edge => edge.output === channel)?.node);
          if (feeds.some(feed => !(feed instanceof GainNode)) || feeds[0] === feeds[1]) {
            throw new Error('Floating audio must retain separate splitter outputs for L and R');
          }
          window.sharedMonitor.edgeTaps = [];
          for (const feed of feeds) {
            const analyser = audioContext.createAnalyser();
            window.sharedMonitor.edgeTaps.push({ feed, analyser });
            feed.connect(analyser);
          }
        });
        await viewer.waitForFunction(() => {
          const taps = window.sharedMonitor.edgeTaps;
          return taps.length === 2 && taps.every(({ analyser }) => {
            const samples = new Float32Array(analyser.fftSize);
            analyser.getFloatTimeDomainData(samples);
            return samples.every(Number.isFinite) && samples.some(sample => Math.abs(sample) > .001);
          });
        });
      } finally {
        await viewer.evaluate(() => {
          const { audioContext, edgeTaps = [] } = window.sharedMonitor;
          for (const { feed, analyser } of edgeTaps) {
            if ((audioContext.probe.edges.get(feed) ?? []).some(edge => edge.node === analyser)) {
              feed.disconnect(analyser);
            }
            analyser.disconnect();
          }
          window.sharedMonitor.edgeTaps = [];
        });
      }
    }

    async function assertPlaybackContinues(beforeTravel, muted = false) {
      await assertLiveMedia(beforeTravel, muted);
      if (!muted) await assertFloatingSound();
      await openView(viewer, 'watch.sound');
      assert.equal(await uiControl(viewer, 'monitor.audio.volume').inputValue(), '50');
      assert.equal(await viewer.getByRole('slider', { name: '全体音量', exact: true }).inputValue(), '125');
      await openView(viewer, 'watch.display');
      assert.equal(await uiControl(viewer, 'monitor.display.visibility').getAttribute('aria-pressed'), 'true');
      await openView(viewer, 'watch.display');
      assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
      assert.ok((await screenPixels(viewer)).count > 2_000, 'shared video is drawn at the new viewpoint');
      await closeWorkspace(viewer);
    }

    const beforeFailure = viewer.url();
    const terrain = '**/coast-overlook/overlook-elevation.bin';
    const failedTravel = [];
    async function observeFailedTravel(stage, trigger, name) {
      const attempt = { name, stage, phase: 'setup', task: null, global: null };
      failedTravel.push(attempt);
      const release = Promise.withResolvers();
      let focusedHandle, controlHandle;
      const handler = async route => {
        await release.promise;
        await route.fulfill({ contentType: 'application/octet-stream', body: 'invalid terrain' });
      };
      await viewer.route(terrain, handler, { times: 1 });
      const requested = viewer.waitForRequest(request => new URL(request.url()).pathname.endsWith('/coast-overlook/overlook-elevation.bin'), { timeout: 15_000 });
      requested.catch(() => {}); // The original promise is awaited below; setup failure still releases the intercepted request.
      try {
        await trigger();
        await requested;
        attempt.phase = 'request-intercepted';
        await openPurpose(viewer, 'travel');
        if (stage === 'places') await uiControl(viewer, 'nav.travel.world.overlook').click();
        await workspace(viewer).locator(`[data-ui-travel-stage="${stage}"]`).waitFor();
        const loading = workspace(viewer).locator('[data-ui-status]').filter({ hasText: '読み込んでいます' });
        await loading.waitFor({ state: 'visible' });
        const retainedId = stage === 'worlds' ? 'nav.travel.world.overlook' : 'travel.overlook.main-deck';
        focusedHandle = await viewer.evaluateHandle(() => document.activeElement);
        controlHandle = await uiControl(viewer, retainedId).elementHandle();
        attempt.loading = await loading.evaluate(node => ({ visible: Boolean(node.getClientRects().length), text: node.textContent }));
        attempt.focusBefore = await focusedHandle.evaluate(node => ({ connected: node.isConnected, tag: node.tagName,
          control: node.getAttribute('data-ui-control'), active: node === document.activeElement }));
        attempt.phase = 'task-opened-before-response';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-loading.png`) });
        }
        assert.ok(attempt.loading.visible && attempt.focusBefore.connected && attempt.focusBefore.active);
        assert.ok(controlHandle, 'the existing task control is retained before releasing the response');
        release.resolve();
        const status = workspace(viewer).locator('[data-ui-status]').filter({ hasText: '読み込めませんでした' });
        await status.waitFor();
        const task = attempt.task = await status.evaluate(node => ({ text: node.textContent, role: node.getAttribute('role'),
          live: node.getAttribute('aria-live'), atomic: node.getAttribute('aria-atomic'), stage: node.closest('[data-ui-travel-stage]').dataset.uiTravelStage }));
        attempt.stability = await viewer.evaluate(({ focused, control, id }) => ({
          focusConnected: focused.isConnected, sameFocus: document.activeElement === focused,
          controlConnected: control.isConnected, sameControl: document.querySelector(`[data-ui-control="${id}"]`) === control,
        }), { focused: focusedHandle, control: controlHandle, id: retainedId });
        attempt.phase = 'task-error-visible';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-task.png`) });
        }
        assert.deepEqual(attempt.stability, { focusConnected: true, sameFocus: true, controlConnected: true, sameControl: true },
          'the later task-status update preserves actual focus and the same existing control without interaction');
        assert.equal(task.role, 'status');
        assert.equal(task.live, 'polite');
        assert.equal(task.atomic, 'true');
        assert.equal(task.stage, stage, 'the later failure is visible inside the still-open travel task');
        await closeWorkspace(viewer);
        const toast = viewer.locator('.exploration-travel-status');
        await toast.waitFor({ state: 'visible' });
        const global = attempt.global = await toast.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return { text: node.textContent, role: node.getAttribute('role'), explicitLive: node.getAttribute('aria-live'),
            inert: Boolean(node.closest('[inert]')), rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
            viewport: [innerWidth, innerHeight] };
        });
        const location = await viewer.evaluate(() => ({ world: new URL(location.href).searchParams.get('world'),
          place: new URL(location.href).searchParams.get('place') }));
        attempt.location = location;
        attempt.phase = 'closed-scene-error-visible';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-global.png`) });
        }
        assert.match(global.text, /読み込めませんでした/);
        assert.equal(global.role, 'status', 'the closed-scene toast has the implicit polite status role');
        assert.equal(global.inert, false);
        assert.ok(global.rect.left >= 0 && global.rect.right <= global.viewport[0]
          && global.rect.top >= 0 && global.rect.bottom <= global.viewport[1]);
      } finally {
        release.resolve();
        await Promise.all([focusedHandle?.dispose(), controlHandle?.dispose()]);
        // Preserve the last reached stage even if a later feedback assertion or wait fails.
        attempt.final = await viewer.evaluate(() => {
          const status = document.querySelector('[data-ui-status]'), toast = document.querySelector('.exploration-travel-status');
          const video = document.querySelector('[data-monitor-video]'), saved = window.sharedMonitor;
          return { stage: document.querySelector('[data-ui-travel-stage]')?.getAttribute('data-ui-travel-stage'),
            taskVisible: Boolean(status?.getClientRects().length), taskError: status?.textContent.includes('読み込めませんでした') ?? false,
            toastVisible: Boolean(toast?.getClientRects().length), toastError: toast?.textContent.includes('読み込めませんでした') ?? false,
            sameMedia: Boolean(saved && video === saved.video && video.srcObject === saved.stream
              && saved.tracks.every(track => video.srcObject.getTracks().includes(track) && track.readyState === 'live')
              && window.monitorPeers[0] === saved.peer && saved.peer.connectionState === 'connected'),
            videoTime: video?.currentTime ?? null, audioPeak: window.monitorSound.read().find(row => row.hasStream)?.peak ?? null };
        }).catch(() => null);
        if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
        await viewer.unroute(terrain, handler);
      }
    }
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.target').selectOption('floating');
    assert.equal(await uiControl(viewer, 'monitor.display.target').inputValue(), 'floating');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
    await uiControl(viewer, 'monitor.display.edit').click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await observeFailedTravel('worlds', () => selectDestination('中央展望デッキ'), 'destination');
    assert.equal(viewer.url(), beforeFailure, 'failed target loading leaves the active world URL in place');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').getAttribute('aria-pressed'), 'false', 'Even a failed destination leaves placement safely ended');
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === window.sharedMonitor.stream
      && window.sharedMonitor.peer.connectionState === 'connected', videoSelector);

    const requestedTerrain = Promise.withResolvers();
    const resumeTerrain = Promise.withResolvers();
    await viewer.route(terrain, async route => {
      requestedTerrain.resolve();
      await resumeTerrain.promise;
      await route.continue();
    }, { times: 1 });
    await selectDestination('中央展望デッキ');
    await requestedTerrain.promise;
    let beforeTravel = await video.evaluate(element => element.currentTime);
    try {
      await travelTo('中段中央（R09）', 'cinema', 'center');
    } finally {
      resumeTerrain.resolve();
    }
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'spatial');
    await assertPlaybackContinues(beforeTravel);
    assert.equal(await viewer.locator('.exploration-travel-status').textContent().then(text => text.includes('読み込めませんでした')), false, 'successful retry clears the previous travel error');

    const cinemaUrl = viewer.url();
    await observeFailedTravel('places', () => viewer.evaluate(() => history.back()), 'back');
    await viewer.waitForURL(cinemaUrl);
    await viewer.evaluate(() => history.back());
    await waitForArrival('residence', 'living-theater');
    assert.equal(viewer.url(), beforeFailure, 'a failed Back preserves the destination for retry');
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await viewer.evaluate(() => history.forward());
    await waitForArrival('cinema', 'center');
    assert.equal(viewer.url(), cinemaUrl);

    // Assign the transferred stream to the cinema screen and leave with that room's audio path active.
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await openView(viewer, 'watch.sound');
    await mode.selectOption('cinema');
    assert.ok((await screenPixels(viewer)).count > 8_000);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    beforeTravel = await video.evaluate(element => element.currentTime);
    await travelTo('入り江の浜', 'coast', 'inlet');
    await openView(viewer, 'watch.display');
    assert.deepEqual(await uiControl(viewer, 'monitor.display.target').locator('option').evaluateAll(nodes => nodes.map(node => node.value)), ['floating'],
      'A destination without a fixed screen exposes only its supported floating target');
    assert.equal(await target.inputValue(), 'floating', 'The prior world screen cannot remain selected');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'spatial');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await assertPlaybackContinues(beforeTravel, true);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await assertFloatingSound();
    await setSliderValue(viewer, '全体音量', 0);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);
    await setSliderValue(viewer, '全体音量', 125);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak > .001);

    beforeTravel = await video.evaluate(element => element.currentTime);
    await viewer.evaluate(() => history.back());
    await waitForArrival('cinema', 'center');
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await assertPlaybackContinues(beforeTravel);

    beforeTravel = await video.evaluate(element => element.currentTime);
    await viewer.evaluate(() => history.forward());
    await waitForArrival('coast', 'inlet');
    await assertPlaybackContinues(beforeTravel);

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.edit').click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await requestXR(viewer);
    inXR = true;
    await viewer.waitForFunction(() => window.xrFixture.xrDraws > 10);
    const xrInput = input => viewer.evaluate(value => window.xrFixture.mutate(value), input);
    beforeTravel = await video.evaluate(element => element.currentTime);
    await xrInput({ side: 'left', axes: [0, -1], frames: 6 });
    await xrInput({ side: 'left', axes: [0, 0] });
    await assertLiveMedia(beforeTravel);

    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.sound');

    beforeTravel = await video.evaluate(element => element.currentTime);
    await selectXRTarget(viewer, 'monitor.audio.toggle');
    await viewer.waitForFunction(() => document.querySelector('[data-ui-control="monitor.audio.toggle"]')?.getAttribute('aria-pressed') === 'false');
    await assertLiveMedia(beforeTravel, true);
    beforeTravel = await video.evaluate(element => element.currentTime);
    await selectXRTarget(viewer, 'monitor.audio.toggle');
    await viewer.waitForFunction(() => document.querySelector('[data-ui-control="monitor.audio.toggle"]')?.getAttribute('aria-pressed') === 'true');
    await assertLiveMedia(beforeTravel);
    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.display');
    await selectXRTarget(viewer, 'monitor.display.edit');
    await viewer.waitForFunction(() => window.xrFixture.ui.viewId === 'watch.placement');
    await selectXRTarget(viewer, 'ui.back');
    await viewer.waitForFunction(() => window.xrFixture.ui.viewId === 'watch.display');
    assert.equal(await viewer.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'monitor.display.edit')?.selected), false,
      'Immersive Back clears the same controller placement mode');
    await selectXRTarget(viewer, 'ui.close');

    beforeTravel = await video.evaluate(element => element.currentTime);
    await travelTo('中段中央（R09）', 'cinema', 'center');
    const firstXRDraws = await viewer.evaluate(() => window.xrFixture.xrDraws);
    await viewer.waitForFunction(before => window.xrFixture.xrDraws > before + 10, firstXRDraws);
    assert.deepEqual(await viewer.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 1, ends: 0, strayDraws: 0 });
    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.display');
    await selectXRTarget(viewer, 'monitor.display.target');
    assert.equal(await viewer.evaluate(() => window.xrFixture.ui.targets.some(target => target.id === 'monitor.display.target:floating' && target.selected)), true);
    await assertLiveMedia(beforeTravel);
    const oldDesktopDraws = await viewer.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(viewer);
    await exitXR(viewer);
    inXR = false;
    await viewer.waitForFunction(before => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > before,
      oldDesktopDraws);
    await assertPlaybackContinues(beforeTravel);

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await viewer.waitForFunction(() => window.sharedMonitor.peer.connectionState === 'closed'
      && window.sharedMonitor.tracks.every(track => track.readyState === 'ended')
      && window.monitorSound.read().some(context => context.hasStream && context.state === 'closed'));

    await viewer.evaluate(() => history.back());
    await waitForArrival('coast', 'inlet');
    assert.equal(await video.evaluate(element => element.srcObject), null);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

function observeCinemaLighting() {
  const gl = WebGL2RenderingContext.prototype;
  const locate = gl.getUniformLocation;
  const setVector = gl.uniform3f;
  const setFloat = gl.uniform1f;
  const lampLocations = new WeakSet();
  const projectionLocations = new WeakSet();
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location && name === 'cinemaLamps') lampLocations.add(location);
    if (location && name === 'cinemaLive') projectionLocations.add(location);
    return location;
  };
  gl.uniform3f = function (location, arrival, service, emergency) {
    if (lampLocations.has(location)) window.cinemaArrivalLamp = arrival;
    setVector.call(this, location, arrival, service, emergency);
  };
  gl.uniform1f = function (location, value) {
    if (projectionLocations.has(location)) window.cinemaProjectionLive = value;
    setFloat.call(this, location, value);
  };
}

async function sampleCinemaCarpet(sender, viewer, frame) {
  await sender.evaluate(value => { window.captureFixture.cinemaFrame = value; }, frame);
  await viewer.waitForFunction(({ selector, frame }) => {
    const video = document.querySelector(selector);
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(video, 0, 0, 2, 1);
    const colors = context.getImageData(0, 0, 2, 1).data;
    const red = [colors[0], colors[4]];
    if (frame === 'black') return red.every(value => value < 8);
    const warm = frame === 'warm-left' ? 0 : 1;
    return red[warm] > 175 && red[1 - warm] < 100;
  }, { selector: videoSelector, frame });
  // Wait past one 15 Hz light sample and its 33 ms interpolation window.
  await viewer.waitForTimeout(140);
  return measureCinemaCarpet(viewer);
}

async function measureCinemaCarpet(viewer, file) {
  const restoreView = await workspace(viewer).isVisible() ? await currentView(viewer) : undefined;
  const media = await viewer.evaluateHandle(selector => {
    const video = document.querySelector(selector);
    return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peers: window.monitorPeers.slice(), time: video.currentTime };
  }, videoSelector);
  try {
    if (restoreView) await closeWorkspace(viewer);
    const path = screenshotDirectory && file ? join(screenshotDirectory, `${file}.png`) : undefined;
    const screenshot = await viewer.screenshot({ path, style: '.coast-ui { visibility: hidden !important }' });
    assert.equal(await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return video === before.video && video.srcObject === before.stream && !video.paused && video.currentTime >= before.time
        && window.monitorPeers.length === before.peers.length
        && before.peers.every((peer, index) => window.monitorPeers[index] === peer && peer.connectionState === 'connected')
        && before.tracks.length === before.stream.getTracks().length
        && before.tracks.every(track => before.stream.getTracks().includes(track) && track.readyState === 'live');
    }, videoSelector), true, 'Closing the task for carpet sampling preserves its video, peer, stream and live tracks');
    return await viewer.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      // The two carpet patches are between the bottom of the screen and the first seat row.
      return [-1, 1].map(side => {
        const x = Math.round(canvas.width / 2 + canvas.height * (0.22 * side - 0.04));
        const y = Math.round(canvas.height * 0.771);
        const { data } = context.getImageData(x, y, Math.round(canvas.height * 0.08), Math.round(canvas.height * 0.026));
        const rgb = [0, 0, 0];
        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < rgb.length; channel++) rgb[channel] += data[index + channel];
        }
        return rgb.map(sum => sum / (data.length / 4));
      });
    }, screenshot.toString('base64'));
  } finally {
    const connected = await media.evaluate(before => Boolean(before.stream));
    await media.dispose();
    if (restoreView) await restoreMonitorTask(viewer, restoreView, connected);
  }
}

test('cinema projects one native WebRTC stream and pauses its own output during an emergency check', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  viewer.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
      viewer.addInitScript(observeCinemaLighting),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=cinema', url).href);
    await openView(viewer, 'watch.screening');
    const panel = workspace(viewer);
    await uiControl(panel, 'cinema.mode').selectOption('screening');
    await button(panel, '閉じる').click();
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'world-screen');
    assert.equal(await target.locator('option:checked').textContent(), '映画館のスクリーン');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'cinema');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    const picture = await screenPixels(viewer, 'cinema-shared');
    assert.ok(picture.count > 8_000, 'the source is visible on the cinema screen');
    assert.ok(Math.abs(picture.width / picture.height - 16 / 9) < .25, 'video retains its aspect');

    const audible = () => window.monitorSound.read().find(context => context.hasStream)?.peak > .001;
    const silent = () => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001;
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(audible);
    await openView(viewer, 'watch.sound');
    await mode.selectOption('stereo');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.stereo > .98 && audio.peak > .001;
    });
    await openView(viewer, 'watch.sound');
    await mode.selectOption('cinema');

    await viewer.waitForFunction(() => window.cinemaArrivalLamp === 0);
    const warmLeft = await sampleCinemaCarpet(sender, viewer, 'warm-left');
    const warmRight = await sampleCinemaCarpet(sender, viewer, 'warm-right');

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
    const hidden = await measureCinemaCarpet(viewer, 'cinema-hidden-after-warm-frame');
    assert.ok(hidden.flat().every(channel => channel < 1), 'hiding the monitor clears the prior reflection');
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 1);
    const resumed = await measureCinemaCarpet(viewer, 'cinema-restored-warm-frame');
    assert.ok(resumed[1][0] - resumed[1][2] > hidden[1][0] - hidden[1][2] + 4,
      'showing the same stream restores its reflected color');

    const black = await sampleCinemaCarpet(sender, viewer, 'black');
    for (const side of [0, 1]) {
      const warm = side === 0 ? warmLeft[side] : warmRight[side];
      const cool = side === 0 ? warmRight[side] : warmLeft[side];
      assert.ok(warm[0] - warm[2] > cool[0] - cool[2] + 4, 'the reflected warm color moves across the carpet');
      assert.ok(black[side][0] + 6 < warm[0] && black[side][0] < 4, 'a black frame removes that reflected color');
    }
    await sender.evaluate(() => { window.captureFixture.cinemaFrame = null; });
    await openView(viewer, 'watch.screening');
    await uiControl(panel, 'cinema.mode').selectOption('emergency');
    await button(panel, '閉じる').click();
    await viewer.waitForFunction(silent);
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    await openView(viewer, 'watch.screening');
    await uiControl(panel, 'cinema.mode').selectOption('screening');
    await button(panel, '閉じる').click();
    await viewer.waitForFunction(audible);
    assert.ok((await screenPixels(viewer)).count > 8_000);
    await assertWorldLightingKeepsPlayback(viewer);

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await closeWorkspace(viewer);
    await sender.evaluate(() => { window.captureFixture.mode = 'video-only'; });
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const silentPicture = await screenPixels(viewer, 'cinema-silent-portrait');
    assert.ok(silentPicture.count > 2_000);
    assert.ok(Math.abs(silentPicture.width / silentPicture.height - 9 / 16) < .12);
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声を取得できていません' }).waitFor();
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('picker denial, rejected pairing, video-only restart and viewer disconnect release capture', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { window.captureFixture.mode = 'denied'; });
    await button(sender, '共有する画面を選ぶ').click();
    const senderStatus = sender.locator('[data-monitor-sender]').getByRole('status');
    await senderStatus.filter({ hasText: /キャンセル|許可されません/ }).waitFor();
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);

    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await sender.evaluate(() => { window.captureFixture.mode = 'audio-video'; });
    await requestPairing(sender, viewer);
    await button(sender, '接続を拒否して終了').click();
    await openView(viewer, 'watch.source');
    const viewerStatus = viewer.locator('[data-ui-status]');
    await viewerStatus.filter({ hasText: /拒否|終了|切断/ }).waitFor();
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.length), 0);

    await sender.evaluate(() => { window.captureFixture.mode = 'video-only'; });
    await requestPairing(sender, viewer);
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /映像のみ共有中/ }).waitFor();
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const portrait = await screenPixels(viewer);
    assert.ok(portrait.count > 1_000 && Math.abs(portrait.width / portrait.height - 9 / 16) < 0.1,
      'portrait video fits the monitor without stretching');
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[1].getTracks().every(track => track.readyState === 'ended'));
    assert.ok(await viewer.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    assert.ok(await sender.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('leaving the sender while capture is pending releases late tracks', { timeout }, async () => {
  const sender = await newPage();
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { window.captureFixture.mode = 'held'; });
    await button(sender, '共有する画面を選ぶ').click();
    await sender.waitForFunction(() => typeof window.captureFixture.resolveCapture === 'function');
    await sender.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      window.captureFixture.resolveCapture();
    });
    await sender.waitForFunction(() =>
      window.captureFixture.streams[0].getVideoTracks()[0].readyState === 'ended');
    await button(sender, '共有する画面を選ぶ').waitFor();
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
  } finally {
    await sender.context().close();
  }
});

test('switching from a locally suppressed tab to PC only stops sending and reports pending playback', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
    ]);
    await Promise.all([sender.goto(new URL('?monitor=sender', url).href), viewer.goto(url.href)]);
    await sender.evaluate(() => { window.captureFixture.mode = 'tab-audio-video'; });
    const output = sender.getByRole('combobox', { name: '共有する音声' });
    await output.selectOption('viewer');
    await closeWorkspace(viewer);
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await output.selectOption('pc');
    await sender.waitForFunction(() => !window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    const expectedDetail = '共有先への音声送信は停止中です。元のタブの音も抑止されています。配信画面で音声付きの共有対象を選び直してください。';
    const audioStatus = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]');
    await audioStatus.filter({ hasText: expectedDetail }).waitFor();
    assert.equal(await audioStatus.textContent(), expectedDetail);
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false', 'source routing cannot change the initial OFF intent');
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await viewer.locator('[data-ui-recovery="monitor.audio.toggle"]').isVisible(), false,
      'the receiver cannot repair a suppressed source by retrying local playback');
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /PC側の再生を戻すには/ }).waitFor();
    await waitForVideo(viewer, 1);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('a browser without screen capture presents an unsupported state', { timeout }, async () => {
  const sender = await newPage();
  try {
    await sender.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.locator('[data-monitor-sender]').getByRole('status').filter({ hasText: /利用できません|対応していません/ }).waitFor();
    assert.equal(await button(sender, '共有する画面を選ぶ').isDisabled(), true);
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
  } finally {
    await sender.context().close();
  }
});

test('a secure browser without immersive support labels VR as unavailable and keeps desktop controls', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(() => {
      const xr = new EventTarget();
      xr.isSessionSupported = async () => false;
      Object.defineProperty(navigator, 'xr', { value: xr });
    });
    await page.goto(url.href);
    await openView(page, 'preferences.xr');
    const vr = uiControl(page, 'xr.session.entry');
    await vr.waitFor();
    assert.equal(await vr.isDisabled(), true);
    assert.equal(await vr.textContent(), 'VRを開始');
    assert.match(await workspace(page).locator('[data-ui-reason="xr.session.entry"]').textContent(), /没入型VRを利用できません/);
    await closeWorkspace(page);
    await resumeExploration(page);
    await page.waitForFunction(() => document.pointerLockElement?.classList.contains('coast-view'));
  } finally {
    await page.close();
  }
});

test('Quest exploration enters without a monitor and keeps one stereo XR session through controller travel', { timeout }, async () => {
  const page = await newPage();
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', () => errors.push('page'));
  try {
    await page.addInitScript(installSimulatedXR);
    await page.addInitScript(observeAudio);
    await page.goto(new URL('?world=coast&place=inlet&time=night', url).href);
    await toggleSound(page, 'environment', { close: false, from: false });
    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: 'VRを開始できませんでした' }).waitFor();
    assert.equal(await page.locator(videoSelector).count(), 0);
    await requestXR(page);
    await page.waitForFunction(() => Boolean(window.xrFixture.eyePoses[320]) && window.xrFixture.frames > 4);
    const support = await page.evaluate(() => ({
      activation: window.xrFixture.activations, features: window.xrFixture.features,
    }));
    assert.deepEqual(support.activation, [true, true], 'entry and retry use the live page gesture');
    assert.deepEqual(support.features, {
      mode: 'immersive-vr', requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'],
    });

    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const pose = () => page.evaluate(() => {
      const { eyePoses } = window.xrFixture;
      return {
        x: (eyePoses[0].x + eyePoses[320].x) / 2,
        y: (eyePoses[0].y + eyePoses[320].y) / 2,
        z: (eyePoses[0].z + eyePoses[320].z) / 2,
        yaw: eyePoses[0].yaw,
        eyeSpacing: Math.hypot(eyePoses[0].x - eyePoses[320].x, eyePoses[0].z - eyePoses[320].z),
      };
    });
    const clickController = async (side, index) => {
      await change({ side, button: index, pressed: true });
      await change({ side, button: index, pressed: false });
    };
    const choose = async () => { await change({ select: true }); };

    const initial = await pose();
    assert.ok(Math.abs(initial.eyeSpacing - .064) < .002, 'both eye cameras render with distinct positions');
    assert.ok(Math.abs(initial.x + 12) < .02 && Math.abs(initial.z - 79) < .02);
    await change({ head: { yaw: Math.PI / 2 } });
    const turned = await pose();
    assert.ok(Math.abs(turned.yaw - initial.yaw - Math.PI / 2) < .002);
    await page.waitForFunction(({ x, y, z, yaw }) => {
      const listener = window.monitorSound.listener();
      return listener && Math.hypot(listener[0] - x, listener[1] - y, listener[2] - z) < .02
        && Math.abs(listener[3] + Math.sin(yaw)) < .002 && Math.abs(listener[5] + Math.cos(yaw)) < .002;
    }, turned);
    await page.evaluate(() => { window.xrFixture.session.inputSources[0].gamepad.axes[3] = -1; });
    await page.waitForFunction(x => (window.xrFixture.eyePoses[0].x + window.xrFixture.eyePoses[320].x) / 2 < x - .25, turned.x);
    await change({ side: 'left', axes: [0, 0] });
    const moved = await pose();
    assert.ok(Math.abs(moved.z - turned.z) < .08, 'left-stick forward follows the headset yaw');

    await change({ head: { x: .21, z: .19 } });
    const offset = await pose();
    await change({ side: 'right', axes: [1, 0], frames: 8 });
    const snapped = await pose();
    assert.ok(Math.abs(snapped.yaw - offset.yaw + Math.PI / 6) < .002, 'holding a stick gives a single 30 degree snap');
    assert.ok(Math.hypot(snapped.x - offset.x, snapped.z - offset.z) < .02, 'snap pivots about the tracked head');
    await change({ side: 'right', axes: [0, 0] });
    await clickController('left', 5);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    await change({ side: 'right', button: 4, pressed: true, frames: 4 });
    const airborne = await pose();
    assert.ok(airborne.y > snapped.y + .05, 'A ascends through the shared flight path');
    await change({ side: 'right', button: 4, pressed: false });
    await clickController('left', 5);

    await clickController('left', 4);
    await page.waitForFunction(() => window.xrFixture.ui?.open && window.xrFixture.ui.viewId === 'home');
    await prepareSimulatedXRMenu(page);
    const atMenu = await pose();
    await change({ side: 'left', axes: [0, -1], frames: 5 });
    const modalPose = await pose();
    assert.ok(Math.hypot(modalPose.x - atMenu.x, modalPose.z - atMenu.z) < .02, 'menu pauses locomotion');
    await change({ side: 'left', axes: [0, 0] });
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.residence');
    await selectXRTarget(page, 'travel.residence.primary-bedroom');
    await page.waitForURL(address => address.searchParams.get('place') === 'primary-bedroom'
      && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を開ける'));
    const bedroom = await pose();
    await change({ head: { x: -.17 } });
    const leaning = await pose();
    assert.ok(Math.abs(leaning.x - bedroom.x - .38) < .015, 'physical head lean still moves the rendered viewpoint');
    await change({ side: 'left', axes: [0, -1], frames: 14 });
    const againstDoor = await pose();
    assert.ok(againstDoor.x <= leaning.x + .03, 'stick movement cannot push a leaning viewer into the closed door');
    await change({ side: 'left', axes: [0, 1] });
    await page.waitForFunction(x => (window.xrFixture.eyePoses[0].x + window.xrFixture.eyePoses[320].x) / 2 < x - .16, leaning.x);
    await change({ side: 'left', axes: [0, 0] });
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を開ける'));

    await choose();
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を閉める'));

    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.cinema');
    await selectXRTarget(page, 'travel.cinema.center');
    await page.waitForURL(address => address.searchParams.get('world') === 'cinema'
      && address.searchParams.get('place') === 'center' && address.searchParams.get('time') === 'night');
    const seat = CINEMA_DESTINATIONS[0];
    await page.waitForFunction(({ z, y }) => {
      const eye = window.xrFixture.eyePoses[0];
      return eye && Math.abs(eye.z - z) < .04 && Math.abs(eye.y - y) < .02;
    }, { z: seat.z, y: cinemaGroundHeight(seat.x, seat.z) + seat.seatedEyeHeight });
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '座位');

    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.overlook');
    await selectXRTarget(page, 'travel.overlook.main-deck');
    await page.waitForURL(address => address.searchParams.get('world') === 'overlook'
      && address.searchParams.get('place') === 'main-deck' && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.eyePoses[0]?.y > 345);
    assert.equal(await page.locator(videoSelector).count(), 0, 'travel did not require a monitor instance');
    assert.deepEqual(await page.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 2, ends: 0, strayDraws: 0 });

    const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await uiControl(page, 'xr.session.entry').waitFor();
    await page.waitForFunction(draws => window.xrFixture.desktopDraws > draws && window.xrFixture.ends === 1, desktopDraws);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('XR quality adjusts both layer types and survives travel and desktop return', { timeout }, async t => {
  const startupEvidence = [], entryEvidence = [];
  for (const layer of ['projection', 'base']) {
    const page = await newPage(t);
    let pageErrors = 0;
    page.on('pageerror', () => { pageErrors++; });
    const readEntry = async phase => {
      const state = await page.evaluate(() => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]'), fixture = window.xrFixture;
        const labels = { 'VRを開始': 'start', 'VRを終了': 'exit', 'VRの描画を準備中': 'preparing',
          '描画準備をやり直す': 'preparation-retry', 'VRの接続を再確認': 'support-recheck' };
        const status = entry ? labels[entry.textContent.trim()] ?? 'other' : 'absent';
        return { status, disabled: entry?.disabled ?? null, busy: entry?.getAttribute('aria-busy') === 'true',
          requests: fixture?.requests ?? null, ends: fixture?.ends ?? null, frames: fixture?.frames ?? null,
          xrDraws: fixture?.xrDraws ?? null, hasExpectedEyePose: Boolean(fixture?.eyePoses[320]),
          sessionActive: Boolean(fixture?.session && !fixture.session.ended),
          contextLost: document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null };
      });
      const row = { layer, phase, ...state, pageErrors }; entryEvidence.push(row);
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-xr-quality-entry.json'), JSON.stringify(entryEvidence));
      return row;
    };
    try {
      await page.addInitScript(installSimulatedXR, layer);
      await page.addInitScript(observeMonitorColdStart);
      await page.goto(new URL('?world=residence&place=living-theater&time=night', url).href);
      // Cold shader first-use can occupy the first two desktop frames on the unchanged baseline.
      // Observe those actual frames as a separate bounded preparation phase; UI actions retain12s.
      const startup = await waitForMonitorColdStart(page, 'XR_COLD_START_PREPARATION_FAILED');
      startupEvidence.push({ layer, phase: 'cold-start-preparation', boundMs: 60_000, actionTimeoutMs: 12_000, ...startup, pageErrors });
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-xr-quality-startup.json'), JSON.stringify(startupEvidence));
      assert.equal(pageErrors, 0, 'cold preparation has no page errors');
      const shell = await openView(page, 'preferences.xr');
      try {
        await page.waitForFunction(() => {
          const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled;
        });
        const before = await readEntry('before-entry');
        assert.equal(before.sessionActive, false); assert.equal(before.contextLost, false);
        if (before.status === 'preparation-retry') {
          // The explicit shader-preparation reset is not a session request or a failed-session retry.
          await uiControl(shell, 'xr.session.entry').click();
          await page.waitForFunction(requests => {
            const fixture = window.xrFixture, entry = document.querySelector('[data-ui-control="xr.session.entry"]');
            return fixture.requests !== requests || fixture.session && !fixture.session.ended
              || entry && !entry.disabled && entry.textContent.trim() === 'VRを開始';
          }, before.requests);
          const prepared = await readEntry('after-preparation-reset');
          assert.equal(prepared.requests, before.requests, 'preparation reset cannot request or retry a session');
          assert.equal(prepared.sessionActive, false); assert.equal(prepared.status, 'start');
        } else assert.equal(before.status, 'start', 'a normal entry must expose the actual start action');
        assert.equal(before.requests, 0, 'this fresh page has not requested an XR session');
        await uiControl(shell, 'xr.session.entry').click();
        await readEntry('after-start-click');
        await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.xrDraws > 0);
        const presenting = await readEntry('presenting');
        assert.equal(presenting.requests, before.requests + 1, 'one trusted start makes exactly one session request');
        assert.equal(presenting.sessionActive, true);
      } catch (error) {
        await readEntry('entry-failed').catch(() => {});
        throw error;
      }
      const foveation = () => page.evaluate(() => ({
        value: window.xrFixture.layer.fixedFoveation, scale: window.xrFixture.scaleFactor,
      }));
      assert.deepEqual(await foveation(), { value: 0, scale: 1 }, layer);
      await prepareSimulatedXRMenu(page);
      await openXRHome(page);
      await selectXRTarget(page, 'nav.preferences');
      await selectXRTarget(page, 'settings.quality');
      await page.waitForFunction(() => window.xrFixture.ui.targets.some(target => target.id === 'settings.quality:light' && target.selected));
      await selectXRTarget(page, 'settings.quality:high');
      await page.waitForFunction(() => window.xrFixture.ui.targets.some(target => target.id === 'settings.quality:high' && target.selected));
      await page.waitForFunction(() => document.querySelector('.coast-ui')?.dataset.uiAppliedQuality === 'high'
        && !document.querySelector('.coast-ui')?.dataset.uiPendingQuality);
      assert.deepEqual(await foveation(), { value: 0, scale: 1 }, layer);
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      if (layer === 'projection') {
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        await selectXRTarget(page, 'nav.travel');
        await selectXRTarget(page, 'nav.travel.world.coast');
        await selectXRTarget(page, 'travel.coast.inlet');
        await page.waitForURL(address => address.searchParams.get('world') === 'coast');
        assert.deepEqual(await foveation(), { value: 0, scale: 1 }, 'travel preserves the projection layer quality');
        assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
        assert.equal(await page.evaluate(() => window.xrFixture.requests), 1, 'travel continues the current session');
      }
      const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
      await page.waitForFunction(draws => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > draws, desktopDraws);
      await page.waitForFunction(width => document.querySelector('canvas.coast-view').width === width, viewport.width);
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await setQuality(page, 'light');
      await page.waitForFunction(width => document.querySelector('canvas.coast-view').width === width, Math.floor(viewport.width * .8));
      assert.equal(await page.evaluate(() => window.monitorColdStartPreparation.contextLost), false);
      assert.equal(pageErrors, 0, 'quality, travel and desktop return have no page errors');
    } finally {
      await page.close();
    }
  }
});

function observeShaderPreparation(supportsParallel) {
  const completion = 0x91b1;
  const probe = window.shaderPreparation = { allow: false, polls: 0, links: 0, firstUses: 0, throwCompletion: false };
  const gl = WebGL2RenderingContext.prototype;
  const extension = gl.getExtension;
  const parameter = gl.getProgramParameter;
  const link = gl.linkProgram;
  const info = gl.getProgramInfoLog;
  gl.getExtension = function (name) {
    if (name === 'KHR_parallel_shader_compile') return supportsParallel ? extension.call(this, name) : null;
    return extension.call(this, name);
  };
  gl.getProgramParameter = function (program, pname) {
    if (pname === completion) {
      probe.polls++;
      if (probe.throwCompletion) throw new Error('Synthetic shader completion failure');
      if (!probe.allow) return false;
    }
    return parameter.call(this, program, pname);
  };
  gl.linkProgram = function (program) {
    probe.links++;
    return link.call(this, program);
  };
  gl.getProgramInfoLog = function (program) {
    probe.firstUses++;
    return info.call(this, program);
  };
}

test('the residence prepares the first interior view before starting projection XR by day and night', { timeout }, async () => {
  for (const time of ['day', 'night']) {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.addInitScript(installSimulatedXR, 'projection');
      await page.addInitScript(observeShaderPreparation, true);
      // Observe the initial controlled gate as soon as the document is available,
      // without holding it closed while unrelated load-event resources finish.
      await page.goto(new URL(`?world=residence&place=living-window&time=${time}`, url).href, { waitUntil: 'commit' });
      await page.locator('[data-ui-entry]').waitFor({ state: 'visible', timeout: 25_000 });
      await openView(page, 'preferences.xr');
      const entry = uiControl(page, 'xr.session.entry');
      const waitForReadyEntry = () => page.waitForFunction(({ startLabel, retryLabel }) => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_INITIAL_PREPARATION_RETRY_REQUIRED');
        return entry?.getClientRects().length > 0 && getComputedStyle(entry).visibility === 'visible'
          && !entry.disabled && entry.getAttribute('aria-busy') === 'false' && entry.textContent.trim() === startLabel;
      }, { startLabel: 'VR\u3092\u958b\u59cb', retryLabel: '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059' }, { timeout: 25_000 });
      await page.waitForFunction(retryLabel => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_INITIAL_PREPARATION_RETRY_REQUIRED');
        return window.shaderPreparation.polls > 0;
      }, '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059', { timeout: 25_000 });
      assert.equal(await entry.isDisabled(), true);
      assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
      await setQuality(page, 'high');
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await openView(page, 'preferences.xr');
      assert.equal(await entry.isDisabled(), true, 'Quality changes preserve the preparation gate');

      await page.evaluate(() => { window.shaderPreparation.allow = true; });
      await waitForReadyEntry();
      await entry.click();
      await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.frames >= 5);
      const result = await page.evaluate(async () => {
        const probe = window.shaderPreparation;
        const { links, firstUses } = probe;
        const fixture = window.xrFixture;
        const before = fixture.eyePoses[0].yaw;
        await fixture.mutate({ head: { yaw: Math.PI }, frames: 5 });
        const after = fixture.eyePoses[0].yaw;
        return { links: probe.links - links, firstUses: probe.firstUses - firstUses,
          turned: Math.cos(before - after) < -.99, activation: fixture.activations };
      });
      assert.deepEqual(result, { links: 0, firstUses: 0, turned: true, activation: [true] }, time);

      if (time === 'night') {
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        await selectXRTarget(page, 'nav.travel');
        await selectXRTarget(page, 'nav.travel.world.coast');
        await selectXRTarget(page, 'travel.coast.inlet');
        await page.waitForURL(address => address.searchParams.get('world') === 'coast');
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        assert.equal(await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled), true);
        assert.deepEqual(await page.evaluate(() => [window.xrFixture.requests, window.xrFixture.ends]), [1, 0]);
      }

      const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
      await page.waitForFunction(draws => window.xrFixture.desktopDraws > draws && window.xrFixture.ends === 1, desktopDraws);
      await openView(page, 'preferences.xr');
      const expectedWorld = time === 'night' ? 'coast' : 'residence';
      assert.equal(new URL(page.url()).searchParams.get('world'), expectedWorld, time);
      await page.waitForFunction(({ expectedWorld, expectedLabel, retryLabel }) => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_REENTRY_PREPARATION_RETRY_REQUIRED');
        return new URL(location.href).searchParams.get('world') === expectedWorld && window.xrFixture.ends === 1
          && entry?.getClientRects().length > 0 && getComputedStyle(entry).visibility === 'visible'
          && !entry.disabled && entry.getAttribute('aria-busy') === 'false' && entry.textContent.trim() === expectedLabel;
      }, { expectedWorld, expectedLabel: 'VR\u3092\u958b\u59cb',
        retryLabel: '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059' }, { timeout: 25_000 });
      assert.equal(await entry.isEnabled(), true);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('the residence prepares the first projection XR turn without parallel shader compilation support', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR, 'projection');
    await page.addInitScript(observeShaderPreparation, false);
    await page.goto(new URL('?world=residence&place=living-window&time=night', url).href);
    await openView(page, 'preferences.xr');
      const entry = uiControl(page, 'xr.session.entry');
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
    // The fallback may finish before the visitor opens this task; click waits for its real preparation gate.
    await entry.click();
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    const result = await page.evaluate(async () => {
      const probe = window.shaderPreparation;
      const { links, firstUses } = probe;
      const fixture = window.xrFixture;
      const before = fixture.eyePoses[0].yaw;
      await fixture.mutate({ head: { yaw: Math.PI }, frames: 5 });
      return {
        polls: probe.polls, links: probe.links - links, firstUses: probe.firstUses - firstUses,
        turned: Math.cos(before - fixture.eyePoses[0].yaw) < -.99, activation: fixture.activations,
      };
    });
    assert.deepEqual(result, { polls: 0, links: 0, firstUses: 0, turned: true, activation: [true] });
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await uiControl(page, 'xr.session.entry').waitFor();
  } finally {
    await page.close();
  }
});

async function exposeResidencePreparationReset(page) {
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const prepare = 'this.world.prepareRender?.(';
    assert.equal(source.split(prepare).length - 1, 1, 'The preparation reset fixture needs one render hook');
    const hook = 'window.resetResidenceShaderPreparation??=(()=>{this.residenceShaders.reset();this.uiHost.refresh()}),';
    await route.fulfill({ response, body: source.replace(prepare, hook + prepare) });
  });
}

test('residence shader timeout and completion errors require preparation retry before a fresh XR start', { timeout }, async () => {
  for (const failure of ['timeout', 'exception']) {
    const page = await newPage();
    try {
      await page.addInitScript(installSimulatedXR, 'projection');
      await page.addInitScript({ content: `(${observeShaderPreparation.toString()})(true);
        window.shaderPreparation.throwCompletion = ${failure === 'exception'};` });
      await page.goto(new URL('?world=residence&place=living-window&time=night', url).href);
      await openView(page, 'preferences.xr');
      await button(page, '描画準備をやり直す').waitFor();
      assert.match(await (await xrStatus(page)).innerText(), /描画を準備できませんでした/);
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
      await setQuality(page, 'high');
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await openView(page, 'preferences.xr');
      assert.equal(await button(page, '描画準備をやり直す').isEnabled(), true,
        'Quality remains usable without clearing the failed preparation state');
      await page.evaluate(() => {
        window.shaderPreparation.allow = true;
        window.shaderPreparation.throwCompletion = false;
      });
      await button(page, '描画準備をやり直す').click();
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0,
        'Preparation retry must not request a session during the same click');
      await requestXR(page);
      await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
    } finally {
      await page.close();
    }
  }
});

test('residence preparation gates a denied XR retry while preserving the active session exit', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR, 'projection');
    await page.addInitScript({ content: `(${observeShaderPreparation.toString()})(true);
      window.shaderPreparation.allow = true;` });
    await exposeResidencePreparationReset(page);
    await page.goto(new URL('?world=residence&place=living-window&time=day', url).href);
    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: /機器の接続と許可/ }).waitFor();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);

    const waiting = await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
      const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
      return { disabled: entry.disabled, label: entry.textContent,
        status: entry.closest('.exploration-control').querySelector('[role="status"][aria-live="polite"]').innerText };
    });
    assert.deepEqual(waiting, { disabled: true, label: 'VRの描画を準備中', status: 'VRの描画を準備しています。' });
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
    await page.evaluate(() => { window.shaderPreparation.allow = true; });
    await page.waitForFunction(() => !document.querySelector('[data-ui-control="xr.session.entry"]').disabled);
    assert.match(await (await xrStatus(page)).innerText(), /機器の接続と許可/,
      'The session-start failure remains distinct from preparation failure');
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);

    await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
    });
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    const active = await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled);
    assert.equal(active, true, 'Shader preparation keeps the actual immersive Exit action available');
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await page.waitForFunction(() => window.xrFixture.ends === 1);
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 2);
  } finally {
    await page.close();
  }
});

test('a diagonal stick input cannot push a leaning Quest viewer into a closed balcony door', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR);
    await page.goto(new URL('?world=residence&place=primary-bedroom&time=night', url).href);
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const pose = () => page.evaluate(() => {
      const { eyePoses } = window.xrFixture;
      return [(eyePoses[0].x + eyePoses[320].x) / 2, (eyePoses[0].z + eyePoses[320].z) / 2];
    });
    const [x, z] = await pose();
    await change({ head: { x: .45, z: -.45 } });
    const [leanX, leanZ] = await pose();
    assert.ok(Math.abs(leanX - x - .45) < .015 && Math.abs(leanZ - z - .45) < .015,
      'the tracked view follows the diagonal lean at the closed door');
    await change({ side: 'left', axes: [-.8, -.6], frames: 14 });
    const [pushedX] = await pose();
    assert.ok(pushedX <= leanX + .03, 'sliding along a wall cannot cancel an inward component');
    await change({ side: 'left', axes: [0, 1] });
    await page.waitForFunction(lean => {
      const { eyePoses } = window.xrFixture;
      return (eyePoses[0].x + eyePoses[320].x) / 2 < lean - .15;
    }, leanX);
    await change({ side: 'left', axes: [0, 0] });
  } finally {
    await page.close();
  }
});

test('residence lighting, display and page state changes preserve the monitor connection', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  viewer.setDefaultTimeout(25_000);
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    // Set the visitor's position only. The wall switch is operated by the real scene controls.
    await viewer.route('**/assets/CoastApp-*.js', async route => {
      const response = await route.fetch();
      const source = await response.text();
      const prepare = 'this.world.prepareRender?.(';
      assert.ok(source.includes(prepare), 'the wall switch test requires access to the scene position');
      const hook = 'window.relocateMonitorViewer??=(pose=>this.controls.relocate(pose)),';
      await route.fulfill({ response, body: source.replace(prepare, hook + prepare) });
    });
    await viewer.goto(new URL('?world=residence&place=living-theater&time=night', url).href);
    const panel = workspace(viewer);
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(selector => {
      const video = document.querySelector(selector);
      const [peer] = window.monitorPeers;
      const stream = video.srcObject;
      window.sharedMonitor = { video, peer, stream, tracks: stream.getTracks() };
    }, videoSelector);
    await sender.evaluate(() => {
      const [peer] = window.monitorPeers;
      const [stream] = window.captureFixture.streams;
      window.sharedMonitor = { peer, stream, tracks: stream.getTracks() };
    });
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();

    async function assertPlaybackSince(frames) {
      await viewer.waitForFunction(before =>
        window.sharedMonitor.video.getVideoPlaybackQuality().totalVideoFrames > before + 1, frames);
      assert.equal(await viewer.evaluate(selector => {
        const { peer, stream, video, tracks } = window.sharedMonitor;
        return window.monitorPeers.length === 1 && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && document.querySelector(selector) === video && video.srcObject === stream
          && tracks.length === stream.getTracks().length
          && stream.getTracks().every(track => tracks.includes(track) && track.readyState === 'live');
      }, videoSelector), true, 'viewer retains the original peer, element, stream and tracks');
      assert.equal(await sender.evaluate(() => {
        const { peer, stream, tracks } = window.sharedMonitor;
        return window.monitorPeers.length === 1 && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && window.captureFixture.streams.length === 1 && window.captureFixture.streams[0] === stream
          && tracks.every(track => track.readyState === 'live');
      }), true, 'sender retains the original peer and capture tracks');
      await viewer.waitForFunction(() => window.monitorSound.read().some(
        context => context.hasStream && context.state === 'running' && context.peak > .001));
    }

    const frameCount = () => viewer.locator(videoSelector).evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames);
    for (const display of ['world-screen', 'floating']) {
      await openView(viewer, 'watch.display');
      await target.selectOption(display);
      const beforeSwitching = await frameCount();
      const lights = await openRemoteDevice(viewer, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
      await requireView(viewer, 'device:lighting-LD:remote');
      const pendant = button(lights, 'ペンダント灯（東）');
      await button(lights, '一括消灯').click();
      assert.equal(await pendant.getAttribute('aria-pressed'), 'false');
      await assertPlaybackSince(beforeSwitching);
      const lightOff = await frameCount();
      await button(lights, '一括点灯').click();
      assert.equal(await pendant.getAttribute('aria-pressed'), 'true');
      await viewer.keyboard.press('Escape');
      await lights.waitFor({ state: 'hidden' });
      await assertPlaybackSince(lightOff);
      assert.ok((await screenPixels(viewer)).count > 2_000, 'scene still renders the shared image');

      const atWall = await frameCount();
      await viewer.evaluate(() => window.relocateMonitorViewer({ x: 11.65, z: -4.78, yaw: Math.PI / 2, pitch: -.35 }));
      const wallOff = button(viewer, 'リビング・ダイニングの照明を一括消灯');
      const wallOn = button(viewer, 'リビング・ダイニングの照明を一括点灯');
      await wallOff.waitFor();
      await viewer.keyboard.press('e');
      await wallOn.waitFor();
      await assertPlaybackSince(atWall);
      const beforeTurningOn = await frameCount();
      await wallOn.click();
      await wallOff.waitFor();
      await assertPlaybackSince(beforeTurningOn);
      await viewer.evaluate(() => window.relocateMonitorViewer({ x: 19.99, z: -3.06, yaw: 0, pitch: -.115 }));
      assert.ok((await screenPixels(viewer)).count > 2_000, 'the image is visible after using the wall switch');

      await openView(viewer, 'watch.display');
      await panel.waitFor();
    }
    const beforeDisplay = await frameCount();
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);
    await assertPlaybackSince(beforeDisplay);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await closeWorkspace(viewer);
    const beforeSettings = await frameCount();
    await openView(viewer, 'environment.overview');
    await selectNativeChoiceByKeyboard(viewer, uiControl(viewer, 'settings.time'), 'day');
    await viewer.waitForURL(address => address.searchParams.get('time') === 'day');
    await closeWorkspace(viewer);
    await setQuality(viewer, 'high');
    assert.equal(await viewer.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await assertPlaybackSince(beforeSettings);
    assert.ok((await screenPixels(viewer)).count > 2_000, 'the new scene quality still displays the video');

    await setQuality(viewer, 'light');
    // Exercise the app's persisted events with native WebRTC; the browser's cache eligibility is independent.
    const beforeHide = await frameCount();
    await viewer.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await assertPlaybackSince(beforeHide);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('a transient signaling poll failure leaves one established WebRTC session running', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const pollPath = '**/api/virtual-monitor/poll';
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    const video = viewer.locator(videoSelector);
    const beforePoll = await video.evaluate(element => {
      window.originalMonitorStream = element.srcObject;
      return element.getVideoPlaybackQuality().totalVideoFrames;
    });

    const isPoll = message => message.url().endsWith('/virtual-monitor/poll');
    const pollRecovered = (page, interrupted) => interrupted.then(() =>
      page.waitForResponse(response => isPoll(response) && response.ok(), { timeout: 25_000 }));

    const viewerRecovered = pollRecovered(viewer, viewer.waitForEvent('requestfailed', isPoll));
    const senderRecovered = pollRecovered(sender,
      sender.waitForResponse(response => isPoll(response) && response.status() === 503));
    await Promise.all([
      viewer.route(pollPath, route => route.abort('failed'), { times: 1 }),
      sender.route(pollPath, route => route.fulfill({ status: 503 }), { times: 1 }),
    ]);
    await Promise.all([viewerRecovered, senderRecovered]);
    assert.equal(await video.evaluate(element => element.srcObject === window.originalMonitorStream
      && element.srcObject.getTracks().every(track => track.readyState === 'live')), true);
    assert.ok(await sender.evaluate(() => window.captureFixture.streams.length === 1
      && window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'live')));
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.ok(await video.evaluate((element, before) =>
      element.getVideoPlaybackQuality().totalVideoFrames > before, beforePoll));
    await viewer.waitForFunction(() => window.monitorSound.read().some(
      context => context.hasStream && context.state === 'running' && context.peak > .001));

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['closed', 'connected']);
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['closed', 'connected']);
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[1].getTracks().every(track => track.readyState === 'ended'));
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('audio routing recovers from a lost acknowledgment and keeps screen sharing stoppable', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const audioPath = '**/api/virtual-monitor/audio';
  const applied = Promise.withResolvers();
  const loseResponse = Promise.withResolvers();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();

    const video = viewer.locator(videoSelector);
    const before = await video.evaluate(element => {
      window.originalMonitorStream = element.srcObject;
      return element.getVideoPlaybackQuality().totalVideoFrames;
    });
    const output = sender.getByRole('combobox', { name: '共有する音声' });
    const pending = sender.getByRole('status').filter({ hasText: '音声の設定を視聴先に反映中です。' });
    const viewerPCOnly = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有元のみ' });

    await sender.route(audioPath, async route => {
      applied.resolve((await route.fetch()).ok());
      await loseResponse.promise;
      await route.abort('failed');
    }, { times: 1 });
    await output.selectOption('pc');
    assert.equal(await applied.promise, true, 'the server accepted PC-only before its response was lost');
    await pending.waitFor();
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled), false);
    await viewerPCOnly.waitFor();
    await output.selectOption('both');
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled), true);

    loseResponse.resolve();
    await pending.waitFor({ state: 'hidden' });
    await viewerPCOnly.waitFor({ state: 'hidden' });
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.ok(await video.evaluate((element, before) => element.srcObject === window.originalMonitorStream
      && element.srcObject.getTracks().every(track => track.readyState === 'live')
      && element.getVideoPlaybackQuality().totalVideoFrames > before, before));
    await viewer.waitForFunction(() => window.monitorSound.read().some(
      context => context.hasStream && context.state === 'running' && context.peak > .001));

    await sender.route(audioPath, route => route.fulfill({ status: 503 }));
    const rejected = sender.waitForResponse(response => response.url().endsWith('/virtual-monitor/audio')
      && response.status() === 503);
    await output.selectOption('pc');
    await rejected;
    await pending.waitFor();
    await button(sender, '共有を停止').click();
    await pending.waitFor({ state: 'hidden' });
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
  } finally {
    loseResponse.resolve();
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('PCVR rechecks Link without opening XR, then uses one tracked desktop session across travel', { timeout }, async () => {
  const page = await newPage();
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  try {
    await page.addInitScript(installSimulatedXR, { supported: false, profile: 'oculus-touch' });
    await page.goto(new URL('?vr=pc&world=coast&place=inlet&time=night', url).href);
    await openView(page, 'preferences.xr');
    const recheck = uiControl(page, 'xr.session.entry').and(button(page, 'VRの接続を再確認'));
    const startVR = uiControl(page, 'xr.session.entry').and(button(page, 'VRを開始'));
    const vrStatus = (await xrStatus(page));
    const canvas = page.locator('.coast-view');
    await canvas.evaluate(canvas => {
      const probe = window.pcvrMovement = { phase: 'admission', admission: [], frames: [], inputs: [], before: null, after: null };
      canvas.addEventListener('lumen-xr-frame-observation', event => {
        if (event.detail.phase !== 'after' || !['admission', 'movement'].includes(probe.phase)) return;
        const fixture = window.xrFixture, observedHand = fixture.ui?.handheld;
        const handCoherent = Boolean(observedHand && Number.isSafeInteger(observedHand.frameId)
          && observedHand.frameId === event.detail.frameId && observedHand.sessionEpoch === event.detail.sessionEpoch
          && observedHand.inputEpoch === event.detail.inputEpoch);
        const hand = handCoherent ? observedHand : null;
        const sources = fixture.session.inputSources.map(source => ({ side: source.handedness,
          axes: source.gamepad?.axes.slice(), neutral: source.gamepad?.axes.every(value => value === 0)
            && source.gamepad?.buttons.every(button => !button.pressed && button.value === 0),
          rayTracked: source.targetRaySpace?.tracked !== false, gripTracked: source.gripSpace?.tracked !== false }));
        const row = { observedAt: performance.now(), frameId: event.detail.frameId, fixtureFrames: fixture.frames,
          sessionEpoch: event.detail.sessionEpoch, inputEpoch: event.detail.inputEpoch, handCoherent, handSource: 'current fixture.ui update, never previous panel mainDraw', poseEpoch: hand?.poseEpoch ?? null,
          sceneInputReady: event.detail.sceneInputReady, menuOpen: event.detail.open,
          dialogOpen: Boolean(document.querySelector('dialog[open]')), rearming: hand?.rearming ?? null,
          menuHand: hand?.menuHand ?? null, sources,
          eyes: [0, 320].map(key => { const eye = fixture.eyePoses[key];
            return eye ? { x: eye.x, y: eye.y, z: eye.z, yaw: eye.yaw } : null; }),
          xrRafTimestamp: null, clockScope: 'observedAt is main-render completion wall time; actual XR callback timestamp/integration dt not exposed here' };
        const rows = probe.phase === 'admission' ? probe.admission : probe.frames;
        rows.push(row); if (rows.length > 64) rows.shift();
      });
    });
    await recheck.waitFor();
    assert.match(await vrStatus.innerText(), /Meta Horizon Link.*OpenXR/);
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await page.waitForFunction(() => window.xrFixture.desktopDraws > 0);
    const highSize = await canvas.evaluate(view => {
      window.pcViewerCanvas = view;
      return view.width;
    });
    await setQuality(page, 'light');
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.ok(await canvas.evaluate(view => view.width) < highSize);

    await openView(page, 'preferences.xr');
    await recheck.click();
    await page.waitForFunction(() => window.xrFixture.checks === 2);
    await recheck.waitFor();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
    await page.evaluate(() => { window.xrFixture.supported = true; });
    await openView(page, 'preferences.xr');
    await recheck.click();
    await openView(page, 'preferences.xr');
    await startVR.waitFor();
    assert.match(await vrStatus.innerText(), /Windows の Chrome でこのページの「VRを開始」/);
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0, 'rechecking never enters VR');

    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await startVR.click();
    await vrStatus.filter({ hasText: /VRを開始できませんでした.*Meta Horizon Link/ }).waitFor();
    await startVR.click();
    await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
    const entered = await page.evaluate(() => {
      const { activations, features, eyePoses, session } = window.xrFixture;
      const { width, height } = window.pcViewerCanvas;
      const { 0: left, 320: right } = eyePoses;
      return {
        activations, features, width, height, spacing: Math.hypot(left.x - right.x, left.z - right.z),
        profiles: session.inputSources.map(source => source.profiles[0]),
      };
    });
    assert.deepEqual(entered.activations, [true, true]);
    assert.deepEqual(entered.features, {
      mode: 'immersive-vr', requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'],
    });
    assert.deepEqual(entered.profiles, ['oculus-touch', 'oculus-touch']);
    assert.ok(Math.abs(entered.spacing - .064) < .002, 'both eyes use independent tracked positions');
    assert.deepEqual([entered.width, entered.height], [640, 480], 'the session provides the stereo target size');

    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const press = async (side, index) => {
      await change({ side, button: index, pressed: true });
      await change({ side, button: index, pressed: false });
    };
    await page.waitForFunction(() => {
      const rows = window.pcvrMovement.admission.slice(-2);
      return rows.length === 2 && rows[0].frameId !== rows[1].frameId && rows[0].sessionEpoch === rows[1].sessionEpoch
        && rows[0].inputEpoch === rows[1].inputEpoch && rows[0].poseEpoch === rows[1].poseEpoch
        && rows.every(row => row.handCoherent && row.sceneInputReady && !row.menuOpen
          && !row.dialogOpen && row.rearming === false && row.menuHand === 'left'
          && row.sources.length === 2 && row.sources.every(source => source.neutral && source.rayTracked && source.gripTracked));
    });
    const firstZ = await page.evaluate(() => {
      const fixture = window.xrFixture, probe = window.pcvrMovement, address = new URL(location.href);
      probe.before = { at: performance.now(), firstZ: fixture.eyePoses[0].z, admittedFrames: structuredClone(probe.admission.slice(-2)),
        route: { vr: address.searchParams.get('vr'), world: address.searchParams.get('world'), place: address.searchParams.get('place'), time: address.searchParams.get('time') } };
      probe.phase = 'movement';
      fixture.observeInput(row => { if (probe.phase === 'movement' && probe.inputs.length < 32) probe.inputs.push(row); });
      return probe.before.firstZ;
    });
    await change({ side: 'left', axes: [0, -1], frames: 8 });
    await change({ side: 'left', axes: [0, 0] });
    await page.evaluate(() => {
      const probe = window.pcvrMovement;
      probe.after = { at: performance.now(), z: window.xrFixture.eyePoses[0].z,
        deltaZ: window.xrFixture.eyePoses[0].z - probe.before.firstZ };
      probe.phase = 'completed-movement';
    });
    assert.ok(await page.evaluate(() => window.xrFixture.eyePoses[0].z) < firstZ - .1);
    await press('left', 5);
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    await selectXRTarget(page, 'ui.close');
    await page.waitForFunction(() => window.xrFixture.ui.handheld.sceneInputReady && !window.xrFixture.ui.open
      && window.xrFixture.ui.handheld.rearming === false);
    await press('left', 5);
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.overlook');
    await selectXRTarget(page, 'travel.overlook.main-deck');
    await page.waitForURL(address => address.searchParams.get('vr') === 'pc'
      && address.searchParams.get('world') === 'overlook' && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.eyePoses[0]?.y > 345);
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.equal(await canvas.evaluate(view => view === window.pcViewerCanvas), true);
    assert.deepEqual(await page.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 2, ends: 0, strayDraws: 0 });

    const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await startVR.waitFor();
    await page.waitForFunction(draws => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > draws, desktopDraws);
    assert.equal(new URL(page.url()).searchParams.get('vr'), 'pc');
    await navigateMonitorWithEvidence(page, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
    await page.waitForURL(address => address.searchParams.get('vr') === 'pc'
      && address.searchParams.get('world') === 'coast');
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.equal(await canvas.evaluate(view => view === window.pcViewerCanvas), true);
    assert.deepEqual(errors, []);
  } finally {
    const observation = await page.evaluate(() => window.pcvrMovement ?? null).catch(() => null);
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-pcvr-movement.json'), JSON.stringify(observation));
    await page.close();
  }
});

test('PCVR reconnection retains residence shader preparation, retry, and session exit gates', { timeout }, async () => {
  const page = await newPage();
  try {
    await exposeResidencePreparationReset(page);
    await page.addInitScript(installSimulatedXR, { layerType: 'projection', supported: false, profile: 'oculus-touch' });
    await page.addInitScript(observeShaderPreparation, true);
    await page.goto(new URL('?vr=pc&world=residence&place=living-window&time=night', url).href);
    await openView(page, 'preferences.xr');
    await button(page, 'VRの接続を再確認').waitFor();
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await page.evaluate(() => { window.xrFixture.supported = true; });
    await button(page, 'VRの接続を再確認').click();
    await page.waitForFunction(() => window.shaderPreparation.polls > 0);
    await openView(page, 'preferences.xr');
    assert.equal(await uiControl(page, 'xr.session.entry').isDisabled(), true);
    assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);

    await page.evaluate(() => { window.shaderPreparation.throwCompletion = true; });
    await button(page, '描画準備をやり直す').waitFor();
    assert.match(await (await xrStatus(page)).innerText(), /描画を準備できませんでした/);
    await page.evaluate(() => {
      window.shaderPreparation.throwCompletion = false;
      window.shaderPreparation.allow = true;
      window.xrFixture.denyNext = true;
    });
    await button(page, '描画準備をやり直す').click();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0,
      'Reconnection and preparation retry must not start XR');
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: /VRを開始できませんでした.*Meta Horizon Link/ }).waitFor();
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.xrDraws > 0);
    assert.equal(await page.evaluate(() => window.xrFixture.layer.fixedFoveation), 0);
    await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
    });
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    assert.equal(await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled), true,
      'Shader preparation cannot block an active session from ending');
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await page.waitForFunction(() => window.xrFixture.ends === 1);
    await openView(page, 'preferences.xr');
    assert.equal(await uiControl(page, 'xr.session.entry').isDisabled(), true);
    assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
    assert.deepEqual(await page.evaluate(() => window.xrFixture.activations), [true, true]);
  } finally {
    await page.close();
  }
});

test('same-device sharing hands off one code without bypassing the chooser or sender approval', { timeout }, async () => {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(installSyntheticCapture);
  await context.addInitScript(observePeers);
  const viewer = await context.newPage();
  try {
    await viewer.goto(url.href);
    await openView(viewer, 'watch.source');
    const popup = viewer.waitForEvent('popup');
    await uiControl(workspace(viewer), 'monitor.connect.local').click();
    const sender = await popup;
    await sender.locator('[data-share-button]').waitFor();
    assert.equal(await sender.evaluate(() => window.opener), null);
    assert.equal(await sender.evaluate(() => window.captureFixture.streams.length), 0);
    assert.equal(await uiControl(workspace(viewer), 'monitor.connect.code').inputValue(), '');
    await button(sender, '共有する画面を選ぶ').click();
    await sender.locator('[data-monitor-verification]').filter({ hasText: /^\d{6}$/ }).waitFor();
    const number = await sender.locator('[data-monitor-verification]').textContent();
    assert.equal(await viewer.evaluate(value => document.querySelector('[data-ui-control="monitor.connection.verification"]')?.textContent === value, number), true);
    assert.equal(await uiControl(workspace(viewer), 'monitor.connect.code').count(), 0, 'The submitted code field is removed from the approval task');
    assert.equal(await sender.evaluate(() => window.captureFixture.activeGesture), true);
    assert.equal(await sender.evaluate(() => window.monitorPeers.length), 0);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.length), 0);
    assert.equal(await viewer.locator(videoSelector).evaluate(video => video.srcObject), null);
    assert.equal(new URL(sender.url()).search, '?monitor=sender');
    assert.equal(new URL(viewer.url()).searchParams.has('code'), false);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')), true);
    if (screenshotDirectory) {
      for (const size of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
        await sender.setViewportSize(size);
        await viewer.setViewportSize(size);
        for (const [name, page] of [['sender', sender], ['viewer', viewer]]) {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'monitor controls must not create horizontal page overflow');
          await page.screenshot({ path: join(screenshotDirectory, `monitor-${name}-${size.width}.png`) });
        }
      }
    }
  } finally {
    await context.close();
  }
});

async function enableMonitorAudioByKeyboard(viewer) {
  await openView(viewer, 'watch.sound');
  const master = uiControl(viewer, 'settings.sound.master');
  await master.press('Home');
  for (let index = 0; index < 3; ++index) await master.press('PageUp');
  for (let index = 0; index < 10; ++index) await master.press('ArrowRight');
  assert.equal(await master.inputValue(), '100', 'Trusted keyboard input sets the normal master level');
  await uiControl(viewer, 'monitor.audio.volume').press('End');
  assert.equal(await uiControl(viewer, 'monitor.audio.volume').inputValue(), '100');
  await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('stereo');
  const toggle = uiControl(viewer, 'monitor.audio.toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
}

async function audioDiagnostic(sender, viewer) {
  const results = await Promise.allSettled([
    sender.evaluate(() => ({
      sources: (window.captureFixture?.audioSources ?? []).map(row => ({ state: row.context.state,
        started: row.started, ended: row.ended, gain: row.gain.gain.value, frequency: row.oscillator.frequency.value })),
      audioTracks: (window.captureFixture?.streams ?? []).flatMap(stream => stream.getAudioTracks())
        .map(track => ({ enabled: track.enabled, muted: track.muted, readyState: track.readyState })),
    })),
    viewer.evaluate(async () => {
      const peers = (window.monitorPeers ?? []).filter(peer => peer.connectionState === 'connected');
      const tracks = peers.flatMap(peer => peer.getReceivers().map(receiver => receiver.track));
      const video = document.querySelector('[data-monitor-video]');
      const toggle = document.querySelector('[data-ui-control="monitor.audio.toggle"]');
      const fixedTexts = ['音声を止める', '共有映像の音を再生', '音声を再開', '音声の開始を取り消す'];
      const text = toggle?.textContent?.trim();
      const before = window.containerLifecycle;
      const inboundAudio = [];
      for (const peer of peers) (await peer.getStats()).forEach(row => {
        if (row.type !== 'inbound-rtp' || row.kind !== 'audio') return;
        const keys = ['timestamp', 'packetsReceived', 'bytesReceived', 'totalSamplesReceived', 'concealedSamples', 'jitterBufferDelay', 'jitterBufferEmittedCount'];
        inboundAudio.push(Object.fromEntries(keys.filter(key => Number.isFinite(row[key])).map(key => [key, row[key]])));
      });
      return {
        contexts: (window.monitorSound?.read() ?? []).map(row => ({ hasStream: row.hasStream, state: row.state,
          peak: row.peak, rms: row.rms, sourceCount: row.streamSources, stereo: row.stereo, spatial: row.spatial,
          surround: row.surround, master: row.master })),
        sources: (window.monitorSound?.sourceReferences() ?? []).map(row => ({ state: row.context.state,
          audioTracks: row.stream?.getAudioTracks().length, videoTracks: row.stream?.getVideoTracks().length,
          audioTracksAreNative: row.stream?.getAudioTracks().every(track => tracks.includes(track)),
          sameContext: before ? row.context === before.context : null, sameSource: before ? row.source === before.source : null })),
        dom: { audioTracks: video?.srcObject?.getAudioTracks().length ?? null, videoTracks: video?.srcObject?.getVideoTracks().length ?? null,
          paused: video?.paused, readyState: video?.readyState, videoTracksAreNative: video?.srcObject?.getVideoTracks().every(track => tracks.includes(track)) ?? null },
        networkTracks: tracks.map(track => ({ kind: track.kind, enabled: track.enabled, muted: track.muted, readyState: track.readyState })),
        inboundAudio, toggle: { pressed: toggle?.getAttribute('aria-pressed'), disabled: toggle?.disabled,
          textState: fixedTexts.includes(text) ? text : 'other-or-unavailable' },
        masterPercent: Number(document.querySelector('[data-ui-control="settings.sound.master"]')?.value ?? NaN),
        monitorPercent: Number(document.querySelector('[data-ui-control="monitor.audio.volume"]')?.value ?? NaN),
      };
    }),
  ]);
  return Object.fromEntries(results.map((value, index) => [index === 0 ? 'sender' : 'viewer',
    value.status === 'fulfilled' ? value.value : { observationUnavailable: true }]));
}

test('bounded native flash and output PCM pulses measure A/V offset on one receiver clock', {
  timeout: 180_000, skip: process.env.MONITOR_AV_SYNC_PROBE !== '1',
}, async t => {
  // This content-clock comparison requires communicating realms in one browsing context.
  const context = await browser.newContext({ viewport });
  const sender = await context.newPage();
  const viewer = await context.newPage();
  sender.setDefaultTimeout(12_000); viewer.setDefaultTimeout(12_000);
  const result = { sourceGeometry: [1920, 1080, 60], viewport, quality: 'light', world: 'coast/inlet/day',
    warmupSeconds: 30, pulseCount: 10, burstCount: 2, burstStartDifferenceSeconds: 61,
    pulsePeriodSeconds: .8, audioPulseSeconds: .04, flashSeconds: .05,
    browser: browser.version(), buildCase: process.env.MONITOR_TEST_CASE ?? 'default',
    dist: process.env.MONITOR_TEST_DIST ?? 'dist',
    scope: 'Decoded video rVFC known-patch detection and actual original Web Audio output PCM; output performance time is a browser estimate. Not Three GPU scanout, physical sound/display or source-click latency.' };
  let observing = false;
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.addInitScript(observePeers);
    await viewer.addInitScript(observePeers);
    await viewer.addInitScript(observeAudio);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { Object.assign(window.captureFixture, { frameRate: 60, width: 1920, height: 1080 }); });
    await viewer.goto(new URL('?world=coast&place=inlet&time=day', url).href);
    await setQuality(viewer, 'light');
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1, null);
    result.captureTrack = await sender.evaluate(() => {
      const track = window.captureFixture.streams[0].getVideoTracks()[0], settings = track.getSettings();
      return { canvas: [track.canvas.width, track.canvas.height], width: settings.width, height: settings.height, frameRate: settings.frameRate };
    });
    result.receiverTargets = await viewer.evaluate(() => window.monitorPeers[0].getReceivers().map(receiver => ({
      kind: receiver.track.kind, supported: 'jitterBufferTarget' in receiver,
      value: 'jitterBufferTarget' in receiver ? receiver.jitterBufferTarget : null,
    })));
    assert.ok(result.receiverTargets.every(row => !row.supported || row.value === null));
    await sender.evaluate(() => {
      const channel = window.avClockChannel = new BroadcastChannel('lumen-test-av-clock');
      let minimumDelta = Infinity, previous = performance.now();
      for (let index = 0; index < 10_000; ++index) {
        const next = performance.now(); if (next > previous) minimumDelta = Math.min(minimumDelta, next - previous); previous = next;
      }
      channel.onmessage = event => {
        if (event.data?.kind === 'ping') channel.postMessage({ kind: 'pong', sequence: event.data.sequence,
          sourceNow: performance.now(), sourceOrigin: performance.timeOrigin,
          observedNowStepMs: Number.isFinite(minimumDelta) ? minimumDelta : null });
      };
    });
    result.clockVerification = await viewer.evaluate(async () => {
      const channel = window.avClockChannel = new BroadcastChannel('lumen-test-av-clock'), exchanges = [];
      let minimumDelta = Infinity, previous = performance.now();
      for (let index = 0; index < 10_000; ++index) {
        const next = performance.now(); if (next > previous) minimumDelta = Math.min(minimumDelta, next - previous); previous = next;
      }
      for (let sequence = 0; sequence < 3; ++sequence) {
        exchanges.push(await new Promise((resolve, reject) => {
          const sent = performance.now();
          const timer = setTimeout(() => reject(new Error('Same-context clock channel did not reply')), 2000);
          channel.onmessage = event => {
            const value = event.data;
            if (value?.kind !== 'pong' || value.sequence !== sequence) return;
            const received = performance.now(); clearTimeout(timer);
            const translated = value.sourceNow + (value.sourceOrigin - performance.timeOrigin);
            resolve({ sequence, sent, received, sourceNow: value.sourceNow, sourceOrigin: value.sourceOrigin,
              viewerOrigin: performance.timeOrigin, translated, roundTripMs: received - sent,
              sourceObservedNowStepMs: value.observedNowStepMs,
              insideRoundTrip: translated >= sent && translated <= received });
          };
          channel.postMessage({ kind: 'ping', sequence });
        }));
      }
      return { sharedContext: true, transport: 'same-origin BroadcastChannel', exchanges,
        allInsideRoundTrip: exchanges.every(row => row.insideRoundTrip),
        sourceMonotonic: exchanges.every((row, index) => !index || row.sourceNow >= exchanges[index - 1].sourceNow),
        viewerObservedNowStepMs: Number.isFinite(minimumDelta) ? minimumDelta : null };
    });
    await enableMonitorAudioByKeyboard(viewer);
    result.afterAudioAction = await audioDiagnostic(sender, viewer);
    await viewer.waitForFunction(() => window.monitorSound.read().some(context => context.hasStream && context.state === 'running' && context.peak > .001));
    result.syncGroups = await sender.evaluate(() => {
      const text = window.monitorPeers[0].localDescription?.sdp ?? '';
      const sections = text.split(/(?=^m=)/m);
      const first = kind => sections.filter(section => section.startsWith(`m=${kind} `))
        .map(section => /^a=msid:([^\s]+)/m.exec(section)?.[1]).filter(Boolean);
      const audio = first('audio'), video = first('video');
      // Identifiers are compared locally, never returned or persisted.
      return { audioSectionsWithMsid: audio.length, videoSectionsWithMsid: video.length,
        firstStreamIdsEqual: audio.length && video.length ? audio[0] === video[0] : null };
    });
    await new Promise(resolve => setTimeout(resolve, 30_000));
    result.decodedBefore = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    await viewer.evaluate(startAVSyncObservation); observing = true;
    result.sourceSchedule = await sender.evaluate(scheduleAVSyncSource);
    await new Promise(resolve => setTimeout(resolve, 1000));
    const earlyStarted = performance.now();
    [result.sent, result.received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
    assert.equal(result.received.passiveUIState.canvasEditing, false);
    assert.equal(result.received.passiveUIState.placementBarHidden, true);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, earlyStarted + 60_050 - performance.now())));
    result.metrologyWindowStartDifferenceMs = performance.now() - earlyStarted;
    result.lateDecodedBefore = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    [result.lateSent, result.lateReceived] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
    assert.equal(result.lateReceived.passiveUIState.canvasEditing, false);
    assert.equal(result.lateReceived.passiveUIState.placementBarHidden, true);
    await new Promise(resolve => setTimeout(resolve, 7000));
    result.source = await sender.evaluate(stopAVSyncSource);
    result.observation = await viewer.evaluate(stopAVSyncObservation); observing = false;
    result.decodedAfter = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    const audio = result.observation.audio, video = result.observation.video, source = result.source.pulses;
    result.unmatchedVideoFrames = video.filter((frame, index) => !result.source.frames.some(value =>
      value.frameId === frame.frameId && value.pulseIndex === index)).map(frame => ({ frameId: frame.frameId }));
    result.complete = audio.length === 10 && video.length === 10 && source.every(pulse => Number.isFinite(pulse.flashPerformanceMs))
      && !result.source.overflow && result.unmatchedVideoFrames.length === 0
      && result.observation.processing?.frames > 0 && result.observation.terminalOutputs === 0;
    assert.equal(result.complete, true, 'Ten source flashes, decoded flashes and actual output PCM onsets must be observed');
    result.offsets = audio.map((pulse, index) => {
      const sourceFrame = result.source.frames.find(frame => frame.frameId === video[index].frameId);
      const epochSourceOffsetMs = sourceFrame.performanceMs - source[index].audioSchedulePerformanceEstimateMs;
      const nearSourceOffsetMs = (sourceFrame.audioContextTime - source[index].audioTime) * 1000;
      const sourceInViewerClock = sourceFrame.performanceMs + (result.source.timeOrigin - result.observation.timeOrigin);
      const clockValid = result.clockVerification.allInsideRoundTrip && result.clockVerification.sourceMonotonic
        && result.clockVerification.exchanges.every(row => row.sourceOrigin === result.source.timeOrigin && row.viewerOrigin === result.observation.timeOrigin);
      const videoMinusAudioMs = Number.isFinite(pulse.outputPerformanceEstimateMs)
        ? video[index].expectedDisplayTime - pulse.outputPerformanceEstimateMs : null;
      return { index, frameId: sourceFrame.frameId, sourceFlashMinusScheduledAudioEpochEstimateMs: epochSourceOffsetMs,
        videoMinusAudioOutputEstimateMs: videoMinusAudioMs, sourceFlashClockMinusScheduledAudioMs: nearSourceOffsetMs,
        sourceEpochMinusNearClockPhaseMs: epochSourceOffsetMs - nearSourceOffsetMs,
        contentClockAgeMs: clockValid ? video[index].expectedDisplayTime - sourceInViewerClock : null,
        sourceAdjustedOffsetEstimateMs: videoMinusAudioMs === null ? null : videoMinusAudioMs - nearSourceOffsetMs,
        sourceEpochAdjustedOffsetEstimateMs: videoMinusAudioMs === null ? null : videoMinusAudioMs - epochSourceOffsetMs,
        callbackMinusAudioRenderEstimateMs: video[index].callbackPerformanceMs - pulse.renderPerformanceEstimateMs };
    });
    const intervals = rows => rows.slice(1).map((row, index) => (row.contextTime - rows[index].contextTime) * 1000);
    result.audioIntervalsMs = intervals(audio);
    result.videoIntervalsMs = video.slice(1).map((row, index) => row.expectedDisplayTime - video[index].expectedDisplayTime);
    assert.ok([result.audioIntervalsMs, result.videoIntervalsMs].every(intervals => intervals.every((value, index) =>
      Math.abs(value - (index === 4 ? 57_800 : 800)) < 150)),
      'Count and spacing must support pairing pulses by order; ambiguous matches are unavailable');
    result.outputTimestampAvailable = audio.every(pulse => pulse.outputTimestamp !== null);
    result.rawOffsetGrowthMs = result.outputTimestampAvailable
      ? result.offsets.at(-1).videoMinusAudioOutputEstimateMs - result.offsets[0].videoMinusAudioOutputEstimateMs : null;
    result.offsetGrowthMs = result.outputTimestampAvailable
      ? result.offsets.at(-1).sourceAdjustedOffsetEstimateMs - result.offsets[0].sourceAdjustedOffsetEstimateMs : null;
    const percentile = (values, p) => values.filter(Number.isFinite).sort((a, b) => a - b)[Math.ceil(values.filter(Number.isFinite).length * p) - 1] ?? null;
    result.bursts = [0, 1].map(burst => {
      const rows = result.offsets.slice(burst * 5, burst * 5 + 5);
      return { burst, rawMedianMs: percentile(rows.map(row => row.videoMinusAudioOutputEstimateMs), .5),
        rawP95AbsMs: percentile(rows.map(row => row.videoMinusAudioOutputEstimateMs === null ? null : Math.abs(row.videoMinusAudioOutputEstimateMs)), .95),
        correctedMedianMs: percentile(rows.map(row => row.sourceAdjustedOffsetEstimateMs), .5),
        correctedP95AbsMs: percentile(rows.map(row => row.sourceAdjustedOffsetEstimateMs === null ? null : Math.abs(row.sourceAdjustedOffsetEstimateMs)), .95),
        contentClockAgeP95Ms: percentile(rows.map(row => row.contentClockAgeMs), .95) };
    });
    result.rawBurstMedianGrowthMs = result.outputTimestampAvailable ? result.bursts[1].rawMedianMs - result.bursts[0].rawMedianMs : null;
    result.correctedBurstMedianGrowthMs = result.outputTimestampAvailable ? result.bursts[1].correctedMedianMs - result.bursts[0].correctedMedianMs : null;
    const mappingOffsets = audio.filter(row => row.outputTimestamp).map(row => row.outputTimestamp.performanceTime - row.outputTimestamp.contextTime * 1000);
    result.observedUncertainty = { receiverSampleMs: 1000 / result.observation.sampleRate,
      sourceSampleMs: 1000 / result.source.sampleRate,
      receiverQuantumMs: Math.max(...audio.map(row => row.renderQuantumFrames / row.sampleRate * 1000)),
      rVFCMaxGapMs: result.observation.maxCallbackGapMs,
      outputClockMappingOffsetRangeMs: mappingOffsets.length ? Math.max(...mappingOffsets) - Math.min(...mappingOffsets) : null,
      physicalSystematicError: 'uncalibrated; no invented millisecond bound',
      interpretation: 'Observed sample/quantum/rVFC/mapping variability accompanies raw and corrected estimates; no physical or GPU scanout guarantee. Large raw offset or drift is not excused by source-phase correction.' };
    result.adoptionEligibility = {
      adoptionPass: null, probeCompletenessOnly: result.complete,
      clockTransformVerified: result.offsets.every(row => Number.isFinite(row.contentClockAgeMs)),
      outputTimestampSamples: audio.filter(row => row.outputTimestamp !== null).length,
      nativeTimingCoverage: { early: result.received.presentationObservation.metadataAvailability,
        late: result.lateReceived.presentationObservation.metadataAvailability },
      decodedDimensionsStableWithinRun: [result.lateDecodedBefore, result.decodedAfter]
        .every(value => JSON.stringify(value) === JSON.stringify(result.decodedBefore)),
      measuredFps: { early: { capture: result.sent.frames, receive: result.received.framesReceived,
        video: result.received.presentedFps, surface: result.received.suppliedFps },
        late: { capture: result.lateSent.frames, receive: result.lateReceived.framesReceived,
          video: result.lateReceived.presentedFps, surface: result.lateReceived.suppliedFps } },
      sourcePhaseAgreementEvaluated: false,
      unjudgedReasons: ['Baseline/candidate relative comparison is not performed by this single-arm test',
        'Native captureTime meaning and coverage must match across arms before comparison',
        'Source epoch-extrapolated versus near-audio-clock phase disagreement is recorded but not evaluated'],
      measurementLimits: ['Source audio render-head quantization is not an absolute clock guarantee',
        'Physical systematic error is uncalibrated; this is a limitation, not a new owner-device development gate'],
      engineeringScreen: { ageP95MaxMs: 120, minimumAgeImprovementMs: 50, correctedOffsetMedianAndP95AbsMaxMs: 40,
        rawOffsetAndDriftMustRemainAcceptable: true, minimumDriftSeparationSeconds: 60 },
    };
    result.actualBurstFlashStartDifferenceMs = source[5].flashPerformanceMs - source[0].flashPerformanceMs;
    assert.ok(result.actualBurstFlashStartDifferenceMs >= 60_000 && result.metrologyWindowStartDifferenceMs >= 60_000);
    t.diagnostic(JSON.stringify({ syncGroups: result.syncGroups, complete: result.complete,
      outputTimestampAvailable: result.outputTimestampAvailable, offsetGrowthMs: result.offsetGrowthMs,
      decodedBefore: result.decodedBefore, decodedAfter: result.decodedAfter }));
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')
      && window.captureFixture.audioSources.every(row => row.context.state === 'closed'));
    await viewer.waitForFunction(() => window.monitorSound.sourceReferences().every(row => row.context.state === 'closed'));
    result.mediaCleanupObserved = true;
  } finally {
    if (observing) result.partialObservation = await viewer.evaluate(stopAVSyncObservation).catch(() => null);
    if (!result.source) result.source = await sender.evaluate(stopAVSyncSource).catch(() => null);
    result.finalDiagnostic = await audioDiagnostic(sender, viewer);
    await sender.evaluate(() => window.avClockChannel?.close()).catch(() => {});
    await viewer.evaluate(() => window.avClockChannel?.close()).catch(() => {});
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-av-sync-probe.json'), `${JSON.stringify(result, null, 2)}\n`);
    await context.close();
  }
});

test('native pause and play retain portrait hit bounds and release obsolete video textures', { timeout }, async t => {
  const sender = await newPage();
  const viewer = await newPage();
  const observations = {};
  async function pointerHits(points) {
    const hits = [];
    for (const point of points) {
      await viewer.mouse.move(point.x, point.y);
      await viewer.evaluate(() => {
        window.monitorPointerId = null;
        document.addEventListener('pointerdown', event => { window.monitorPointerId = event.pointerId; }, { once: true, capture: true });
      });
      try {
        await viewer.mouse.down();
        hits.push(await viewer.evaluate(() => document.querySelector('canvas.coast-view').hasPointerCapture(window.monitorPointerId)));
      } finally {
        await viewer.mouse.up();
      }
    }
    return hits;
  }
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.addInitScript(observePeers);
    await viewer.addInitScript(observePeers);
    await viewer.addInitScript(observeVideoTextures);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { Object.assign(window.captureFixture, { mode: 'video-only', width: 180, height: 320 }); });
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const original = await screenPixels(viewer, 'monitor-portrait-before-pause');
    observations.originalFrame = original;
    assert.ok(original.count > 2_000 && Math.abs(original.width / original.height - 180 / 320) < .08);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.edit').click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('move');
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await viewer.waitForFunction(() => {
      const bar = document.querySelector('.exploration-edit-bar');
      return !document.querySelector('dialog.exploration-workspace')?.open
        && bar && !bar.hidden && bar.querySelector(':scope > .exploration-workspace-body')
        && document.querySelector('canvas.coast-view')?.classList.contains('monitor-editing')
        && document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value === 'move'
        && document.pointerLockElement === null;
    });
    await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layoutScreenshot = await viewer.screenshot({
      ...(screenshotDirectory ? { path: join(screenshotDirectory, 'monitor-portrait-hit-layout.png') } : {}),
      fullPage: true, scale: 'css',
    });
    observations.hitLayout = await viewer.evaluate(async ({ original, encoded }) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const sample = document.createElement('canvas');
      sample.width = bitmap.width; sample.height = bitmap.height;
      const context = sample.getContext('2d'); context.drawImage(bitmap, 0, 0); bitmap.close();
      const image = context.getImageData(0, 0, sample.width, sample.height);
      const neighbourhood = point => [-2, 0, 2].flatMap(dy => [-2, 0, 2].map(dx => {
        const x = Math.round(point.x + dx), y = Math.round(point.y + dy), offset = (y * image.width + x) * 4;
        return { canvas: Boolean(document.elementFromPoint(x, y)?.matches('canvas.coast-view')),
          sourcePixel: image.data[offset] >= 180 && image.data[offset + 1] <= 60 && image.data[offset + 2] >= 145 };
      }));
      const offsets = [0, -.1, .1, -.2, .2, -.3, .3, -.4, .4];
      const rows = offsets.map(offset => ({ offset, points: [0, -.42, .42, -.7, .7].map(x => {
        const point = { x: original.x + original.width * x, y: original.y + original.height * offset };
        const element = document.elementFromPoint(point.x, point.y);
        const nearby = neighbourhood(point);
        return { ...point, canvas: Boolean(element?.matches('canvas.coast-view')), targetTag: element?.tagName,
          command: element?.closest('[data-ui-control]')?.dataset.uiControl,
          canvasNeighbourCount: nearby.filter(value => value.canvas).length,
          visibleSourceNeighbourCount: nearby.filter(value => value.canvas && value.sourcePixel).length };
      }) }));
      for (const row of rows) {
        row.insideCanvasCount = row.points.slice(0, 3).filter(point => point.canvas).length;
        row.outsideCanvasCount = row.points.slice(3).filter(point => point.canvas).length;
      }
      const internalExposure = [.15, .5, .85].flatMap(y => [.15, .5, .85].map(x => {
        const point = { x: original.x + original.width * (x - .5), y: original.y + original.height * (y - .5) };
        const nearby = neighbourhood(point);
        return { ...point, canvasNeighbourCount: nearby.filter(value => value.canvas).length,
          visibleSourceNeighbourCount: nearby.filter(value => value.canvas && value.sourcePixel).length };
      }));
      const rectangles = ['canvas.coast-view', 'dialog.exploration-workspace', '.exploration-edit-bar',
        '.exploration-hud', '.exploration-edit-bar > .exploration-workspace-body'].map(selector => {
        const element = document.querySelector(selector), box = element.getBoundingClientRect(), style = getComputedStyle(element);
        return { selector, x: box.x, y: box.y, width: box.width, height: box.height, hidden: element.hidden,
          display: style.display, visibility: style.visibility, pointerEvents: style.pointerEvents };
      });
      return { rows, rectangles, internalExposure, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
        dialogOpen: document.querySelector('dialog.exploration-workspace').open,
        bodyInEditBar: Boolean(document.querySelector('.exploration-edit-bar > .exploration-workspace-body')),
        canvasEditing: document.querySelector('canvas.coast-view').classList.contains('monitor-editing'),
        pointerLocked: document.pointerLockElement !== null,
        selected: rows.find(row => row.points.every(point => point.canvas && point.canvasNeighbourCount === 9)
          && row.points.slice(0, 3).every(point => point.visibleSourceNeighbourCount === 9)) ?? null,
        mode: document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value };
    }, { original, encoded: layoutScreenshot.toString('base64') });
    assert.equal(observations.hitLayout.mode, 'move');
    assert.ok(observations.hitLayout.selected,
      'The completed placement mode must expose one actual canvas row through the portrait surface');
    const points = observations.hitLayout.selected.points.map(({ x, y }) => ({ x, y }));
    observations.regressionSensitivity = {
      axis: 'one selected exposed horizontal line only; vertical bounds are covered separately by CPU pose tests',
      selectedY: points[0].y,
      aspect: 180 / 320, transientDefaultAspect: 16 / 9,
      outsidePointsWithinDefaultWidth: points.slice(3).every(point => Math.abs(point.x - original.x) < original.height * (16 / 9) / 2),
    };
    assert.equal(observations.regressionSensitivity.outsidePointsWithinDefaultWidth, true);
    observations.beforeHits = await pointerHits(points);
    assert.deepEqual(observations.beforeHits, [true, true, true, false, false]);
    observations.beforeTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.ok(observations.beforeTextures.some(row => !row.deleted && row.submissions > 0));
    await viewer.locator(videoSelector).evaluate(video => {
      window.pausedMonitorStream = video.srcObject;
      video.pause();
    });
    await viewer.waitForFunction(() => window.monitorTextureObservation.read().every(row => row.deleted));
    observations.pausedHits = await pointerHits(points);
    observations.pausedPixels = await screenPixels(viewer, 'monitor-portrait-paused-status');
    observations.pausedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.deepEqual(observations.pausedHits, observations.beforeHits, 'Native pause preserves the fitted hit rectangle');
    assert.equal(observations.pausedPixels.count, 0, 'Pause displays status instead of a stale source frame');
    await viewer.locator(videoSelector).evaluate(video => video.play());
    await waitForVideo(viewer, 0, [180, 320]);
    observations.resumedHits = await pointerHits(points);
    observations.resumedPixels = await screenPixels(viewer, 'monitor-portrait-resumed');
    observations.resumedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.deepEqual(observations.resumedHits, observations.beforeHits);
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(observations.resumedPixels[key] - original[key]) <= 4, `Pause/play preserves projected ${key}`);
    }
    assert.equal(await viewer.locator(videoSelector).evaluate(video => video.srcObject === window.pausedMonitorStream
      && video.srcObject.getTracks().every(track => track.readyState === 'live')), true);
    assert.ok(observations.resumedTextures.some(row => !row.deleted && row.submissions > 0));
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    await viewer.waitForFunction(() => window.monitorTextureObservation.read().every(row => row.deleted));
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')
      && window.monitorPeers.every(peer => peer.signalingState === 'closed')), true);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.every(peer => peer.signalingState === 'closed')), true);
    assert.equal((await screenPixels(viewer, 'monitor-portrait-stopped')).count, 0);
    observations.stoppedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    // A short native render window verifies that disposal is not followed by more video uploads.
    await viewer.evaluate(() => new Promise(resolve => {
      let remaining = 5;
      const next = () => --remaining ? requestAnimationFrame(next) : resolve();
      requestAnimationFrame(next);
    }));
    assert.deepEqual(await viewer.evaluate(() => window.monitorTextureObservation.read()), observations.stoppedTextures);
    t.diagnostic('portrait native pause/play: stable hit map, status pixels, texture disposal, live resume and explicit stop passed');
  } finally {
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-playback-stability.json'), `${JSON.stringify(observations, null, 2)}\n`);
    await sender.context().close();
    await viewer.context().close();
  }
});

// Exercise the production diagnostics: one three-second interval includes transport,
// video composition, the main-camera surface draw and distinct VideoTexture versions.
async function measurePipelinePage(page) {
  const sender = new URL(page.url()).searchParams.get('monitor') === 'sender';
  if (sender) {
    const details = page.locator('details').filter({ has: page.locator('[data-monitor-measure-video]') });
    if (!(await details.evaluate(node => node.open))) await details.locator('summary').click();
  } else {
    await openPurpose(page, 'watch');
    await requireView(page, 'watch.session');
  }
  const selectors = sender
    ? { control: '[data-monitor-measure-video]', output: '[data-monitor-video-statistics]' }
    : { control: '[data-ui-control="monitor.video.measure"]', output: '[data-ui-command-status="monitor.video.measure"]' };
  return page.evaluate(async selectors => {
    const control = document.querySelector(selectors.control);
    const output = document.querySelector(selectors.output);
    const started = Date.now();
    const video = document.querySelector('[data-monitor-video]');
    const peer = window.monitorPeers.find(peer => peer.connectionState === 'connected');
    const observeStats = async () => {
      if (!peer) return null;
      const result = {};
      const names = ['timestamp', 'frames', 'framesEncoded', 'framesSent', 'framesReceived', 'framesDecoded',
        'totalEncodeTime', 'totalPacketSendDelay', 'packetsSent', 'jitterBufferDelay', 'jitterBufferTargetDelay',
        'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'totalProcessingDelay', 'totalDecodeTime',
        'freezeCount', 'totalFreezesDuration', 'frameWidth', 'frameHeight', 'width', 'height'];
      const report = await peer.getStats();
      report.forEach(row => {
        if (['audio', 'video'].includes(row.kind) && ['outbound-rtp', 'inbound-rtp'].includes(row.type)) {
          const nativeCodec = report.get(row.codecId);
          if (nativeCodec) {
            const safe = { ...(typeof nativeCodec.mimeType === 'string' ? { mimeType: nativeCodec.mimeType } : {}),
              ...(Number.isFinite(nativeCodec.clockRate) ? { clockRate: nativeCodec.clockRate } : {}),
              ...(Number.isFinite(nativeCodec.channels) ? { channels: nativeCodec.channels } : {}) };
            result.codecs ??= { audio: [], video: [] };
            if (!result.codecs[row.kind].some(value => JSON.stringify(value) === JSON.stringify(safe))) result.codecs[row.kind].push(safe);
          }
        }
        if (row.kind !== 'video' || !['media-source', 'outbound-rtp', 'inbound-rtp'].includes(row.type)) return;
        result[row.type] = Object.fromEntries(names.filter(key => Number.isFinite(row[key])).map(key => [key, row[key]]));
        const codec = report.get(row.codecId);
        if (codec) result[row.type].codec = {
          ...(typeof codec.mimeType === 'string' ? { mimeType: codec.mimeType } : {}),
          ...(Number.isFinite(codec.clockRate) ? { clockRate: codec.clockRate } : {}),
          ...(Number.isFinite(codec.channels) ? { channels: codec.channels } : {}),
        };
      });
      return result;
    };
    const directStatsBefore = await observeStats();
    const observationStarted = performance.now();
    const domQualityBefore = video?.getVideoPlaybackQuality?.();
    let firstObservation;
    let lastObservation;
    let observationCallbacks = 0;
    let observationHandle;
    const metadataAvailability = { captureTime: 0, receiveTime: 0, processingDuration: 0 };
    const captureAges = [], receiveAges = [];
    const observe = (now, metadata) => {
      const frame = { now, frames: metadata.presentedFrames };
      firstObservation ??= frame;
      lastObservation = frame;
      ++observationCallbacks;
      for (const key of Object.keys(metadataAvailability)) {
        if (Number.isFinite(metadata[key])) ++metadataAvailability[key];
      }
      if (Number.isFinite(metadata.expectedDisplayTime) && Number.isFinite(metadata.captureTime)) {
        captureAges.push(metadata.expectedDisplayTime - metadata.captureTime);
      }
      if (Number.isFinite(metadata.expectedDisplayTime) && Number.isFinite(metadata.receiveTime)) {
        receiveAges.push(metadata.expectedDisplayTime - metadata.receiveTime);
      }
      observationHandle = video.requestVideoFrameCallback(observe);
    };
    if (video) observationHandle = video.requestVideoFrameCallback(observe);
    control.click();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Video measurement did not complete')); }, 10_000);
      const observer = new MutationObserver(() => {
        if (control.disabled) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      });
      observer.observe(control, { attributes: true });
    });
    const observationEnded = performance.now();
    const domQualityAfter = video?.getVideoPlaybackQuality?.();
    const domQualityObservation = domQualityBefore && domQualityAfter ? { scope: video.hidden ? 'unavailable-for-hidden-webgl-video' : 'visible-dom', totalDelta: domQualityAfter.totalVideoFrames - domQualityBefore.totalVideoFrames, droppedDelta: domQualityAfter.droppedVideoFrames - domQualityBefore.droppedVideoFrames } : undefined;
    if (observationHandle !== undefined) video.cancelVideoFrameCallback(observationHandle);
    const presentationObservation = video ? {
      elapsedMs: observationEnded - observationStarted, callbacks: observationCallbacks,
      firstDelayMs: firstObservation ? firstObservation.now - observationStarted : undefined,
      lastGapMs: lastObservation ? observationEnded - lastObservation.now : undefined,
      frameSpan: firstObservation && lastObservation ? lastObservation.frames - firstObservation.frames + 1 : 0,
      metadataAvailability,
      captureAgeRangeMs: captureAges.length ? [Math.min(...captureAges), Math.max(...captureAges)] : null,
      receiveAgeRangeMs: receiveAges.length ? [Math.min(...receiveAges), Math.max(...receiveAges)] : null,
      captureAgeP95Ms: captureAges.length ? captureAges.slice().sort((a, b) => a - b)[Math.floor((captureAges.length - 1) * .95)] : null,
      receiveAgeP95Ms: receiveAges.length ? receiveAges.slice().sort((a, b) => a - b)[Math.floor((receiveAges.length - 1) * .95)] : null,
    } : undefined;
    const directStatsAfter = await observeStats();
    const directStageMs = {};
    for (const [type, numerator, denominator, output] of [
      ['outbound-rtp', 'totalEncodeTime', 'framesEncoded', 'encodeMs'],
      ['outbound-rtp', 'totalPacketSendDelay', 'packetsSent', 'packetSendWaitMs'],
      ['inbound-rtp', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferMs'],
      ['inbound-rtp', 'jitterBufferTargetDelay', 'jitterBufferEmittedCount', 'jitterBufferTargetMs'],
      ['inbound-rtp', 'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'jitterBufferMinimumMs'],
      ['inbound-rtp', 'totalProcessingDelay', 'framesDecoded', 'receiveToDecodeMs'],
      ['inbound-rtp', 'totalDecodeTime', 'framesDecoded', 'decodeMs'],
    ]) {
      const before = directStatsBefore?.[type], after = directStatsAfter?.[type];
      if (!before || !after || ![before[numerator], after[numerator], before[denominator], after[denominator]].every(Number.isFinite)) continue;
      const count = after[denominator] - before[denominator], seconds = after[numerator] - before[numerator];
      if (count > 0 && seconds >= 0) directStageMs[output] = seconds * 1000 / count;
    }
    const text = output.textContent;
    const measured = JSON.parse(output.dataset.monitorVideoMeasurement ?? 'null');
    if (!measured) throw new Error('Raw video measurement is unavailable');
    const canvas = document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2');
    const extension = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : '';
    const placementBar = document.querySelector('.exploration-edit-bar');
    const passiveUIState = { canvasEditing: Boolean(canvas?.classList.contains('monitor-editing')),
      placementBarHidden: placementBar?.hidden ?? null,
      placementBarDisplay: placementBar ? getComputedStyle(placementBar).display : null,
      dialogOpen: document.querySelector('dialog.exploration-workspace')?.open ?? null,
      pointerLocked: document.pointerLockElement !== null };
    const graphicsApi = /metal/i.test(renderer) ? 'Metal' : /vulkan/i.test(renderer) ? 'Vulkan' : /opengl/i.test(renderer) ? 'OpenGL' : /d3d/i.test(renderer) ? 'D3D' : 'unknown';
    const backend = /swiftshader|software|llvmpipe/i.test(renderer) ? 'software'
      : /metal|apple|nvidia|amd|intel/i.test(renderer) ? 'hardware' : 'unknown';
    return {
      started, elapsedMs: Date.now() - started, visibility: document.visibilityState, backend, graphicsApi,
      presentationObservation, domQualityObservation, directStatsBefore, directStatsAfter, directStageMs, passiveUIState,
      frames: measured.captureFps, framesEncoded: measured.encodedFps, framesSent: measured.sentFps,
      framesReceived: measured.receivedFps, framesDecoded: measured.decodedFps, presentedFps: measured.presentedFps,
      renderedFps: measured.renderedFps, suppliedFps: measured.suppliedFps, uploadFps: measured.uploadFps, playbackPresentedFps: measured.playbackPresentedFps, playbackDroppedFps: measured.playbackDroppedFps, raw: measured,
      surface: text.includes('（浮遊面）') ? 'floating' : text.includes('（テレビ面）') ? 'television' : 'unavailable',
    };
  }, selectors);
}

test('60fps HD native metadata separates measured delay from frame throughput', {
  timeout: 120_000, skip: process.env.MONITOR_STABILITY_PHASE1 !== '1',
}, async t => {
  const results = [];
  for (const resolution of [[1920, 1080], [3840, 2160]]) {
    const sender = await newPage();
    const viewer = await newPage();
    try {
      await sender.addInitScript(installSyntheticCapture);
      await sender.addInitScript(observePeers);
      await viewer.addInitScript(observePeers);
      await sender.goto(new URL('?monitor=sender', url).href);
      await sender.evaluate(resolution => {
        Object.assign(window.captureFixture, { frameRate: 60, width: resolution[0], height: resolution[1] });
      }, resolution);
      await viewer.goto(url.href);
      await setQuality(viewer, 'light');
      await closeWorkspace(viewer);
      await openView(viewer, 'watch.display');
      await uiControl(viewer, 'monitor.display.visibility').click();
      await requestPairing(sender, viewer);
      await button(sender, 'この視聴先を許可').click();
      await waitForVideo(viewer, 1, null);
      // Fixed preparation is an experimental condition, not an achieved-fps assertion.
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const capture = await sender.evaluate(() => {
        const track = window.captureFixture.streams[0].getVideoTracks()[0];
        const { width, height, frameRate } = track.getSettings();
        return { canvas: [track.canvas.width, track.canvas.height], track: { width, height, frameRate } };
      });
      const [sent, received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
      const decodedResolution = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
      const result = { resolution, requestedFps: 60, warmupSeconds: 10, capture, decodedResolution,
        buildCase: process.env.MONITOR_TEST_CASE ?? 'default', dist: process.env.MONITOR_TEST_DIST ?? 'dist',
        viewport, quality: 'light', content: 'solid field with an 18x22 moving marker',
        sent, received, browser: browser.version(),
        delayScope: 'browser WebRTC capture-time estimate and local receive-time metadata; not independent source pixels or physical display' };
      results.push(result);
      assert.deepEqual(capture.canvas, resolution);
      assert.ok(received.framesReceived > 0 && received.framesDecoded > 0 && received.presentedFps > 0);
      assert.ok(received.renderedFps > 0 && received.suppliedFps > 0);
      assert.ok(received.presentationObservation.callbacks > 0);
      t.diagnostic(JSON.stringify({ resolution, captureFps: sent.frames, receivedFps: received.framesReceived,
        suppliedFps: received.suppliedFps, metadataAvailability: received.presentationObservation.metadataAvailability,
        captureToDisplayEstimateP95Ms: received.raw.captureToDisplayEstimateP95Ms ?? null,
        receiveToDisplayP95Ms: received.raw.receiveToDisplayP95Ms ?? null,
        jitterBufferMs: received.raw.jitterBufferMs ?? null }));
      await button(sender, '共有を停止').click();
      await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    } finally {
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-hd-delay-metadata.json'), `${JSON.stringify({ results }, null, 2)}\n`);
      await sender.context().close();
      await viewer.context().close();
    }
  }
});

test('15 30 and 60fps inputs are measured separately across the native video pipeline', { timeout: 120_000 }, async t => {
  const resolution = (process.env.MONITOR_FRAME_SIZE ?? '320x180').split('x').map(Number);
  assert.ok(resolution.length === 2 && resolution.every(value => Number.isSafeInteger(value) && value > 0 && value <= 3840), 'frame fixture dimensions must be valid');
  const results = [];
  for (const inputFps of [15, 30, 60]) {
    const sender = await newPage();
    const viewer = await newPage();
    try {
      await sender.addInitScript(installSyntheticCapture);
      await sender.addInitScript(observePeers);
      await viewer.addInitScript(observePeers);
      await sender.goto(new URL('?monitor=sender', url).href);
      await viewer.goto(url.href);
      await sender.evaluate(({ fps, resolution }) => {
        Object.assign(window.captureFixture, { frameRate: fps, width: resolution[0], height: resolution[1] });
      }, { fps: inputFps, resolution });
      await closeWorkspace(viewer);
      await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
      await requestPairing(sender, viewer);
      await button(sender, 'この視聴先を許可').click();
      await waitForVideo(viewer, 1, null);
      const captureGeometry = await sender.evaluate(() => {
        const track = window.captureFixture.streams[0].getVideoTracks()[0];
        const settings = track.getSettings();
        return {
          canvas: track.canvas instanceof HTMLCanvasElement ? [track.canvas.width, track.canvas.height] : null,
          settings: [settings.width, settings.height], frameRate: settings.frameRate,
          requestedFrameRate: window.captureFixture.options.video.frameRate,
        };
      });
      assert.deepEqual(captureGeometry.canvas, resolution, 'the actual canvas pixel dimensions must remain identical across rates');
      assert.deepEqual(captureGeometry.settings, resolution, 'native track settings must agree with the actual canvas');
      // Allow the encoder's initial ramp and ICE setup to settle before using cumulative counters.
      const warmupSeconds = Number(process.env.MONITOR_FRAME_WARMUP_SECONDS ?? 2);
      assert.ok(Number.isFinite(warmupSeconds) && warmupSeconds >= 0 && warmupSeconds <= 30);
      // Fixed warm-up is an explicit measurement condition, not a readiness substitute.
      await new Promise(resolve => setTimeout(resolve, warmupSeconds * 1000));
      const encoder = await sender.evaluate(async () => {
        const peer = window.monitorPeers[0];
        const sender = peer.getSenders().find(sender => sender.track.kind === 'video');
        const params = sender.getParameters();
        const stats = await peer.getStats();
        const report = { encodings: params.encodings.map(row => ({
          maxFramerate: row.maxFramerate, scaleResolutionDownBy: row.scaleResolutionDownBy,
          maxBitrate: row.maxBitrate, active: row.active,
        })), source: [], outbound: [] };
        stats.forEach(row => {
          if (row.kind !== 'video') return;
          if (row.type === 'media-source') report.source.push({ width: row.width, height: row.height, framesPerSecond: row.framesPerSecond });
          if (row.type === 'outbound-rtp') report.outbound.push({ codec: stats.get(row.codecId)?.mimeType, width: row.frameWidth, height: row.frameHeight,
            framesPerSecond: row.framesPerSecond, qualityLimitation: row.qualityLimitationReason,
            qualityLimitationDurations: row.qualityLimitationDurations, targetBitrate: row.targetBitrate, powerEfficientEncoder: row.powerEfficientEncoder });
        });
        const paints = window.captureFixture.paintTimes;
        const deltas = paints.slice(1).map((time, index) => time - paints[index]).sort((a, b) => a - b);
        report.paintCadence = deltas.length ? { samples: deltas.length, minMs: deltas[0], medianMs: deltas[Math.floor(deltas.length / 2)], maxMs: deltas.at(-1) } : null;
        return report;
      });
      const [sent, received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
      const stages = { capture: sent.frames, encode: sent.framesEncoded, send: sent.framesSent, receive: received.framesReceived, decode: received.framesDecoded, videoComposition: received.presentedFps, surfaceSupply: received.suppliedFps };
      const frameWindowTolerance = 1000 / Math.min(sent.raw.durationMs, received.raw.durationMs, received.raw.presentationDurationMs);
      const target60Compatible = inputFps === 60 ? Object.values(stages).every(value => Number.isFinite(value) && Math.abs(value - 60) <= frameWindowTolerance) : undefined;
      const decodedResolution = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
      const result = { inputFps, resolution, captureGeometry, decodedResolution, encoder, warmupSeconds, durationMs: 3000, startSkewMs: Math.abs(sent.started - received.started), sent, received, stages, frameWindowTolerance, target60Compatible };
      results.push(result);
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-frame-rates.json'), `${JSON.stringify({ browser: browser.version(), results }, null, 2)}\n`);
      t.diagnostic(JSON.stringify(result));
      assert.ok(sent.frames > inputFps * .65 && sent.frames <= inputFps * 1.2, 'source rate must identify the supplied input');
      assert.ok(sent.framesSent > 0 && received.framesReceived > 0 && received.framesDecoded > 0);
      assert.ok(received.presentedFps > 0 && received.presentedFps <= received.framesDecoded * 1.3);
      assert.equal(received.surface, 'floating');
      assert.ok(received.renderedFps > 0 && received.suppliedFps > 0);
      assert.ok(received.suppliedFps <= received.renderedFps * 1.1, 'reflections and extra passes must not be counted as displayed frames');
      if (inputFps === 60 && process.env.MONITOR_REQUIRE_60_FPS === '1') {
        assert.equal(target60Compatible, true, 'every raw measured stage must match60 within one frame per observation window;56fps is not60');
      }
      assert.ok((await screenPixels(viewer)).count > 2_000, 'the actual scene contains the received video texture');
      assert.equal(await sender.evaluate(() => window.monitorPeers[0].getSenders().find(sender => sender.track.kind === 'video').getParameters().encodings[0].maxFramerate), 60);
      assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getVideoTracks()[0].contentHint), 'motion');
    } finally {
      await sender.context().close();
      await viewer.context().close();
    }
  }
  const high = results.find(row => row.inputFps === 60);
  const low = results.find(row => row.inputFps === 15);
  assert.ok(high.sent.framesSent > low.sent.framesSent * 2, 'the transport must preserve a materially higher rate for the 60fps source');
});

// Direct native DSP evidence complements the built application's RTC/UI cases below.
// The source-server pattern is shared with cinema-audio.test.mjs; it does not expose App state.
test('native residence upmix preserves discrete six channels and measured stereo bass folds', { timeout: 180_000 }, async () => {
  const sourceServer = await createServer({ configFile: false, logLevel: 'error',
    optimizeDeps: { include: ['three'], noDiscovery: true }, server: { host: '127.0.0.1', port: 0, watch: null } });
  let page;
  let result;
  try {
    await sourceServer.listen();
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${sourceServer.httpServer.address().port}/@vite/client`);
    // Fixed same-scene linear prediction c4095396; diagnostic tolerances are not listening evidence.
    // tone row: frequencyHz, predicted summed/left/right dB, preserved first-run summed dB.
    const tonePredictions = [
      { pose: [19.99,1.65,-3.06,0], tones: [
        [31,-1.1287859191374852,-1.1421113198121777,-1.1136594275034435,-5.760378316703024],
        [47,-1.0377076207349218,-1.0583484494200914,-1.0154423944273885,-5.1592205361005625],
        [73,-0.7407957195016214,-0.7859226205280888,-0.7025585335169627,-3.4539246261504757],
        [101,-0.4803503683650435,-0.5007520921718583,-0.4577413232066586,-2.1882932055620476],
        [503,-1.3760263171601694,-1.3734542364205315,-1.3786988427395905,-11.43566101033745],
        [733,-0.8949862754675675,-0.8598209571563752,-0.9431724819664176,-4.626205838598012],
        [1091,1.0282067379964013,1.602352924043691,0.8103969431098004,4.498425081354695],
        [1601,-0.5557946648816077,0.17210292260233595,-2.471018409936869,1.4428347527465295],
        [2347,-0.31102097822079505,-0.6065726795445635,1.1266884342560708,-0.5652396699277081],
        [3169,-0.5283723120910959,-0.4450987522280979,-0.5689804816274642,-2.8103574533713775],
      ] },
      { pose: [18.8,1.65,-3.06,0], tones: [
        [31,-1.190108665528964,-1.200217302649712,-1.1803804316628752,-6.016179571869841],
        [47,-1.051283077741609,-1.0852423540954463,-1.02194951191244,-4.9171802329404874],
        [73,-0.6203756134350816,-0.7826341789405832,-0.5131087663267528,-2.5272599576335164],
        [101,-0.07655555001120767,-0.2369741682864459,0.053563656099608885,0.03578728625926511],
        [503,-1.2262751265765603,-1.093034168542471,-1.8298284236755522,-7.919457245376224],
        [733,-0.08025097247522245,-0.23920481396913604,0.5003966437431996,-0.08504540940709981],
        [1091,0.21990168674763835,-0.1736134576445127,0.38531607474360674,1.5135442547626363],
        [1601,-0.7308864823943018,-0.8421685893149745,-0.29434707758227785,-1.2589571804265072],
        [2347,-0.33594093005723824,-0.5162215068629118,-0.2642763795149704,-1.4240024733317123],
        [3169,-0.6106413741572028,-0.8820310661919932,-0.5084558820675216,-3.035614008731449],
      ] },
      { pose: [21.1,1.65,-2,1.5707963267948966], tones: [
        [31,-0.9542631021817362,-0.7668017747819361,-1.0952695399480192,-4.426796921713356],
        [47,-0.8371392786329173,-0.6163409806165129,-0.9856192717976431,-3.6508995371141193],
        [73,-0.5358892875763236,-0.4311157452075382,-0.5901816237053276,-2.112796752052321],
        [101,-0.16232214389820251,-0.21386306015579615,-0.1158804710857784,-0.4335890104269333],
        [503,-0.518727309407961,-0.6458812198252537,-0.11421099293893004,0.1969511499774047],
        [733,-1.1213364937867227,-0.8408017612086831,-1.1577214922378098,-7.912635475166407],
        [1091,-0.41289321184493843,-0.26261653824128306,-0.4699757525679287,-1.890253251377677],
        [1601,-0.15197453995502663,0.19975708471064055,-0.9659789419646302,1.3632856321615252],
        [2347,0.5417283579501687,-0.2698816955240434,1.704762664933686,3.0465633752115737],
        [3169,-1.0232276564353389,-0.28954566097239,-1.0321169829166004,-6.622197642624442],
      ] },
    ];
    result = await page.evaluate(async tonePredictions => {
      const { MONITOR_SURROUND_PROCESSOR_SOURCE, MONITOR_SURROUND_KERNEL_SOURCE } =
        await import('/src/monitor/monitorSurroundProcessor.ts');
      const level = 10 ** (-12 / 20);
      const energy = values => values.reduce((sum, value) => sum + value * value, 0);
      const rms = values => Math.sqrt(energy(values) / values.length);
      const peak = values => values.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
      const dbRatio = (numerator, denominator) => denominator > 1e-16 ? 10 * Math.log10(Math.max(1e-30, numerator) / denominator) : null;
      const difference = (a, b) => rms(a.map((value, index) => value - b[index]));
      const encodePCM = data => {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        return btoa(binary);
      };
      const configurations = [];
      async function prepare(context) {
        const module = URL.createObjectURL(new Blob([MONITOR_SURROUND_PROCESSOR_SOURCE], { type: 'text/javascript' }));
        try { await context.audioWorklet.addModule(module); } finally { URL.revokeObjectURL(module); }
        const node = new AudioWorkletNode(context, 'monitor-surround', { numberOfInputs: 1, numberOfOutputs: 1,
          outputChannelCount: [6], channelCountMode: 'max', channelInterpretation: 'discrete' });
        configurations.push([node.numberOfInputs, node.numberOfOutputs, node.channelCountMode, node.channelInterpretation]);
        return node;
      }
      function filter(context, type, frequency, q) {
        const node = context.createBiquadFilter();
        node.type = type; node.frequency.value = frequency; node.Q.value = q;
        return node;
      }
      // For Butterworth Q, H2(s)^2+L2(s)^2 is an AP2. Use independent
      // native IIR processing with RBJ sin/cos coefficients, not kernel code.
      // Four native Biquads exceeded the electrical error bound in a separate
      // native/formal accuracy probe; their rendering is not an exact oracle.
      function referenceFold(context, input, merger, channel) {
        const w0 = 2 * Math.PI * 80 / context.sampleRate, alpha = Math.sin(w0) / Math.SQRT2, a0 = 1 + alpha;
        const node = context.createIIRFilter([(1 - alpha) / a0, -2 * Math.cos(w0) / a0, 1],
          [1, -2 * Math.cos(w0) / a0, (1 - alpha) / a0]);
        input.connect(node).connect(merger, 0, channel);
      }
      function formalFoldSine(rate, frequency, start, frames, peak) {
        // Evaluate the analog AP2 at the bilinear-warped input frequency.
        // This does not reuse the native IIR coefficient calculation.
        const x = Math.tan(Math.PI * frequency / rate) / Math.tan(Math.PI * 80 / rate);
        const real = 1 - x * x, imaginary = Math.SQRT2 * x, norm = real * real + imaginary * imaginary;
        const responseReal = (real * real - imaginary * imaginary) / norm, responseImaginary = -2 * real * imaginary / norm;
        return Array.from({ length: frames }, (_, index) => {
          const phase = 2 * Math.PI * frequency * (start + index) / rate;
          return peak * (responseReal * Math.sin(phase) + responseImaginary * Math.cos(phase));
        });
      }
      function legacyLfeCoefficients(rate) {
        // Preserve the legacy API's positive Q in dB, not Butterworth Q.
        const q = 10 ** (Math.SQRT1_2 / 20), w0 = 2 * Math.PI * 120 / rate, alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha;
        return { q, b: [(1 - Math.cos(w0)) / (2 * a0), (1 - Math.cos(w0)) / a0, (1 - Math.cos(w0)) / (2 * a0)],
          a: [1, -2 * Math.cos(w0) / a0, (1 - alpha) / a0] };
      }
      function formalLegacyLfe(rate, frequency, start, frames, peak, impulseFrame, impulseDelta) {
        const { q, b, a } = legacyLfeCoefficients(rate);
        const x = Math.tan(Math.PI * frequency / rate) / Math.tan(Math.PI * 120 / rate);
        const re = 1 - x * x, im = x / q, norm = re * re + im * im;
        const hr = re / norm, hi = -im / norm, radius = Math.sqrt(a[2]), theta = Math.acos(-a[1] / (2 * radius));
        const poleImpulse = n => n < 0 ? 0 : radius ** n * Math.sin((n + 1) * theta) / Math.sin(theta);
        return Array.from({ length: frames }, (_, index) => {
          const frame = start + index, phase = 2 * Math.PI * frequency * frame / rate;
          return peak * (hr * Math.sin(phase) + hi * Math.cos(phase))
            + impulseDelta * b.reduce((sum, coefficient, offset) => sum + coefficient * poleImpulse(frame - impulseFrame - offset), 0);
        });
      }
      async function render(rate, kind, channel = 0, frequency = 1000, sourceLevel = level) {
        const count = kind === 'six' ? 6 : kind === 'mono' ? 1 : 2;
        const frames = Math.round(rate * 2.1);
        const context = new OfflineAudioContext(8, frames, rate);
        const node = await prepare(context);
        const buffer = context.createBuffer(count, frames, rate);
        for (let frame = 0; frame < frames; frame++) {
          const time = frame / rate;
          const tone = sourceLevel * Math.sin(2 * Math.PI * frequency * time);
          const right = kind === 'quadrature' ? sourceLevel * Math.cos(2 * Math.PI * frequency * time)
            : kind === 'ambience' ? sourceLevel * (.6 * Math.sin(2 * Math.PI * 733 * time) + .4 * Math.sin(2 * Math.PI * 1277 * time)) : tone;
          for (let c = 0; c < count; c++) buffer.getChannelData(c)[frame] = kind === 'silence' ? 0
            : kind === 'six' ? c === channel ? tone : 0
            : kind === 'hard-left' ? c === 0 ? tone : 0
            : kind === 'hard-right' ? c === 1 ? tone : 0
            : kind === 'antiphase' && c === 1 ? -tone : c === 1 ? right : tone;
        }
        if (kind === 'six') buffer.getChannelData(channel)[Math.round(rate * 1.25)] = level;
        const source = context.createBufferSource(); source.buffer = buffer;
        const merger = context.createChannelMerger(8); merger.channelInterpretation = 'discrete';
        const split = context.createChannelSplitter(6);
        source.connect(node).connect(split);
        for (let c = 0; c < 6; c++) split.connect(merger, c, c);
        const sourceSplit = context.createChannelSplitter(count); source.connect(sourceSplit);
        const monoInputs = Array.from({ length: count }, (_, c) => {
          const input = context.createGain(); input.channelCount = 1;
          input.channelCountMode = 'explicit'; input.channelInterpretation = 'discrete';
          sourceSplit.connect(input, c); return input;
        });
        let legacyLfeParameters;
        if (kind === 'six') {
          if (channel === 3) {
            const { b, a } = legacyLfeCoefficients(rate), calibrated = context.createIIRFilter(b, a);
            const legacy = filter(context, 'lowpass', 120, Math.SQRT1_2);
            monoInputs[channel].connect(calibrated).connect(merger, 0, 6);
            monoInputs[channel].connect(legacy).connect(merger, 0, 7);
            legacyLfeParameters = { requestedQDb: Math.SQRT1_2, actualQDb: legacy.Q.value, cutoff: legacy.frequency.value };
          } else monoInputs[channel].connect(context.createGain()).connect(merger, 0, 6);
        } else {
          referenceFold(context, monoInputs[0], merger, 6);
          referenceFold(context, monoInputs.at(-1), merger, 7);
        }
        merger.connect(context.destination); source.start();
        const rendered = await context.startRendering();
        const start = rate, end = rate * 2;
        const outputs = Array.from({ length: 6 }, (_, c) => rendered.getChannelData(c).slice(start, end));
        const refs = [6, 7].map(c => rendered.getChannelData(c).slice(start, end));
        const original = buffer.getChannelData(kind === 'hard-right' ? 1 : channel < count ? channel : 0).slice(start, end);
        const metrics = { rate, kind, channel, frequency, sourceSamplePeak: sourceLevel, frames: end - start,
          peaks: outputs.map(peak), rms: outputs.map(rms), finite: outputs.every(data => data.every(Number.isFinite)),
          rearRSSDb: dbRatio(energy(outputs[4]) + energy(outputs[5]), energy(outputs[2])),
          centerVsInputDb: dbRatio(energy(outputs[2]), energy(original)),
          rearVsInputDb: dbRatio(energy(outputs[4]) + energy(outputs[5]), energy(original)) };
        if (kind === 'dualmono' && [20, 80, 1000].includes(frequency)) {
          const formal = formalFoldSine(rate, frequency, start, end - start, sourceLevel);
          metrics.referenceAccuracyRms = refs.map(data => difference(data, formal));
          metrics.referenceAccuracyMaximum = refs.map(data => data.reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - formal[index])), 0));
        }
        if (kind === 'six') {
          metrics.identityError = difference(outputs[channel], refs[0]);
          metrics.crossfeedDb = dbRatio(outputs.reduce((sum, data, c) => sum + (c === channel ? 0 : energy(data)), 0), energy(refs[0]));
          if (channel === 3) {
            const impulseFrame = Math.round(rate * 1.25), delta = buffer.getChannelData(channel)[impulseFrame]
              - sourceLevel * Math.sin(2 * Math.PI * frequency * impulseFrame / rate);
            const formal = formalLegacyLfe(rate, frequency, start, end - start, sourceLevel, impulseFrame, delta);
            metrics.legacyReferenceAccuracyRms = difference(refs[0], formal);
            metrics.legacyReferenceAccuracyMaximum = refs[0].reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - formal[index])), 0);
            metrics.rawNativeBiquadDifferenceRms = difference(outputs[channel], refs[1]);
            metrics.rawNativeBiquadVsCalibratedRms = difference(refs[1], refs[0]);
            metrics.legacyLfeParameters = legacyLfeParameters;
          }
        } else if (kind === 'mono') {
          metrics.foldError = difference(outputs[2].map((value, i) => value + outputs[3][i]), refs[0]);
        } else {
          metrics.foldErrors = [0, 1].map(c => difference(outputs[c].map((value, i) =>
            value + outputs[2][i] / Math.SQRT2 + outputs[3][i]), refs[c]));
          if (kind === 'antiphase') metrics.sideLevelDb = dbRatio(energy(outputs[0]), energy(original));
        }
        if (kind === 'dualmono' || kind === 'mono') {
          metrics.bassGainDb = dbRatio(energy(outputs[3]), energy(original));
          metrics.mainGainDb = dbRatio(energy(kind === 'mono' ? outputs[2]
            : outputs[0].map((value, i) => value + outputs[2][i] / Math.SQRT2)), energy(original));
        }
        if (rate === 48000 && ['mono', 'quadrature', 'antiphase'].includes(kind) && frequency === 1000) {
          metrics.waveform = outputs.map(data => Array.from(data.slice(0, 4096)));
        }
        node.port.close(); node.disconnect(); source.disconnect();
        return metrics;
      }
      const rows = [];
      for (const rate of [44100, 48000]) {
        for (const kind of ['silence', 'mono', 'dualmono', 'hard-left', 'hard-right', 'antiphase', 'quadrature', 'ambience']) {
          rows.push(await render(rate, kind));
        }
        for (let channel = 0; channel < 6; channel++) rows.push(await render(rate, 'six', channel, channel === 3 ? 80 : 1000));
        for (const frequency of [20, 80, 160]) rows.push(await render(rate, 'dualmono', 0, frequency));
        rows.push(await render(rate, 'mono', 0, 80));
        rows.push(await render(rate, 'antiphase', 0, 20));
      }
      const stressRows = [await render(48000, 'dualmono', 0, 1000, 1), await render(48000, 'ambience', 0, 1000, 1)];
      // Cumulative counters are measured over the same production kernel's exact steady sampleframe window.
      // These are browser-main execution statistics, not render-thread CPU measurements.
      const Kernel = new Function(`${MONITOR_SURROUND_KERNEL_SOURCE}; return MonitorSurroundKernel;`)();
      const counters = [];
      for (const kind of ['mono', 'quadrature', 'hard-left']) {
        const rate = 48000, block = 128, kernel = new Kernel(rate);
        const inputs = Array.from({ length: kind === 'mono' ? 1 : 2 }, () => new Float32Array(block));
        const outputs = Array.from({ length: 6 }, () => new Float32Array(block));
        let previous, frame = 0;
        while (frame < rate * 2) {
          if (frame >= rate && !previous) previous = { frames: kernel.processedFrames, limited: kernel.limitedFrames, guard: kernel.guardFrames };
          for (let i = 0; i < block; i++) {
            inputs[0][i] = level * Math.sin(2 * Math.PI * 1000 * (frame + i) / rate);
            if (inputs[1]) inputs[1][i] = kind === 'hard-left' ? 0 : level * Math.cos(2 * Math.PI * 1000 * (frame + i) / rate);
          }
          kernel.process(inputs, outputs); frame += block;
        }
        const frames = kernel.processedFrames - previous.frames;
        counters.push({ kind, frames, limitedRate: (kernel.limitedFrames - previous.limited) / frames,
          guardRate: (kernel.guardFrames - previous.guard) / frames });
      }
      async function transitions() {
        const rate = 48000, context = new OfflineAudioContext(6, rate * 8, rate);
        const node = await prepare(context); node.connect(context.destination);
        const sources = [1, 2, 6].map(count => {
          const source = context.createBufferSource();
          source.buffer = context.createBuffer(count, rate * 8, rate);
          for (let c = 0; c < count; c++) for (let i = 0; i < rate * 8; i++) {
            source.buffer.getChannelData(c)[i] = count === 6 ? c === 3 ? level * Math.sin(2 * Math.PI * 80 * i / rate) : c === 0 ? level : 0
              : count === 1 ? 0 : level * Math.sin(2 * Math.PI * (c ? 733 : 1000) * i / rate);
          }
          source.start(); return source;
        });
        sources[1].connect(node);
        const changes = [];
        let current = sources[1];
        for (const [at, next] of [[1.5, sources[2]], [3, sources[0]], [4.5, null], [6, sources[1]]]) {
          void context.suspend(at).then(() => {
            current?.disconnect(node); next?.connect(node); current = next;
            changes.push({ requested: at, actual: context.currentTime }); return context.resume();
          });
        }
        const rendered = await context.startRendering();
        const samples = Array.from({ length: 6 }, (_, c) => rendered.getChannelData(c));
        const silence = changes.filter(row => row.requested === 3 || row.requested === 4.5).map(row => ({ ...row,
          peak: Math.max(...samples.map(data => peak(data.subarray(Math.ceil((row.actual + 128 / rate) * rate), Math.floor((row.actual + 1.25) * rate))))),
          first50ms: samples.map(data => Array.from(data.slice(Math.round(row.actual * rate), Math.round((row.actual + .05) * rate)))) }));
        node.port.close(); node.disconnect(); sources.forEach(source => source.disconnect());
        const entry = changes.find(row => row.requested === 1.5);
        const rampStart = Math.round(entry.actual * rate);
        const rampEnd = Math.ceil((entry.actual + .005 + 128 / rate) * rate);
        const nativeRamp = { windowSeconds: .005, first50ms: Array.from(samples[0].slice(rampStart, rampStart + rate * .05)),
          settledError: peak(samples[0].slice(rampEnd, rampEnd + rate).map(value => value - level)) };
        return { changes, silence, nativeRamp, scope: 'Actual graph format changes, cleared old stereo/native-LFE state; transition samples separate from steady native identity' };
      }
      // Use the production furniture's emitter objects and unchanged room renderer, not six invented panners.
      const { PerspectiveCamera } = await import('/node_modules/three/build/three.module.js');
      const { FurnitureModel } = await import('/src/coast/world/residence/residenceFurnitureModel.ts');
      const { createResidenceMaterials } = await import('/src/coast/world/residence/residenceMaterials.ts');
      const { addResidenceTheater } = await import('/src/coast/world/residence/residenceTheater.ts');
      const { createResidenceMonitorPlaybackFactory } = await import('/src/coast/world/residence/residenceMonitorAudio.ts');
      const complexAmplitude = (values, frequency, rate) => {
        let real = 0, imaginary = 0;
        for (let frame = 0; frame < values.length; frame++) {
          const angle = 2 * Math.PI * frequency * frame / rate;
          real += values[frame] * Math.cos(angle); imaginary -= values[frame] * Math.sin(angle);
        }
        return { real: 2 * real / values.length, imaginary: 2 * imaginary / values.length };
      };
      const complexPower = value => value.real ** 2 + value.imaginary ** 2;
      const roomLowTones = [[31, 47, 73, 101], [37, 59, 83, 113]];
      const roomMidTones = [[503, 733, 1091, 1601, 2347, 3169], [557, 811, 1237, 1873, 2659, 3529]];
      const roomSignal = (time, independent = 0, quadrature = false) => {
        const wave = quadrature ? Math.cos : Math.sin;
        return roomLowTones[independent].reduce((sum, hz) => sum + .075 * wave(2 * Math.PI * hz * time), 0)
          + roomMidTones[independent].reduce((sum, hz) => sum + .7 / 6 * wave(2 * Math.PI * hz * time), 0);
      };
      const makeRoomSource = (context, seconds, channels = 2) => {
        const source = context.createBufferSource(); source.buffer = context.createBuffer(channels, Math.round(context.sampleRate * seconds), context.sampleRate);
        for (let channel = 0; channel < channels; channel++) {
          const data = source.buffer.getChannelData(channel);
          for (let frame = 0; frame < data.length; frame++) data[frame] = roomSignal(frame / context.sampleRate);
        }
        const maximum = peak(source.buffer.getChannelData(0));
        for (let channel = 0; channel < channels; channel++) {
          const data = source.buffer.getChannelData(channel); for (let frame = 0; frame < data.length; frame++) data[frame] *= level / maximum;
        }
        return source;
      };
      const materials = createResidenceMaterials(), furniture = new FurnitureModel();
      const theater = addResidenceTheater(furniture, materials);
      furniture.finish();
      const renderer = [], roomComparisons = [];
      let branchIntervention, temporal;
      const makeRoomPlayback = (context, destination, pose) => {
        const listener = new PerspectiveCamera(); listener.position.set(...pose.slice(0, 3)); listener.rotation.y = pose[3];
        context.listener.positionX.value = pose[0]; context.listener.positionY.value = pose[1]; context.listener.positionZ.value = pose[2];
        context.listener.forwardX.value = -Math.sin(pose[3]); context.listener.forwardY.value = 0; context.listener.forwardZ.value = -Math.cos(pose[3]);
        const factory = createResidenceMonitorPlaybackFactory({ doorOpenness: () => 1, balconyDoor: () => 0 });
        const emitters = theater.speakers.map((object, channel) => ({ id: ['L', 'R', 'C', 'LFE', 'SL', 'SR'][channel], object,
          band: channel === 3 ? 'lfe' : 'fullrange' }));
        const playback = factory(context, destination, emitters);
        playback.setQuality('high'); playback.update(listener); return playback;
      };
      async function renderCentralBranches() {
        const rate = 48000, context = new OfflineAudioContext(10, Math.round(rate * 2.1), rate);
        const source = makeRoomSource(context, 2.1), node = await prepare(context);
        const split = context.createChannelSplitter(6), merger = context.createChannelMerger(10);
        merger.channelInterpretation = 'discrete'; source.connect(node).connect(split);
        const names = ['full', 'front', 'center', 'sub'];
        const playbacks = names.map((name, branch) => {
          const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
          const ears = context.createChannelSplitter(2); destination.connect(ears);
          for (let ear = 0; ear < 2; ear++) ears.connect(merger, ear, branch * 2 + ear);
          const playback = makeRoomPlayback(context, destination, [19.99, 1.65, -3.06, 0]);
          for (let channel = 0; channel < 6; channel++) {
            if (name === 'full' || name === 'front' && channel < 2 || name === 'center' && channel === 2 || name === 'sub' && channel === 3) {
              split.connect(playback.inputs[channel], channel);
            }
          }
          return playback;
        });
        split.connect(merger, 2, 8); split.connect(merger, 3, 9);
        merger.connect(context.destination); source.start();
        const buffer = await context.startRendering();
        const channels = Array.from({ length: 10 }, (_, channel) => buffer.getChannelData(channel).slice(rate, 2 * rate));
        const parts = Object.fromEntries(names.map((name, branch) => [name, [channels[branch * 2], channels[branch * 2 + 1]]]));
        const reconstructed = [0, 1].map(ear => parts.front[ear].map((value, frame) => value + parts.center[ear][frame] + parts.sub[ear][frame]));
        const tones = [...roomLowTones[0], ...roomMidTones[0]].map(frequency => {
          const values = Object.fromEntries(names.map(name => [name, parts[name].map(data => complexAmplitude(data, frequency, rate))]));
          const cross = (a, b) => 2 * (a.real * b.real + a.imaginary * b.imaginary);
          return { frequency, branches: values, crossPower: [0, 1].map(ear => ({
            frontCenter: cross(values.front[ear], values.center[ear]), frontSub: cross(values.front[ear], values.sub[ear]),
            centerSub: cross(values.center[ear], values.sub[ear]) })) };
        });
        const result = { sourceChannels: 2, pose: [19.99, 1.65, -3.06, 0], sampleRate: rate, window: [1, 2],
          roles: names.map(name => ({ name, rms: parts[name].map(rms), peak: parts[name].map(peak), finite: parts[name].every(data => data.every(Number.isFinite)) })),
          stemRms: { center: rms(channels[8]), redirectedBass: rms(channels[9]) },
          reconstructionRms: reconstructed.map((data, ear) => difference(data, parts.full[ear])), tones,
          waveform: { encoding: 'base64-native-Float32', littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
            sampleRate: rate, framesPerChannel: rate, labels: [...names.flatMap(name => [name + '-left', name + '-right']), 'center-stem', 'bass-stem'], channels: channels.map(encodePCM) },
          scope: 'Actual selective connections from one production worklet into four copies of the same room factory; no saved-PCM counterfactual or replacement of the live app' };
        playbacks.forEach(playback => playback.dispose()); node.port.close(); node.disconnect(); source.disconnect(); split.disconnect();
        return result;
      }
      async function renderCoherence() {
        const rate = 48000, frames = rate * 8, context = new OfflineAudioContext(31, frames, rate);
        const source = context.createBufferSource(); source.buffer = context.createBuffer(2, frames, rate);
        const stages = ['dualmono', 'quadrature', 'independent', 'hard-left', 'dualmono'];
        const changeTimes = [2, 3.5, 5, 6.5];
        const tables = stages.map(name => {
          const pair = [0, 1].map(channel => Float32Array.from({ length: rate }, (_, frame) =>
            name === 'hard-left' && channel === 1 ? 0 : roomSignal(frame / rate, name === 'independent' ? channel : 0, name === 'quadrature' && channel === 1)));
          const maximum = Math.max(...pair.map(peak));
          pair.forEach(data => { for (let frame = 0; frame < data.length; frame++) data[frame] *= level / maximum; }); return pair;
        });
        for (let frame = 0; frame < frames; frame++) {
          const time = frame / rate; let stage = 0;
          while (stage < changeTimes.length && time >= changeTimes[stage]) stage++;
          const transitionStart = stage ? changeTimes[stage - 1] : -1;
          const fraction = stage && time < transitionStart + .1 ? (time - transitionStart) / .1 : 1;
          const weight = .5 - .5 * Math.cos(Math.PI * fraction);
          for (let channel = 0; channel < 2; channel++) {
            const next = tables[stage][channel][frame % rate], previous = tables[Math.max(0, stage - 1)][channel][frame % rate];
            source.buffer.getChannelData(channel)[frame] = stage && fraction < 1 ? previous * (1 - weight) + next * weight : next;
          }
        }
        const node = await prepare(context), split = context.createChannelSplitter(6), sourceSplit = context.createChannelSplitter(2);
        const merger = context.createChannelMerger(31); merger.channelInterpretation = 'discrete';
        source.connect(node).connect(split); source.connect(sourceSplit);
        const wire = (from, output, slot) => {
          const mono = context.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'discrete';
          from.connect(mono, output); mono.connect(merger, 0, slot);
          for (const [offset, low, high] of [[8, 20, 125], [16, 125, 4000]]) mono
            .connect(filter(context, 'highpass', low, -3.010299956639812))
            .connect(filter(context, 'lowpass', high, -3.010299956639812)).connect(merger, 0, offset + slot);
        };
        wire(sourceSplit, 0, 0); wire(sourceSplit, 1, 1); wire(split, 2, 2); wire(split, 3, 3);
        const playbacks = [0, 1].map(branch => {
          const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
          const ears = context.createChannelSplitter(2); destination.connect(ears);
          for (let ear = 0; ear < 2; ear++) wire(ears, ear, 4 + branch * 2 + ear);
          return makeRoomPlayback(context, destination, [19.99, 1.65, -3.06, 0]);
        });
        for (let channel = 0; channel < 6; channel++) split.connect(playbacks[0].inputs[channel], channel);
        const legacy = context.createGain(); legacy.channelCount = 6; legacy.channelCountMode = 'explicit'; legacy.channelInterpretation = 'speakers';
        const legacySplit = context.createChannelSplitter(6), oldLfe = filter(context, 'lowpass', 120, Math.SQRT1_2);
        source.connect(legacy).connect(legacySplit);
        for (let channel = 0; channel < 6; channel++) {
          if (channel === 3) legacySplit.connect(oldLfe, channel).connect(playbacks[1].inputs[channel]);
          else legacySplit.connect(playbacks[1].inputs[channel], channel);
        }
        const monoSources = [0, 1].map(channel => {
          const mono = context.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit';
          sourceSplit.connect(mono, channel); referenceFold(context, mono, merger, 24 + channel); return mono;
        });
        split.connect(merger, 0, 26); split.connect(merger, 1, 27); split.connect(merger, 4, 28); split.connect(merger, 5, 29);
        const mid = context.createGain(); mid.channelCount = 1; mid.channelCountMode = 'explicit';
        monoSources.forEach(input => { const half = context.createGain(); half.gain.value = .5; input.connect(half).connect(mid); });
        const quarter = context.createGain(); quarter.gain.value = .25;
        mid.connect(filter(context, 'lowpass', 80, -3.010299956639812))
          .connect(filter(context, 'lowpass', 80, -3.010299956639812)).connect(quarter).connect(merger, 0, 30);
        merger.connect(context.destination); source.start();
        const buffer = await context.startRendering();
        const data = Array.from({ length: 31 }, (_, channel) => buffer.getChannelData(channel));
        const windows = [{ kind: 'steady', stage: 'dualmono-initial', start: 1, end: 2 }];
        changeTimes.forEach((time, index) => {
          windows.push({ kind: 'transition', stage: stages[index] + '-to-' + stages[index + 1], start: time, end: time + .25 });
          windows.push({ kind: 'steady', stage: stages[index + 1], start: time + .5, end: time + 1.5 });
        });
        const envelopes = [];
        const powerWindow = (channels, first, end) => channels.reduce((total, channel) => total + energy(data[channel].subarray(first, end)), 0);
        for (const [band, offset] of [['low20to125', 8], ['mid125to4000', 16]]) {
          for (let first = rate; first + rate * .1 <= frames; first += rate * .02) {
            const end = first + rate * .1, reference = powerWindow([offset + 6, offset + 7], first, end);
            const candidate = powerWindow([offset + 4, offset + 5], first, end), legacyRms = Math.sqrt(reference / (2 * (end - first)));
            envelopes.push({ band, firstFrame: first, endFrame: end, legacyRms,
              sourceRms: Math.sqrt(powerWindow([offset, offset + 1], first, end) / (2 * (end - first))),
              centerRms: Math.sqrt(powerWindow([offset + 2], first, end) / (end - first)),
              bassRms: Math.sqrt(powerWindow([offset + 3], first, end) / (end - first)),
              candidateRms: Math.sqrt(candidate / (2 * (end - first))),
              ratioDb: Number.isFinite(legacyRms) && Number.isFinite(candidate) && legacyRms >= .001 ? dbRatio(candidate, reference) : null,
              missingReason: !Number.isFinite(legacyRms) || !Number.isFinite(candidate) ? 'non-finite-band-power'
                : legacyRms >= .001 ? null : 'legacy-band-rms-below-.001' });
          }
        }
        const nativeWaveform = [0, 1, 2, 3, 4, 5, 6, 7].map(channel => encodePCM(data[channel]));
        const result = { sampleRate: rate, frames, sourceChannels: 2, smoothingSeconds: .1, sourcePeakLimit: level,
          sourcePeaks: [peak(data[0]), peak(data[1])], nativeInternalG: null, windows, envelopes,
          windowMetrics: windows.map(window => {
            const first = Math.round(window.start * rate), end = Math.round(window.end * rate);
            return { ...window, frames: end - first,
              sourcePeak: Math.max(peak(data[0].subarray(first, end)), peak(data[1].subarray(first, end))),
              earPeaks: [4, 5].map(channel => peak(data[channel].subarray(first, end))),
              feedPeaks: [26, 27, 2, 3, 28, 29].map(channel => peak(data[channel].subarray(first, end))) };
          }),
          foldErrors: [0, 1].map(ear => difference(data[26 + ear].slice(rate).map((value, i) => value + data[2][i + rate] / Math.SQRT2 + data[3][i + rate]), data[24 + ear].slice(rate))),
          redirectedBassReferenceError: difference(data[3].slice(rate), data[30].slice(rate)),
          finite: data.every(channel => channel.every(Number.isFinite)),
          waveform: { encoding: 'base64-native-Float32', littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
            labels: ['source-left', 'source-right', 'center-stem', 'bass-stem', 'candidate-left', 'candidate-right', 'legacy-left', 'legacy-right'], channels: nativeWaveform },
          scope: 'Same native worklet/node and actual production room, smooth source morph; input-driven changes versus legacy measured separately. Internal g/counters require separately labeled Node same-kernel replay.' };
        playbacks.forEach(playback => playback.dispose()); node.port.close(); node.disconnect(); source.disconnect(); split.disconnect(); legacy.disconnect(); legacySplit.disconnect();
        return result;
      }
      try {
        for (const pose of [[19.99, 1.65, -3.06, 0], [18.8, 1.65, -3.06, 0], [21.1, 1.65, -2, Math.PI / 2]]) {
          for (const stimulus of ['six', 'mono', 'dualmono', 'hard-left', 'hard-right', 'antiphase', 'independent']) {
            const rate = 48000, outputChannels = stimulus === 'six' ? 4 : 12;
            const context = new OfflineAudioContext(outputChannels, rate * 2.1, rate);
            const listener = new PerspectiveCamera(); listener.position.set(...pose.slice(0, 3)); listener.rotation.y = pose[3];
            context.listener.positionX.value = pose[0]; context.listener.positionY.value = pose[1]; context.listener.positionZ.value = pose[2];
            context.listener.forwardX.value = -Math.sin(pose[3]); context.listener.forwardY.value = 0; context.listener.forwardZ.value = -Math.cos(pose[3]);
            const factory = createResidenceMonitorPlaybackFactory({ doorOpenness: () => 1, balconyDoor: () => 0 });
            const emitters = theater.speakers.map((object, channel) => ({ id: ['L', 'R', 'C', 'LFE', 'SL', 'SR'][channel], object,
              band: channel === 3 ? 'lfe' : 'fullrange' }));
            const merger = context.createChannelMerger(outputChannels); merger.channelInterpretation = 'discrete';
            const destinations = [0, 1].map(branch => {
              const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
              const split = context.createChannelSplitter(2); destination.connect(split);
              for (let ear = 0; ear < 2; ear++) {
                const offset = branch * (stimulus === 'six' ? 2 : 6);
                split.connect(merger, ear, offset + ear);
                if (stimulus !== 'six') for (const [index, low, high] of [[1, 20, 125], [2, 125, 4000]]) {
                  const input = context.createGain(); input.channelCount = 1; input.channelCountMode = 'explicit';
                  split.connect(input, ear);
                  input.connect(filter(context, 'highpass', low, -3.010299956639812))
                    .connect(filter(context, 'lowpass', high, -3.010299956639812)).connect(merger, 0, offset + index * 2 + ear);
                }
              }
              return destination;
            });
            const playbacks = destinations.map(destination => factory(context, destination, emitters));
            const sourceChannels = stimulus === 'six' ? 6 : stimulus === 'mono' ? 1 : 2;
            const source = context.createBufferSource(); source.buffer = context.createBuffer(sourceChannels, rate * 2.1, rate);
            const frequencies = [503, 701, 997, 40, 1301, 1601];
            const signal = roomSignal;
            for (let channel = 0; channel < sourceChannels; channel++) for (let frame = 0; frame < source.buffer.length; frame++) {
              const time = frame / rate, data = source.buffer.getChannelData(channel);
              data[frame] = stimulus === 'six' ? .04 * Math.sin(2 * Math.PI * frequencies[channel] * time)
                : stimulus === 'hard-left' && channel === 1 || stimulus === 'hard-right' && channel === 0 ? 0
                : stimulus === 'antiphase' && channel === 1 ? -signal(time, 0) : signal(time, stimulus === 'independent' ? channel : 0);
            }
            const inputPeak = Math.max(...Array.from({ length: sourceChannels }, (_, channel) => peak(source.buffer.getChannelData(channel))));
            if (stimulus !== 'six') for (let channel = 0; channel < sourceChannels; channel++) {
              const data = source.buffer.getChannelData(channel);
              for (let frame = 0; frame < data.length; frame++) data[frame] *= level / inputPeak;
            }
            const processed = await prepare(context), splitProcessed = context.createChannelSplitter(6);
            source.connect(processed).connect(splitProcessed);
            const legacy = context.createGain(); legacy.channelCount = 6; legacy.channelCountMode = 'explicit'; legacy.channelInterpretation = 'speakers';
            const splitLegacy = context.createChannelSplitter(6), nativeLFE = filter(context, 'lowpass', 120, Math.SQRT1_2);
            source.connect(legacy).connect(splitLegacy);
            for (let channel = 0; channel < 6; channel++) {
              splitProcessed.connect(playbacks[0].inputs[channel], channel);
              if (channel === 3) splitLegacy.connect(nativeLFE, channel).connect(playbacks[1].inputs[channel]);
              else splitLegacy.connect(playbacks[1].inputs[channel], channel);
            }
            playbacks.forEach(playback => { playback.setQuality('high'); playback.update(listener); });
            merger.connect(context.destination); source.start();
            const buffer = await context.startRendering();
            const candidate = [0, 1].map(channel => buffer.getChannelData(channel).slice(rate, rate * 2));
            const baselineOffset = stimulus === 'six' ? 2 : 6;
            const baseline = [0, 1].map(ear => buffer.getChannelData(baselineOffset + ear).slice(rate, rate * 2));
            if (stimulus === 'six') renderer.push({ sourceChannels: 6, emitterNames: theater.speakers.map(object => object.name), pose,
              rms: candidate.map(rms), peak: candidate.map(peak), finite: candidate.every(data => data.every(Number.isFinite)),
              legacyDifferenceRms: candidate.map((data, ear) => difference(data, baseline[ear])),
              waveform: candidate.map(data => Array.from(data.slice(0, 8192))),
              scope: 'Real Buffer6 into production theater emitters and production residence room/HRTF renderer, separately from RTC' });
            else {
              const measure = channels => {
                const powers = channels.map(energy), power = powers[0] + powers[1];
                const cross = channels[0].reduce((sum, value, frame) => sum + value * channels[1][frame], 0);
                return { power, rms: channels.map(rms), peak: channels.map(peak), combinedRms: Math.sqrt(power / (2 * rate)),
                  ildDb: powers.every(value => value > 1e-16) ? 10 * Math.log10(powers[0] / powers[1]) : null,
                  correlation: powers.every(value => value > 1e-16) ? cross / Math.sqrt(powers[0] * powers[1]) : null,
                  finite: channels.every(data => data.every(Number.isFinite)) };
              };
              const bands = {};
              for (const [name, index] of [['full', 0], ['low20to125', 1], ['mid125to4000', 2]]) {
                const next = [0, 1].map(ear => buffer.getChannelData(index * 2 + ear).slice(rate, rate * 2));
                const old = [0, 1].map(ear => buffer.getChannelData(6 + index * 2 + ear).slice(rate, rate * 2));
                const nextMetrics = measure(next), oldMetrics = measure(old);
                bands[name] = { candidate: nextMetrics, legacy: oldMetrics,
                  powerRatioDb: nextMetrics.power > 1e-16 && oldMetrics.power > 1e-16 ? 10 * Math.log10(nextMetrics.power / oldMetrics.power) : null };
              }
              const mid = bands.mid125to4000;
              const prediction = tonePredictions.find(row => row.pose.every((value, index) => value === pose[index]));
              const tones = stimulus === 'dualmono' ? prediction.tones.map(([frequency, expectedSumDb, expectedLeftDb, expectedRightDb, priorSumDb]) => {
                const next = candidate.map(data => complexAmplitude(data, frequency, rate));
                const old = baseline.map(data => complexAmplitude(data, frequency, rate));
                const nextPower = next.map(complexPower), oldPower = old.map(complexPower);
                const ratios = oldPower.map((value, ear) => value > 1e-16 ? dbRatio(nextPower[ear], value) : null);
                const sumDb = oldPower[0] + oldPower[1] > 1e-16 ? dbRatio(nextPower[0] + nextPower[1], oldPower[0] + oldPower[1]) : null;
                return { frequency, candidate: next, legacy: old, summedEarRatioDb: sumDb, perEarRatioDb: ratios,
                  phaseDifferenceDegrees: next.map((value, ear) => nextPower[ear] > 1e-16 && oldPower[ear] > 1e-16
                    ? Math.atan2(value.imaginary * old[ear].real - value.real * old[ear].imaginary,
                    value.real * old[ear].real + value.imaginary * old[ear].imaginary) * 180 / Math.PI : null),
                  expectedSummedEarRatioDb: expectedSumDb, expectedPerEarRatioDb: [expectedLeftDb, expectedRightDb],
                  predictionDifferenceDb: sumDb === null ? null : sumDb - expectedSumDb,
                  perEarPredictionDifferenceDb: ratios.map((value, ear) => value === null ? null : value - [expectedLeftDb, expectedRightDb][ear]),
                  priorMeasuredSummedEarRatioDb: priorSumDb, improvementDb: sumDb === null ? null : sumDb - priorSumDb };
              }) : [];
              roomComparisons.push({ stimulus, sourceChannels, sourceSamplePeak: level, pose,
                sameGain: destinations[0].gain.value === destinations[1].gain.value ? destinations[0].gain.value : null,
                window: { warmupSeconds: 1, steadySeconds: 1, startFrame: rate, endFrame: 2 * rate },
                bandDefinition: 'Identical native two-pole Butterworth highpass and lowpass at each named edge; sloped passbands, not rectangular spectral bins',
                bands, tones, midIldDifferenceDb: mid.candidate.ildDb !== null && mid.legacy.ildDb !== null ? mid.candidate.ildDb - mid.legacy.ildDb : null,
                sameMidIldSign: mid.candidate.ildDb !== null && mid.legacy.ildDb !== null && Math.abs(mid.legacy.ildDb) > 1e-6
                  ? Math.sign(mid.candidate.ildDb) === Math.sign(mid.legacy.ildDb) : null,
                waveform: { encoding: 'base64-native-Float32', sampleRate: rate, framesPerEar: rate,
                  littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
                  candidate: candidate.map(encodePCM), legacy: baseline.map(encodePCM) },
                scope: 'Unweighted summed-ear power/RMS level proxy, not LUFS or perceived loudness; room/HRTF output and localization proxy, not human clarity judgment' });
            }
            playbacks.forEach(playback => { playback.dispose(); playback.dispose(); });
            processed.port.close(); processed.disconnect(); source.disconnect(); legacy.disconnect(); splitLegacy.disconnect(); splitProcessed.disconnect();
          }
        }
        branchIntervention = await renderCentralBranches();
        temporal = await renderCoherence();
      } finally { theater.screen.geometry.dispose(); theater.screen.material.dispose(); furniture.dispose(); materials.dispose(); }
      const performanceRows = [];
      for (const rate of [44100, 48000, 96000]) for (const channels of [1, 2, 6]) {
        const blockFrames = 128, kernel = new Kernel(rate);
        const input = Array.from({ length: channels }, (_, channel) => Float32Array.from({ length: blockFrames },
          (_, frame) => level * Math.sin(2 * Math.PI * (503 + channel * 198) * frame / rate)));
        const output = Array.from({ length: 6 }, () => new Float32Array(blockFrames));
        for (let block = 0; block < 128; block++) kernel.process(input, output);
        const clockSteps = []; let previousClock = performance.now();
        for (let attempt = 0; attempt < 10000 && clockSteps.length < 16; attempt++) {
          const clock = performance.now(); if (clock > previousClock) clockSteps.push(clock - previousClock); previousClock = clock;
        }
        const clockStepMs = clockSteps.length ? Math.min(...clockSteps) : null;
        const times = [];
        for (let block = 0; block < 512; block++) {
          const start = performance.now(); kernel.process(input, output); times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        performanceRows.push({ rate, channels, blockFrames, samples: times.length,
          p95Ms: times[Math.ceil(times.length * .95) - 1], maxMs: times.at(-1),
          observedClockStepMs: clockStepMs,
          p95ConservativeUpperMs: clockStepMs !== null ? times[Math.ceil(times.length * .95) - 1] + clockStepMs : null,
          budgetMs: Math.min(.5, .2 * blockFrames / rate * 1000),
          scope: 'Same production kernel on browser main thread; clock quantization retained, not real AudioWorklet render-thread CPU' });
      }
      const impulses = [];
      for (const channels of [1, 2, 6]) {
        const rate = 48000, frames = rate * 2.1, sourceFrame = Math.round(rate * 1.25);
        const context = new OfflineAudioContext(6, frames, rate), node = await prepare(context);
        const source = context.createBufferSource(); source.buffer = context.createBuffer(channels, frames, rate);
        source.buffer.getChannelData(0)[sourceFrame] = level;
        source.connect(node).connect(context.destination); source.start();
        const rendered = await context.startRendering(), mainChannel = channels === 1 ? 2 : 0;
        const data = rendered.getChannelData(mainChannel);
        const first = data.findIndex(value => Math.abs(value) > 1e-8);
        const tail = data.slice(sourceFrame, sourceFrame + Math.round(rate * .05));
        let maximumFrame = 0;
        for (let frame = 1; frame < tail.length; frame++) if (Math.abs(tail[frame]) > Math.abs(tail[maximumFrame])) maximumFrame = frame;
        const total = energy(tail), centroid = total > 1e-16 ? tail.reduce((sum, value, frame) => sum + frame * value * value, 0) / total : null;
        impulses.push({ sourceChannels: channels, rate, sourceFrame, mainChannel, firstOutputFrame: first,
          addedBulkSamples: first >= 0 ? first - sourceFrame : null, peakLagSamples: maximumFrame, energyCentroidSamples: centroid,
          budgetFrames: 128, first50ms: Array.from(tail),
          scope: 'Native electrical impulse onset measures bulk scheduling/queue delay; peak/centroid include causal IIR phase, rear intentional delays and room/HRTF are separate' });
        source.disconnect(); node.disconnect(); node.port.close();
      }
      return { rows, stressRows, counters, renderer, roomComparisons, branchIntervention, temporal, performanceRows, impulses, configurations, transitions: await transitions(), scope: 'Native OfflineAudioContext electrical feeds; direct Buffer6 is distinct from WebRTC channel delivery',
        renderThreadCPU: null, humanListening: 'unjudged', sourceSamplePeak: level,
        electricalFoldReference: { type: 'native-IIR-AP2', productionKernelReused: false,
          identity: 'H2(s)^2+L2(s)^2=(s^2-sqrt(2)*s+1)/(s^2+sqrt(2)*s+1)',
          coefficients: 'RBJ APF normalized sin/cos; accuracy checked against independently evaluated bilinear analog response',
          sources: ['https://www.w3.org/TR/audio-eq-cookbook/', 'https://www.w3.org/TR/2021/REC-webaudio-20210617/#IIRFilterNode'] },
        legacyLfeReference: { type: 'native-IIR-LP2', cutoff: 120, requestedQDb: Math.SQRT1_2,
          formalQ: 10 ** (Math.SQRT1_2 / 20), productionKernelReused: false,
          accuracy: 'Independent analog-bilinear tone plus conjugate-pole impulse response',
          rawNativeBiquad: 'Measured separately; no below-1e-6 claim for raw native rendering' } };
    }, tonePredictions);
    // Replay the actual native source samples in Node, without adding worklet messages or product APIs.
    const { MONITOR_SURROUND_KERNEL_SOURCE } = await import('../src/monitor/monitorSurroundProcessor.ts');
    const NodeKernel = new Function(`${MONITOR_SURROUND_KERNEL_SOURCE}; return MonitorSurroundKernel;`)();
    const decode = encoded => {
      const bytes = Buffer.from(encoded, 'base64');
      return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    };
    const temporal = result.temporal;
    assert.equal(temporal.waveform.littleEndian, new Uint8Array(new Uint32Array([1]).buffer)[0] === 1);
    const native = temporal.waveform.channels.map(decode), kernel = new NodeKernel(temporal.sampleRate);
    const predicted = [new Float32Array(temporal.frames), new Float32Array(temporal.frames)];
    const scratch = Array.from({ length: 6 }, () => new Float32Array(128));
    const boundaries = [...new Set([0, temporal.frames, ...temporal.windows.flatMap(window =>
      [Math.round(window.start * temporal.sampleRate), Math.round(window.end * temporal.sampleRate)])])].sort((a, b) => a - b);
    const snapshots = new Map(), curve = [];
    const snapshot = frame => ({ frame, processedFrames: kernel.processedFrames, limitedFrames: kernel.limitedFrames,
      guardFrames: kernel.guardFrames, predictedG: Number.isFinite(kernel.centerGain) ? kernel.centerGain : null });
    let frame = 0, boundary = 1; snapshots.set(0, snapshot(0));
    while (frame < temporal.frames) {
      const length = Math.min(128, temporal.frames - frame, boundaries[boundary] - frame);
      const output = scratch.map(channel => channel.subarray(0, length));
      kernel.process([native[0].subarray(frame, frame + length), native[1].subarray(frame, frame + length)], output);
      predicted[0].set(output[2], frame); predicted[1].set(output[3], frame); frame += length;
      curve.push({ frame, predictedG: Number.isFinite(kernel.centerGain) ? kernel.centerGain : null });
      if (frame === boundaries[boundary]) { snapshots.set(frame, snapshot(frame)); boundary++; }
    }
    const errorRms = (a, b, first) => {
      let sum = 0; for (let index = first; index < a.length; index++) sum += (a[index] - b[index]) ** 2;
      return Math.sqrt(sum / (a.length - first));
    };
    temporal.nodeKernelPrediction = { scope: 'Node same production kernel replay of actual native source Float32; g and counter values are predictions, not observed render-thread state',
      curve, processedFrames: kernel.processedFrames,
      nativeStemDifferenceRms: predicted.map((data, index) => errorRms(data, native[index + 2], temporal.sampleRate)),
      windows: temporal.windows.map(window => {
        const first = Math.round(window.start * temporal.sampleRate), end = Math.round(window.end * temporal.sampleRate);
        const before = snapshots.get(first), after = snapshots.get(end), frames = end - first;
        return { ...window, frames, limitedRate: (after.limitedFrames - before.limitedFrames) / frames,
          guardRate: (after.guardFrames - before.guardFrames) / frames, predictedGStart: before.predictedG, predictedGEnd: after.predictedG };
      }) };
    assert.ok(result.configurations.length > 30);
    for (const configuration of result.configurations) assert.deepEqual(configuration, [1, 1, 'max', 'discrete']);
    const referenceAccuracy = result.rows.filter(row => row.referenceAccuracyRms);
    assert.equal(referenceAccuracy.length, 6, 'both rates validate the native reference at20/80/1000Hz');
    assert.ok(referenceAccuracy.every(row => row.referenceAccuracyRms.length === 2 && row.referenceAccuracyRms.every(error => error <= 2e-6)),
      'the independent native reference must satisfy the original electrical bound against formal response');
    const legacyReferenceAccuracy = result.rows.filter(row => row.legacyReferenceAccuracyRms !== undefined);
    assert.equal(legacyReferenceAccuracy.length, 2, 'both sample rates validate the formal legacy LFE reference');
    assert.ok(legacyReferenceAccuracy.every(row => row.legacyReferenceAccuracyRms <= 1e-6), 'the calibrated reference preserves the original LFE identity bound');
    for (const row of result.rows) {
      assert.equal(row.finite, true, `${row.rate}/${row.kind} remains finite`);
      if (row.kind === 'six') {
        assert.ok(row.identityError <= 1e-6, `native channel ${row.channel} preserves its ${row.channel === 3 ? 'formal legacy LFE transfer' : 'old native response'}`);
        assert.ok(row.crossfeedDb <= -80, `native channel ${row.channel} stays discrete`);
      } else {
        assert.ok(Math.max(...row.peaks) <= 10 ** (-1 / 20) + 1e-6);
        if (row.foldErrors) assert.ok(row.foldErrors.every(error => error <= 2e-6), `${row.kind} preserves electrical folds`);
        if (row.foldError !== undefined) assert.ok(row.foldError <= 2e-6);
        if (row.kind === 'mono' || row.kind === 'dualmono') assert.ok(row.rearRSSDb <= -30);
        if (row.kind.startsWith('hard-')) assert.ok(row.centerVsInputDb <= -60 && row.rearVsInputDb <= -60);
        if (row.kind === 'antiphase') assert.ok(row.centerVsInputDb <= -60 && Math.abs(row.sideLevelDb) <= .2,
          'antiphase low-frequency side content remains on the mains');
        if (row.kind === 'silence') assert.equal(Math.max(...row.peaks), 0);
        // Mono preserves the original raw LR4 criterion; the accepted stereo contract redirects25%.
        if (row.kind === 'mono' && row.frequency === 80) {
          assert.ok(Math.abs(row.bassGainDb + 6.020599913) <= .15);
          assert.ok(Math.abs(row.mainGainDb + 6.020599913) <= .15);
        }
        if (row.kind === 'dualmono' && row.frequency === 80) {
          assert.ok(Math.abs(row.bassGainDb - 20 * Math.log10(.125)) <= .15, 'stereo sub is25% of the LR4 lowpass');
          assert.ok(Math.abs(row.mainGainDb - 20 * Math.log10(.875)) <= .15, 'stereo mains retain75% of the lowpass');
        }
      }
    }
    for (const row of result.counters) {
      assert.ok(row.frames > 47000 && row.frames <= 48128);
      assert.ok(row.limitedRate < .001, 'ordinary -12dBFS inputs do not rely on sustained limiting');
      if (row.kind === 'quadrature') assert.equal(row.guardRate, 0, 'quadrature zero-crossings are not hardpan guards');
      if (row.kind === 'hard-left') assert.equal(row.guardRate, 1);
    }
    assert.equal(result.transitions.changes.length, 4);
    assert.ok(result.transitions.nativeRamp.settledError <= 1e-6, 'native six format ramp ends within 5ms plus observed quantum boundary');
    for (const row of result.renderer) {
      assert.equal(row.sourceChannels, 6); assert.equal(row.emitterNames.length, 6); assert.equal(row.finite, true);
      assert.ok(row.rms.every(value => value > 1e-6), 'direct native six reaches both ears through the actual residence renderer');
      assert.ok(row.legacyDifferenceRms.every(value => value <= 1e-5), 'native six retains the old room-rendered response');
    }
    for (const row of result.stressRows) {
      assert.equal(row.finite, true);
      assert.ok(Math.max(...row.peaks) <= 10 ** (-1 / 20) + 1e-6, 'native fullscale feed stress keeps the common samplepeak ceiling');
    }
    assert.equal(result.performanceRows.length, 9);
    for (const row of result.performanceRows) {
      assert.notEqual(row.p95ConservativeUpperMs, null, 'missing timer resolution cannot become zero processing cost');
      assert.ok(row.p95ConservativeUpperMs <= row.budgetMs, 'same-kernel browser-main p95 with clock-step margin respects min(.5ms,20% block duration)');
    }
    assert.equal(result.impulses.length, 3);
    for (const row of result.impulses) {
      assert.notEqual(row.addedBulkSamples, null, 'native impulse onset must be acquired');
      assert.ok(row.addedBulkSamples >= 0 && row.addedBulkSamples <= row.budgetFrames, 'native front bulk delay remains within one 128-frame quantum budget');
    }
    assert.equal(result.roomComparisons.length, 18, 'three poses compare all six approved mono/stereo stimuli');
    for (const row of result.roomComparisons) {
      assert.equal(row.sameGain, 1);
      assert.ok(Object.values(row.bands).every(band => band.candidate.finite && band.legacy.finite));
      assert.notEqual(row.bands.full.powerRatioDb, null, 'missing baseline ear power cannot pass');
      assert.ok(Math.abs(row.bands.full.powerRatioDb) <= 1, `${row.stimulus}/${row.pose}: room-output RMS level proxy stays within ±1dB`);
      assert.notEqual(row.bands.low20to125.powerRatioDb, null, 'missing low-band baseline cannot pass');
      assert.ok(Math.abs(row.bands.low20to125.powerRatioDb) <= 3, `${row.stimulus}/${row.pose}: room-output bass stays within ±3dB`);
      assert.ok(row.bands.full.candidate.peak.every(value => value < 10 ** (-1 / 20)), 'actual ear samplepeak stays below -1dBFS');
      if (row.stimulus.startsWith('hard-')) {
        assert.notEqual(row.midIldDifferenceDb, null);
        assert.ok(Math.abs(row.midIldDifferenceDb) <= 1, 'hardpan retains the legacy mid-band left/right level difference');
        assert.equal(row.sameMidIldSign, true, 'hardpan retains the legacy left/right direction at the same head yaw');
      }
      if (row.stimulus === 'antiphase') assert.ok(row.bands.low20to125.powerRatioDb >= -3, 'antiphase bass does not acquire a deeper room-output null');
      if (row.stimulus === 'dualmono') {
        assert.equal(row.tones.length, 10);
        for (const tone of row.tones) {
          assert.notEqual(tone.summedEarRatioDb, null, 'tone baseline must be measurable');
          assert.ok(Math.abs(tone.summedEarRatioDb) <= 3, 'an integrated RMS pass cannot hide an individual tone hole or peak');
          assert.notEqual(tone.predictionDifferenceDb, null);
          assert.ok(Math.abs(tone.predictionDifferenceDb) <= .05, 'summed-ear native tone remains within the frozen prediction diagnostic');
          assert.ok(tone.perEarPredictionDifferenceDb.every(value => value !== null && Math.abs(value) <= .10), 'per-ear prediction diagnostic remains within .10dB');
          if (row.pose[0] === 19.99 && tone.frequency === 503) assert.ok(tone.improvementDb >= 6, 'the central503Hz hole improves by at least6dB');
          if (row.pose[0] === 21.1 && tone.frequency === 733) assert.ok(tone.improvementDb >= 4, 'the turned733Hz hole improves by at least4dB');
        }
      }
    }
    const branches = result.branchIntervention;
    assert.ok(branches.roles.every(role => role.finite && role.rms.some(value => value > 1e-8)), 'actual front,center,sub interventions retain active roles');
    assert.ok(branches.stemRms.center > 1e-8 && branches.stemRms.redirectedBass > 1e-8);
    assert.ok(branches.reconstructionRms.every(value => value <= 1e-5), 'actual separate room branches reconstruct the full native sum');
    assert.equal(temporal.finite, true);
    assert.equal(temporal.nativeInternalG, null, 'no new product telemetry is mistaken for native g observation');
    assert.ok(temporal.sourcePeaks.every(value => value <= temporal.sourcePeakLimit + 1e-6));
    assert.ok(temporal.foldErrors.every(value => value <= 2e-6), 'smooth input changes retain the independent native allpass fold');
    assert.ok(temporal.redirectedBassReferenceError <= 2e-6, 'redirected bass follows a fixed quarter of the independent native LP4 mid');
    for (const window of temporal.windowMetrics) {
      assert.ok(window.earPeaks.every(value => value < 10 ** (-1 / 20)), 'coherence transition ear samplepeak retains the ordinary bound');
      assert.ok(window.feedPeaks.every(value => value <= 10 ** (-1 / 20) + 1e-6));
    }
    for (const band of ['low20to125', 'mid125to4000']) {
      const available = temporal.envelopes.filter(row => row.band === band && row.ratioDb !== null);
      assert.ok(available.length > 0, 'each temporal band needs applicable windows');
      assert.ok(available.every(row => Number.isFinite(row.ratioDb) && Math.abs(row.ratioDb) <= 3), '100ms summed-ear band power stays within ±3dB with20ms hops');
    }
    assert.equal(temporal.nodeKernelPrediction.processedFrames, temporal.frames);
    assert.ok(temporal.nodeKernelPrediction.nativeStemDifferenceRms.every(value => value <= 2e-6), 'Node prediction and actual native C/D remain separately measured but consistent');
    assert.ok(temporal.nodeKernelPrediction.windows.every(window => window.limitedRate < .001), 'normal source does not depend on peak protection');
    assert.ok(result.transitions.silence.every(row => row.peak === 0), '6→1 and input0 clear native LFE and diffusion tails');
  } finally {
    if (screenshotDirectory && result) await writeFile(join(screenshotDirectory, 'monitor-residence-upmix-native.json'), `${JSON.stringify(result)}\n`);
    await page?.close(); await sourceServer.close();
  }
});

test('live RTC residence upmix measures speaker feeds and retains usable module-failure fallback', { timeout: 180_000 }, async t => {
  const observations = [], startupEvidence = [];
  const persist = async () => {
    if (screenshotDirectory) await Promise.all([
      writeFile(join(screenshotDirectory, 'monitor-residence-upmix-rtc.json'), `${JSON.stringify(observations)}\n`),
      writeFile(join(screenshotDirectory, 'monitor-upmix-rtc-startup.json'), JSON.stringify(startupEvidence)),
    ]);
  };
  try {
    for (const condition of [{ channels: 1, rejectModule: false, holdModule: false },
      { channels: 2, rejectModule: false, holdModule: true }, { channels: 2, rejectModule: true, holdModule: false },
      { channels: 2, rejectModule: false, holdModule: true, beforeRelease: 'mode' },
      { channels: 2, rejectModule: false, holdModule: true, beforeRelease: 'mute' }]) {
      const sender = await newPage(t), viewer = await newPage(t);
      let pageErrors = 0;
      viewer.on('pageerror', () => { pageErrors++; });
      try {
        // One ordered init; use the fixture's supported held hook, never overwrite its read-only picker.
        await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();
(${observePeers.toString()})();
window.captureFixture.mode = 'held'; window.captureFixture.width = 320; window.captureFixture.height = 180;` });
        await viewer.addInitScript(observePeers);
        await viewer.addInitScript(observeAudio);
        await viewer.addInitScript(observeMonitorColdStart);
        await Promise.all([sender.goto(new URL('?monitor=sender', url).href),
          viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href)]);
        const startup = await waitForMonitorColdStart(viewer, 'RTC_COLD_START_PREPARATION_FAILED');
        startupEvidence.push({ condition, phase: 'cold-start-preparation', boundMs: 60_000, actionTimeoutMs: 12_000, ...startup, pageErrors });
        await persist();
        assert.equal(pageErrors, 0, 'cold preparation has no page errors');
        await closeWorkspace(viewer);
        await openView(viewer, 'watch.display');
        await uiControl(viewer, 'monitor.display.target').selectOption('world-screen');
        const observation = { condition, phase: 'capture-pending', source: null, capture: null };
        observations.push(observation);
        const pairing = requestPairing(sender, viewer).then(() => ({ ok: true }), error => ({ ok: false, error }));
        await Promise.race([
          sender.waitForFunction(() => typeof window.captureFixture?.resolveCapture === 'function'),
          pairing.then(outcome => { if (!outcome.ok) throw outcome.error; throw new Error('Held capture was not observed'); }),
        ]);
        observation.source = await sender.evaluate(async ({ channels }) => {
          const fixture = window.captureFixture, stream = fixture.streams.at(-1);
          if (!stream || typeof fixture.resolveCapture !== 'function') throw new Error('Held capture unavailable');
          const context = new AudioContext(), destination = context.createMediaStreamDestination();
          destination.channelCount = channels; destination.channelCountMode = 'explicit'; destination.channelInterpretation = 'discrete';
          const source = context.createBufferSource(), buffer = context.createBuffer(channels, context.sampleRate, context.sampleRate);
          const level = 10 ** (-12 / 20);
          for (let channel = 0; channel < channels; channel++) {
            const values = buffer.getChannelData(channel);
            for (let frame = 0; frame < values.length; frame++) {
              const time = frame / context.sampleRate;
              values[frame] = level * (.6 * Math.sin(2 * Math.PI * 1000 * time)
                + .25 * Math.sin(2 * Math.PI * (channel ? 1277 : 733) * time) + .15 * Math.sin(2 * Math.PI * 40 * time));
            }
          }
          source.buffer = buffer; source.loop = true; source.connect(destination); source.start();
          await context.resume();
          if (context.state !== 'running') throw new Error('Native fixture audio did not resume');
          const track = destination.stream.getAudioTracks()[0], settings = track.getSettings.bind(track);
          const nativeMetadataChannels = settings().channelCount ?? null;
          window.upmixCapture = { context, source, sourceChannels: channels, nativeMetadataChannels };
          Object.defineProperty(track, 'getSettings', { value: () => ({ ...settings(), channelCount: 6 }) });
          stream.addTrack(track);
          track.addEventListener('ended', () => { source.stop(); void context.close(); }, { once: true });
          const result = { sourceChannels: channels, nativeMetadataChannels, advertisedMetadataChannels: 6,
            captureStartedInGesture: fixture.activeGesture, sourceContextRunning: context.state === 'running',
            sameHeldStream: fixture.streams.at(-1) === stream };
          fixture.resolveCapture(); return result;
        }, condition);
        observation.phase = 'capture-released'; await persist();
        const paired = await pairing; if (!paired.ok) throw paired.error;
        await button(sender, 'この視聴先を許可').click();
        await waitForVideo(viewer, 1);
        await viewer.evaluate(({ rejectModule, holdModule }) => {
          window.monitorSound.rejectSurroundModule = rejectModule; window.monitorSound.holdSurroundModule = holdModule;
          window.monitorSound.pinSurroundModuleRejection = rejectModule;
        }, condition);
        await openView(viewer, 'watch.sound');
        await uiControl(viewer, 'monitor.audio.toggle').click();
        const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
        await mode.selectOption('surround');
        let moduleTransition, counterexample;
        if (condition.holdModule && !condition.beforeRelease) {
          await viewer.waitForFunction(() => typeof window.monitorSound.releaseSurroundModule === 'function'
            && window.monitorSound.surroundReferences()[0]?.node instanceof GainNode
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const began = await viewer.evaluate(() => window.monitorSound.beginSurroundTransition());
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .75, began);
          const released = await viewer.evaluate(() => {
            const time = window.monitorSound.markSurroundTransitionRelease(); window.monitorSound.releaseSurroundModule(); return time;
          });
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.surroundReferences()[0].context.currentTime > time + .15, released);
          moduleTransition = await viewer.evaluate(() => window.monitorSound.finishSurroundTransition());
          const windowFrames = Math.max(1, Math.round(moduleTransition.sampleRate * .002));
          const envelope = channels => {
            const values = [];
            for (let frame = 0; frame + windowFrames <= channels[0].length; frame += windowFrames) {
              let sum = 0;
              for (const data of channels) for (let i = frame; i < frame + windowFrames; i++) sum += data[i] ** 2;
              values.push(Math.sqrt(sum / (windowFrames * channels.length)));
            }
            return values;
          };
          moduleTransition.dips = Object.fromEntries(['source', 'ears'].map(scope => {
            const baseline = envelope(moduleTransition.baseline[scope]).slice(-Math.ceil(.2 / .002)).sort((a, b) => a - b);
            const stableRms = baseline[Math.floor(baseline.length / 2)];
            const values = envelope(moduleTransition.pcm[scope]);
            const visibleStart = moduleTransition.finished - moduleTransition.pcm[scope][0].length / moduleTransition.sampleRate;
            const available = stableRms > 1e-8 && visibleStart <= moduleTransition.releaseTime - .05
              && moduleTransition.finished >= moduleTransition.releaseTime + .1 && values.every(Number.isFinite);
            let maximum = 0, run = 0;
            for (let index = 0; index < values.length; index++) {
              const time = visibleStart + index * windowFrames / moduleTransition.sampleRate;
              if (time < moduleTransition.releaseTime - 128 / moduleTransition.sampleRate) continue;
              run = values[index] < stableRms / 2 ? run + 1 : 0; maximum = Math.max(maximum, run);
            }
            return [scope, { available, stableRms, visibleStart, longestDipMs: available ? maximum * windowFrames / moduleTransition.sampleRate * 1000 : null,
              thresholdRatio: .5, envelopeMs: windowFrames / moduleTransition.sampleRate * 1000,
              timeAlignmentUncertaintyMs: 128 / moduleTransition.sampleRate * 1000 }];
          }));
          const events = moduleTransition.automation;
          const downIndex = events.findIndex(event => event.method === 'linearRampToValueAtTime' && event.args[0] === 0);
          const upIndex = events.findIndex((event, index) => index > downIndex && event.method === 'linearRampToValueAtTime' && event.args[0] === 1);
          const downStart = events.slice(0, downIndex).reverse().find(event => event.method === 'setValueAtTime');
          const upStart = events.slice(downIndex + 1, upIndex).reverse().find(event => event.method === 'setValueAtTime');
          const down = events[downIndex], up = events[upIndex];
          moduleTransition.scheduledRecoveryMs = down && up && downStart ? (up.args[1] - downStart.args[1]) * 1000 : null;
          moduleTransition.fadeDownMs = down && downStart ? (down.args[1] - downStart.args[1]) * 1000 : null;
          moduleTransition.fadeUpMs = up && upStart ? (up.args[1] - upStart.args[1]) * 1000 : null;
          observations.push({ lateModuleTransition: moduleTransition });
          assert.ok(moduleTransition.scheduledRecoveryMs !== null && moduleTransition.scheduledRecoveryMs <= 50,
            'the actual scheduled fade and return fit the frozen 50ms native bound');
          assert.ok(moduleTransition.fadeDownMs > 0 && moduleTransition.fadeDownMs <= 5.1
            && moduleTransition.fadeUpMs > 0 && moduleTransition.fadeUpMs <= 5.1, 'both native scheduled fades retain the 5ms design');
          for (const dip of Object.values(moduleTransition.dips)) {
            assert.equal(dip.available, true, 'the native ring window must contain baseline, switch and recovery');
            assert.ok(dip.longestDipMs <= 50, 'actual source and ear PCM dips stay within 50ms');
          }
        }
        if (condition.beforeRelease) {
          await viewer.waitForFunction(() => typeof window.monitorSound.releaseSurroundModule === 'function'
            && window.monitorSound.surroundReferences()[0]?.node instanceof GainNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const began = await viewer.evaluate(() => window.monitorSound.beginSurroundTransition());
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .75, began);
          const entry = await viewer.evaluate(({ beforeRelease }) => {
            const reference = window.monitorSound.surroundReferences()[0], media = window.monitorSound.sourceReferences()[0];
            window.upmixCounterexample = { node: reference.node, source: media.source, context: media.context,
              stream: media.stream, tracks: media.stream.getTracks(), peer: window.monitorPeers[0] };
            const releaseTime = window.monitorSound.markSurroundTransitionRelease();
            // Both UI dispatch and module release occur in one task; no Playwright timing gap chooses the race.
            if (beforeRelease === 'mode') {
              const control = document.querySelector('[data-ui-control="monitor.audio.mode"]');
              control.value = 'stereo'; control.dispatchEvent(new Event('change', { bubbles: true }));
            } else document.querySelector('[data-ui-control="monitor.audio.toggle"]').click();
            const state = { releaseTime, modeGainAtRelease: reference.mode.gain.value,
              masterGainAtRelease: reference.master.gain.value, sameLegacyAtRelease: window.monitorSound.surroundReferences()[0].node === reference.node,
              controlsAtRelease: window.monitorSound.surroundControlAutomation(),
              dispatchScope: 'Synthetic DOM action through existing visible UI handler and module release in one JS task, not physical input timing' };
            window.monitorSound.releaseSurroundModule(); return state;
          }, condition);
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .3, entry.releaseTime);
          const cancelled = await viewer.evaluate(() => {
            const reference = window.monitorSound.surroundReferences()[0], current = window.monitorSound.sourceReferences()[0];
            const saved = window.upmixCounterexample;
            const detail = document.querySelector('[data-ui-command-status="monitor.audio.toggle"]')?.textContent ?? '';
            return { sameLegacy: reference.node === saved.node && reference.node instanceof GainNode,
              sameSource: current.source === saved.source, sameContext: current.context === saved.context,
              sameStreamTracks: current.stream === saved.stream && current.stream.getTracks().length === saved.tracks.length
                && current.stream.getTracks().every(track => saved.tracks.includes(track) && track.readyState === 'live'),
              samePeer: window.monitorPeers[0] === saved.peer, attachGain: reference.attach.gain.value,
              modeGainAfter: reference.mode.gain.value, masterGainAfter: reference.master.gain.value,
              transitionExplanationVisible: detail.includes('自動拡張への切替を保留'),
              pcm: window.monitorSound.finishSurroundTransition() };
          });
          counterexample = { kind: condition.beforeRelease, entry, cancelled,
            explanationBoundary: 'Inactive stereo/muted UI intentionally omits surround processing detail; reason/wording are source/CPU evidence' };
          observations.push({ counterexample });
          assert.equal(entry.sameLegacyAtRelease, true);
          assert.ok((condition.beforeRelease === 'mode' ? entry.modeGainAtRelease : entry.masterGainAtRelease) > 0,
            'the counterexample is admitted only while its old audible gain is still nonzero');
          assert.equal(cancelled.sameLegacy, true, 'module completion during a user fade keeps the old branch');
          assert.ok(cancelled.sameSource && cancelled.sameContext && cancelled.sameStreamTracks && cancelled.samePeer,
            'cancellation preserves the live source/context/media/peer identity');
          assert.ok(Math.abs(cancelled.attachGain - 1) < 1e-6);
          assert.deepEqual(cancelled.pcm.controlsAutomation, entry.controlsAtRelease, 'module completion leaves existing mode/master reservations intact');
          assert.equal(cancelled.transitionExplanationVisible, false, 'inactive surround detail is not introduced into the stereo/muted UI');
          const target = condition.beforeRelease === 'mode' ? 'mode' : 'master';
          const events = entry.controlsAtRelease.filter(row => row.target === target);
          const ramp = events.find(row => row.method === 'linearRampToValueAtTime' && row.args[0] === 0);
          const start = events.find(row => row.method === 'setValueAtTime');
          assert.ok(ramp && start, 'the actual user fade reservation must be observed');
          const durationMs = (ramp.args[1] - start.args[1]) * 1000;
          counterexample.originalFadeMs = durationMs;
          assert.ok(Math.abs(durationMs - (condition.beforeRelease === 'mode' ? 120 : 80)) < .1,
            'the original 120ms mode or 80ms master fade is preserved');
          const rmsWindow = values => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
          const sourceRms = cancelled.pcm.pcm.source.map(data => rmsWindow(data.slice(-4096)));
          const earsRms = cancelled.pcm.pcm.ears.map(data => rmsWindow(data.slice(-4096)));
          counterexample.settledSourceRms = sourceRms; counterexample.settledEarsRms = earsRms;
          assert.ok(sourceRms.some(value => value > 1e-5), 'actual source PCM advances through cancellation');
          if (condition.beforeRelease === 'mute') assert.ok(earsRms.every(value => value < .0001), 'the requested master mute reaches actual output PCM');
          else assert.ok(earsRms.some(value => value > 1e-5), 'the requested stereo output remains audible');
          // Retry only after the original audio-time fade end, through the existing explicit UI operation.
          if (condition.beforeRelease === 'mode') await mode.selectOption('surround');
          else await uiControl(viewer, 'monitor.audio.toggle').click();
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const recovered = await viewer.evaluate(() => {
            const current = window.monitorSound.sourceReferences()[0], saved = window.upmixCounterexample;
            return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
              && window.monitorPeers[0] === saved.peer;
          });
          counterexample.explicitRetryRecovered = recovered;
          assert.equal(recovered, true, 'explicit retry reaches the real worklet without replacing source or transport');
        }
        await viewer.waitForFunction(({ rejectModule }) => {
          const reference = window.monitorSound.surroundReferences()[0];
          const audio = window.monitorSound.read().find(row => row.hasStream);
          return audio?.surround > .98 && audio.peak > .0001 && reference?.splitter
            && (rejectModule ? reference.node instanceof GainNode : reference.node instanceof AudioWorkletNode && reference.formats.length);
        }, condition);
        const initialTime = await viewer.evaluate(() => window.monitorSound.surroundReferences()[0].context.currentTime);
        await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + 1.25, initialTime);
        const capture = await viewer.evaluate(async () => {
          const { context, node, splitter, formats, master } = window.monitorSound.surroundReferences()[0];
          const analysers = Array.from({ length: 6 }, (_, channel) => {
            const analyser = context.createAnalyser(); analyser.fftSize = 8192;
            analyser.channelCount = 1; analyser.channelCountMode = 'explicit'; analyser.channelInterpretation = 'discrete';
            splitter.connect(analyser, channel); return analyser;
          });
          const outputSplit = context.createChannelSplitter(2); master.connect(outputSplit);
          const ears = [0, 1].map(channel => {
            const analyser = context.createAnalyser(); analyser.fftSize = 8192;
            outputSplit.connect(analyser, channel); return analyser;
          });
          const start = context.currentTime;
          await new Promise(resolve => {
            const timer = setInterval(() => { if (context.currentTime > start + .3) { clearInterval(timer); resolve(); } }, 25);
          });
          const read = analyser => {
            const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data);
            const power = data.reduce((sum, sample) => sum + sample * sample, 0);
            return { rms: Math.sqrt(power / data.length), peak: data.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0),
              finite: data.every(Number.isFinite), samples: Array.from(data) };
          };
          const feeds = analysers.map(read), earWindows = ears.map(read);
          analysers.forEach((analyser, channel) => { splitter.disconnect(analyser, channel); analyser.disconnect(); });
          master.disconnect(outputSplit); outputSplit.disconnect(); ears.forEach(analyser => analyser.disconnect());
          const source = window.monitorSound.sourceReferences()[0];
          window.upmixLifetime = { source: source.source, context, stream: source.stream, tracks: source.stream.getTracks(),
            peer: window.monitorPeers[0], node };
          return { nodeType: node.constructor.name, formats: [...formats], sampleRate: context.sampleRate,
            moduleRejections: window.monitorSound.surroundModuleRejections,
            moduleRejectionPinned: window.monitorSound.pinSurroundModuleRejection,
            timeProgress: context.currentTime - start, feeds, ears: earWindows,
            sourceMetadataChannels: source.stream.getAudioTracks()[0]?.getSettings().channelCount ?? null,
            windowScope: 'Unnormalized native Analyser PCM snippets, not a continuous recording or dropout counter',
            renderThreadCPU: null, dropoutCount: null };
        });
        Object.assign(observation, { phase: 'native-pcm-captured', moduleTransition, counterexample, capture });
        await persist(); // Preserve PCM before the later sender-metadata observation can fail.
        observation.source = { ...observation.source, ...await sender.evaluate(() => ({
          sourceChannels: window.upmixCapture.sourceChannels, nativeMetadataChannels: window.upmixCapture.nativeMetadataChannels,
          advertisedMetadataChannels: 6 })) };
        observation.phase = 'source-metadata-observed';
        assert.ok(capture.timeProgress >= .3 && capture.feeds.every(row => row.finite) && capture.ears.every(row => row.finite));
        assert.ok(capture.ears.some(row => row.rms > .00001), 'the actual residence spatial output remains audible');
        assert.equal(capture.moduleRejectionPinned, condition.rejectModule, 'only the requested module-failure condition pins rejection');
        if (!condition.rejectModule) {
          assert.equal(capture.moduleRejections, 0, 'ordinary and held module paths retain their default behavior');
          const actual = capture.formats.at(-1);
          assert.ok([1, 2].includes(actual), 'actual RTC input count is observed independently of fake metadata6');
          assert.ok(capture.feeds[3].rms > .00001, 'generated common bass reaches the physical sub feed');
          if (condition.channels === 1) assert.ok(capture.feeds[2].rms > .00001, 'coherent mono/dualmono retains a center feed');
          else assert.ok([0, 1, 4, 5].every(channel => capture.feeds[channel].rms > 1e-7), 'stereo residuals reach distinct front and surround feeds');
        } else {
          assert.ok(capture.moduleRejections >= 1, 'fallback PCM is measured after an actual requested module rejection');
          assert.equal(capture.formats.length, 0);
          assert.ok(capture.feeds[0].rms > .00001 && capture.feeds[1].rms > .00001, 'module failure retains the legacy native surround route');
          const detail = await viewer.locator('.exploration-control').filter({ has: uiControl(viewer, 'monitor.audio.toggle') }).textContent();
          assert.match(detail, /自動拡張/);
        }
        if (condition.rejectModule) await viewer.evaluate(() => {
          // Keep rejection active through fallback PCM; release only before the
          // existing explicit stereo-to-surround recovery action below.
          window.monitorSound.pinSurroundModuleRejection = false;
          window.monitorSound.rejectSurroundModule = false;
        });
        await mode.selectOption('stereo');
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.stereo > .98);
        await mode.selectOption('surround');
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.surround > .98);
        await uiControl(viewer, 'monitor.audio.toggle').click();
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.peak < .0001);
        await uiControl(viewer, 'monitor.audio.toggle').click();
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
        assert.equal(await viewer.evaluate(() => {
          const current = window.monitorSound.sourceReferences()[0], saved = window.upmixLifetime;
          return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
            && current.stream.getTracks().every(track => saved.tracks.includes(track)) && window.monitorPeers[0] === saved.peer;
        }), true, 'mode and mute changes preserve source/context/transport');
        if (condition.rejectModule) {
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode);
          observations.at(-1).explicitRetryRecovered = true;
        }
        if (!condition.rejectModule && condition.channels === 2) {
          await closeWorkspace(viewer);
          await navigateMonitorWithEvidence(viewer, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
          await navigateMonitorWithEvidence(viewer, { world: 'residence', place: 'living-theater', destinationLabel: 'リビングのホームシアター' });
          await openView(viewer, 'watch.sound');
          await mode.selectOption('surround');
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98);
          assert.equal(await viewer.evaluate(() => {
            const current = window.monitorSound.sourceReferences()[0], saved = window.upmixLifetime;
            return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
              && window.monitorPeers[0] === saved.peer && !current.context.probe.edges.has(saved.node);
          }), true, 'world changes retire the old processor branch while retaining the live source');
        }
        await openView(viewer, 'watch.session');
        await uiControl(viewer, 'monitor.disconnect').click();
        await viewer.waitForFunction(() => window.monitorSound.read().filter(row => row.hasStream).every(row => row.state === 'closed'));
      } finally { await Promise.all([sender.context().close(), viewer.context().close()]); }
    }
  } finally {
    await persist();
  }
});

function installCinemaSolidInput() {
  // Extend only the existing synthetic capture canvas; keep the native picker/stream/track contract.
  const capture = HTMLCanvasElement.prototype.captureStream;
  HTMLCanvasElement.prototype.captureStream = function (...args) {
    const stream = capture.apply(this, args); window.cinemaSolidCanvas = this; return stream;
  };
  const fill = CanvasRenderingContext2D.prototype.fillRect;
  CanvasRenderingContext2D.prototype.fillRect = function (...args) {
    const color = window.captureFixture?.screenLightColor;
    if (color && this.canvas === window.cinemaSolidCanvas) {
      this.save(); this.fillStyle = color;
      fill.call(this, 0, 0, this.canvas.width, this.canvas.height); this.restore(); return;
    }
    return fill.apply(this, args);
  };
  window.captureFixture.cinemaFrame = 'black'; window.captureFixture.screenLightColor = '#ffffff';
}

function observeCinemaGain() {
  const gl = WebGL2RenderingContext.prototype, locations = new WeakMap(), programs = new WeakMap();
  const probe = window.cinemaGainProbe = { gain: null, links: 0, programs: 0, textures: 0, readbacks: 0,
    draws: 0, drawHistory: [], drawAccounting: [], drawTotals: { default: 0, tile: 0, transport: 0, other: 0 }, view: null, projection: null, mainCamera: null, lamps: null };
  let serial = 0, activeProgram = null, drawTarget = null, viewport = null;
  const contexts = new WeakMap();
  const contextState = context => {
    if (!contexts.has(context)) contexts.set(context, { program: null, framebuffer: null });
    return contexts.get(context);
  };
  const state = program => {
    let value = programs.get(program);
    if (!value) { value = { serial: ++serial, room: false, strength: false, steps: false }; programs.set(program, value); }
    return value;
  };
  const locate = gl.getUniformLocation, scalar = gl.uniform1f, vector = gl.uniform3f;
  const matrix = gl.uniformMatrix4fv, link = gl.linkProgram, use = gl.useProgram;
  const bind = gl.bindFramebuffer, setViewport = gl.viewport;
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location) {
      const owner = state(program); locations.set(location, { owner, name });
      if (name === 'cinemaScreenLightStrength') owner.room = owner.strength = true;
      if (name === 'cinemaSteps') owner.room = owner.steps = true; // Room-only marker also present in the unchanged baseline.
      if (name === 'cinemaSamples') owner.tile = true; // Unique active tile-pass uniform.
      if (name === 'cinemaTileColors') owner.transport = true; // Unique active transport-pass uniform.
    }
    return location;
  };
  gl.useProgram = function (program) { activeProgram = program; contextState(this).program = program; return use.call(this, program); };
  gl.bindFramebuffer = function (target, framebuffer) {
    if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) {
      drawTarget = framebuffer; contextState(this).framebuffer = framebuffer;
    }
    return bind.call(this, target, framebuffer);
  };
  gl.viewport = function (...values) { viewport = values.slice(); return setViewport.apply(this, values); };
  gl.uniform1f = function (location, value) {
    if (locations.get(location)?.name === 'cinemaScreenLightStrength') probe.gain = value;
    return scalar.call(this, location, value);
  };
  gl.uniform3f = function (location, ...values) {
    if (locations.get(location)?.name === 'cinemaLamps') probe.lamps = values.slice();
    return vector.call(this, location, ...values);
  };
  gl.uniformMatrix4fv = function (location, transpose, values, ...rest) {
    const entry = locations.get(location);
    if (entry?.name === 'viewMatrix') entry.owner.view = Array.from(values);
    if (entry?.name === 'projectionMatrix') entry.owner.projection = Array.from(values);
    return matrix.call(this, location, transpose, values, ...rest);
  };
  gl.linkProgram = function (...args) { ++probe.links; return link.apply(this, args); };
  for (const [method, key] of [['createProgram', 'programs'], ['createTexture', 'textures'], ['readPixels', 'readbacks']]) {
    const native = gl[method]; gl[method] = function (...args) { ++probe[key]; return native.apply(this, args); };
  }
  for (const method of ['drawArrays', 'drawElements']) {
    const native = gl[method];
    gl[method] = function (...args) {
      ++probe.draws;
      const actual = contextState(this), program = actual.program && programs.get(actual.program);
      const mainCanvas = this.canvas?.matches?.('canvas.coast-view') === true;
      const category = !mainCanvas ? 'other' : actual.framebuffer === null ? 'default'
        : program?.tile && !program.transport ? 'tile' : program?.transport && !program.tile ? 'transport' : 'other';
      ++probe.drawTotals[category]; // Every observed draw belongs to exactly one bucket, including unknown draws.
      const owner = activeProgram && programs.get(activeProgram);
      if (drawTarget === null && owner?.room && owner.view && owner.projection) {
        probe.view = owner.view.slice(); probe.projection = owner.projection.slice();
        probe.mainCamera = { view: probe.view, projection: probe.projection, viewport: viewport?.slice(),
          defaultTarget: true, programSerial: owner.serial, strengthMarker: owner.strength, stepsMarker: owner.steps,
          capturedAt: performance.now(), draw: probe.draws };
      }
      return native.apply(this, args);
    };
  }
  let previous = 0, previousBuckets = { ...probe.drawTotals };
  const sample = () => {
    const total = probe.draws - previous, buckets = Object.fromEntries(Object.entries(probe.drawTotals)
      .map(([key, value]) => [key, value - previousBuckets[key]]));
    probe.drawHistory.push(total); probe.drawAccounting.push({ total, ...buckets });
    previous = probe.draws; previousBuckets = { ...probe.drawTotals };
    if (probe.drawHistory.length > 60) probe.drawHistory.shift();
    if (probe.drawAccounting.length > 60) probe.drawAccounting.shift();
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}

async function cinemaGainFrame(page, file, requirePeriodic = false) {
  await closeWorkspace(page);
  let accounting = null;
  if (requirePeriodic) {
    const capture = await page.waitForFunction(() => {
      const probe = window.cinemaGainProbe, rows = probe.drawAccounting.slice(-6);
      if (rows.length !== 6 || !rows.some(row => row.tile > 0) || !rows.some(row => row.tile === 0)) return false;
      return { capturedAtMs: performance.now(), drawSerial: probe.draws, gain: probe.gain,
        drawHistory: probe.drawHistory.slice(-6), drawAccounting: rows.map(row => ({ ...row })) };
    });
    try { accounting = await capture.jsonValue(); } finally { await capture.dispose(); }
  }
  const screenshot = await page.screenshot({ path: screenshotDirectory ? join(screenshotDirectory, `${file}.png`) : undefined,
    style: '.coast-ui { visibility: hidden !important }' });
  const measurement = await page.evaluate(async ({ encoded, accounting }) => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0); image.close();
    const probe = window.cinemaGainProbe, roiErrors = [], projectedPoints = {};
    const multiply = (matrix, vector) => [0, 1, 2, 3].map(row => vector.reduce((sum, value, column) => sum + matrix[column * 4 + row] * value, 0));
    const project = (name, point) => {
      const clip = multiply(probe.mainCamera.projection, multiply(probe.mainCamera.view, [...point, 1]));
      const pixel = [(clip[0] / clip[3] * .5 + .5) * canvas.width, (-clip[1] / clip[3] * .5 + .5) * canvas.height];
      projectedPoints[name] = { world: point, clip, w: clip[3], pixel };
      if (clip[3] <= 0) roiErrors.push({ name, reason: 'worldpoint-behind-camera', clip });
      return pixel;
    };
    const patch = (name, x, y, width, height, worldPoint = null) => {
      x = Math.round(x); y = Math.round(y); width = Math.round(width); height = Math.round(height);
      if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height || width < 1 || height < 1) {
        roiErrors.push({ name, reason: 'outside-actual-image', rect: { x, y, width, height }, image: [canvas.width, canvas.height] }); return null;
      }
      const pixels = Array.from(context.getImageData(x, y, width, height).data), rgb = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) rgb[c] += pixels[i + c] / (width * height);
      return { name, rect: { x, y, width, height }, worldPoint, rgb, y: .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2], pixels };
    };
    // Interior wall station and exposed R07 upper back are selected from layout, not pixel brightness.
    const screen = project('screen', [0, 9.8, 0]), wall = project('wall', [-19.7, 5, 8]), seat = project('seat-R07-upper-back', [.39, 3.02, 27.2]);
    const world = document.querySelector('canvas.coast-view');
    return { roiErrors, projectedPoints, condition: { mainCamera: probe.mainCamera, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, image: [canvas.width, canvas.height],
      drawingBuffer: [world.width, world.height], view: probe.view, projection: probe.projection, gain: probe.gain, lamps: probe.lamps,
      rendererCounters: { links: probe.links, programs: probe.programs, textures: probe.textures, readbacks: probe.readbacks,
        sampledAtMs: performance.now(), drawSerial: probe.draws },
      // Frozen history can precede the screenshot; it proves same-gain accounting, not same-frame pixels.
      accountingCapture: accounting ?? { capturedAtMs: performance.now(), drawSerial: probe.draws, gain: probe.gain,
        drawHistory: probe.drawHistory.slice(-6), drawAccounting: probe.drawAccounting.slice(-6).map(row => ({ ...row })) },
      setterReadbacks: probe.setterReadbacks?.slice() ?? [] },
      rois: { screen: patch('screen', screen[0] - 12, screen[1] - 12, 24, 24, [0, 9.8, 0]),
        wall: patch('wall', wall[0] - 3, wall[1] - 3, 6, 6, [-19.7, 5, 8]),
        seat: patch('seat', seat[0] - 2, seat[1] - 2, 4, 4, [.39, 3.02, 27.2]),
        floor: patch('floor', canvas.width / 2 - canvas.height * .26, canvas.height * .771, canvas.height * .08, canvas.height * .026) } };
  }, { encoded: screenshot.toString('base64'), accounting });
  if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${file}-measurement.json`), JSON.stringify(measurement));
  assert.deepEqual(measurement.roiErrors, [], 'all geometric ROI coordinates are inside the actual main-camera image; diagnostics were saved first');
  return measurement;
}

async function waitCinemaGainLamps(page, expected) {
  await page.waitForFunction(expected => {
    const levels = window.cinemaGainProbe.lamps;
    return levels?.every((value, channel) => expected[channel] === 0 ? value === 0 : Math.abs(value - expected[channel]) < 1e-9);
  }, expected);
}

async function cinemaGainPercent(page, percent) {
  await openView(page, 'watch.screening');
  const setter = await uiControl(page, 'cinema.screen-light.strength').evaluate((node, value) => {
    const probe = window.cinemaGainProbe, before = probe.readbacks;
    node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true }));
    const result = { percent: value, before, after: probe.readbacks, draws: probe.draws, roomDraw: probe.mainCamera?.draw ?? null,
      scope: 'Synchronous input dispatch only; ordinary quarter-second meter readbacks remain active' };
    (probe.setterReadbacks ??= []).push(result);
    probe.drawHistory.length = probe.drawAccounting.length = 0;
    return result;
  }, percent);
  assert.equal(setter.after, setter.before, 'the gain setter adds no synchronous readback request');
  try { await page.waitForFunction(value => window.cinemaGainProbe.gain === value / 100, percent); }
  catch (error) {
    await recordMonitorFailure(page, 'CINEMA_GAIN_WAIT_FAILED', ({ percent, draws, roomDraw }) => {
      const probe = window.cinemaGainProbe, node = document.querySelector('[data-ui-control="cinema.screen-light.strength"]');
      const finite = value => Number.isFinite(value) ? value : null;
      const last = probe?.setterReadbacks?.at(-1), camera = probe?.mainCamera;
      return { requestedPercent: percent, domValue: finite(Number(node?.value)), domValueAsNumber: finite(node?.valueAsNumber),
        uploadedGain: finite(probe?.gain), setterReadbackCount: probe?.setterReadbacks?.length ?? 0,
        lastSetter: last ? { percent: finite(last.percent), before: finite(last.before), after: finite(last.after) } : null,
        roomProgram: camera ? { serial: finite(camera.programSerial), strengthMarker: camera.strengthMarker === true,
          stepsMarker: camera.stepsMarker === true } : null,
        counters: { beforeDraws: finite(draws), draws: finite(probe?.draws),
          drawsAdvanced: Number.isFinite(draws) && Number.isFinite(probe?.draws) ? probe.draws > draws : null,
          beforeRoomDraw: finite(roomDraw), roomDraw: finite(camera?.draw),
          roomDrawAdvanced: Number.isFinite(roomDraw) && Number.isFinite(camera?.draw) ? camera.draw > roomDraw : null },
        contextLost: document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null };
    }, { percent, draws: setter.draws, roomDraw: setter.roomDraw });
    throw error;
  }
  await closeWorkspace(page); await page.waitForTimeout(140);
}

async function cinemaSolidFrame(sender, viewer, color) {
  const rgb = color.match(/\w\w/g).map(value => parseInt(value, 16));
  const read = async ({ side, selector, requestedRGB, before = null }) => {
    const finite = value => Number.isFinite(value) ? value : null;
    const choose = (value, allowed) => allowed.includes(value) ? value : 'other';
    const video = side === 'viewer' ? document.querySelector(selector) : null;
    const source = side === 'sender' ? window.cinemaSolidCanvas : video;
    let actualRGB = null;
    try {
      if (source) {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
        const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(source, 0, 0, 2, 2);
        actualRGB = Array.from(context.getImageData(0, 0, 2, 2).data.slice(0, 3));
      }
    } catch { /* Unavailable pixels remain null; never serialize browser exception text. */ }
    const configured = side === 'sender' ? window.captureFixture?.screenLightColor : null;
    const configuredRGB = typeof configured === 'string' && /^#[0-9a-f]{6}$/i.test(configured)
      ? configured.match(/\w\w/g).map(value => parseInt(value, 16)) : null;
    const track = side === 'sender' ? window.captureFixture?.streams?.at(-1)?.getVideoTracks()[0]
      : video?.srcObject?.getVideoTracks?.()[0];
    const settings = track?.getSettings?.();
    const quality = video?.getVideoPlaybackQuality?.();
    const peers = await Promise.all((window.monitorPeers ?? []).slice(0, 4).map(async peer => {
      let stats = null;
      try {
        const report = await peer.getStats();
        stats = [...report.values()].filter(row => ['outbound-rtp', 'inbound-rtp', 'remote-inbound-rtp'].includes(row.type)
          && (row.kind === 'video' || row.mediaType === 'video')).slice(0, 8).map(row => {
          const result = { type: row.type };
          for (const key of ['framesEncoded', 'framesSent', 'framesReceived', 'framesDecoded', 'framesDropped',
            'keyFramesEncoded', 'keyFramesDecoded', 'packetsSent', 'packetsReceived', 'packetsLost', 'bytesSent',
            'bytesReceived', 'freezeCount', 'totalFreezesDuration']) result[key] = finite(row[key]);
          return result;
        });
      } catch { /* Stats unavailable is distinct from zero traffic. */ }
      return { connection: choose(peer.connectionState, ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed']),
        ice: choose(peer.iceConnectionState, ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed']),
        signaling: choose(peer.signalingState, ['stable', 'have-local-offer', 'have-remote-offer', 'have-local-pranswer', 'have-remote-pranswer', 'closed']), stats };
    }));
    return { side, requestedRGB, before, current: { actualRGB, configuredRGB,
      sourceSize: side === 'sender' && source ? { width: source.width, height: source.height } : null,
      track: track ? { state: choose(track.readyState, ['live', 'ended']), enabled: track.enabled, muted: track.muted,
        width: finite(settings?.width), height: finite(settings?.height), frameRate: finite(settings?.frameRate) } : null,
      video: video ? { readyState: video.readyState, paused: video.paused, ended: video.ended,
        currentTime: finite(video.currentTime), width: video.videoWidth, height: video.videoHeight,
        totalVideoFrames: finite(quality?.totalVideoFrames), droppedVideoFrames: finite(quality?.droppedVideoFrames),
        corruptedVideoFrames: finite(quality?.corruptedVideoFrames) } : null,
      peers, contextLost: side === 'viewer' ? document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null : null } };
  };
  const inputs = ['sender', 'viewer'].map(side => ({ side, selector: videoSelector, requestedRGB: rgb }));
  const before = screenshotDirectory ? await Promise.all([sender, viewer].map(async (page, index) => {
    let timer;
    try {
      return await Promise.race([page.evaluate(read, inputs[index]).then(value => value.current).catch(() => ({ unavailable: true })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: true, rendererUnresponsive: true }), 2000); })]);
    } finally { clearTimeout(timer); }
  })) : [];
  await sender.evaluate(color => { window.captureFixture.screenLightColor = color; }, color);
  let observed;
  try {
    const frame = await viewer.waitForFunction(({ selector, rgb }) => {
      const video = document.querySelector(selector), canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
      const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(video, 0, 0, 2, 2);
      const data = context.getImageData(0, 0, 2, 2).data;
      const actualRGB = Array.from(data.slice(0, 3)), requestedMaximum = Math.max(...rgb), actualMaximum = Math.max(...actualRGB);
      // Lossy RTC pixels establish source-color freshness, not encoded RGB identity or room-light quality.
      // Keep black's absolute bound; other palette colors need matching chroma and more than half brightness.
      const chromaDeviation = requestedMaximum > 0 && actualMaximum > 0
        ? actualRGB.map((value, channel) => Math.abs(255 * value / actualMaximum - 255 * rgb[channel] / requestedMaximum)) : null;
      const fresh = requestedMaximum === 0 ? actualRGB.every(value => value < 12)
        : actualMaximum > requestedMaximum / 2 && chromaDeviation.every(value => value < 12);
      return fresh ? { requestedRGB: rgb, actualRGB,
        absoluteRGBDeviation: actualRGB.map((value, channel) => Math.abs(value - rgb[channel])), chromaDeviation } : false;
    }, { selector: videoSelector, rgb });
    try { observed = await frame.jsonValue(); } finally { await frame.dispose(); }
  } catch (error) {
    await Promise.all([sender, viewer].map((page, index) => recordMonitorFailure(page, 'CINEMA_SOURCE_FRAME_WAIT_FAILED',
      read, { ...inputs[index], before: before[index] ?? null })));
    throw error;
  }
  await viewer.waitForTimeout(140); // Existing15Hz atlas plus33ms interpolation, after actual decoded source pixels.
  return observed;
}

const cinemaPixelDifference = (a, b) => {
  assert.equal(a.length, b.length); let maximum = 0, sum = 0, count = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) { const delta = Math.abs(a[i] - b[i]); maximum = Math.max(maximum, delta); sum += delta; count++; }
  return { maximum, mean: sum / count };
};

test('cinema screen gain changes real room pixels while one native shared picture and audio remain intact', { timeout: 180_000 }, async () => {
  const evidence = { frames: [], sourceFrames: [], baseline: null, lifetime: null };
  const pairs = []; let baselineServer;
  async function pair(originUrl) {
    const sender = await newPage(), viewer = await newPage(); pairs.push([sender, viewer]);
    await viewer.setViewportSize({ width: 1440, height: 900 });
    await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();(${observePeers.toString()})();(${installCinemaSolidInput.toString()})();` });
    await viewer.addInitScript({ content: `(${observePeers.toString()})();(${observeAudio.toString()})();(${observeCinemaLighting.toString()})();(${observeCinemaGain.toString()})();` });
    await sender.goto(new URL('?monitor=sender', originUrl).href);
    await viewer.goto(new URL('?world=cinema&time=night&renderer=webgl', originUrl).href);
    await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption('screening');
    await requestPairing(sender, viewer); await button(sender, 'この視聴先を許可').click(); await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound'); await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.peak > .001));
    await setQuality(viewer, 'light'); await closeWorkspace(viewer);
    await viewer.waitForFunction(() => window.cinemaArrivalLamp === 0 && window.cinemaProjectionLive === 1
      && window.cinemaGainProbe.view && window.cinemaGainProbe.projection);
    await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await cinemaSolidFrame(sender, viewer, '#ffffff'); return { sender, viewer };
  }
  try {
    const { sender, viewer } = await pair(url);
    await openView(viewer, 'watch.sound');
    const soundSettings = { mode: await uiControl(viewer, 'monitor.audio.mode').inputValue(), volume: await uiControl(viewer, 'monitor.audio.volume').inputValue() };
    await closeWorkspace(viewer);
    const live = await viewer.evaluateHandle(selector => {
      const video = document.querySelector(selector), source = window.monitorSound.sourceReferences()[0];
      return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peers: window.monitorPeers.slice(),
        audioSource: source.source, audioContext: source.context };
    }, videoSelector);
    async function intact() {
      assert.equal(await live.evaluate((before, selector) => {
        const video = document.querySelector(selector), source = window.monitorSound.sourceReferences()[0];
        return video === before.video && video.srcObject === before.stream && !video.paused && video.readyState >= 2
          && before.tracks.every(track => video.srcObject.getTracks().includes(track) && track.readyState === 'live')
          && before.peers.length === window.monitorPeers.length && before.peers.every((peer, i) => peer === window.monitorPeers[i] && peer.connectionState === 'connected')
          && source.source === before.audioSource && source.context === before.audioContext && source.context.state === 'running'
          && window.monitorSound.read().some(row => row.hasStream && row.peak > .001);
      }, videoSelector), true, 'gain, view and quality keep the actual source/context/peer/stream/tracks and audible output');
    }
    const whites = {};
    for (const quality of ['light', 'high']) {
      await setQuality(viewer, quality); await cinemaSolidFrame(sender, viewer, '#ffffff');
      whites[quality] = {};
      for (const gain of [0, 1, 5]) {
        await cinemaGainPercent(viewer, gain * 100); await intact();
        // Capture the qualifying six-row pair atomically; later screenshots cannot evict its periodic row.
        const frame = await cinemaGainFrame(viewer, `cinema-room-white-${quality}-${gain}`, true);
        whites[quality][gain] = frame; evidence.frames.push({ quality, color: 'white', gain, ...frame });
        const capture = frame.condition.accountingCapture, counters = frame.condition.rendererCounters;
        assert.equal(capture.gain, frame.condition.gain, 'history capture and screenshot measurement retain the same gain');
        assert.ok(capture.drawSerial <= counters.drawSerial && capture.capturedAtMs <= counters.sampledAtMs,
          'frozen accounting precedes the separately recorded post-screenshot counters');
      }
      for (const surface of ['wall', 'floor', 'seat']) {
        const levels = [0, 1, 5].map(gain => whites[quality][gain].rois[surface].y);
        assert.ok(levels[2] - levels[0] >= 2 && levels[1] >= levels[0] - .5 && levels[2] >= levels[1] - .5,
          `${quality}/${surface}: actual surface response increases without changing projector calibration`);
        if (surface === 'floor') assert.ok(levels[1] - levels[0] >= 1 && levels[2] - levels[1] >= 1);
      }
      for (const gain of [1, 5]) {
        assert.equal(cinemaPixelDifference(whites[quality][0].rois.screen.pixels, whites[quality][gain].rois.screen.pixels).maximum, 0);
        for (const counter of ['links', 'programs', 'textures']) assert.equal(whites[quality][gain].condition.rendererCounters[counter], whites[quality][0].condition.rendererCounters[counter], 'gain-only updates add no observed GL allocations or recompiles');
        const baseFrames = whites[quality][0].condition.accountingCapture.drawAccounting;
        const gainFrames = whites[quality][gain].condition.accountingCapture.drawAccounting;
        const histories = [whites[quality][0], whites[quality][gain]].map(frame => frame.condition.accountingCapture.drawHistory);
        for (const [index, frames] of [baseFrames, gainFrames].entries()) {
          assert.equal(frames.length, 6);
          assert.deepEqual(frames.map(frame => frame.total), histories[index], 'each accounting row matches the original same-frame total draw history');
          for (const frame of frames) {
            assert.ok(frame.default > 0, 'the observed main/default framebuffer actually contains draw calls');
            assert.equal(frame.total, frame.default + frame.tile + frame.transport + frame.other, 'all actual GL draws are accounted');
            assert.equal(frame.other, 0, 'unclassified or other-context/offscreen draws cannot be discarded');
            assert.ok(frame.tile === 0 || frame.tile === 1);
            assert.equal(frame.transport, frame.tile, 'the existing periodic tile and transport update occurs as a pair');
            assert.equal(frame.default, baseFrames[0].default, 'gain keeps the same actual main/default-framebuffer draw count');
          }
        }
        for (const update of [0, 1]) {
          const baseline = baseFrames.filter(frame => frame.tile === update);
          const changed = gainFrames.filter(frame => frame.tile === update);
          assert.ok(baseline.length > 0 && changed.length > 0, 'both periodic transport phases are actually observed');
          assert.ok(changed.every(frame => frame.total === baseline[0].total), 'same-quality/same-update-phase total draw count remains unchanged');
        }
      }
    }
    await setQuality(viewer, 'light'); await cinemaGainPercent(viewer, 500);
    await cinemaSolidFrame(sender, viewer, '#000000'); const freshBlack = await cinemaGainFrame(viewer, 'cinema-room-black-before');
    evidence.frames.push({ color: 'black-before', gain: 5, ...freshBlack });
    for (const [index, color] of ['#ff0000', '#00ff00', '#0000ff'].entries()) {
      evidence.sourceFrames.push(await cinemaSolidFrame(sender, viewer, color)); const frames = {};
      for (const gain of [0, 5]) { await cinemaGainPercent(viewer, gain * 100); frames[gain] = await cinemaGainFrame(viewer, `cinema-room-rgb-${index}-${gain}`); evidence.frames.push({ color, gain, ...frames[gain] }); }
      for (const surface of ['wall', 'floor']) {
        const delta = frames[5].rois[surface].rgb.map((value, channel) => value - frames[0].rois[surface].rgb[channel]);
        assert.ok(delta[index] >= 2 && delta.every((value, channel) => channel === index || delta[index] - value >= 1), `${surface}: the actual reflected color follows the native source channel`);
      }
    }
    await cinemaSolidFrame(sender, viewer, '#000000'); const returnedBlack = await cinemaGainFrame(viewer, 'cinema-room-black-after');
    evidence.frames.push({ color: 'black-after', gain: 5, ...returnedBlack });
    for (const surface of ['wall', 'floor', 'seat']) for (let channel = 0; channel < 3; channel++) {
      assert.ok(Math.abs(returnedBlack.rois[surface].rgb[channel] - freshBlack.rois[surface].rgb[channel]) <= 1,
        'same-gain black returns to its original contrast-floor color without a stale RGB reflection');
    }
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
    const off = [];
    for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); off.push(await cinemaGainFrame(viewer, `cinema-room-projectionoff-${percent}`)); }
    for (const surface of ['screen', 'wall', 'floor', 'seat']) assert.equal(cinemaPixelDifference(off[0].rois[surface].pixels, off[1].rois[surface].pixels).maximum, 0);
    assert.deepEqual(off[0].condition.lamps, off[1].condition.lamps);
    evidence.frames.push(...off.map((frame, i) => ({ color: 'projection-off', gain: i * 5, ...frame })));
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 1); await cinemaSolidFrame(sender, viewer, '#ffffff');
    for (const mode of ['emergency', 'service']) {
      await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption(mode);
      await closeWorkspace(viewer); await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
      await waitCinemaGainLamps(viewer, mode === 'emergency' ? [0, 0, .96] : [.12, 1.12, 0]);
      const frames = [];
      for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); frames.push(await cinemaGainFrame(viewer, `cinema-room-${mode}-${percent}`)); }
      assert.deepEqual(frames[0].condition.lamps, frames[1].condition.lamps);
      for (const surface of ['screen', 'wall', 'floor', 'seat']) assert.equal(cinemaPixelDifference(frames[0].rois[surface].pixels, frames[1].rois[surface].pixels).maximum, 0, 'inactive projection leaves architectural/emergency output independent of screen gain');
      evidence.frames.push(...frames.map((frame, index) => ({ mode, gain: index * 5, ...frame })));
    }
    await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption('screening');
    await closeWorkspace(viewer); await viewer.waitForFunction(() => window.cinemaProjectionLive === 1);
    await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await setWorldLighting(viewer, 'on');
    await waitCinemaGainLamps(viewer, [.92, 1.12, 0]);
    const lit = [];
    for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); lit.push(await cinemaGainFrame(viewer, `cinema-room-architectural-on-${percent}`)); }
    assert.deepEqual(lit[0].condition.lamps, lit[1].condition.lamps);
    assert.equal(cinemaPixelDifference(lit[0].rois.screen.pixels, lit[1].rois.screen.pixels).maximum, 0);
    assert.ok(lit[1].rois.floor.y - lit[0].rois.floor.y >= 1, 'screen-driven carpet light still changes while house lighting remains on');
    evidence.frames.push(...lit.map((frame, index) => ({ mode: 'screening-house-on', gain: index * 5, ...frame })));
    await setWorldLighting(viewer, 'off'); await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await cinemaGainPercent(viewer, 100); await intact();
    await openView(viewer, 'watch.sound');
    assert.deepEqual({ mode: await uiControl(viewer, 'monitor.audio.mode').inputValue(), volume: await uiControl(viewer, 'monitor.audio.volume').inputValue() }, soundSettings);
    const before = await viewer.locator(videoSelector).evaluate(video => video.currentTime);
    await closeWorkspace(viewer); await navigateMonitorWithEvidence(viewer, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
    await navigateMonitorWithEvidence(viewer, { world: 'cinema', place: 'center', destinationLabel: '中段中央（R09）' });
    await intact();
    assert.ok(await viewer.locator(videoSelector).evaluate(video => video.currentTime) > before);
    await openView(viewer, 'watch.screening'); assert.equal(await uiControl(viewer, 'cinema.screen-light.strength').inputValue(), '100');
    evidence.lifetime = { sameNativeObjectsAndClock: true, soundSettings, scope: 'actual native RTC and audio graph; OS picker simulated; no IDs serialized' };
    await live.dispose();
    const baselineDist = process.env.CINEMA_SCREEN_LIGHT_BASELINE_DIST;
    if (baselineDist) {
      baselineServer = await preview({ logLevel: 'error', build: { outDir: baselineDist }, preview: { host: '127.0.0.1', port: 0 } });
      const baselineUrl = new URL(`http://127.0.0.1:${baselineServer.httpServer.address().port}/`);
      const baseline = await pair(baselineUrl); const comparisons = [];
      evidence.baseline = { dist: baselineDist, comparisons };
      for (const quality of ['light', 'high']) {
        await setQuality(baseline.viewer, quality); await cinemaSolidFrame(baseline.sender, baseline.viewer, '#ffffff');
        const frame = await cinemaGainFrame(baseline.viewer, `cinema-room-baseline-${quality}`);
        assert.deepEqual(frame.condition.viewport, whites[quality][1].condition.viewport);
        assert.deepEqual(frame.condition.view, whites[quality][1].condition.view);
        assert.deepEqual(frame.condition.projection, whites[quality][1].condition.projection);
        for (const surface of ['screen', 'wall', 'floor', 'seat']) {
          const old = frame.rois[surface], current = whites[quality][1].rois[surface];
          const difference = cinemaPixelDifference(old.pixels, current.pixels);
          comparisons.push({ quality, surface, difference });
          assert.ok(difference.mean <= 1 && old.rgb.every((value, channel) => Math.abs(value - current.rgb[channel]) <= 2), '100% preserves same-condition baseline screen and room output');
        }
      }
      evidence.baseline = { dist: baselineDist, comparisons };
    } else evidence.baseline = { unperformed: 'Optional parent-sealed baseline distribution was not supplied' };
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.every(peer => peer.connectionState === 'closed')), true);
  } finally {
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'cinema-screen-light-output.json'), JSON.stringify(evidence));
    await Promise.all(pairs.flatMap(pair => pair.map(page => page.context().close()))); await baselineServer?.close();
  }
});
