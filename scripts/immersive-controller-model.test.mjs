import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { BoxGeometry, Group, Matrix4, Mesh, MeshStandardMaterial, Object3D, Quaternion, Raycaster, Scene, Vector3, WebGLRenderTarget } from 'three';
const { validateControllerAssetManifest, validateControllerProfile, resolveControllerAsset } = await import('../src/xr/ImmersiveControllerAssets.ts');
const { ImmersiveControllerModels, controllerResponseValue, readControllerModelProbeRequest, readControllerResourceProbeRequest } = await import('../src/xr/ImmersiveControllerModels.ts');
const { ImmersiveModelLighting, controllerEnvironmentIntensity, createControllerStudioData } = await import('../src/xr/ImmersiveModelLighting.ts');
const { createDesktopGrabOcclusion } = await import('../src/coast/desktopGrabOcclusion.ts');
const { WorldXRGrab } = await import('../src/coast/WorldXRGrab.ts');
const base = new URL('../public/xr-controllers/', import.meta.url);
const raw = JSON.parse(await readFile(new URL('manifest.json', base), 'utf8'));
const manifest = validateControllerAssetManifest(raw);
const source = (side = 'left', profiles = ['meta-quest-touch-plus']) => ({ handedness: side, profiles, targetRayMode: 'tracked-pointer',
  targetRaySpace: {}, gripSpace: {}, gamepad: { buttons: Array.from({ length: 8 }, () => ({ value: 0, touched: false, pressed: false })), axes: [0, 0, 0, 0] } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function settled(predicate) { for (let i = 0; i < 20 && !predicate(); i++) await Promise.resolve(); assert.ok(predicate()); }

function lightingFixture() {
  class Canvas extends EventTarget {
    listeners = new Map();
    addEventListener(name, listener, ...options) { this.listeners.set(name, (this.listeners.get(name) ?? 0) + 1); super.addEventListener(name, listener, ...options); }
    removeEventListener(name, listener, ...options) { this.listeners.set(name, this.listeners.get(name) - 1); super.removeEventListener(name, listener, ...options); }
  }
  const canvas = new Canvas(), renderer = { domElement: canvas }, targets = [], disposed = [], sources = [];
  let generatorDisposals = 0;
  const hooks = { generated() {}, disposing() {} };
  const io = { generator() { return {
    fromEquirectangular(source, target) {
      assert.equal(target, undefined, 'a fresh generator initializes its temporary PMREM targets');
      assert.equal(source.image.data.length, 512 * 256 * 4);
      source.addEventListener('dispose', () => sources.push(source));
      const result = new WebGLRenderTarget(336, 512); targets.push(result);
      result.addEventListener('dispose', () => { hooks.disposing(result); disposed.push(result); });
      hooks.generated(result); return result;
    }, dispose() { generatorDisposals++; },
  }; } };
  const lose = () => canvas.dispatchEvent(new Event('webglcontextlost', { cancelable: true }));
  const restore = () => canvas.dispatchEvent(new Event('webglcontextrestored'));
  return { canvas, renderer, io, targets, disposed, sources, hooks, lose, restore, generatorDisposals: () => generatorDisposals };
}

test('shared lighting recreates actual PMREM content once per restoration and releases listeners and targets exactly once', async () => {
  const f = lightingFixture(), updates = [], lighting = new ImmersiveModelLighting(f.renderer, texture => updates.push(texture), f.io);
  const initial = lighting.prepare(); assert.equal(lighting.prepare(), initial); await initial;
  assert.equal(lighting.read().generation, 1); assert.equal(f.targets.length, 1); assert.equal(lighting.texture, f.targets[0].texture);
  await lighting.prepare(); f.restore(); await lighting.prepare(); assert.equal(f.targets.length, 1, 'normal preparation and spurious restored events retain the IBL');
  for (let cycle = 1; cycle <= 3; cycle++) {
    f.lose(); f.lose(); assert.equal(lighting.read().state, 'context-lost'); assert.equal(lighting.read().contextEpoch, cycle);
    await lighting.prepare(); assert.equal(f.targets.length, cycle, 'a lost context never generates a target');
    f.restore(); await lighting.prepare();
    assert.equal(lighting.read().generation, cycle + 1); assert.equal(lighting.read().state, 'ready'); assert.equal(lighting.read().contextLost, false);
    assert.equal(lighting.read().retainedTargets, 1); assert.equal(f.disposed.length, cycle);
    assert.equal(lighting.texture, f.targets.at(-1).texture); assert.equal(updates.at(-1), lighting.texture);
  }
  lighting.dispose(); lighting.dispose(); f.lose(); f.restore(); await lighting.prepare();
  assert.equal(f.targets.length, 4); assert.equal(f.disposed.length, 4); assert.equal(new Set(f.disposed).size, 4);
  assert.equal(f.generatorDisposals(), 4); assert.equal(f.sources.length, 4); assert.equal(lighting.read().retainedTargets, 0);
  assert.equal(f.canvas.listeners.get('webglcontextlost'), 0); assert.equal(f.canvas.listeners.get('webglcontextrestored'), 0);
});

test('late preparation, loss during submission and disposal cannot adopt stale PMREM content', async () => {
  const f = lightingFixture(), lighting = new ImmersiveModelLighting(f.renderer, undefined, f.io);
  const queued = lighting.prepare(); f.lose(); await queued; assert.equal(f.targets.length, 0);
  f.restore(); await lighting.prepare(); assert.equal(lighting.read().generation, 1);
  let interrupted = false;
  f.hooks.generated = () => { if (!interrupted) { interrupted = true; f.lose(); } };
  f.lose(); f.restore(); await lighting.prepare();
  assert.equal(lighting.read().state, 'context-lost'); assert.equal(lighting.read().generation, 1);
  assert.ok(f.disposed.includes(f.targets[1]), 'an interrupted new target is disposed without replacing the current shared texture');
  assert.equal(lighting.texture, f.targets[0].texture);
  f.restore(); await lighting.prepare(); assert.equal(lighting.read().generation, 2); assert.ok(f.disposed.includes(f.targets[0]));
  f.lose(); f.restore(); const pending = lighting.prepare(); lighting.dispose(); await pending;
  assert.equal(f.targets.length, 3); assert.equal(f.disposed.length, 3); assert.equal(new Set(f.disposed).size, 3);
  const delayed = lightingFixture(), disposedBeforePrepare = new ImmersiveModelLighting(delayed.renderer, undefined, delayed.io);
  const unstarted = disposedBeforePrepare.prepare(); disposedBeforePrepare.dispose(); await unstarted; assert.equal(delayed.targets.length, 0);
  const missed = lightingFixture(); let lostBeforeEvent = true;
  missed.renderer.getContext = () => ({ isContextLost: () => lostBeforeEvent });
  const alreadyLost = new ImmersiveModelLighting(missed.renderer, undefined, missed.io);
  await alreadyLost.prepare(); assert.equal(missed.targets.length, 0); assert.equal(alreadyLost.read().state, 'context-lost');
  lostBeforeEvent = false; missed.restore(); await alreadyLost.prepare(); assert.equal(alreadyLost.read().generation, 1); alreadyLost.dispose();
  const dying = lightingFixture(), disposedDuringSubmission = new ImmersiveModelLighting(dying.renderer, undefined, dying.io);
  dying.hooks.generated = () => disposedDuringSubmission.dispose(); await disposedDuringSubmission.prepare();
  assert.equal(dying.targets.length, 1); assert.equal(dying.disposed.length, 1); assert.equal(disposedDuringSubmission.read().generation, 0);
});

test('session entry awaits lighting again after makeXRCompatible and ordinary re-entry retains the same PMREM generation', async t => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const f = lightingFixture(), lighting = new ImmersiveModelLighting(f.renderer, undefined, f.io), order = [];
  let first = true;
  const manager = new EventTarget();
  Object.assign(manager, { getSession: () => null, setFramebufferScaleFactor(value) { assert.equal(value, 1); },
    setReferenceSpaceType() {}, async setSession() {
    order.push('setSession');
    if (first) { first = false; f.lose(); f.restore(); }
  } });
  const rawSession = new EventTarget(); rawSession.end = async () => manager.dispatchEvent(new Event('sessionend'));
  const system = new EventTarget(); Object.assign(system, { isSessionSupported: async () => true,
    requestSession() { order.push('requestSession'); return Promise.resolve(rawSession); } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { xr: system } });
  const { ImmersiveSession } = await import('../src/xr/ImmersiveSession.ts');
  const session = new ImmersiveSession(manager, () => { order.push('prepare'); return lighting.prepare(); });
  t.after(() => {
    session.dispose(); lighting.dispose();
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator); else delete globalThis.navigator;
  });
  await session.toggle(); assert.equal(session.active, rawSession); assert.equal(lighting.read().generation, 2);
  assert.deepEqual(order, ['requestSession', 'prepare', 'setSession', 'prepare']);
  await session.stop(); await session.toggle(); assert.equal(session.active, rawSession); assert.equal(lighting.read().generation, 2);
  assert.equal(f.targets.length, 2); assert.equal(f.disposed.length, 1);
});

