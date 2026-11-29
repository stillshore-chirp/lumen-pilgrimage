import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeXRPreferencesDOMMeasurement, sanitizeXRBackendDimensions } from './xr-preferences-dom-measurement.mjs';

function completeRows() {
  return ['xr.menu.hand', 'xr.menu.motion'].flatMap(operation => Array.from({ length: 21 }, (_, trial) => ({
    operation, trial, usage: trial === 0 ? 'first-use' : 'warm', attempted: true,
    before: operation === 'xr.menu.hand' ? 'left' : 'system', target: operation === 'xr.menu.hand' ? 'right' : 'reduced',
    after: operation === 'xr.menu.hand' ? 'right' : 'reduced', reopened: operation === 'xr.menu.hand' ? 'right' : 'reduced',
    semanticReached: true, semanticDelayMs: 2, renderOpportunityProxyMs: 18, conditionsMatch: true,
    commandResult: { confirmed: true }, inputEvidence: { allTrusted: true, keydown: 1, keyup: 1, input: 1, change: 1 },
    native: { durationMs: 32, expectedInputs: 1, observedInteractions: 1, possibleUnreportedInputs: 0 },
    observation: { collection: { scope: 'per-sample', entryLimit: 12000,
      overflow: { event: 0, frame: 0, longFrame: 0, input: 0 } } }, invalidReason: null,
  })));
}

test('DOM response acceptance separates first from twenty warm native samples', () => {
  const rows = completeRows(); rows[0].native.durationMs = 192;
  const result = summarizeXRPreferencesDOMMeasurement(rows);
  assert.equal(result.pass, true); assert.equal(result.selected, 42); assert.equal(result.nativeMissing, 0);
  assert.equal(result.groups[0].firstNativeMs, 192); assert.equal(result.groups[0].warmP95Ms, 32);
  assert.equal(result.groups[0].warmMaximumMs, 32); assert.equal(result.groups[0].warmNativeMeasured, 20);
});

test('native absence is incomplete even with a fast semantic and paint proxy', () => {
  const rows = completeRows(); rows[5].native.durationMs = null; rows[5].native.observedInteractions = 0;
  rows[5].native.possibleUnreportedInputs = 1; rows[5].semanticDelayMs = 0.1; rows[5].renderOpportunityProxyMs = 0.2;
  const result = summarizeXRPreferencesDOMMeasurement(rows);
  assert.equal(result.pass, false); assert.equal(result.nativeMissing, 1);
  assert.equal(result.groups[0].warmP95Ms, null); assert.equal(result.groups[0].warmStatus, 'incomplete');
  assert.equal(result.groups[0].warmNativeMeasured, 19);
  rows[0].native.durationMs = null;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].firstStatus, 'incomplete');
});

test('overflow, input mismatch and command readback mismatch cannot pass', () => {
  for (const corrupt of [
    row => { row.observation.collection.overflow.event = 1; },
    row => { row.observation.collection = undefined; },
    row => { row.observation.collection.entryLimit = 11999; },
    row => { row.inputEvidence.allTrusted = false; },
    row => { row.inputEvidence.change = 0; },
    row => { row.reopened = row.before; },
    row => { row.after = row.before; },
    row => { row.commandResult.confirmed = false; },
    row => { row.target = row.before; },
    row => { row.conditionsMatch = false; },
    row => { row.semanticDelayMs = null; },
    row => { row.renderOpportunityProxyMs = -1; },
    row => { row.invalidReason = 'measurement-buffer-overflow'; },
  ]) {
    const rows = completeRows(); corrupt(rows[10]);
    const result = summarizeXRPreferencesDOMMeasurement(rows);
    assert.equal(result.pass, false); assert.equal(result.invalid, 1);
    assert.equal(result.groups[0].warmNativeMeasured, 20, 'Observed native evidence is retained even when the sample is invalid');
    assert.equal(result.groups[0].warmNativeMissing, 0);
  }
});

