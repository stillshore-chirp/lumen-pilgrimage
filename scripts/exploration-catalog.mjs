import { readFile, writeFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, resolve, relative, isAbsolute } from 'node:path';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogPath = 'docs/interaction-catalog.json';
const scriptPath = 'scripts/exploration-catalog.mjs';
const worlds = ['coast', 'overlook', 'residence', 'cinema', 'atrium', 'lake', 'sidereal', 'kasumi'];
const kinds = new Set(['action', 'toggle', 'choice', 'range', 'color', 'text', 'output', 'scene-input', 'layout', 'navigation', 'startup']);
const surfaces = new Set(['command', 'scene-input', 'readout', 'sensitive-readout', 'sender', 'layout', 'startup', 'history']);
const preparationTasks = new Set(['capture', 'screening-files', 'connection-code']);
const reachConditions = new Set(['inside-room', 'front-of-mount', 'not-behind-view', 'north-of-sliding-leaf', 'not-opening-while-occupied']);
const identity = /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/;
const optionIdentity = /^[A-Za-z0-9#][A-Za-z0-9_.:#%-]*$/;
const sourceIdentity = /^(src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.ts)#([A-Za-z_$][A-Za-z0-9_$.]*)$/;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const stable = value => JSON.stringify(value, null, 2) + '\n';

export class CatalogError extends Error {
  constructor(code) { super(code); this.name = 'CatalogError'; this.code = code; }
}
function fail(code) { throw new CatalogError(code); }
function record(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('METADATA_RECORD_REQUIRED');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) fail('PLAIN_METADATA_REQUIRED');
  return value;
}
// Read only own data properties. Even an allowed property cannot invoke a getter.
function field(value, key, optional = false) {
  const descriptor = Object.getOwnPropertyDescriptor(record(value), key);
  if (!descriptor) { if (optional) return undefined; fail('METADATA_FIELD_MISSING'); }
  if (!Object.hasOwn(descriptor, 'value')) fail('METADATA_ACCESSOR_FORBIDDEN');
  return descriptor.value;
}
function list(value, maximum = 4096) {
  if (!Array.isArray(value)) fail('METADATA_ARRAY_REQUIRED');
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximum) fail('METADATA_ARRAY_REQUIRED');
  return Array.from({ length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) fail('METADATA_ARRAY_ACCESSOR_FORBIDDEN');
    return descriptor.value;
  });
}
function text(value, pattern = identity, maximum = 160) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum || !pattern.test(value)) fail('METADATA_TEXT_INVALID');
  return value;
}
function label(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 160 || /[\u0000-\u001f\u007f]/.test(value)) fail('STATIC_LABEL_INVALID');
  return value;
}
function staticOptionValue(value) { return value === '' ? '' : text(value, optionIdentity); }
function boolean(value) { if (typeof value !== 'boolean') fail('METADATA_BOOLEAN_REQUIRED'); return value; }

export function sanitizeSceneInteraction(input) {
  const trigger = field(input, 'trigger');
  if (trigger !== 'interact' && trigger !== 'grab') fail('SCENE_TRIGGER_INVALID');
  const rawEffect = field(input, 'effect'), effectKind = field(rawEffect, 'kind');
  if (effectKind !== 'direct' && effectKind !== 'opens-section') fail('SCENE_EFFECT_INVALID');
  const effect = effectKind === 'direct' ? { kind: effectKind }
    : { kind: effectKind, sectionId: text(field(rawEffect, 'sectionId')) };
  const rawReach = field(input, 'reach'), metric = field(rawReach, 'metric'), maxDistance = field(rawReach, 'maxDistance');
  if (!['horizontal-point', 'horizontal-opening', 'ray-distance'].includes(metric)
    || typeof maxDistance !== 'number' || !Number.isFinite(maxDistance) || maxDistance <= 0) fail('SCENE_REACH_INVALID');
  const roomIds = field(rawReach, 'roomIds', true);
  const conditions = list(field(rawReach, 'conditions'), 16).map(condition => {
    if (!reachConditions.has(condition)) fail('SCENE_REACH_CONDITION_INVALID');
    return condition;
  });
  const rawSelection = field(input, 'selection', true);
  let selection;
  if (rawSelection !== undefined) {
    const scope = field(rawSelection, 'scope'), policy = field(rawSelection, 'policy');
    if (!(scope === 'source-group' && ['nearest', 'first-match'].includes(policy))
      && !(scope === 'residence-world' && policy === 'residence-priority')) fail('SCENE_SELECTION_INVALID');
    selection = { scope, policy };
  }
  return { targetId: text(field(input, 'targetId')), trigger, effect,
    reach: { metric, maxDistance, conditions, ...(roomIds === undefined ? {} : { roomIds: list(roomIds, 64).map(id => text(id)) }) },
    ...(selection ? { selection } : {}) };
}

