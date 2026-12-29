import { execFile, spawn } from 'node:child_process';
import { access, readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, extname, isAbsolute, posix, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import ts from 'typescript';
import { galleryAnimations } from './gallery-inputs.mjs';

const exec = promisify(execFile);
const defaultRoot = fileURLToPath(new URL('../', import.meta.url));
const codeExtension = /\.(?:[cm]?js|tsx?)$/;
const testExtension = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const worlds = ['coast', 'monitor', 'residence', 'cinema', 'atrium', 'lake', 'koto', 'sidereal', 'kasumi'];
const tests = {
  coast: ['coast-controls', 'planar-reflection', 'presentation-yield', 'cooperative-build', 'coast-surface-build', 'coast-vegetation-build', 'coast-scenery-assets', 'coast-world-build', 'coast-waterfall-build', 'coast-sky-ocean-build', 'coast-inari-build', 'scene-shader-preparation', 'scene-texture-preparation', 'coast-texture-lifetime', 'coast-terrain', 'coast-acoustics', 'exploration-route',
    'exploration-ui', 'exploration-sound-controller', 'sound-bank', 'coast-audio-lifecycle', 'immersive-ui', 'immersive-preferences', 'immersive-vignette', 'immersive-mirror', 'immersive-input-roles', 'immersive-menu-anchor', 'immersive-controller-model', 'xr-controller-assets', 'exploration-ui-measurement-inputs', 'exploration-ui-measurement-observer', 'exploration-catalog', 'xr-fixture-input', 'xr-handheld-measurement', 'xr-preferences-dom-measurement', 'xr-visual-state-profile', 'xr-visual-luminance-steps'],
  monitor: ['monitor-signaling', 'monitor-session', 'monitor-capture', 'monitor-pose', 'monitor-xr', 'monitor-audio', 'monitor-controller'],
  residence: ['residence-navigation', 'residence-audio', 'residence-street', 'residence-lighting', 'residence-appliances',
    'residence-acoustic-paths', 'residence-monitor-audio', 'residence-screen-occlusion', 'residence-control-catalog'],
  cinema: ['cinema-navigation', 'cinema-ventilation', 'cinema-lighting', 'cinema-audio', 'cinema-source', 'cinema-movie-output', 'cinema-screening-clock', 'cinema-routing', 'cinema-routing-packet', 'cinema-reflections-geometry', 'cinema-room-audio', 'cinema-operations'],
  atrium: ['atrium-navigation', 'atrium-audio', 'atrium-facility'],
  lake: ['lake-navigation', 'lake-audio', 'lake-geometry', 'lake-fish', 'lake-vegetation', 'lake-input-metadata'],
  sidereal: ['sidereal-navigation'],
  kasumi: ['kasumi-navigation'],
  koto: ['koto-analysis', 'koto-physical', 'koto-sample', 'koto-playback', 'koto-transport', 'koto-score', 'koto-production', 'koto-recorded-modal-study', 'koto-recording-performance-study', 'koto-excitation-color', 'koto-recorded-sustain-study'],
};
const browsers = {
  coast: ['coast-browser', 'desktop-presentation.browser', 'exploration-ui.browser', 'overlook-navigation.browser'], monitor: ['monitor-browser', 'scene-shader-preparation.browser', 'scene-texture-preparation.browser'],
  residence: ['residence-browser', 'residence-light-motion'],
  cinema: ['cinema-browser', 'cinema-audio', 'cinema-movie-video', 'cinema-screening.browser'],
  atrium: ['atrium-browser', 'atrium-facility-browser'],
  sidereal: ['sidereal-browser'],
  kasumi: ['kasumi-browser'],
  lake: ['lake-browser', 'lake-sky-browser'], koto: ['koto-audition-browser'],
};
const testPaths = names => names.map(name => `scripts/${name}.test.mjs`);
const gate = (id, script, roots = []) => ({ id, command: 'npm', args: ['run', script], roots });
const gates = [
  gate('catalog', 'validate:interaction-catalog', ['scripts/exploration-catalog.mjs']),
  // The PCVR launcher serves the production build rather than a development scene.
  gate('build', 'build', ['scripts/pcvr-chrome.mjs', 'scripts/pcvr-start.mjs']),
  gate('harness', 'validate:harness', ['scripts/validate-harness.test.mjs', 'scripts/validate-harness.mjs']),
  gate('audio-samples', 'validate:audio-samples', ['scripts/validate-audio-samples.test.mjs', 'scripts/validate-audio-samples.mjs']),
  gate('pcvr', 'test:pcvr', ['scripts/pcvr-chrome.test.mjs']),
  ...worlds.map(world => gate(world, ['coast', 'lake'].includes(world) ? `test:${world}:unit` : `test:${world}`, testPaths(tests[world]))),
  gate('ci-impact', 'test:ci-impact', ['scripts/ci-impact.test.mjs', 'scripts/check-affected.test.mjs', 'scripts/isolated-chromium.test.mjs', 'scripts/app-observation.mjs', 'scripts/ci-impact.mjs', 'scripts/check-affected.mjs', 'scripts/verification-handoff.mjs']),
];
// Browser suites also enter other scenes through actual fast travel, audio and XR tests.
// Keep those consumers explicit instead of treating the suite's name as its only world.
const coastSceneRoots = ['src/coast/CoastWorld.ts', 'src/coast/CoastAudio.ts'];
const overlookSceneRoot = 'src/coast/world/overlook/OverlookWorld.ts';
const residenceSceneRoot = 'src/coast/world/residence/ResidenceWorld.ts';
const cinemaSceneRoot = 'src/coast/world/cinema/CinemaWorld.ts';
const sceneRoots = {
  coast: [...coastSceneRoots, overlookSceneRoot, residenceSceneRoot, cinemaSceneRoot],
  monitor: ['src/monitor/monitorView.ts', 'src/monitor/monitorSender.ts', 'server/virtual-monitor-signaling.mjs',
    ...coastSceneRoots, overlookSceneRoot, residenceSceneRoot, cinemaSceneRoot,
    // The projection-XR shader preparation cases live in the monitor browser suite.
    'src/coast/world/residence/residenceShaderPreparation.ts',
    'src/coast/ResidenceControlPanel.ts', 'src/coast/residenceControlPanel.css', 'src/coast/world/cinema/CinemaPanel.ts'],
  residence: [residenceSceneRoot, ...coastSceneRoots, overlookSceneRoot, 'src/monitor/monitorView.ts'],
  cinema: [cinemaSceneRoot, ...coastSceneRoots], atrium: ['src/coast/world/atrium/AtriumWorld.ts'],
  lake: ['src/coast/world/lake/LakeWorld.ts', overlookSceneRoot],
  sidereal: ['src/coast/world/sidereal/SiderealWorld.ts', overlookSceneRoot],
  kasumi: ['src/coast/world/kasumi/KasumiWorld.ts', overlookSceneRoot],
  koto: ['src/dev/kotoAudition.ts', 'src/dev/kotoAudition.css', 'tools/koto-audition.html'],
};
const browserGates = [...worlds.map(world => gate(`${world}-browser`, `test:${world}:browser`, [
  ...testPaths(browsers[world]), ...sceneRoots[world],
  ...(world === 'koto' ? [] : ['index.html', 'src/main.ts', 'src/coast/CoastApp.ts']),
])), gate('xr-ui-browser', 'test:ui:xr:browser', [
  'scripts/xr-interaction.browser.test.mjs', 'scripts/xr-vignette.browser.test.mjs', 'scripts/xr-mirror.browser.test.mjs', 'index.html', 'src/main.ts', 'src/coast/CoastApp.ts',
  ...coastSceneRoots, residenceSceneRoot, cinemaSceneRoot,
  'src/coast/world/lake/LakeWorld.ts', 'src/coast/world/atrium/AtriumWorld.ts',
])];
export const gateIds = { standard: gates.map(g => g.id), browser: browserGates.map(g => g.id) };
export function browserExercises(id, script, entry) {
  const dedicated = browserGates.find(gate => gate.id === id + '-browser');
  return (dedicated ? [dedicated] : browserGates).some(gate => gate.args[1] === script && gate.roots.includes(entry));
}
const knownTests = new Set([...Object.values(tests), ...Object.values(browsers),
  ['xr-interaction.browser', 'xr-vignette.browser', 'xr-mirror.browser', 'validate-harness', 'validate-audio-samples', 'pcvr-chrome', 'ci-impact', 'check-affected', 'isolated-chromium']].flatMap(testPaths));
const sharedSources = new Set([
  'CoastApp.ts', 'DesktopPresentation.ts', 'CoastControls.ts', 'CoastSoundControls.ts', 'ExplorationSoundController.ts', 'CoastTravelPanel.ts', 'CoastXR.ts', 'DesktopGrab.ts',
  'WorldLightingControl.ts', 'WorldXRGrab.ts', 'SceneShaderPreparation.ts', 'SceneTexturePreparation.ts', 'coast.css', 'coastDestinations.ts', 'desktopGrabOcclusion.ts',
  'worldScore.ts', 'soundBank.ts', 'disposeSceneDrawables.ts', 'explorationOutput.ts', 'explorationRoute.ts', 'explorationSound.ts', 'floorGrabPosition.ts',
].map(name => `src/coast/${name}`));
sharedSources.add('src/coast/world/PlanarReflectionPass.ts');
// These orchestration modules dispatch to worlds. Their other-world branches are not consumers
// of the world currently under browser test. Cross-world imports inside a scene remain real edges.
const dispatchModules = new Set(['src/main.ts', 'src/coast/CoastApp.ts', 'src/coast/sceneLoaders.ts', 'src/coast/sceneStart.ts',
  'src/coast/worldProfiles.ts', 'src/coast/coastDestinations.ts', 'src/coast/explorationRoute.ts']);
const fullInputs = /^(?:package(?:-lock)?\.json|tsconfig[^/]*\.json|vite\.config\.[^/]+|index\.html|\.github\/workflows\/|scripts\/(?:ci-impact(?:\.test)?|check-affected|gallery-inputs)\.mjs$)/;
const docs = path => path === 'docs/interaction-catalog.json' || /\.(?:md|pdf|png|jpe?g|webp|svg)$/i.test(path)
  && /^(?:docs\/|plans\/|references\/|\.agents\/|\.github\/|README|AGENTS)/.test(path)
  || /(?:^|\/)ATTRIBUTION\.md$/.test(path) || /\.md$/.test(path);
// These tools and their non-imported inputs produce documentation, not runtime assets.
// Keep exact declarations so a new generator or revision format still requires review.
const galleryInputs = new Set(['docs/gallery/manifest.json', 'scripts/gallery-shots.json', ...galleryAnimations]);
const drawingInputs = new Set([
  'scripts/draw-cinema-speaker-mounts.mjs',
  'scripts/revise-residence-drawings.py',
  'docs/residence/source/residence-70f-revisions.json',
  'scripts/draw-cinema-ventilation.mjs',
  'scripts/draw-atrium-cafe.mjs',
]);
// Standalone capture tools exercise a built scene without being package test roots.
// Declare exact inputs; unknown capture tools still require classification.
const browserEvidenceInputs = new Map([
  ['scripts/atrium-cafe-views.mjs', 'atrium-browser'],
  ['scripts/vr-reflection-probe.mjs', 'coast-browser'],
  ['scripts/vr-reflection-performance.mjs', ['coast-browser', 'residence-browser']],
  ['scripts/vr-world-reflection-probe.mjs', ['coast-browser', 'lake-browser', 'atrium-browser', 'residence-browser']],
  // These manual measurements establish capture/measurement validity, not automatic
  // visual parity or frame-time acceptance. Their .test name does not make them gate roots.
  ['scripts/xr-light-parity.browser.test.mjs', ['coast-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
  ['scripts/xr-light-parity-performance.mjs', ['residence-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-frame-probe.mjs', ['coast-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-motion-profile.mjs', ['residence-browser', 'cinema-browser', 'atrium-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-cinema-shared-light.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-cinema-output-invariants.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-state-profile.mjs', ['residence-browser', 'cinema-browser', 'atrium-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-shared-media.mjs', ['monitor-browser', 'cinema-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-session-entry.mjs', ['coast-browser', 'monitor-browser', 'residence-browser', 'cinema-browser', 'atrium-browser', 'lake-browser', 'xr-ui-browser']],
  ['scripts/xr-visual-anchor-trace.mjs', 'xr-ui-browser'],
  ['scripts/xr-visual-luminance-steps.mjs', 'xr-ui-browser'],
  ['scripts/measure-exploration-ui.mjs', 'coast-browser'],
  ['scripts/exploration-ui-measurement/worker.mjs', 'coast-browser'],
  ['scripts/exploration-ui-measurement/observer.mjs', 'coast-browser'],
  ['scripts/exploration-ui-measurement/current-adapter.mjs', 'coast-browser'],
  ['scripts/exploration-ui-measurement/cases-baseline.json', 'coast-browser'],
]);
// Vite copies these notices from public/ into the build. The gates check packaging and
// document links; they do not establish license compliance or regeneration equality.
const softwareNoticeInputs = new Set([
  'scripts/prepare-cinema-code-licenses.mjs',
  'public/licenses/ATTRIBUTION.md',
  'public/licenses/three-0.184.0-LICENSE.txt',
  'public/licenses/three-0.184.0.json',
]);
const controllerManifestPath = 'public/xr-controllers/manifest.json';
const interactionCatalog = 'docs/interaction-catalog.json';
const controllerIntakeTool = 'scripts/prepare-xr-controller-assets.py';

// GLB paths are selected from a local manifest, not ordinary JS imports. Keep
// current and old declarations so removing a profile retains its old consumers.
function controllerAssetEdges(text, files) {
  const manifest = JSON.parse(text);
  if (!Array.isArray(manifest.profiles)) throw new Error('Controller profile declarations are missing');
  const edges = new Map();
  const addPath = (path, suffix) => {
    if (typeof path !== 'string' || path.startsWith('/') || path.includes('\\')
      || path.split('/').some(part => part === '..' || part === '' || part === '.') || !path.endsWith(suffix)) {
      throw new Error('Controller asset path cannot be classified');
    }
    const asset = `public/xr-controllers/${path}`;
    if (!files.has(asset)) throw new Error('Declared controller asset is missing');
    edges.set(asset, true);
  };
  for (const profile of manifest.profiles) {
    if (!profile || typeof profile !== 'object' || !profile.layouts || typeof profile.layouts !== 'object') {
      throw new Error('Controller layouts cannot be classified');
    }
    addPath(profile.profilePath, '.json');
    for (const side of ['left', 'right']) {
      const layout = profile.layouts[side];
      if (!layout) continue;
      addPath(layout.assetPath, '.glb');
    }
  }
  return edges;
}

function owner(path) {
  if (/^src\/coast\/world\/lake\/(?:koto|lakeKoto)/.test(path) || path === 'src/coast/lakeKotoTransport.ts') return 'koto';
  const match = path.match(/^src\/coast\/world\/(residence|cinema|atrium|lake|sidereal|kasumi)\//);
  if (match) return match[1];
  if (/^src\/coast\/world\/(?:coast[^/]+|overlook\/)/.test(path)
    || /^src\/coast\/(?:CoastAudio|CoastFoley|CoastWorld|coastAcoustics|coastBirdCue|coastShore|terrain)\.ts$/.test(path)) return 'coast';
  if (/^src\/monitor\//.test(path) || /^server\/virtual-monitor-signaling\.mjs$/.test(path)) return 'monitor';
  if (/^src\/dev\/kotoAudition\./.test(path) || path === 'tools/koto-audition.html') return 'audition';
  if (/^src\/coast\/(?:LakeEnvironmentPanel|lakeEnvironmentPanel)\./.test(path)) return 'lake';
  if (/^src\/coast\/(?:ResidenceControlPanel|ResidenceControlTypes|residenceControlPanel)\./.test(path)) return 'residence';
  if (sharedSources.has(path) || path.startsWith('src/coast/gpu/') || /^src\/coast\/ui\//.test(path) || /^src\/xr\//.test(path) || path === 'src/main.ts') return 'shared';
}

async function git(root, args) {
  try {
    const { stdout } = await exec('git', args, { cwd: root, encoding: 'buffer', maxBuffer: 32 * 1024 * 1024 });
    return stdout;
  } catch { throw new Error('Git history or repository input is unavailable'); }
}
const nulStrings = bytes => bytes.toString('utf8').split('\0').filter(Boolean);
function statusPaths(bytes) {
  const fields = nulStrings(bytes);
  const paths = [];
  const removedPaths = [];
  for (let i = 0; i < fields.length;) {
    const status = fields[i++];
    if (!/^[ACDMRTUXB][0-9]*$/.test(status) || !fields[i]) throw new Error('Unrecognized Git change status');
    const firstPath = fields[i++];
    paths.push(firstPath);
    if (/^[DR]/.test(status)) removedPaths.push(firstPath);
    if (/^[RC]/.test(status)) {
      if (!fields[i]) throw new Error('Incomplete Git rename');
      paths.push(fields[i++]);
    }
  }
  return { paths, removedPaths };
}
async function revision(root, value) {
  if (!value || /^0+$/.test(value)) throw new Error('Missing or zero Git revision');
  return (await git(root, ['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`])).toString().trim();
}
async function changes(root, options, fallbacks) {
  let base = null;
  let head = null;
  let mode = 'files';
  let paths = [];
  const removedPaths = [];
  const addStatuses = bytes => {
    const change = statusPaths(bytes);
    paths.push(...change.paths);
    removedPaths.push(...change.removedPaths);
  };
  if (options.changedPaths !== undefined) {
    for (const change of options.changedPaths) {
      if (typeof change === 'string') paths.push(change);
      else if (change && typeof change === 'object') {
        paths.push(change.path, change.oldPath, change.newPath);
        if (change.oldPath && change.oldPath !== change.newPath) removedPaths.push(change.oldPath);
        if (/^(?:D|R)\d*$/.test(change.status ?? '') || ['deleted', 'removed', 'renamed'].includes(change.status)) {
          if (change.oldPath ?? change.path) removedPaths.push(change.oldPath ?? change.path);
        }
      }
      else fallbacks.push('A changed path has an unsupported representation');
    }
    paths = paths.filter(path => path !== undefined);
  } else {
    try {
      head = await revision(root, options.head ?? 'HEAD');
      const requestedBase = await revision(root, options.base ?? 'origin/main');
      mode = options.diffMode ?? 'merge-base';
      if (!['direct', 'merge-base'].includes(mode)) throw new Error('Unknown diff mode');
      base = mode === 'direct' ? requestedBase
        : (await git(root, ['merge-base', requestedBase, head])).toString().trim();
      addStatuses(await git(root, ['diff', '--name-status', '-z', '--find-renames', base, head, '--']));
    } catch { fallbacks.push('The comparison base/head could not be resolved; all gates are required'); }
  }
  const includeWorkingTree = options.includeWorkingTree ?? (options.changedPaths === undefined && options.base === undefined && options.head === undefined);
  if (includeWorkingTree) {
    try {
      addStatuses(await git(root, ['diff', '--name-status', '-z', '--find-renames', 'HEAD', '--']));
      paths.push(...nulStrings(await git(root, ['ls-files', '--others', '--exclude-standard', '-z']))
        .filter(path => path !== 'node_modules' && !path.startsWith('node_modules/')));
    } catch { fallbacks.push('Working-tree changes could not be inspected; all gates are required'); }
  }
  const valid = [];
  for (const path of paths) {
    if (typeof path !== 'string' || !path || path.includes('\0') || isAbsolute(path)
      || posix.normalize(path).startsWith('../')) fallbacks.push('A changed path is not repository relative');
    else valid.push(posix.normalize(path));
  }
  const normalized = new Set(valid);
  return { base, head, includeWorkingTree, selectionMode: mode, changedPaths: [...normalized].sort(),
    removedPaths: [...new Set(removedPaths.filter(path => typeof path === 'string').map(path => posix.normalize(path)))].filter(path => normalized.has(path)).sort() };
}

async function currentFiles(root) {
  return new Set(nulStrings(await git(root, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']))
    .filter(path => !path.startsWith('node_modules/') && path !== 'node_modules'));
}
// Blob IDs, rather than path strings, keep --batch's line protocol safe for newline filenames.
async function previousSnapshot(root, base) {
  const entries = nulStrings(await git(root, ['ls-tree', '-r', '-z', base]));
  const inventory = entries.map(entry => {
    const split = entry.indexOf('\t');
    const header = entry.slice(0, split).split(' ');
    return { id: header[2], path: entry.slice(split + 1), type: header[1] };
  });
  const files = new Set(inventory.map(entry => entry.path));
  const blobs = inventory.filter(entry => entry.type === 'blob' && (/^(?:src|scripts|server)\//.test(entry.path) && codeExtension.test(entry.path)
    || entry.path === 'assets/sound/catalog.json' || entry.path === 'assets/lake-audio/sample-manifest.json'
    || entry.path === interactionCatalog || entry.path === controllerManifestPath));
  if (!blobs.length) return { sources: new Map(), files };
  const bytes = await new Promise((resolveOutput, reject) => {
    const child = spawn('git', ['cat-file', '--batch'], { cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    let size = 0;
    child.stdout.on('data', chunk => {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) child.kill();
      else chunks.push(chunk);
    });
    child.stderr.resume();
    child.on('error', () => reject(new Error('Previous dependency graph could not be read')));
    child.on('close', code => code === 0 ? resolveOutput(Buffer.concat(chunks)) : reject(new Error('Previous dependency graph could not be read')));
    child.stdin.on('error', () => {});
    child.stdin.end(blobs.map(blob => blob.id).join('\n') + '\n');
  });
  const sources = new Map();
  let offset = 0;
  for (const blob of blobs) {
    const end = bytes.indexOf(10, offset);
    const header = bytes.subarray(offset, end).toString().split(' ');
    const size = Number(header[2]);
    if (end < 0 || header[0] !== blob.id || header[1] !== 'blob' || !Number.isSafeInteger(size) || size < 0
      || end + size + 1 >= bytes.length) throw new Error('Previous dependency graph is incomplete');
    sources.set(blob.path, bytes.subarray(end + 1, end + 1 + size).toString('utf8'));
    offset = end + 1 + size + 1;
  }
  return { sources, files };
}
function resolveDependency(from, value, files, required = false) {
  const path = posix.normalize(posix.join(posix.dirname(from), value));
  const candidates = [path, `${path}.ts`, `${path}.tsx`, `${path}.mjs`, `${path}.js`, `${path}/index.ts`];
  const found = candidates.find(candidate => files.has(candidate));
  // Keep deleted targets as edges: the previous graph supplies their former consumers.
  return found ?? (required ? extname(path) ? path : `${path}.ts` : undefined);
}
// Store an edge witness together with the decision. Runtime reachability wins over
// a type-only edge, and the execution tree wins ties with the comparison tree.
function connect(edges, target, kind, snapshot) {
  const existing = edges.get(target);
  if (!existing || (existing.kind === 'type' && kind !== 'type')) edges.set(target, { kind, snapshot });
}

function dependencies(path, source, files, fallbacks, snapshot, edges) {
  const ast = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, /\.tsx?$/.test(path) ? ts.ScriptKind.TS : ts.ScriptKind.JS);
  if (ast.parseDiagnostics.length) fallbacks.push(`Dependency parsing failed: ${path}`);
  const add = (target, kind) => {
    if (target && !target.startsWith('../')) connect(edges, target, kind, snapshot);
  };
  const string = node => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
  const readNames = new Set(['readFile', 'readFileSync']);
  const visit = node => {
    if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier) {
      const value = string(node.moduleSpecifier);
      if (value?.startsWith('.')) {
        const clause = node.importClause;
        const bindings = clause?.namedBindings;
        const onlyTypes = node.isTypeOnly || clause?.isTypeOnly || clause && !clause.name && bindings
          && ts.isNamedImports(bindings) && bindings.elements.length > 0 && bindings.elements.every(binding => binding.isTypeOnly);
        add(resolveDependency(path, value, files, true), onlyTypes ? 'type' : 'runtime');
      }
    }
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const value = string(node.arguments[0]);
      if (value?.startsWith('.')) add(resolveDependency(path, value, files, true), 'dynamic');
      else if (!value && path.startsWith('src/')) fallbacks.push(`Computed runtime import cannot be classified: ${path}`);
      // Existing source-transforming tests import their captured local source as data: URLs.
      // Their readFile/new URL edges below describe those inputs instead.
    }
    if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      const value = string(node.argument.literal);
      if (value?.startsWith('.')) add(resolveDependency(path, value, files, true), 'type');
    }
    // The catalog's repository loader imports these literal source paths via file: URLs.
    // They are real validation inputs even though they are not ordinary ESM specifiers.
    if (path === 'scripts/exploration-catalog.mjs' && ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'load') {
      const value = string(node.arguments[0]);
      if (value?.startsWith('src/') && files.has(value)) add(value, 'loader');
      else fallbacks.push(`Interaction catalog input cannot be classified: ${path}`);
    }
    if (ts.isNewExpression(node) && node.expression.getText(ast) === 'URL' && node.arguments?.length >= 2
      && node.arguments[1].getText(ast) === 'import.meta.url') {
      const value = string(node.arguments[0]);
      if (value?.startsWith('.')) add(resolveDependency(path, value, files), 'url');
    }
    if (ts.isCallExpression(node) && readNames.has(node.expression.getText(ast))) {
      const collect = part => {
        const value = string(part);
        if (value && /^(?:src|scripts|public|assets|server)\//.test(value)) add(files.has(value) ? value : undefined, 'read');
        ts.forEachChild(part, collect);
      };
      for (const argument of node.arguments) collect(argument);
    }
    // Runtime asset URLs are not JS imports. Also recognize a basename such as a coast bird
    // sample when it is unique among public files; templates compose these at fetch time.
    if (path.startsWith('src/')) {
      const value = string(node);
      if (value && !value.includes('\n')) {
        const asset = value.replace(/^\//, '');
        if (files.has(`public/${asset}`)) add(`public/${asset}`, 'asset');
        else if (/^[^/]+\.(?:wav|ogg|flac|webp|glb|bin)$/.test(asset)) {
          for (const file of files) if (file.startsWith('public/') && posix.basename(file) === asset) add(file, 'asset');
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
}
// Breadth first, one shortest witness per input. Preserve the two traversal
// states: a later asset-reading consumer can visit a code-only module again.
function closure(roots, graph, browserWorld) {
  const seen = new Map();
  const visited = new Set();
  const queue = roots.map(path => ({ path, sourceOnly: false }));
  for (const step of queue) {
    const { path, sourceOnly } = step;
    const key = `${sourceOnly ? 'source-module' : 'runtime'}:${path}`;
    if (visited.has(key)) continue;
    visited.add(key);
    if (!seen.has(path)) seen.set(path, step);
    for (const [target, edge] of graph.get(path) ?? []) {
      if (browserWorld && edge.kind === 'type') continue;
      const targetOwner = owner(target);
      if (browserWorld && dispatchModules.has(path) && targetOwner && !['shared', browserWorld].includes(targetOwner)) continue;
      // The invariant catalog and constructor-free UI/control method tests import code,
      // without creating worlds or fetching their assets. Preserve those code
      // inputs; normal runtime/browser and explicit asset readers stay unchanged.
      const codeOnly = sourceOnly
        || path === 'scripts/exploration-catalog.mjs' && target.startsWith('src/')
        || ['scripts/exploration-ui.test.mjs', 'scripts/coast-controls.test.mjs'].includes(path)
          && target === 'src/coast/CoastApp.ts';
      if (codeOnly && !codeExtension.test(target) && !target.endsWith('.json')) continue;
      queue.push({ path: target, sourceOnly: codeOnly, parent: step, edge });
    }
  }
  return seen;
}

function dependencyTrace(step) {
  const input = step.path;
  const edges = [];
  while (step.parent) {
    edges.push({ ...step.edge, to: step.path });
    step = step.parent;
  }
  return { input, kind: 'dependency', root: step.path, edges: edges.reverse() };
}

function checkTestRoster(paths, packageJson, blockingReasons) {
  for (const path of paths) if (testExtension.test(path) && !knownTests.has(path) && !browserEvidenceInputs.has(path)) {
    blockingReasons.push(`Unclassified test: ${path}`);
  }
  const scriptRoots = new Map([...gates, ...browserGates].map(item => [item.args[1], item.roots.filter(path => knownTests.has(path))]));
  for (const [script, roots] of scriptRoots) {
    const command = packageJson.scripts?.[script];
    if (command === undefined) {
      if (packageJson.name === 'lumen-pilgrimage') blockingReasons.push(`Required gate script is missing: ${script}`);
      continue;
    }
    const actual = [...command.matchAll(/(?:^|\s)(scripts\/[^\s;&]+\.test\.mjs)(?=\s|$)/g)].map(match => match[1]);
    if (roots.length && [...new Set(actual)].sort().join('\0') !== [...new Set(roots)].sort().join('\0')) {
      blockingReasons.push(`Test roster differs from package script: ${script}`);
    }
  }
  if (packageJson.name === 'lumen-pilgrimage') for (const path of knownTests) {
    if (!paths.has(path)) blockingReasons.push(`Required test root is missing: ${path}`);
  }
}

/** Plan only. Commands contain fixed executable/argument arrays and are never shell fragments. */
export async function planAffected(options = {}) {
  const root = resolve(options.root ?? defaultRoot);
  const fallbackReasons = [...(options.forceAllReasons ?? [])];
  const blockingReasons = [];
  const comparison = await changes(root, options, fallbackReasons);
  const reasons = new Map([...gates, ...browserGates].map(item => [item.id, []]));
  const traces = new Map([...reasons.keys()].map(id => [id, new Map()]));
  const select = (id, reason, input, step) => {
    reasons.get(id)?.push(reason);
    const entries = traces.get(id);
    if (!entries) return;
    if (step) entries.set(input, dependencyTrace(step));
    else if (!entries.has(input)) entries.set(input, { input, kind: 'declared', reason });
  };
  let files = new Set();
  const graph = new Map();
  const catalogInputs = new Set([interactionCatalog]);
  const audioInputs = new Set();
  const soundWorlds = new Map();
  const managedAudioDirectories = new Set();
  let executionHead = null;
  try {
    executionHead = await revision(root, 'HEAD');
    files = await currentFiles(root);
    // ls-files retains unstaged deletions. Check the actual target, including explicit path probes.
    const removed = new Set(comparison.removedPaths);
    for (const path of comparison.changedPaths) if (files.has(path)) {
      try { await access(resolve(root, path)); } catch { removed.add(path); }
    }
    comparison.removedPaths = [...removed].sort();
    const pkg = JSON.parse(await readFile(resolve(root, 'package.json'), 'utf8'));
    checkTestRoster(files, pkg, blockingReasons);
    if (pkg.name === 'lumen-pilgrimage') for (const path of knownTests) {
      if (!files.has(path)) continue;
      try { await readFile(resolve(root, path)); } catch { blockingReasons.push(`Required test root is missing: ${path}`); }
    }
    // Deleted or proposed tests are also inventory changes, even when absent from head.
    for (const path of comparison.changedPaths) if (testExtension.test(path) && !knownTests.has(path) && !browserEvidenceInputs.has(path)) {
      blockingReasons.push(`Unclassified test: ${path}`);
    }
    const snapshot = comparison.base ? await previousSnapshot(root, comparison.base) : { sources: new Map(), files: new Set() };
    const previous = snapshot.sources;
    const allFiles = new Set([...files, ...snapshot.files]);
    // The manifest also includes source references which are not imported by the loader.
    // Keep the previous list for removals, and follow the loader separately for new inputs.
    for (const text of [previous.get(interactionCatalog), files.has(interactionCatalog)
      && await readFile(resolve(root, interactionCatalog), 'utf8')]) {
      if (text) for (const input of JSON.parse(text).sourceInputs ?? []) catalogInputs.add(input.path);
    }
    const catalog = 'assets/sound/catalog.json';
    for (const text of [previous.get(catalog), files.has(catalog) && await readFile(resolve(root, catalog), 'utf8')]) {
      if (!text) continue;
      for (const [key, record] of Object.entries(JSON.parse(text).files)) {
        const path = 'public/sound/' + key + '.flac';
        const owners = soundWorlds.get(path) ?? new Set();
        for (const world of record.worlds) owners.add(world === 'overlook' ? 'coast' : world);
        soundWorlds.set(path, owners);
      }
    }
    const manifestPath = 'assets/lake-audio/sample-manifest.json';
    const manifests = [];
    if (files.has(manifestPath)) manifests.push(await readFile(resolve(root, manifestPath), 'utf8'));
    if (previous.has(manifestPath)) manifests.push(previous.get(manifestPath));
    for (const text of manifests) {
      const manifest = JSON.parse(text);
      for (const directory of manifest.managedAudioDirectories ?? []) managedAudioDirectories.add(directory);
      for (const item of manifest.sources ?? []) {
        for (const input of [...(item.distribution ?? []), ...(item.usage ?? [])]) if (typeof input.path === 'string') audioInputs.add(input.path);
      }
      for (const input of manifest.generatedAssets ?? []) {
        if (typeof input.path === 'string') audioInputs.add(input.path);
        if (typeof input.generator === 'string') audioInputs.add(input.generator);
      }
    }
    const controllerEdges = new Map();
    for (const [version, text] of [
      ['current', files.has(controllerManifestPath) && await readFile(resolve(root, controllerManifestPath), 'utf8')],
      ['previous', previous.get(controllerManifestPath)],
    ]) if (text) {
      for (const path of controllerAssetEdges(text, allFiles).keys()) connect(controllerEdges, path, 'manifest', version);
    }
    if (controllerEdges.size) graph.set(controllerManifestPath, controllerEdges);
    for (const path of allFiles) {
      if (!/^(?:src|scripts|server)\//.test(path) || !codeExtension.test(path) || ['scripts/ci-impact.test.mjs', 'scripts/check-affected.test.mjs', 'scripts/isolated-chromium.test.mjs'].includes(path)) continue;
      let source;
      try { source = await readFile(resolve(root, path), 'utf8'); } catch {
        if (!previous.has(path) && !comparison.changedPaths.includes(path)) throw new Error('Dependency source cannot be read');
      }
      const edges = new Map();
      if (source !== undefined) dependencies(path, source, allFiles, fallbackReasons, 'current', edges);
      // Check the live graph before unioning it with historical consumers.
      // Even a type-only return edge pulls the application dispatcher into every scene.
      if (path.startsWith('src/') && path !== 'src/main.ts'
        && (edges.has('src/coast/CoastApp.ts') || (path !== 'src/coast/CoastApp.ts' && edges.has('src/coast/sceneLoaders.ts')))) {
        blockingReasons.push(`Source depends on the application entry point: ${path}. Import the scene contract instead.`);
      }
      if (previous.has(path)) dependencies(path, previous.get(path), allFiles, fallbackReasons, 'previous', edges);
      graph.set(path, edges);
    }
  } catch { fallbackReasons.push('The dependency graph or test inventory could not be read'); }
  const closures = new Map(gates.map(item => [item.id, closure(item.roots, graph)]));
  const browserClosures = new Map(browserGates.map(item => [item.id, closure(item.roots, graph, item.id.replace('-browser', ''))]));
  for (const path of comparison.removedPaths) select('harness', `Removed or renamed repository link target: ${path}`, path);
  for (const path of comparison.changedPaths) {
    const mark = (id, reason, step) => select(id, reason, path, step);
    if (fullInputs.test(path)) { fallbackReasons.push(`Shared build, dependency or CI configuration changed: ${path}`); continue; }
    // A test can read a file without compiling it. Build every application input,
    // even when a browser-only edge is its only consumer. Keep unknowns unclassified
    // until an owner or a consumer has actually accounted for them.
    if (/^src\/.*\.(?:[cm]?[jt]sx?|css|html)$/.test(path) || /^tools\/.*\.html$/.test(path)) {
      mark('build', `Application source: ${path}`);
    }
    const controllerInput = path.startsWith('public/xr-controllers/') || path === controllerIntakeTool;
    if (controllerInput) {
      mark('coast', `Controller asset provenance or offline reproduction: ${path}`);
      mark('harness', `Controller asset documentation or notices: ${path}`);
      if (path.startsWith('public/')) mark('build', `Distributed controller asset: ${path}`);
    }
    if (catalogInputs.has(path)) mark('catalog', `Interaction catalog input: ${path}`);
    if (docs(path) && !softwareNoticeInputs.has(path)) {
      mark('harness', `Documentation or reference input: ${path}`);
      if (path === 'docs/interaction-catalog.json') mark('coast', `Current interaction catalog: ${path}`);
      continue;
    }
    let classified = controllerInput;
    if (path === 'src/coast/worldProfiles.ts' || path === 'src/coast/sceneLoaders.ts') {
      mark('harness', 'World guide registry: ' + path);
    }
    if (galleryInputs.has(path)) {
      classified = true;
      mark('harness', `Gallery capture record: ${path}`);
    }
    for (const item of gates) if (closures.get(item.id).has(path)) {
      mark(item.id, `Test dependency: ${path}`, closures.get(item.id).get(path)); classified = true;
    }
    for (const item of browserGates) if (browserClosures.get(item.id).has(path)) {
      mark(item.id, `Runtime or browser-test dependency: ${path}`, browserClosures.get(item.id).get(path)); classified = true;
    }
    if (browserEvidenceInputs.has(path)) {
      classified = true;
      for (const consumer of [browserEvidenceInputs.get(path)].flat()) {
        mark(consumer, `Browser scene evidence tooling: ${path}`);
      }
    }
    if (drawingInputs.has(path)) {
      classified = true; mark('harness', `Offline drawing generator or revision input: ${path}`);
    }
    if (softwareNoticeInputs.has(path)) {
      classified = true;
      mark('build', `Distributed software notice or generator: ${path}`);
      mark('harness', `Software notice documentation or link target: ${path}`);
    }
    if (path === 'assets/sound/catalog.json' || path === 'scripts/validate-sound.mjs'
      || path === 'src/coast/worldProfiles.ts' || path === 'scripts/world-inventory.mjs'
      || path.startsWith('public/sound/') || /^public\/.*\.(?:wav|flac|mp3|ogg|opus|m4a|aac|pcm)$/i.test(path)) {
      mark('audio-samples', 'Sound delivery or audit: ' + path);
      mark('build', 'Verify built audio inventory: ' + path);
      classified = true;
      for (const world of soundWorlds.get(path) ?? []) {
        mark(world, 'Sound consumer: ' + path);
        mark(world + '-browser', 'Spatial playback: ' + path);
      }
      if (path === 'public/sound/reeds.flac') {
        mark('koto', 'Positional koto delivery');
        mark('koto-browser', 'Koto audition tools');
      }
    }
    if (audioInputs.has(path) || [...managedAudioDirectories].some(directory => path === directory || path.startsWith(`${directory}/`))) {
      mark('audio-samples', `Declared audio provenance input: ${path}`); classified = true;
    }
    const sourceOwner = owner(path);
    if (sourceOwner) {
      classified = true;
      mark('build', `Application source: ${path}`);
      if (sourceOwner !== 'shared' && sourceOwner !== 'audition') mark(sourceOwner, `Owned source: ${path}`);
      if (sourceOwner === 'audition') mark('koto-browser', `Audition UI: ${path}`);
    }
    const publicOwner = path.match(/^public\/(coast|residence|cinema|atrium|lake|sidereal|kasumi)-(?:audio|materials)\//)?.[1]
      ?? (path.startsWith('public/coast-overlook/') ? 'coast' : undefined);
    if (publicOwner) {
      classified = true;
      mark('build', `Distributed asset: ${path}`);
      mark(publicOwner === 'lake' && path.startsWith('public/lake-audio/') ? 'koto' : publicOwner, `Asset contract: ${path}`);
      // Explicit directory ownership covers computed asset URLs; literal URLs above additionally
      // retain cross-world consumers, for example the same coast bird recordings in the lake.
      if (!path.startsWith('public/lake-audio/')) mark(`${publicOwner}-browser`, `World asset: ${path}`);
      if (path.startsWith('public/lake-audio/')) mark('audio-samples', `Managed audio distribution: ${path}`);
    }
    if (path.startsWith('assets/lake-audio/') || /^scripts\/(?:koto-[^/]+|prepare-koto-[^/]+)\.(?:mjs|py)$/.test(path)
      || path.startsWith('scripts/research/koto-identifiability/')) {
      classified = true;
      mark('koto', `Offline koto production or evidence input: ${path}`);
      mark('audio-samples', `Koto provenance or generator input: ${path}`);
    }
    if (path.startsWith('assets/lake-materials/')) {
      classified = true; mark('lake', `Lake material source: ${path}`); mark('lake-browser', `Lake material source: ${path}`);
    }
    if (/^scripts\/(?:prepare-overlook-(?:city|elevation))\.py$/.test(path)) {
      classified = true; mark('coast', `Coast asset generator: ${path}`); mark('coast-browser', `Coast asset generator: ${path}`);
    }
    if (/^scripts\/(?:prepare-cinema-hrtf\.py|cinema-screening-fixture\.mjs)$/.test(path)) {
      classified = true; mark('cinema', `Cinema asset or fixture generator: ${path}`); mark('cinema-browser', `Cinema fixture input: ${path}`);
    }
    if (/^scripts\/(?:draw-atrium-tenant-interiors|check-atrium-tenant-interiors)\.py$/.test(path)) {
      classified = true; mark('atrium', `Atrium asset tooling: ${path}`); mark('atrium-browser', `Atrium asset tooling: ${path}`);
    }
    if (/^(?:\.gitignore|\.gitattributes|\.codex\/environments\/environment\.toml)$/.test(path)) {
      classified = true; mark('harness', `Repository tooling input: ${path}`);
    }
    if (!classified) fallbackReasons.push(`Unclassified input: ${path}`);
  }
  if (blockingReasons.length) fallbackReasons.push('The test inventory or source boundaries require correction before any gate result can be accepted');
  const blocking = [...new Set(blockingReasons)];
  const fallback = [...new Set(fallbackReasons)];
  const describe = (item, browser = false) => {
    const why = [...new Set(reasons.get(item.id))];
    if (fallback.length) why.unshift('Conservative fallback: the complete gate set is required');
    const selected = why.length > 0;
    return { id: item.id, command: item.command, args: item.args, ...(browser ? { selected } : {}),
      traces: [...traces.get(item.id).values()],
      reasons: selected ? why : ['No changed input occurs in this gate dependency closure or its declared non-imported inputs'] };
  };
  const selected = gates.filter(item => fallback.length || reasons.get(item.id).length).map(item => describe(item));
  const skipped = gates.filter(item => !fallback.length && !reasons.get(item.id).length).map(item => describe(item));
  return { schemaVersion: 1, ...comparison, executionHead, selectionMode: fallback.length ? 'fallback' : comparison.changedPaths.length ? comparison.selectionMode : 'empty',
    selected, skipped, fallbackReasons: fallback, blockingReasons: blocking, browser: browserGates.map(item => describe(item, true)) };
}

async function cli() {
  const options = {};
  let output;
  for (let i = 2; i < process.argv.length; i += 1) {
    const argument = process.argv[i];
    if (argument === '--include-working-tree') options.includeWorkingTree = true;
    else if (['--base', '--head', '--json', '--diff-mode'].includes(argument) && process.argv[i + 1]) {
      const value = process.argv[++i];
      if (argument === '--json') output = resolve(value);
      else options[argument === '--diff-mode' ? 'diffMode' : argument.slice(2)] = value;
    } else throw new Error('Unsupported or incomplete planner option');
  }
  const plan = await planAffected(options);
  const json = JSON.stringify(plan, null, 2) + '\n';
  if (output) { await mkdir(dirname(output), { recursive: true }); await writeFile(output, json); }
  else process.stdout.write(json);
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  cli().catch(() => { console.error('CI impact planning failed. No gates were executed.'); process.exitCode = 1; });
}
