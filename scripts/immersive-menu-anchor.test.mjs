import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
const { ImmersiveMenuAnchor, ImmersivePanelClearance } = await import('../src/xr/ImmersiveMenuAnchor.ts');

function setup() {
  const viewer = new PerspectiveCamera(); viewer.position.set(0, 1.65, 0);
  const grip = new Matrix4().makeTranslation(-.25, 1.35, -.65), source = {};
  const anchor = new ImmersiveMenuAnchor(); anchor.begin(viewer, 0);
  const step = (now, options = {}) => anchor.update({ viewer, gripWorld: grip, gripSource: source,
    forceViewer: false, neutral: true, hasCapture: false, reducedMotion: false, now, ...options });
  return { viewer, grip, source, anchor, step };
}
test('hand anchor uses world up and opening head direction while leaving raw head/grip matrices intact', () => {
  const f = setup(); f.viewer.rotation.set(-.15, .3, .2, 'YXZ');
  const q = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), 2.8);
  f.grip.compose(new Vector3(-.25, 1.35, -.65), q, new Vector3(1, 1, 1));
  const before = f.grip.toArray(), head = f.viewer.matrix.toArray();
  f.anchor.begin(f.viewer, 0); f.step(0, { reducedMotion: true });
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
test('displayed rectangle clearance rejects front-plane intrusion even when hand and head move together', () => {
  const f = setup(); f.grip.makeTranslation(0, 1.35, -.48); f.step(0); f.step(120);
  // Remain in the valid outer band while the panel settles at 0.50m.
  f.grip.elements[14] = -.42; f.step(1120); assert.equal(f.anchor.visible, true);
  f.grip.elements[14] -= .1; f.viewer.position.z -= .1; f.step(1120 + 1000 / 72);
  assert.equal(f.anchor.visible, false); assert.equal(f.anchor.reasonCode, 'xr.menu-face-clearance');
  const clearance = new ImmersivePanelClearance();
  const result = clearance.measure(new Vector3(0, 0, -.07), new Matrix4().makeTranslation(0, 0, -.51), .6, .45);
  assert.ok(Math.abs(result.signedPlaneMeters - .44) < 1e-10); assert.equal(clearance.safe(), false);
});
test('unsafe hand positions retire the panel and require inner-band dwell before reappearance', () => {
  const f = setup(); f.step(0); f.step(120); f.anchor.consumeCancellation();
  f.grip.elements[14] = .1; f.step(136); assert.equal(f.anchor.visible, false); assert.equal(f.anchor.consumeCancellation(), true);
  f.grip.elements[14] = -.73; f.step(200); f.step(500); assert.equal(f.anchor.visible, false, 'outer-only position does not satisfy reentry');
  f.grip.elements[14] = -.65; f.step(600); assert.equal(f.anchor.visible, false);
  f.step(699); assert.equal(f.anchor.visible, false); f.step(700); assert.equal(f.anchor.visible, true);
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
  f.anchor.begin(f.viewer, 0); f.step(0, { reducedMotion: true });
  assert.equal(f.anchor.visible, true); assert.ok(f.anchor.matrix.elements.every(Number.isFinite));
  assert.ok(f.anchor.clearance.safe());
  f.anchor.end(); assert.equal(f.anchor.visible, false); assert.equal(f.anchor.opacity, 0);
});
