import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, posix, win32 } from 'node:path';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import {
  CatalogError, catalogChanges, normalizeSourceInputPath, sanitizeOperation, sanitizeRoute, sanitizeSnapshot, mergeSnapshots,
  validateMigration, validateSourceReferences, validateDefinitionClosure, createPublicCatalog, sanitizeSceneInteraction, currentFeatureIds,
} from './exploration-catalog.mjs';

const operation = (patch = {}) => ({ id: 'fixture.toggle', kind: 'toggle', surface: 'command',
  featureBindings: [{ featureId: 'feature.toggle' }], adapter: 'fixture-adapter',
  source: 'src/Fixture.ts#defineFixture', invokes: true, ...patch });
const entry = patch => ({ ...operation(patch), routes: [{ kind: 'home' }] });
const snapshot = (entries, patch = {}) => ({ worldId: 'coast', registration: 'runtime',
  registeredCommandIds: [...new Set(entries.filter(x => ['command','readout','sensitive-readout','sender'].includes(x.surface)).map(x => x.id))], entries, ...patch });
const code = expected => error => error instanceof CatalogError && error.code === expected;

test('whitelist does not evaluate command/private/dynamic getters or serialize extra state', () => {
  let reads = 0;
  const raw = operation({ options: [{ value: 'static-option', label: '静的な選択肢' }] });
  for (const key of ['read','invoke','readSensitiveForUI','value','status','session','code','filename']) {
    Object.defineProperty(raw, key, { enumerable: true, get() { reads++; throw new Error('must not read'); } });
  }
  const clean = sanitizeOperation(raw);
  assert.equal(reads, 0);
  assert.deepEqual(clean.options, [{ value: 'static-option', label: '静的な選択肢' }]);
  assert.deepEqual(sanitizeOperation(operation({kind:'choice',options:[{value:'',label:'すべての部屋'}]})).options,
    [{value:'',label:'すべての部屋'}]);
  for (const key of ['read','invoke','readSensitiveForUI','value','status','session','code','filename']) assert.equal(key in clean, false);
  assert.equal(JSON.stringify(clean).includes('must not read'), false);
  const accessor = operation();
  Object.defineProperty(accessor, 'source', { get() { reads++; return '/private/source'; } });
  assert.throws(() => sanitizeOperation(accessor), code('METADATA_ACCESSOR_FORBIDDEN'));
  assert.equal(reads, 0);
  assert.throws(()=>sanitizeOperation(operation({kind:'choice',featureBindings:[{featureId:'feature.toggle',option:'unknown'}],
    options:[{value:'known',label:'Known'}]})),code('CHOICE_BINDING_OPTION_MISSING'));
});

test('readonly and sensitive readouts cannot masquerade as actionable or public text values', () => {
  assert.throws(() => sanitizeOperation(operation({ kind:'output' })), code('READOUT_CANNOT_INVOKE'));
  assert.throws(() => sanitizeOperation(operation({ kind:'text', surface:'sensitive-readout', invokes:false })), code('SENSITIVE_READOUT_INVALID'));
  const readonly = sanitizeOperation(operation({ kind:'text', surface:'sensitive-readout', invokes:false, sensitive:true }));
  assert.equal(readonly.invokes, false); assert.equal(readonly.sensitive, true);
});

test('routes exclude private values and distinguish real UIRoutes from scene/history surfaces', () => {
  const route = { kind:'browser-preparation', task:'capture', resume:'watch' };
  Object.defineProperty(route,'code',{get(){throw new Error('private route input');},enumerable:true});
  assert.deepEqual(sanitizeRoute(route),{kind:'browser-preparation',task:'capture',resume:'watch'});
  assert.deepEqual(sanitizeRoute({kind:'equipment',page:'devices',roomId:''}),{kind:'equipment',page:'devices',roomId:''});
  assert.throws(()=>sanitizeRoute({kind:'scene-context'}),code('ROUTE_KIND_INVALID'));
  assert.throws(()=>sanitizeRoute({kind:'travel',worldId:'/private/world'}),code('ROUTE_WORLD_INVALID'));
  assert.throws(()=>sanitizeOperation(operation({source:'/private/Fixture.ts#defineFixture'})),code('METADATA_TEXT_INVALID'));
  assert.throws(()=>sanitizeSnapshot(snapshot([entry({})],{worldId:'unsupported'})),code('SNAPSHOT_WORLD_INVALID'));
  assert.throws(()=>sanitizeOperation(operation({surface:'scene-input'})),code('SURFACE_KIND_MISMATCH'));
});

