import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { planAffected } from './ci-impact.mjs';
import { checkAffected, formatSummary } from './check-affected.mjs';

const repository = fileURLToPath(new URL('../', import.meta.url));
const selected = plan => plan.selected.map(gate => gate.id);
const browser = plan => plan.browser.filter(gate => gate.selected).map(gate => gate.id);

test('guide validation runs when its world inventory or scene loaders change', async () => {
  const paths = ['src/coast/worldProfiles.ts', 'src/coast/sceneLoaders.ts', 'scripts/world-guide.mjs'];
  const plan = await planAffected({ changedPaths: paths });
  assert.deepEqual(plan.fallbackReasons, []);
  const inputs = plan.selected.find(g => g.id === 'harness').traces.map(trace => trace.input);
  for (const path of paths) assert.ok(inputs.includes(path), path);
});

test('every monitor case and fixture is reachable from the ordered monitor suite', async () => {
  const dir = 'scripts/monitor-browser/';
  const paths = (await readdir(join(repository, dir))).filter(name => name.endsWith('.mjs')).map(name => dir + name);
  const plan = await planAffected({ changedPaths: paths });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(browser(plan), ['monitor-browser']);
  const inputs = plan.browser.find(g => g.id === 'monitor-browser').traces.map(trace => trace.input);
  for (const path of paths) assert.ok(inputs.includes(path), path);
  const shared = await planAffected({ changedPaths: ['scripts/app-observation.mjs'] });
  assert.deepEqual(shared.fallbackReasons, []);
  assert.ok(selected(shared).includes('ci-impact'));
  assert.deepEqual(browser(shared), ['coast-browser', 'monitor-browser', 'residence-browser', 'cinema-browser', 'xr-ui-browser']);
});

test('gallery records keep validation, runtime edges and unknown-input fallback separate', async t => {
  const records = ['scripts/gallery-shots.json', 'docs/gallery/manifest.json', 'docs/sidereal/media/inner-fold.gif',
    'docs/sidereal/media/eastern-current.gif', 'docs/gallery/motion/coast.gif'];
  const docs = await planAffected({ changedPaths: records });
  assert.deepEqual(docs.fallbackReasons, []);
  assert.deepEqual(selected(docs), ['harness']);
  assert.deepEqual(browser(docs), []);
  const root = await fixture(t, {
    'scripts/coast-browser.test.mjs': "new URL('../docs/gallery/manifest.json', import.meta.url);",
    'docs/gallery/manifest.json': '{}',
  });
  const mixed = await planAffected({ root, changedPaths: records });
  assert.deepEqual(browser(mixed), ['coast-browser']);
  const unknown = ['docs/gallery/motion/new.gif', 'docs/gallery/other.json', 'scripts/gallery-tool.mjs', 'public/unknown.gif'];
  const plan = await planAffected({ root, changedPaths: unknown });
  for (const path of unknown) assert.ok(plan.fallbackReasons.includes('Unclassified input: ' + path));
});
async function put(root, path, source) {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), source);
}
function git(root, ...args) {
  try { return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(); }
  catch { throw new Error('Fixture Git operation failed'); }
}
async function fixture(t, files = {}) {
  const root = await mkdtemp(join(tmpdir(), 'lumen-ci-impact-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  git(root, 'init', '--quiet');
  git(root, 'config', 'user.name', 'CI fixture');
  git(root, 'config', 'user.email', 'ci-fixture@example.invalid');
  await put(root, 'package.json', JSON.stringify({ scripts: {} }));
  await put(root, '.gitignore', 'node_modules/\n');
  for (const [path, source] of Object.entries(files)) await put(root, path, source);
  git(root, 'add', '--', 'package.json', '.gitignore', ...Object.keys(files));
  git(root, 'commit', '--quiet', '-m', 'Initial fixture');
  return root;
}
function commit(root, paths) {
  git(root, 'add', '--', ...paths);
  git(root, 'commit', '--quiet', '-m', 'Fixture change');
  return git(root, 'rev-parse', 'HEAD');
}

test('every application module and HTML entry contributes its own build reason, independently of test ownership', async () => {
  const files = git(repository, 'ls-files', '-z', '--', 'src', 'tools', 'index.html')
    .split('\0').filter(path => /\.(?:ts|css|html)$/.test(path));
  assert.ok(files.includes('src/tools/XRColorProbe.ts') && files.includes('tools/xr-color-probe.html'));
  const plan = await planAffected({ root: repository, changedPaths: files });
  assert.deepEqual(plan.blockingReasons, []);
  assert.deepEqual(plan.fallbackReasons, ['Shared build, dependency or CI configuration changed: index.html']);
  const build = new Set(plan.selected.find(g => g.id === 'build').reasons);
  for (const path of files) if (path !== 'index.html') assert.ok(build.has(`Application source: ${path}`), path);
});

test('a new browser-only TS dependency cannot pass push CI with a type error', async t => {
  const path = 'src/tools/newProbe.ts';
  const root = await fixture(t, {
    [path]: 'const n: number = 1;',
    'scripts/monitor-browser.test.mjs': "import '../src/tools/newProbe.ts';",
  });
  await put(root, 'package.json', JSON.stringify({ scripts: { build: 'tsc --noEmit src/tools/newProbe.ts' } }));
  await symlink(join(repository, 'node_modules'), join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = commit(root, ['package.json']);
  await put(root, path, "const n: number = 'invalid';");
  const after = commit(root, [path]);
  const event = join(root, 'push.json');
  await writeFile(event, JSON.stringify({ before, after }));
  const { exitCode, report } = await checkAffected({ ci: true }, { root, print() {}, environment: {
    GITHUB_EVENT_NAME: 'push', GITHUB_EVENT_PATH: event, GITHUB_SHA: after, npm_execpath: process.env.npm_execpath,
  } });
  assert.deepEqual(report.plan.fallbackReasons, []);
  assert.deepEqual(selected(report.plan), ['build']);
  assert.deepEqual(browser(report.plan), ['monitor-browser']);
  assert.equal(exitCode, 1);
  assert.match(await readFile(join(root, 'artifacts/ci/build.log'), 'utf8'), /TS2322/);
});

test('PCVR launcher source selects build and its focused gate without unrelated worlds or package changes', async t => {
  const launcher = 'scripts/pcvr-chrome.mjs', cases = 'scripts/pcvr-chrome.test.mjs';
  const root = await fixture(t, {
    [launcher]: 'export const launch = () => {};',
    'scripts/pcvr-start.mjs': "export { launch } from './pcvr-chrome.mjs';",
    [cases]: "import { launch } from './pcvr-chrome.mjs'; import './pcvr-start.mjs'; launch();",
    'scripts/coast-controls.test.mjs': "import '../src/coast/CoastControls.ts';",
    'src/coast/CoastControls.ts': 'export const controls = 1;',
  });
  for (const path of [launcher, 'scripts/pcvr-start.mjs']) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, []);
    assert.deepEqual(plan.blockingReasons, []);
    assert.deepEqual(selected(plan), ['build', 'pcvr']);
    assert.deepEqual(browser(plan), []);
  }
  const testOnly = await planAffected({ root, changedPaths: [cases] });
  assert.deepEqual(testOnly.fallbackReasons, []);
  assert.deepEqual(selected(testOnly), ['pcvr']);
});

test('production PCVR launcher import graph retains only its focused CPU gate', async () => {
  for (const path of ['scripts/pcvr-chrome.mjs', 'scripts/pcvr-start.mjs']) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, []);
    assert.deepEqual(plan.blockingReasons, []);
    assert.deepEqual(selected(plan), ['build', 'pcvr']);
    assert.deepEqual(browser(plan), []);
  }
});