test('missing, duplicate, unknown, wrongly labelled and extra trials fail fixed 42 coverage', () => {
  for (const change of [
    rows => rows.pop(),
    rows => { rows[20].trial = 19; },
    rows => { rows[0].operation = 'unknown'; },
    rows => { rows[0].usage = 'warm'; },
    rows => { rows[20].trial = 21; },
    rows => rows.push(structuredClone(rows[0])),
    rows => { rows[0].attempted = false; },
  ]) {
    const rows = completeRows(); change(rows); assert.equal(summarizeXRPreferencesDOMMeasurement(rows).pass, false);
  }
  assert.equal(summarizeXRPreferencesDOMMeasurement([]).pass, false);
});

test('native quantization keeps conservative pass, borderline and fail classifications', () => {
  const rows = completeRows();
  for (const row of rows.filter(row => row.operation === 'xr.menu.hand' && row.trial > 0)) row.native.durationMs = 96;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].warmStatus, 'pass');
  for (const row of rows.filter(row => row.operation === 'xr.menu.hand' && row.trial > 0)) row.native.durationMs = 104;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].warmStatus, 'quantization-borderline');
  for (const row of rows.filter(row => row.operation === 'xr.menu.hand' && row.trial > 0)) row.native.durationMs = 112;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].warmStatus, 'fail');
  rows[0].native.durationMs = 200;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].firstStatus, 'quantization-borderline');
  rows[0].native.durationMs = 208;
  assert.equal(summarizeXRPreferencesDOMMeasurement(rows).groups[0].firstStatus, 'fail');
});

test('zero, NaN and incomplete native input coverage are never substituted with valid values', () => {
  for (const corrupt of [
    row => { row.native.durationMs = 0; },
    row => { row.native.durationMs = NaN; },
    row => { row.native.possibleUnreportedInputs = 1; },
    row => { row.native.expectedInputs = 0; },
    row => { row.native.observedInteractions = 2; },
  ]) {
    const rows = completeRows(); corrupt(rows[2]); const result = summarizeXRPreferencesDOMMeasurement(rows);
    assert.equal(result.pass, false); assert.equal(result.nativeMissing, 1);
  }
});

test('individual warm maximum is checked even when the p95 remains fast', () => {
  const rows = completeRows(); rows[20].native.durationMs = 200;
  let result = summarizeXRPreferencesDOMMeasurement(rows);
  assert.equal(result.groups[0].warmP95Ms, 32); assert.equal(result.groups[0].warmMaximumMs, 200);
  assert.equal(result.groups[0].warmStatus, 'quantization-borderline'); assert.equal(result.pass, false);
  rows[20].native.durationMs = 208; result = summarizeXRPreferencesDOMMeasurement(rows);
  assert.equal(result.groups[0].warmStatus, 'fail'); assert.equal(result.pass, false);
});


test('DOM condition output retains backend class and availability without raw GPU identifiers', () => {
  for (const [backend, renderer, expected] of [
    ['software-swiftshader', 'ANGLE PRIVATE_GPU_SENTINEL SwiftShader', 'reported-swiftshader'],
    ['reported-metal', 'ANGLE PRIVATE_GPU_SENTINEL Metal', 'reported-metal'],
    ['unclassified', 'PRIVATE_GPU_SENTINEL', 'unknown'],
    ['PRIVATE_GPU_SENTINEL', null, 'unknown'],
    [undefined, undefined, 'unknown'],
  ]) {
    const result = sanitizeXRBackendDimensions({ backend, renderer, dpr: 1, actualQuality: 'high', drawingBuffer: [3840, 2160] });
    assert.equal(result.backend, expected); assert.equal(result.rendererAvailable, typeof renderer === 'string' && renderer.length > 0);
    assert.equal(Object.hasOwn(result, 'renderer'), false); assert.equal(JSON.stringify(result).includes('PRIVATE_GPU_SENTINEL'), false);
    assert.deepEqual(result.drawingBuffer, [3840, 2160]); assert.equal(result.dpr, 1); assert.equal(result.actualQuality, 'high');
  }
});
