import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BoxGeometry, Color, Group, Matrix4, Mesh, MeshPhysicalMaterial, Object3D, PerspectiveCamera, Scene, Vector3, Vector4, WebGLRenderTarget } from 'three';
const { beginRendererCaptureFrame, PlanarReflectionPass, PlanarReflectionRefreshState,
  saveRendererCaptureState, updatePlanarReflectionCamera } = await import('../src/coast/world/PlanarReflectionPass.ts');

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
  const queryKeys = [];
  const gl = { VIEWPORT: 1, SCISSOR_BOX: 2, DEPTH_WRITEMASK: 3, SCISSOR_TEST: 4, lost: false,
    isContextLost() { return this.lost; },
    getParameter(key) { queryKeys.push(key); return key === 1 ? actualViewport.toArray() : key === 2 ? actualScissor.toArray() : key === 4 ? actualTest : depth; } };
  const r = { domElement: new EventTarget(), extensions: { has: () => true }, xr: { enabled: true, isPresenting: true, session: {}, getSession() { return this.session; }, frame: {}, getFrame() { return this.frame; } },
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
  return { r, snapshot, gl, initialTarget, queryKeys,
    setEye(viewport, scissor = viewport) { currentViewport.copy(viewport); actualViewport.copy(viewport); actualScissor.copy(scissor); } };
}
const { ArrivalGeometry } = await import('../src/coast/ArrivalGeometry.ts');

test('arrival geometry uploads once per visible geometry and restores the active XR eye even on failure', () => {
  for (const fail of [false, true]) {
    const { r, snapshot, initialTarget } = renderer();
    const before = snapshot(), scene = new Scene(), camera = eye();
    const mesh = new Mesh(new BoxGeometry(1, 1, 1, 48, 48, 48));
    mesh.position.set(0, 1.65, -3);
    const outside = new Mesh(mesh.geometry.clone());
    outside.position.set(0, 0, 10);
    scene.add(mesh, mesh.clone(), outside);
    scene.updateMatrixWorld();
    const batch = new ArrivalGeometry(scene, camera);
    let released = 0;
    r.fail = fail;
    r.shadowMap.needsUpdate = true;
    r.during = () => {
      const target = r.getRenderTarget();
      assert.notEqual(target, initialTarget);
      assert.deepEqual([target.width, target.height], [1, 1]);
      target.addEventListener('dispose', () => ++released);
      assert.equal(r.calls.at(-1).visible.length, 1);
      assert.equal(mesh.parent, scene);
      assert.equal(r.xr.enabled, false);
      r.shadowMap.needsUpdate = false;
    };
    const run = () => batch.advance(r);
    if (fail) assert.throws(run, /synthetic capture failure/);
    else run();
    assert.equal(batch.pending, false);
    batch.dispose();
    assert.equal(released, 1);
    assert.equal(scene.children.length, 3);
    assert.equal(r.shadowMap.needsUpdate, true);
    assert.deepEqual(snapshot(), before);
  }
});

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