export function sanitizeRoute(input) {
  const kind = field(input, 'kind');
  if (typeof kind !== 'string') fail('ROUTE_KIND_INVALID');
  if (kind === 'home') return { kind };
  if (kind === 'travel') {
    const worldId = field(input, 'worldId', true);
    if (worldId !== undefined && !worlds.includes(worldId)) fail('ROUTE_WORLD_INVALID');
    return { kind, ...(worldId === undefined ? {} : { worldId }) };
  }
  const pages = {
    watch: ['source', 'session', 'display', 'sound', 'placement', 'screening'],
    environment: ['overview', 'sound', 'lighting', 'sky', 'objects'],
    equipment: ['rooms', 'devices'], preferences: ['display', 'controls', 'xr'],
  };
  if (Object.hasOwn(pages, kind)) {
    const page = field(input, 'page');
    if (!pages[kind].includes(page)) fail('ROUTE_PAGE_INVALID');
    const roomId = kind === 'equipment' ? field(input, 'roomId', true) : undefined;
    return { kind, page, ...(roomId === undefined ? {} : { roomId: roomId === '' ? '' : text(roomId) }) };
  }
  if (kind === 'device') {
    const entry = field(input, 'entry');
    if (entry !== 'local' && entry !== 'remote') fail('DEVICE_ENTRY_INVALID');
    return { kind, sectionId: text(field(input, 'sectionId')), entry };
  }
  if (kind === 'browser-preparation') {
    const task = field(input, 'task');
    if (!preparationTasks.has(task) || field(input, 'resume') !== 'watch') fail('BROWSER_PREPARATION_INVALID');
    return { kind, task, resume: 'watch' };
  }
  fail('ROUTE_KIND_INVALID');
}

/** Whitelist static metadata only. Never serialize the input object itself. */
export function sanitizeOperation(input) {
  const id = text(field(input, 'id'));
  const kind = field(input, 'kind'), surface = field(input, 'surface');
  if (!kinds.has(kind) || !surfaces.has(surface)) fail('OPERATION_KIND_INVALID');
  const surfaceKinds = { 'scene-input': 'scene-input', layout: 'layout', startup: 'startup', history: 'navigation' };
  if (Object.hasOwn(surfaceKinds, surface) && kind !== surfaceKinds[surface]) fail('SURFACE_KIND_MISMATCH');
  const invokes = boolean(field(input, 'invokes'));
  const sensitive = field(input, 'sensitive', true);
  if (sensitive !== undefined && sensitive !== true) fail('SENSITIVE_METADATA_INVALID');
  if ((kind === 'output' || surface === 'readout' || surface === 'sensitive-readout') && invokes) fail('READOUT_CANNOT_INVOKE');
  if (surface === 'sensitive-readout' && (kind !== 'text' || sensitive !== true)) fail('SENSITIVE_READOUT_INVALID');
  const source = text(field(input, 'source'), sourceIdentity, 240);
  const featureBindings = list(field(input, 'featureBindings'), 128).map(binding => {
    const option = field(binding, 'option', true);
    return { featureId: text(field(binding, 'featureId')),
      ...(option === undefined ? {} : { option: text(option, optionIdentity) }) };
  });
  const options = field(input, 'options', true);
  const browserPreparation = field(input, 'browserPreparation', true);
  const rawSceneInteraction = field(input, 'sceneInteraction', true);
  if (browserPreparation !== undefined && !preparationTasks.has(browserPreparation)) fail('BROWSER_PREPARATION_INVALID');
  const operation = {
    id, kind, surface, featureBindings, adapter: text(field(input, 'adapter')), source, invokes,
    ...(sensitive === true ? { sensitive: true } : {}),
    ...(options === undefined ? {} : { options: list(options, 256).map(option => ({
      value: staticOptionValue(field(option, 'value')), label: label(field(option, 'label')),
    })) }),
    ...(browserPreparation === undefined ? {} : { browserPreparation }),
    ...(rawSceneInteraction === undefined ? {} : { sceneInteraction: sanitizeSceneInteraction(rawSceneInteraction) }),
  };
  if (operation.sceneInteraction && (surface !== 'scene-input' || !invokes)) fail('SCENE_INPUT_METADATA_MISMATCH');
  if (operation.options && new Set(operation.options.map(option => option.value)).size !== operation.options.length) fail('DUPLICATE_STATIC_OPTION');
  if (kind === 'choice' && featureBindings.some(binding => binding.option !== undefined
    && !operation.options?.some(option => option.value === binding.option))) fail('CHOICE_BINDING_OPTION_MISSING');
  return operation;
}

