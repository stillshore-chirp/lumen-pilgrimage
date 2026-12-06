import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { traceVisualAnchor } from './xr-visual-anchor-trace.mjs';
const { ImmersiveMenuAnchor, ImmersivePanelClearance } = await import('../src/xr/ImmersiveMenuAnchor.ts');

function setup() {
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  const grip = new Matrix4().makeTranslation(-.25, 1.35, -.65), source = {};
  const anchor = new ImmersiveMenuAnchor(); anchor.begin(viewer, 0, 'hand');
  const step = (now, options = {}) => anchor.update({ viewer, gripWorld: grip, gripSource: source,
    forceViewer: false, neutral: true, hasCapture: false, reducedMotion: false, now, ...options });
  return { viewer, grip, source, anchor, step };
}
test('hand anchor uses world up and opening head direction while leaving raw head/grip matrices intact', () => {
  const f = setup(); f.viewer.rotation.set(-.15, .3, .2, 'YXZ');
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 2.8);
  f.grip.compose(new Vector3(-.25, 1.35, -.65), q, new Vector3(1, 1, 1));
  const before = f.grip.toArray(), head = f.viewer.matrix.toArray();
  f.anchor.begin(f.viewer, 0, 'hand'); f.step(0, { reducedMotion: true });
  assert.equal(f.anchor.visible, true); assert.equal(f.anchor.width, .60); assert.equal(f.anchor.opacity, 1);
  const expected = new Vector3(-.25, 1.65, -.65).add(new Vector3(0, 0, -.08).applyAxisAngle(new Vector3(0, 1, 0), .3));
  assert.ok(new Vector3().setFromMatrixPosition(f.anchor.matrix).distanceTo(expected) < 1e-10);
  assert.deepEqual(f.grip.toArray(), before); assert.deepEqual(f.viewer.matrix.toArray(), head);
  assert.ok(f.anchor.clearance.safe());
});
test('normal appearance is opacity only for 120ms; reduced reaches the final transform in one update', () => {
  const f = setup(); f.step(0); const matrix = f.anchor.matrix.toArray();
  assert.equal(f.anchor.opacity, 0); f.step(60); assert.equal(f.anchor.opacity, .5);
  assert.deepEqual(f.anchor.matrix.toArray(), matrix); f.step(120); assert.equal(f.anchor.opacity, 1);
  const reduced = setup(); reduced.step(0, { reducedMotion: true });
  assert.equal(reduced.anchor.opacity, 1); assert.deepEqual(reduced.anchor.matrix.toArray(), matrix);
});
test('3mm panel deadband rejects small jitter; 100mm movement converges within 5mm after 200ms', () => {
  const f = setup(); f.step(0); const initial = new Vector3().setFromMatrixPosition(f.anchor.matrix);
  for (let i = 1; i <= 120; i++) {
    f.grip.elements[12] = -.25 + .002 * Math.sin(i / 72 * 2 * Math.PI * 10); f.step(i * 1000 / 72);
    assert.ok(new Vector3().setFromMatrixPosition(f.anchor.matrix).distanceTo(initial) < .000001);
  }
  f.grip.elements[12] = -.15; f.step(120 * 1000 / 72 + 200);
  assert.ok(new Vector3().setFromMatrixPosition(f.anchor.matrix).distanceTo(initial.clone().add(new Vector3(.1, 0, 0))) <= .005);
});
test('hover uses meters per second; press freezes the displayed transform and large displacement cancels it', () => {
  const f = setup(); f.step(0); f.step(120);
  f.grip.elements[12] += .01; f.step(130); assert.ok(Math.abs(f.anchor.speedMetersPerSecond - 1) < 1e-10);
  f.anchor.observeInteraction(true, false, f.viewer.position, 130);
  f.grip.elements[12] += .01; f.step(210); f.anchor.observeInteraction(true, false, f.viewer.position, 210);
  assert.ok(Math.abs(f.anchor.speedMetersPerSecond - .125) < 1e-10); assert.equal(f.anchor.frozen, true);
  const matrix = f.anchor.matrix.toArray(); f.grip.elements[12] += .02; f.step(226);
  assert.deepEqual(f.anchor.matrix.toArray(), matrix);
  f.anchor.consumeCancellation(); f.grip.elements[12] += .061; f.step(242);
  assert.equal(f.anchor.frozen, false); assert.equal(f.anchor.consumeCancellation(), true);
});

