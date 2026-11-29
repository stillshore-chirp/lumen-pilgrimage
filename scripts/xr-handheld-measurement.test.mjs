import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { installXRHandheldMeasurement, summarizeXRHandheldTrials } from './xr-handheld-measurement.mjs';

function setup(options = {}) {
  const context = createContext({ Event, EventTarget });
  runInContext(`
    let clock=10; globalThis.performance={now:()=>++clock};
    class Canvas extends EventTarget {localName='canvas';namespaceURI='http://www.w3.org/1999/xhtml';}
    class GL {
      FRAMEBUFFER=1; DRAW_FRAMEBUFFER=2; READ_FRAMEBUFFER=3; calls=[]; fail=null; optimizedOut=new Set();
      invoke(name,args){this.calls.push({name,args,self:this});if(this.fail===name)throw new Error('native-sentinel');return name+'-result';}
      drawElements(...a){return this.invoke('drawElements',a);} drawArrays(...a){return this.invoke('drawArrays',a);}
      drawElementsInstanced(...a){return this.invoke('drawElementsInstanced',a);} drawArraysInstanced(...a){return this.invoke('drawArraysInstanced',a);}
      viewport(...a){return this.invoke('viewport',a);} bindFramebuffer(...a){return this.invoke('bindFramebuffer',a);}
      useProgram(...a){return this.invoke('useProgram',a);} linkProgram(...a){return this.invoke('linkProgram',a);} deleteProgram(...a){return this.invoke('deleteProgram',a);}
      getUniformLocation(p,n){this.invoke('getUniformLocation',[p,n]);return this.optimizedOut.has(n)?null:{p,n};}
      uniformMatrix4fv(...a){return this.invoke('uniformMatrix4fv',a);}
      getParameter(){throw new Error('synchronous-query-forbidden');} getUniform(){throw new Error('synchronous-query-forbidden');}
    }
    const listeners=new Set();
    const source={handedness:'left',gripSpace:{},targetRaySpace:{}};
    const session={inputSources:[source],makeFrame:()=>({getViewerPose:()=>({}),getPose:space=>({transform:{matrix:space===source.gripSpace?[1,0,0,0,0,1,0,0,0,0,1,0,-.3,1.2,-.7,1]:[1,0,0,0,0,1,0,0,0,0,1,0,-.1,1.5,-.1,1]}})})};
    globalThis.window={xrFixture:{frames:0,session,observeInput:f=>{listeners.add(f);return()=>listeners.delete(f);}}};
    globalThis.navigator={xr:{requestSession:async()=>session}};
    globalThis.document={
      createElement(name){if(this!==document)throw new TypeError('document-sentinel');const c=new Canvas();c.localName=name;return c;},
      createElementNS(namespace,name){if(this!==document)throw new TypeError('document-sentinel');if(name==='invalid:qualified:name')throw new TypeError('namespace-sentinel');this.lastArgs=[...arguments];const c=new Canvas();c.namespaceURI=namespace;c.localName=name;return c;}
    }; globalThis.WebGL2RenderingContext=GL;
    globalThis.fireInput=value=>{for(const listener of listeners)listener({sequence:1,at:performance.now(),side:'left',sourceOrdinal:1,sessionEpoch:1,...value});};
  `, context);
  runInContext(`(${installXRHandheldMeasurement.toString()})(${JSON.stringify(options)})`, context);
  const api = context.window.xrHandheldMeasurement, canvas = options.namespace
    ? context.document.createElementNS('http://www.w3.org/1999/xhtml', 'canvas') : context.document.createElement('canvas');
  const gl = runInContext('new WebGL2RenderingContext()', context); gl.canvas = canvas;
  const main = {}, width = options.eyeWidth ?? 320, height = options.eyeHeight ?? 480;
  const state = { frameId: 1, inputEpoch: 4, presentationEpoch: 5, sessionEpoch: 1, worldRevision: 2,
    open: true, panelVisible: true, opacity: 1, hitReady: true, textureVersion: 1, uploadedVersion: 1,
    feedback: 'idle', targetId: null, semanticRevision: 1, targets: [{ id: 'settings.sound.environment', selected: false }] };
  const panel = context.document.createElement('canvas');
  const dispatch = (type, value) => (type === 'lumen-xr-menu-observation' ? panel : canvas)
    .dispatchEvent(Object.assign(new Event(type), { detail: { ...state, ...value } }));
  const eye = number => { gl.bindFramebuffer(gl.FRAMEBUFFER, main); gl.viewport(number * width, 0, width, height); };
  const menu = (detail = {}) => {
    const handheld = { ...state, ...detail }; delete handheld.open; delete handheld.targets;
    delete handheld.textureVersion; delete handheld.uploadedVersion; delete handheld.worldRevision;
    dispatch('lumen-xr-menu-observation', { phase: 'draw', ...detail, handheld });
  };
  const frame = (phase, detail) => dispatch('lumen-xr-frame-observation', { phase, ...detail });
  if (!options.skipRegistration) {
    eye(0); frame('before'); for (let i = 0; i < 2; i++) { eye(i); gl.drawElements(); } frame('after');
    frame('before'); for (let i = 0; i < 2; i++) { eye(i); gl.drawElements(); menu({}); } frame('after');
  }
  const matrix = number => runInContext(`new Float32Array(16).fill(${number})`, context);
  const next = () => { ++context.window.xrFixture.frames; state.frameId++; state.textureVersion++; state.uploadedVersion++; frame('before'); };
  return { context, api, canvas, panel, gl, main, state, eye, menu, frame, matrix, next, input: context.fireInput };
}