test('actual command registration and candidate destinations are checked independently of matching IDs', () => {
  const merged=mergeSnapshots([snapshot([entry({})],{registeredCommandIds:[]})]);
  assert.equal(merged.issues[0].code,'OPERATION_NOT_REGISTERED');
  const unreachable=mergeSnapshots([snapshot([{...entry({}),routes:[]}])]);
  assert.equal(unreachable.issues[0].code,'VIEW_DESTINATION_MISSING');
  const orphan=mergeSnapshots([snapshot([],{registeredCommandIds:['orphan.command']})]);
  assert.equal(orphan.issues[0].code,'REGISTERED_COMMAND_UNDESCRIBED');
  assert.throws(()=>mergeSnapshots([snapshot([entry({}),entry({})])]),code('DUPLICATE_OPERATION_IN_WORLD'));
  const scene={...entry({id:'scene',kind:'scene-input',surface:'scene-input'}),routes:[]};
  const falseCommand=mergeSnapshots([snapshot([scene],{registeredCommandIds:['scene']})]);
  assert.equal(falseCommand.issues[0].code,'EXTERNAL_OPERATION_REGISTERED_AS_COMMAND');
});

test('same definition across worlds is merged but conflicting kinds fail', () => {
  const shared=mergeSnapshots([snapshot([entry({})]),snapshot([entry({})],{worldId:'lake'})]);
  assert.equal(shared.operations.length,1);assert.equal(shared.operations[0].contexts.length,2);
  assert.throws(()=>mergeSnapshots([snapshot([entry({})]),snapshot([entry({kind:'range'})],{worldId:'lake'})]),code('CONFLICTING_OPERATION_DEFINITION'));
});

test('diagnostics distinguish source drift from added, modified and missing operation identities', () => {
  const before = { sourceInputs: [{ path: 'src/Fixture.ts', sha256: 'old' }],
    operations: [operation(), operation({ id: 'old' })] };
  const after = { sourceInputs: [{ path: 'src/Fixture.ts', sha256: 'new' }], operations: before.operations };
  assert.deepEqual(catalogChanges(before, after), {
    inputs: { added: [], changed: ['src/Fixture.ts'], removed: [] },
    operations: { added: [], changed: [], removed: [] },
  });
  after.operations = [operation({ adapter: 'another-adapter' }), operation({ id: 'new' })];
  assert.deepEqual(catalogChanges(before, after).operations,
    { added: ['new'], changed: ['fixture.toggle'], removed: ['old'] });
  before.sourceInputs[0].path = '../outside.ts';
  assert.throws(() => catalogChanges(before, after), code('INVALID_CATALOG_IDENTITY'));
});

test('migration separates missing, additional, orphan, duplicate and composed static parts', () => {
  const approve=entry({id:'approve',featureBindings:[{featureId:'feature.approval',option:'allow'}]});
  const reject=entry({id:'reject',featureBindings:[{featureId:'feature.approval',option:'reject'}]});
  const extra=entry({id:'new.command',featureBindings:[]});
  const merged=mergeSnapshots([snapshot([approve,reject,extra])]);
  const result=validateMigration(merged,['feature.approval','feature.missing']);
  assert.deepEqual(result.missing,['feature.missing']);assert.deepEqual(result.additionalOperations,['new.command']);
  assert.equal(result.duplicates.length,0);assert.equal(result.covered,1);
  const duplicate=mergeSnapshots([snapshot([approve,entry({id:'second-allow',featureBindings:approve.featureBindings})])]);
  assert.equal(validateMigration(duplicate,['feature.approval']).duplicates.length,1);
  const orphan=validateMigration(mergeSnapshots([snapshot([entry({})])]),[]);
  assert.deepEqual(orphan.orphans,['feature.toggle']);
  assert.throws(()=>validateMigration(merged,['approval','approval']),code('BASELINE_ID_DUPLICATE'));
  const coverageGap=validateMigration(merged,['feature.approval'],{features:[]});
  assert.deepEqual(coverageGap.semanticIssues,[{code:'COVERAGE_FEATURE_MISSING',featureId:'feature.approval'}]);
});