export function sanitizeSnapshot(input) {
  const worldId = field(input, 'worldId');
  if (!worlds.includes(worldId) && worldId !== 'sender') fail('SNAPSHOT_WORLD_INVALID');
  const registration = field(input, 'registration');
  if (registration !== 'runtime' && registration !== 'definition-only') fail('SNAPSHOT_REGISTRATION_INVALID');
  const registeredCommandIds = list(field(input, 'registeredCommandIds')).map(id => text(id));
  if (new Set(registeredCommandIds).size !== registeredCommandIds.length) fail('DUPLICATE_REGISTERED_COMMAND');
  const entries = list(field(input, 'entries')).map(entry => ({
    ...sanitizeOperation(entry), routes: list(field(entry, 'routes')).map(sanitizeRoute),
  }));
  for (const entry of entries) if (entry.sceneInteraction) {
    const effect = entry.sceneInteraction.effect;
    if (effect.kind === 'direct' && entry.routes.length) fail('DIRECT_INPUT_CANNOT_OPEN_VIEW');
    if (effect.kind === 'opens-section' && (entry.routes.length !== 1 || !entry.routes.some(route => route.kind === 'device'
      && route.sectionId === effect.sectionId && route.entry === 'local'))) fail('SCENE_SECTION_ROUTE_MISMATCH');
  }
  if (new Set(entries.map(entry => entry.id)).size !== entries.length) fail('DUPLICATE_OPERATION_IN_WORLD');
  return { worldId, registration, registeredCommandIds, entries };
}

export function mergeSnapshots(rawSnapshots) {
  const snapshots = list(rawSnapshots, worlds.length + 1).map(sanitizeSnapshot);
  if (new Set(snapshots.map(snapshot => snapshot.worldId)).size !== snapshots.length) fail('DUPLICATE_WORLD_SNAPSHOT');
  const operations = new Map(), issues = [];
  for (const snapshot of snapshots) {
    const registered = new Set(snapshot.registeredCommandIds);
    const described = new Set(snapshot.entries.map(entry => entry.id));
    for (const id of registered) if (!described.has(id)) issues.push({ code: 'REGISTERED_COMMAND_UNDESCRIBED', operationId: id, worldId: snapshot.worldId });
    for (const entry of snapshot.entries) {
      const { routes, ...definition } = entry;
      const old = operations.get(entry.id);
      if (old && stable(old.definition) !== stable(definition)) fail('CONFLICTING_OPERATION_DEFINITION');
      const needsCommand = ['command', 'readout', 'sensitive-readout'].includes(entry.surface)
        || entry.surface === 'sender';
      const commandRegistered = registered.has(entry.id);
      if (snapshot.registration === 'runtime' && !needsCommand && commandRegistered) issues.push({ code: 'EXTERNAL_OPERATION_REGISTERED_AS_COMMAND', operationId: entry.id, worldId: snapshot.worldId });
      if (snapshot.registration === 'runtime' && needsCommand && !commandRegistered) issues.push({ code: 'OPERATION_NOT_REGISTERED', operationId: entry.id, worldId: snapshot.worldId });
      if (snapshot.registration === 'runtime' && snapshot.worldId !== 'sender' && needsCommand && routes.length === 0) issues.push({ code: 'VIEW_DESTINATION_MISSING', operationId: entry.id, worldId: snapshot.worldId });
      if (snapshot.registration === 'runtime' && entry.browserPreparation && !routes.some(route => route.kind === 'browser-preparation' && route.task === entry.browserPreparation)) {
        issues.push({ code: 'HANDOFF_DESTINATION_MISSING', operationId: entry.id, worldId: snapshot.worldId });
      }
      const merged = old ?? { definition, contexts: [] };
      merged.contexts.push({ worldId: snapshot.worldId, registration: snapshot.registration,
        commandRegistered, routes: routes.toSorted((a, b) => stable(a).localeCompare(stable(b))) });
      operations.set(entry.id, merged);
    }
  }
  return {
    snapshots: snapshots.map(({ worldId, registration, entries, registeredCommandIds }) => ({ worldId, registration,
      operations: entries.length, registeredCommands: registeredCommandIds.length })).toSorted((a, b) => a.worldId.localeCompare(b.worldId)),
    operations: [...operations.values()].map(({ definition, contexts }) => ({ ...definition,
      classification: definition.featureBindings.length ? 'baseline-binding' : 'additional',
      contexts: contexts.toSorted((a, b) => a.worldId.localeCompare(b.worldId)),
    })).toSorted((a, b) => a.id.localeCompare(b.id)),
    issues,
  };
}

/** Check the real builder against source-owned adapter definitions, including
 * composed parts and new operations that have no historical feature binding. */