test('the production validator consumes all ten public layouts and both relative path conventions', async () => {
  assert.equal(manifest.profiles.length, 5);
  for (const profile of manifest.profiles) {
    validateControllerProfile(JSON.parse(await readFile(new URL(profile.profilePath, base), 'utf8')), profile);
    for (const side of ['left', 'right']) {
      assert.equal(profile.layouts[side].attachObject, 'GLTF.scene');
      assert.equal(profile.layouts[side].advisoryRootNamesRead, false);
      assert.ok(profile.layouts[side].animationPlan.every(plan => plan.gamepadIndices.button !== 7), 'omitted upstream menu nodes are not invented');
    }
  }
  for (const mutate of [value => value.profiles[0].layouts.left.assetPath = '../outside.glb',
    value => value.profiles[0].profilePath = 'https://remote.invalid/profile.json',
    value => value.profiles[0].layouts.left.animationPlan[0].minNodeName = null,
    value => value.defaultUnknownProfile = 'not-declared']) {
    const value = structuredClone(raw); mutate(value); assert.throws(() => validateControllerAssetManifest(value));
  }
});
test('reported-order verified aliases, explicit generic capabilities and none policy do not infer device identity', () => {
  assert.equal(resolveControllerAsset(manifest, source('left', ['meta-quest-touch-plus-v2', 'generic-trigger-squeeze-thumbstick'])).profileId, 'meta-quest-touch-plus');
  assert.equal(resolveControllerAsset(manifest, source('right', ['unverified-profile'])).profileId, 'generic-trigger');
  assert.equal(resolveControllerAsset(manifest, source('left', ['generic-trigger-squeeze-thumbstick'])).profileId, 'generic-trigger-squeeze-thumbstick');
  assert.equal(resolveControllerAsset(manifest, source('none')), undefined);
  assert.equal(resolveControllerAsset(manifest, { ...source(), hand: new Map() }), undefined);
  assert.equal(resolveControllerAsset(manifest, { ...source(), targetRayMode: 'gaze' }), undefined);
});
test('profile animation uses actual button/touch/state, normalized XY and authored endpoints', () => {
  const plan = manifest.profiles[0].layouts.left.animationPlan;
  const trigger = plan.find(value => value.componentProperty === 'button'), pad = source().gamepad;
  pad.buttons[trigger.gamepadIndices.button].value = .375; assert.equal(controllerResponseValue(trigger, pad), .375);
  const x = plan.find(value => value.componentProperty === 'xAxis');
  pad.buttons[x.gamepadIndices.button].touched = true; pad.axes[x.gamepadIndices.xAxis] = 1; pad.axes[x.gamepadIndices.yAxis] = 1;
  assert.ok(Math.abs(controllerResponseValue(x, pad) - (.5 + Math.SQRT1_2 / 2)) < 1e-10);
  pad.buttons[x.gamepadIndices.button].touched = false;
  assert.equal(controllerResponseValue({ ...x, states: ['pressed'] }, pad), .5);
});
test('model probe requests accept only a safe ordinal, side and bounded manifest response selector', () => {
  const valid = { request: 7, side: 'left', response: manifest.profiles[0].layouts.left.animationPlan[0].response };
  assert.deepEqual(readControllerModelProbeRequest(valid), valid);
  for (const value of [null, [], {}, { ...valid, request: -1 }, { ...valid, request: 1.5 }, { ...valid, request: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, request: '7' }, { ...valid, side: 'none' }, { ...valid, response: '' }, { ...valid, response: 'x'.repeat(65) },
    { ...valid, node: 'arbitrary-node' }, Object.assign(Object.create(valid), { a: 1, b: 2, c: 3 })])
    assert.equal(readControllerModelProbeRequest(value), null);
});
test('resource requests have a separate exact count-only schema', () => {
  const valid = { request: 4, kind: 'resources' }; assert.deepEqual(readControllerResourceProbeRequest(valid), valid);
  for (const item of [null, [], { ...valid, request: NaN }, { ...valid, request: -1 }, { ...valid, request: Infinity },
    { ...valid, request: 1.5 }, { ...valid, kind: 'nodes' }, { ...valid, side: 'left' }, { ...valid, response: 'node' },
    Object.assign(Object.create(valid), { a: 1, b: 2 })]) assert.equal(readControllerResourceProbeRequest(item), null);
  assert.equal(readControllerModelProbeRequest(valid), null);
});
test('selected lighting keeps the factorized gains and finite neutral HDR without modifying authored materials', () => {
  assert.equal(controllerEnvironmentIntensity('meta-quest-touch-plus'), .65); assert.equal(controllerEnvironmentIntensity('oculus-touch-v3'), .65);
  assert.equal(controllerEnvironmentIntensity('meta-quest-touch-pro'), .8);
  for (const profile of ['generic-trigger', 'generic-trigger-squeeze-thumbstick']) assert.equal(controllerEnvironmentIntensity(profile), 4);
  const data = createControllerStudioData(); assert.ok(data.every(Number.isFinite));
  for (let i = 0; i < data.length; i += 4) { assert.equal(data[i], data[i + 1]); assert.equal(data[i], data[i + 2]); assert.equal(data[i + 3], 1); }
});