test('handoff/readout/scene meaning checks do not turn a non-null case ID into execution proof', () => {
  const missingHandoff=mergeSnapshots([snapshot([entry({browserPreparation:'capture'})])]);
  assert.equal(missingHandoff.issues[0].code,'HANDOFF_DESTINATION_MISSING');
  const coverage={features:[{feature_id:'feature.toggle',parameter_binding:{kind:'output'},
    xr_case_or_handoff:{kind:'browser-handoff',task:'capture'},destination:{kind:'scene'}}]};
  const result=validateMigration(mergeSnapshots([snapshot([entry({})])]),['feature.toggle'],coverage);
  assert.deepEqual(result.semanticIssues.map(x=>x.code),['CONTROL_KIND_MISMATCH','READONLY_BINDING_MISMATCH','HANDOFF_BINDING_MISMATCH','SCENE_BINDING_MISMATCH']);
  assert.equal(result.result,'incomplete');assert.match(result.evidenceBoundary,/no operation/);
  const scene={...entry({id:'input',kind:'scene-input',surface:'scene-input',
    featureBindings:[{featureId:'feature.toggle',option:'scene'}]}),routes:[]};
  const workspace=entry({featureBindings:[{featureId:'feature.toggle',option:'workspace'}]});
  const scenePlan={features:[{feature_id:'feature.toggle',destination:{kind:'scene'}}]};
  assert.equal(validateMigration(mergeSnapshots([snapshot([workspace])]),['feature.toggle'],scenePlan).result,'incomplete');
  assert.equal(validateMigration(mergeSnapshots([snapshot([workspace,scene])]),['feature.toggle'],scenePlan).result,'matched');
  assert.equal(validateMigration(mergeSnapshots([snapshot([entry({}),scene])]),['feature.toggle'],scenePlan).result,'incomplete');
});

test('source closure requires every composed part, static option and additional operation', () => {
  const allow=entry({id:'approval.allow',featureBindings:[{featureId:'approval',option:'allow'}]});
  const reject=entry({id:'approval.reject',featureBindings:[{featureId:'approval',option:'reject'}]});
  const verify=entry({id:'approval.verification',kind:'text',surface:'sensitive-readout',sensitive:true,invokes:false,
    featureBindings:[{featureId:'approval',option:'verification'}]});
  const added=entry({id:'approval.cancel',featureBindings:[]});
  const choice=entry({id:'choice',kind:'choice',options:[{value:'a',label:'A'},{value:'b',label:'B'}],featureBindings:[]});
  const definitions=[snapshot([allow,reject,verify,added,choice],{registration:'definition-only',registeredCommandIds:[]})];
  const partial=[snapshot([allow])];
  // Feature-level coverage alone would accept the incomplete approval flow.
  assert.equal(validateMigration(mergeSnapshots(partial),['approval']).result,'matched');
  const missing=validateDefinitionClosure(partial,definitions);
  assert.equal(missing.result,'incomplete');assert.equal(missing.issues.length,4);
  const bad=[snapshot([allow,{...reject,featureBindings:[{featureId:'approval'}]},
    {...verify,sensitive:undefined,surface:'readout'},added,{...choice,options:[{value:'a',label:'A'}]}])];
  assert.deepEqual(validateDefinitionClosure(bad,definitions).issues.map(x=>x.code),[
    'SOURCE_BINDING_PART_MISSING','SOURCE_OPERATION_SEMANTICS_MISMATCH','SOURCE_STATIC_OPTION_MISSING']);
  const complete=validateDefinitionClosure([snapshot([allow,reject,verify,added,choice])],definitions);
  assert.equal(complete.result,'matched');assert.equal(complete.matchedOperations,5);
  assert.equal(validateDefinitionClosure(definitions,definitions).matchedOperations,0);
});