// These repository cases exercise the actual production import/readFile graph, including
// generated audio that is consumed without a JS import. They do not copy the planner roster.
test('sidereal simulation and the angular sky asset select the new world checks', async () => {
  for (const path of ['src/coast/world/sidereal/siderealFlow.ts', 'public/sidereal-materials/vortex.png']) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.ok(selected(plan).includes('sidereal'));
    assert.deepEqual(browser(plan), ['sidereal-browser']);
  }
});

test('Kasumi waterside graphics and audio run the canal checks without other scene suites', async () => {
  for (const path of ['src/coast/world/kasumi/canal.ts', 'src/coast/world/kasumi/kasumiAudio.ts']) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.ok(selected(plan).includes('kasumi'));
    assert.deepEqual(browser(plan), ['kasumi-browser']);
  }
});

test('offline koto synthesis and production tools do not acquire world or browser suites', async () => {
  for (const path of ['src/coast/world/lake/kotoPhysicalModel.ts', 'scripts/prepare-koto-performance.mjs', 'scripts/koto-analysis.mjs']) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, []);
    assert.ok(selected(plan).includes('koto'));
    assert.ok(!selected(plan).some(id => ['coast', 'monitor', 'cinema', 'atrium', 'residence', 'lake'].includes(id)), path);
    assert.deepEqual(browser(plan), [], path);
    assert.ok(!selected(plan).includes('harness'), 'ordinary source edits do not alter link targets');
  }
});

test('distributed audio reaches the loader and audition consumers; samples retain provenance checks', async () => {
  const output = await planAffected({ root: repository, changedPaths: ['public/sound/reeds.flac'] });
  assert.deepEqual(output.fallbackReasons, []);
  assert.ok(selected(output).includes('koto') && selected(output).includes('audio-samples'));
  assert.deepEqual(browser(output), ['lake-browser', 'koto-browser', 'xr-ui-browser']);
  assert.ok(!selected(output).includes('coast'));
  const sample = await planAffected({ root: repository, changedPaths: ['public/lake-audio/samples/bank.json'] });
  assert.ok(selected(sample).includes('koto') && selected(sample).includes('audio-samples'));
  assert.deepEqual(browser(sample), []);
  const metadata = await planAffected({ root: repository, changedPaths: ['assets/lake-audio/production.json'] });
  assert.ok(selected(metadata).includes('koto'));
  assert.deepEqual(browser(metadata), []);
});

test('documentation and binary references run the harness without compilation or world tests', async () => {
  const plan = await planAffected({ root: repository, changedPaths: ['docs/verification.md', 'docs/reference/scene.png', 'public/lake-audio/ATTRIBUTION.md'] });
  assert.deepEqual(selected(plan), ['harness']);
  assert.deepEqual(browser(plan), []);
  assert.ok(plan.skipped.every(gate => gate.reasons.length > 0));
});

const drawingPaths = ['scripts/draw-cinema-speaker-mounts.mjs', 'scripts/revise-residence-drawings.py',
  'docs/residence/source/residence-70f-revisions.json', 'scripts/draw-cinema-ventilation.mjs',
  'scripts/draw-atrium-cafe.mjs'];
const noticePaths = ['scripts/prepare-cinema-code-licenses.mjs', 'public/licenses/ATTRIBUTION.md',
  'public/licenses/three-0.184.0-LICENSE.txt', 'public/licenses/three-0.184.0.json'];
const toolingFiles = Object.fromEntries([...drawingPaths, ...noticePaths].map(path => [path, '']));

test('each offline drawing generator and revision input selects only the document harness', async t => {
  const root = await fixture(t, toolingFiles);
  for (const path of drawingPaths) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(selected(plan), ['harness'], path);
    assert.deepEqual(browser(plan), [], path);
    assert.ok(plan.selected[0].reasons.some(reason => reason.includes(path)), path);
  }
});

