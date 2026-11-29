import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { ArrayCamera, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, PlaneGeometry, Raycaster, Scene, Vector2, Vector3 } from 'three';
import { MonitorObject, MONITOR_MIN_SCALE, MONITOR_MAX_SCALE } from '../src/monitor/monitorObject.ts';
import { measureMonitorVideo, describeMonitorVideo } from '../src/monitor/monitorVideoMetrics.ts';

const desktopUrl = new URL('../src/monitor/monitorDesktop.ts', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    const path = specifier === './monitorObject' && context.parentURL === desktopUrl ? './monitorObject.ts' : specifier;
    return nextResolve(path, context);
  },
});
const { MonitorDesktop } = await import(desktopUrl);
hooks.deregister();

function createMonitor(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const statusText = [];
  const context = {
    clearRect() {}, fillRect() {},
    fillText(text) { statusText.push(text); }
  };
  const document = new EventTarget();
  document.visibilityState = 'visible';
  document.createElement = () => ({ getContext: () => context });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  const scene = new Scene();
  const monitor = new MonitorObject();
  scene.add(monitor.group);
  t.after(() => {
    monitor.dispose();
    if (previous) Object.defineProperty(globalThis, 'document', previous);
    else delete globalThis.document;
  });
  return { monitor, scene, statusText };
}

function makeCamera() {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.12, 2500);
  camera.position.set(40, 12, -55);
  camera.rotation.y = 0.71;
  return camera;
}

test('invisible stereo emitters follow the actual fitted display edges and world scale', t => {
  const { monitor } = createMonitor(t);
  const camera = makeCamera();
  monitor.reset(camera);
  monitor.group.scale.setScalar(1.7);
  monitor.group.rotation.set(.12, .83, -.14);
  monitor.group.updateMatrixWorld(true);
  const [left, right] = monitor.audioEmitters;
  assert.equal(left.type, 'Object3D');
  assert.equal(right.type, 'Object3D');
  const a = left.getWorldPosition(new Vector3());
  const b = right.getWorldPosition(new Vector3());
  assert.ok(Math.abs(a.distanceTo(b) - 2.7 * 1.7) < 1e-10);
  const surface = monitor.group.getObjectByName('monitor-surface');
  assert.equal(left.parent, surface);
  assert.equal(right.parent, surface);
  const target = new Mesh(new PlaneGeometry(6, 3), new MeshBasicMaterial());
  target.position.set(-11, 4, 8);
  monitor.setTarget(target);
  assert.ok(Math.abs(left.getWorldPosition(a).distanceTo(right.getWorldPosition(b)) - 6) < 1e-10);
  target.geometry.dispose();
  target.material.dispose();
});

function pointerAtMonitor(camera, monitor) {
  camera.updateMatrixWorld(true);
  const projection = monitor.group.getWorldPosition(new Vector3()).project(camera);
  return new Vector2(projection.x, projection.y);
}

test('one monitor resets in front of the viewer and retains its world transform when hidden', t => {
  const { monitor, scene } = createMonitor(t);
  const camera = makeCamera();
  const rig = new Group();
  rig.position.set(-4, 3, 7);
  rig.rotation.y = -0.2;
  rig.add(camera);
  scene.add(rig);

  monitor.reset(camera);
  const point = monitor.group.position.clone();
  const viewer = camera.getWorldPosition(new Vector3());
  const toViewer = viewer.clone().sub(point).normalize();
  assert.ok(monitor.group.getWorldDirection(new Vector3()).dot(toViewer) > 0.999);
  const aim = pointerAtMonitor(camera, monitor);
  assert.ok(Math.abs(aim.x) < 0.001 && Math.abs(aim.y) < 0.12);
  assert.ok(point.distanceTo(viewer) > 3 && point.distanceTo(viewer) < 4);
  const raycaster = new Raycaster();
  raycaster.setFromCamera(aim, camera);
  assert.equal(monitor.intersect(raycaster), undefined);
  monitor.setVisible(true);
  assert.ok(monitor.intersect(raycaster));

  camera.position.add(new Vector3(16, 2, 3));
  camera.rotation.y -= 0.4;
  monitor.update();
  assert.ok(monitor.group.position.equals(point));
  monitor.setVisible(false);
  assert.equal(monitor.intersect(raycaster), undefined);
  monitor.setVisible(true);
  assert.ok(monitor.group.position.equals(point));

  monitor.group.scale.setScalar(2);
  monitor.reset(camera);
  assert.deepEqual(monitor.group.scale.toArray(), [1, 1, 1]);
  assert.ok(monitor.group.position.distanceTo(point) > 10);
  assert.equal(scene.children.filter(child => child.name === 'virtual-monitor').length, 1);
});

