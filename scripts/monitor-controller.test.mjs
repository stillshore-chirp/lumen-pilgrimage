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
  setAttribute() {}
  pause() {}
  play() { return Promise.resolve(); }
  remove() {}
}
class TestTrack extends EventTarget {
  kind;
  readyState = 'live';
  enabled = true;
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
  assert.ok(document.created.flatMap(element => element.drawnText ?? []).includes('操作の「映像を見る」から接続できます'));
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

test('audio toggle projects current playback while retaining intent across output restrictions and recovery', () => {
  const available = Object.freeze({ enabled: true });
  const unavailable = Object.freeze({ enabled: false, reason: Object.freeze({ code: 'monitor-audio-unavailable', message: '共有音声は停止中です。' }) });
  const cases = [
    { name: 'new pairing begins off', requestedOn: false, playback: 'off', availability: available, label: 'モニター音声 オフ', pressed: false },
    { name: 'both output is on', requestedOn: true, playback: 'on', availability: available, label: 'モニター音声 オン', pressed: true },
    { name: 'pc-only stops the current control but retains on intent', requestedOn: true, playback: 'unavailable', availability: unavailable, label: 'モニター音声 停止中', pressed: false, output: 'pc' },
    { name: 'both output restores the retained on intent', requestedOn: true, playback: 'on', availability: available, label: 'モニター音声 オン', pressed: true },
    { name: 'source audio loss retains intent without claiming playback', requestedOn: true, playback: 'unavailable', availability: unavailable, label: 'モニター音声 停止中', pressed: false },
    { name: 'source audio return restores current on state', requestedOn: true, playback: 'on', availability: available, label: 'モニター音声 オン', pressed: true },
    { name: 'interrupted playback is not pressed solely because intent remains on', requestedOn: true, playback: 'off', availability: available, label: 'モニター音声 オフ', pressed: false },
    { name: 'starting remains pressed and cancelable', requestedOn: true, playback: 'starting', availability: available, label: 'モニター音声 開始待ち', pressed: true, busy: true },
    { name: 'canceled start is off', requestedOn: false, playback: 'off', availability: available, label: 'モニター音声 オフ', pressed: false },
    { name: 'failed start can retry without claiming current playback', requestedOn: false, playback: 'retry', availability: available, label: 'モニター音声 オフ', pressed: false },
    { name: 'retry start is cancelable', requestedOn: true, playback: 'starting', availability: available, label: 'モニター音声 開始待ち', pressed: true, busy: true },
    { name: 'retry completion is on', requestedOn: true, playback: 'on', availability: available, label: 'モニター音声 オン', pressed: true },
    { name: 'ended pairing has no retained on intent', requestedOn: false, playback: 'unavailable', availability: unavailable, label: 'モニター音声 オフ', pressed: false },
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
    assert.equal(state.value, scenario.pressed, scenario.name);
    assert.equal(state.availability, scenario.availability, scenario.name);
    assert.equal(state.status, detail, scenario.name);
    assert.equal(state.label, scenario.label, scenario.name);
    assert.equal(state.busy, scenario.busy === true, scenario.name);
    assert.equal(audio.requestedOn, scenario.requestedOn, `${scenario.name}: preference is not consumed or changed`);
    const projection = projectImmersiveView({ id: 'watch.sound', revision: 1, worldRevision: 1, title: '共有音声',
      breadcrumb: ['操作', '映像を見る'], controls: [command], status: [], close() {} }, 0);
    const target = projection.targets.find(item => item.id === command.id);
    assert.equal(target.selected, scenario.pressed, `${scenario.name}: XR uses the same current toggle value`);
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
