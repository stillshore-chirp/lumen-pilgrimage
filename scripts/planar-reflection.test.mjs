import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4, Mesh, Object3D, PerspectiveCamera, Scene, Vector3, Vector4, WebGLRenderTarget } from 'three';
const { beginRendererCaptureFrame, PlanarReflectionPass, updatePlanarReflectionCamera } = await import('../src/coast/world/PlanarReflectionPass.ts');

function eye(x = -.032) {
  const camera = new PerspectiveCamera(72, 1, .1, 1000); camera.position.set(x, 1.65, 0);
  camera.projectionMatrix.elements[8] = x < 0 ? .11 : -.09;
  camera.projectionMatrix.elements[9] = .025; camera.updateMatrixWorld(true); return camera;
}
function surface() { const mesh = new Mesh(); mesh.rotation.x = -Math.PI / 2; mesh.updateMatrixWorld(true); return mesh; }
function renderer() {
  let target = new WebGLRenderTarget(640, 480), cube = 2, mip = 3;
  const publicViewport = new Vector4(1, 2, 640, 480), publicScissor = new Vector4(3, 4, 600, 400);
  let actualViewport = new Vector4(320, 0, 320, 480), actualScissor = new Vector4(320, 5, 310, 470), test = true, depth = false;
  let currentViewport = actualViewport.clone(), actualTest = test;
  const initialTarget = target;
  const gl = { VIEWPORT: 1, SCISSOR_BOX: 2, DEPTH_WRITEMASK: 3, SCISSOR_TEST: 4, lost: false,
    isContextLost() { return this.lost; },
    getParameter(key) { return key === 1 ? actualViewport.toArray() : key === 2 ? actualScissor.toArray() : key === 4 ? actualTest : depth; } };
  const r = { domElement: new EventTarget(), extensions: { has: () => true }, xr: { enabled: true, isPresenting: true, frame: {}, getFrame() { return this.frame; } },
    shadowMap: { autoUpdate: true }, autoClear: false, clears: 0, calls: [],
    getContext: () => gl, getRenderTarget: () => target, getActiveCubeFace: () => cube, getActiveMipmapLevel: () => mip,
    getCurrentViewport: out => out.copy(currentViewport), getViewport: out => out.copy(publicViewport), getScissor: out => out.copy(publicScissor), getScissorTest: () => test,
    setRenderTarget(next, face = 0, level = 0) { target = next; cube = face; mip = level;
      currentViewport.copy(next ? next.viewport : publicViewport);actualViewport.copy(currentViewport);
      actualScissor.copy(next ? next.scissor : publicScissor);actualTest=next?next.scissorTest:test; },
    setViewport(...args) { publicViewport.copy(args[0] instanceof Vector4 ? args[0] : new Vector4(...args)); actualViewport.copy(publicViewport); currentViewport.copy(publicViewport); },
    setScissor(...args) { publicScissor.copy(args[0] instanceof Vector4 ? args[0] : new Vector4(...args)); actualScissor.copy(publicScissor); },
    setScissorTest(value) { test = value; actualTest = value; }, clear() { this.clears++; },
    state: { setScissorTest: value => { actualTest=value; }, viewport: value => actualViewport.copy(value), scissor: value => actualScissor.copy(value),
      buffers: { depth: { setMask: value => { depth = value; } } } },
    render(scene, camera) { this.calls.push({ target, camera: camera.matrixWorld.clone(), projection: camera.projectionMatrix.clone(),
      matrixWorldAutoUpdate: scene.matrixWorldAutoUpdate, xr: this.xr.enabled, shadow: this.shadowMap.autoUpdate, visible: scene.children.map(value => value.visible) });
      this.during?.(); if (this.fail) throw new Error('synthetic capture failure'); },
  };
  const snapshot = () => ({ target, cube, mip, publicViewport: publicViewport.toArray(), publicScissor: publicScissor.toArray(),
    currentViewport: currentViewport.toArray(),targetViewport:target?.viewport.toArray(),targetScissor:target?.scissor.toArray(),targetTest:target?.scissorTest,actualTest, actualViewport: actualViewport.toArray(), actualScissor: actualScissor.toArray(), test, depth,
    xr: r.xr.enabled, shadow: r.shadowMap.autoUpdate });
  beginRendererCaptureFrame(r);
  return { r, snapshot, gl, initialTarget };
}
test('mirror pose and oblique clipping retain each eye asymmetric projection without mutating inputs', () => {
  const plane = surface().matrixWorld, outputs = [];
  for (const source of [eye(-.032), eye(.032)]) {
    const before = { world: source.matrixWorld.toArray(), projection: source.projectionMatrix.toArray(), plane: plane.toArray() };
    const mirror = new PerspectiveCamera(), lookup = new Matrix4();
    assert.equal(updatePlanarReflectionCamera(source, plane, mirror, lookup), true);
    assert.ok(mirror.position.distanceTo(new Vector3(source.position.x, -1.65, 0)) < 1e-12);
    assert.equal(mirror.projectionMatrix.elements[8], source.projectionMatrix.elements[8]);
    assert.equal(mirror.projectionMatrix.elements[9], source.projectionMatrix.elements[9]);
    // The reflector clips the opposite halfspace at y=0, retaining the scene above water.
    const above = new Vector4(0, .5, -3, 1).applyMatrix4(mirror.matrixWorldInverse).applyMatrix4(mirror.projectionMatrix);
    const below = new Vector4(0, -.5, -3, 1).applyMatrix4(mirror.matrixWorldInverse).applyMatrix4(mirror.projectionMatrix);
    assert.ok(above.z + above.w > 0); assert.ok(below.z + below.w < 0);
    assert.deepEqual({ world: source.matrixWorld.toArray(), projection: source.projectionMatrix.toArray(), plane: plane.toArray() }, before);
    outputs.push(lookup);
  }
  assert.notDeepEqual(outputs[0].toArray(), outputs[1].toArray());
});
test('per-eye resources and projected coordinates stay separate; every pose/projection/revision change refreshes', () => {
  const f = renderer(), pass = new PlanarReflectionPass(840, 512), scene = new Scene(), water = surface(); scene.add(water);
  const left = eye(), right = eye(.032);
  const a = pass.capture(f.r, scene, left, water, 1), b = pass.capture(f.r, scene, right, water, 1);
  assert.notEqual(a.texture, b.texture); assert.notEqual(a.matrix, b.matrix); assert.equal(f.r.calls.length, 2);
  assert.equal(pass.capture(f.r, scene, left, water, 1).updated, false);
  left.position.x += .001; left.updateMatrixWorld(true); assert.equal(pass.capture(f.r, scene, left, water, 1).updated, true);
  left.projectionMatrix.elements[8] += .001; assert.equal(pass.capture(f.r, scene, left, water, 1).updated, true);
  assert.equal(pass.capture(f.r, scene, left, water, 2).updated, true);
  water.position.y = .01; water.updateMatrixWorld(true); assert.equal(pass.capture(f.r, scene, left, water, 2).updated, true);
  assert.equal(a.texture.image.width, 840); assert.equal(a.texture.image.height, 512); pass.dispose();
});
test('capture restores owned GL/XR/visibility state on success or synthetic render failure', () => {
  for (const fail of [false, true]) {
    const f = renderer(), pass = new PlanarReflectionPass(840, 512), scene = new Scene(), water = surface(), hidden = new Mesh();
    hidden.visible = false; scene.add(water, hidden); f.r.fail = fail; const before = f.snapshot();
    const run = () => pass.capture(f.r, scene, eye(), water, 1, { hidden: [hidden] });
    if (fail) assert.throws(run, /synthetic capture failure/); else assert.ok(run());
    assert.deepEqual(f.snapshot(), before); assert.equal(water.visible, true); assert.equal(hidden.visible, false);
    assert.equal(f.r.calls[0].xr, false); assert.equal(f.r.calls[0].shadow, false); assert.deepEqual(f.r.calls[0].visible, [false, false]);
    assert.equal(PlanarReflectionPass.active(f.r), false); pass.dispose();
  }
});
test('renderer-wide recursion guard blocks a second reflection pass and does not survive an exception', () => {
  const f = renderer(), a = new PlanarReflectionPass(16, 16), b = new PlanarReflectionPass(16, 16), scene = new Scene(), water = surface();
  const camera = eye(); f.r.during = () => assert.equal(b.capture(f.r, scene, camera, water, 1), undefined);
  a.capture(f.r, scene, camera, water, 1); assert.equal(f.r.calls.length, 1);
  f.r.during = undefined; assert.ok(b.capture(f.r, scene, camera, water, 1)); a.dispose(); b.dispose();
});
test('lost/restored context invalidates cached images, bounds cameras, and disposes each target once', () => {
  const f = renderer(), pass = new PlanarReflectionPass(16, 16), scene = new Scene(), water = surface(), camera = eye();
  const textures = new Set(); let disposed = 0;
  const capture = source => { const image = pass.capture(f.r, scene, source, water, 1);
    if (image && !textures.has(image.texture)) { textures.add(image.texture); f.r.calls.at(-1).target.addEventListener('dispose', () => disposed++); }
    return image; };
  const initial = capture(camera); assert.equal(capture(camera).updated, false);
  f.gl.lost = true; f.r.domElement.dispatchEvent(new Event('webglcontextlost')); assert.equal(capture(camera), undefined);
  f.gl.lost = false; f.r.domElement.dispatchEvent(new Event('webglcontextrestored')); assert.equal(capture(camera).updated, true);
  assert.notEqual(capture(camera).texture, initial.texture);
  for (let i = 0; i < 5; i++) capture(eye(i / 10));
  assert.equal(textures.size, 7); assert.equal(disposed, 5); pass.dispose(); pass.dispose(); assert.equal(disposed, 7);
  assert.equal(capture(camera), undefined);
});
test('back-facing and nonfinite views never expose a captured image', () => {
  const f = renderer(), pass = new PlanarReflectionPass(16, 16), scene = new Scene(), water = surface(), source = eye();
  source.position.y = -1; source.updateMatrixWorld(true); assert.equal(pass.capture(f.r, scene, source, water, 1), undefined);
  source.position.y = 1; source.updateMatrixWorld(true); source.projectionMatrix.elements[8] = NaN;
  assert.equal(pass.capture(f.r, scene, source, water, 1), undefined); pass.dispose();
});

