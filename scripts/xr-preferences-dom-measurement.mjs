import assert from 'node:assert/strict';
import { installLatencyObserver } from './exploration-ui-measurement/observer.mjs';
import { closeWorkspace, openView, prepareNativeSelectKey, setQuality, uiControl, workspace } from './exploration-ui-helpers.mjs';

const operations = [
  { id: 'xr.menu.hand', values: ['left', 'right'] },
  { id: 'xr.menu.motion', values: ['system', 'reduced'] },
];
const storageKey = 'lumen-pilgrimage:xr-interaction';
const scaleKey = 'lumen-pilgrimage:ui-scale';
const selector = id => `#exploration-ui-dialog [data-ui-control="${id}"]`;
const percentile = (values, p) => values.length ? values.slice().sort((a, b) => a - b)[Math.ceil(values.length * p) - 1] : null;
const finite = value => Number.isFinite(value) ? value : null;
const overflowed = row => Object.values(row.observation?.collection?.overflow ?? {}).some(value => value > 0);

function rowIsValid(row, operation) {
  const collection = row.observation?.collection;
  return row.attempted === true && Number.isInteger(row.trial) && row.trial >= 0 && row.trial <= 20
    && row.usage === (row.trial === 0 ? 'first-use' : 'warm') && !row.invalidReason && !overflowed(row)
    && row.conditionsMatch === true && row.semanticReached === true
    && Number.isFinite(row.semanticDelayMs) && row.semanticDelayMs >= 0
    && Number.isFinite(row.renderOpportunityProxyMs) && row.renderOpportunityProxyMs >= 0
    && operation.values.includes(row.before) && operation.values.includes(row.target) && row.before !== row.target
    && row.after === row.target && row.reopened === row.target && row.commandResult?.confirmed === true
    && row.inputEvidence?.allTrusted === true && row.inputEvidence.keydown === 1 && row.inputEvidence.keyup === 1
    && row.inputEvidence.input === 1 && row.inputEvidence.change === 1
    && collection?.scope === 'per-sample' && collection.entryLimit === 12000
    && ['event', 'frame', 'longFrame', 'input'].every(kind => collection.overflow?.[kind] === 0);
}

function nativeValue(row) {
  return row.native?.expectedInputs === 1 && row.native.observedInteractions === 1
    && row.native.possibleUnreportedInputs === 0 && Number.isFinite(row.native.durationMs) && row.native.durationMs > 0
    ? row.native.durationMs : null;
}

function quantizedStatus(p95, maximum, p95Limit) {
  if (p95 === null || maximum === null) return 'incomplete';
  if (p95 + 4 <= p95Limit && maximum + 4 <= 200) return 'pass';
  return p95 - 4 > p95Limit || maximum - 4 > 200 ? 'fail' : 'quantization-borderline';
}

/** Fixed acceptance rules, shared with the optional laboratory collector: never impute missing native timing. */
export function summarizeXRPreferencesDOMMeasurement(results) {
  const groups = operations.map(operation => {
    const selected = results.filter(row => row.operation === operation.id);
    const valid = selected.filter(row => rowIsValid(row, operation));
    const warm = selected.filter(row => row.trial > 0);
    const warmObserved = warm.map(nativeValue).filter(value => value !== null);
    const warmNative = warm.filter(row => rowIsValid(row, operation)).map(nativeValue).filter(value => value !== null);
    const first = selected.filter(row => row.trial === 0);
    const firstNative = first.length === 1 ? nativeValue(first[0]) : null;
    const trialIds = new Set(selected.map(row => row.trial));
    const complete = selected.length === 21 && valid.length === 21 && trialIds.size === 21;
    const p95 = warmNative.length === 20 ? percentile(warmNative, .95) : null;
    const maximum = warmNative.length ? Math.max(...warmNative) : null;
    const warmStatus = !complete ? 'invalid-or-incomplete-samples' : quantizedStatus(p95, maximum, 100);
    const firstStatus = first.length !== 1 || !rowIsValid(first[0], operation) ? 'invalid-or-incomplete-samples'
      : quantizedStatus(firstNative, firstNative, 200);
    return { operation: operation.id, expected: 21, selected: selected.length, valid: valid.length,
      warmSelected: warm.length, warmNativeMeasured: warmObserved.length, warmNativeUsable: warmNative.length,
      warmNativeMissing: warm.length - warmObserved.length, warmInvalid: warm.filter(row => !rowIsValid(row, operation)).length,
      firstNativeMs: firstNative, firstStatus, warmP95Ms: p95, warmMaximumMs: maximum, warmStatus,
      pass: complete && warmStatus === 'pass' && firstStatus === 'pass' };
  });
  const known = results.every(row => operations.some(operation => operation.id === row.operation));
  return { expected: 42, selected: results.length, nativeMissing: results.filter(row => nativeValue(row) === null).length,
    invalid: results.filter(row => !operations.some(operation => operation.id === row.operation && rowIsValid(row, operation))).length,
    groups, pass: known && results.length === 42 && groups.every(group => group.pass),
    rules: { firstEach: 1, warmEach: 20, warmP95Ms: 100, individualMs: 200, nativePrecisionMs: 8, conservativeMarginMs: 4 },
    scope: 'Native EventTiming per local DOM selection; first separate; semantic and render-opportunity proxies are not native replacements' };
}