test('opt-in entry-state reuse avoids repeated queries while retaining every pass restore and exception cleanup', () => {
  for (const fail of [false, true]) {
    const f = renderer(), a = new PlanarReflectionPass(16, 16), b = new PlanarReflectionPass(16, 16), normal = new PlanarReflectionPass(16, 16);
    const scene = new Scene(), plane = surface(), source = eye(); scene.add(plane);
    const before = f.snapshot(), restorationState = saveRendererCaptureState(f.r);
    const entryQueries = f.queryKeys.length;
    assert.equal(entryQueries, 4);
    a.capture(f.r, scene, source, plane, 1, { restorationState });
    assert.deepEqual(f.snapshot(), before);
    f.r.fail = fail;
    const run = () => b.capture(f.r, scene, source, plane, 1, { restorationState });
    if (fail) assert.throws(run, /synthetic capture failure/); else assert.ok(run());
    assert.equal(f.queryKeys.length, entryQueries, 'both captures use the one actual entry snapshot');
    assert.deepEqual(f.snapshot(), before, 'each capture restores actual eye viewport/scissor and the public state separately');
    assert.equal(PlanarReflectionPass.active(f.r), false);
    f.r.fail = false;
    normal.capture(f.r, scene, source, plane, 1);
    assert.equal(f.queryKeys.length, entryQueries + 4, 'consumers without the opt-in retain their own actual-state capture');
    assert.deepEqual(f.snapshot(), before);
    a.dispose(); b.dispose(); normal.dispose();
  }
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


test('Light temporal images retain the captured lookup and refresh both eye resources independently', () => {
  const f = renderer(), pass = new PlanarReflectionPass(840, 512), scene = new Scene(), water = surface();
  const left = eye(), right = eye(.032); f.r.xr.getCamera = () => ({ cameras: [left, right] });
  const options = refresh => ({ cache: { width: 384, height: 216, refresh } });
  const a = pass.capture(f.r, scene, left, water, 1, options(false));
  const b = pass.capture(f.r, scene, right, water, 1, options(false));
  assert.notEqual(a.texture, b.texture); assert.equal(f.r.calls.length, 2);
  const saved = a.matrix.toArray();
  left.position.x += .001; left.rotation.y += .001; left.updateMatrixWorld(true);
  beginRendererCaptureFrame(f.r);
  const reused = pass.capture(f.r, scene, left, water, 1, options(false));
  assert.equal(reused.updated, false); assert.equal(reused.texture, a.texture);
  assert.deepEqual(reused.matrix.toArray(), saved, 'An older image keeps its capture projection rather than the current eye pose');
  assert.equal(pass.capture(f.r, scene, right, water, 1, options(false)).updated, false);
  assert.equal(f.r.calls.length, 2);
  assert.equal(pass.capture(f.r, scene, left, water, 1, options(true)).updated, true);
  assert.equal(pass.capture(f.r, scene, left, water, 1, options(true)).updated, false, 'Repeated draws in a callback do not capture twice');
  assert.equal(pass.capture(f.r, scene, right, water, 1, options(true)).updated, true);
  assert.equal(f.r.calls.length, 4); pass.dispose();
});

test('Light content, projection, surface, dimensions and quality mode bypass temporal reuse immediately', () => {
  const f = renderer(), pass = new PlanarReflectionPass(384, 216), scene = new Scene(), water = surface(), camera = eye();
  f.r.xr.getCamera = () => ({ cameras: [camera] });
  const options = { cache: { width: 384, height: 216, refresh: false } };
  pass.capture(f.r, scene, camera, water, 1, options);
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options).updated, true, 'Lighting/door/curtain content generation overrides a cadence wait');
  camera.projectionMatrix.elements[8] += .001;
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options).updated, true);
  water.position.y += .001; water.updateMatrixWorld(true);
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options).updated, true);
  const resized = { cache: { width: 192, height: 108, refresh: false } };
  const image = pass.capture(f.r, scene, camera, water, 2, resized);
  assert.equal(image.updated, true); assert.equal(image.texture.image.width, 192); assert.equal(image.texture.image.height, 108);
  assert.equal(pass.capture(f.r, scene, camera, water, 2).updated, true, 'Leaving Light mode never reuses its temporal image');
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options).updated, true, 'Re-entering Light mode refreshes even with matching revision and dimensions');
  f.r.domElement.dispatchEvent(new Event('webglcontextrestored'));
  const restored = pass.capture(f.r, scene, camera, water, 2, options);
  assert.equal(restored.updated, true); assert.notEqual(restored.texture, image.texture); pass.dispose();
});

test('Light reuse rejects another camera, missing viewport dimensions and invalid/back-facing current views', () => {
  const f = renderer(), pass = new PlanarReflectionPass(32, 16), scene = new Scene(), water = surface(), camera = eye();
  f.r.xr.getCamera = () => ({ cameras: [camera] });
  const options = { cache: { width: 32, height: 16, refresh: false } };
  const first = pass.capture(f.r, scene, camera, water, 1, options), saved = first.matrix.toArray();
  assert.equal(pass.capture(f.r, scene, eye(), water, 1, options), undefined);
  assert.equal(pass.capture(f.r, scene, camera, water, 1, { cache: { width: 0, height: 16, refresh: false } }), undefined);
  camera.position.y = -1; camera.updateMatrixWorld(true);
  assert.equal(pass.capture(f.r, scene, camera, water, 1, options), undefined);
  camera.position.y = 1; camera.updateMatrixWorld(true); camera.projectionMatrix.elements[8] = NaN;
  assert.equal(pass.capture(f.r, scene, camera, water, 1, options), undefined);
  assert.deepEqual(first.matrix.toArray(), saved); assert.equal(f.r.calls.length, 1); pass.dispose();
});