test('self-contained collector requires synthetic fixture and excludes arbitrary text from output', () => {
  const vm = createContext({ window: {} });
  assert.throws(() => runInContext(`(${installXRHandheldMeasurement.toString()})()`, vm), /Synthetic XR/);
  const h = setup(); h.menu({ label: 'PRIVATE_SENTINEL', code: 'PRIVATE_SENTINEL' });
  assert.equal(JSON.stringify(h.api.read()).includes('PRIVATE_SENTINEL'), false);
  assert.equal(h.api.read().matrices, null, 'Geometry snapshots are absent from the minimal response collector');
  h.api.dispose(); h.api.dispose(); assert.equal(h.context.window.xrHandheldMeasurement, undefined);
});

test('registration requires real submissions rather than menu callbacks alone', () => {
  const h = setup({ skipRegistration: true });
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.menu({}); }
  assert.throws(() => h.api.arm({ operation: 'menu-open', role: 'left' }), /not been registered/);
});

test('HTML namespace canvas connects main events and keeps namespace this/arguments/return/throw transparent', () => {
  const h = setup({ namespace: true }), doc = h.context.document, option = {};
  const canvas = doc.createElementNS('http://www.w3.org/1999/xhtml', 'canvas', option);
  assert.equal(canvas.namespaceURI, 'http://www.w3.org/1999/xhtml'); assert.equal(doc.lastArgs[2], option);
  assert.throws(() => doc.createElementNS.call({}, 'http://www.w3.org/1999/xhtml', 'canvas'), /document-sentinel/);
  assert.throws(() => doc.createElementNS('http://www.w3.org/1999/xhtml', 'invalid:qualified:name'), /namespace-sentinel/);
  h.api.arm({ operation: 'menu-open', role: 'left' });
  h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); }
  h.frame('after'); assert.equal(h.api.read().sample.status, 'complete');
});

