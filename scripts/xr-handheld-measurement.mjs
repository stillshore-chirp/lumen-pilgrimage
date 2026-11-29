// Test-only synthetic XR submission collector. It is not imported by the app.
// The function is self-contained because Playwright serializes addInitScript.
export function installXRHandheldMeasurement({ eyeWidth = 320, eyeHeight = 480, geometry = false } = {}) {
  const fixture = window.xrFixture;
  if (!fixture?.observeInput) throw new Error('Synthetic XR fixture must be installed first');
  if (window.xrHandheldMeasurement) throw new Error('XR measurement is already installed');
  if (!Number.isSafeInteger(eyeWidth) || !Number.isSafeInteger(eyeHeight) || eyeWidth <= 0 || eyeHeight <= 0) throw new Error('Invalid synthetic eye dimensions');
  const operations = ['menu-open', 'menu-close', 'hover-feedback', 'trigger-confirm'];
  const contexts = new WeakMap(), canvasContexts = new WeakMap(), programs = new WeakMap(), locations = new WeakMap();
  const restores = [], canvasListeners = new Map();
  const matrixNames = ['projectionMatrix', 'viewMatrix', 'modelViewMatrix'];
  const audit = { uploads: 0, invalid: 0, ignoredNull: 0, unknownLocation: 0, links: 0, deletes: 0, draws: 0 };
  const inputPoses = new Map(), references = new WeakMap();
  const referenceAudit = { viewerPoseCalls: 0, inputPoseCalls: 0, mismatches: 0, unknown: 0 };
  let referenceSequence = 0, lastViewerReference;
  let programOrdinal = 0, targetOrdinal = 0, uploadSequence = 0, drawSequence = 0, sampleSequence = 0;
  let registered = null, registrationSession = null, ambiguousMain = false, latest = null, latestMenu = null, latestTargets = new Map(), sample = null, disposed = false;
  const finite = value => Number.isFinite(value) ? value : null;
  const id = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value) ? value : null;
  const stateOf = value => ({ frameId: finite(value.frameId), inputEpoch: finite(value.inputEpoch),
    presentationEpoch: finite(value.presentationEpoch), sessionEpoch: finite(value.sessionEpoch),
    worldRevision: finite(value.worldRevision), open: value.open === true, panelVisible: value.panelVisible === true,
    opacity: finite(value.opacity), hitReady: value.hitReady === true, textureVersion: finite(value.textureVersion),
    uploadedVersion: finite(value.uploadedVersion), feedback: ['idle', 'hover', 'pressed'].includes(value.feedback) ? value.feedback : null,
    targetId: id(value.targetId) });
  const sameEpoch = (a, b) => a.inputEpoch === b.inputEpoch && a.presentationEpoch === b.presentationEpoch
    && a.sessionEpoch === b.sessionEpoch && a.worldRevision === b.worldRevision;
  const validState = state => state && ['frameId', 'inputEpoch', 'presentationEpoch', 'sessionEpoch', 'worldRevision']
    .every(key => Number.isSafeInteger(state[key]) && state[key] >= 0);
  const contextFor = context => {
    let state = contexts.get(context);
    if (!state) {
      state = { context, program: null, drawTarget: null, targetOrdinal: 0, x: 0, y: 0, width: 0, height: 0,
        lastDrawTarget: null, lastDrawEye: -1, lastDrawFrame: null, lastDrawSequence: 0,
        boundary: null, boundaryDrawStart: 0, cold: null, eyes: [0, 1].map(() => ({ count: 0, at: null, fixtureFrame: null, targetOrdinal: null, selectedFrame: null,
          pair: false, matrices: matrixNames.map(() => ({ known: false, values: new Float32Array(16), frame: null })) })) };
      contexts.set(context, state);
      if (context.canvas) canvasContexts.set(context.canvas, state);
    }
    return state;
  };
  const eyeOf = state => state.y === 0 && state.width === eyeWidth && state.height === eyeHeight
    ? state.x === 0 ? 0 : state.x === eyeWidth ? 1 : -1 : -1;
  const wrap = (object, name, decorate) => {
    const original = object[name]; if (typeof original !== 'function') return;
    const replacement = decorate(original); object[name] = replacement;
    restores.push(() => { if (object[name] === replacement) object[name] = original; });
  };
  if (geometry) {
    const referenceId = value => {
      if (!value || typeof value !== 'object') return null;
      if (!references.has(value)) references.set(value, ++referenceSequence);
      return references.get(value);
    };
    wrap(navigator.xr, 'requestSession', original => async function () {
      const session = await original.apply(this, arguments);
      wrap(session, 'makeFrame', makeFrame => function () {
        const frame = makeFrame.apply(this, arguments), viewer = frame.getViewerPose, pose = frame.getPose;
        let frameViewerReference;
        frame.getViewerPose = function (reference) {
          const result = viewer.apply(this, arguments); referenceAudit.viewerPoseCalls++;
          frameViewerReference ??= reference; lastViewerReference = frameViewerReference;
          return result;
        };
        frame.getPose = function (space, reference) {
          const result = pose.apply(this, arguments);
          const source = session.inputSources.find(value => value.gripSpace === space || value.targetRaySpace === space);
          if (source && ['left', 'right', 'none'].includes(source.handedness)) {
            referenceAudit.inputPoseCalls++;
            const expected = frameViewerReference ?? lastViewerReference;
            if (!expected) referenceAudit.unknown++; else if (reference !== expected) referenceAudit.mismatches++;
            const kind = source.gripSpace === space ? 'gripSpace' : 'targetRaySpace';
            inputPoses.set(`${source.handedness}:${kind}`, { fixtureFrame: fixture.frames + 1, referenceOrdinal: referenceId(reference),
              tracked: Boolean(result), matrix: result ? Array.from(result.transform.matrix) : null });
          }
          return result;
        };
        return frame;
      });
      return session;
    });
  }
  const newStage = () => ({ frameId: null, fixtureFrame: null, inputEpoch: null, presentationEpoch: null,
    sessionEpoch: null, worldRevision: null, textureVersion: null, leftAt: null, rightAt: null, mainAfter: false });
  const acceptEye = (stage, state, eye, at) => {
    if (stage.leftAt !== null && stage.rightAt !== null && stage.mainAfter) return;
    if (stage.frameId !== state.frameId || !sameEpoch(stage, state) || stage.textureVersion !== state.textureVersion) {
      stage.frameId = state.frameId; stage.fixtureFrame = fixture.frames + 1;
      stage.inputEpoch = state.inputEpoch; stage.presentationEpoch = state.presentationEpoch;
      stage.sessionEpoch = state.sessionEpoch; stage.worldRevision = state.worldRevision;
      stage.textureVersion = state.textureVersion; stage.leftAt = stage.rightAt = null; stage.mainAfter = false;
    }
    if (eye === 0 && stage.leftAt === null) stage.leftAt = at;
    if (eye === 1 && stage.rightAt === null) stage.rightAt = at;
  };
  const active = state => sample?.input && validState(state) && state.frameId > sample.beforeFrameId
    && state.sessionEpoch === sample.sessionEpoch && state.worldRevision === sample.worldRevision;
  const matches = state => sample.operation === 'menu-open' ? state.open && state.panelVisible && state.opacity > .01
    : sample.operation === 'menu-close' ? !state.open && !state.panelVisible
      : sample.operation === 'hover-feedback' ? state.open && state.panelVisible && state.opacity > 0
        && state.feedback === 'hover' && state.targetId === sample.targetId
        : state.open && state.panelVisible && state.opacity > 0 && state.selected === sample.expectedSelected;
  const onInput = record => {
    if (!sample || record.side !== sample.inputSide) return;
    const match = sample.operation === 'menu-open' || sample.operation === 'menu-close'
      ? record.kind === 'button' && record.button === 4 && record.pressed
      : sample.operation === 'hover-feedback' ? record.kind === 'pose' && record.space === 'targetRaySpace'
        : record.kind === 'select';
    if (match) {
      if (sample.input) { sample.invalid = 'competing-input'; return; }
      sample.input = { sequence: record.sequence, at: record.at, sourceOrdinal: record.sourceOrdinal,
        fixtureSessionEpoch: record.sessionEpoch, kind: record.kind, nativeEventTiming: null };
    }
  };
  const stopInput = fixture.observeInput(onInput);
  const recordMenu = (context, detail) => {
    // Menu state is nested; the renderer boundary has its own scalar schema.
    if (!detail.handheld) return;
    const state = stateOf(detail.handheld), root = stateOf(detail), eye = eyeOf(context);
    state.open = detail.open === true;
    state.worldRevision = finite(detail.worldRevision); state.textureVersion = finite(detail.textureVersion);
    state.uploadedVersion = finite(detail.uploadedVersion);
    if (!validState(root) || !validState(state) || root.frameId !== state.frameId || !sameEpoch(root, state)) return;
    if (ambiguousMain || eye < 0 || !validState(state) || registered?.context !== context || registered.target !== context.drawTarget) return;
    if (!context.boundary || context.boundary.frameId !== state.frameId || !sameEpoch(context.boundary, state)) return;
    if (context.lastDrawEye !== eye || context.lastDrawTarget !== context.drawTarget
      || context.lastDrawFrame !== fixture.frames + 1 || context.lastDrawSequence <= context.boundaryDrawStart) return;
    latest = state; latestMenu = state;
    latestTargets = new Map((Array.isArray(detail.targets) ? detail.targets : []).flatMap(target =>
      target && id(target.id) && typeof target.selected === 'boolean' ? [[id(target.id), target.selected]] : []));
    if (sample?.operation === 'trigger-confirm') state.selected = latestTargets.get(sample.targetId);
    if (!active(state) || sample.operation === 'menu-close' || !matches(state)) return;
    if (registered?.context !== context || registered.target !== context.drawTarget) { sample.invalid = 'main-target-changed'; return; }
    const draw = context.eyes[eye];
    if (draw.fixtureFrame !== fixture.frames + 1 || draw.targetOrdinal !== registered.ordinal) return;
    if (state.textureVersion === null || state.uploadedVersion === null || state.uploadedVersion < state.textureVersion
      || state.textureVersion <= sample.beforeTextureVersion) return;
    acceptEye(sample.response, state, eye, draw.at);
    if (state.opacity === 1) acceptEye(sample.fullOpacity, state, eye, draw.at);
    if (state.opacity === 1 && state.hitReady) acceptEye(sample.hitReady, state, eye, draw.at);
  };
  const recordBoundary = (context, detail) => {
    if (!['before', 'after'].includes(detail.phase)) return;
    const state = stateOf(detail); if (!validState(state)) return;
    if (registrationSession !== fixture.session) {
      registrationSession = fixture.session; registered = null; ambiguousMain = false; latestMenu = null; latestTargets.clear();
    }
    latest = state;
    if (registered && registered.context !== context) {
      ambiguousMain = true; if (sample) sample.invalid = 'ambiguous-main-context';
    }
    if (detail.phase === 'before') { context.boundary = state; context.boundaryDrawStart = drawSequence; context.cold = null; }
    else {
      const cold = context.cold;
      if (!sample && cold && cold.eyes.every(Boolean) && cold.frameId === state.frameId
        && sameEpoch(cold, state) && context.boundary?.frameId === state.frameId && sameEpoch(context.boundary, state)) {
        if (registered && registered.context !== context) ambiguousMain = true;
        if (!ambiguousMain && (!registered || registered.target !== cold.target)) {
          registered = { context, target: cold.target, ordinal: ++targetOrdinal, eyes: [true, true] };
          context.targetOrdinal = registered.ordinal;
          for (const eye of context.eyes) {
            eye.fixtureFrame = null; eye.targetOrdinal = null; eye.selectedFrame = null; eye.pair = false;
            for (const matrix of eye.matrices) { matrix.known = false; matrix.frame = null; matrix.reason = 'main-target-not-yet-observed'; }
          }
        }
      }
      if (sample && registered?.context === context && registered.target === context.drawTarget
        && context.boundary?.frameId === state.frameId && sameEpoch(context.boundary, state)) {
        for (const stage of [sample.response, sample.fullOpacity, sample.hitReady])
          if (stage.frameId === state.frameId && sameEpoch(stage, state) && stage.leftAt !== null && stage.rightAt !== null) stage.mainAfter = true;
      }
      if (sample?.operation === 'menu-close' && active(state) && matches(state)
        && sample.response.frameId === state.frameId && sameEpoch(sample.response, state)
        && context.boundary?.frameId === state.frameId && sameEpoch(context.boundary, state)) sample.closeAfter = true;
      context.boundary = null; context.cold = null;
    }
  };
  const listen = element => {
    const menu = event => {
      // The UI texture is painted on a different 2D canvas from the main GL surface.
      // Only the uniquely registered active main boundary can join that draw callback.
      const context = canvasContexts.get(element) ?? (!ambiguousMain ? registered?.context : null);
      if (context && event.detail?.phase === 'draw') recordMenu(context, event.detail);
    };
    const frame = event => { const context = canvasContexts.get(element); if (context) recordBoundary(context, event.detail ?? {}); };
    element.addEventListener('lumen-xr-menu-observation', menu); element.addEventListener('lumen-xr-frame-observation', frame);
    canvasListeners.set(element, [menu, frame]);
  };
  for (const name of ['createElement', 'createElementNS']) wrap(document, name, original => function () {
    const element = original.apply(this, arguments);
    if (element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.localName === 'canvas') listen(element);
    return element;
  });
  const programFor = (program, context) => {
    if (!program || typeof program !== 'object') return null;
    let state = programs.get(program);
    if (!state) { state = { ordinal: ++programOrdinal, generation: 0, deleted: false, context, uniforms: new Map() }; programs.set(program, state); }
    return state;
  };
  const gl = WebGL2RenderingContext.prototype;
  wrap(gl, 'viewport', original => function (x, y, width, height) {
    const result = original.call(this, x, y, width, height), state = contextFor(this);
    state.x = x; state.y = y; state.width = width; state.height = height; return result;
  });
  wrap(gl, 'bindFramebuffer', original => function (target, framebuffer) {
    const result = original.call(this, target, framebuffer);
    if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) contextFor(this).drawTarget = framebuffer;
    return result;
  });
  const observeMatrices = (context, eye) => {
    const activeProgram = context.program, draw = context.eyes[eye], frame = fixture.frames + 1;
    const pair = Boolean(activeProgram && !activeProgram.deleted && activeProgram.uniforms.get('projectionMatrix')?.known
      && activeProgram.uniforms.get('viewMatrix')?.known);
    if (draw.selectedFrame === frame && draw.pair && !pair) return;
    draw.selectedFrame = frame; draw.pair = pair;
    matrixNames.forEach((name, i) => {
      const uniform = activeProgram && !activeProgram.deleted ? activeProgram.uniforms.get(name) : null, slot = draw.matrices[i];
      if (uniform?.known && slot.uploadSequence !== uniform.uploadSequence) slot.values.set(uniform.values);
      slot.known = Boolean(uniform?.known); slot.reason = uniform?.reason ?? 'no-observed-upload';
      slot.program = activeProgram; slot.generation = activeProgram?.generation ?? null; slot.frame = frame;
      slot.uploadFrame = uniform?.uploadFrame ?? null; slot.uploadSequence = uniform?.uploadSequence ?? null;
      slot.drawSequence = drawSequence; slot.sourceOffset = uniform?.sourceOffset ?? null; slot.sourceLength = uniform?.sourceLength ?? null;
    });
  };
  for (const name of ['drawElements', 'drawArrays', 'drawElementsInstanced', 'drawArraysInstanced']) wrap(gl, name, original => function () {
    const result = original.apply(this, arguments), context = contextFor(this), eye = eyeOf(context);
    if (fixture.session && eye >= 0) {
      context.lastDrawTarget = context.drawTarget; context.lastDrawEye = eye; context.lastDrawFrame = fixture.frames + 1;
      context.lastDrawSequence = ++drawSequence;
      const state = context.boundary;
      if (!sample && validState(state)) {
        if (!context.cold || context.cold.frameId !== state.frameId || !sameEpoch(context.cold, state) || context.cold.target !== context.drawTarget)
          context.cold = { ...state, target: context.drawTarget, eyes: [false, false] };
        context.cold.eyes[eye] = true;
      }
    }
    if (fixture.session && registered?.context === context && registered.target === context.drawTarget && eye >= 0) {
      const draw = context.eyes[eye]; ++audit.draws; ++draw.count;
      draw.at = performance.now(); draw.fixtureFrame = fixture.frames + 1; draw.targetOrdinal = registered.ordinal;
      if (geometry) observeMatrices(context, eye);
      const state = context.boundary;
      if (sample?.operation === 'menu-close' && active(state) && matches(state)) acceptEye(sample.response, state, eye, draw.at);
    }
    return result;
  });
  if (geometry) {
    for (const name of ['useProgram', 'linkProgram', 'deleteProgram']) wrap(gl, name, original => function (...args) {
      const result = original.apply(this, args), state = programFor(args[0], this);
      if (name === 'useProgram') contextFor(this).program = state;
      else if (state) { state.generation++; state.uniforms.clear(); if (name === 'deleteProgram') { state.deleted = true; audit.deletes++; } else audit.links++; }
      return result;
    });
    wrap(gl, 'getUniformLocation', original => function (program, name) {
      const location = original.call(this, program, name), normalized = typeof name === 'string' ? name.replace(/\[0\]$/, '') : null;
      if (location && matrixNames.includes(normalized)) {
        const state = programFor(program, this);
        if (!state.uniforms.has(normalized)) state.uniforms.set(normalized, { known: false, reason: 'no-observed-upload', values: new Float32Array(16) });
        locations.set(location, { program: state, generation: state.generation, name: normalized });
      }
      return location;
    });
    wrap(gl, 'uniformMatrix4fv', original => function (...args) {
      const result = original.apply(this, args), [location, transpose, values, rawOffset = 0, rawLength = 0] = args;
      if (location === null) { audit.ignoredNull++; return result; }
      const located = location && locations.get(location); if (!located) { audit.unknownLocation++; return result; }
      const state = located.program, uniform = state.uniforms.get(located.name);
      if (state.deleted || state.generation !== located.generation || state.context !== this || contextFor(this).program !== state) { audit.invalid++; return result; }
      const array = Array.isArray(values) || values instanceof Float32Array, length = rawLength === 0 && array ? values.length - rawOffset : rawLength;
      let reason = transpose ? 'invalid-transpose' : !array ? 'unsupported-source-type'
        : !Number.isSafeInteger(rawOffset) || rawOffset < 0 || !Number.isSafeInteger(length) || length !== 16 || rawOffset + length > values.length ? 'invalid-source-range' : null;
      if (!reason) for (let i = 0; i < 16; i++) if (typeof values[rawOffset + i] !== 'number' || !Number.isFinite(Math.fround(values[rawOffset + i]))) { reason = 'non-finite-source-value'; break; }
      if (reason) { uniform.known = false; uniform.reason = reason; audit.invalid++; return result; }
      for (let i = 0; i < 16; i++) uniform.values[i] = values[rawOffset + i];
      uniform.known = true; uniform.reason = null; uniform.uploadSequence = ++uploadSequence; uniform.uploadFrame = fixture.frames + 1;
      uniform.sourceOffset = rawOffset; uniform.sourceLength = length; audit.uploads++; return result;
    });
  }
  const readStage = stage => {
    const both = stage.leftAt !== null && stage.rightAt !== null && stage.mainAfter;
    return { ...stage, at: both ? Math.max(stage.leftAt, stage.rightAt) : null,
      delayMs: both && sample?.input ? Math.max(stage.leftAt, stage.rightAt) - sample.input.at : null };
  };
  const readMatrix = (slot, latestFrame) => {
    const retired = slot.program && (slot.program.deleted || slot.generation !== slot.program.generation), stale = slot.frame !== latestFrame;
    const known = slot.known && !retired && !stale;
    return { frame: slot.frame, values: known ? Array.from(slot.values) : null, reason: known ? null : retired ? 'program-retired'
      : stale && slot.known ? 'no-observed-uniform-in-latest-main-frame' : slot.reason ?? 'no-observed-main-draw',
    programOrdinal: slot.program?.ordinal ?? null, generation: slot.generation, uploadFrame: slot.uploadFrame ?? null,
    uploadSequence: slot.uploadSequence ?? null, drawSequence: slot.drawSequence ?? null,
    sourceOffset: slot.sourceOffset ?? null, sourceLength: slot.sourceLength ?? null };
  };
  const api = {
    arm({ operation, role, targetId = null, expectedSelected = null, trial = 0 }) {
      if (disposed || sample) throw new Error('XR measurement is not ready to arm');
      if (!operations.includes(operation) || !['left', 'right'].includes(role) || !Number.isSafeInteger(trial) || trial < 0 || trial > 20) throw new Error('Unknown XR sample');
      if (ambiguousMain || !registered?.eyes.every(Boolean) || !validState(latest)) throw new Error('Actual main stereo target has not been registered');
      if (['hover-feedback', 'trigger-confirm'].includes(operation) && !id(targetId)) throw new Error('A canonical target is required');
      if (operation === 'trigger-confirm' && (!latestMenu || latestMenu.frameId !== latest.frameId || !sameEpoch(latestMenu, latest) || !latestMenu.open
        || typeof expectedSelected !== 'boolean' || typeof latestTargets.get(targetId) !== 'boolean'
        || latestTargets.get(targetId) === expectedSelected)) throw new Error('An observed boolean target change is required');
      sample = { token: ++sampleSequence, operation, role, trial, targetId: id(targetId), expectedSelected, inputSide: operation.startsWith('menu-') ? role : role === 'left' ? 'right' : 'left',
        beforeFrameId: latest.frameId, beforeTextureVersion: latestMenu && latestMenu.sessionEpoch === latest.sessionEpoch
          && latestMenu.worldRevision === latest.worldRevision ? latestMenu.textureVersion ?? -1 : -1,
        worldRevision: latest.worldRevision, sessionEpoch: latest.sessionEpoch, input: null,
        response: newStage(), fullOpacity: newStage(), hitReady: newStage(), closeAfter: false, invalid: null };
      return sample.token;
    },
    read() {
      const response = sample ? readStage(sample.response) : null;
      const complete = Boolean(response?.at !== null && sample?.input && !sample.invalid && (sample.operation !== 'menu-close' || sample.closeAfter));
      const result = sample ? { token: sample.token, operation: sample.operation, role: sample.role, trial: sample.trial,
        targetId: sample.targetId, expectedSelected: sample.expectedSelected, status: sample.invalid ? 'invalid' : complete ? 'complete' : 'missing', reason: sample.invalid ?? (complete ? null : !sample.input ? 'input-not-observed' : 'matching-stereo-submission-not-observed'),
        input: sample.input && { ...sample.input }, nativeEventTiming: null, response, fullOpacity: readStage(sample.fullOpacity), hitReady: readStage(sample.hitReady), closeAfter: sample.closeAfter } : null;
      const latestFrame = registered ? Math.max(...registered.context.eyes.map(draw => draw.fixtureFrame ?? -1)) : null;
      return { sample: result, geometry, audit: { ...audit }, referenceAudit: geometry ? { ...referenceAudit } : null,
        inputPoses: geometry ? Object.fromEntries([...inputPoses].map(([key, value]) => [key, { ...value, matrix: value.matrix?.slice() ?? null }])) : null,
        matrices: geometry && registered ? Object.fromEntries(registered.context.eyes.flatMap((draw, eye) => matrixNames.map((name, i) => [`${eye}:${name}`, readMatrix(draw.matrices[i], latestFrame)]))) : null };
    },
    finish(token) { if (sample?.token !== token) throw new Error('XR sample token is stale'); const result = api.read(); sample = null; return result; },
    dispose() {
      if (disposed) return; disposed = true; stopInput(); sample = null;
      for (const [canvas, [menu, frame]] of canvasListeners) { canvas.removeEventListener('lumen-xr-menu-observation', menu); canvas.removeEventListener('lumen-xr-frame-observation', frame); }
      canvasListeners.clear(); for (const restore of restores.reverse()) restore();
      if (window.xrHandheldMeasurement === api) delete window.xrHandheldMeasurement;
    },
  };
  window.xrHandheldMeasurement = api;
}