test('Light capture failure restores state, rethrows, and never exposes failed capture data', () => {
  const f = renderer(), pass = new PlanarReflectionPass(32, 16), scene = new Scene(), water = surface(), camera = eye();
  f.r.xr.getCamera = () => ({ cameras: [camera] });
  const options = { cache: { width: 32, height: 16, refresh: false } };
  pass.capture(f.r, scene, camera, water, 1, options); beginRendererCaptureFrame(f.r);
  f.r.fail = true; const before = f.snapshot();
  assert.throws(() => pass.capture(f.r, scene, camera, water, 2, options), /synthetic capture failure/);
  assert.deepEqual(f.snapshot(), before); assert.equal(PlanarReflectionPass.active(f.r), false);
  f.r.fail = false;
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options).updated, true); pass.dispose();
  assert.equal(pass.capture(f.r, scene, camera, water, 2, options), undefined);
});

test('Light schedules compare against last actual capture and preserve per-eye cadence boundaries', () => {
  const left = eye(), right = eye(.032), a = new PlanarReflectionRefreshState(), b = new PlanarReflectionRefreshState();
  const residence = { positionThresholdSquared: .000016, rotationDotThreshold: .999995 };
  assert.equal(a.needsUpdate(left, 0, residence), true); a.didUpdate(left, 0);
  left.position.x += .003; left.updateMatrixWorld(true);
  assert.equal(a.needsUpdate(left, .01, residence), false);
  left.position.x += .002; left.updateMatrixWorld(true);
  assert.equal(a.needsUpdate(left, .02, residence), true, 'Subthreshold observations do not reset accumulated movement');
  assert.equal(b.needsUpdate(right, .02, residence), true, 'The left eye does not consume the right eye refresh');
  a.didUpdate(left, .02); left.rotation.y += .007; left.updateMatrixWorld(true);
  assert.equal(a.needsUpdate(left, .03, residence), true);
  const atrium = { positionThresholdSquared: .0004, rotationDotThreshold: .999996, movementIntervalSeconds: .036 };
  a.didUpdate(left, 1); left.position.x += .03; left.updateMatrixWorld(true);
  assert.equal(a.needsUpdate(left, 1.035, atrium), false); assert.equal(a.needsUpdate(left, 1.036, atrium), true);
  a.didUpdate(left, 1.036); assert.equal(a.needsUpdate(left, 2, atrium), false, 'Stationary atrium eyes do not refresh merely because time passed');
  const lake = { positionThresholdSquared: 4, maximumAgeSeconds: .22 };
  a.didUpdate(left, 0); assert.equal(a.needsUpdate(left, .219, lake), false); assert.equal(a.needsUpdate(left, .22, lake), true);
  left.position.x += 2.01; left.updateMatrixWorld(true); assert.equal(a.needsUpdate(left, .01, lake), true, 'Large lake movement bypasses periodic cadence');
  assert.equal(a.needsUpdate(left, -1, lake), true, 'A reset world clock does not retain a future capture');
});