export function validateDefinitionClosure(rawRuntime, rawDefinitions) {
  const runtime = new Map(list(rawRuntime, worlds.length + 1).map(sanitizeSnapshot).map(snapshot => [snapshot.worldId, snapshot]));
  const definitions = list(rawDefinitions, worlds.length + 1).map(sanitizeSnapshot);
  const issues = [];
  let expectedOperations = 0, matchedOperations = 0;
  for (const definition of definitions) {
    const actual = runtime.get(definition.worldId);
    const entries = new Map(actual?.entries.map(entry => [entry.id, entry]) ?? []);
    for (const expected of definition.entries) {
      expectedOperations++;
      const entry = entries.get(expected.id);
      const report = code => issues.push({ code, worldId: definition.worldId, operationId: expected.id });
      if (!actual || actual.registration !== 'runtime' || !entry) { report('SOURCE_OPERATION_MISSING'); continue; }
      let matches = true;
      const mismatch = code => { matches = false; report(code); };
      if (entry.kind !== expected.kind || entry.surface !== expected.surface || entry.invokes !== expected.invokes
        || entry.sensitive !== expected.sensitive) mismatch('SOURCE_OPERATION_SEMANTICS_MISMATCH');
      for (const binding of expected.featureBindings) {
        if (!entry.featureBindings.some(candidate => candidate.featureId === binding.featureId
          && candidate.option === binding.option)) mismatch('SOURCE_BINDING_PART_MISSING');
      }
      for (const option of expected.options ?? []) {
        if (!entry.options?.some(candidate => candidate.value === option.value)) mismatch('SOURCE_STATIC_OPTION_MISSING');
      }
      if (expected.browserPreparation && entry.browserPreparation !== expected.browserPreparation) mismatch('SOURCE_HANDOFF_MISMATCH');
      if (expected.sceneInteraction && stable(entry.sceneInteraction) !== stable(expected.sceneInteraction)) mismatch('SOURCE_SCENE_METADATA_MISMATCH');
      if (matches) matchedOperations++;
    }
  }
  return { result: issues.length ? 'incomplete' : 'matched', expectedOperations, matchedOperations, issues,
    evidenceBoundary: 'Source-definition identity and static semantic closure only; no reader or operation is executed.' };
}

/** Private migration check. Its baseline/coverage content is never copied to the public artifact. */
export function validateMigration(merged, baselineIds, coverage) {
  const expected = new Set(baselineIds.map(id => text(id))), bindings = new Map(), duplicates = [], orphans = [];
  if (expected.size !== baselineIds.length) fail('BASELINE_ID_DUPLICATE');
  for (const operation of merged.operations) for (const binding of operation.featureBindings) {
    if (!expected.has(binding.featureId)) orphans.push(binding.featureId);
    const key = `${binding.featureId}\u0000${binding.option ?? ''}`;
    const old = bindings.get(key);
    if (old && old !== operation.id) duplicates.push({ featureId: binding.featureId, part: binding.option ?? '', operationIds: [old, operation.id] });
    else if (old === operation.id) duplicates.push({ featureId: binding.featureId, part: binding.option ?? '', operationIds: [old] });
    bindings.set(key, operation.id);
  }
  const covered = new Set(merged.operations.flatMap(operation => operation.featureBindings.map(binding => binding.featureId)));
  const missing = [...expected].filter(id => !covered.has(id));
  const semanticIssues = [];
  if (coverage) {
    const planned = new Set();
    for (const feature of coverage.features) {
      const id = text(feature.feature_id);
      if (planned.has(id)) semanticIssues.push({ code: 'COVERAGE_FEATURE_DUPLICATE', featureId: id });
      if (!expected.has(id)) semanticIssues.push({ code: 'COVERAGE_FEATURE_ORPHAN', featureId: id });
      planned.add(id);
    }
    for (const id of expected) if (!planned.has(id)) semanticIssues.push({ code: 'COVERAGE_FEATURE_MISSING', featureId: id });
  }
  if (coverage) for (const feature of coverage.features) {
    const id = feature.feature_id;
    if (!expected.has(id)) continue;
    const operations = merged.operations.filter(operation => operation.featureBindings.some(binding => binding.featureId === id));
    const plannedKind = feature.parameter_binding?.kind;
    const kindsByControl = { button: 'action', toggle: 'toggle', select: 'choice', color: 'color', output: 'output' };
    if (Object.hasOwn(kindsByControl, plannedKind) && operations.some(operation => operation.kind !== kindsByControl[plannedKind])) {
      semanticIssues.push({ code: 'CONTROL_KIND_MISMATCH', featureId: id });
    }
    if (plannedKind === 'output' && operations.some(operation => operation.invokes || !['output', 'text'].includes(operation.kind))) semanticIssues.push({ code: 'READONLY_BINDING_MISMATCH', featureId: id });
    if (feature.binding?.kind === 'sensitive-readout' && operations.some(operation => operation.invokes || operation.sensitive !== true || operation.surface !== 'sensitive-readout')) semanticIssues.push({ code: 'SENSITIVE_READOUT_MISMATCH', featureId: id });
    if (feature.sensitive_ui && operations.some(operation => operation.kind === 'text' && operation.sensitive !== true)) semanticIssues.push({ code: 'SENSITIVE_TEXT_MISMATCH', featureId: id });
    if (feature.xr_case_or_handoff?.kind === 'browser-handoff') {
      const task = feature.xr_case_or_handoff.task;
      if (operations.length && !operations.some(operation => operation.browserPreparation === task
        || operation.contexts.some(context => context.worldId === 'sender'))) semanticIssues.push({ code: 'HANDOFF_BINDING_MISMATCH', featureId: id });
    }
    if (feature.destination?.kind === 'scene' && operations.length
      && (!operations.some(operation => operation.surface === 'scene-input')
        || operations.some(operation => operation.surface !== 'scene-input'
          && operation.featureBindings.some(binding => binding.featureId === id && binding.option === undefined)))) {
      semanticIssues.push({ code: 'SCENE_BINDING_MISMATCH', featureId: id });
    }
  }
  return { result: missing.length || duplicates.length || orphans.length || semanticIssues.length ? 'incomplete' : 'matched',
    expected: expected.size, covered: [...covered].filter(id => expected.has(id)).length,
    additionalOperations: merged.operations.filter(operation => operation.classification === 'additional').map(operation => operation.id),
    missing: missing.toSorted(), duplicates, orphans: [...new Set(orphans)].toSorted(), semanticIssues,
    evidenceBoundary: 'Metadata reachability and identity only; no operation, output, handoff, XR geometry or response-time acceptance.' };
}