async function readPreferences(page) {
  return { hand: await uiControl(workspace(page), 'xr.menu.hand').inputValue(),
    motion: await uiControl(workspace(page), 'xr.menu.motion').inputValue() };
}

export function sanitizeXRBackendDimensions(value) {
  const { renderer, backend, ...safe } = value;
  const backendClass = backend === 'software-swiftshader' ? 'reported-swiftshader' : backend === 'reported-metal' ? 'reported-metal' : 'unknown';
  return { ...safe, backend: backendClass, rendererAvailable: typeof renderer === 'string' && renderer.length > 0 };
}

async function readConditions(page) {
  const raw = await page.evaluate(() => {
    const root = document.querySelector('.coast-ui'), style = getComputedStyle(root);
    const dimensions = window.__uiLatency.dimensions();
    const address = new URL(location.href);
    return { viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
      visualViewportScale: visualViewport?.scale ?? null, locale: navigator.language,
      world: address.searchParams.get('world') ?? 'coast', time: address.searchParams.get('time') ?? 'day',
      uiScale: Number(style.getPropertyValue('--ui-scale').trim() || 1) * 100,
      fontFamily: style.fontFamily, fontSize: style.fontSize, fontStatus: document.fonts.status,
      visibility: dimensions.visibility, actualQuality: dimensions.actualQuality,
      canvasClient: dimensions.canvasClient, canvasAttributes: dimensions.canvasAttributes,
      drawingBuffer: dimensions.drawingBuffer, backend: dimensions.backend, renderer: dimensions.renderer };
  });
  return sanitizeXRBackendDimensions(raw);
}

function assertConditions(conditions) {
  assert.deepEqual(conditions.viewport, [3840, 2160], 'DOM response uses the frozen 4K CSS viewport');
  assert.equal(conditions.dpr, 1, 'DOM response uses DPR1');
  assert.equal(conditions.visualViewportScale, 1, 'No browser zoom substitutes for the frozen UI scale');
  assert.equal(conditions.uiScale, 100, 'DOM response uses product UI100');
  assert.equal(conditions.locale, 'ja-JP', 'DOM response uses the frozen locale');
  assert.equal(conditions.world, 'coast'); assert.equal(conditions.time, 'night');
  assert.equal(conditions.visibility, 'visible'); assert.equal(conditions.fontStatus, 'loaded');
  assert.equal(conditions.actualQuality, 'high');
  for (const key of ['canvasClient', 'canvasAttributes', 'drawingBuffer']) assert.deepEqual(conditions[key], [3840, 2160]);
}

function observation(row) {
  // Keep timing/enum evidence only; omit URLs, function names, UI text, media, poses and guide content.
  return { armedAt: row.armedAt, firstInputAt: row.firstInputAt, semanticAt: row.semanticAt,
    nativeMissingReason: row.nativeMissingReason, collection: row.collection,
    inputs: row.inputs, interactions: row.interactions,
    frames: row.frames, longFrames: row.longFrames.map(frame => ({ startTime: frame.startTime,
      duration: frame.duration, blockingDuration: frame.blockingDuration, renderStart: frame.renderStart,
      styleAndLayoutStart: frame.styleAndLayoutStart, paintTime: frame.paintTime, presentationTime: frame.presentationTime })) };
}

async function freshChoice(page, id, target) {
  const previous = await uiControl(workspace(page), id).elementHandle();
  assert.ok(previous, 'The measured native select exists');
  try {
    await closeWorkspace(page); await openView(page, 'preferences.xr');
    const replaced = await uiControl(workspace(page), id).evaluate((node, old) => node !== old && !old.isConnected, previous);
    assert.equal(replaced, true, 'A new native select clears prior typeahead state');
  } finally { await previous.dispose(); }
  return prepareNativeSelectKey(page, uiControl(workspace(page), id), target);
}

