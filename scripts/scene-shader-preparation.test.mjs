import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { Color, CubeUVReflectionMapping, DirectionalLight, Group, InstancedMesh, Mesh, Texture } from 'three';
import { shaderPreparationFixture } from './scene-shader-preparation-fixtures.mjs';
const src = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(internal ? `${specifier}.ts` : specifier, context);
} });
const { SceneShaderPreparation } = await import('../src/coast/SceneShaderPreparation.ts');
test.after(() => hooks.deregister());

function fixture(t, options = {}, rendererOptions = {}) {
  const f = shaderPreparationFixture(t, rendererOptions);
  f.preparation = new SceneShaderPreparation(f.renderer, f.scene, options);
  t.after(() => f.preparation.dispose());
  return f;
}
function submit(f) { f.preparation.advance(f.camera); f.preparation.advance(f.camera); }
function finish(f) { submit(f); f.probe.complete = true; for (let i = 0; i < 8 && f.preparation.pending; i++) f.preparation.advance(f.camera); }

test('fixed instance grouping preserves variants, extra roots and all original scene objects', t => {
  const extra = new Group();
  const f = fixture(t, { staticInstances: true, extraRoots: [extra] });
  const { geometry, material } = f.mesh;
  const make = () => new InstancedMesh(geometry, material, 1);
  const instance = make(), same = make(), colored = make(), morph = make();
  colored.setColorAt(0, new Color());
  morph.morphTexture = new Texture();
  const otherGeometry = new InstancedMesh(geometry.clone(), material, 1);
  const otherMaterial = new InstancedMesh(geometry, material.clone(), 1);
  const multiple = new InstancedMesh(geometry, [material], 1);
  f.scene.add(instance, same, colored, morph, otherGeometry, otherMaterial, multiple);
  extra.add(make(), make());
  f.preparation.reset();
  submit(f);
  const expected = [f.mesh, instance, colored, morph, otherGeometry, otherMaterial, multiple, ...extra.children];
  assert.equal(f.probe.submissions.length, 2);
  for (const { objects } of f.probe.submissions) assert.deepEqual(objects, expected);
  assert.equal(same.parent, f.scene);
  instance.removeFromParent();
  f.preparation.reset();
  submit(f);
  assert.equal(f.probe.submissions.at(-1).objects[1], same);
});

test('all cached side programs wait for KHR, then reflect once each across callbacks', t => {
  const f = fixture(t); submit(f);
  f.preparation.advance(f.camera);
  assert.equal(f.probe.uniformCalls, 0); assert.equal(f.preparation.pendingCount, 2);
  f.probe.complete = true; f.preparation.advance(f.camera);
  assert.equal(f.probe.uniformCalls, 1); assert.equal(f.preparation.state, 'pending');
  f.preparation.advance(f.camera);
  assert.equal(f.probe.uniformCalls, 2); assert.equal(f.preparation.state, 'ready');
  f.preparation.advance(f.camera); assert.equal(f.probe.uniformCalls, 2);
});

test('main and ordinary submissions preserve fresh eye target/cube/mip/public and actual GL state', t => {
  const f = fixture(t, {}, { xr: true });
  f.renderer.setRenderTarget(f.mainTarget, 4, 1);
  const main = f.state(); f.preparation.advance(f.camera); assert.deepEqual(f.state(), main);
  // A different callback/eye has a different actual viewport and cube/mip; never retain the earlier snapshot.
  f.renderer.state.viewport(f.mainTarget.viewport.clone().set(240, 0, 240, 240));
  f.renderer.setRenderTarget(f.mainTarget, 2, 3);
  f.renderer.state.viewport(f.mainTarget.viewport.clone().set(240, 0, 240, 240));
  const nextEye = f.state();
  f.preparation.advance(f.camera); assert.deepEqual(f.state(), nextEye);
  const [a, b] = f.probe.snapshots;
  assert.equal(a.target, f.mainTarget); assert.equal(a.xr, true);
  assert.notEqual(b.target, f.mainTarget); assert.equal(b.target.width, 1); assert.equal(b.target.height, 1);
  assert.equal(b.xr, false); assert.equal(b.shadowAuto, false);
  assert.equal(b.output, 'srgb'); assert.equal(b.tone, 4); assert.equal(b.diagnostics, true);
});

