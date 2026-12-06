import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Group, PerspectiveCamera, Scene, Vector3 } from 'three';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.includes('/src/')) {
      const url = new URL(specifier, context.parentURL);
      if (!/\.[a-z]+$/i.test(url.pathname) && existsSync(fileURLToPath(new URL(`${url.href}.ts`)))) return nextResolve(`${url.href}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    return url.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context);
  },
});
const { MonitorView } = await import('../src/monitor/monitorView.ts');
const { MonitorSenderController } = await import('../src/monitor/monitorSenderController.ts');
const { adjustMonitorPlacement } = await import('../src/monitor/monitorPlacement.ts');
const { MonitorLocalPairing } = await import('../src/monitor/monitorPairing.ts');
const { createMonitorCommands, createMonitorSenderCommands, monitorOperationDescriptors, monitorSenderOperationDescriptors } = await import('../src/monitor/monitorCommands.ts');
const { projectImmersiveView } = await import('../src/xr/ImmersiveProjection.ts');
hooks.deregister();

class TestCanvas extends EventTarget {
  classList = { toggle() {} };
  drawnText = [];
  getContext() { return { clearRect() {}, fillRect() {}, fillText: text => this.drawnText.push(text) }; }
  setAttribute() {}
  hasPointerCapture() { return false; }
  remove() {}
}
class TestVideo extends EventTarget {
  hidden = true;
  muted = true;
  playsInline = true;
  srcObject = null;
  readyState = 0;
  videoWidth = 0;
  videoHeight = 0;
  pauses = 0;
  plays = 0;
  setAttribute() {}
  pause() { ++this.pauses; }
  play() { ++this.plays; return Promise.resolve(); }
  remove() {}
}
class TestTrack extends EventTarget {
  kind;
  readyState = 'live';
  enabled = true;
  muted = false;
  contentHint = '';
  constructor(kind) { super(); this.kind = kind; }
  getSettings() { return { displaySurface: 'browser', width: 1280, height: 720, frameRate: 60 }; }
  stop() { this.readyState = 'ended'; }
}
class TestStream extends EventTarget {
  tracks;
  constructor(tracks = []) { super(); this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter(track => track.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
  addTrack(track) { this.tracks.push(track); }
  removeTrack(track) { this.tracks = this.tracks.filter(candidate => candidate !== track); }
}

function installAudioContext(environment) {
  const contexts = [];
  const parameter = () => ({ value: 0, cancelScheduledValues() {}, setValueAtTime() {}, linearRampToValueAtTime() {} });
  const node = () => ({ connect(next) { return next; }, disconnect() {} });
  class Context extends EventTarget {
    state = 'suspended';
    currentTime = 1;
    destination = node();
    listener = {};
    sources = [];
    resumes = 0;
    constructor() { super(); contexts.push(this); }
    async resume() { ++this.resumes; this.state = 'running'; this.dispatchEvent(new Event('statechange')); }
    async close() { this.state = 'closed'; }
    createMediaStreamSource(stream) { const source = { ...node(), stream }; this.sources.push(source); return source; }
    createGain() { return { ...node(), gain: parameter() }; }
    createDynamicsCompressor() {
      return { ...node(), threshold: parameter(), knee: parameter(), ratio: parameter(), attack: parameter(), release: parameter() };
    }
    createWaveShaper() { return node(); }
  }
  environment.define('AudioContext', Context);
  return contexts;
}
function browser(t, getDisplayMedia = () => Promise.reject(new DOMException('', 'AbortError'))) {
  const previous = new Map();
  const define = (key, value) => {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  };
  const document = new EventTarget();
  document.visibilityState = 'visible';
  document.created = [];
  document.createElement = tag => {
    const element = tag === 'video' ? new TestVideo() : new TestCanvas();
    document.created.push(element);
    return element;
  };
  const window = new EventTarget();
  window.location = { origin: 'https://monitor.example', pathname: '/' };
  window.opener = null;
  window.isSecureContext = true;
  window.open = () => ({});
  let peerCount = 0;
  define('document', document);
  define('window', window);
  define('location', window.location);
  define('navigator', { mediaDevices: { getDisplayMedia, getSupportedConstraints: () => ({}) } });
  define('MediaStream', TestStream);
  define('RTCPeerConnection', class { constructor() { ++peerCount; } });
  t.after(() => {
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  return { peerCount: () => peerCount, define };
}
function viewer(t) {
  const camera = new PerspectiveCamera(60, 16 / 9, .1, 100);
  const scene = new Scene();
  const media = [];
  let sceneInput = true;
  const binding = { scene, camera, canUseSceneInput: () => sceneInput, releaseInput() {} };
  const monitor = new MonitorView(binding, { domElement: new TestCanvas(), xr: { isPresenting: false }, getRenderTarget: () => null },
    { append: element => media.push(element) }, { rig: new Group(), session: { observe: callback => { callback({}, null); return () => {}; } } });
  t.after(() => monitor.dispose());
  return { monitor, media, camera, binding, sceneInput: value => { sceneInput = value; } };
}

test('controller derives volume and scene placement from domain state without a panel', t => {
  browser(t);
  const { monitor, media, binding, sceneInput } = viewer(t);
  assert.equal(media.length, 1);
  assert.ok(media[0] instanceof TestVideo);
  assert.ok(document.created.flatMap(element => element.drawnText ?? []).includes('メニューの「画面共有」から接続できます'));
  monitor.setVolume(.42);
  assert.equal(monitor.read().audio.volume, .42);
  monitor.setVisible(true);
  assert.equal(monitor.grabTarget.available(), true);
  sceneInput(false);
  assert.equal(monitor.grabTarget.available(), false);
  sceneInput(true);
  monitor.setPlacementMode('move');
  assert.equal(monitor.blocksSceneInput, true);
  assert.equal(monitor.grabTarget.available(), false);
  const before = monitor.read().display.placement.positionMeters;
  monitor.adjustPlacement({ kind: 'translate', axis: 'right', meters: .1 });
  assert.ok(monitor.read().display.placement.positionMeters[0] > before[0]);
  monitor.rebind({ ...binding, scene: new Scene() }, null);
  assert.equal(monitor.read().display.placementMode, null);
  assert.equal(media.length, 1, 'rebind does not allocate another video');
  assert.equal(monitor.read().display.target, 'floating');
});

test('shared audio reports the effective media path and recovers the same requested stream', async t => {
  const environment = browser(t), contexts = installAudioContext(environment);
  const { monitor } = viewer(t);
  const stream = new TestStream([new TestTrack('video')]);
  const connected = { phase: 'connected', detail: '共有中', audio: { available: true, output: 'both' } };
  monitor.setConnectionState(connected);
  monitor.setStream(stream);
  assert.equal(monitor.read().audio.reason, 'off');
  assert.equal(monitor.audioActionLabel, '共有映像の音を再生');
  monitor.setConnectionState({ ...connected, audio: { available: true, output: 'pc', pcPlaybackSuppressed: true } });
  const suppressed = monitor.read().audio;
  assert.deepEqual({ reason: suppressed.reason, playback: suppressed.playback, requestedOn: suppressed.requestedOn,
    enabled: suppressed.toggleAvailability.enabled, recovery: suppressed.recoveryCommandId, status: suppressed.statusLabel },
    { reason: 'sender-muted', playback: 'unavailable', requestedOn: false, enabled: false, recovery: undefined, status: '送信停止中' });
  monitor.setConnectionState(connected);
  assert.equal(monitor.read().audio.reason, 'off', 'restoring sender output does not unmute explicit OFF intent');
  await monitor.toggleAudio();
  assert.equal(contexts[0].state, 'running');
  const context = contexts[0], createSource = context.createMediaStreamSource;
  assert.equal(monitor.read().audio.reason, 'receiver-missing');
  assert.equal(monitor.read().audio.requestedOn, true);
  assert.notEqual(monitor.read().audio.playback, 'on', 'an unlocked context alone cannot claim audible media');
  const track = new TestTrack('audio');
  const videoPauses = monitor.video.pauses, videoPlays = monitor.video.plays;
  context.createMediaStreamSource = () => { throw new Error('test-requested source failure'); };
  stream.addTrack(track);
  monitor.setStream(stream);
  assert.equal(monitor.video.pauses, videoPauses, 'same-stream notification preserves video playback');
  assert.equal(monitor.video.plays, videoPlays);
  assert.equal(monitor.read().audio.reason, 'graph-unavailable');
  await monitor.toggleAudio();
  assert.equal(monitor.read().audio.reason, 'graph-unavailable', 'a failed graph retry is distinct from a blocked context');
  context.createMediaStreamSource = createSource;
  await monitor.toggleAudio();
  assert.equal(monitor.read().audio.reason, 'ready');
  assert.equal(monitor.read().audio.playback, 'on');
  const source = context.sources[0];
  let notifications = 0;
  monitor.subscribe(() => { ++notifications; });
  const beforeMute = notifications;
  track.muted = true; track.dispatchEvent(new Event('mute'));
  assert.equal(monitor.read().audio.reason, 'track-muted');
  assert.notEqual(monitor.read().audio.playback, 'on');
  assert.ok(notifications > beforeMute, 'muted input is visible without waiting for a render frame');
  track.muted = false; track.dispatchEvent(new Event('unmute'));
  assert.equal(monitor.read().audio.reason, 'ready');
  monitor.setVolume(0);
  assert.equal(monitor.read().audio.reason, 'volume-zero');
  assert.equal(monitor.read().audio.recoveryCommandId, 'monitor.audio.volume');
  monitor.setVolume(.75); monitor.setMasterVolume(0);
  assert.equal(monitor.read().audio.reason, 'master-zero');
  assert.notEqual(monitor.read().audio.playback, 'on');
  monitor.setMasterVolume(1);
  monitor.setConnectionState({ ...connected, audio: { available: true, output: 'pc' } });
  assert.equal(monitor.read().audio.reason, 'sender-muted');
  assert.equal(monitor.read().audio.requestedOn, true);
  monitor.setConnectionState(connected);
  assert.equal(monitor.read().audio.reason, 'ready');
  context.state = 'suspended'; context.dispatchEvent(new Event('statechange'));
  assert.equal(monitor.read().audio.reason, 'context-suspended');
  assert.equal(monitor.audioActionLabel, '音声を再開');
  await monitor.toggleAudio();
  assert.equal(monitor.read().audio.reason, 'ready');
  assert.equal(contexts.length, 1);
  assert.equal(context.sources[0], source);
  assert.equal(monitor.video.srcObject, stream);
  // An intentional movie stop is distinct from context/input failure.
  let paused = true;
  monitor.theater = { cinema: { paused: () => paused, project() {} } };
  Object.defineProperty(monitor.screen, 'isFloating', { configurable: true, get: () => false });
  Object.defineProperty(monitor.screen, 'projectedTexture', { configurable: true, get: () => ({}) });
  monitor.screen.group.visible = true;
  monitor.syncSharedAudio();
  assert.equal(monitor.read().audio.reason, 'cinema-paused');
  assert.equal(monitor.read().audio.requestedOn, true);
  paused = false; monitor.screen.group.visible = false; monitor.syncSharedAudio();
  assert.equal(monitor.read().audio.reason, 'cinema-hidden');
  monitor.videoNeedsPlay = true; monitor.syncSharedAudio();
  assert.equal(monitor.read().audio.reason, 'video-blocked');
  assert.equal(monitor.read().audio.recoveryCommandId, 'monitor.video.retry');
  monitor.videoNeedsPlay = false;
  monitor.screen.group.visible = true; monitor.syncSharedAudio();
  assert.equal(monitor.read().audio.reason, 'ready');
  monitor.theater = null;
  delete monitor.screen.isFloating; delete monitor.screen.projectedTexture;
  await monitor.toggleAudio();
  context.state = 'suspended'; context.dispatchEvent(new Event('statechange'));
  assert.equal(monitor.read().audio.reason, 'off', 'suspension never converts an explicit stop into a start request');
  assert.equal(context.resumes, 2);
  await monitor.toggleAudio();
  stream.removeTrack(track);
  monitor.setStream(stream);
  assert.equal(monitor.read().audio.reason, 'receiver-missing');
  monitor.setConnectionState({ ...connected, audio: { available: false, output: 'both' } });
  assert.equal(monitor.read().audio.reason, 'source-missing');
  assert.match(monitor.read().audio.detail, /選び直し/);
  monitor.setConnectionState({ phase: 'ended', detail: '終了', audio: { available: false, output: 'both' } });
  monitor.setConnectionState(connected);
  assert.equal(monitor.read().audio.requestedOn, false, 'a new connection starts off');
});

test('approval is UI-only and safe snapshots/catalog do not read or contain pairing values', async t => {
  const environment = browser(t);
  const uiFixture = '123456';
  environment.define('fetch', async (url, init = {}) => {
    if (String(url).endsWith('/join')) return new Response(JSON.stringify({ sessionId: 'test-session', token: 'test-role',
      snapshot: { revision: 1, phase: 'pending', verification: uiFixture, audio: { available: false, output: 'both' } } }));
    if (String(url).endsWith('/poll')) return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')), { once: true }));
    return new Response(JSON.stringify({ snapshot: { revision: 2, phase: 'closed', audio: { available: false, output: 'both' } } }));
  });
  const { monitor } = viewer(t);
  await monitor.connectCode('TEST-TEST-TEST');
  assert.equal(monitor.read().connection.phase, 'approval');
  assert.equal(environment.peerCount(), 0, 'approval never creates a peer');
  assert.equal(monitor.readPairingDisplay().verification, uiFixture);
  assert.equal(JSON.stringify(monitor.read()).includes(uiFixture), false);
  const commands = createMonitorCommands(monitor);
  const verification = commands.find(command => command.id === 'monitor.connection.verification');
  assert.equal(verification.semantics.readOnly, true);
  assert.equal(verification.invoke, undefined);
  assert.equal(verification.read().value, undefined);
  assert.equal(JSON.stringify(commands.map(command => command.read())).includes(uiFixture), false);
  monitor.disconnect();
  assert.deepEqual(monitor.readPairingDisplay(), {});
  assert.equal(monitor.read().connection.phase, 'ended');
});

test('capture chooser is called synchronously and a stopped late capture releases every track', async t => {
  let resolveCapture;
  let calls = 0;
  browser(t, () => { ++calls; return new Promise(resolve => { resolveCapture = resolve; }); });
  const sender = new MonitorSenderController();
  t.after(() => sender.dispose());
  const pending = sender.start();
  assert.equal(calls, 1, 'picker must be entered before returning the promise');
  assert.equal(sender.read().choosing, true);
  sender.stop();
  const track = new TestTrack('video');
  resolveCapture(new TestStream([track]));
  await pending;
  assert.equal(track.readyState, 'ended');
  assert.equal(sender.read().active, false);
  assert.equal(sender.read().phase, 'ended');
});

test('captured sender waits without claiming transmission and exposes its code only at the UI sink', async t => {
  const track = new TestTrack('video');
  const environment = browser(t, () => Promise.resolve(new TestStream([track])));
  const uiFixture = 'TEST-SAFE-CODE';
  environment.define('fetch', async (url, init = {}) => {
    const snapshot = { revision: 0, phase: 'waiting', audio: { available: false, output: 'pc' } };
    if (String(url).endsWith('/create')) return new Response(JSON.stringify({ sessionId: 'test-session', token: 'test-role', code: uiFixture, snapshot }));
    if (String(url).endsWith('/poll')) return new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('', 'AbortError')), { once: true }));
    return new Response(JSON.stringify({ snapshot }));
  });
  const sender = new MonitorSenderController();
  t.after(() => sender.dispose());
  await sender.start();
  assert.equal(sender.read().phase, 'waiting');
  assert.equal(sender.read().active, true);
  assert.equal(sender.read().detail.startsWith('共有中'), false);
  assert.equal(sender.readPairingDisplay().code, uiFixture);
  assert.equal(JSON.stringify(sender.read()).includes(uiFixture), false);
  assert.equal(JSON.stringify(createMonitorSenderCommands(sender).map(command => command.read())).includes(uiFixture), false);
  assert.equal(environment.peerCount(), 0);
  sender.stop();
  assert.equal(track.readyState, 'ended');
  assert.deepEqual(sender.readPairingDisplay(), {});
});

test('sender readonly pairing commands and metadata can be constructed without any value getter', () => {
  const inaccessible = new Proxy({}, { get() { throw new Error('Value getter must not run'); } });
  const commands = createMonitorSenderCommands(inaccessible);
  const code = commands.find(command => command.id === 'sender.pairing.code');
  assert.equal(code.invoke, undefined);
  assert.equal(code.read().value, undefined);
  const descriptors = [...monitorOperationDescriptors, ...monitorSenderOperationDescriptors];
  assert.equal(new Set(descriptors.map(item => item.id)).size, descriptors.length);
  assert.ok(descriptors.find(item => item.id === 'sender.pairing.code').sensitive);
  assert.equal(descriptors.find(item => item.id === 'sender.pairing.code').invokes, false);
  assert.deepEqual(monitorSenderOperationDescriptors.flatMap(item => item.featureBindings)
    .filter(binding => binding.featureId === 'sender.approval').map(binding => binding.option).sort(), ['allow', 'reject', 'verification']);
  assert.equal(JSON.stringify(descriptors).includes('test-role'), false);
});

test('audio action projects retained intent while its status describes effective playback', () => {
  const available = Object.freeze({ enabled: true });
  const unavailable = Object.freeze({ enabled: false, reason: Object.freeze({ code: 'monitor-audio-unavailable', message: '共有音声は停止中です。' }) });
  const cases = [
    { name: 'new pairing begins off', requestedOn: false, playback: 'off', availability: available, label: '共有映像の音を再生' },
    { name: 'both output is on', requestedOn: true, playback: 'on', availability: available, label: '音声を止める' },
    { name: 'pc-only retains intent with unavailable playback', requestedOn: true, playback: 'unavailable', availability: unavailable, label: '音声を止める', output: 'pc' },
    { name: 'both output restores retained intent', requestedOn: true, playback: 'on', availability: available, label: '音声を止める' },
    { name: 'source audio loss retains intent without claiming playback', requestedOn: true, playback: 'unavailable', availability: unavailable, label: '音声を止める' },
    { name: 'source audio return restores playback', requestedOn: true, playback: 'on', availability: available, label: '音声を止める' },
    { name: 'interrupted playback retains intent and offers recovery', requestedOn: true, playback: 'retry', availability: available, label: '音声を再開' },
    { name: 'starting remains cancelable', requestedOn: true, playback: 'starting', availability: available, label: '音声の開始を取り消す', busy: true },
    { name: 'canceled start is off', requestedOn: false, playback: 'off', availability: available, label: '共有映像の音を再生' },
    { name: 'failed start offers retry', requestedOn: false, playback: 'retry', availability: available, label: '音声を再開' },
    { name: 'retry start is cancelable', requestedOn: true, playback: 'starting', availability: available, label: '音声の開始を取り消す', busy: true },
    { name: 'retry completion is on', requestedOn: true, playback: 'on', availability: available, label: '音声を止める' },
    { name: 'ended pairing has no retained intent', requestedOn: false, playback: 'unavailable', availability: unavailable, label: '共有映像の音を再生' },
  ];
  let current;
  let reads = 0;
  let toggles = 0;
  const monitor = {
    read() { ++reads; return current.snapshot; },
    get audioActionLabel() { return current.label; },
    toggleAudio() { ++toggles; return Promise.resolve(); },
  };
  const command = createMonitorCommands(monitor).find(item => item.id === 'monitor.audio.toggle');
  for (const scenario of cases) {
    const detail = scenario.availability.enabled ? '' : scenario.availability.reason.message;
    const audio = Object.freeze({ requestedOn: scenario.requestedOn, playback: scenario.playback,
      senderOutput: scenario.output ?? 'both', toggleAvailability: scenario.availability, detail });
    current = { label: scenario.label, snapshot: Object.freeze({ audio }) };
    const before = reads;
    const state = command.read();
    assert.equal(reads, before + 1, `${scenario.name}: one coherent domain snapshot`);
    assert.equal(state.value, scenario.requestedOn, scenario.name);
    assert.equal(state.availability, scenario.availability, scenario.name);
    assert.equal(state.status, detail, scenario.name);
    assert.equal(state.label, scenario.label, scenario.name);
    assert.equal(state.busy, scenario.busy === true, scenario.name);
    assert.equal(audio.requestedOn, scenario.requestedOn, `${scenario.name}: preference is not consumed or changed`);
    const projection = projectImmersiveView({ id: 'watch.sound', revision: 1, worldRevision: 1, title: '共有音声',
      breadcrumb: ['操作', '映像を見る'], controls: [command], status: [], close() {} }, 0);
    const target = projection.targets.find(item => item.id === command.id);
    assert.equal(command.semantics.stateText, 'none');
    assert.equal(target.selected, undefined, `${scenario.name}: XR shows the action and effective status instead of an intent-on marker`);
    assert.equal(target.availability, scenario.availability, scenario.name);
    if (scenario.busy) {
      assert.equal(state.availability.enabled, true, 'Pending audio remains cancelable');
      const priorToggles = toggles;
      command.invoke(undefined, { source: 'xr', gesture: 'xr-select', at: 0, viewId: 'watch.sound', viewRevision: 1, worldRevision: 1, commandId: command.id });
      assert.equal(toggles, priorToggles + 1, 'Pending audio action still forwards cancellation to its owner');
    }
  }
});

test('XR capture commands request browser preparation without opening a popup', () => {
  let popups = 0;
  const preparation = [];
  const monitor = { openLocalShare() { ++popups; }, openSenderPage() { ++popups; } };
  const commands = createMonitorCommands(monitor, { prepareBrowser: task => preparation.push(task) });
  const invocation = { source: 'xr', gesture: 'xr-select', at: 0, viewId: 'watch.source', viewRevision: 1, worldRevision: 1, commandId: '' };
  for (const id of ['monitor.connect.local', 'monitor.sender.link']) {
    commands.find(command => command.id === id).invoke(undefined, { ...invocation, commandId: id });
    assert.equal(monitorOperationDescriptors.find(item => item.id === id).browserPreparation, 'capture');
  }
  assert.deepEqual(preparation, ['capture', 'capture']);
  assert.equal(popups, 0);
  commands.find(command => command.id === 'monitor.connect.local').invoke(undefined, { ...invocation, source: 'dom' });
  assert.equal(popups, 1);
});

test('local handoff pending notification terminates on expiry, cancellation and blocked popup', t => {
  browser(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const changes = [];
  const pairing = new MonitorLocalPairing(() => {}, window, () => changes.push(pairing.pending));
  t.after(() => pairing.cancel());
  assert.equal(pairing.open(new URL('https://monitor.example/?monitor=sender')), true);
  assert.deepEqual(changes, [true]);
  t.mock.timers.tick(120_000);
  assert.equal(pairing.pending, false);
  assert.equal(pairing.getState(), 'expired');
  assert.deepEqual(changes, [true, false]);
  pairing.open(new URL('https://monitor.example/?monitor=sender'));
  pairing.cancel();
  assert.equal(pairing.getState(), 'cancelled');
  window.open = () => null;
  assert.equal(pairing.open(new URL('https://monitor.example/?monitor=sender')), false);
  assert.equal(pairing.pending, false);
  assert.equal(pairing.getState(), 'blocked');
});

test('placement alternatives use viewer space through a rotated parent and preserve uniform bounds', () => {
  const parent = new Group();
  parent.rotation.y = Math.PI / 2;
  const object = new Group();
  parent.add(object);
  const camera = new PerspectiveCamera();
  camera.rotation.y = Math.PI / 2;
  const before = object.getWorldPosition(new Vector3());
  assert.equal(adjustMonitorPlacement(object, camera, { kind: 'translate', axis: 'forward', meters: 1 }), true);
  const after = object.getWorldPosition(new Vector3());
  assert.ok(Math.abs(after.x - before.x + 1) < 1e-9);
  assert.ok(Math.abs(after.z - before.z) < 1e-9);
  adjustMonitorPlacement(object, camera, { kind: 'scale', factor: 100 });
  assert.deepEqual(object.scale.toArray(), [5, 5, 5]);
  adjustMonitorPlacement(object, camera, { kind: 'scale', factor: .0001 });
  assert.deepEqual(object.scale.toArray(), [.25, .25, .25]);
  const quaternion = object.quaternion.clone();
  assert.equal(adjustMonitorPlacement(object, camera, { kind: 'rotate', axis: 'yaw', radians: NaN }), false);
  assert.equal(adjustMonitorPlacement(object, camera, { kind: 'scale', factor: 0 }), false);
  assert.equal(object.quaternion.equals(quaternion), true);
});