test('100mm movement is within 5mm at exactly 200ms across frame rates and dropped frames', () => {
  for (const times of [72, 90, 120].map(rate => [...Array.from({ length: Math.floor(.2 * rate) }, (_, i) => (i + 1) * 1000 / rate), 200])
    .concat([[16, 100, 200]])) {
    const f = setup(); f.step(0); const initial = new Vector3().setFromMatrixPosition(f.anchor.matrix);
    f.grip.elements[12] += .1;
    for (const now of times) f.step(now);
    assert.ok(new Vector3().setFromMatrixPosition(f.anchor.matrix).distanceTo(initial.add(new Vector3(.1, 0, 0))) <= .005);
  }
});
test('displayed rectangle clearance relocates immediately when hand and head move together', () => {
  const f = setup(); f.grip.makeTranslation(0, 1.35, -.48); f.step(0); f.step(120);
  // Remain in the valid outer band while the panel settles at 0.50m.
  f.grip.elements[14] = -.42; f.step(1120); assert.equal(f.anchor.visible, true);
  f.grip.elements[14] -= .1; f.viewer.position.z -= .1; f.step(1120 + 1000 / 72);
  assert.equal(f.anchor.visible, true); assert.equal(f.anchor.activeMode, 'viewer-fallback');
  assert.equal(f.anchor.reasonCode, ''); assert.equal(f.anchor.opacity, 1); assert.ok(f.anchor.clearance.safe());
  const clearance = new ImmersivePanelClearance();
  const result = clearance.measure(new Vector3(0, 0, -.07), new Matrix4().makeTranslation(0, 0, -.51), .6, .45);
  assert.ok(Math.abs(result.signedPlaneMeters - .44) < 1e-10); assert.equal(clearance.safe(), false);
});
test('hand position switches to a stable forward panel without hiding or requiring a pose', () => {
  const f = setup(); f.step(0); f.step(120); f.anchor.consumeCancellation();
  f.anchor.freezeForPress(f.viewer.position); const epoch = f.anchor.epoch;
  f.grip.elements[14] = .1; f.step(136);
  assert.equal(f.anchor.visible, true); assert.equal(f.anchor.opacity, 1); assert.equal(f.anchor.reasonCode, '');
  assert.equal(f.anchor.activeMode, 'viewer-fallback'); assert.equal(f.anchor.frozen, false);
  assert.equal(f.anchor.epoch, epoch + 1); assert.equal(f.anchor.consumeCancellation(), true);
  const matrix = f.anchor.matrix.toArray();
  f.grip.elements[14] = -.65; f.step(200); f.step(1000);
  assert.deepEqual(f.anchor.matrix.toArray(), matrix); assert.equal(f.anchor.consumeCancellation(), false);
  f.anchor.end(); f.anchor.begin(f.viewer, 1100, 'hand'); f.step(1100);
  assert.equal(f.anchor.activeMode, 'hand', 'Closing and reopening restores hand placement when suitable');
});

test('opening with low, high, near, behind or distant hands always provides a usable panel', () => {
  for (const position of [[0, .4, -.2], [0, 2.2, -.5], [0, 1.4, -.05], [0, 1.3, .4], [0, 1.3, -2]]) {
    const f = setup(); f.grip.makeTranslation(...position); f.step(0, { reducedMotion: true });
    assert.equal(f.anchor.activeMode, 'viewer-fallback'); assert.equal(f.anchor.visible, true);
    assert.equal(f.anchor.opacity, 1); assert.equal(f.anchor.reason, ''); assert.ok(f.anchor.clearance.safe());
  }
});

