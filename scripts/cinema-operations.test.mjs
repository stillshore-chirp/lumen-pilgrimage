import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cinemaOperationAvailability, describeCinemaOperations } from '../src/coast/world/cinema/CinemaControls.ts';

const ready = { mode: 'arrival', samplePlaying: false, mainPlaying: false, loading: false,
  materialAvailable: true, duration: 30, sharedProjection: false, hasError: false };
const availability = (operation, patch = {}) => cinemaOperationAvailability({ ...ready, ...patch }, operation);

test('cinema distinguishes service, emergency, shared projection, loading and material conditions', () => {
  for (const [patch, code] of [
    [{mode:'service'},'cinema.service-mode'], [{mode:'emergency'},'cinema.emergency-inspection'],
    [{sharedProjection:true},'cinema.shared-projection'], [{loading:true},'cinema.material-loading'],
    [{materialAvailable:false},'cinema.material-not-loaded'],
  ]) {
    const result = availability('main-toggle', patch);
    assert.equal(result.enabled, false); assert.equal(result.reason.code, code);
    assert.ok(result.reason.message.length > 0); assert.ok(result.reason.recoveryCommandId);
  }
  assert.equal(availability('seek',{duration:0}).reason.code,'cinema.duration-unavailable');
  assert.equal(availability('sample-toggle',{mainPlaying:true}).reason.code,'cinema.main-playing');
  assert.equal(availability('sample-toggle',{materialAvailable:false}).enabled,true,'preview needs no local material');
});

test('blocked start retains stop/pause/close recovery, including loading or failed selection', () => {
  assert.equal(availability('sample-toggle',{samplePlaying:true,loading:true,mode:'emergency'}).enabled,true);
  for (const patch of [{mode:'service'},{mode:'emergency'},{sharedProjection:true}]) {
    assert.equal(availability('main-toggle',{...patch,mainPlaying:true}).enabled,true,'a pause remains available');
  }
  assert.equal(availability('main-toggle',{mainPlaying:true,loading:true}).reason.code,'cinema.material-loading',
    'preserve the existing UI loading gate while making it domain-owned');
  assert.equal(availability('files-open',{materialAvailable:false,mode:'emergency'}).enabled,true);
  for (const patch of [{materialAvailable:false,loading:true},{materialAvailable:false,hasError:true}]) {
    assert.equal(availability('files-close',patch).enabled,true);
  }
  assert.equal(availability('files-close',{materialAvailable:false}).reason.code,'cinema.no-material-to-close');
});

test('cinema safe metadata binds mode choices to all nine operation leaves and contains no state or private reader', () => {
  const catalog = describeCinemaOperations();
  assert.equal(catalog.length,6);
  assert.equal(new Set(catalog.flatMap(entry => entry.featureBindings.map(binding => binding.featureId))).size,9);
  const modes = catalog.find(entry => entry.id==='cinema.mode');
  assert.deepEqual(modes.options.map(option=>option.value),['arrival','screening','service','emergency']);
  assert.deepEqual(modes.featureBindings.map(binding=>binding.option),modes.options.map(option=>option.value));
  for (const entry of catalog) {
    assert.equal(entry.invokes,true);
    for (const field of ['value','read','status','error','readErrorDetailForUI','files']) assert.equal(field in entry,false);
    assert.ok(entry.source.startsWith('src/coast/world/cinema/CinemaControls.ts#'));
  }
});