export async function validateSourceReferences(operations, root = repositoryRoot) {
  const require = createRequire(resolve(root, 'package.json'));
  const ts = require('typescript'), files = new Map();
  for (const operation of operations) {
    const match = sourceIdentity.exec(operation.source);
    if (!match) fail('SOURCE_REFERENCE_INVALID');
    const [, path, symbol] = match;
    let source = files.get(path);
    if (!source) {
      const bytes = await readFile(resolve(root, path)).catch(() => fail('SOURCE_PATH_MISSING'));
      const ast = ts.createSourceFile(path, bytes.toString('utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const names = new Set();
      const visit = node => {
        if (node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) names.add(node.name.text);
        ts.forEachChild(node, visit);
      };
      visit(ast); source = { path, sha256: sha256(bytes), names }; files.set(path, source);
    }
    if (!source.names.has(symbol.split('.').at(-1))) fail('SOURCE_SYMBOL_MISSING');
  }
  return [...files.values()].map(({ path, sha256 }) => ({ path, sha256 })).toSorted((a, b) => a.path.localeCompare(b.path));
}

async function loadSources(root = repositoryRoot) {
  const prefix = pathToFileURL(resolve(root, 'src') + '/').href;
  const inputs = new Set();
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    const internal = context.parentURL?.startsWith(prefix) && specifier.startsWith('.') && !/\.(ts|css)$/.test(specifier);
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export {};', shortCircuit: true };
    const result = nextResolve(internal ? `${specifier}.ts` : specifier, context);
    if (result.url.startsWith(prefix)) inputs.add(fileURLToPath(result.url));
    return result;
  }, load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    // Vite supplies this constant for asset declarations. No asset or scene is
    // loaded by catalog generation; use the root base for unused declarations.
    if (url.startsWith(prefix) && result.source) return { ...result,
      source: result.source.toString().replaceAll('import.meta.env.BASE_URL', "'/'") };
    return result;
  } });
  const load = path => import(pathToFileURL(resolve(root, path)).href);
  return { load, inputs, dispose: () => hook.deregister() };
}