test('source scene metadata keeps direct effects separate from matching local section routes', () => {
  let calls=0;
  const interaction={targetId:'fixture',trigger:'interact',effect:{kind:'direct'},
    reach:{metric:'horizontal-point',maxDistance:.95,conditions:['inside-room'],roomIds:['01']}};
  for (const target of [interaction,interaction.effect,interaction.reach]) {
    Object.defineProperty(target,'value',{enumerable:true,get(){calls++;throw new Error('live scene state');}});
  }
  const clean=sanitizeSceneInteraction(interaction);
  assert.equal(calls,0);assert.equal('value' in clean,false);assert.equal('value' in clean.reach,false);
  const direct={...entry({id:'residence.local.fixture',kind:'scene-input',surface:'scene-input',sceneInteraction:clean}),routes:[]};
  assert.equal(mergeSnapshots([snapshot([direct])]).issues.length,0);
  assert.throws(()=>sanitizeSnapshot(snapshot([{...direct,routes:[{kind:'home'}]}])),code('DIRECT_INPUT_CANNOT_OPEN_VIEW'));
  const open={...direct,sceneInteraction:{...clean,effect:{kind:'opens-section',sectionId:'washer'}},
    routes:[{kind:'device',sectionId:'washer',entry:'local'}]};
  assert.equal(sanitizeSnapshot(snapshot([open])).entries[0].routes[0].entry,'local');
  assert.throws(()=>sanitizeSnapshot(snapshot([{...open,routes:[{kind:'device',sectionId:'washer',entry:'remote'}]}])),code('SCENE_SECTION_ROUTE_MISMATCH'));
  const changed={...direct,sceneInteraction:{...clean,reach:{...clean.reach,maxDistance:2}}};
  assert.deepEqual(validateDefinitionClosure([snapshot([changed])],[snapshot([direct],{registration:'definition-only'})]).issues.map(issue=>issue.code),
    ['SOURCE_SCENE_METADATA_MISMATCH']);
});

test('source references verify current repository module/symbol and content hash', async () => {
  const repository=fileURLToPath(new URL('..',import.meta.url));
  const [current]=await validateSourceReferences([operation({source:'src/coast/ResidenceControlTypes.ts#describeResidenceControls'})],repository);
  assert.equal(current.path,'src/coast/ResidenceControlTypes.ts');
  const bytes=await readFile(new URL('../src/coast/ResidenceControlTypes.ts',import.meta.url));
  assert.equal(current.sha256,createHash('sha256').update(bytes).digest('hex'));
  await assert.rejects(validateSourceReferences([operation({source:'src/coast/ResidenceControlTypes.ts#missingSymbol'})],repository),code('SOURCE_SYMBOL_MISSING'));
  await assert.rejects(validateSourceReferences([operation({source:'src/Missing.ts#defineFixture'})],repository),code('SOURCE_PATH_MISSING'));
});

test('source input identities normalize Windows and POSIX paths without admitting repository escapes', async () => {
  for (const [paths, root] of [[win32, 'C:\\repo'], [posix, '/repo']]) {
    assert.equal(normalizeSourceInputPath(paths.relative(root, paths.join(root, 'src/coast/CoastControls.ts'))), 'src/coast/CoastControls.ts');
    for (const input of [paths.join(root, '..', 'outside.ts'), paths.join(root, 'scripts/outside.mjs'),
      paths.join(root, 'src', '..', '..', 'outside.ts')]) {
      assert.throws(() => normalizeSourceInputPath(paths.relative(root, input)), code('SOURCE_INPUT_OUTSIDE_REPOSITORY'));
    }
  }
  for (const path of ['/src/private.ts', 'C:\\src\\private.ts', '\\\\server\\src\\private.ts', '../src/private.ts',
    '..\\src\\private.ts', 'src/../../private.ts', 'src\\..\\..\\private.ts']) {
    assert.throws(() => normalizeSourceInputPath(path), code('SOURCE_INPUT_OUTSIDE_REPOSITORY'));
  }
  const repository = fileURLToPath(new URL('..', import.meta.url));
  const input = resolve(repository, 'src/coast/ResidenceControlTypes.ts');
  const catalog = await createPublicCatalog([], { root: repository, inputs: [input] });
  assert.ok(catalog.sourceInputs.some(source => source.path === 'src/coast/ResidenceControlTypes.ts'));
  await assert.rejects(createPublicCatalog([], { root: repository, inputs: [resolve(repository, '../outside.ts')] }),
    code('SOURCE_INPUT_OUTSIDE_REPOSITORY'));
});