async function modelFixture(options = {}) {
  const requests = [], scenes = [], parsed = deferred(), bothParsed = deferred(), assetFetch = deferred(); let disposeGeometry = 0, disposeMaterial = 0;
  const descriptor = resolveControllerAsset(manifest, source('left', options.profiles ?? ['meta-quest-touch-plus']));
  const io = { async fetch(url, init) {
    requests.push(url);
    if (options.fail && url.endsWith('.glb')) { assetFetch.resolve(); return new Response('', { status: 404 }); }
    const relative = url.slice('/xr-controllers/'.length), data = await readFile(new URL(relative, base));
    if (init?.signal.aborted) throw new Error('Aborted');
    if (url.endsWith('.glb')) assetFetch.resolve();
    return new Response(data, { status: 200 });
  }, async parse() {
    const scene = new Group();
    for (const response of [...descriptor.layouts.left.animationPlan, ...descriptor.layouts.right.animationPlan]) for (const name of [response.valueNodeName, response.minNodeName, response.maxNodeName].filter(Boolean)) {
      if (!scene.getObjectByName(name)) { const object = new Object3D(); object.name = name; scene.add(object); }
    }
    const geometry = new BoxGeometry(.02, .04, .03), material = new MeshStandardMaterial({ color: 0x151515, roughness: .6 });
    geometry.addEventListener('dispose', () => disposeGeometry++); material.addEventListener('dispose', () => disposeMaterial++);
    scene.add(new Mesh(geometry, material)); scenes.push(scene); parsed.resolve(); if (scenes.length === 2) bothParsed.resolve();
    if (options.delay) await options.delay.promise;
    return scene;
  } };
  const rig = new Group(); rig.position.set(3, 1, -2); rig.rotation.y = .6; rig.updateMatrixWorld();
  const eyes = [{}, {}], renderer = { xr: { isPresenting: true, getCamera: () => ({ cameras: eyes }) }, getRenderTarget: () => ({ isXRRenderTarget: true }) };
  if (options.lighting) renderer.domElement = options.lighting.canvas;
  const models = new ImmersiveControllerModels(rig, renderer, io, options.lighting?.io), input = source('left', options.profiles ?? ['meta-quest-touch-plus']);
  const grip = new Matrix4().compose(new Vector3(-.2, 1.2, -.5), new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), .7), new Vector3(1, 1, 1));
  const frame = { session: { inputSources: [input] }, getPose: () => options.lost ? null : { transform: { matrix: grip.toArray() }, emulatedPosition: options.emulated ?? false } };
  return { models, rig, input, frame, grip, renderer, eyes, requests, scenes, parsed, bothParsed, assetFetch,
    disposals: () => ({ geometry: disposeGeometry, material: disposeMaterial }) };
}
test('actual model group is rig × raw grip exactly once; skipRendering hides only the body and eye counters are actual draws', async () => {
  const f = await modelFixture(); f.models.update(f.frame, {}, 1, [f.input]);
  await f.parsed.promise;
  await settled(() => f.models.diagnostics()[0].assetState === 'ready');
  f.models.update(f.frame, {}, 2, [f.input]); const model = f.models.diagnostics()[0];
  const expected = new Matrix4().multiplyMatrices(f.rig.matrixWorld, f.grip).toArray();
  model.modelMatrix.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-12));
  assert.deepEqual(model.gripMatrix, model.modelMatrix); assert.equal(model.visible, true); assert.deepEqual(model.actualEyeDraws, []);
  const mesh = f.scenes[0].children.find(value => value.isMesh);
  mesh.onAfterRender(f.renderer, {}, f.eyes[0]); mesh.onAfterRender(f.renderer, {}, f.eyes[1]);
  assert.deepEqual(f.models.diagnostics()[0].drawnAtFrame, [2, 2]);
  f.input.skipRendering = true; f.models.update(f.frame, {}, 3, [f.input]); assert.equal(f.models.diagnostics()[0].visible, false);
  f.input.skipRendering = false; f.models.update({ ...f.frame, getPose: () => null }, {}, 4, [f.input]); assert.equal(f.models.diagnostics()[0].visible, false);
  f.models.reset(); f.models.reset(); assert.deepEqual(f.disposals(), { geometry: 1, material: 1 }); f.models.dispose();
});
test('source/session removal disposes a parse result that resolves late without attaching a ghost model', async () => {
  const delay = deferred(), f = await modelFixture({ delay }); f.models.update(f.frame, {}, 1, [f.input]);
  await f.parsed.promise; f.models.reset(); delay.resolve();
  await settled(() => f.disposals().geometry === 1);
  assert.equal(f.models.diagnostics().length, 0); assert.equal(f.rig.children.length, 0);
  assert.deepEqual(f.disposals(), { geometry: 1, material: 1 }); f.models.dispose();
});
test('restored shared lighting rebinds already loaded model materials before disposing the previous environment', async () => {
  const lighting = lightingFixture(), f = await modelFixture({ lighting });
  await f.models.prepare(); f.models.update(f.frame, {}, 1, [f.input]); await f.parsed.promise;
  await settled(() => f.models.diagnostics()[0].assetState === 'ready');
  const material = f.scenes[0].children.find(value => value.isMesh).material;
  assert.equal(material.envMap, lighting.targets[0].texture);
  lighting.hooks.disposing = target => {
    if (target === lighting.targets[0]) assert.equal(material.envMap, lighting.targets[1].texture, 'the old environment is no longer referenced when released');
  };
  lighting.lose(); lighting.restore(); await f.models.prepare();
  assert.equal(material.envMap, lighting.targets[1].texture); assert.equal(material.envMapIntensity, .65);
  f.models.reset(); assert.equal(lighting.disposed.length, 1, 'source teardown does not dispose the current shared environment');
  f.models.dispose(); assert.equal(lighting.disposed.length, 2); assert.equal(new Set(lighting.disposed).size, 2);
});
test('a model parse completing after restoration adopts the replacement shared texture without retaining the lost environment', async () => {
  const lighting = lightingFixture(), delay = deferred(), f = await modelFixture({ lighting, delay });
  await f.models.prepare(); f.models.update(f.frame, {}, 1, [f.input]); await f.parsed.promise;
  lighting.lose(); lighting.restore(); await f.models.prepare(); delay.resolve();
  await settled(() => f.models.diagnostics()[0].assetState === 'ready');
  const material = f.scenes[0].children.find(value => value.isMesh).material;
  assert.equal(material.envMap, lighting.targets[1].texture); assert.equal(f.models.resourceDiagnostics().lighting.generation, 2);
  f.models.dispose(); assert.equal(lighting.disposed.length, 2); assert.equal(new Set(lighting.disposed).size, 2);
});
test('resource probes whitelist actual ownership counts across pair reset while the shared IBL remains owned', async () => {
  const lighting = lightingFixture(), f = await modelFixture({ lighting }), right = source('right');
  await f.models.prepare(); f.frame.session.inputSources.push(right);
  f.models.update(f.frame, {}, 1, [f.input, right]); await f.bothParsed.promise;
  await settled(() => f.models.diagnostics().every(model => model.assetState === 'ready'));
  const loaded = f.models.probeResources();
  assert.deepEqual(loaded, { liveSources: 2, retainedModelCache: 0, owned: { activeRoots: 2, geometries: 2, materials: 2, textures: 0 }, sharedIblTargets: 1 });
  const original = f.models.resourceDiagnostics;
  for (const bad of [-1, NaN, Infinity, 1.5]) {
    f.models.resourceDiagnostics = () => ({ ...original.call(f.models), liveSources: bad }); assert.equal(f.models.probeResources(), null);
  }
  f.models.resourceDiagnostics = original; f.models.reset();
  assert.deepEqual(f.models.probeResources(), { liveSources: 0, retainedModelCache: 0,
    owned: { activeRoots: 0, geometries: 0, materials: 0, textures: 0 }, sharedIblTargets: 1 });
  assert.equal(loaded.liveSources, 2); f.models.dispose(); assert.equal(f.models.probeResources().sharedIblTargets, 0);
});
test('on-demand model snapshots read current GLTF scene nodes, preserve authored parents and return null for unavailable evidence', async () => {
  const f = await modelFixture(), plan = manifest.profiles[0].layouts.left.animationPlan.find(item => item.valueNodeProperty === 'transform');
  assert.equal(f.models.probe('left', plan.response), null);
  f.models.update(f.frame, {}, 1, [f.input]); await f.parsed.promise;
  await settled(() => f.models.diagnostics()[0].assetState === 'ready'); f.models.update(f.frame, {}, 2, [f.input]);
  const scene = f.scenes[0], oldNode = scene.getObjectByName(plan.valueNodeName);
  const parent = new Group(); parent.position.set(.2, -.1, .3); scene.add(parent);
  oldNode.removeFromParent();
  const replacement = new Object3D(); replacement.name = plan.valueNodeName; replacement.position.set(.7, .8, .9);
  replacement.quaternion.setFromAxisAngle(new Vector3(0, 1, 0), .4); replacement.visible = false; parent.add(replacement);
  f.rig.updateMatrixWorld(true);
  const probe = f.models.probe('left', plan.response);
  assert.equal(probe.sceneRootId, scene.id); assert.equal(probe.generation, f.models.diagnostics()[0].assetGeneration);
  assert.equal(probe.groupVisible, true); assert.deepEqual(probe.actualEyeDraws, []); assert.deepEqual(probe.drawnAtFrame, []);
  const mesh = scene.children.find(value => value.isMesh);
  mesh.onAfterRender(f.renderer, {}, f.eyes[0]); mesh.onAfterRender(f.renderer, {}, f.eyes[1]);
  const drawn = f.models.probe('left', plan.response);
  assert.deepEqual(drawn.actualEyeDraws, [1, 1]); assert.deepEqual(drawn.drawnAtFrame, [2, 2]);
  f.models.hide(); mesh.onAfterRender(f.renderer, {}, f.eyes[0]); mesh.onAfterRender(f.renderer, {}, f.eyes[1]);
  const hidden = f.models.probe('left', plan.response);
  assert.equal(hidden.groupVisible, false); assert.deepEqual(hidden.actualEyeDraws, [1, 1]); assert.deepEqual(hidden.drawnAtFrame, [2, 2]);
  assert.equal(probe.groupVisible, true); assert.deepEqual(probe.actualEyeDraws, [], 'earlier probe arrays are independent copies');
  hidden.actualEyeDraws[0] = 999; hidden.drawnAtFrame[0] = 999;
  assert.deepEqual(f.models.probe('left', plan.response).actualEyeDraws, [1, 1]);
  assert.deepEqual(f.models.probe('left', plan.response).drawnAtFrame, [2, 2]);
  assert.deepEqual(probe.value.position, replacement.position.toArray()); assert.deepEqual(probe.value.quaternion, replacement.quaternion.toArray());
  assert.equal(probe.value.visible, false); assert.deepEqual(probe.value.parentMatrixWorld, parent.matrixWorld.toArray());
  assert.deepEqual(probe.modelMatrix, f.models.diagnostics()[0].modelMatrix); assert.deepEqual(probe.sceneRootMatrix, scene.matrix.toArray());
  assert.deepEqual(probe.min.position, scene.getObjectByName(plan.minNodeName).position.toArray());
  assert.deepEqual(probe.max.quaternion, scene.getObjectByName(plan.maxNodeName).quaternion.toArray());
  replacement.position.x = .123; assert.equal(f.models.probe('left', plan.response).value.position[0], .123);
  assert.equal(probe.value.position[0], .7, 'a returned snapshot owns its numeric arrays');
  replacement.removeFromParent(); assert.equal(f.models.probe('left', plan.response).value, null, 'a missing current scene node is not replaced by a cached animation reference');
  scene.getObjectByName(plan.minNodeName).removeFromParent(); assert.equal(f.models.probe('left', plan.response).min, null);
  assert.equal(f.models.probe('left', plan.valueNodeName), null, 'node names cannot select arbitrary objects');
  assert.equal(f.models.probe('right', plan.response), null);
  f.models.reset(); assert.equal(f.models.probe('left', plan.response), null); f.models.dispose();
});
test('none/hand/gaze fetch no model descriptor; failed fetch leaves an explicit primitive proxy with retained input identity', async () => {
  const empty = await modelFixture();
  for (const input of [source('none'), { ...source(), hand: new Map() }, { ...source(), targetRayMode: 'gaze' }])
    empty.models.update({ ...empty.frame, session: { inputSources: [input] } }, {}, 1, [input]);
  assert.deepEqual(empty.requests, []); empty.models.dispose();
  const f = await modelFixture({ fail: true }); f.models.update(f.frame, {}, 1, [f.input]);
  await f.assetFetch.promise;
  await settled(() => f.models.diagnostics()[0].assetState === 'failed'); f.models.update(f.frame, {}, 2, [f.input]);
  assert.equal(f.models.diagnostics()[0].representation, 'primitive-proxy'); assert.equal(f.models.diagnostics()[0].visible, true);
  assert.ok(f.models.status.length); assert.equal(f.models.resourceDiagnostics().retainedModelCache, 0); f.models.dispose();
});