/** CPU-only invariant preparation; no renderer, AudioContext, capture or DOM. */
export async function collectInvariantSnapshots(root = repositoryRoot, runtimeBuilder) {
  const sources = await loadSources(root);
  let materials, furniture, curtains, theater, lighting;
  try {
    const { describeExplorationSoundOperations } = await sources.load('src/coast/ExplorationSoundController.ts');
    const { describeResidenceControls } = await sources.load('src/coast/ResidenceControlTypes.ts');
    const { describeCinemaOperations } = await sources.load('src/coast/world/cinema/CinemaControls.ts');
    const { monitorOperationDescriptors, monitorSenderOperationDescriptors, createMonitorSenderCommands } = await sources.load('src/monitor/monitorCommands.ts');
    const { createResidenceMaterials } = await sources.load('src/coast/world/residence/residenceMaterials.ts');
    const { createResidenceFurniture } = await sources.load('src/coast/world/residence/residenceFurniture.ts');
    const { createResidenceCurtains } = await sources.load('src/coast/world/residence/residenceCurtains.ts');
    const { createResidenceLighting } = await sources.load('src/coast/world/residence/residenceLighting.ts');
    const { createResidenceTheaterLights } = await sources.load('src/coast/world/residence/residenceTheaterLights.ts');
    const { createResidenceDoors } = await sources.load('src/coast/world/residence/residenceDoors.ts');
    const { describeResidenceInteractions } = await sources.load('src/coast/world/residence/ResidenceWorld.ts');
    const require = createRequire(resolve(root, 'package.json')), { Scene } = require('three');
    materials = createResidenceMaterials(); furniture = createResidenceFurniture(materials); curtains = createResidenceCurtains(materials);
    theater = createResidenceTheaterLights(furniture.theater.screen);
    lighting = createResidenceLighting(new Scene(), materials, furniture.obstacles, () => {}, theater);
    const sceneOperations = describeResidenceInteractions([lighting, curtains, createResidenceDoors(), furniture.shoji, furniture.appliances]);
    const sections = [...lighting.sections, ...curtains.sections.map(section => section.id === 'curtains-04'
      ? { ...section, controls: [...section.controls, furniture.shoji.control] } : section), ...furniture.appliances.sections];
    const snapshots = worlds.map(worldId => ({ worldId, registration: 'definition-only', registeredCommandIds: [],
      entries: [...describeExplorationSoundOperations(worldId), ...monitorOperationDescriptors,
        ...(worldId === 'residence' ? [...describeResidenceControls(sections), ...sceneOperations] : []),
        ...(worldId === 'cinema' ? describeCinemaOperations() : [])].map(entry => {
          const operation = sanitizeOperation(entry), effect = operation.sceneInteraction?.effect;
          return { ...operation, routes: effect?.kind === 'opens-section' ? [{ kind: 'device', sectionId: effect.sectionId, entry: 'local' }] : [] };
        }),
    }));
    snapshots.push({ worldId: 'sender', registration: 'definition-only', registeredCommandIds: [],
      entries: monitorSenderOperationDescriptors.map(entry => ({ ...sanitizeOperation(entry), routes: [] })) });
    if (runtimeBuilder) {
      const actual = await runtimeBuilder({ sources, sections, sceneOperations, createMonitorSenderCommands, monitorSenderOperationDescriptors, definitions: snapshots });
      return { snapshots: actual.snapshots, definitions: actual.definitions, inputs: [...sources.inputs] };
    }
    return { snapshots, inputs: [...sources.inputs] };
  } finally { lighting?.dispose(); theater?.dispose(); curtains?.dispose(); furniture?.dispose(); materials?.dispose(); sources.dispose(); }
}

export async function collectRuntimeSnapshots(root = repositoryRoot) {
  const path = resolve(root, 'src/coast/ui/ExplorationViews.ts');
  await access(path).catch(() => fail('CORE_CATALOG_NOT_READY'));
  return collectInvariantSnapshots(root, async ({ sources, sections, sceneOperations, createMonitorSenderCommands, monitorSenderOperationDescriptors, definitions }) => {
    const { createExplorationOperationCatalog } = await sources.load('src/coast/ui/ExplorationViews.ts');
    if (typeof createExplorationOperationCatalog !== 'function') fail('CORE_CATALOG_ADAPTER_PENDING');
    const { describeExplorationRuntimeOperations } = await sources.load('src/coast/ui/ExplorationRuntimeBindings.ts');
    const { describeCoastInputOperations } = await sources.load('src/coast/CoastControls.ts');
    const runtimeOperations = [...describeExplorationRuntimeOperations(), ...describeCoastInputOperations()];
    const { describeLakeAndonGrabOperations } = await sources.load('src/coast/world/lake/lakeAndon.ts');
    const lakeOperations = typeof describeLakeAndonGrabOperations === 'function' ? describeLakeAndonGrabOperations() : [];
    const { monitorSenderEntryDescriptor } = await sources.load('src/monitor/monitorSender.ts');
    const senderEntry = typeof monitorSenderEntryDescriptor === 'object'
      ? [{ ...sanitizeOperation(monitorSenderEntryDescriptor), routes: [] }] : [];
    const forbidden = () => fail('CATALOG_RUNTIME_READ_FORBIDDEN');
    const unreadPort = new Proxy({}, { get: forbidden });
    const readersAndActions = ['time', 'setTime', 'quality', 'qualityPending', 'setQuality', 'fieldOfView', 'setFieldOfView',
      'canFly', 'flying', 'toggleFlight', 'posture', 'postureAvailability', 'setPosture', 'travel', 'lastPlace',
      'monitor', 'monitorLoading', 'monitorFailed', 'reloadMonitor', 'immersive', 'xrState', 'toggleXR', 'status'];
    const snapshots = worlds.map(worldId => {
      const context = { ...Object.fromEntries(readersAndActions.map(name => [name, forbidden])), worldId,
        world: unreadPort, sound: unreadPort, sections: worldId === 'residence' ? sections : [],
        ...(worldId === 'cinema' ? { cinema: unreadPort } : {}),
        ...(worldId === 'lake' ? { lake: unreadPort, koto: unreadPort } : {}),
      };
      const result = createExplorationOperationCatalog(context, { monitor: unreadPort,
        sceneOperations: [...runtimeOperations, ...(worldId === 'residence' ? sceneOperations : []), ...(worldId === 'lake' ? lakeOperations : [])] });
      return { worldId, registration: 'runtime', entries: field(result, 'entries'),
        registeredCommandIds: field(result, 'registeredCommandIds') };
    });
    const senderCommands = createMonitorSenderCommands(unreadPort);
    snapshots.push({ worldId: 'sender', registration: 'runtime', registeredCommandIds: senderCommands.map(command => field(command, 'id')),
      entries: [...monitorSenderOperationDescriptors.map(descriptor => ({ ...sanitizeOperation(descriptor), routes: [] })), ...senderEntry] });
    const sourceDefinitions = definitions.map(definition => ({ ...definition, entries: [...definition.entries,
      ...(definition.worldId === 'sender' ? senderEntry : runtimeOperations),
      ...(definition.worldId === 'lake' ? lakeOperations : [])] }));
    return { snapshots, definitions: sourceDefinitions };
  });
}