test('forward panel stays world fixed during small head motion and recenters on face intrusion', () => {
  const f = setup(); f.grip.elements[14] = .4; f.step(0); f.step(120); f.anchor.consumeCancellation();
  const before = f.anchor.matrix.toArray(); f.viewer.position.x += .01; f.step(140);
  assert.deepEqual(f.anchor.matrix.toArray(), before); assert.equal(f.anchor.consumeCancellation(), false);
  f.anchor.freezeForPress(f.viewer.position); f.viewer.position.z = -1.1; f.step(160);
  assert.equal(f.anchor.visible, true); assert.equal(f.anchor.opacity, 1); assert.ok(f.anchor.clearance.safe());
  assert.equal(f.anchor.consumeCancellation(), true); assert.notDeepEqual(f.anchor.matrix.toArray(), before);
});

test('tracking fallback never recovers to an unsuitable hand position', () => {
  const f = setup(); f.step(0); f.step(120);
  const missing = { gripWorld: undefined, gripSource: undefined };
  f.step(130, missing); f.step(430, missing); f.step(530, missing);
  f.grip.elements[14] = .4; f.step(600); f.step(1400); f.step(2200);
  assert.equal(f.anchor.activeMode, 'viewer-fallback'); assert.equal(f.anchor.visible, true);
  assert.equal(f.anchor.reason, ''); assert.ok(f.anchor.clearance.safe());
});

test('tracking recovery waits for an inner-band candidate without latching position fallback', () => {
  const f = setup(); f.step(0); f.step(120);
  const missing = { gripWorld: undefined, gripSource: undefined };
  f.step(130, missing); f.step(430, missing); f.step(530, missing);
  f.grip.elements[14] = -.75; f.step(600); f.step(1200);
  assert.equal(f.anchor.activeMode, 'viewer-fallback'); assert.equal(f.anchor.visible, true);
  f.grip.elements[14] = -.65; f.step(1300); f.step(1400);
  assert.equal(f.anchor.activeMode, 'hand'); assert.equal(f.anchor.visible, true);
});
test('lost anchor vanishes immediately, then uses viewer fallback after 300ms and hand recovery after 600ms', () => {
  const f = setup(); f.step(0); f.step(120);
  const missing = { gripWorld: undefined, gripSource: undefined };
  f.step(130, missing); assert.equal(f.anchor.visible, false);
  f.step(429, missing); assert.equal(f.anchor.activeMode, 'hand');
  f.step(430, missing); assert.equal(f.anchor.activeMode, 'viewer-fallback');
  f.step(530, missing); assert.equal(f.anchor.visible, true); assert.equal(f.anchor.width, 1.5);
  f.step(600); f.step(1199); assert.equal(f.anchor.activeMode, 'viewer-fallback');
  f.step(1200, { hasCapture: true }); assert.equal(f.anchor.activeMode, 'viewer-fallback');
  f.step(1201); assert.equal(f.anchor.activeMode, 'hand'); assert.equal(f.anchor.visible, false);
  f.step(1301); assert.equal(f.anchor.visible, true);
});
test('rotated/transformed rig world coordinates remain finite and panel/hit geometry uses one matrix', () => {
  const f = setup(), rig = new Matrix4().compose(new Vector3(8, 2, -4), new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), .8), new Vector3(1, 1, 1));
  f.viewer.position.applyMatrix4(rig); f.viewer.quaternion.setFromRotationMatrix(rig); f.grip.premultiply(rig);
  f.anchor.begin(f.viewer, 0, 'hand'); f.step(0, { reducedMotion: true });
  assert.equal(f.anchor.visible, true); assert.ok(f.anchor.matrix.elements.every(Number.isFinite));
  assert.ok(f.anchor.clearance.safe());
  f.anchor.end(); assert.equal(f.anchor.visible, false); assert.equal(f.anchor.opacity, 0);
});