test('desktop drag requires a hit, accepts an updated hit after moving, and bounds scale', t => {
  const { monitor } = createMonitor(t);
  const camera = makeCamera();
  const desktop = new MonitorDesktop(monitor);
  monitor.reset(camera);
  monitor.setVisible(true);
  const aim = pointerAtMonitor(camera, monitor);
  const origin = monitor.group.position.clone();
  const startRotation = monitor.group.quaternion.clone();
  assert.equal(desktop.begin(camera, new Vector2(-0.95, 0.95), 'move', 1, 0, 0), false);
  assert.equal(desktop.begin(camera, aim, 'move', 1, 100, 100), true);
  assert.equal(desktop.begin(camera, aim, 'rotate', 2, 100, 100), false);
  const movedAim = aim.clone().add(new Vector2(0.45, 0.12));
  assert.equal(desktop.move(camera, movedAim, 2, 300, 120), false);
  assert.ok(monitor.group.position.equals(origin));
  assert.equal(desktop.move(camera, movedAim, 1, 300, 120), true);
  assert.ok(monitor.group.position.distanceTo(origin) > 1);
  desktop.end(1);
  const movedPosition = monitor.group.position.clone();
  assert.equal(desktop.move(camera, aim, 1, 100, 100), false);
  assert.ok(monitor.group.position.equals(movedPosition));

  assert.equal(desktop.begin(camera, aim, 'rotate', 1, 100, 100), false);
  assert.equal(desktop.begin(camera, movedAim, 'rotate', 1, 300, 120), true);
  desktop.move(camera, movedAim, 1, 348, 137);
  assert.ok(monitor.group.quaternion.angleTo(startRotation) > 0.2);
  assert.ok(monitor.group.position.equals(movedPosition));
  desktop.cancel();

  assert.equal(desktop.begin(camera, movedAim, 'scale', 1, 300, 120), true);
  desktop.move(camera, movedAim, 1, 1500, -1500);
  assert.deepEqual(monitor.group.scale.toArray(), [MONITOR_MAX_SCALE, MONITOR_MAX_SCALE, MONITOR_MAX_SCALE]);
  desktop.move(camera, movedAim, 1, -1500, 1500);
  assert.deepEqual(monitor.group.scale.toArray(), [MONITOR_MIN_SCALE, MONITOR_MIN_SCALE, MONITOR_MIN_SCALE]);
  monitor.setVisible(false);
  assert.equal(desktop.move(camera, movedAim, 1, 500, 130), false);
  monitor.setVisible(true);
  assert.equal(desktop.begin(camera, movedAim, 'scale', 1, 300, 120), true);
});

test('a steep downward view gets a readable screen that can be selected from behind', t => {
  const { monitor } = createMonitor(t);
  const camera = makeCamera();
  const screen = monitor.group.getObjectByName('monitor-surface');
  monitor.setVisible(true);
  for (const degrees of [40, 88]) {
    camera.rotation.x = -degrees * Math.PI / 180;
    monitor.reset(camera);
    camera.updateMatrixWorld(true);
    screen.updateWorldMatrix(true, false);
    for (const corner of [new Vector3(-0.5, -0.5, 0), new Vector3(0.5, 0.5, 0)]) {
      const projected = screen.localToWorld(corner).project(camera);
      assert.ok(Math.abs(projected.x) < 1 && Math.abs(projected.y) < 1);
    }
  }
  const center = monitor.group.position;
  const front = monitor.group.getWorldDirection(new Vector3());
  const fromBack = center.clone().addScaledVector(front, -1);
  assert.ok(monitor.intersect(new Raycaster(fromBack, front)));
});