/** Catalog identities use POSIX separators regardless of the host filesystem. */
export function normalizeSourceInputPath(path) {
  const normalized = path.replaceAll('\\', '/');
  if (isAbsolute(normalized) || normalized.startsWith('..') || !normalized.startsWith('src/')
    || normalized.split('/').includes('..')) fail('SOURCE_INPUT_OUTSIDE_REPOSITORY');
  return normalized;
}

export async function createPublicCatalog(snapshots, { root = repositoryRoot, inputs = [], definitions } = {}) {
  const merged = mergeSnapshots(snapshots);
  const definitionClosure = definitions ? validateDefinitionClosure(snapshots, definitions) : undefined;
  const sourceDefinitions = await validateSourceReferences(merged.operations, root);
  const sourcePaths = new Set([...sourceDefinitions.map(source => source.path), scriptPath, 'package.json', 'package-lock.json',
    'src/coast/ui/ExplorationCommands.ts', 'src/coast/ui/ExplorationRegistry.ts']);
  for (const input of inputs) {
    const path = normalizeSourceInputPath(relative(root, input));
    sourcePaths.add(path);
  }
  const sourceInputs = await Promise.all([...sourcePaths].sort().map(async path => ({ path, sha256: sha256(await readFile(resolve(root, path))) })));
  const completeWorlds = new Set(merged.snapshots.filter(snapshot => snapshot.registration === 'runtime').map(snapshot => snapshot.worldId));
  const ready = [...worlds, 'sender'].every(world => completeWorlds.has(world)) && merged.issues.length === 0
    && definitionClosure?.result === 'matched' && definitionClosure.expectedOperations > 0;
  return {
    schemaVersion: 1,
    purpose: 'Current public interaction definitions and candidate destinations; this is not operation acceptance evidence.',
    generation: { command: 'node --experimental-transform-types scripts/exploration-catalog.mjs --write',
      validationCommand: 'node --experimental-transform-types scripts/exploration-catalog.mjs --check',
      mode: ready ? 'cpu-runtime-registration' : 'cpu-definition-preparation', runtime: 'Node.js with --experimental-transform-types',
      sourceLoading: { renderer: false, sceneLoading: false, unusedAssetBase: '/' },
      worlds: merged.snapshots, runtimeRegistrationComplete: ready },
    sourceInputs, sourceDefinitions,
    operations: merged.operations,
    structuralIssues: merged.issues,
    sourceDefinitionClosure: definitionClosure ?? { result: 'not-checked' },
  };
}

export function currentFeatureIds(catalog) {
  if (field(catalog, 'schemaVersion') !== 1
    || field(field(catalog, 'generation'), 'runtimeRegistrationComplete') !== true) fail('CURRENT_CATALOG_NOT_COMPLETE');
  const ids = list(field(catalog, 'operations')).flatMap(operation => list(field(operation, 'featureBindings'))
    .map(binding => text(field(binding, 'featureId'))));
  if (ids.length === 0) fail('CURRENT_CATALOG_HAS_NO_BINDINGS');
  return [...new Set(ids)].toSorted();
}