test('r184 source independently determines ordinary NoToneMapping/workingSpace, not global output overrides', () => {
  const source = readFileSync(new URL('../node_modules/three/src/renderers/webgl/WebGLPrograms.js', import.meta.url), 'utf8');
  assert.match(source, /let toneMapping = NoToneMapping/);
  assert.match(source, /currentRenderTarget === null \|\| currentRenderTarget\.isXRRenderTarget === true/);
  assert.match(source, /outputColorSpace:.*ColorManagement\.workingColorSpace/);
});

test('cached programs are revisited after reset and a changed main output key reopens preparation', t => {
  const f = fixture(t); finish(f); assert.equal(f.preparation.state, 'ready');
  f.preparation.reset(); finish(f); assert.equal(f.probe.uniformCalls, 4);
  f.renderer.outputColorSpace = 'srgb-linear'; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending'); assert.equal(f.preparation.coverage.main, true);
});

test('compile exceptions restore renderer/material state and fail without silent retry', t => {
  const f = fixture(t); const before = f.state(); f.probe.compileThrows = true;
  const side = f.mesh.material.side;
  f.probe.compileHook = () => { f.mesh.material.side = 1; };
  f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'failed'); assert.deepEqual(f.state(), before);
  assert.equal(f.mesh.material.side, side);
  f.preparation.advance(f.camera); assert.equal(f.probe.compiles, 1);
  f.probe.compileThrows = false; f.preparation.reset(); finish(f); assert.equal(f.preparation.state, 'ready');
});

test('synchronous abort inside compilation still restores state and cannot repopulate retired queues', async t => {
  const controller = new AbortController(), f = fixture(t, { signal: controller.signal });
  const before = f.state(), waiting = f.preparation.whenSettled();
  f.probe.compileHook = () => controller.abort();
  f.preparation.advance(f.camera);
  assert.equal(await waiting, 'cancelled'); assert.deepEqual(f.state(), before);
  assert.equal(f.preparation.pendingCount, 0); assert.equal(f.preparation.coverage.programCount, 0);
});

test('first-use exceptions and non-runnable diagnostics remain failures', t => {
  const f = fixture(t); submit(f); f.probe.complete = true; f.probe.uniformsThrow = true;
  f.preparation.advance(f.camera); assert.equal(f.preparation.failure, 'compile-or-reflection');
  f.probe.uniformsThrow = false; f.programs[0].diagnostics = { runnable: false };
  f.preparation.reset(); submit(f); f.preparation.advance(f.camera);
  assert.equal(f.preparation.failure, 'shader-diagnostic');
});

test('the first false KHR poll starts the unchanged five-second idle budget and explicit reset permits retry', t => {
  const f = fixture(t); submit(f);
  f.probe.now = 20_000; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending', 'Time before the first actual non-ready result is not a GPU wait');
  assert.equal(f.probe.uniformCalls, 0); assert.equal(f.probe.polls, 2);
  f.probe.now = 24_999; f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'pending');
  f.probe.now = 25_001; f.preparation.advance(f.camera);
  assert.equal(f.preparation.failure, 'timeout'); assert.equal(f.probe.uniformCalls, 0);
  f.preparation.reset(); finish(f); assert.equal(f.preparation.state, 'ready');
});

test('more than five seconds between main and ordinary batch submissions does not report a GPU timeout', t => {
  const f = fixture(t, { maxBatchObjects: 1 });
  f.scene.add(new Mesh(f.mesh.geometry, f.mesh.material), new Mesh(f.mesh.geometry, f.mesh.material));
  f.preparation.reset();
  for (let i = 0; i < 6; i++) {
    f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'pending');
    f.probe.now += 6_001;
  }
  assert.equal(f.preparation.timings.submissionCount, 6);
  assert.equal(f.preparation.coverage.main, true); assert.equal(f.preparation.coverage.ordinaryReflection, true);
  assert.equal(f.probe.polls, 0, 'No status query has occurred during the finite submission phases');
  f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'pending');
  f.probe.now += 5_001; f.preparation.advance(f.camera); assert.equal(f.preparation.failure, 'timeout');
});