test('one frameless plane follows video aspect and yields to status after playback is lost', t => {
  const { monitor, statusText } = createMonitor(t);
  const screen = monitor.group.getObjectByName('monitor-surface');
  assert.deepEqual(monitor.group.children, [screen]);
  assert.equal(screen.geometry.type, 'PlaneGeometry');
  const statusTexture = screen.material.map;
  const track = { readyState: 'live', enabled: true, muted: false };
  const video = {
    srcObject: { getVideoTracks: () => [track] }, paused: false, ended: false,
    readyState: 1, HAVE_CURRENT_DATA: 2, videoWidth: 0, videoHeight: 0
  };

  monitor.setVisible(true);
  monitor.setVideo(video);
  assert.equal(screen.material.map, statusTexture);
  assert.equal(screen.material.transparent, true);
  assert.ok(statusText.includes('映像は未接続です'));

  Object.assign(video, { readyState: 2, videoWidth: 1920, videoHeight: 1080 });
  monitor.update();
  assert.ok(screen.material.map.isVideoTexture);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 16 / 9) < 1e-8);
  assert.equal(screen.material.transparent, false);
  const firstTexture = screen.material.map;
  let firstTextureDisposed = false;
  firstTexture.addEventListener('dispose', () => { firstTextureDisposed = true; });

  Object.assign(video, { videoWidth: 720, videoHeight: 1280 });
  monitor.update();
  assert.ok(firstTextureDisposed);
  assert.notEqual(screen.material.map, firstTexture);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 9 / 16) < 1e-8);
  assert.ok(screen.scale.x < screen.scale.y);

  track.muted = true;
  monitor.setStatus('共有が停止されました');
  monitor.update();
  assert.equal(screen.material.map, statusTexture);
  assert.equal(screen.material.transparent, true);
  assert.ok(statusText.includes('共有が停止されました'));

  track.muted = false;
  monitor.update();
  assert.ok(screen.material.map.isVideoTexture);
  monitor.setVideo(null);
  assert.equal(screen.material.map, statusTexture);
});

test('fixed television reuses the live texture and preserves the floating placement', t => {
  const { monitor, scene } = createMonitor(t);
  const tv = new Mesh(new PlaneGeometry(1.44, .81), new MeshBasicMaterial());
  scene.add(tv);
  t.after(() => {
    tv.geometry.dispose();
    tv.material.dispose();
  });
  const camera = makeCamera();
  monitor.reset(camera);
  monitor.group.scale.setScalar(2);
  monitor.setVisible(true);
  const position = monitor.group.position.clone();
  const screen = monitor.group.children[0];
  const track = { readyState: 'live', enabled: true, muted: false };
  monitor.setVideo({
    srcObject: { getVideoTracks: () => [track] }, paused: false, ended: false,
    readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 720, videoHeight: 1280,
  });
  const texture = screen.material.map;
  assert.ok(texture.isVideoTexture);
  monitor.setTarget(tv);
  assert.equal(monitor.isVisible, true);
  assert.equal(monitor.group.visible, false);
  assert.equal(screen.parent, tv);
  assert.equal(screen.material.map, texture);
  assert.equal(screen.scale.y, .81);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 9 / 16) < 1e-8);
  assert.equal(monitor.intersect(new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, -1))), undefined);

  monitor.setTarget(null);
  assert.equal(monitor.group.visible, true);
  assert.ok(monitor.group.position.equals(position));
  assert.equal(screen.parent, monitor.group);
  assert.equal(screen.material.map, texture);
  assert.equal(screen.scale.y, 2.7 * 9 / 16);

  monitor.setTarget(tv);
  monitor.setVisible(false);
  assert.equal(monitor.isVisible, false);
  assert.equal(tv.visible, true);
  assert.equal(screen.visible, false);
  assert.equal(screen.material.map.isVideoTexture, undefined);
});