export function summarizeXRHandheldTrials(samples) {
  const groups = ['left', 'right'].flatMap(role => ['menu-open', 'menu-close', 'hover-feedback', 'trigger-confirm'].map(operation => {
    const selected = samples.filter(sample => sample.role === role && sample.operation === operation);
    const complete = selected.filter(sample => sample.status === 'complete' && Number.isFinite(sample.response?.delayMs) && sample.response.delayMs >= 0);
    const warm = complete.filter(sample => sample.trial > 0).map(sample => sample.response.delayMs).sort((a, b) => a - b);
    const ids = new Set(selected.map(sample => sample.trial)), validTrials = selected.every(sample => Number.isInteger(sample.trial) && sample.trial >= 0 && sample.trial <= 20);
    const all21 = selected.length === 21 && ids.size === 21 && validTrials && complete.length === 21;
    const p95 = warm.length === 20 ? warm[Math.ceil(.95 * warm.length) - 1] : null;
    const maximum = complete.length ? Math.max(...complete.map(sample => sample.response.delayMs)) : null;
    return { role, operation, selected: selected.length, complete: complete.length, missingOrInvalid: selected.length - complete.length,
      expected: 21, p95WarmMs: p95, maximumMs: maximum, pass: all21 && p95 !== null && p95 <= 100 && maximum <= 200 };
  }));
  const known = samples.every(sample => groups.some(group => group.role === sample.role && group.operation === sample.operation));
  return { groups, expected: 168, selected: samples.length, pass: known && samples.length === 168 && groups.every(group => group.pass),
    scope: 'Synthetic event to semantic and actual stereo submission; not native EventTiming, GPU completion or photon latency' };
}