test('residence Light mirror refreshes both eyes after content and next-main-shadow generations without enabling floor/AO', async () => {
  const { createResidenceReflections } = await import('../src/coast/world/residence/residenceReflections.ts');
  const f = renderer(), scene = new Scene(), exterior = new Group(), shell = new Group(), furniture = new Group();
  const materials = Object.fromEntries(['oak', 'stone', 'tile', 'glass', 'clearMirror'].map(name => [name, new MeshPhysicalMaterial()]));
  materials.glass.transparent = true;
  const mirror = new Mesh(new BoxGeometry(1.4, .9, .025), materials.clearMirror); mirror.position.set(0, 1.5, -2);
  furniture.add(mirror); scene.add(exterior, shell, furniture); scene.updateMatrixWorld(true);
  const left = eye(), right = eye(.032); left.viewport = new Vector4(0, 0, 480, 480); right.viewport = new Vector4(480, 0, 480, 480);
  f.r.xr.getCamera = () => ({ cameras: [left, right] }); f.r.shadowMap.enabled = true;
  f.r.getClearColor = output => output.copy(new Color(0x123456)); f.r.getClearAlpha = () => 1; f.r.setClearColor = () => {};
  const reflections = createResidenceReflections(scene, exterior, shell, furniture, materials); reflections.setQuality('light');
  const shader = () => ({ uniforms: {}, vertexShader: '', fragmentShader: '' });
  const mirrorShader = shader(), floorShader = shader(); materials.clearMirror.onBeforeCompile(mirrorShader, f.r); materials.oak.onBeforeCompile(floorShader, f.r);
  const frame = () => { beginRendererCaptureFrame(f.r); reflections.prepareRender(f.r, left);
    for (const camera of [left, right]) { mirror.onBeforeRender(f.r, scene, camera, mirror.geometry, mirror.material, null);
      assert.equal(mirrorShader.uniforms.mirrorVisible.value, 1); assert.equal(floorShader.uniforms.floorVisible.value, 0);
      assert.equal(mirrorShader.uniforms.residenceNearAO.value, 0); } };
  frame(); assert.equal(f.r.calls.length, 2);
  frame(); assert.equal(f.r.calls.length, 4, 'The follow-up shadow generation refreshes both eyes on the next main callback');
  const stationaryQueries = f.queryKeys.length;
  frame(); assert.equal(f.r.calls.length, 4, 'Stationary Light eyes reuse their own mirror image');
  assert.equal(f.queryKeys.length, stationaryQueries, 'Light cache hits do not acquire a new state snapshot');
  reflections.invalidate(); frame(); assert.equal(f.r.calls.length, 6);
  frame(); assert.equal(f.r.calls.length, 8); frame(); assert.equal(f.r.calls.length, 8);
  reflections.setTimeOfDay('night'); frame(); assert.equal(f.r.calls.length, 10);
  assert.ok(f.r.calls.every(call => call.target.width === 640 && call.target.height === 640));
  reflections.dispose(); for (const material of Object.values(materials)) material.dispose(); mirror.geometry.dispose();
});

test('residence High captures a fresh actual restoration state for each eye and callback', async () => {
  const { createResidenceReflections } = await import('../src/coast/world/residence/residenceReflections.ts');
  const f = renderer(), scene = new Scene(), exterior = new Group(), shell = new Group(), furniture = new Group();
  const materials = Object.fromEntries(['oak', 'stone', 'tile', 'glass', 'clearMirror'].map(name => [name, new MeshPhysicalMaterial()]));
  materials.glass.transparent = true;
  const mirror = new Mesh(new BoxGeometry(1.4, .9, .025), materials.clearMirror); mirror.position.set(0, 1.5, -2);
  furniture.add(mirror); scene.add(exterior, shell, furniture); scene.updateMatrixWorld(true);
  const left = eye(), right = eye(.032);
  for (const camera of [left, right]) { camera.position.y = 4; camera.lookAt(0, 1.5, -2); camera.updateMatrixWorld(true); }
  f.r.xr.getCamera = () => ({ cameras: [left, right] }); f.r.shadowMap.enabled = true;
  f.r.getClearColor = output => output.copy(new Color(0x123456)); f.r.getClearAlpha = () => 1; f.r.setClearColor = () => {};
  const reflections = createResidenceReflections(scene, exterior, shell, furniture, materials); reflections.setQuality('high');
  try {
    for (let frame = 0; frame < 2; frame++) {
      beginRendererCaptureFrame(f.r); reflections.prepareRender(f.r, left);
      for (const [index, camera] of [left, right].entries()) {
        f.setEye(new Vector4(index * 320, frame, 320, 480), new Vector4(index * 320 + 2, frame + 3, 310, 470));
        const before = f.snapshot(), queries = f.queryKeys.length;
        mirror.onBeforeRender(f.r, scene, camera, mirror.geometry, mirror.material, null);
        assert.equal(f.queryKeys.length, queries + 4, 'each eye/callback reads its current actual state rather than a previous snapshot');
        assert.deepEqual(f.snapshot(), before);
      }
    }
    assert.equal(f.r.calls.length, 4, 'High retains a mirror draw for both eyes in every callback');
  } finally {
    reflections.dispose(); for (const material of Object.values(materials)) material.dispose(); mirror.geometry.dispose();
  }
});


