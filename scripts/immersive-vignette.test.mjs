import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Group, MeshBasicMaterial, PerspectiveCamera, Raycaster, Scene, Vector3, Vector4, WebGLRenderTarget } from 'three';
const { ImmersiveVignette } = await import('../src/xr/ImmersiveVignette.ts');

function setup() {
  const vignette = new ImmersiveVignette(), viewer = new PerspectiveCamera(), scene = new Scene();
  const left = new PerspectiveCamera(100, .8, .04, 1500), right = new PerspectiveCamera(95, 1.2, .04, 1500);
  left.rotation.y = .12; right.rotation.y = -.12;
  for (const [index, eye] of [left, right].entries()) {
    eye.projectionMatrix.elements[8] = index ? -.17 : .14;
    eye.projectionMatrix.elements[9] = index ? -.03 : .06;
    eye.projectionMatrix.elements[4] = .035; // Include projection shear.
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert(); eye.updateMatrixWorld(true);
  }
  const target = new WebGLRenderTarget(640, 480); target.isXRRenderTarget = true;
  const renderer = { xr: { enabled: true, isPresenting: true, getCamera: () => ({ cameras: [left, right] }) },
    target, getRenderTarget() { return this.target; } };
  const draw = (eye = left) => vignette.object.onBeforeRender(renderer, scene, eye,
    vignette.object.geometry, vignette.object.material, null);
  return { vignette, viewer, scene, left, right, renderer, target, draw };
}
const strength = vignette => vignette.object.material.uniforms.strength.value;

test('new, disabled, stationary and physical-head-only states have no visible mask or draw payload', () => {
  const f = setup(), mesh = f.vignette.object;
  assert.equal(mesh.visible, false); assert.equal(mesh.geometry.drawRange.count, 0);
  for (let step = 0; step < 30; step++) {
    f.viewer.position.x += .03; f.viewer.rotation.y += .04;
    f.vignette.update(1 / 60, true, false, f.viewer);
  }
  assert.equal(strength(f.vignette), 0); assert.equal(mesh.visible, false);
  f.vignette.update(.5, false, true, f.viewer); assert.equal(mesh.geometry.drawRange.count, 0);
  f.vignette.dispose(); f.target.dispose();
});

test('fade attack/release use elapsed seconds independently of frame partition and stopping removes the mesh', () => {
  const one = setup(), many = setup();
  one.vignette.update(.36, true, true, one.viewer);
  for (let frame = 0; frame < 36; frame++) many.vignette.update(.01, true, true, many.viewer);
  assert.ok(Math.abs(strength(one.vignette) - strength(many.vignette)) < 1e-12);
  assert.ok(Math.abs(strength(one.vignette) - (1 - Math.exp(-3))) < 1e-12);
  one.vignette.update(.2, true, false, one.viewer);
  for (let frame = 0; frame < 20; frame++) many.vignette.update(.01, true, false, many.viewer);
  assert.ok(Math.abs(strength(one.vignette) - strength(many.vignette)) < 1e-12);
  assert.ok(strength(one.vignette) > 0 && strength(one.vignette) < .36);
  one.vignette.update(2, true, false, one.viewer);
  assert.equal(one.vignette.object.visible, false); assert.equal(one.vignette.object.geometry.drawRange.count, 0);
  for (const f of [one, many]) { f.vignette.dispose(); f.target.dispose(); }
});