test('world reflection excludes presentation overlays while restoring their visibility and main-target counters', () => {
  const f = renderer(), pass = new PlanarReflectionPass(16, 16), scene = new Scene(), water = surface(), overlay = new Mesh();
  overlay.renderOrder = 9000; overlay.material.depthTest = false; scene.add(water, overlay);
  let mainEyeDraws = 0;
  f.r.during = () => { if (f.r.getRenderTarget().isXRRenderTarget) mainEyeDraws++;
    assert.equal(overlay.visible, false); };
  pass.capture(f.r, scene, eye(), water, 1);
  assert.equal(mainEyeDraws, 0); assert.equal(overlay.visible, true); pass.dispose();
});

test('translated and tilted reflection planes preserve world-space mirror geometry', () => {
  const world = new Matrix4().makeRotationZ(.2); world.setPosition(8, 2, -4);
  const source = eye(), baseWorld = source.matrixWorld.clone(), plane = surface().matrixWorld.clone();
  const mirror = new PerspectiveCamera(), reference = new PerspectiveCamera(), referenceLookup = new Matrix4();
  assert.equal(updatePlanarReflectionCamera(source, plane, reference, referenceLookup), true);
  source.matrixWorld.multiplyMatrices(world, baseWorld); source.matrixWorldInverse.copy(source.matrixWorld).invert();
  const transformedPlane = world.clone().multiply(plane), lookup = new Matrix4();
  assert.equal(updatePlanarReflectionCamera(source, transformedPlane, mirror, lookup), true);
  assert.ok(mirror.position.distanceTo(reference.position.clone().applyMatrix4(world)) < 1e-10);
  assert.ok(lookup.elements.every((value, index) => Math.abs(value - referenceLookup.elements[index]) < 1e-10));
});
test('byte fallback and renderer ownership remain explicit after a context capability change', () => {
  const f = renderer(), pass = new PlanarReflectionPass(16, 16), water = surface(), scene = new Scene(), camera = eye();
  const first = pass.capture(f.r, scene, camera, water, 1);
  f.r.extensions.has = () => false; f.r.domElement.dispatchEvent(new Event('webglcontextrestored'));
  const next = pass.capture(f.r, scene, camera, water, 1);
  assert.notEqual(next.texture, first.texture); assert.notEqual(next.texture.type, first.texture.type);
  const other = renderer(); assert.throws(() => pass.capture(other.r, scene, camera, water, 1), /ownership/);
  assert.equal(other.r.calls.length, 0); pass.dispose();
});