async function oneTrial(page, operation, trial, frozenConditions) {
  const result = { operation: operation.id, trial, usage: trial === 0 ? 'first-use' : 'warm', attempted: false,
    native: { durationMs: null, expectedInputs: 1, observedInteractions: 0, possibleUnreportedInputs: 1 },
    invalidReason: null };
  let input, armed = false, stage = 'setup';
  try {
    await openView(page, 'preferences.xr');
    result.preferencesBefore = await readPreferences(page);
    result.before = await uiControl(workspace(page), operation.id).inputValue();
    assert.ok(operation.values.includes(result.before));
    result.target = operation.values.find(value => value !== result.before);
    input = await freshChoice(page, operation.id, result.target);
    const before = await readConditions(page); assertConditions(before);
    assert.deepEqual(before, frozenConditions, 'The measured rendering conditions are unchanged');
    const spec = { id: operation.id, target: selector(operation.id), feedback: selector(operation.id),
      root: '.coast-ui', kind: 'property', property: 'value', expected: result.target };
    stage = 'arm'; await page.evaluate(spec => window.__uiLatency.arm(spec), spec); armed = true;
    stage = 'native-input'; result.attempted = true; await input.invoke();
    stage = 'observer-finish';
    const row = await page.evaluate(() => window.__uiLatency.finish()); armed = false;
    // Session teardown and command readback are outside the collector's measured interval.
    await input.dispose(); input = undefined;
    result.observation = observation(row); result.invalidReason = row.invalidReason ?? null;
    result.semanticReached = row.semanticReached; result.semanticDelayMs = finite(row.semanticDelay);
    result.renderOpportunityProxyMs = finite(row.renderOpportunityDelay);
    const trusted = row.inputs.filter(event => event.trusted);
    result.inputEvidence = { method: 'CDP.Input.dispatchKeyEvent', physicalKeyboard: 'not-measured',
      allTrusted: trusted.length === row.inputs.length,
      ...Object.fromEntries(['keydown', 'keyup', 'input', 'change'].map(type => [type, trusted.filter(event => event.type === type).length])) };
    const expectedInputs = trusted.filter(event => event.type === 'keydown' || event.type === 'click').length;
    const covered = expectedInputs === 1 && row.interactions.length === 1;
    result.native = { durationMs: covered ? Math.max(...row.interactions.map(event => event.duration)) : null,
      expectedInputs, observedInteractions: row.interactions.length,
      possibleUnreportedInputs: Math.max(0, expectedInputs - row.interactions.length) };
    const representative = covered ? row.interactions[0] : null;
    result.sameEntry = representative ? { event: representative.representativeEventName,
      durationMs: representative.duration, inputDelayMs: representative.inputDelay,
      handlerMs: representative.processing, presentationEstimateMs: representative.presentation,
      interactionId: representative.interactionId } : null;
    stage = 'command-readback';
    result.after = await uiControl(workspace(page), operation.id).inputValue();
    await closeWorkspace(page); await openView(page, 'preferences.xr');
    result.reopened = await uiControl(workspace(page), operation.id).inputValue();
    result.preferencesAfter = await readPreferences(page);
    const desired = { ...result.preferencesBefore, [operation.id === 'xr.menu.hand' ? 'hand' : 'motion']: result.target };
    const stored = await page.evaluate(key => {
      try {
        const value = JSON.parse(localStorage.getItem(key));
        return { available: true, version: value?.version === 1 ? 1 : null,
          hand: ['left', 'right'].includes(value?.menuHand) ? value.menuHand : null,
          motion: ['system', 'reduced'].includes(value?.menuMotion) ? value.menuMotion : null };
      } catch { return { available: false, version: null, hand: null, motion: null }; }
    }, storageKey);
    result.commandResult = { confirmed: result.after === result.target && result.reopened === result.target
      && JSON.stringify(result.preferencesAfter) === JSON.stringify(desired)
      && (!stored.available || stored.version === 1 && stored.hand === desired.hand && stored.motion === desired.motion), stored };
    const after = await readConditions(page); assertConditions(after);
    result.conditionsMatch = JSON.stringify(after) === JSON.stringify(frozenConditions);
    if (!row.semanticReached) result.invalidReason ??= 'semantic-result-not-observed';
    if (!result.commandResult.confirmed) result.invalidReason ??= 'command-result-not-confirmed';
    if (!result.conditionsMatch) result.invalidReason ??= 'rendering-conditions-changed';
    if (!rowIsValid(result, operation)) result.invalidReason ??= 'trusted-input-or-result-mismatch';
  } catch { result.invalidReason ??= `bounded-${stage}-failed`; }
  finally {
    if (armed) await page.evaluate(() => window.__uiLatency.cancel()).catch(() => {});
    if (input) await input.dispose().catch(() => { result.invalidReason ??= 'native-session-cleanup-failed'; });
  }
  return result;
}