test('geometry observation records actual getPose calls without rewriting pose or hiding reference mismatch', async () => {
  const h = setup({ geometry: true }), session = await h.context.navigator.xr.requestSession();
  const source = session.inputSources[0], frame = session.makeFrame(), a = {}, b = {};
  frame.getViewerPose(a); const grip = frame.getPose(source.gripSpace, a), ray = frame.getPose(source.targetRaySpace, b);
  const observation = h.api.read();
  assert.equal(observation.referenceAudit.mismatches, 1); assert.equal(observation.referenceAudit.unknown, 0);
  assert.equal(observation.inputPoses['left:gripSpace'].matrix[12], grip.transform.matrix[12]);
  assert.equal(observation.inputPoses['left:targetRaySpace'].matrix[14], ray.transform.matrix[14]);
  assert.notEqual(observation.inputPoses['left:gripSpace'].referenceOrdinal, observation.inputPoses['left:targetRaySpace'].referenceOrdinal);
});

test('open requires actual positive-opacity same-frame stereo draws and keeps full/hit stages separate', () => {
  const h = setup(), token = h.api.arm({ operation: 'menu-open', role: 'left' });
  h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  h.eye(0); h.gl.drawElements(); h.menu({ opacity: 0 });
  h.eye(1); h.gl.drawElements(); h.menu({ opacity: 0 });
  assert.equal(h.api.read().sample.status, 'missing');
  h.eye(0); h.gl.drawElements(); h.menu({ opacity: .2, hitReady: false });
  assert.equal(h.api.read().sample.status, 'missing');
  h.eye(1); h.gl.drawArrays(); h.menu({ opacity: .2, hitReady: false });
  h.frame('after'); let result = h.api.read().sample;
  assert.equal(result.status, 'complete'); assert.equal(result.fullOpacity.at, null); assert.equal(result.hitReady.at, null);
  assert.equal(result.nativeEventTiming, null); assert.ok(result.response.delayMs > 0);
  h.next(); for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); }
  h.frame('after'); result = h.api.finish(token).sample;
  assert.ok(result.fullOpacity.at > result.response.at && result.hitReady.at >= result.fullOpacity.at);
  assert.throws(() => h.api.finish(token), /stale/);
});

test('close uses actual world submissions to registered target and ignores READ/offscreen/frame-only draws', () => {
  const h = setup(); h.api.arm({ operation: 'menu-close', role: 'left' });
  h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  const closed = { open: false, panelVisible: false }; h.frame('before', closed);
  h.eye(0); h.gl.bindFramebuffer(h.gl.DRAW_FRAMEBUFFER, {}); h.gl.drawElements(); h.frame('after', closed);
  assert.equal(h.api.read().sample.status, 'missing');
  h.next(); h.eye(0); h.frame('before', closed); h.eye(0); h.gl.bindFramebuffer(h.gl.READ_FRAMEBUFFER, {}); h.gl.drawElements();
  assert.equal(h.api.read().sample.status, 'missing');
  h.eye(1); h.gl.drawArraysInstanced();
  assert.equal(h.api.read().sample.status, 'missing', 'Both actual eyes need the current after-state boundary');
  h.frame('after', closed);
  h.frame('after'); assert.equal(h.api.read().sample.status, 'complete'); assert.equal(h.api.read().sample.closeAfter, true);
});

test('close cannot combine old/new epochs, mixed frames or an unregistered replacement target', () => {
  const h = setup(); h.api.arm({ operation: 'menu-close', role: 'left' }); h.input({ kind: 'button', button: 4, pressed: true });
  h.next(); const closed = { open: false, panelVisible: false }; h.eye(0); h.frame('before', closed); h.eye(0); h.gl.drawElements();
  h.next(); h.frame('before', { ...closed, presentationEpoch: 6 }); h.eye(1); h.gl.drawElements();
  h.frame('after', { ...closed, presentationEpoch: 6 }); assert.equal(h.api.read().sample.status, 'missing');
  h.gl.bindFramebuffer(h.gl.DRAW_FRAMEBUFFER, {}); h.gl.drawElements(); assert.equal(h.api.read().sample.status, 'missing');
  h.eye(0); h.gl.drawElements(); h.frame('after', { ...closed, presentationEpoch: 7 });
  assert.equal(h.api.read().sample.status, 'missing', 'Stale after-state cannot establish the current close epoch');
});