test('ready programs after a long callback gap progress before an idle expiry is considered', t => {
  const f = fixture(t); submit(f); f.preparation.advance(f.camera);
  f.probe.now = 6_000; f.probe.complete = true; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending'); assert.equal(f.probe.uniformCalls, 1);
  f.probe.now = 12_000; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'ready'); assert.equal(f.probe.uniformCalls, 2);
});

test('an expired wait gives a later ready program its budgeted turn after a first false result', t => {
  const f = fixture(t, { budgetMs: 2 }); submit(f); f.preparation.advance(f.camera);
  let firstReady = false;
  f.renderer.getContext().getProgramParameter = handle => {
    f.probe.polls++; f.probe.now += 3; // One status query exhausts this callback's soft budget.
    return handle !== f.programs[0].program || firstReady;
  };
  f.probe.now = 6_000; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending'); assert.equal(f.probe.uniformCalls, 0);
  f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending'); assert.equal(f.probe.uniformCalls, 1);
  firstReady = true; f.probe.now = 12_000; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'ready'); assert.equal(f.probe.uniformCalls, 2);
});

test('reflection progress clears the previous wait before another false poll starts its own idle budget', t => {
  const f = fixture(t); submit(f); f.preparation.advance(f.camera);
  f.probe.now = 6_000; f.probe.complete = true; f.preparation.advance(f.camera);
  assert.equal(f.probe.uniformCalls, 1);
  f.probe.now = 12_000; f.probe.complete = false; f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending');
  f.probe.now = 16_999; f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'pending');
  f.probe.now = 17_001; f.preparation.advance(f.camera); assert.equal(f.preparation.failure, 'timeout');
});

for (const freshness of ['signature', 'session-reset']) test(`${freshness} clears a previous generation's GPU idle wait`, t => {
  const f = fixture(t); submit(f); f.preparation.advance(f.camera);
  f.probe.now = 20_000;
  if (freshness === 'signature') f.renderer.outputColorSpace = 'srgb-linear';
  else { f.renderer.xr.dispatchEvent({ type: 'sessionend' }); assert.equal(f.preparation.state, 'cancelled'); f.preparation.reset(); }
  submit(f); f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'pending'); assert.equal(f.probe.uniformCalls, 0);
  f.probe.now = 25_001; f.preparation.advance(f.camera); assert.equal(f.preparation.failure, 'timeout');
});

test('abort settles a waiter immediately and disposes only the owned target, never cached programs', async t => {
  const controller = new AbortController(), f = fixture(t, { signal: controller.signal }); submit(f);
  let disposals = 0; const target = f.probe.snapshots[1].target;
  target.addEventListener('dispose', () => disposals++);
  const waiting = f.preparation.whenSettled(); controller.abort();
  assert.equal(await waiting, 'cancelled'); assert.equal(disposals, 1); assert.equal(f.preparation.pendingCount, 0);
  f.preparation.advance(f.camera); assert.equal(f.probe.uniformCalls, 0);
  assert.equal(f.renderer.info.programs.length, 2);
});

test('session end and context loss retire pending work and dispose the temporary target', t => {
  const f = fixture(t); submit(f); f.renderer.xr.dispatchEvent({ type: 'sessionend' });
  assert.equal(f.preparation.state, 'cancelled');
  f.preparation.reset(); submit(f); f.probe.lost = true;
  f.renderer.domElement.dispatchEvent(new Event('webglcontextlost'));
  assert.equal(f.preparation.failure, 'context-lost'); assert.equal(f.preparation.pendingCount, 0);
});