test('loaded device, generic and failed controller bodies never occlude real world grabs while opaque world walls still block them', async () => {
  for (const options of [{}, { profiles: ['unverified-profile'] }, { fail: true }]) {
    const f = await modelFixture(options); f.input.gamepad.mapping = 'xr-standard';
    f.models.update(f.frame, {}, 1, [f.input]); await (options.fail ? f.assetFetch.promise : f.parsed.promise);
    await settled(() => f.models.diagnostics()[0].assetState === (options.fail ? 'failed' : 'ready'));
    f.models.update(f.frame, {}, 2, [f.input]);
    const scene = new Scene(); scene.add(f.rig); scene.updateMatrixWorld(true);
    const controller = f.rig.children[0].children[0].children.find(item => item.isMesh);
    const material = controller.material, geometry = controller.geometry, displayRaycast = controller.raycast;
    const center = controller.getWorldPosition(new Vector3()), origin = center.clone().add(new Vector3(0, 0, .2));
    const ray = new Raycaster(origin, new Vector3(0, 0, -1));
    const object = new Mesh(new BoxGeometry(.1, .1, .1), new MeshStandardMaterial()); object.position.copy(center).z -= .8; scene.add(object);
    const target = { label: 'test', object, reach: 2, xrGripAnchor: new Vector3(), floorHeight: () => 0,
      available: () => true, hitDistance: candidate => candidate.intersectObject(object)[0]?.distance };
    const occluded = createDesktopGrabOcclusion(scene), aim = new Matrix4().makeTranslation(origin.x, origin.y, origin.z).premultiply(f.rig.matrixWorld.clone().invert());
    const frame = { session: f.frame.session, getPose: space => ({ transform: { matrix: space === f.input.targetRaySpace ? aim.toArray() : f.grip.toArray(),
      position: new Vector3().setFromMatrixPosition(f.grip) } }) };
    const grabs = () => {
      object.position.copy(center).z -= .8; scene.updateMatrixWorld(true);
      const grab = new WorldXRGrab(f.rig); grab.bind([target], occluded); grab.start({ inputSource: f.input, frame }, {});
      const held = grab.isGrabbing; grab.reset(); return held;
    };
    controller.raycast = Mesh.prototype.raycast; assert.equal(grabs(), false, 'the opaque decoded-scene fixture reproduces the obstruction with actual Three raycasts');
    controller.raycast = displayRaycast; assert.equal(grabs(), true, 'only the display raycast is excluded');
    const wall = new Mesh(new BoxGeometry(.2, .2, .03), new MeshStandardMaterial()); wall.position.copy(center).z -= .4; scene.add(wall);
    assert.equal(grabs(), false, 'opaque world geometry still blocks the target');
    assert.equal(controller.visible, true); assert.equal(controller.material, material); assert.equal(controller.geometry, geometry);
    f.models.dispose(); object.geometry.dispose(); object.material.dispose(); wall.geometry.dispose(); wall.material.dispose();
  }
});