test('hover and confirmation require their semantic feedback and an uploaded changed texture', () => {
  for (const role of ['left', 'right']) for (const operation of ['hover-feedback', 'trigger-confirm']) {
    const h = setup(), targetId = 'settings.sound.environment'; h.api.arm({ operation, role, targetId, expectedSelected: operation === 'trigger-confirm' ? true : null });
    h.input({ side: role === 'left' ? 'right' : 'left', kind: operation === 'hover-feedback' ? 'pose' : 'select', space: 'targetRaySpace' }); h.next();
    const changed = { feedback: 'hover', targetId, semanticRevision: 2, targets: [{ id: targetId, selected: true }] };
    for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({ ...changed, uploadedVersion: 1 }); }
    assert.equal(h.api.read().sample.status, 'missing');
    for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu(changed); }
    h.frame('after'); assert.equal(h.api.read().sample.status, 'complete');
  }
});

test('second matching input invalidates one event sample instead of mixing event spans', () => {
  const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
  h.input({ kind: 'button', button: 4, pressed: true }); h.input({ sequence: 2, kind: 'button', button: 4, pressed: true });
  assert.equal(h.api.read().sample.status, 'invalid'); assert.equal(h.api.read().sample.reason, 'competing-input');
});

test('fixture session ordinals and product session epochs retain their separate meanings', () => {
  const h = setup(); h.state.sessionEpoch = 42; h.frame('before');
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); } h.frame('after');
  h.api.arm({ operation: 'menu-open', role: 'left' }); h.input({ kind: 'button', button: 4, pressed: true, sessionEpoch: 7 });
  h.next(); for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({ sessionEpoch: 42 }); }
  h.frame('after'); const result = h.api.read().sample;
  assert.equal(result.status, 'complete'); assert.equal(result.input.fixtureSessionEpoch, 7); assert.equal(result.response.sessionEpoch, 42);
});

test('actual GL program mirror retains cached projection across eyes and copies actual upload range', () => {
  const h = setup({ geometry: true }), p = {}; h.gl.useProgram(p);
  const projection = h.gl.getUniformLocation(p, 'projectionMatrix'), view = h.gl.getUniformLocation(p, 'viewMatrix');
  const source = Array(3).fill(99).concat(Array(16).fill(1 / 3)); h.gl.uniformMatrix4fv(projection, false, source, 3, 0); source.fill(9);
  h.next(); h.eye(0); h.gl.uniformMatrix4fv(view, false, h.matrix(2)); h.gl.drawElements();
  h.eye(1); h.gl.uniformMatrix4fv(view, false, h.matrix(3)); h.gl.drawArrays();
  const result = h.api.read(), left = result.matrices['0:projectionMatrix'], right = result.matrices['1:projectionMatrix'];
  assert.equal(right.values[0], Math.fround(1 / 3)); assert.equal(left.uploadSequence, right.uploadSequence);
  assert.equal(right.uploadFrame, 1); assert.equal(right.frame, 2); assert.equal(right.sourceOffset, 3); assert.equal(right.sourceLength, 16);
  assert.equal(right.programOrdinal, result.matrices['1:viewMatrix'].programOrdinal);
  assert.equal(right.drawSequence, result.matrices['1:viewMatrix'].drawSequence);
});