test('settled 3-axis tracking jitter cannot repeatedly reanchor, fade or quarantine input', () => {
  for (const rate of [72, 90, 120]) for (const scenario of ['stationary', 'jitter']) {
    const { summary, rows } = traceVisualAnchor(scenario, rate);
    assert.equal(summary.settled.epochChanges, 0, `${scenario}/${rate} presentation epochs`);
    assert.equal(summary.settled.visibilityChanges, 0);
    assert.equal(summary.settled.partialOpacityFrames, 0);
    assert.equal(summary.settled.unreadyFrames, 0);
    assert.equal(summary.settled.readyChanges, 0);
    assert.ok(summary.settled.maxPositionFromFirstMetres < .006, '4 mm per-axis input remains bounded');
    assert.ok(rows.every(row => row.position.every(Number.isFinite) && row.orientation.every(Number.isFinite)));
  }
});

test('press freeze stays exact through 3-axis jitter and source replacement rearm terminates', () => {
  for (const rate of [72, 90, 120]) {
    const held = traceVisualAnchor('press-jitter', rate).rows.filter(row => row.index >= 60 && row.index < 130);
    for (const row of held) {
      assert.deepEqual(row.position, held[0].position);
      assert.deepEqual(row.orientation, held[0].orientation);
      assert.equal(row.epoch, held[0].epoch);
      assert.equal(row.capture, true);
    }
    const changed = traceVisualAnchor('source-change', rate).rows;
    assert.ok(changed.slice(100).every(row => row.ready && row.opacity === 1 && row.visible));
    assert.equal(new Set(changed.slice(100).map(row => row.epoch)).size, 1);
  }
});

test('default reading surface is world fixed across hand motion, grip loss and recovery', () => {
  for (const rate of [72, 90, 120]) for (const scenario of ['jitter', 'tracking-gaps', 'band-crossing', 'source-change']) {
    const { summary, rows } = traceVisualAnchor(scenario, rate);
    assert.equal(summary.placement, 'world');
    assert.equal(summary.settled.maxPositionFromFirstMetres, 0);
    assert.equal(summary.settled.maxAngleFromFirstRadians, 0);
    assert.equal(summary.settled.epochChanges, 0);
    assert.equal(summary.settled.visibilityChanges, 0);
    assert.equal(summary.settled.partialOpacityFrames, 0);
    assert.ok(rows.every(row => row.mode === 'viewer-fallback'));
  }
});

test('world-fixed panel recovers after sustained behind-gaze dwell and defers during capture', () => {
  const f = setup(); f.anchor.begin(f.viewer, 0); f.step(0); f.step(120); f.anchor.consumeCancellation();
  const initial = f.anchor.matrix.toArray(), epoch = f.anchor.epoch;
  f.viewer.rotation.y = Math.PI;
  f.step(200); f.step(799);
  assert.deepEqual(f.anchor.matrix.toArray(), initial);
  f.step(800, { hasCapture: true }); f.step(1500, { hasCapture: true });
  assert.deepEqual(f.anchor.matrix.toArray(), initial); assert.equal(f.anchor.epoch, epoch);
  f.step(1510); f.step(2109); assert.deepEqual(f.anchor.matrix.toArray(), initial);
  f.step(2110);
  assert.notDeepEqual(f.anchor.matrix.toArray(), initial); assert.equal(f.anchor.epoch, epoch + 1);
  assert.equal(f.anchor.consumeCancellation(), true); assert.equal(f.anchor.opacity, 1);
  assert.ok(f.anchor.clearance.safe());
  const placed = f.anchor.matrix.toArray(); f.step(3000);
  assert.deepEqual(f.anchor.matrix.toArray(), placed); assert.equal(f.anchor.consumeCancellation(), false);
});

test('world-fixed reading surface still relocates immediately for face clearance during capture', () => {
  const f = setup(); f.anchor.begin(f.viewer, 0); f.step(0); f.step(120); f.anchor.consumeCancellation();
  const initial = f.anchor.matrix.toArray();
  f.viewer.position.z = -1.1; f.step(130, { hasCapture: true });
  assert.notDeepEqual(f.anchor.matrix.toArray(), initial);
  assert.equal(f.anchor.consumeCancellation(), true); assert.ok(f.anchor.clearance.safe());
  assert.equal(f.anchor.visible, true); assert.equal(f.anchor.opacity, 1);
});