test('only the admitted raw controller pair owns models; duplicate and removed admissions never load or keep a body', async () => {
  const f = await modelFixture(), right = source('right'), duplicate = source('left');
  f.frame.session.inputSources.push(right, duplicate);
  f.models.update(f.frame, {}, 1, [f.input, right]); await f.bothParsed.promise;
  await settled(() => f.models.diagnostics().filter(model => model.assetState === 'ready').length === 2);
  f.models.update(f.frame, {}, 2, [right, f.input]);
  const models = f.models.diagnostics(); assert.equal(models.length, 2); assert.ok(models.every(model => model.visible));
  assert.deepEqual(new Set(models.map(model => model.side)), new Set(['left', 'right']));
  assert.equal(f.requests.filter(path => path.endsWith('.glb')).length, 2, 'an unselected duplicate does not fetch a third GLB');
  const generations = models.map(model => model.assetGeneration);
  f.models.update(f.frame, {}, 3, [f.input, right]); assert.deepEqual(f.models.diagnostics().map(model => model.assetGeneration), generations);
  f.models.update(f.frame, {}, 4, [right]);
  assert.equal(f.models.diagnostics().length, 1); assert.equal(f.models.resourceDiagnostics().owned.activeRoots, 1);
  assert.equal(f.disposals().geometry, 1); f.models.dispose(); assert.equal(f.disposals().geometry, 2);
});

test('a loaded minimal generic proxy is explained in the live model status and the thirteen-meaning guide', async () => {
  const { describeImmersiveGuide, IMMERSIVE_GUIDE_MEANINGS } = await import('../src/xr/ImmersiveRoles.ts');
  const f = await modelFixture({ profiles: ['unverified-profile'] }); f.models.update(f.frame, {}, 1, [f.input]);
  await f.parsed.promise; await settled(() => f.models.diagnostics()[0].assetState === 'ready');
  assert.equal(f.models.diagnostics()[0].profile, 'generic-trigger'); assert.match(f.models.representationNotice, /共通の形状/);
  assert.equal(f.models.status, f.models.representationNotice);
  const guide = describeImmersiveGuide({ menuHand: 'left', inputMode: 'single-controller-fallback', temporaryPointer: true,
    modelNotice: f.models.representationNotice });
  assert.equal(Object.keys(guide).length, IMMERSIVE_GUIDE_MEANINGS.length);
  assert.ok(guide['menu-toggle'].includes(f.models.representationNotice)); f.models.dispose();
});