test('matrix observations never mix programs, relink generations, unknown values or stale eyes', () => {
  const h = setup({ geometry: true }), a = {}, b = {};
  h.gl.useProgram(a); h.gl.uniformMatrix4fv(h.gl.getUniformLocation(a, 'projectionMatrix'), false, h.matrix(2));
  h.gl.uniformMatrix4fv(h.gl.getUniformLocation(a, 'viewMatrix'), false, h.matrix(3)); h.eye(0); h.gl.drawElements();
  h.gl.useProgram(b); const loc = h.gl.getUniformLocation(b, 'projectionMatrix'); h.gl.uniformMatrix4fv(loc, false, h.matrix(5)); h.gl.drawElements();
  assert.equal(h.api.read().matrices['0:projectionMatrix'].values[0], 2, 'Complete pair stays from one actual draw in this frame');
  h.next(); h.gl.drawElements(); assert.equal(h.api.read().matrices['0:projectionMatrix'].values[0], 5);
  assert.equal(h.api.read().matrices['0:viewMatrix'].values, null);
  h.gl.linkProgram(b); assert.equal(h.api.read().matrices['0:projectionMatrix'].reason, 'program-retired');
  h.gl.uniformMatrix4fv(loc, false, h.matrix(6)); h.gl.drawElements(); assert.equal(h.api.read().matrices['0:projectionMatrix'].values, null);
  const fresh = h.gl.getUniformLocation(b, 'projectionMatrix'); h.gl.uniformMatrix4fv(fresh, false, h.matrix(7)); h.gl.drawElements();
  assert.equal(h.api.read().matrices['0:projectionMatrix'].values[0], 7); h.gl.deleteProgram(b);
  assert.equal(h.api.read().matrices['0:projectionMatrix'].values, null);
});

test('invalid matrix sources remain null and wrappers retain native argument/return/exception behavior', () => {
  const h = setup({ geometry: true }), p = {}; assert.equal(h.gl.useProgram(p), 'useProgram-result');
  const loc = h.gl.getUniformLocation(p, 'projectionMatrix');
  assert.equal(h.gl.uniformMatrix4fv(loc, true, h.matrix(1)), 'uniformMatrix4fv-result'); h.eye(0); h.gl.drawElements();
  assert.equal(h.api.read().matrices['0:projectionMatrix'].values, null);
  const source = h.matrix(3); h.gl.uniformMatrix4fv(loc, false, source, 0, 16);
  const call = h.gl.calls.at(-1); assert.equal(call.self, h.gl); assert.equal(call.args[0], loc); assert.equal(call.args[2], source);
  h.gl.fail = 'drawElements'; const before = h.api.read().audit.draws; assert.throws(() => h.gl.drawElements(), /native-sentinel/);
  assert.equal(h.api.read().audit.draws, before);
  h.gl.fail = null; h.gl.drawElements(); assert.equal(h.api.read().matrices['0:projectionMatrix'].values[0], 3);
});

test('high-resolution stereo keeps viewport and actual same-program provenance', () => {
  const h = setup({ eyeWidth: 2048, eyeHeight: 1539, geometry: true }), p = {}; h.gl.useProgram(p);
  h.gl.uniformMatrix4fv(h.gl.getUniformLocation(p, 'projectionMatrix'), false, h.matrix(2));
  const loc = h.gl.getUniformLocation(p, 'viewMatrix');
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.uniformMatrix4fv(loc, false, h.matrix(3 + eye)); h.gl.drawElements(); }
  assert.equal(h.api.read().matrices['1:viewMatrix'].values[0], 4);
  assert.equal(h.api.read().matrices['1:viewMatrix'].programOrdinal, h.api.read().matrices['1:projectionMatrix'].programOrdinal);
  h.next(); h.eye(0); h.gl.drawElements();
  assert.equal(h.api.read().matrices['1:viewMatrix'].values, null, 'A prior right-eye frame is not a current stereo observation');
  assert.equal(h.api.read().matrices['1:viewMatrix'].reason, 'no-observed-uniform-in-latest-main-frame');
});

test('168 trial report keeps first/warm, missing and invalid trials in their original denominators', () => {
  const samples = ['left', 'right'].flatMap(role => ['menu-open', 'menu-close', 'hover-feedback', 'trigger-confirm']
    .flatMap(operation => Array.from({ length: 21 }, (_, trial) => ({ role, operation, trial, status: 'complete', response: { delayMs: trial === 0 ? 180 : 50 } }))));
  assert.equal(summarizeXRHandheldTrials(samples).pass, true);
  assert.equal(summarizeXRHandheldTrials(samples).groups[0].p95WarmMs, 50);
  samples[1] = { ...samples[1], status: 'missing', response: { delayMs: null } };
  assert.equal(summarizeXRHandheldTrials(samples).pass, false); assert.equal(summarizeXRHandheldTrials(samples).groups[0].missingOrInvalid, 1);
  assert.equal(summarizeXRHandheldTrials(samples.slice(1)).pass, false);
  assert.equal(summarizeXRHandheldTrials([]).pass, false);
});