test('reused XR eye cameras refresh both Light images on a new actual session before reuse', () => {
  const f = renderer(), pass = new PlanarReflectionPass(32, 16), scene = new Scene(), water = surface();
  const left = eye(), right = eye(.032); f.r.xr.getCamera = () => ({ cameras: [left, right] });
  const options = { cache: { width: 32, height: 16, refresh: false } }, seen = [];
  f.r.during = () => seen.push(scene.userData.content);
  f.r.xr.session = { id: 'A' }; scene.userData.content = 'session A';
  for (const camera of [left, right]) assert.equal(pass.capture(f.r, scene, camera, water, 1, options).updated, true);
  f.r.xr.isPresenting = false; f.r.xr.session = null; scene.userData.content = 'ordinary update between sessions';
  f.r.xr.session = { id: 'B' }; f.r.xr.isPresenting = true;
  // Even an unchanged main callback epoch must not make same-frame dedup hide a new session.
  for (const camera of [left, right]) assert.equal(pass.capture(f.r, scene, camera, water, 1, options).updated, true);
  assert.equal(f.r.calls.length, 4); assert.deepEqual(seen, ['session A', 'session A', 'ordinary update between sessions', 'ordinary update between sessions']);
  beginRendererCaptureFrame(f.r);
  for (const camera of [left, right]) assert.equal(pass.capture(f.r, scene, camera, water, 1, options).updated, false);
  assert.equal(f.r.calls.length, 4); pass.dispose();
});


test('residence Light desktop and XR consumers share small-motion eligibility and static reuse', async t => {
  const { createResidenceReflections } = await import('../src/coast/world/residence/residenceReflections.ts');
  let milliseconds = 0; t.mock.method(performance, 'now', () => milliseconds);
  for (const xr of [false, true]) {
    const f = renderer(), scene = new Scene(), exterior = new Group(), shell = new Group(), furniture = new Group();
    const materials = Object.fromEntries(['oak', 'stone', 'tile', 'glass', 'clearMirror'].map(name => [name, new MeshPhysicalMaterial()]));
    const mirror = new Mesh(new BoxGeometry(1.4, .9, .025), materials.clearMirror); mirror.position.set(0, 1.5, -2);
    furniture.add(mirror); scene.add(exterior, shell, furniture); scene.updateMatrixWorld(true);
    const cameras = xr ? [eye(), eye(.032)] : [eye()];
    for (const [index, camera] of cameras.entries()) camera.viewport = new Vector4(index * 480, 0, 480, 480);
    f.r.xr.isPresenting = xr; f.r.xr.enabled = xr; f.r.xr.getCamera = () => ({ cameras });
    f.r.getDrawingBufferSize = output => output.set(480, 480);
    f.r.getClearColor = output => output.copy(new Color()); f.r.getClearAlpha = () => 1; f.r.setClearColor = () => {};
    f.r.during = () => { milliseconds += 40; };
    const reflections = createResidenceReflections(scene, exterior, shell, furniture, materials); reflections.setQuality('light');
    const frame = time => {
      milliseconds = time; beginRendererCaptureFrame(f.r); reflections.prepareRender(f.r, cameras[0]);
      if (xr) for (const camera of cameras) mirror.onBeforeRender(f.r, scene, camera, mirror.geometry, mirror.material, null);
    };
    const move = distance => { for (const camera of cameras) { camera.position.x += distance; camera.updateMatrixWorld(true); } };
    const rotate = angle => { for (const camera of cameras) { camera.rotation.y += angle; camera.updateMatrixWorld(true); } };
    try {
      frame(0); frame(1); const baseline = f.r.calls.length, draws = cameras.length;
      frame(1000); assert.equal(f.r.calls.length, baseline, 'elapsed time alone retains static captures');
      move(.001); frame(1001); assert.equal(f.r.calls.length, baseline, 'subthreshold translation reuses the image');
      move(.0031); frame(1002); assert.equal(f.r.calls.length, baseline + draws, 'accumulated eligible translation refreshes immediately in both consumers');
      rotate(.002); frame(1003); assert.equal(f.r.calls.length, baseline + draws, 'subthreshold rotation reuses the image');
      rotate(.005); frame(1004); assert.equal(f.r.calls.length, baseline + 2 * draws, 'accumulated eligible rotation has no elapsed-time cap');
    } finally {
      reflections.dispose(); for (const material of Object.values(materials)) material.dispose(); mirror.geometry.dispose();
    }
  }
});