test('programs released by the old scene between callbacks are not queried or reflected', t => {
  const f = fixture(t); submit(f);
  f.renderer.info.programs.splice(0, 1); f.probe.complete = true;
  f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'ready'); assert.equal(f.probe.uniformCalls, 1); assert.equal(f.probe.polls, 1);
});

test('no KHR allows flat preparation but never reflective status work during XR', t => {
  const f = fixture(t, {}, { parallel: false }); finish(f); assert.equal(f.preparation.state, 'ready');
  f.renderer.xr.isPresenting = true; f.preparation.reset(); f.preparation.advance(f.camera);
  assert.equal(f.preparation.failure, 'parallel-unavailable-in-xr'); assert.equal(f.probe.polls, 0);
});

test('unconverted environments stop without PMREM work; prefiltered CubeUV is permitted', t => {
  const f = fixture(t); f.scene.environment = new Texture(); f.preparation.advance(f.camera);
  assert.equal(f.preparation.failure, 'environment-conversion'); assert.equal(f.probe.compiles, 0);
  f.scene.environment.mapping = CubeUVReflectionMapping; f.preparation.reset(); finish(f);
  assert.equal(f.preparation.state, 'ready');
  assert.deepEqual(Object.fromEntries(['shadowDepth', 'privatePasses', 'renderCallbacks', 'textureUpload']
    .map(key => [key, f.preparation.coverage[key]])), { shadowDepth: false, privatePasses: false, renderCallbacks: false, textureUpload: false });
});

test('reported submission/reflection durations expose indivisible operations exceeding the soft budget', t => {
  const f = fixture(t, { budgetMs: 2 }); f.probe.compileMs = 11; f.probe.uniformMs = 7; finish(f);
  assert.equal(f.preparation.timings.submissionMaxMs, 11); assert.equal(f.preparation.timings.reflectionMaxMs, 7);
});

test('bounded real-object batches preserve order, original target Scene and lights without reparenting or subtree duplicates', t => {
  const f = fixture(t, { maxBatchObjects: 2 });
  const nested = new Mesh(f.mesh.geometry, f.mesh.material), sibling = new Mesh(f.mesh.geometry, f.mesh.material);
  const light = new DirectionalLight(), hidden = new Group(), hiddenLight = new DirectionalLight();
  f.mesh.add(nested, light); hidden.visible = false; hidden.add(hiddenLight); f.scene.add(sibling, hidden);
  f.preparation.reset(); const expected = [f.mesh, nested, sibling];
  const parents = expected.map(object => object.parent);
  for (let i = 0; i < 4; i++) { f.preparation.advance(f.camera); assert.equal(f.probe.compiles, i + 1); }
  assert.deepEqual(f.probe.submissions.flatMap(row => row.objects), [...expected, ...expected]);
  for (const row of f.probe.submissions) {
    assert.equal(row.targetScene, f.scene); assert.ok(row.objects.length <= 2);
    assert.deepEqual(row.lights, [light]); assert.deepEqual(row.input.children, []);
  }
  assert.deepEqual(expected.map(object => object.parent), parents);
  assert.equal(f.preparation.timings.maxBatchObjectCount, 2);
  assert.equal(f.preparation.timings.drawableCount, 3);
  assert.equal(f.preparation.coverage.main, true); assert.equal(f.preparation.coverage.ordinaryReflection, true);
  f.probe.complete = true; f.preparation.advance(f.camera); f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'ready');
});

test('abort between batches prevents submitting remaining real objects', t => {
  const controller = new AbortController(), f = fixture(t, { maxBatchObjects: 1, signal: controller.signal });
  f.scene.add(new Mesh(f.mesh.geometry, f.mesh.material)); f.preparation.reset();
  f.preparation.advance(f.camera); assert.equal(f.preparation.coverage.main, false);
  assert.equal(f.probe.submissions[0].objects.length, 1);
  controller.abort(); f.preparation.advance(f.camera);
  assert.equal(f.probe.compiles, 1); assert.equal(f.preparation.state, 'cancelled');
});