test('cold open registers only a matching before/after main stereo target without opening a panel', () => {
  const h = setup({ skipRegistration: true }), closed = { open: false, panelVisible: false };
  h.eye(0); h.frame('before', closed); h.eye(0); h.gl.drawElements(); h.eye(1); h.gl.drawArrays();
  assert.throws(() => h.api.arm({ operation: 'menu-open', role: 'left' }), /not been registered/);
  h.frame('after', closed);
  const token = h.api.arm({ operation: 'menu-open', role: 'left' }); h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({ opacity: .2 }); }
  h.frame('after'); assert.equal(h.api.finish(token).sample.status, 'complete');
});

test('cold registration rejects off-boundary, one-eye, mixed-target and changed-epoch submissions', () => {
  for (const failure of ['no-before', 'one-eye', 'mixed-target', 'changed-epoch', 'mixed-frame', 'boundary-only']) {
    const h = setup({ skipRegistration: true }); h.eye(0);
    if (failure !== 'no-before') h.frame('before');
    if (failure !== 'boundary-only') {
      h.eye(0); h.gl.drawElements();
      if (failure === 'mixed-frame') { h.next(); h.frame('before'); }
      if (failure !== 'one-eye') {
        h.eye(1); if (failure === 'mixed-target') h.gl.bindFramebuffer(h.gl.DRAW_FRAMEBUFFER, {}); h.gl.drawElements();
      }
    }
    h.frame('after', failure === 'changed-epoch' ? { inputEpoch: 999 } : {});
    assert.throws(() => h.api.arm({ operation: 'menu-open', role: 'left' }), /not been registered/, failure);
  }
});

test('confirmation requires the exact observed target boolean change and ignores invented semantic counters', () => {
  const h = setup(), targetId = 'settings.sound.environment';
  assert.throws(() => h.api.arm({ operation: 'trigger-confirm', role: 'left', targetId }), /boolean target change/);
  assert.throws(() => h.api.arm({ operation: 'trigger-confirm', role: 'left', targetId, expectedSelected: false }), /boolean target change/);
  assert.throws(() => h.api.arm({ operation: 'trigger-confirm', role: 'left', targetId: 'missing', expectedSelected: true }), /boolean target change/);
  h.api.arm({ operation: 'trigger-confirm', role: 'left', targetId, expectedSelected: true });
  h.input({ side: 'right', kind: 'select' }); h.next();
  for (const targets of [undefined, [], [{ id: targetId, selected: false }], [{ id: 'another-target', selected: true }], [{ id: targetId, selected: 'true' }]]) {
    for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({ semanticRevision: 99999, targets }); }
    assert.equal(h.api.read().sample.status, 'missing');
  }
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({ targets: [{ id: targetId, selected: true }] }); }
  h.frame('after'); assert.equal(h.api.read().sample.status, 'complete');
  assert.equal(h.api.read().sample.expectedSelected, true);
});

test('separate UI canvas accepts root menu fields only within the actual main GL frame', () => {
  const h = setup(); assert.notEqual(h.panel, h.canvas);
  h.api.arm({ operation: 'menu-open', role: 'left' }); h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); }
  h.frame('after'); assert.equal(h.api.read().sample.status, 'complete', 'Root open and root texture versions join the distinct 2D surface to actual stereo draws');
});