test('only an explicit current-world guarantee reuses scene matrices and restores its flag after failure', () => {
  for (const automatic of [false,true]) for (const fail of [false,true]) {
    const f=renderer(),pass=new PlanarReflectionPass(16,16),scene=new Scene(),water=surface();scene.add(water);
    scene.matrixWorldAutoUpdate=automatic;f.r.fail=fail;
    const run=()=>pass.capture(f.r,scene,eye(),water,1,{worldMatricesCurrent:true});
    if(fail)assert.throws(run,/synthetic capture failure/);else assert.ok(run());
    assert.equal(f.r.calls[0].matrixWorldAutoUpdate,false);assert.equal(scene.matrixWorldAutoUpdate,automatic);pass.dispose();
  }
  const f=renderer(),pass=new PlanarReflectionPass(16,16),scene=new Scene();
  pass.capture(f.r,scene,eye(),surface(),1);assert.equal(f.r.calls[0].matrixWorldAutoUpdate,true);pass.dispose();
});


test('overlay exclusion leaves dormant invisible subtrees untouched',()=>{
  const f=renderer(),pass=new PlanarReflectionPass(16,16),scene=new Scene(),water=surface(),dormant=new Object3D(),overlay=new Mesh();
  dormant.visible=false;overlay.renderOrder=9000;let reads=0;const material=overlay.material;
  Object.defineProperty(overlay,'material',{get(){reads++;return material;}});dormant.add(overlay);scene.add(water,dormant);
  pass.capture(f.r,scene,eye(),water,1);assert.equal(reads,0);assert.equal(dormant.visible,false);assert.equal(overlay.visible,true);pass.dispose();
});