test('service and emergency recover to the actual registered mode choice without choosing a value', async () => {
  const { registerHooks, stripTypeScriptTypes } = await import('node:module');
  const src = new URL('../src/', import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    if (specifier.endsWith('.css')) return { url: 'data:text/javascript,export {};', shortCircuit: true };
    const internal = context.parentURL?.startsWith(src) && specifier.startsWith('.') && !specifier.endsWith('.ts');
    return nextResolve(internal ? `${specifier}.ts` : specifier, context);
  }, load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (url.startsWith(src) && url.endsWith('.ts') && result.source) return { ...result, format: 'module',
      source: stripTypeScriptTypes(result.source.toString(), { mode: 'transform' }) };
    return result;
  } });
  try {
    const { createExplorationOperationCatalog } = await import('../src/coast/ui/ExplorationViews.ts');
    let calls = 0;
    const forbidden = () => { calls++; throw new Error('recovery target lookup read or invoked domain state'); };
    const port = new Proxy({}, { get: forbidden });
    const contextFunctions = ['time', 'setTime', 'quality', 'qualityPending', 'setQuality', 'fieldOfView', 'setFieldOfView',
      'canFly', 'flying', 'toggleFlight', 'posture', 'postureAvailability', 'setPosture', 'travel', 'lastPlace',
      'monitor', 'monitorLoading', 'monitorFailed', 'reloadMonitor', 'immersive', 'xrState', 'toggleXR', 'status'];
    const context = { ...Object.fromEntries(contextFunctions.map(name => [name, forbidden])),
      worldId: 'cinema', world: port, sound: port, sections: [], cinema: port };
    const { entries, registeredCommandIds } = createExplorationOperationCatalog(context);
    const registered = new Set(registeredCommandIds);
    for (const mode of ['service', 'emergency']) for (const operation of ['sample-toggle', 'main-toggle', 'seek']) {
      const result = availability(operation, { mode });
      assert.equal(result.enabled, false);
      const id = result.reason.recoveryCommandId;
      assert.equal(id, 'cinema.mode');
      assert.ok(registered.has(id), 'disabled recovery must resolve to an actual command');
      const choice = entries.find(entry => entry.id === id);
      assert.equal(choice?.kind, 'choice');
      assert.ok(choice.routes.length > 0, 'mode choice has an existing editor destination');
      assert.deepEqual(choice.options.map(option => option.value), ['arrival', 'screening', 'service', 'emergency']);
    }
    assert.equal(registered.has('cinema.mode.arrival'), false);
    assert.equal(registered.has('cinema.mode.screening'), false);
    assert.equal(calls, 0, 'lookup must not read or invoke a mode value');
  } finally { hook.deregister(); }
});