test('empty or unchecked runtime contexts cannot produce a complete current catalog', async () => {
  const empty=['coast','overlook','residence','cinema','atrium','lake','sidereal','kasumi','sender'].map(worldId=>snapshot([],{worldId}));
  const unchecked=await createPublicCatalog(empty);
  assert.equal(unchecked.generation.runtimeRegistrationComplete,false);
  assert.equal(unchecked.sourceDefinitionClosure.result,'not-checked');
  const vacuous=await createPublicCatalog(empty,{definitions:empty});
  assert.equal(vacuous.sourceDefinitionClosure.result,'matched');
  assert.equal(vacuous.generation.runtimeRegistrationComplete,false);
  assert.throws(()=>currentFeatureIds(vacuous),code('CURRENT_CATALOG_NOT_COMPLETE'));
  const previous={schemaVersion:1,generation:{runtimeRegistrationComplete:true},operations:[
    operation({featureBindings:[{featureId:'approval',option:'allow'}]}),
    operation({featureBindings:[{featureId:'approval',option:'reject'}]})]};
  assert.deepEqual(currentFeatureIds(previous),['approval']);
  const removed=validateMigration(mergeSnapshots([snapshot([])]),currentFeatureIds(previous));
  assert.deepEqual(removed.missing,['approval']);
});

test('real registry catalog excludes command state and private readers', async () => {
  const src=new URL('../src/',import.meta.url).href;
  const hook=registerHooks({resolve(specifier,context,nextResolve){
    const internal=context.parentURL?.startsWith(src)&&specifier.startsWith('.')&&!specifier.endsWith('.ts');
    return nextResolve(internal?`${specifier}.ts`:specifier,context);
  }});
  try {
    const {ExplorationRegistry}=await import('../src/coast/ui/ExplorationRegistry.ts');
    const registry=new ExplorationRegistry();let calls=0;
    const command={id:'fixture.toggle',activation:'none',
      get semantics(){calls++;throw new Error('dynamic semantics');},
      read(){calls++;throw new Error('live state');},invoke(){calls++;throw new Error('operation');},
      readSensitiveForUI(){calls++;throw new Error('private reader');}};
    const descriptor=operation();
    Object.defineProperty(descriptor,'value',{enumerable:true,get(){calls++;throw new Error('private field');}});
    registry.define(command,descriptor,[{kind:'home'}]);
    const sceneMetadata={targetId:'fixture',trigger:'interact',effect:{kind:'direct'},
      reach:{metric:'horizontal-point',maxDistance:1,conditions:[]}};
    Object.defineProperty(sceneMetadata.reach,'value',{enumerable:true,get(){calls++;throw new Error('private reach state');}});
    registry.describe(operation({id:'scene.fixture',kind:'scene-input',surface:'scene-input',sceneInteraction:sceneMetadata}),[]);
    const raw=registry.catalog();
    const clean=sanitizeSnapshot(snapshot(raw));
    assert.equal(calls,0);assert.equal(clean.entries.length,2);
    assert.equal('value' in clean.entries[0],false);
    assert.equal('value' in clean.entries[1].sceneInteraction.reach,false);
  } finally {hook.deregister();}
});

test('real sender command factory supplies static identity without touching its controller', async () => {
  const src=new URL('../src/',import.meta.url).href;
  const hook=registerHooks({resolve(specifier,context,nextResolve){
    const internal=context.parentURL?.startsWith(src)&&specifier.startsWith('.')&&!specifier.endsWith('.ts');
    return nextResolve(internal?`${specifier}.ts`:specifier,context);
  }});
  try {
    const {createMonitorSenderCommands,monitorSenderOperationDescriptors}=await import('../src/monitor/monitorCommands.ts');
    let calls=0;
    const controller=new Proxy({}, {get(){calls++;throw new Error('controller must stay unread');}});
    const commands=createMonitorSenderCommands(controller);
    const raw={worldId:'sender',registration:'runtime',registeredCommandIds:commands.map(command=>command.id),
      entries:monitorSenderOperationDescriptors.map(descriptor=>({...sanitizeOperation(descriptor),routes:[]}))};
    const merged=mergeSnapshots([raw]);
    assert.equal(calls,0);assert.equal(merged.issues.length,0);
    const parts=merged.operations.flatMap(op=>op.featureBindings.filter(binding=>binding.featureId==='sender.approval').map(binding=>binding.option));
    assert.deepEqual(parts.toSorted(),['allow','reject','verification']);
    assert.equal(merged.operations.filter(op=>op.surface==='sensitive-readout').every(op=>!op.invokes&&op.sensitive),true);
  } finally {hook.deregister();}
});