test('separate UI callbacks reject absent boundaries, stale draws, foreign epochs and offscreen targets', () => {
  for (const failure of ['outside-boundary', 'no-draw', 'mixed-epoch', 'offscreen', 'one-eye']) {
    const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
    h.input({ kind: 'button', button: 4, pressed: true }); h.next();
    if (failure === 'outside-boundary') h.frame('after');
    for (let eye = 0; eye < (failure === 'one-eye' ? 1 : 2); eye++) {
      h.eye(eye);
      if (failure === 'offscreen') h.gl.bindFramebuffer(h.gl.DRAW_FRAMEBUFFER, {});
      if (failure !== 'no-draw') h.gl.drawElements();
      h.menu(failure === 'mixed-epoch' ? { inputEpoch: h.state.inputEpoch + 1 } : {});
    }
    assert.equal(h.api.read().sample.status, 'missing', failure);
  }
});

test('a second observed main GL context invalidates the ambiguous surface join', () => {
  const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
  h.input({ kind: 'button', button: 4, pressed: true }); h.next();
  const canvas = h.context.document.createElement('canvas'), gl = runInContext('new WebGL2RenderingContext()', h.context);
  gl.canvas = canvas; gl.viewport(0, 0, 320, 480);
  canvas.dispatchEvent(Object.assign(new Event('lumen-xr-frame-observation'), { detail: { ...h.state, phase: 'before' } }));
  for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); }
  const result = h.api.read().sample;
  assert.equal(result.status, 'invalid'); assert.equal(result.reason, 'ambiguous-main-context');
});

test('invented nested open or texture fields cannot replace missing production root values', () => {
  for (const missing of ['open', 'textureVersion', 'uploadedVersion', 'worldRevision']) {
    const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
    h.input({ kind: 'button', button: 4, pressed: true }); h.next();
    const detail = { ...h.state, phase: 'draw', handheld: { ...h.state } }; delete detail[missing];
    for (let eye = 0; eye < 2; eye++) {
      h.eye(eye); h.gl.drawElements();
      h.panel.dispatchEvent(Object.assign(new Event('lumen-xr-menu-observation'), { detail }));
    }
    assert.equal(h.api.read().sample.status, 'missing', missing);
  }
});

test('root menu fields and nested handheld state must share the same actual frame and epochs', () => {
  for (const field of ['frameId', 'inputEpoch', 'presentationEpoch', 'sessionEpoch']) {
    const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
    h.input({ kind: 'button', button: 4, pressed: true }); h.next();
    const detail = { ...h.state, phase: 'draw', handheld: { ...h.state }, [field]: h.state[field] + 1 };
    for (let eye = 0; eye < 2; eye++) {
      h.eye(eye); h.gl.drawElements();
      h.panel.dispatchEvent(Object.assign(new Event('lumen-xr-menu-observation'), { detail }));
    }
    assert.equal(h.api.read().sample.status, 'missing', field);
  }
});

test('all response stages require the matching after-main boundary after actual stereo UI draws', () => {
  for (const failure of ['no-after', 'wrong-frame', 'wrong-epoch', 'changed-framebuffer']) {
    const h = setup(); h.api.arm({ operation: 'menu-open', role: 'left' });
    h.input({ kind: 'button', button: 4, pressed: true }); h.next();
    for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); }
    let result = h.api.read().sample;
    assert.equal(result.status, 'missing'); assert.equal(result.response.at, null);
    assert.equal(result.fullOpacity.at, null); assert.equal(result.hitReady.at, null);
    if (failure === 'changed-framebuffer') h.gl.bindFramebuffer(h.gl.DRAW_FRAMEBUFFER, {});
    if (failure !== 'no-after') h.frame('after', failure === 'wrong-frame' ? { frameId: h.state.frameId + 1 }
      : failure === 'wrong-epoch' ? { inputEpoch: h.state.inputEpoch + 1 } : {});
    assert.equal(h.api.read().sample.status, 'missing', failure);
    h.next(); for (let eye = 0; eye < 2; eye++) { h.eye(eye); h.gl.drawElements(); h.menu({}); } h.frame('after');
    result = h.api.read().sample; assert.equal(result.status, 'complete');
    assert.equal(result.response.mainAfter, true); assert.equal(result.fullOpacity.mainAfter, true); assert.equal(result.hitReady.mainAfter, true);
  }
});