test('video supply diagnostics count actual surface draws and distinct texture updates, not update calls', t => {
  const { monitor, scene } = createMonitor(t);
  monitor.setVisible(true);
  const track = { readyState: 'live', enabled: true, muted: false };
  monitor.setVideo({
    srcObject: { getVideoTracks: () => [track] }, paused: false, ended: false,
    readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 320, videoHeight: 180,
    requestVideoFrameCallback() { return 1; }, cancelVideoFrameCallback() {},
  });
  const screen = monitor.group.children[0];
  let renderTarget = null;
  const renderer = { info: { render: { frame: 1 } }, getRenderTarget: () => renderTarget };
  const camera = makeCamera();
  monitor.beginPresentationFrame(camera);
  monitor.update();
  monitor.update();
  assert.equal(monitor.surfaceFrames().renderedFrames, 0);
  assert.equal(monitor.surfaceFrames().videoFrames, 0);
  screen.material.map.onUpdate(screen.material.map);
  screen.onAfterRender(renderer, scene, camera);
  screen.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().renderedFrames, 1);
  assert.equal(monitor.surfaceFrames().videoFrames, 1);
  renderer.info.render.frame = 2;
  screen.onAfterRender(renderer, scene, camera.clone());
  assert.equal(monitor.surfaceFrames().renderedFrames, 1, 'a reflection camera is excluded even when its renderer frame differs');
  renderTarget = {};
  screen.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().renderedFrames, 1, 'an auxiliary render target with the main camera is excluded');
  renderTarget = null;
  monitor.beginPresentationFrame(camera);
  screen.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().renderedFrames, 2);
  assert.equal(monitor.surfaceFrames().videoFrames, 1, 'redrawing a frozen texture is not a new video frame');
  screen.material.map.needsUpdate = true;
  renderer.info.render.frame = 3;
  screen.material.map.onUpdate(screen.material.map);
  monitor.beginPresentationFrame(camera);
  screen.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().videoFrames, 2);
  const left = makeCamera();
  const right = makeCamera();
  monitor.beginPresentationFrame(new ArrayCamera([left, right]));
  screen.onAfterRender(renderer, scene, left);
  screen.onAfterRender(renderer, scene, right);
  assert.equal(monitor.surfaceFrames().renderedFrames, 4, 'two main XR eyes count as one presentation tick');
  assert.equal(monitor.surfaceFrames().videoFrames, 2);
  const target = new Mesh(new PlaneGeometry(1, 1), new MeshBasicMaterial());
  monitor.setTarget(target, true);
  assert.equal(monitor.surfaceFrames(), null, 'projection through a separate shader is outside this surface observer');
  monitor.setTarget(null);
  monitor.setVisible(false);
  assert.equal(monitor.surfaceFrames(), null);
  target.geometry.dispose();
  target.material.dispose();
});

test('texture dirty flags and repeated draws are not counted as fresh upload submissions', t => {
  const { monitor, scene } = createMonitor(t);
  const camera = makeCamera();
  const renderer = { getRenderTarget: () => null };
  monitor.setVisible(true);
  monitor.setVideo({ srcObject: { getVideoTracks: () => [{ readyState: 'live', enabled: true, muted: false }] },
    paused: false, ended: false, readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 320, videoHeight: 180,
    requestVideoFrameCallback() { return 1; }, cancelVideoFrameCallback() {} });
  const surface = monitor.group.children[0];
  const texture = surface.material.map;
  monitor.beginPresentationFrame(camera);
  surface.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().videoFrames, 0, 'a dirty version without upload is not fresh supply');
  texture.onUpdate(texture);
  surface.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().videoFrames, 1);
  const version = texture.version;
  for (let index = 0; index < 10; ++index) { monitor.update(); monitor.beginPresentationFrame(camera); surface.onAfterRender(renderer, scene, camera); }
  assert.equal(texture.version, version);
  assert.equal(monitor.surfaceFrames().videoFrames, 1, 'repeated frozen or low-fps frames are not fresh');
  texture.needsUpdate = true;
  texture.needsUpdate = true;
  texture.onUpdate(texture);
  monitor.beginPresentationFrame(camera);
  surface.onAfterRender(renderer, scene, camera);
  assert.equal(monitor.surfaceFrames().uploadFrames, 2);
  assert.equal(monitor.surfaceFrames().videoFrames, 2, 'coalesced versions produce one latest upload and fresh draw');
});