test('rough reflecting surfaces opt into mipmaps without changing the default sharp image',()=>{
  const f=renderer(),scene=new Scene(),water=surface(),source=eye();
  const sharp=new PlanarReflectionPass(32,16),rough=new PlanarReflectionPass(32,16,.001,{mipmaps:true});
  assert.equal(sharp.capture(f.r,scene,source,water,1).texture.generateMipmaps,false);
  const image=rough.capture(f.r,scene,source,water,1);assert.equal(image.texture.generateMipmaps,true);
  assert.notEqual(image.texture.minFilter,sharp.capture(f.r,scene,source,water,1).texture.minFilter);sharp.dispose();rough.dispose();
});


test('same XRFrame object at fixed time refreshes changed lighting on each main callback, but rebinds within one callback',()=>{
  const f=renderer(),scene=new Scene(),pass=new PlanarReflectionPass(16,16),water=surface(),camera=eye();scene.userData.night=0;
  const seen=[];f.r.during=()=>seen.push(scene.userData.night);
  pass.capture(f.r,scene,camera,water,42);assert.equal(pass.capture(f.r,scene,camera,water,42).updated,false);
  scene.userData.night=1;const sameXRFrame=f.r.xr.getFrame();beginRendererCaptureFrame(f.r);assert.equal(f.r.xr.getFrame(),sameXRFrame);assert.equal(pass.capture(f.r,scene,camera,water,42).updated,true);
  assert.equal(pass.capture(f.r,scene,camera,water,42).updated,false);assert.deepEqual(seen,[0,1]);pass.dispose();
});