test('standalone capture tooling selects only its declared scene browser consumers with reasons', async t => {
  const cases = [
    ['scripts/atrium-cafe-views.mjs', ['atrium-browser']],
    ['scripts/vr-reflection-probe.mjs', ['coast-browser']],
    ['scripts/vr-reflection-performance.mjs', ['coast-browser', 'residence-browser']],
    ['scripts/vr-world-reflection-probe.mjs', ['coast-browser', 'residence-browser', 'atrium-browser', 'lake-browser']],
    ['scripts/xr-light-parity.browser.test.mjs', ['coast-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-light-parity-performance.mjs', ['residence-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-frame-probe.mjs', ['coast-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-motion-profile.mjs', ['residence-browser', 'cinema-browser', 'atrium-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-state-profile.mjs', ['residence-browser', 'cinema-browser', 'atrium-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-cinema-shared-light.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-cinema-output-invariants.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-shared-media.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-session-entry.mjs', ['coast-browser', 'monitor-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-visual-anchor-trace.mjs', ['xr-ui-browser']],
  ];
  for (const [path, expected] of cases) {
    const root = await fixture(t, { [path]: '' });
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(plan.blockingReasons, [], path);
    assert.deepEqual(selected(plan), [], path);
    assert.deepEqual(browser(plan), expected, path);
    for (const id of expected) assert.ok(plan.browser.find(gate => gate.id === id).reasons
      .includes(`Browser scene evidence tooling: ${path}`));
  }
});

test('declared capture tooling retains additional test and browser consumers', async t => {
  const cases = [
    ['scripts/atrium-cafe-views.mjs', ['atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/vr-reflection-probe.mjs', ['coast-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/vr-reflection-performance.mjs', ['coast-browser', 'residence-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/vr-world-reflection-probe.mjs', ['coast-browser', 'residence-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-light-parity.browser.test.mjs', ['coast-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
    ['scripts/xr-light-parity-performance.mjs', ['residence-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
  ];
  for (const [path, expected] of cases) {
    const root = await fixture(t, {
      [path]: '',
      'scripts/coast-controls.test.mjs': `import './${path.slice('scripts/'.length)}';`,
      'src/coast/world/lake/LakeWorld.ts': `import '../../../../${path}';`,
    });
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(selected(plan), ['coast'], path);
    assert.deepEqual(browser(plan), expected, path);
  }
});

test('unclassified reflection probe and shared source variants retain the full safety fallback', async t => {
  for (const path of ['scripts/vr-reflection-probe-v2.mjs', 'scripts/vr-world-reflection-probe-extra.mjs', 'scripts/vr-reflection-performance-extra.mjs', 'scripts/xr-light-parity-performance-extra.mjs', 'scripts/xr-visual-motion-profile-extra.mjs', 'src/coast/world/PlanarReflectionPassExtra.ts']) {
    const root = await fixture(t, { [path]: '' });
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [`Unclassified input: ${path}`]);
    assert.equal(plan.skipped.length, 0);
    assert.ok(plan.browser.every(gate => gate.selected));
  }
});

test('manual Light capture registration does not admit unknown test variants or weaken automated roots', async t => {
  const manual = 'scripts/xr-light-parity.browser.test.mjs';
  const unknown = 'scripts/xr-light-parity-extra.browser.test.mjs';
  const root = await fixture(t, { [manual]: '', [unknown]: '' });
  // Inventory checks must still reject an unknown test even on a documentation-only change.
  const plan = await planAffected({ root, changedPaths: ['docs/guide.md'] });
  assert.ok(plan.blockingReasons.includes(`Unclassified test: ${unknown}`));
  assert.ok(!plan.blockingReasons.some(reason => reason.includes(manual)));
  assert.equal(plan.selectionMode, 'fallback'); assert.ok(plan.browser.every(gate => gate.selected));
  const proposed = await planAffected({ root, changedPaths: [unknown] });
  assert.ok(proposed.blockingReasons.includes(`Unclassified test: ${unknown}`));
  assert.ok(proposed.fallbackReasons.includes(`Unclassified input: ${unknown}`));
  const mismatch = await fixture(t, { [manual]: '', 'package.json': JSON.stringify({ scripts: {
    'test:coast:unit': 'node --test scripts/coast-controls.test.mjs',
  } }) });
  const roster = await planAffected({ root: mismatch, changedPaths: [manual] });
  assert.ok(roster.blockingReasons.includes('Test roster differs from package script: test:coast:unit'));
  const missing = await fixture(t, { [manual]: '', 'package.json': JSON.stringify({ name: 'lumen-pilgrimage', scripts: {} }) });
  const absent = await planAffected({ root: missing, changedPaths: ['docs/guide.md'] });
  assert.ok(absent.blockingReasons.includes('Required test root is missing: scripts/coast-controls.test.mjs'));
  assert.ok(!absent.blockingReasons.some(reason => reason.includes(manual)));
});

test('renaming either manual Light measurement to an unknown path requires classification', async t => {
  for (const [oldPath, newPath] of [
    ['scripts/xr-light-parity.browser.test.mjs', 'scripts/xr-light-parity-extra.browser.test.mjs'],
    ['scripts/xr-light-parity-performance.mjs', 'scripts/xr-light-parity-performance-extra.mjs'],
  ]) {
    const root = await fixture(t, { [oldPath]: '' });
    const base = git(root, 'rev-parse', 'HEAD');
    await rename(join(root, oldPath), join(root, newPath));
    const head = commit(root, [oldPath, newPath]);
    const plan = await planAffected({ root, base, head, diffMode: 'direct' });
    assert.deepEqual(plan.changedPaths, [oldPath, newPath].sort());
    assert.deepEqual(plan.removedPaths, [oldPath]);
    assert.ok(plan.fallbackReasons.includes(`Unclassified input: ${newPath}`));
    assert.ok(plan.browser.every(gate => gate.selected));
    if (newPath.endsWith('.test.mjs')) assert.ok(plan.blockingReasons.includes(`Unclassified test: ${newPath}`));
    else assert.deepEqual(plan.blockingReasons, []);
  }
});

test('imported case modules and their transitive sources remain suite inputs', async t => {
  const cases = 'scripts/atrium-cafe-cases.mjs';
  const source = 'src/coast/world/atrium/atriumCafePlan.ts';
  const root = await fixture(t, {
    'scripts/atrium-navigation.test.mjs': `import './atrium-cafe-cases.mjs';`,
    [cases]: `import { readFile } from 'node:fs/promises'; await readFile(new URL('../${source}', import.meta.url));`,
    [source]: 'export const width = 10.1;',
  });
  for (const [path, expected] of [[cases, ['atrium']], [source, ['build', 'atrium']]]) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(plan.blockingReasons, [], path);
    assert.deepEqual(selected(plan), expected, path);
    assert.deepEqual(browser(plan), [], path);
  }
  await put(root, 'scripts/atrium-navigation.test.mjs', '');
  const orphan = await planAffected({ root, changedPaths: [cases] });
  assert.deepEqual(orphan.fallbackReasons, [`Unclassified input: ${cases}`]);
  assert.equal(orphan.skipped.length, 0);
  assert.ok(orphan.browser.every(gate => gate.selected));
});

test('each distributed software notice and its generator selects packaging and document checks', async t => {
  const root = await fixture(t, toolingFiles);
  for (const path of noticePaths) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(selected(plan), ['build', 'harness'], path);
    assert.deepEqual(browser(plan), [], path);
    assert.ok(plan.selected.every(gate => gate.reasons.some(reason => reason.includes(path))), path);
  }
});

test('unregistered sibling generators, revision JSON and notice versions retain full fallback', async t => {
  const root = await fixture(t);
  for (const path of ['scripts/draw-cinema-other.mjs', 'scripts/revise-other-drawings.py',
    'scripts/prepare-other-code-licenses.mjs', 'docs/residence/source/other-revisions.json',
    'docs/cinema/other-revisions.json', 'public/licenses/other-LICENSE.txt',
    'public/licenses/three-0.185.0-LICENSE.txt', 'public/licenses/three-0.185.0.json',
    'scripts/draw-atrium-cafe-v2.mjs', 'scripts/atrium-cafe-views-v2.mjs']) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.equal(plan.selectionMode, 'fallback', path);
    assert.ok(plan.fallbackReasons.includes(`Unclassified input: ${path}`), path);
    assert.equal(plan.skipped.length, 0, path);
    assert.ok(plan.browser.every(gate => gate.selected), path);
  }
});

test('declared tooling inputs retain real test readFile and URL consumers', async t => {
  const root = await fixture(t, { ...toolingFiles, 'scripts/coast-controls.test.mjs': '' });
  for (const path of [...drawingPaths, ...noticePaths]) {
    await put(root, 'scripts/coast-controls.test.mjs',
      `import { readFile } from 'node:fs/promises'; await readFile(new URL('../${path}', import.meta.url));`);
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(selected(plan), [...(noticePaths.includes(path) ? ['build'] : []), 'harness', 'coast'], path);
    assert.deepEqual(browser(plan), [], path);
  }
});

test('declared drawing and notice inputs cannot hide runtime imports or public URL consumers', async t => {
  const scene = 'src/coast/world/lake/LakeWorld.ts';
  const root = await fixture(t, { ...toolingFiles, [scene]: '' });
  for (const path of [...drawingPaths.filter(path => !path.endsWith('.py')), ...noticePaths]) {
    const source = path.startsWith('public/')
      ? `export const url = '/${path.slice('public/'.length)}';`
      : `import '../../../../${path}';`;
    await put(root, scene, source);
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(selected(plan), [...(noticePaths.includes(path) ? ['build'] : []), 'harness'], path);
    assert.deepEqual(browser(plan), ['lake-browser', 'xr-ui-browser'], path);
  }
});

test('deleted declared tooling inputs preserve their gates and repository link validation', async t => {
  const root = await fixture(t, toolingFiles);
  const base = git(root, 'rev-parse', 'HEAD');
  for (const path of Object.keys(toolingFiles)) await rm(join(root, path));
  const head = commit(root, Object.keys(toolingFiles));
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.removedPaths, Object.keys(toolingFiles).sort());
  assert.deepEqual(selected(plan), ['build', 'harness']);
  assert.deepEqual(browser(plan), []);
});

test('renaming a declared generator, revision or license to an unknown path requires review', async t => {
  for (const [oldPath, newPath] of [
    [drawingPaths[0], 'scripts/draw-cinema-speaker-mounts-v2.mjs'],
    [drawingPaths[2], 'docs/residence/source/residence-70f-revisions-v2.json'],
    [noticePaths[2], 'public/licenses/three-0.185.0-LICENSE.txt'],
  ]) {
    const root = await fixture(t, { [oldPath]: '{}\n' });
    const base = git(root, 'rev-parse', 'HEAD');
    await rename(join(root, oldPath), join(root, newPath));
    const head = commit(root, [oldPath, newPath]);
    const plan = await planAffected({ root, base, head, diffMode: 'direct' });
    assert.deepEqual(plan.changedPaths, [oldPath, newPath].sort());
    assert.deepEqual(plan.removedPaths, [oldPath]);
    assert.deepEqual(plan.fallbackReasons, [`Unclassified input: ${newPath}`]);
    assert.ok(plan.browser.every(gate => gate.selected));
  }
});

test('deleted software notice keeps its former runtime consumer after the reference is removed', async t => {
  const path = 'public/licenses/ATTRIBUTION.md', scene = 'src/coast/world/lake/LakeWorld.ts';
  const root = await fixture(t, { [path]: '# Notice', [scene]: "export const url = '/licenses/ATTRIBUTION.md';" });
  const base = git(root, 'rev-parse', 'HEAD');
  await rm(join(root, path));
  await put(root, scene, 'export const replacement = true;');
  const head = commit(root, [path, scene]);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(browser(plan), ['lake-browser', 'xr-ui-browser']);
  const reasons = plan.browser.find(gate => gate.id === 'lake-browser').reasons;
  assert.ok(reasons.includes(`Runtime or browser-test dependency: ${path}`));
});

test('new offline declarations preserve existing world and shared controls, terrain and app impact', async () => {
  for (const path of ['src/coast/world/cinema/cinemaLayout.ts', 'src/coast/CoastControls.ts',
    'src/coast/terrain.ts', 'src/coast/CoastApp.ts', 'src/coast/world/PlanarReflectionPass.ts']) {
    const original = await planAffected({ root: repository, changedPaths: [path] });
    const combined = await planAffected({ root: repository, changedPaths: [path, ...drawingPaths, ...noticePaths] });
    assert.deepEqual(original.fallbackReasons, [], path);
    assert.ok(selected(original).includes('build'), `Application source retains typecheck/build: ${path}`);
    assert.deepEqual(combined.fallbackReasons, [], path);
    assert.deepEqual(browser(combined), browser(original), path);
    assert.deepEqual(selected(combined).filter(id => id !== 'harness'), selected(original), path);
    assert.ok(selected(combined).includes('harness'));
    if (path.endsWith('cinemaLayout.ts')) assert.ok(selected(combined).includes('cinema'));
    else for (const id of ['coast', 'monitor', 'residence', 'cinema', 'atrium', 'lake']) {
      assert.ok(browser(combined).includes(`${id}-browser`), `${path} must retain ${id}`);
    }
  }
});

test('the sidereal score selects the browser suite exercising it, without requiring the coast journey', async () => {
  const path = 'public/sound/orbit.flac';
  const plan = await planAffected({ root: repository, changedPaths: [path] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(browser(plan), ['sidereal-browser']);
  const sidereal = await readFile(join(repository, 'scripts/sidereal-browser.test.mjs'), 'utf8');
  assert.ok(sidereal.includes('/sound/orbit.flac'));
  const local = await planAffected({ root: repository, changedPaths: ['src/coast/world/kasumi/canal.ts'] });
  assert.ok(!browser(local).includes('sidereal-browser'));
  const shared = await planAffected({ root: repository, changedPaths: ['scripts/exploration-browser-probes.mjs'] });
  assert.deepEqual(browser(shared), ['coast-browser', 'sidereal-browser']);
});

test('shared output and XR retain real application consumers', async () => {
  const output = await planAffected({ root: repository, changedPaths: ['src/coast/explorationOutput.ts'] });
  assert.deepEqual(output.fallbackReasons, []);
  assert.ok(selected(output).includes('coast') && selected(output).includes('residence') && selected(output).includes('monitor'));
  assert.ok(browser(output).includes('lake-browser') && browser(output).includes('cinema-browser') && browser(output).includes('koto-browser'));
  const xr = await planAffected({ root: repository, changedPaths: ['src/xr/ImmersiveSession.ts'] });
  assert.ok(selected(xr).includes('monitor'));
  assert.ok(browser(xr).includes('monitor-browser') && browser(xr).includes('coast-browser'));
});

test('audition-only UI and world-only changes have separate browser plans', async () => {
  const audition = await planAffected({ root: repository, changedPaths: ['src/dev/kotoAudition.css'] });
  assert.deepEqual(browser(audition), ['koto-browser']);
  assert.ok(selected(audition).includes('build'));
  assert.ok(!selected(audition).some(id => ['coast', 'monitor', 'cinema', 'atrium', 'residence', 'lake'].includes(id))); // Koto study tests inspect the audition source.
  const lake = await planAffected({ root: repository, changedPaths: ['src/coast/world/lake/lakeWildlifeFish.ts'] });
  assert.deepEqual(lake.fallbackReasons, []);
  assert.ok(browser(lake).includes('lake-browser'));
  assert.ok(!browser(lake).includes('coast-browser'));
});

test('cross-world browser suites retain the scenes and interactions their real tests exercise', async () => {
  const cases = [
    ['src/coast/world/residence/residenceAudio.ts', ['coast-browser', 'monitor-browser', 'residence-browser']],
    ['src/coast/world/residence/residenceLighting.ts', ['coast-browser', 'monitor-browser', 'residence-browser']],
    ['src/coast/world/residence/residenceNavigation.ts', ['coast-browser', 'monitor-browser', 'residence-browser']],
    ['src/coast/world/cinema/cinemaAmbience.ts', ['coast-browser', 'monitor-browser', 'cinema-browser']],
    ['src/coast/world/residence/residenceAppliances.ts', ['monitor-browser', 'residence-browser', 'xr-ui-browser']],
    ['src/coast/world/overlook/overlookAudio.ts', ['coast-browser', 'monitor-browser', 'residence-browser', 'lake-browser']],
    ['src/coast/world/coastSceneryAssets.ts', ['coast-browser', 'monitor-browser', 'residence-browser', 'cinema-browser']],
  ];
  for (const [path, expected] of cases) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    for (const consumer of expected) assert.ok(browser(plan).includes(consumer), `${path} must retain ${consumer}`);
    assert.ok(!browser(plan).includes('atrium-browser'), `${path} is not an atrium test consumer`);
    assert.ok(!browser(plan).includes('koto-browser'), `${path} is not an audition test consumer`);
  }
});

test('residence shader preparation selects its projection XR consumer without unrelated browsers', async () => {
  const shader = await planAffected({ root: repository,
    changedPaths: ['src/coast/world/residence/residenceShaderPreparation.ts'] });
  assert.deepEqual(shader.fallbackReasons, []);
  assert.deepEqual(browser(shader), ['monitor-browser', 'residence-browser']);
  const fish = await planAffected({ root: repository, changedPaths: ['src/coast/world/lake/lakeWildlifeFish.ts'] });
  assert.ok(browser(fish).includes('lake-browser'));
  assert.ok(!browser(fish).includes('monitor-browser'), 'A residence-only consumer does not acquire unrelated lake input');
});

test('literal dynamic imports and readFile/new URL dependencies propagate transitively', async t => {
  const root = await fixture(t, {
    'scripts/coast-controls.test.mjs': "const url = new URL('../src/coast/helper.ts', import.meta.url); await import(url.href);",
    'src/coast/helper.ts': "export { value } from './world/lake/kotoPhysicalModel';",
    'src/coast/world/lake/kotoPhysicalModel.ts': 'export const value = 1;',
    'scripts/monitor-audio.test.mjs': "import { readFile } from 'node:fs/promises'; await readFile(new URL('../src/coast/world/lake/kotoPhysicalModel.ts', import.meta.url));",
  });
  const plan = await planAffected({ root, changedPaths: ['src/coast/world/lake/kotoPhysicalModel.ts'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(selected(plan), ['build', 'coast', 'monitor', 'koto']);
});

test('old and new import graphs both protect a deleted dependency', async t => {
  const root = await fixture(t, {
    'scripts/coast-controls.test.mjs': "import '../src/coast/world/lake/kotoPhysicalModel.ts';",
    'src/coast/world/lake/kotoPhysicalModel.ts': 'export const value = 1;',
  });
  const base = git(root, 'rev-parse', 'HEAD');
  await put(root, 'scripts/coast-controls.test.mjs', 'export const replacement = 1;');
  await rm(join(root, 'src/coast/world/lake/kotoPhysicalModel.ts'));
  const head = commit(root, ['scripts/coast-controls.test.mjs', 'src/coast/world/lake/kotoPhysicalModel.ts']);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.ok(selected(plan).includes('coast') && selected(plan).includes('koto'));
  assert.ok(plan.changedPaths.includes('src/coast/world/lake/kotoPhysicalModel.ts'));
});

test('deleted non-imported runtime assets retain old browser consumers', async t => {
  const root = await fixture(t, {
    'src/coast/world/lake/LakeWorld.ts': "import './lakeKotoAsset';",
    'src/coast/world/lake/lakeKotoAsset.ts': "export const asset = 'lake-audio/koto-performance.wav';",
    'public/lake-audio/koto-performance.wav': 'fixture wave',
  });
  const base = git(root, 'rev-parse', 'HEAD');
  await rm(join(root, 'public/lake-audio/koto-performance.wav'));
  const head = commit(root, ['public/lake-audio/koto-performance.wav']);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.ok(browser(plan).includes('lake-browser'));
});

test('audio ledger usage and generator declarations select correspondence checks', async t => {
  const root = await fixture(t, {
    'src/coast/world/lake/lakeAudio.ts': 'export const value = 1;',
    'assets/lake-audio/sample-manifest.json': JSON.stringify({ managedAudioDirectories: ['public/cinema-audio'],
      sources: [{ usage: [{ path: 'src/coast/world/lake/lakeAudio.ts' }] }],
      generatedAssets: [{ path: 'public/cinema-audio/generated.wav', generator: 'scripts/prepare-cinema-hrtf.py' }] }),
  });
  for (const path of ['src/coast/world/lake/lakeAudio.ts', 'scripts/prepare-cinema-hrtf.py', 'public/cinema-audio/new.wav']) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, []);
    assert.ok(selected(plan).includes('audio-samples'), path);
  }
});

async function expectRenameOwners(t, oldPath, newPath) {
  const root = await fixture(t, { [oldPath]: 'export const unchanged = 123456789;' });
  const base = git(root, 'rev-parse', 'HEAD');
  await mkdir(dirname(join(root, newPath)), { recursive: true });
  await rename(join(root, oldPath), join(root, newPath));
  const head = commit(root, [oldPath, newPath]);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.changedPaths, [newPath, oldPath].sort());
  assert.ok(selected(plan).includes('koto') && selected(plan).includes('cinema'));
}

test('Git rename records retain both owners with whitespace and Unicode paths on every platform', async t => {
  await expectRenameOwners(t, 'src/coast/world/lake/koto 名前 old.ts', 'src/coast/world/cinema/ renamed 名前 new.ts');
});

test('Git rename records retain both owners with newline filenames', {
  skip: process.platform === 'win32' ? 'Windows filenames cannot contain newline characters; the real-filesystem case runs on POSIX' : false,
}, async t => {
  await expectRenameOwners(t, 'src/coast/world/lake/koto 名前\nold.ts', 'src/coast/world/cinema/ renamed 名前\nnew.ts');
});

test('source rename selects the link harness while its referring markdown stays unchanged', async t => {
  const oldPath = 'src/coast/world/lake/kotoPhysicalModel.ts';
  const newPath = 'src/coast/world/lake/kotoPhysicalModelV2.ts';
  const root = await fixture(t, { [oldPath]: 'export const value = 1;',
    'docs/research.md': `[physical model](../${oldPath})` });
  const base = git(root, 'rev-parse', 'HEAD');
  await rename(join(root, oldPath), join(root, newPath));
  const head = commit(root, [oldPath, newPath]);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.ok(!plan.changedPaths.includes('docs/research.md'));
  assert.deepEqual(plan.removedPaths, [oldPath]);
  assert.ok(selected(plan).includes('harness'));
  const explicit = await planAffected({ root, changedPaths: [{ oldPath, newPath }] });
  assert.ok(selected(explicit).includes('harness'));
  assert.deepEqual(explicit.removedPaths, [oldPath]);
});

test('unstaged, staged and explicit deleted link targets retain the harness despite ls-files entries', async t => {
  for (const path of ['src/coast/world/lake/kotoPhysicalModel.ts', 'public/lake-materials/leaf.webp']) {
    const root = await fixture(t, { [path]: 'export const value = 1;', 'docs/reference.md': `[input](../${path})` });
    git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
    await rm(join(root, path));
    const unstaged = await planAffected({ root });
    assert.deepEqual(unstaged.fallbackReasons, []);
    assert.ok(selected(unstaged).includes('harness'));
    assert.deepEqual(unstaged.removedPaths, [path]);
    const explicit = await planAffected({ root, changedPaths: [path] });
    assert.ok(selected(explicit).includes('harness'));
    git(root, 'add', '--', path);
    const staged = await planAffected({ root });
    assert.ok(selected(staged).includes('harness'));
    assert.deepEqual(staged.removedPaths, [path]);
    const status = await planAffected({ root, changedPaths: [{ path, status: 'deleted' }] });
    assert.ok(selected(status).includes('harness'));
    assert.ok(!staged.changedPaths.includes('docs/reference.md'));
  }
});

test('leading dashes and shell-looking filenames are data, never shell commands', async t => {
  const path = '-$(touch SHOULD_NOT_EXIST) 日本語.md';
  const root = await fixture(t);
  const base = git(root, 'rev-parse', 'HEAD');
  await put(root, path, '# Safe fixture');
  const head = commit(root, [path]);
  const plan = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.deepEqual(plan.changedPaths, [path]);
  assert.deepEqual(selected(plan), ['harness']);
  await assert.rejects(readFile(join(root, 'SHOULD_NOT_EXIST')));
});

test('default local comparison uses origin/main plus staged, unstaged and untracked changes', async t => {
  const root = await fixture(t, { 'docs/guide.md': '# Start' });
  git(root, 'update-ref', 'refs/remotes/origin/main', 'HEAD');
  await put(root, 'docs/guide.md', '# Changed');
  await put(root, 'src/coast/world/lake/kotoPhysicalModel.ts', 'export const note = 1;');
  git(root, 'add', '--', 'src/coast/world/lake/kotoPhysicalModel.ts');
  await put(root, 'docs/new note.md', '# Untracked');
  await symlink(repository, join(root, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  const plan = await planAffected({ root });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.changedPaths, ['docs/guide.md', 'docs/new note.md', 'src/coast/world/lake/kotoPhysicalModel.ts']);
  assert.deepEqual(selected(plan), ['build', 'harness', 'koto']);
});

test('world implementations depend on scene contracts without reaching the app dispatcher', async () => {
  const water = await planAffected({ changedPaths: ['src/coast/world/kasumi/canal.ts'] });
  assert.deepEqual(water.blockingReasons, []);
  assert.deepEqual(water.fallbackReasons, []);
  assert.ok(selected(water).includes('kasumi'));
  assert.ok(!selected(water).some(id => ['residence', 'cinema'].includes(id)));
  assert.deepEqual(browser(water), ['kasumi-browser']);
  const shared = await planAffected({ changedPaths: ['src/coast/ExplorationScene.ts'] });
  for (const id of ['build', 'coast', 'residence', 'cinema']) assert.ok(selected(shared).includes(id), id);
  const real = await planAffected({ changedPaths: ['src/coast/world/overlook/overlookModel.ts'] });
  assert.ok(selected(real).includes('residence'));
  assert.ok(browser(real).includes('residence-browser'));
});

test('new type-only app references block validation but removed edges still explain old consumers', async t => {
  const scene = 'src/coast/world/residence/ResidenceWorld.ts';
  const app = 'src/coast/CoastApp.ts';
  const root = await fixture(t, {
    [scene]: "import type { ExplorationScene } from '../../CoastApp';",
    [app]: "export type ExplorationScene = {};",
    'scripts/residence-navigation.test.mjs': "import '../src/coast/world/residence/ResidenceWorld';",
  });
  const base = git(root, 'rev-parse', 'HEAD');
  for (const reference of ["import type { ExplorationScene } from '../../CoastApp';", "type Scene = import('../../CoastApp').ExplorationScene;"]) {
    await put(root, scene, reference);
    const plan = await planAffected({ root, changedPaths: [scene] });
    assert.ok(plan.blockingReasons.some(reason => reason.includes(scene)));
  }
  await put(root, scene, 'export {};');
  await put(root, app, 'export {};');
  const head = commit(root, [scene, app]);
  const fixed = await planAffected({ root, base, head });
  assert.deepEqual(fixed.blockingReasons, []);
  const trace = fixed.selected.find(g => g.id === 'residence').traces.find(item => item.input === app);
  assert.deepEqual(trace.edges.at(-1), { kind: 'type', snapshot: 'previous', to: app });
});

test('selection traces distinguish declarations, runtime, type and cycle-safe shortest paths', async t => {
  const input = 'src/coast/world/kasumi/canal.ts';
  const root = await fixture(t, {
    [input]: 'export interface Canal {}',
    'scripts/residence-control-catalog.test.mjs': "import './loop.mjs'; import('./link.mjs');",
    'scripts/residence-browser.test.mjs': "import './link.mjs';",
    'scripts/loop.mjs': "import './link.mjs';",
    'scripts/link.mjs': "import './loop.mjs'; import type { Canal } from '../src/coast/world/kasumi/canal';",
  });
  const plan = await planAffected({ root, changedPaths: [input] });
  assert.deepEqual(plan.fallbackReasons, []);
  const trace = id => plan.selected.find(gate => gate.id === id).traces;
  assert.equal(trace('build')[0].kind, 'declared');
  assert.equal(trace('kasumi')[0].input, input);
  assert.deepEqual(trace('residence'), [{ input, kind: 'dependency', root: 'scripts/residence-control-catalog.test.mjs',
    edges: [{ kind: 'dynamic', snapshot: 'current', to: 'scripts/link.mjs' },
      { kind: 'type', snapshot: 'current', to: input }] }]);
  assert.ok(!browser(plan).includes('residence-browser'));
  assert.match(formatSummary({ plan, results: [], planOnly: true }), /dynamic .*link\.mjs .*type .*canal\.ts/);
});

test('a former runtime edge still explains browser selection after a type-only rewrite', async t => {
  const path = 'scripts/residence-browser.test.mjs';
  const input = 'src/coast/world/kasumi/canal.ts';
  const root = await fixture(t, { [path]: "import '../src/coast/world/kasumi/canal';", [input]: '' });
  const base = git(root, 'rev-parse', 'HEAD');
  await put(root, path, "import type { Canal } from '../src/coast/world/kasumi/canal';");
  await put(root, input, 'export interface Canal {}');
  const head = commit(root, [path, input]);
  const plan = await planAffected({ root, base, head });
  const gate = plan.browser.find(item => item.id === 'residence-browser');
  assert.deepEqual(gate.traces.find(item => item.input === input).edges,
    [{ kind: 'runtime', snapshot: 'previous', to: input }]);
  const current = await planAffected({ root, changedPaths: [input] });
  assert.ok(!browser(current).includes(gate.id));
  const unknown = await planAffected({ root, changedPaths: ['unknown.bin'] });
  assert.ok(unknown.fallbackReasons.length);
  assert.ok(unknown.selected.every(item => item.traces.length === 0));
});

test('merge-base PR scope excludes changes that exist only on the target branch', async t => {
  const root = await fixture(t, { 'docs/base.md': '# Base' });
  const branch = git(root, 'branch', '--show-current');
  git(root, 'checkout', '--quiet', '-b', 'feature');
  await put(root, 'src/coast/world/lake/kotoPhysicalModel.ts', 'export const note = 1;');
  const head = commit(root, ['src/coast/world/lake/kotoPhysicalModel.ts']);
  git(root, 'checkout', '--quiet', branch);
  await put(root, 'src/coast/world/cinema/cinemaLayout.ts', 'export const note = 1;');
  const base = commit(root, ['src/coast/world/cinema/cinemaLayout.ts']);
  git(root, 'checkout', '--quiet', 'feature');
  const pr = await planAffected({ root, base, head, diffMode: 'merge-base' });
  assert.deepEqual(pr.changedPaths, ['src/coast/world/lake/kotoPhysicalModel.ts']);
  const push = await planAffected({ root, base, head, diffMode: 'direct' });
  assert.ok(push.changedPaths.includes('src/coast/world/cinema/cinemaLayout.ts'));
  assert.ok(selected(push).includes('cinema'));
});

test('PR merge checkout keeps consumers added to the target after feature divergence', async t => {
  const root = await fixture(t, {
    'src/coast/world/lake/kotoPhysicalModel.ts': 'export const value = 1;',
    'scripts/coast-controls.test.mjs': 'export const original = 1;',
  });
  const target = git(root, 'branch', '--show-current');
  git(root, 'checkout', '--quiet', '-b', 'feature');
  await put(root, 'src/coast/world/lake/kotoPhysicalModel.ts', 'export const value = 2;');
  const head = commit(root, ['src/coast/world/lake/kotoPhysicalModel.ts']);
  git(root, 'checkout', '--quiet', target);
  await put(root, 'scripts/coast-controls.test.mjs', "import '../src/coast/world/lake/kotoPhysicalModel.ts';");
  const base = commit(root, ['scripts/coast-controls.test.mjs']);
  git(root, 'merge', '--quiet', '--no-edit', 'feature');
  const plan = await planAffected({ root, base, head, diffMode: 'merge-base' });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.changedPaths, ['src/coast/world/lake/kotoPhysicalModel.ts']);
  assert.notEqual(plan.executionHead, plan.head);
  assert.ok(selected(plan).includes('coast'), 'new merged consumer must be selected');
});

test('new known-world sources are owned; new worlds or unclassified tests force all gates', async t => {
  const root = await fixture(t);
  const owned = await planAffected({ root, changedPaths: ['src/coast/world/lake/newFish.ts'] });
  assert.deepEqual(selected(owned), ['build', 'lake']);
  for (const path of ['src/coast/world/new-world/main.ts', 'scripts/lake-new.test.mjs', 'tests/unregistered.spec.ts', 'src/unmapped.ts', 'scripts/new-validator.mjs']) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.equal(plan.selectionMode, 'fallback');
    assert.equal(plan.skipped.length, 0);
    assert.ok([...plan.fallbackReasons, ...plan.blockingReasons].some(reason => reason.includes(path)));
    assert.ok(plan.browser.every(gate => gate.selected));
    if (/\.(?:test|spec)\./.test(path)) assert.ok(plan.blockingReasons.some(reason => reason.includes(path)));
  }
});

test('validator changes select their own gate, and package/config/roster changes cannot silently skip tests', async t => {
  const validator = await planAffected({ root: repository, changedPaths: ['scripts/validate-audio-samples.mjs'] });
  assert.deepEqual(selected(validator), ['audio-samples']);
  const harness = await planAffected({ root: repository, changedPaths: ['scripts/validate-harness.test.mjs'] });
  assert.deepEqual(selected(harness), ['harness']);
  const root = await fixture(t, {
    'package.json': JSON.stringify({ scripts: { 'test:coast:unit': 'node --test scripts/coast-controls.test.mjs' } }),
  });
  const mismatch = await planAffected({ root, changedPaths: ['docs/guide.md'] });
  assert.ok(mismatch.blockingReasons.some(reason => reason.includes('roster')));
  for (const path of ['package-lock.json', 'vite.config.mjs', '.github/workflows/ci.yml', 'scripts/ci-impact.mjs']) {
    const plan = await planAffected({ root: repository, changedPaths: [path] });
    assert.equal(plan.skipped.length, 0);
    assert.ok(plan.fallbackReasons.length > 0);
  }
});

test('missing registered test roots block acceptance even when another change is documentation only', async t => {
  const root = await fixture(t, { 'package.json': JSON.stringify({ name: 'lumen-pilgrimage', scripts: {} }) });
  const plan = await planAffected({ root, changedPaths: ['docs/guide.md'] });
  assert.ok(plan.blockingReasons.some(reason => reason.includes('Required test root is missing')));
  assert.ok(plan.blockingReasons.some(reason => reason.includes('Required gate script is missing')));
  assert.equal(plan.selectionMode, 'fallback');
});

test('syntax failures and computed runtime imports cannot yield a selective success', async t => {
  for (const source of ['export const = ;', 'export const load = path => import(path);']) {
    const root = await fixture(t, { 'src/coast/world/lake/newFish.ts': source });
    const plan = await planAffected({ root, changedPaths: ['src/coast/world/lake/newFish.ts'] });
    assert.equal(plan.selectionMode, 'fallback');
    assert.equal(plan.skipped.length, 0);
    assert.ok(plan.fallbackReasons.length > 0);
  }
});

test('missing/zero history and caller-forced fallback never produce empty success', async t => {
  const root = await fixture(t);
  for (const base of ['0000000000000000000000000000000000000000', 'missing-history']) {
    const plan = await planAffected({ root, base, head: 'HEAD' });
    assert.equal(plan.selectionMode, 'fallback');
    assert.ok(selected(plan).includes('build') && selected(plan).includes('koto'));
    assert.equal(plan.skipped.length, 0);
  }
  const forced = await planAffected({ root, changedPaths: [], forceAllReasons: ['Unsupported CI event'] });
  assert.ok(forced.fallbackReasons.includes('Unsupported CI event'));
  assert.equal(forced.skipped.length, 0);
  const empty = await planAffected({ root, changedPaths: [] });
  assert.equal(empty.selectionMode, 'empty');
  assert.deepEqual(selected(empty), []);
});

test('object rename input and invalid escaping paths are handled explicitly', async t => {
  const root = await fixture(t);
  const renamed = await planAffected({ root, changedPaths: [{ oldPath: 'src/coast/world/lake/kotoOld.ts', newPath: 'src/coast/world/cinema/new.ts' }] });
  assert.ok(selected(renamed).includes('koto') && selected(renamed).includes('cinema'));
  const invalid = await planAffected({ root, changedPaths: ['../outside.ts'] });
  assert.equal(invalid.selectionMode, 'fallback');
  assert.equal(invalid.skipped.length, 0);
});


test('catalog checks run once before expensive work for all recorded inputs and standalone entry points', async () => {
  const { scripts } = JSON.parse(await readFile(join(repository, 'package.json')));
  for (const name of ['check', 'test:coast']) {
    assert.ok(scripts[name].startsWith('npm run validate:interaction-catalog && '));
    assert.equal(scripts[name].match(/validate:interaction-catalog/g).length, 1);
    assert.ok(scripts[name].includes('npm run test:coast:unit'));
  }
  assert.doesNotMatch(scripts['test:coast:unit'], /validate:interaction-catalog/);
  const { sourceInputs } = JSON.parse(await readFile(join(repository, 'docs/interaction-catalog.json')));
  const paths = sourceInputs.map(row => row.path).filter(path => !/^package/.test(path));
  const plan = await planAffected({ changedPaths: paths });
  assert.deepEqual(plan.fallbackReasons, []);
  const [catalog] = plan.selected;
  assert.equal(catalog.id, 'catalog');
  for (const path of paths) assert.ok(catalog.reasons.includes('Interaction catalog input: ' + path), path);
  assert.equal(plan.selected.filter(g => g.args.includes('validate:interaction-catalog')).length, 1);
  assert.ok(plan.selected.some(g => g.args.includes('test:coast:unit')));
});

test('interaction catalog repository-loader inputs reach the UI validation gate', async t => {
  const root = await fixture(t, {
    'src/coast/ui/FixtureDefinition.ts': 'export const definition = 1;\n',
    'scripts/exploration-catalog.mjs': "export async function collect(sources) { return sources.load('src/coast/ui/FixtureDefinition.ts'); }\n",
    'scripts/exploration-catalog.test.mjs': "import './exploration-catalog.mjs';\n",
  });
  const plan = await planAffected({ root, changedPaths: ['src/coast/ui/FixtureDefinition.ts'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.ok(selected(plan).includes('build'));
  assert.ok(selected(plan).includes('coast'), 'the current catalog check depends on its actual source definitions');
  assert.equal(selected(plan)[0], 'catalog');
  assert.ok(!selected(plan).includes('koto'));
  assert.deepEqual(browser(plan), []);
});

test('computed interaction catalog inputs require an explicit conservative fallback', async t => {
  const root = await fixture(t, {
    'scripts/exploration-catalog.mjs': 'export async function collect(sources, target) { return sources.load(target); }\n',
    'scripts/exploration-catalog.test.mjs': "import './exploration-catalog.mjs';\n",
  });
  const plan = await planAffected({ root, changedPaths: ['scripts/exploration-catalog.mjs'] });
  assert.ok(plan.fallbackReasons.some(reason => reason.includes('Interaction catalog input cannot be classified')));
});

test('current catalog edits select metadata validation and documentation checks', async t => {
  const root = await fixture(t, { 'docs/interaction-catalog.json': '{}\n' });
  const plan = await planAffected({ root, changedPaths: ['docs/interaction-catalog.json'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(selected(plan), ['catalog', 'harness', 'coast']);
  assert.deepEqual(browser(plan), []);
});

test('optional UI measurement tools select their browser evidence without unrelated worlds', async t => {
  const root = await fixture(t, { 'scripts/measure-exploration-ui.mjs': 'export const optional = true;\n' });
  const plan = await planAffected({ root, changedPaths: ['scripts/measure-exploration-ui.mjs'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(selected(plan), []);
  assert.deepEqual(browser(plan), ['coast-browser']);
});


test('XR interaction browser inputs retain their dedicated gate without unrelated scene suites', async t => {
  const root = await fixture(t, {
    'src/xr/ImmersiveProjection.ts': 'export const projection = 1;',
    'scripts/xr-interaction.browser.test.mjs': "import '../src/xr/ImmersiveProjection.ts';",
  });
  const plan = await planAffected({ root, changedPaths: ['src/xr/ImmersiveProjection.ts'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.blockingReasons, []);
  assert.deepEqual(browser(plan), ['xr-ui-browser']);
});

test('XR mirror test roots and source retain their existing CPU and browser gates', async t => {
  const mirror = 'src/xr/ImmersiveMirror.ts';
  const cpu = 'scripts/immersive-mirror.test.mjs';
  const output = 'scripts/xr-mirror.browser.test.mjs';
  const root = await fixture(t, {
    [mirror]: 'export const mirror = 1;',
    [cpu]: "import '../src/xr/ImmersiveMirror.ts';",
    [output]: "import '../src/xr/ImmersiveMirror.ts';",
  });
  for (const [path, unit, browserGates] of [
    [cpu, ['coast'], []], [output, [], ['xr-ui-browser']],
    [mirror, ['build', 'coast'], ['xr-ui-browser']],
  ]) {
    const plan = await planAffected({ root, changedPaths: [path] });
    assert.deepEqual(plan.fallbackReasons, [], path);
    assert.deepEqual(plan.blockingReasons, [], path);
    assert.deepEqual(selected(plan), unit, path);
    assert.deepEqual(browser(plan), browserGates, path);
  }
});

test('XR fixture inputs select their CPU and dedicated browser consumers', async t => {
  const root = await fixture(t, {
    'scripts/simulated-xr.mjs': 'export const fixture = 1;',
    'scripts/xr-fixture-input.test.mjs': "import './simulated-xr.mjs';",
    'scripts/xr-interaction.browser.test.mjs': "import './simulated-xr.mjs';",
  });
  const plan = await planAffected({ root, changedPaths: ['scripts/simulated-xr.mjs'] });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(plan.blockingReasons, []);
  assert.deepEqual(selected(plan), ['coast']);
  assert.deepEqual(browser(plan), ['xr-ui-browser']);
});

function controllerFiles() {
  return {
    'public/xr-controllers/manifest.json': JSON.stringify({ profiles: [{ profileId: 'generic-trigger',
      profilePath: 'profiles/generic-trigger/profile.json', layouts: {
      left: { assetPath: 'profiles/generic-trigger/left.glb' }, right: { assetPath: 'profiles/generic-trigger/right.glb' },
    } }] }),
    'public/xr-controllers/profiles/generic-trigger/left.glb': 'fixture GLB left',
    'public/xr-controllers/profiles/generic-trigger/right.glb': 'fixture GLB right',
    'public/xr-controllers/profiles/generic-trigger/profile.json': '{}',
    'src/xr/Controller.ts': "export const manifest = '/xr-controllers/manifest.json';",
    'scripts/coast-controls.test.mjs': "import '../src/xr/Controller.ts';",
    'scripts/xr-interaction.browser.test.mjs': "import '../src/xr/Controller.ts';",
    'scripts/lake-browser.test.mjs': 'export const unrelated = true;',
  };
}

test('XR controller manifest assets retain real consumers without unrelated worlds', async t => {
  const root = await fixture(t, controllerFiles());
  for (const name of ['left.glb', 'profile.json']) {
    const plan = await planAffected({ root, changedPaths: [`public/xr-controllers/profiles/generic-trigger/${name}`] });
    assert.deepEqual(plan.fallbackReasons, []);
    assert.deepEqual(plan.blockingReasons, []);
    assert.deepEqual(selected(plan), ['build', 'harness', 'coast']);
    assert.deepEqual(browser(plan), ['xr-ui-browser']);
  }
});

test('deleted XR controller profiles preserve old manifest consumers', async t => {
  const root = await fixture(t, controllerFiles()), base = git(root, 'rev-parse', 'HEAD');
  await put(root, 'public/xr-controllers/manifest.json', JSON.stringify({ profiles: [] }));
  await rm(join(root, 'public/xr-controllers/profiles/generic-trigger/left.glb'));
  const head = commit(root, ['public/xr-controllers/manifest.json', 'public/xr-controllers/profiles/generic-trigger/left.glb']);
  const plan = await planAffected({ root, base, head });
  assert.deepEqual(plan.fallbackReasons, []);
  assert.deepEqual(browser(plan), ['xr-ui-browser']);
  assert.ok(selected(plan).includes('coast'));
});

test('XR controller notices and intake tools select provenance checks without rendering unrelated scenes', async t => {
  const root = await fixture(t, {
    ...controllerFiles(), 'public/xr-controllers/ATTRIBUTION.md': '# Source notices\n',
    'scripts/prepare-xr-controller-assets.py': '# Offline reproduction tool\n',
  });
  const notice = await planAffected({ root, changedPaths: ['public/xr-controllers/ATTRIBUTION.md'] });
  assert.deepEqual(notice.fallbackReasons, []);
  assert.deepEqual(selected(notice), ['build', 'harness', 'coast']);
  assert.deepEqual(browser(notice), []);
  const generator = await planAffected({ root, changedPaths: ['scripts/prepare-xr-controller-assets.py'] });
  assert.deepEqual(generator.fallbackReasons, []);
  assert.deepEqual(selected(generator), ['harness', 'coast']);
  assert.deepEqual(browser(generator), []);
});

test('invalid XR controller manifest paths require conservative checks', async t => {
  for (const assetPath of ['../../outside.glb', '/outside.glb', 'profiles//left.glb']) {
    const root = await fixture(t, { ...controllerFiles(),
      'public/xr-controllers/manifest.json': JSON.stringify({ profiles: [{ profilePath: 'profiles/generic-trigger/profile.json',
        layouts: { left: { assetPath } } }] }),
    });
    const plan = await planAffected({ root, changedPaths: ['public/xr-controllers/manifest.json'] });
    assert.ok(plan.fallbackReasons.length > 0, assetPath);
    assert.equal(plan.selectionMode, 'fallback');
  }
});


test('catalog module imports retain transitive code without consuming unused scene audio', async t => {
  const root = await fixture(t, {
    'scripts/exploration-catalog.mjs': "export async function collect(sources) { return sources.load('src/coast/ui/FixtureDefinition.ts'); }",
    'scripts/exploration-catalog.test.mjs': "import './exploration-catalog.mjs';",
    'src/coast/ui/FixtureDefinition.ts': "import './FixtureDetail'; export const unusedAudio = '/lake-audio/koto-performance.wav';",
    'src/coast/ui/FixtureDetail.ts': 'export const detail = 1;',
    'public/lake-audio/koto-performance.wav': 'fixture',
  });
  const code = await planAffected({ root, changedPaths: ['src/coast/ui/FixtureDetail.ts'] });
  assert.deepEqual(code.fallbackReasons, []);
  assert.ok(selected(code).includes('coast'));
  const audio = await planAffected({ root, changedPaths: ['public/lake-audio/koto-performance.wav'] });
  assert.deepEqual(audio.fallbackReasons, []);
  assert.ok(selected(audio).includes('koto'));
  assert.ok(!selected(audio).includes('coast'));
});


test('constructor-free UI and controls method tests retain code and explicit assets without unused world audio', async t => {
  for (const testPath of ['scripts/exploration-ui.test.mjs', 'scripts/coast-controls.test.mjs']) {
    await t.test(testPath, async subtest => {
      const source = "import { CoastApp } from '../src/coast/CoastApp.ts'; const app = Object.create(CoastApp.prototype); app.inspect();";
      const root = await fixture(subtest, {
        [testPath]: source,
        'src/coast/CoastApp.ts': "import { value } from './ui/QualityFixture'; export class CoastApp { inspect() { return value; } }",
        'src/coast/ui/QualityFixture.ts': "export { value } from './QualityLeaf'; export const settings = new URL('./quality.json', import.meta.url);",
        'src/coast/ui/QualityLeaf.ts': "export const value = 1; export const unused = '/lake-audio/koto-performance.wav';",
        'src/coast/ui/quality.json': '{"quality":1}',
        'public/lake-audio/koto-performance.wav': 'fixture',
      });
      for (const path of ['src/coast/CoastApp.ts', 'src/coast/ui/QualityFixture.ts', 'src/coast/ui/QualityLeaf.ts', 'src/coast/ui/quality.json']) {
        const code = await planAffected({ root, changedPaths: [path] });
        assert.deepEqual(code.fallbackReasons, []);
        assert.ok(selected(code).includes('coast'), `Transitive source input remains required: ${path}`);
      }
      const audio = await planAffected({ root, changedPaths: ['public/lake-audio/koto-performance.wav'] });
      assert.deepEqual(audio.fallbackReasons, []);
      assert.ok(!selected(audio).includes('coast'), 'A constructor-free app import does not consume unused audio');
      assert.ok(selected(audio).includes('koto'));
      assert.ok(browser(audio).includes('coast-browser'), 'The normal browser asset consumer must remain');
      await put(root, testPath, source + " import { readFile } from 'node:fs/promises'; await readFile(new URL('../public/lake-audio/koto-performance.wav', import.meta.url));");
      const explicit = await planAffected({ root, changedPaths: ['public/lake-audio/koto-performance.wav'] });
      assert.deepEqual(explicit.fallbackReasons, []);
      assert.ok(selected(explicit).includes('coast'), 'An explicit asset read in the same test still requires its gate');
      assert.ok(browser(explicit).includes('coast-browser'));
    });
  }
});