test('CinemaWorld exposes safe live state and owns pending, projection, close and retained-file lifetimes', async () => {
  const { registerHooks } = await import('node:module');
  const { Group, Object3D, PerspectiveCamera } = await import('three');
  const worldUrl = new URL('../src/coast/world/cinema/CinemaWorld.ts', import.meta.url).href;
  const fixtureKey = '__cinemaOperationsTestDomain';
  const previousFixture = Object.getOwnPropertyDescriptor(globalThis, fixtureKey);
  const previousContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const asset = { video: {}, durationSamples: 30 * 48000, videoStartSample: 0, program: { bed: [0,1], objects: [] } };
  const f = { group: () => new Group(), screen: () => new Object3D(), asset,
    open: async () => asset, players: [], contextCloses: 0, resumeCalls: 0 };
  Object.defineProperty(globalThis, fixtureKey, { configurable: true, value: f });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgent: 'CPU fixture' } });
  Object.defineProperty(globalThis, 'AudioContext', { configurable: true, value: class {
    state = 'suspended';
    resume() { f.resumeCalls++; this.state='running'; return Promise.resolve(); }
    close() { f.contextCloses++; return Promise.resolve(); }
  } });
  const prefix = `const f=globalThis.${fixtureKey};`;
  const modules = {
    './cinemaAmbience': 'export class CinemaAmbience { stopDemoCue(){} playDemoCue(){} screeningGain(){return 1} }',
    './cinemaAuditorium': prefix+'export function createCinemaAuditorium(){return {group:f.group(),setQuality(){},dispose(){}}}',
    './cinemaLighting': prefix+'export function createCinemaLighting(){return {screen:f.screen(),setFrame(){},setMode(){},setArtificialLightingMode(){},update(){},dispose(){},prepareRender(){}}}',
    './cinemaMovieVideo': 'export async function openCinemaMovieVideo(){return {dispose(){}}}',
    './cinemaPlayback': 'export function createCinemaPlayback(){}',
    './cinemaPreview': 'export function createCinemaPreview(){return {playing:false,start(){this.playing=true},stop(){this.playing=false},update(){},dispose(){}}}',
    './cinemaNavigation': 'export const cinemaNavigation={};',
    './cinemaDemo': 'export const cinemaDemo={};',
    './cinemaProgram': 'export const CINEMA_SAMPLE_RATE=48000;',
    './cinemaSource': prefix+'export async function openCinemaScreening(files){return f.open(files)}',
    './cinemaScreening': prefix+`export class CinemaScreeningPlayer {
      playing=false;position=0;error='';texture={};aspect=1;
      constructor(asset){this.asset=asset;f.players.push(this)}
      seek(seconds){this.position=seconds} setBlocked(blocked){if(blocked)this.playing=false}
      async play(){this.playing=true} pause(){this.playing=false} update(){} dispose(){this.playing=false}
    }`,
  };
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL===worldUrl && specifier in modules) return {
      url:'data:text/javascript,'+encodeURIComponent(modules[specifier]),shortCircuit:true,
    };
    const internal=context.parentURL?.startsWith(new URL('../src/',import.meta.url).href)
      && specifier.startsWith('.') && !specifier.endsWith('.ts');
    return nextResolve(internal?`${specifier}.ts`:specifier,context);
  } });
  let first, second;
  try {
    const { loadCinemaScene }=await import(worldUrl);
    hook.deregister();
    first=loadCinemaScene(); const c=first.cinemaControls;
    let notifications=0; const unsubscribe=c.subscribe(()=>notifications++);
    assert.equal(c.readScreening().available,false);
    f.open=async()=>{throw new Error('private-selected-film.wav invalid header')};
    await c.openScreening([]);
    assert.match(c.readErrorDetailForUI(),/private-selected-film/);
    assert.equal(JSON.stringify(c.readScreening()).includes('private-selected-film'),false);
    assert.equal(c.readScreening().status.code,'cinema.material-open-failed');
    assert.equal(c.availability('files-close').enabled,true);
    c.closeScreening(); assert.equal(c.readScreening().status.code,'cinema.material-not-loaded');
    let finish;
    f.open=()=>new Promise(resolve=>{finish=resolve});
    const loading=c.openScreening([]);
    assert.equal(c.readScreening().loading,true);
    assert.equal(c.availability('main-toggle').reason.code,'cinema.material-loading');
    c.closeScreening(); finish(asset); await loading;
    assert.equal(c.readScreening().available,false,'late selected material cannot undo close');
    f.open=async()=>asset; await c.openScreening([]);
    assert.equal(c.readScreening().available,true);
    await c.toggleScreening(); assert.equal(c.readScreening().playing,true);
    c.seekScreening(12); assert.equal(c.readScreening().position,12);
    first.world.theater.cinema.project({},1);
    assert.equal(c.readScreening().playing,false);
    assert.equal(c.availability('main-toggle').reason.code,'cinema.shared-projection');
    first.world.theater.cinema.project(null);
    c.setMode('service'); assert.equal(c.availability('main-toggle').reason.code,'cinema.service-mode');
    c.setMode('emergency'); assert.equal(c.availability('main-toggle').reason.code,'cinema.emergency-inspection');
    c.setMode('arrival');
    assert.ok(notifications>0); unsubscribe();
    first.world.dispose(); first=undefined;
    second=loadCinemaScene();
    assert.equal(second.cinemaControls.readScreening().available,true,'same-tab File bookmark is retained');
    assert.equal(second.cinemaControls.readScreening().position,12);
    await second.cinemaControls.toggleScreening();
    assert.equal(f.resumeCalls,1,'returning decoder unlocks audio synchronously before loading');
    assert.equal(f.players.at(-1).asset,asset);
    assert.equal(second.cinemaControls.readScreening().playing,true);
    second.cinemaControls.closeScreening();
    const count=notifications; second.world.update(1,new PerspectiveCamera());
    assert.equal(notifications,count,'retired world subscriptions do not receive replacement state');
  } finally {
    hook.deregister(); first?.world.dispose(); second?.world.dispose();
    for (const [key,descriptor] of [[fixtureKey,previousFixture],['AudioContext',previousContext],['navigator',previousNavigator]]) {
      if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
    }
  }
});