test('a drawable removed after inventory is never submitted as an original Scene member', t => {
  const f = fixture(t, { maxBatchObjects: 1 });
  const detached = new Mesh(f.mesh.geometry, f.mesh.material); f.scene.add(detached); f.preparation.reset();
  detached.removeFromParent();
  for (let i = 0; i < 4; i++) f.preparation.advance(f.camera);
  assert.deepEqual(f.probe.submissions.flatMap(row => row.objects), [f.mesh, f.mesh]);
  assert.equal(f.preparation.coverage.ordinaryReflection, true);
});

for (const [label, option, limit, count] of [
  ['default remains 64', undefined, 64, 70],
  ['Coast can request 512', 512, 512, 515],
  ['upper cap remains bounded', 2048, 1024, 1025],
  ['lower cap retains forward progress', 0, 1, 3],
]) test(`configured batch size: ${label}`, t => {
  const f = fixture(t, option === undefined ? {} : { maxBatchObjects: option });
  for (let i = 1; i < count; i++) f.scene.add(new Mesh(f.mesh.geometry, f.mesh.material));
  f.preparation.reset(); f.preparation.advance(f.camera);
  assert.equal(f.probe.submissions[0].objects.length, limit);
  assert.equal(f.preparation.timings.batchObjectLimit, limit);
  assert.equal(f.preparation.coverage.main, false);
  f.probe.complete = true;
  for (let i = 0; i < 2 * Math.ceil(count / limit) + 2 && f.preparation.pending; i++) f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'ready');
  assert.equal(f.preparation.timings.submissionCount, 2 * Math.ceil(count / limit));
  assert.equal(f.preparation.timings.maxBatchObjectCount, limit);
  assert.ok(f.probe.submissions.every(row => row.objects.length <= limit && row.targetScene === f.scene));
});

test('Coast 512 cancellation between ordinary batches releases its owned target without disposing shared resources', t => {
  const controller = new AbortController(), f = fixture(t, { maxBatchObjects: 512, signal: controller.signal });
  for (let i = 1; i < 513; i++) f.scene.add(new Mesh(f.mesh.geometry, f.mesh.material));
  f.preparation.reset();
  for (let i = 0; i < 3; i++) f.preparation.advance(f.camera);
  let targetDisposals = 0, materialDisposals = 0, geometryDisposals = 0;
  f.probe.snapshots.at(-1).target.addEventListener('dispose', () => targetDisposals++);
  f.mesh.material.addEventListener('dispose', () => materialDisposals++);
  f.mesh.geometry.addEventListener('dispose', () => geometryDisposals++);
  controller.abort(); f.preparation.advance(f.camera);
  assert.equal(f.preparation.state, 'cancelled'); assert.equal(f.preparation.pendingCount, 0);
  assert.equal(targetDisposals, 1); assert.equal(materialDisposals, 0); assert.equal(geometryDisposals, 0);
  assert.equal(f.probe.compiles, 3); assert.equal(f.renderer.info.programs.length, 2);
});

test('borrowed foreign roots retain parents and destination lighting while inventory deduplicates overlapping objects in order', t => {
  const f = shaderPreparationFixture(t), old = new Group(), root = new Group();
  const first = new Mesh(f.mesh.geometry, f.mesh.material), nested = new Mesh(f.mesh.geometry, f.mesh.material);
  first.add(nested); root.add(first); old.add(root, new DirectionalLight());
  const light = new DirectionalLight(); f.scene.add(light);
  const roots = [root, first, root, f.scene];
  f.preparation = new SceneShaderPreparation(f.renderer, f.scene, { extraRoots: roots, maxBatchObjects: 1 });
  t.after(() => f.preparation.dispose()); roots.push(new Mesh(f.mesh.geometry, f.mesh.material));
  for (let i = 0; i < 6; i++) f.preparation.advance(f.camera);
  assert.deepEqual(f.probe.submissions.flatMap(row => row.objects), [f.mesh, first, nested, f.mesh, first, nested]);
  assert.ok(f.probe.submissions.every(row => row.targetScene === f.scene));
  assert.ok(f.probe.submissions.every(row => row.lights.length === 1 && row.lights[0] === light));
  assert.equal(root.parent, old); assert.equal(first.parent, root); assert.equal(nested.parent, first);
  assert.equal(f.preparation.coverage.extraRootCount, 3); assert.equal(f.preparation.timings.drawableCount, 3);
});