// Summarize identities only. Never copy operation payloads or repository-external paths into diagnostics.
export function catalogChanges(previous, next) {
  function changes(before, after, key, allowed) {
    const index = rows => new Map(rows.map(row => {
      const id = field(row, key);
      if (typeof id !== 'string' || !allowed.test(id)) fail('INVALID_CATALOG_IDENTITY');
      return [id, stable(row)];
    }));
    const a = index(before), b = index(after);
    return {
      added: [...b.keys()].filter(id => !a.has(id)),
      changed: [...b.keys()].filter(id => a.has(id) && a.get(id) !== b.get(id)),
      removed: [...a.keys()].filter(id => !b.has(id)),
    };
  }
  return {
    inputs: changes(previous.sourceInputs, next.sourceInputs, 'path', /^(?:src\/(?:[\w-]+\/)*[\w.-]+\.ts|scripts\/exploration-catalog\.mjs|package(?:-lock)?\.json)$/),
    operations: changes(previous.operations, next.operations, 'id', identity),
  };
}

async function main(argv) {
  const mode = argv.includes('--write') ? 'write' : argv.includes('--collect-invariants') ? 'invariants' : 'check';
  const argument = key => { const index = argv.indexOf(key); return index < 0 ? undefined : argv[index + 1]; };
  const evidencePath = argument('--evidence'), baselinePath = argument('--baseline'), coveragePath = argument('--coverage');
  if (evidencePath) {
    const path = relative(repositoryRoot, resolve(evidencePath));
    if (path === '' || (!isAbsolute(path) && !path.startsWith('..'))) fail('PRIVATE_EVIDENCE_MUST_BE_OUTSIDE_REPOSITORY');
  }
  if (mode === 'invariants' && !evidencePath) fail('INVARIANT_PREPARATION_NEEDS_PRIVATE_OUTPUT');
  const collected = mode === 'invariants' ? await collectInvariantSnapshots() : await collectRuntimeSnapshots();
  const catalog = await createPublicCatalog(collected.snapshots, { inputs: collected.inputs, definitions: collected.definitions });
  const merged = mergeSnapshots(collected.snapshots);
  let migration;
  if (baselinePath) {
    const baseline = JSON.parse(await readFile(baselinePath, 'utf8'));
    const coverage = coveragePath ? JSON.parse(await readFile(coveragePath, 'utf8')) : undefined;
    migration = validateMigration(merged, baseline.features.map(feature => feature.id), coverage);
  } else if (mode !== 'invariants') {
    // Bootstrap is reviewed against the private migration baseline. Later
    // regeneration preserves identities from the checked-in generated current
    // catalog; it does not require a second handwritten feature manifest.
    const previous = await readFile(resolve(repositoryRoot, catalogPath), 'utf8').catch(() => undefined);
    if (!previous) fail('FIRST_GENERATION_REQUIRES_MIGRATION_BASELINE');
    const baseline = JSON.parse(previous);
    migration = validateMigration(merged, currentFeatureIds(baseline));
    if (previous !== stable(catalog)) {
      console.log(stable({ differences: catalogChanges(baseline, catalog) }).trim());
    }
  }
  if (evidencePath) await writeFile(evidencePath, stable({ scope: 'Private metadata correspondence; no operation execution', catalog, migration }));
  if (mode === 'invariants') {
    if (!evidencePath) fail('INVARIANT_PREPARATION_NEEDS_PRIVATE_OUTPUT');
    console.log(stable({ result: 'prepared-incomplete', operations: catalog.operations.length, migration: migration?.result,
      missing: migration?.missing.length, runtimeRegistrationComplete: false }).trim());
    return migration?.result === 'matched' ? 0 : 2;
  }
  if (!catalog.generation.runtimeRegistrationComplete || migration?.result === 'incomplete') fail('CATALOG_INCOMPLETE');
  const bytes = stable(catalog);
  if (mode === 'write') await writeFile(resolve(repositoryRoot, catalogPath), bytes);
  else if (await readFile(resolve(repositoryRoot, catalogPath), 'utf8').catch(() => '') !== bytes) {
    console.error('Run npm run generate:interaction-catalog and review the changes to docs/interaction-catalog.json.');
    fail('GENERATED_CATALOG_STALE');
  }
  console.log(stable({ result: 'pass', mode, operations: catalog.operations.length,
    featureBindings: new Set(catalog.operations.flatMap(operation => operation.featureBindings.map(binding => binding.featureId))).size,
    operationExecutionClaimed: false }).trim());
  return 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => {
    console.error(stable({ result: 'fail', code: error instanceof CatalogError ? error.code : 'CATALOG_GENERATION_FAILED' }).trim());
    process.exitCode = 1;
  });
}