test('actual Three fallback keeps static-video draws and uploads measurable but fresh supply unavailable', async t => {
  const { monitor, scene } = createMonitor(t);
  const savedPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let now = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  t.after(() => Object.defineProperty(globalThis, 'performance', savedPerformance));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const video = { srcObject: { getVideoTracks: () => [{ readyState: 'live', enabled: true, muted: false }] },
    paused: false, ended: false, readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 320, videoHeight: 180, currentTime: 1 };
  monitor.setVisible(true);
  monitor.setVideo(video);
  const surface = monitor.group.children[0];
  const texture = surface.material.map;
  const firstVersion = texture.version;
  const camera = makeCamera();
  const renderer = { getRenderTarget: () => null };
  const pending = measureMonitorVideo(async () => ({ counters: [] }), new AbortController().signal, video, 1000, () => monitor.surfaceFrames());
  await new Promise(resolve => setImmediate(resolve));
  for (let tick = 1; tick <= 60; ++tick) {
    now = tick * 1000 / 60;
    monitor.beginPresentationFrame(camera);
    texture.update(); // Actual Three0.184 fallback, invoked by WebGLTextures before upload.
    texture.onUpdate(texture);
    surface.onAfterRender(renderer, scene, camera);
  }
  t.mock.timers.tick(1000);
  const result = await pending;
  assert.equal(video.currentTime, 1);
  assert.equal(texture.version, firstVersion + 60);
  assert.equal(result.suppliedFps, undefined, 'repeated uploads without frame callbacks are not fresh frames');
  assert.equal(result.renderedFps, 60);
  assert.equal(result.uploadFps, 60);
  assert.equal(result.surfaceDurationMs, 1000);
  assert.equal(result.surfaceFreshness, 'unavailable');
  assert.equal(monitor.surfaceFrames().videoFrames, undefined);
  assert.equal(result.suppliedFps, undefined);
  assert.equal(result.presentedFps, undefined);
  assert.equal(Object.hasOwn(result, 'suppliedFps'), false, 'missing freshness is not zero or repeated upload fps');
  assert.match(describeMonitorVideo(result, 'viewer'), /景観への映像供給 未取得.*新しい映像フレームを識別できない/);
});

test('temporary video starvation releases pixels while keeping the rendered and interactive rectangle stable', t => {
  const { monitor } = createMonitor(t);
  const screen = monitor.group.getObjectByName('monitor-surface');
  const statusTexture = screen.material.map;
  const track = { readyState: 'live', enabled: true, muted: false };
  const video = {
    srcObject: { getVideoTracks: () => [track] }, paused: false, ended: false, error: null,
    readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 720, videoHeight: 1280,
  };
  monitor.group.position.set(4, 2, -3);
  monitor.group.rotation.set(.2, .4, -.1);
  monitor.group.scale.setScalar(1.7);
  monitor.setVisible(true);
  monitor.setVideo(video);
  monitor.group.updateWorldMatrix(true, false);
  const pose = monitor.group.matrixWorld.clone();
  for (const [width, height] of [[720, 1280], [3840, 1200], [1080, 1080]]) {
    Object.assign(video, { videoWidth: width, videoHeight: height });
    monitor.update();
    const fitted = screen.scale.clone();
    const rayAt = (x, y) => {
      screen.updateWorldMatrix(true, false);
      const point = screen.localToWorld(new Vector3(x, y, 0));
      const normal = new Vector3(0, 0, 1).transformDirection(screen.matrixWorld);
      return new Raycaster(point.clone().add(normal), normal.negate());
    };
    const inside = rayAt(.49, .49);
    const outsideX = rayAt(.6, 0);
    const outsideY = rayAt(0, .6);
    const assertBounds = () => {
      assert.deepEqual(screen.scale.toArray(), fitted.toArray(), 'temporary starvation must preserve the fitted rectangle');
      assert.ok(monitor.intersect(inside), 'the displayed inside corner stays interactive');
      assert.equal(monitor.intersect(outsideX), undefined, 'outside horizontal edge must remain a miss');
      assert.equal(monitor.intersect(outsideY), undefined, 'outside vertical edge must remain a miss');
      monitor.group.updateWorldMatrix(true, false);
      assert.deepEqual(monitor.group.matrixWorld.elements, pose.elements, 'video state must not move the monitor');
    };
    for (const interrupted of [{ muted: true }, { paused: true }, { readyState: 1 }, { videoWidth: 0, videoHeight: 0 }]) {
      const texture = screen.material.map;
      let disposed = false;
      texture.addEventListener('dispose', () => { disposed = true; });
      Object.assign('muted' in interrupted ? track : video, interrupted);
      monitor.update();
      assert.equal(screen.material.map, statusTexture, 'starvation must replace private video pixels with status');
      assert.equal(screen.material.transparent, true);
      assert.ok(disposed, 'the old VideoTexture must be released immediately');
      assert.equal(monitor.projectedTexture, null);
      assert.equal(monitor.surfaceFrames(), null);
      assertBounds();
      monitor.update();
      assertBounds();
      Object.assign(track, { muted: false });
      Object.assign(video, { paused: false, readyState: 2, videoWidth: width, videoHeight: height });
      monitor.update();
      assert.ok(screen.material.map.isVideoTexture);
      assert.notEqual(screen.material.map, texture, 'resuming allocates a new texture for the current pixels');
      assert.equal(screen.material.transparent, false);
      assertBounds();
    }
  }
});