/** Caller owns a dedicated, loaded, non-XR page/context and its bounded lifetime. No browser/server is created here. */
export async function runXRPreferencesDOMMeasurement(page) {
  const results = [], restoration = { attempted: false, modelRestored: false, storageRestored: false, UIAndQualityRestored: false };
  let originals, savedStorage, conditions, setupFailure = null;
  assert.equal(await page.evaluate(() => Boolean(window.__uiLatency)), false, 'Use a fresh page with no existing latency collector');
  await page.evaluate(installLatencyObserver);
  const initialDimensions = await page.evaluate(() => window.__uiLatency.dimensions());
  const initialQuality = initialDimensions.actualQuality;
  savedStorage = await page.evaluateHandle(({ preferenceKey, scaleKey }) => {
    try { return { available: true, preference: localStorage.getItem(preferenceKey), scale: localStorage.getItem(scaleKey) }; }
    catch { return { available: false }; }
  }, { preferenceKey: storageKey, scaleKey });
  try {
    await openView(page, 'preferences.xr'); originals = await readPreferences(page);
    await openView(page, 'preferences.display');
    assert.equal(await uiControl(workspace(page), 'settings.uiScale').isEnabled(), true, 'Use a normal-screen page outside an XR session');
    originals.scale = await uiControl(workspace(page), 'settings.uiScale').inputValue();
    if (originals.scale !== '100') await uiControl(workspace(page), 'settings.uiScale').selectOption('100');
    await setQuality(page, 'high'); await openView(page, 'preferences.xr');
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await page.bringToFront(); conditions = await readConditions(page); assertConditions(conditions);
    for (const operation of operations) {
      let stopped = false;
      for (let trial = 0; trial <= 20; trial++) {
        const row = stopped ? { operation: operation.id, trial, usage: trial === 0 ? 'first-use' : 'warm', attempted: false,
          invalidReason: 'not-run-after-operation-failure', native: { durationMs: null, expectedInputs: 1, observedInteractions: 0, possibleUnreportedInputs: 1 } }
          : await oneTrial(page, operation, trial, conditions);
        results.push(row);
        if (row.invalidReason) stopped = true;
      }
    }
  } catch { setupFailure = 'fixed-environment-setup-failed'; }
  finally {
    restoration.attempted = true;
    await page.evaluate(() => window.__uiLatency.cancel()).catch(() => {});
    if (originals) {
      try {
        await openView(page, 'preferences.xr');
        for (const [id, value] of [['xr.menu.hand', originals.hand], ['xr.menu.motion', originals.motion]])
          if (await uiControl(workspace(page), id).inputValue() !== value) await uiControl(workspace(page), id).selectOption(value);
        await closeWorkspace(page); await openView(page, 'preferences.xr');
        restoration.modelRestored = JSON.stringify(await readPreferences(page)) === JSON.stringify({ hand: originals.hand, motion: originals.motion });
        await openView(page, 'preferences.display');
        if (originals.scale) await uiControl(workspace(page), 'settings.uiScale').selectOption(originals.scale);
        await setQuality(page, initialQuality); await closeWorkspace(page);
        const restored = await page.evaluate(() => ({ quality: window.__uiLatency.dimensions().actualQuality,
          scale: Number(getComputedStyle(document.querySelector('.coast-ui')).getPropertyValue('--ui-scale').trim() || 1) * 100 }));
        restoration.UIAndQualityRestored = restored.quality === initialQuality && restored.scale === Number(originals.scale);
      } catch { /* A fixed failure marker below prevents successful acceptance. */ }
    }
    try {
      restoration.storageRestored = await page.evaluate(({ saved, preferenceKey, scaleKey }) => {
        if (!saved.available) return false;
        for (const [key, value] of [[preferenceKey, saved.preference], [scaleKey, saved.scale]]) {
          if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, value);
        }
        return localStorage.getItem(preferenceKey) === saved.preference && localStorage.getItem(scaleKey) === saved.scale;
      }, { saved: savedStorage, preferenceKey: storageKey, scaleKey });
    } catch { /* Raw saved values stay in the page handle and never enter output. */ }
    try { await savedStorage?.dispose(); restoration.storageHandleDisposed = true; }
    catch { restoration.storageHandleDisposed = false; }
  }
  const summary = summarizeXRPreferencesDOMMeasurement(results);
  summary.pass &&= setupFailure === null && restoration.modelRestored && restoration.storageRestored
    && restoration.UIAndQualityRestored && restoration.storageHandleDisposed;
  return { schema: 'xr-preferences-dom-response-v1', conditions: conditions ?? null, setupFailure, results, summary, restoration,
    limits: { nativeDurationThresholdMs: 16, nativePrecisionMs: 8, labNotFieldINP: true,
      semanticAndPaintProxyNotNative: true, physicalKeyboardPhotonGPUTime: 'not-measured',
      UI100: 'product setting; no browser zoom substitution', dedicatedPage: 'caller owns collector/page/context lifetime' } };
}