test('canted eyes and asymmetric/sheared projections recover the same head-relative ray angles without modifying cameras', () => {
  const f = setup(); f.viewer.rotation.set(-.15, .3, .1, 'YXZ');
  f.vignette.update(.5, true, true, f.viewer);
  const worldForward = f.viewer.getWorldDirection(new Vector3());
  const worldRight = new Vector3(1, 0, 0).applyQuaternion(f.viewer.quaternion);
  for (const eye of [f.left, f.right]) {
    const before = [eye.projectionMatrix.toArray(), eye.matrixWorld.toArray()]; f.draw(eye);
    const uniforms = f.vignette.object.material.uniforms;
    for (const angleDegrees of [0, 28, 38, 48, 65]) {
      const angle = angleDegrees * Math.PI / 180;
      const worldRay = worldForward.clone().multiplyScalar(Math.cos(angle)).addScaledVector(worldRight, Math.sin(angle));
      const eyeRay = worldRay.clone().transformDirection(eye.matrixWorldInverse);
      const clip = new Vector4(...eyeRay.toArray(), 1).applyMatrix4(eye.projectionMatrix);
      clip.multiplyScalar(1 / clip.w);
      const recovered = new Vector4(clip.x, clip.y, 0, 1).applyMatrix4(uniforms.inverseEyeProjection.value);
      const direction = new Vector3(recovered.x / recovered.w, recovered.y / recovered.w, recovered.z / recovered.w).normalize();
      assert.ok(Math.abs(direction.dot(uniforms.eyeForward.value) - Math.cos(angle)) < 1e-10);
    }
    assert.deepEqual([eye.projectionMatrix.toArray(), eye.matrixWorld.toArray()], before);
    assert.equal(f.vignette.object.material.uniformsNeedUpdate, true);
  }
  assert.ok(Math.abs(f.vignette.object.material.uniforms.innerCosine.value - Math.cos(28 * Math.PI / 180)) < 1e-12);
  assert.ok(Math.abs(f.vignette.object.material.uniforms.outerCosine.value - Math.cos(48 * Math.PI / 180)) < 1e-12);
  f.vignette.dispose(); f.target.dispose();
});

test('capture, override, non-eye and non-XR passes submit zero vertices, and the next real eye restores the triangle', () => {
  const f = setup(), mesh = f.vignette.object;
  f.vignette.update(.5, true, true, f.viewer); f.draw(); assert.equal(mesh.geometry.drawRange.count, 3);
  const reject = run => { run(); assert.equal(mesh.geometry.drawRange.count, 0); };
  reject(() => { f.renderer.xr.enabled = false; f.draw(); }); f.renderer.xr.enabled = true;
  reject(() => { f.renderer.xr.isPresenting = false; f.draw(); }); f.renderer.xr.isPresenting = true;
  reject(() => f.draw(f.viewer));
  reject(() => { f.renderer.target = null; f.draw(); }); f.renderer.target = f.target;
  reject(() => { f.target.isXRRenderTarget = false; f.draw(); }); f.target.isXRRenderTarget = true;
  const override = new MeshBasicMaterial();
  reject(() => { f.scene.overrideMaterial = override; f.draw(); }); f.scene.overrideMaterial = null;
  f.draw(f.right); assert.equal(mesh.geometry.drawRange.count, 3, 'zero draw range does not hide the object from subsequent eye callbacks');
  assert.equal(mesh.visible, true); assert.equal(mesh.frustumCulled, false);
  assert.equal(mesh.material.allowOverride, false); assert.equal(mesh.material.transparent, true);
  assert.equal(mesh.material.depthWrite, false); assert.equal(mesh.material.depthTest, false);
  assert.equal(mesh.material.fog, false); assert.equal(mesh.material.toneMapped, false);
  override.dispose(); f.vignette.dispose(); f.target.dispose();
});

test('reset cancels a fade immediately; raycasts ignore the overlay; resources and parent are released once', () => {
  const f = setup(), group = new Group(), mesh = f.vignette.object;
  group.add(mesh); f.vignette.update(.5, true, true, f.viewer);
  assert.deepEqual(new Raycaster(new Vector3(), new Vector3(0, 0, -1)).intersectObject(mesh), []);
  f.vignette.reset(); f.draw(); assert.equal(strength(f.vignette), 0); assert.equal(mesh.geometry.drawRange.count, 0);
  f.vignette.update(.1, true, true, f.viewer); assert.equal(mesh.visible, true);
  let geometryDisposals = 0, materialDisposals = 0;
  mesh.geometry.addEventListener('dispose', () => geometryDisposals++);
  mesh.material.addEventListener('dispose', () => materialDisposals++);
  f.vignette.dispose(); f.vignette.dispose(); f.vignette.update(1, true, true, f.viewer);
  assert.equal(mesh.parent, null); assert.equal(group.children.length, 0);
  assert.equal(mesh.visible, false); assert.equal(mesh.geometry.drawRange.count, 0);
  assert.equal(geometryDisposals, 1); assert.equal(materialDisposals, 1);
  f.target.dispose();
});