test('residence Light eligible motion refreshes both eyes without elapsed-time delay and retains content/optics/reentry invalidation', async t => {
  const { createResidenceReflections } = await import('../src/coast/world/residence/residenceReflections.ts');
  const f = renderer(), scene = new Scene(), exterior = new Group(), shell = new Group(), furniture = new Group();
  const materials = Object.fromEntries(['oak', 'stone', 'tile', 'glass', 'clearMirror'].map(name => [name, new MeshPhysicalMaterial()]));
  materials.glass.transparent = true;
  const mirror = new Mesh(new BoxGeometry(1.4, .9, .025), materials.clearMirror); mirror.position.set(0, 1.5, -2);
  furniture.add(mirror); scene.add(exterior, shell, furniture); scene.updateMatrixWorld(true);
  const left = eye(), right = eye(.032); left.viewport = new Vector4(0, 0, 480, 480); right.viewport = new Vector4(480, 0, 480, 480);
  f.r.xr.getCamera = () => ({ cameras: [left, right] }); f.r.shadowMap.enabled = true;
  f.r.getClearColor = output => output.copy(new Color(0x123456)); f.r.getClearAlpha = () => 1; f.r.setClearColor = () => {};
  let milliseconds = 0; t.mock.method(performance, 'now', () => milliseconds);
  f.r.during = () => { milliseconds += 40; };
  const reflections = createResidenceReflections(scene, exterior, shell, furniture, materials); reflections.setQuality('light');
  const frame = time => { milliseconds = time; beginRendererCaptureFrame(f.r); reflections.prepareRender(f.r, left);
    for (const camera of [left, right]) mirror.onBeforeRender(f.r, scene, camera, mirror.geometry, mirror.material, null); };
  const move = distance => { for (const camera of [left, right]) { camera.position.x += distance; camera.updateMatrixWorld(true); } };
  frame(0); assert.equal(f.r.calls.length, 2);
  frame(10); assert.equal(f.r.calls.length, 4, 'Next-main-shadow generation bypasses the cadence for both eyes');
  move(.01); frame(20); assert.equal(f.r.calls.length, 6, 'Both eyes refresh immediately even when the left capture advances the CPU clock by 40ms');
  frame(45); assert.equal(f.r.calls.length, 6, 'Stationary eyes retain the captured images');
  frame(46.001); assert.equal(f.r.calls.length, 6, 'Elapsed time alone does not refresh static eyes');
  move(.30); frame(47); assert.equal(f.r.calls.length, 8, 'Abrupt translation never waits for cadence');
  for (const camera of [left, right]) { camera.rotation.y = 16 * Math.PI / 180; camera.updateMatrixWorld(true); }
  frame(48); assert.equal(f.r.calls.length, 10, 'A snap over 15 degrees is immediate');
  reflections.invalidate(); frame(49); assert.equal(f.r.calls.length, 12, 'Content changes bypass cadence');
  frame(50); assert.equal(f.r.calls.length, 14, 'Its follow-up main-shadow generation also bypasses cadence');
  for (const camera of [left, right]) camera.projectionMatrix.elements[8] += .001;
  frame(51); assert.equal(f.r.calls.length, 16, 'Projection changes bypass cadence');
  for (const camera of [left, right]) camera.viewport.z = 481;
  frame(52); assert.equal(f.r.calls.length, 18, 'Capture dimension changes bypass cadence');
  f.r.xr.isPresenting = false; f.r.xr.session = null; f.r.xr.session = { id: 'next-session' }; f.r.xr.isPresenting = true;
  frame(53); assert.equal(f.r.calls.length, 20, 'Reused eyes in a new session bypass cadence');
  frame(54); assert.equal(f.r.calls.length, 20);
  for (const camera of [left, right]) { camera.rotation.y = Math.PI; camera.updateMatrixWorld(true); }
  frame(55); assert.equal(f.r.calls.length, 20, 'A mirror outside both view frustums is not captured');
  for (const camera of [left, right]) { camera.rotation.y = 16 * Math.PI / 180; camera.updateMatrixWorld(true); }
  frame(56); assert.equal(f.r.calls.length, 22, 'New visibility bypasses cadence even on return to the exact cached pose');
  reflections.dispose(); for (const material of Object.values(materials)) material.dispose(); mirror.geometry.dispose();
});