test('a requested borrowed root can stay detached, but children removed from all requested roots are not submitted', t => {
  const f = shaderPreparationFixture(t), old = new Group(), root = new Group();
  const retained = new Mesh(f.mesh.geometry, f.mesh.material), removed = new Mesh(f.mesh.geometry, f.mesh.material);
  root.add(retained, removed); old.add(root);
  f.preparation = new SceneShaderPreparation(f.renderer, f.scene, { extraRoots: [root], maxBatchObjects: 1 });
  t.after(() => f.preparation.dispose()); root.removeFromParent(); removed.removeFromParent();
  for (let i = 0; i < 6; i++) f.preparation.advance(f.camera);
  assert.deepEqual(f.probe.submissions.flatMap(row => row.objects), [f.mesh, retained, f.mesh, retained]);
  assert.equal(root.parent, null); assert.equal(retained.parent, root); assert.equal(removed.parent, null);
});

for (const boundary of ['exception', 'abort']) test(`borrowed foreign material sides and ownership survive ordinary ${boundary}`, t => {
  const f = shaderPreparationFixture(t), controller = new AbortController(), old = new Group(), root = new Group();
  const material = f.mesh.material.clone(), environment = new Texture(); environment.mapping = CubeUVReflectionMapping;
  material.side = 2; material.envMap = environment;
  const foreign = new Mesh(f.mesh.geometry, material); root.add(foreign); old.add(root);
  let materialDisposals = 0, geometryDisposals = 0, textureDisposals = 0;
  material.addEventListener('dispose', () => materialDisposals++);
  f.mesh.geometry.addEventListener('dispose', () => geometryDisposals++);
  environment.addEventListener('dispose', () => textureDisposals++);
  f.preparation = new SceneShaderPreparation(f.renderer, f.scene, { extraRoots: [root], signal: controller.signal });
  t.after(() => f.preparation.dispose()); f.preparation.advance(f.camera);
  if (boundary === 'exception') {
    f.probe.compileHook = () => { material.side = 1; }; f.probe.compileThrows = true;
    f.preparation.advance(f.camera); assert.equal(f.preparation.state, 'failed'); assert.equal(material.side, 2);
  } else {
    f.preparation.advance(f.camera); controller.abort(); assert.equal(f.preparation.state, 'cancelled');
  }
  f.preparation.dispose();
  assert.equal(root.parent, old); assert.equal(foreign.parent, root); assert.equal(material.envMap, environment);
  assert.equal(materialDisposals, 0); assert.equal(geometryDisposals, 0); assert.equal(textureDisposals, 0);
  assert.equal(f.renderer.info.programs.length, 2);
});

test('foreign lights fail explicitly and foreign material environment conversion keeps the existing guard', t => {
  const f = shaderPreparationFixture(t), root = new Group(), light = new DirectionalLight(); root.add(light);
  f.preparation = new SceneShaderPreparation(f.renderer, f.scene, { extraRoots: [root] });
  t.after(() => f.preparation.dispose());
  assert.equal(f.preparation.failure, 'foreign-root-lights'); assert.equal(f.probe.compiles, 0); assert.equal(light.parent, root);
  root.remove(light); const material = f.mesh.material.clone(), environment = new Texture(); material.envMap = environment;
  root.add(new Mesh(f.mesh.geometry, material)); f.preparation.reset(); f.preparation.advance(f.camera);
  assert.equal(f.preparation.failure, 'environment-conversion'); assert.equal(f.probe.compiles, 0);
  environment.mapping = CubeUVReflectionMapping; f.preparation.reset(); finish(f);
  assert.equal(f.preparation.state, 'ready');
});