test('surface dimensions retire with source lifetime and refit targets without retaining video pixels', t => {
  const { monitor, scene } = createMonitor(t);
  const screen = monitor.group.getObjectByName('monitor-surface');
  const statusTexture = screen.material.map;
  const defaultSize = screen.scale.clone();
  const track = { readyState: 'live', enabled: true, muted: false };
  const stream = () => ({ getVideoTracks: () => [track] });
  const video = {
    srcObject: stream(), paused: false, ended: false, error: null,
    readyState: 2, HAVE_CURRENT_DATA: 2, videoWidth: 720, videoHeight: 1280,
  };
  const startPortrait = () => {
    Object.assign(track, { readyState: 'live', enabled: true, muted: false });
    Object.assign(video, { srcObject: stream(), paused: false, ended: false, error: null,
      readyState: 2, videoWidth: 720, videoHeight: 1280 });
    monitor.setVisible(true);
    monitor.setVideo(video);
    assert.ok(screen.material.map.isVideoTexture);
    assert.ok(Math.abs(screen.scale.x / screen.scale.y - 9 / 16) < 1e-8);
  };
  const assertRetired = () => {
    assert.equal(screen.material.map, statusTexture);
    assert.equal(monitor.projectedTexture, null);
    assert.deepEqual(screen.scale.toArray(), defaultSize.toArray());
  };
  startPortrait();
  track.muted = true;
  monitor.update();
  const television = new Mesh(new PlaneGeometry(6, 3), new MeshBasicMaterial());
  scene.add(television);
  t.after(() => { television.geometry.dispose(); television.material.dispose(); });
  monitor.setTarget(television);
  assert.equal(screen.material.map, statusTexture);
  assert.equal(screen.scale.y, 3);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 9 / 16) < 1e-8);
  assert.equal(monitor.intersect(new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, -1))), undefined);
  monitor.setTarget(null);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 9 / 16) < 1e-8);
  monitor.setVisible(false);
  assertRetired();
  assert.equal(monitor.intersect(new Raycaster(new Vector3(0, 0, 1), new Vector3(0, 0, -1))), undefined);
  monitor.setVisible(true);
  assertRetired();

  for (const terminate of [
    () => monitor.setVideo(null),
    () => { video.srcObject = stream(); video.readyState = 1; monitor.update(); },
    () => { video.ended = true; monitor.update(); },
    () => { video.error = {}; monitor.update(); },
    () => { track.readyState = 'ended'; monitor.update(); },
    () => { track.enabled = false; monitor.update(); },
  ]) {
    startPortrait();
    let disposed = false;
    screen.material.map.addEventListener('dispose', () => { disposed = true; });
    terminate();
    assert.ok(disposed);
    assertRetired();
  }
  startPortrait();
  track.muted = true;
  monitor.update();
  video.srcObject = stream();
  monitor.update();
  assertRetired();
  track.muted = false;
  Object.assign(video, { videoWidth: 3840, videoHeight: 1200 });
  monitor.update();
  assert.ok(screen.material.map.isVideoTexture);
  assert.ok(Math.abs(screen.scale.x / screen.scale.y - 3.2) < 1e-8);
  const replacement = { ...video, srcObject: stream(), readyState: 1 };
  monitor.setVideo(replacement);
  assertRetired();
});
