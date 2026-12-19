import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { Matrix4, Quaternion, Vector3 } from 'three';
import { installSimulatedXR } from './simulated-xr.mjs';
import { installXRHandheldMeasurement, summarizeXRHandheldTrials } from './xr-handheld-measurement.mjs';
import { runXRPreferencesDOMMeasurement } from './xr-preferences-dom-measurement.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from './monitor-browser-fixtures.mjs';
import { closeWorkspace, openRemoteDevice, openView, selectXRTarget as selectSharedXRTarget, startXR as startSharedXR,
  scrollXRTo, setQuality, uiControl, workspace } from './exploration-ui-helpers.mjs';

const timeout = 150_000;
let activeMenuHand = 'left';
const pageRoles = new WeakMap();
const pagePointers = new WeakMap();
const pageSampling = new WeakMap();
const menuHand = page => pageRoles.get(page);
const pointHand = page => pagePointers.get(page);
function roleTest(name, options, run) {
  test(name, { ...options, timeout: options.timeout * 2 + 10_000, concurrency: 1 }, async t => {
    for (const role of ['left', 'right']) await t.test(`menu-${role}`, { timeout: options.timeout }, async t => {
      activeMenuHand = role; await run(t);
    });
  });
}
const evidence = process.env.XR_INTERACTION_EVIDENCE ?? fileURLToPath(new URL('../artifacts/xr-interaction/', import.meta.url));
let server, browser, origin;
function observeMainFrames() {
  for (const name of ['createElement', 'createElementNS']) {
    const create = document[name];
    document[name] = function () {
      const element = create.apply(this, arguments);
      if (element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.localName === 'canvas') {
        element.addEventListener('lumen-xr-frame-observation', event => {
          if (event.detail.phase === 'after') window.xrMainFrame = { ...structuredClone(event.detail), observedAt: performance.now() };
        });
      }
      return element;
    };
  }
}
function observePublicCanvas() {
  const labels = { 'メニュー': 'home', '操作': 'home', '操作メニュー': 'home', '移動先': 'travel', '画面共有': 'watch',
    '音・環境': 'environment', '設備': 'equipment', '表示・操作': 'preferences', 'VRを終了': 'exit',
    '移動時の視野制限（ビネット）': 'vignette' };
  const output = { headings: {}, buttons: {}, paints: 0 }; window.xrPublicCanvas = output;
  const rectangles = new WeakMap(), context = CanvasRenderingContext2D.prototype;
  const rounded = context.roundRect, fillText = context.fillText;
  context.roundRect = function (x, y, width, height, ...args) {
    rectangles.set(this, { x, y, width, height }); return rounded.call(this, x, y, width, height, ...args);
  };
  context.fillText = function (value, x, y, ...args) {
    if (this.canvas.width === 1280 && this.canvas.height === 960 && Object.hasOwn(labels, value)) {
      const key = labels[value]; ++output.paints;
      if (y < 160) output.headings[key] = (output.headings[key] ?? 0) + 1;
      else if (rectangles.has(this)) output.buttons[key] = { ...rectangles.get(this), font: this.font };
    }
    return fillText.call(this, value, x, y, ...args);
  };
}
before(async () => {
  await mkdir(evidence, { recursive: true });
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: [...(process.env.XR_BROWSER_GPU === 'metal' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
});
after(async () => { try { await browser?.close(); } finally { await server?.close(); } });

async function newPage(t, { world = 'coast', place = 'inlet', layerType = 'projection', probe, highResolution = false, measure = false,
  profile = 'meta-quest-touch-plus', sources } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  for (const observer of [probe].flat().filter(Boolean)) await context.addInitScript(observer);
  const page = await context.newPage(); const errors = [];
  page.setDefaultTimeout(25_000);
  page.on('pageerror', error => errors.push(error.name));
  const sampling = highResolution ? { eyeWidth: 2048, eyeHeight: 1539 } : { eyeWidth: 320, eyeHeight: 480 };
  const init = `(${installSimulatedXR.toString()})(${JSON.stringify({ layerType, profile, sources, ...sampling })});`
    + `(${observeMainFrames.toString()})();`
    + (measure !== 'response' ? `(${observePublicCanvas.toString()})();` : '')
    + (measure ? `(${installXRHandheldMeasurement.toString()})(${JSON.stringify({ ...sampling, geometry: measure !== 'response' })});` : '');
  await page.addInitScript({ content: init });
  await page.goto(`${origin}/?world=${world}&place=${place}&time=night`, { waitUntil: 'commit' });
  await page.locator('[data-ui-movement]').waitFor({ state: 'attached' });
  pageRoles.set(page, activeMenuHand);
  pagePointers.set(page, activeMenuHand === 'left' ? 'right' : 'left'); pageSampling.set(page, sampling);
  await openView(page, 'preferences.xr'); await uiControl(page, 'xr.menu.hand').selectOption(activeMenuHand);
  assert.equal(await uiControl(page, 'xr.menu.hand').inputValue(), activeMenuHand); await closeWorkspace(page);
  t.after(async () => { try { assert.deepEqual(errors, []); } finally { await context.close(); } });
  return page;
}
const mutate = (page, change) => page.evaluate(value => window.xrFixture.mutate(value), change);
const state = page => page.evaluate(() => window.xrFixture.ui);
const eyePose = page => page.evaluate(width => {
  const { eyePoses } = window.xrFixture; const left = eyePoses[0], right = eyePoses[width];
  return { centre: ['x', 'y', 'z'].map(key => (left[key] + right[key]) / 2),
    spacing: Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z), up: left.up };
}, pageSampling.get(page).eyeWidth);
async function waitStereo(page) {
  const baseline = await page.evaluateHandle(width => ({ session: window.xrFixture.session, frame: window.xrFixture.frames,
    left: window.xrFixture.eyePoses[0], right: window.xrFixture.eyePoses[width], width }), pageSampling.get(page).eyeWidth);
  try {
    await page.waitForFunction(before => {
      const fixture = window.xrFixture, left = fixture.eyePoses[0], right = fixture.eyePoses[before.width];
      return fixture.session === before.session && fixture.frames >= before.frame + 4
        && left && right && left !== before.left && right !== before.right
        && [left, right].every(pose => ['x', 'y', 'z', 'yaw'].every(key => Number.isFinite(pose[key])));
    }, baseline);
  } finally { await baseline.dispose(); }
}
async function waitDraw(page, before) {
  await page.waitForFunction(previous => {
    const { ui, uiMainDraw: draw } = window.xrFixture;
    return !ui.open || draw && draw.textureVersion >= ui.textureVersion
      && [0, 1].every(eye => draw.mainEyeDraws[eye] > previous[eye]);
  }, before);
}
async function handState(page) {
  const value = await page.evaluate(() => window.xrFixture.ui.handheld);
  assert.ok(value && ['left', 'right'].includes(value.menuHand) && ['left', 'right'].includes(value.pointHand), 'The production handheld observation is connected');
  assert.equal(value.pointHand, value.menuHand === 'left' ? 'right' : 'left');
  return value;
}
async function readyForSelection(page) {
  await page.waitForFunction(() => { const ui = window.xrFixture.ui;
    return ui && !ui.handheld.rearming && (!ui.open || ui.handheld.hitReady); });
}
async function selectXRTarget(page, id, options = {}) {
  await readyForSelection(page);
  return selectSharedXRTarget(page, id, { side: options.side ?? pointHand(page) });
}
async function openXRHome(page) {
  if (!(await state(page)).open) await selectXRTarget(page, 'ui.open');
  await readyForSelection(page);
  for (let depth = 0; depth <= 8; depth++) {
    if ((await state(page)).viewId === 'home') return;
    await selectXRTarget(page, 'ui.back');
  }
  assert.fail('The XR route stack did not reach Home');
}
let xrEntryEvidenceSequence = 0;
async function readEntryPhase(page, phase) {
  return page.evaluate(phase => {
    const fixture = window.xrFixture, entry = document.querySelector('[data-ui-control="xr.session.entry"]');
    const labels = { 'VRを開始': 'start', 'VRを終了': 'exit', 'VRの描画を準備中': 'preparing',
      '描画準備をやり直す': 'preparation-retry', 'VRの接続を再確認': 'support-recheck' };
    const statusLabel = entry ? labels[entry.textContent.trim()] ?? 'other' : 'absent';
    let contextLost = null;
    try { contextLost = document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null; }
    catch { /* Keep only the fixed unavailable tag, never an exception or driver string. */ }
    return { phase, statusLabel, preparationTag: statusLabel === 'preparation-retry' ? 'failed-action'
      : statusLabel === 'preparing' ? 'pending-action' : statusLabel === 'start' ? 'start-action' : 'not-classified',
      disabled: entry?.disabled ?? null, busy: entry?.getAttribute('aria-busy') === 'true',
      requests: fixture?.requests ?? null, ends: fixture?.ends ?? null, frames: fixture?.frames ?? null,
      sessionActive: Boolean(fixture?.session && !fixture.session.ended),
      workspaceOpen: document.getElementById('exploration-ui-dialog')?.open ?? null, contextLost };
  }, phase).catch(() => ({ phase, unavailable: true }));
}
async function startXR(page) {
  const sequence = ++xrEntryEvidenceSequence, phases = []; let phase = 'controls', reset = false;
  try {
    const shell = await openView(page, 'preferences.xr');
    await page.waitForFunction(() => {
      const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled;
    });
    const before = await readEntryPhase(page, 'before-entry'); phases.push(before);
    if (before.statusLabel === 'preparation-retry') {
      // This is the product's explicit reset action, not a failed-session retry.
      // The following normal entry remains a separate trusted browser click.
      phase = 'preparation-reset'; reset = true;
      assert.equal(before.sessionActive, false);
      await uiControl(shell, 'xr.session.entry').click();
      await page.waitForFunction(requests => {
        const fixture = window.xrFixture, entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        return fixture.requests !== requests || fixture.session && !fixture.session.ended
          || entry && !entry.disabled && entry.textContent.trim() === 'VRを開始';
      }, before.requests);
      const prepared = await readEntryPhase(page, 'after-preparation-reset'); phases.push(prepared);
      assert.equal(prepared.requests, before.requests, 'Preparation reset cannot issue or retry an XR session');
      assert.equal(prepared.sessionActive, false); assert.equal(prepared.statusLabel, 'start');
    }
    phase = 'trusted-entry'; await startSharedXR(page);
    phase = 'tracked-input'; await setSyntheticHands(page);
    const actual = await handState(page); assert.equal(actual.menuHand, menuHand(page));
    pagePointers.set(page, actual.pointHand);
    if (reset) {
      phases.push(await readEntryPhase(page, 'presenting'));
      await saveEvidence(`entry-preparation-reset-${menuHand(page)}-${sequence}`, { phases });
    }
  } catch (error) {
    phases.push(await readEntryPhase(page, phase));
    await saveEvidence(`entry-failure-${menuHand(page)}-${sequence}`, { category: 'XR_ENTRY_FIXTURE_FAILED', phase, phases });
    throw error;
  }
}
async function setSyntheticHands(page) {
  const sources = await page.evaluate(() => window.xrFixture.session.inputSources.map(source => ({ side: source.handedness, grip: Boolean(source.gripSpace) })));
  for (const { side, grip } of sources) {
    const pose = side === 'left' ? { x: .1, y: .2, z: .3, w: Math.sqrt(.86) } : { x: -.2, y: .1, z: -.1, w: Math.sqrt(.94) };
    await mutate(page, { side, ...(grip ? { gripSpace: { position: { x: side === 'left' ? -.25 : .25, y: 1.35, z: -.65 }, orientation: pose } } : {}),
      targetRaySpace: { position: { x: side === 'none' ? 0 : side === 'left' ? -.19 : .19, y: 1.38, z: -.12 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } });
  }
}
async function exitXR(page) {
  const before = await page.evaluate(() => window.xrFixture.ends);
  if (!(await state(page)).open) await selectXRTarget(page, 'ui.open');
  await selectXRTarget(page, 'ui.exit');
  await page.waitForFunction(value => window.xrFixture.ends > value, before);
}
async function tap(page, id, { side = pointHand(page), fraction = .5, draw = true } = {}) {
  await readyForSelection(page);
  const previous = await page.evaluate(async ({ id, side, fraction }) => {
    const fixture = window.xrFixture; const before = fixture.uiMainDraw?.mainEyeDraws?.slice() ?? [0, 0];
    fixture.aimAtTarget({ id, side, fraction }); await fixture.mutate({ select: true, side }); return before;
  }, { id, side, fraction });
  if (draw) await waitDraw(page, previous);
}
async function view(page, purpose, child) {
  await openXRHome(page); await selectXRTarget(page, `nav.${purpose}`);
  if (purpose === 'watch' && child !== 'screening' && await target(page, 'monitor.prepare')) {
    await page.waitForFunction(() => {
      const action = document.querySelector('[data-ui-control="monitor.prepare"]');
      // The DOM may be ready a frame before the XR target receives the change.
      const drawn = window.xrFixture.uiMainDraw;
      return action?.textContent === '共有操作を開く' && !action.disabled
        && drawn?.targets.some(target => target.id === 'monitor.prepare' && target.enabled && !target.busy);
    });
    await selectXRTarget(page, 'monitor.prepare');
    await page.waitForFunction(() => !window.xrFixture.ui.targets.some(target => target.id === 'monitor.prepare'));
  }
  if (child) await selectXRTarget(page, `nav.${purpose}.${child}`);
}
async function travel(page, world, place) {
  await view(page, 'travel'); await selectXRTarget(page, `nav.travel.world.${world}`);
  await selectXRTarget(page, `travel.${world}.${place}`);
  await page.waitForURL(url => url.searchParams.get('world') === world && url.searchParams.get('place') === place);
  await waitStereo(page);
}
async function capture(page, name, dimensions = [320, 480]) {
  const result = await page.evaluate(() => window.xrFixture.requestStereoCapture());
  return persistCapture(page, name, result, dimensions);
}
async function persistCapture(page, name, result, dimensions) {
  name = `${name}-menu-${menuHand(page)}`;
  for (const eye of result.eyes) {
    const match = /^data:image\/png;base64,(.+)$/.exec(eye.png); assert.ok(match);
    await writeFile(join(evidence, `${name}-${eye.eye === 0 ? 'left' : 'right'}.png`), Buffer.from(match[1], 'base64'));
  }
  await writeFile(join(evidence, `${name}.json`), JSON.stringify({ ...result,
    eyes: result.eyes.map(({ png: _png, ...safe }) => safe) }, null, 2) + '\n');
  assert.deepEqual(result.eyes.map(eye => eye.eye), [0, 1]);
  assert.equal(result.eyes[0].textureVersion, result.eyes[1].textureVersion);
  for (const eye of result.eyes) {
    assert.ok(eye.drawCount > 0 && eye.uploadedVersion >= result.textureVersion);
    assert.equal(eye.framebufferStatus, 36053, 'The selected read framebuffer is complete');
    assert.equal(eye.errorAfterRead, 0, 'Actual eye framebuffer readback succeeds');
    assert.ok(eye.pose && ['x', 'y', 'z', 'yaw'].every(key => Number.isFinite(eye.pose[key])), 'The captured eye has its actual draw pose');
    assert.ok(eye.maxChannel - eye.minChannel > 20, 'The actual eye framebuffer contains visible contrast');
    assert.deepEqual([eye.width, eye.height], dimensions);
  }
  return result;
}
async function target(page, id) {
  return page.evaluate(id => window.xrFixture.ui.targets.find(target => target.id === id), id);
}
async function showTarget(page, id) {
  await scrollXRTo(page, 0, { side: pointHand(page) });
  for (let step = 0; step < 64; ++step) {
    if (await target(page, id)) return;
    const ui = await state(page);
    assert.ok(ui.scrollOffset < ui.maxScroll, 'The target is reachable through continuous content');
    await scrollXRTo(page, Math.min(ui.maxScroll, ui.scrollOffset + ui.viewport.height / 2), { side: pointHand(page) });
  }
  assert.fail('The target was not found in bounded continuous content');
}

const saveEvidence = (name, value) => writeFile(join(evidence, `${name}.json`), JSON.stringify(value, null, 2) + '\n');
function matrix(value) {
  assert.ok(Array.isArray(value) && value.length === 16 && value.every(Number.isFinite), 'Actual observed matrix is finite');
  return new Matrix4().fromArray(value);
}
function poseDifference(actual, expected) {
  const ap = new Vector3(), aq = new Quaternion(), as = new Vector3(), ep = new Vector3(), eq = new Quaternion(), es = new Vector3();
  actual.decompose(ap, aq, as); expected.decompose(ep, eq, es); aq.normalize(); eq.normalize();
  return { meters: ap.distanceTo(ep), degrees: 2 * Math.acos(Math.min(1, Math.abs(aq.dot(eq)))) * 180 / Math.PI,
    matrixMaximum: Math.max(...actual.elements.map((value, index) => Math.abs(value - expected.elements[index]))) };
}
async function observeGeometry(page) {
  return page.evaluate(() => structuredClone({ ui: window.xrFixture.ui, fixtureFrame: window.xrFixture.frames,
    measurement: window.xrHandheldMeasurement.read() }));
}
async function assertActualModels(page, profile) {
  await page.waitForFunction(profile => {
    const h = window.xrFixture.ui.handheld;
    return h.models.length === 2 && h.models.every(model => model.assetState === 'ready' && model.profile === profile
      && model.visible && model.actualEyeDraws.length === 2 && model.drawnAtFrame.length === 2
      && model.actualEyeDraws.every(value => value > 0) && model.drawnAtFrame.every(value => value === h.frameId));
  }, profile);
}
async function verifyGripOracle(page, label) {
  const observed = await observeGeometry(page), h = observed.ui.handheld, rig = matrix(h.rigMatrix), errors = [];
  assert.equal(observed.measurement.referenceAudit.mismatches, 0);
  assert.equal(observed.measurement.referenceAudit.unknown, 0);
  for (const model of h.models) {
    const rawGrip = observed.measurement.inputPoses[`${model.side}:gripSpace`];
    const rawRay = observed.measurement.inputPoses[`${model.side}:targetRaySpace`];
    assert.equal(rawGrip.tracked, true); assert.equal(rawRay.tracked, true);
    assert.equal(rawGrip.fixtureFrame, observed.fixtureFrame); assert.equal(rawRay.fixtureFrame, observed.fixtureFrame);
    const expected = rig.clone().multiply(matrix(rawGrip.matrix)), actual = matrix(model.gripMatrix);
    const error = poseDifference(actual, expected); errors.push({ side: model.side, ...error });
    assert.ok(error.meters <= 1e-4 && error.degrees <= .1);
    assert.ok(new Vector3().setFromMatrixPosition(matrix(rawGrip.matrix)).distanceTo(new Vector3().setFromMatrixPosition(matrix(rawRay.matrix))) > .1,
      'The actual queried grip and ray positions are deliberately distinct');
  }
  await saveEvidence(label, { observed, errors }); return observed;
}

test('XR-PRESENTATION-CLOCK-01 quality and travel complete on XR frames while Window RAF is withheld', { timeout }, async t => {
  activeMenuHand = 'left';
  const page = await newPage(t, { world: 'overlook', place: 'main-deck', layerType: 'base' });
  await setQuality(page, 'light'); await startXR(page); await waitStereo(page); await openXRHome(page);
  const side = pointHand(page), observations = [];
  await page.evaluate(() => {
    const f = window.xrFixture;
    window.xrPresentationClockRegression = { session: f.session, sources: [...f.session.inputSources],
      gamepads: f.session.inputSources.map(source => source.gamepad), ui: document.querySelector('.coast-ui') };
  });
  const restore = () => page.evaluate(() => window.xrPresentationClockRegression?.restore?.()).catch(() => {});
  async function completeWhileWindowIsWithheld(id, expected) {
    await readyForSelection(page);
    await page.evaluate(async ({ id, side }) => {
      const f = window.xrFixture; f.aimAtTarget({ id, side });
      await f.mutate({ side, axes: [0, 0], frames: 3 });
    }, { id, side });
    await readyForSelection(page);
    const before = await page.evaluate(({ id, side }) => {
      const f = window.xrFixture, p = window.xrPresentationClockRegression, ui = f.ui;
      if (!ui.hitReady || ui.handheld.rearming || !ui.targets.some(target => target.id === id && target.enabled)) throw Error('XR_TARGET_NOT_READY');
      const pointer = f.session.inputSources.find(source => source.handedness === side);
      if (!pointer || pointer.gamepad.axes.some(value => Math.abs(value) > .18)
        || pointer.gamepad.buttons.some(button => button.pressed)) throw Error('XR_POINTER_NOT_NEUTRAL');
      const request = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
      const queue = new Map(), restored = new Map(); let next = -1;
      p.withheld = true; p.queued = p.executed = p.cancelled = 0; p.sentinelRan = false;
      window.requestAnimationFrame = callback => { const handle = next--; queue.set(handle, callback); ++p.queued; return handle; };
      window.cancelAnimationFrame = handle => {
        if (queue.delete(handle)) { ++p.cancelled; return; }
        if (restored.has(handle)) { const native = restored.get(handle); restored.delete(handle); ++p.cancelled; return cancel.call(window, native); }
        return cancel.call(window, handle);
      };
      p.restore = () => {
        if (!p.withheld) return;
        p.withheld = false; window.requestAnimationFrame = request;
        for (const [handle, callback] of queue) restored.set(handle, request.call(window, time => {
          restored.delete(handle); ++p.executed; callback(time);
          if (!restored.size) window.cancelAnimationFrame = cancel;
        }));
        queue.clear(); if (!restored.size) window.cancelAnimationFrame = cancel;
      };
      // Verify that the withheld Window clock is effective even when the fixed consumer never uses it.
      window.requestAnimationFrame(() => { p.sentinelRan = true; });
      return { frames: f.frames, requests: f.requests, ends: f.ends };
    }, { id, side });
    try {
      await page.evaluate(({ id, side }) => {
        const f = window.xrFixture; f.aimAtTarget({ id, side });
        return f.mutate({ side, select: true });
      }, { id, side });
      // Explicit timer polling: default RAF polling would itself depend on the clock under test.
      // Keep the page's existing timeout; this is a completion regression, not a response-time proxy.
      await page.waitForFunction(({ before, expected }) => {
        const f = window.xrFixture, ui = document.querySelector('.coast-ui');
        if (f.frames < before.frames + 8) return false;
        if (expected === 'quality') return ui?.dataset.uiAppliedQuality === 'high' && !ui.dataset.uiPendingQuality;
        const url = new URL(location.href);
        return url.searchParams.get('world') === 'coast' && url.searchParams.get('place') === 'inlet'
          && ui !== window.xrPresentationClockRegression.ui;
      }, { before, expected }, { polling: 25 });
      const actual = await page.evaluate(() => {
        const f = window.xrFixture, p = window.xrPresentationClockRegression, ui = document.querySelector('.coast-ui');
        return { frames: f.frames, requests: f.requests, ends: f.ends, sameSession: f.session === p.session,
          sessionEnded: f.session.ended, sameSources: p.sources.length === f.session.inputSources.length
            && p.sources.every((source, index) => source === f.session.inputSources[index] && source.gamepad === p.gamepads[index]),
          applied: ui.dataset.uiAppliedQuality, pending: ui.dataset.uiPendingQuality ?? null,
          rootChanged: ui !== p.ui, withheld: p.withheld, queued: p.queued, executed: p.executed, sentinelRan: p.sentinelRan };
      });
      observations.push({ action: expected, before, actual });
      assert.ok(actual.frames >= before.frames + 8); assert.equal(actual.sameSession, true); assert.equal(actual.sameSources, true);
      assert.equal(actual.sessionEnded, false); assert.equal(actual.requests, before.requests); assert.equal(actual.ends, before.ends);
      assert.equal(actual.withheld, true); assert.ok(actual.queued >= 1); assert.equal(actual.executed, 0); assert.equal(actual.sentinelRan, false);
      assert.equal(actual.pending, null);
      if (expected === 'quality') { assert.equal(actual.applied, 'high'); assert.equal(actual.rootChanged, false); }
      else assert.equal(actual.rootChanged, true);
    } finally { await restore(); }
  }
  try {
    await selectXRTarget(page, 'nav.preferences'); await selectXRTarget(page, 'settings.quality');
    await completeWhileWindowIsWithheld('settings.quality:high', 'quality');
    // Choice editors remain open after applying a value.
    await selectXRTarget(page, 'settings.quality:light');
    await page.waitForFunction(() => document.querySelector('.coast-ui')?.dataset.uiAppliedQuality === 'light'
      && !document.querySelector('.coast-ui')?.dataset.uiPendingQuality);
    await openXRHome(page); await selectXRTarget(page, 'nav.travel'); await selectXRTarget(page, 'nav.travel.world.coast');
    await completeWhileWindowIsWithheld('travel.coast.inlet', 'travel');
    await saveEvidence('presentation-clock-quality-travel', observations);
  } finally { await restore(); }
});

test('XR-MENU-SCROLL-01 direct entries, held scrolling, clipped targets and Back use the actual stereo menu', { timeout }, async t => {
  const page = await newPage(t, { highResolution: true }); await startXR(page); await waitStereo(page); await openXRHome(page);
  const home = await state(page);
  assert.deepEqual(home.targets.filter(target => !target.id.startsWith('ui.')).slice(0, 2).map(target => target.id), ['nav.preferences.xr', 'nav.watch']);
  assert.equal(home.targets.some(target => ['ui.next', 'ui.previous'].includes(target.id)), false);
  await capture(page, 'menu-scroll-home', [2048, 1539]);
  await selectXRTarget(page, 'nav.preferences.xr');
  assert.equal((await state(page)).viewId, 'preferences.xr');
  const initialVR = await state(page);
  assert.equal(initialVR.scrollOffset, 0);
  assert.deepEqual(initialVR.targets.filter(target => !target.id.startsWith('ui.')).slice(0, 2).map(target => target.id), ['xr.session.entry', 'xr.comfort.vignette']);
  assert.equal((await target(page, 'xr.comfort.vignette')).selected, false);
  assert.match(await uiControl(page, 'xr.comfort.vignette').textContent(), /移動時の視野制限（ビネット）.*オフ/);
  assert.match(await page.locator('[data-ui-command-status="xr.comfort.vignette"]').textContent(), /移動中だけ視野の周辺を暗くします.*初期設定はオフ/);
  assert.equal(await page.evaluate(() => Boolean(window.xrPublicCanvas.buttons.vignette)), true, 'The authored vignette label reached the actual Canvas sink');
  await capture(page, 'menu-vr-preferences-initial', [2048, 1539]);
  await selectXRTarget(page, 'xr.comfort.vignette'); assert.equal((await target(page, 'xr.comfort.vignette')).selected, true);
  await selectXRTarget(page, 'xr.comfort.vignette'); assert.equal((await target(page, 'xr.comfort.vignette')).selected, false);
  const side = pointHand(page);
  await mutate(page, { side, axes: [0, 0], frames: 3 });
  await mutate(page, { side, axes: [0, 1], frames: 4 }); const first = await state(page);
  await mutate(page, { side, axes: [0, 1], frames: 4 }); const held = await state(page);
  assert.ok(first.scrollOffset > 0 && held.scrollOffset > first.scrollOffset, 'The same held stick keeps moving the content');
  assert.ok(held.scrollOffset - first.scrollOffset <= 144 + 1e-6, 'Bounded frame delta prevents a page-sized jump');
  assert.equal(held.hitReady, false, 'New row selection remains closed during held scrolling');
  await mutate(page, { side, axes: [0, 0], frames: 3 }); await readyForSelection(page);
  const clipped = await state(page), viewport = clipped.viewport;
  assert.ok(clipped.targets.filter(target => !target.id.startsWith('ui.')).every(target => target.rect.y >= viewport.y
    && target.rect.y + target.rect.height <= viewport.y + viewport.height), 'Hit rectangles remain inside the painted content clip');
  assert.ok(clipped.scrollbar.thumb.height < clipped.scrollbar.track.height);
  await capture(page, 'menu-scroll-partial-content', [2048, 1539]);
  await showTarget(page, 'xr.input.guide'); const restoreOffset = (await state(page)).scrollOffset;
  await selectXRTarget(page, 'xr.input.guide'); assert.equal((await state(page)).scrollOffset, 0);
  await scrollXRTo(page, (await state(page)).maxScroll, { side }); const end = await state(page);
  assert.equal(end.scrollOffset, end.maxScroll);
  for (const id of ['ui.back', 'ui.close', 'ui.exit']) assert.ok(end.targets.some(target => target.id === id));
  await capture(page, 'menu-scroll-detail-end', [2048, 1539]);
  await selectXRTarget(page, 'ui.back'); assert.ok(Math.abs((await state(page)).scrollOffset - restoreOffset) < 1);
  await openXRHome(page); await selectXRTarget(page, 'nav.watch');
  assert.match((await state(page)).viewId, /^watch\.(source|session)$/);
  await saveEvidence('menu-scroll-direct-input', { home, initialVR, first, held, clipped, end, restoredOffset: restoreOffset,
    scope: 'Actual synthetic input and stereo output; physical HMD operation remains separate' });
  await exitXR(page);
});

roleTest('XR-QUALITY-22 actual quality commands retain XR layer dimensions and apply supported foveation', { timeout }, async t => {
  for (const layerType of ['base', 'projection']) await t.test(layerType, async t => {
    const page = await newPage(t, { layerType }); await startXR(page); await waitStereo(page);
    const baseline = await page.evaluateHandle(() => {
      const f = window.xrFixture, canvas = document.querySelector('canvas.coast-view'), layer = f.layer;
      const sample = { session: f.session, layer, scale: f.scaleFactor, width: layer.textureWidth ?? layer.framebufferWidth,
        height: layer.textureHeight ?? layer.framebufferHeight, canvas: [canvas.width, canvas.height],
        requests: f.requests, ends: f.ends, draws: f.xrDraws, active: true, samples: 0, stable: true };
      const observe = () => {
        if (!sample.active) return;
        sample.samples++;
        sample.stable &&= f.session === sample.session && f.layer === layer && f.scaleFactor === sample.scale
          && (f.layer.textureWidth ?? f.layer.framebufferWidth) === sample.width
          && (f.layer.textureHeight ?? f.layer.framebufferHeight) === sample.height
          && canvas.width === sample.canvas[0] && canvas.height === sample.canvas[1]
          && f.requests === sample.requests && f.ends === sample.ends;
        requestAnimationFrame(observe);
      };
      observe(); return sample;
    });
    try {
      assert.equal(await page.evaluate(() => window.xrFixture.scaleFactor), 1);
      assert.equal(await page.evaluate(() => window.xrFixture.layer.fixedFoveation), 0);
      for (const quality of ['high', 'light', 'high']) {
        await view(page, 'preferences', 'display');
        await selectXRTarget(page, 'settings.quality'); await selectXRTarget(page, `settings.quality:${quality}`);
        await page.waitForFunction(quality => {
          const root = document.querySelector('.coast-ui');
          return root?.dataset.uiAppliedQuality === quality && !root.dataset.uiPendingQuality
            && window.xrFixture.layer.fixedFoveation === 0;
        }, quality);
        await waitStereo(page);
      }
      const observation = await baseline.evaluate(sample => {
        sample.active = false;
        return { stable: sample.stable, samples: sample.samples, scale: sample.scale, width: sample.width, height: sample.height,
          actualXRDrawsAdvanced: window.xrFixture.xrDraws > sample.draws, requests: window.xrFixture.requests };
      });
      assert.equal(observation.stable, true, 'Every sampled quality-transition frame retains the session, layer, scale and framebuffer dimensions');
      assert.ok(observation.samples > 0); assert.equal(observation.actualXRDrawsAdvanced, true);
      await exitXR(page); await startXR(page); await waitStereo(page);
      assert.equal(await page.evaluate(() => document.querySelector('.coast-ui').dataset.uiAppliedQuality), 'high');
      assert.equal(await page.evaluate(() => window.xrFixture.scaleFactor), 1);
      assert.equal(await page.evaluate(() => window.xrFixture.layer.fixedFoveation), 0);
      assert.equal(await baseline.evaluate(sample => window.xrFixture.session !== sample.session && window.xrFixture.layer !== sample.layer), true);
      assert.equal(await page.evaluate(() => window.xrFixture.requests), observation.requests + 1);
      await saveEvidence(`xr-quality-${layerType}-${menuHand(page)}`, { ...observation,
        scope: 'Actual application commands, synthetic layer properties and real WebGL draw continuation; no peripheral pixel or physical HMD quality claim' });
      await exitXR(page);
    } finally { await baseline.evaluate(sample => { sample.active = false; }).catch(() => {}); await baseline.dispose(); }
  });
});

roleTest('XR-HANDS-21 mapped menu buttons keep exploration clear and preserve the tracking fallback', { timeout }, async t => {
  const page = await newPage(t); await startXR(page); await waitStereo(page); await readyForSelection(page);
  const role = menuHand(page), pointer = pointHand(page);
  assert.equal((await state(page)).open, false); assert.equal((await state(page)).launcher.visible, false);
  await page.evaluate(side => window.xrFixture.aimAtTarget({ id: 'ui.open', side }), pointer);
  await mutate(page, { select: true, side: pointer, frames: 3 });
  assert.equal((await state(page)).open, false, 'The hidden launcher cannot be selected');
  const closed = await state(page);
  assert.deepEqual(closed.launcher.mainEyeDraws, [0, 0], 'Neither actual main eye drew a launcher while exploring');
  await mutate(page, { side: role, button: 4, pressed: true, frames: 2 });
  assert.equal((await state(page)).open, true);
  await mutate(page, { frames: 8 }); assert.equal((await state(page)).open, true, 'Holding the physical button does not toggle again');
  await mutate(page, { side: role, button: 4, pressed: false, frames: 3 });
  await selectXRTarget(page, 'ui.close'); await readyForSelection(page);
  await mutate(page, { side: role, targetRaySpace: { tracked: false }, gripSpace: { tracked: false }, frames: 4 });
  assert.equal((await state(page)).launcher.visible, true, 'A present but untracked menu hand cannot provide a physical toggle');
  assert.ok((await state(page)).launcher.mainEyeDraws.every(count => count > 0), 'The alternative entry is actually drawn in both eyes');
  await selectXRTarget(page, 'ui.open'); await readyForSelection(page);
  assert.equal((await state(page)).open, true); await selectXRTarget(page, 'ui.close'); await readyForSelection(page);
  await page.evaluate(side => window.xrFixture.aimAtTarget({ id: 'ui.open', side }), pointer);
  await mutate(page, { frames: 2 });
  await mutate(page, { side: pointer, button: 0, pressed: true, select: { side: pointer, phase: 'start' } });
  await mutate(page, { side: role, targetRaySpace: { tracked: true }, gripSpace: { tracked: true }, frames: 3 });
  assert.equal((await state(page)).launcher.visible, false);
  await mutate(page, { select: { side: pointer, phase: 'commit' }, frames: 1 });
  await mutate(page, { side: pointer, button: 0, pressed: false, select: { side: pointer, phase: 'end' }, frames: 3 });
  assert.equal((await state(page)).open, false, 'An old launcher press is not carried across restored physical access');
  await readyForSelection(page); await openXRHome(page); await capture(page, `launcher-button-open-${role}`);
  await saveEvidence(`launcher-policy-${role}`, { closed, restored: await state(page) });
  await exitXR(page);
});

roleTest('XR-HANDS-06 actual grip models and target rays keep independent transformed poses', { timeout }, async t => {
  for (const layerType of ['base', 'projection']) await t.test(layerType, async t => {
    const page = await newPage(t, { world: 'residence', place: 'living-theater', layerType, highResolution: true, measure: true });
    await startXR(page); await waitStereo(page);
    await mutate(page, { side: pointHand(page), axes: [1, 0], frames: 3 }); await mutate(page, { side: pointHand(page), axes: [0, 0] });
    const first = await verifyGripOracle(page, `grip-initial-${layerType}-${menuHand(page)}`);
    const rig = matrix(first.ui.handheld.rigMatrix);
    assert.ok(new Vector3().setFromMatrixPosition(rig).length() > 10, 'The world rig is not at the tracking origin');
    assert.ok(Math.abs(Math.atan2(rig.elements[8], rig.elements[0])) > .1, 'The tested rig has a nonzero world yaw');
    const unchangedRay = first.measurement.inputPoses[`${menuHand(page)}:targetRaySpace`].matrix;
    await mutate(page, { side: menuHand(page), gripSpace: { position: { x: menuHand(page) === 'left' ? -.29 : .29, y: 1.37, z: -.67 } } });
    const moved = await verifyGripOracle(page, `grip-moved-${layerType}-${menuHand(page)}`);
    assert.deepEqual(moved.measurement.inputPoses[`${menuHand(page)}:targetRaySpace`].matrix, unchangedRay);
    for (const previous of first.ui.handheld.models) {
      const current = moved.ui.handheld.models.find(model => model.side === previous.side);
      const local = matrix(previous.gripMatrix).invert().multiply(matrix(previous.modelMatrix));
      const expectedModel = matrix(current.gripMatrix).multiply(local);
      assert.ok(poseDifference(matrix(current.modelMatrix), expectedModel).meters <= 1e-4, 'Authored model correction is applied exactly once as a child');
    }
    await setSyntheticHands(page);
    await openXRHome(page); await view(page, 'environment', 'sound');
    const bodyBefore = (await observeGeometry(page)).ui.handheld.models.map(model => model.gripMatrix);
    await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: 'settings.sound.footsteps', side: pointHand(page) });
    await mutate(page, { frames: 3 });
    const aimed = await observeGeometry(page); assert.deepEqual(aimed.ui.handheld.models.map(model => model.gripMatrix), bodyBefore);
    assert.equal(aimed.ui.handheld.targetId, 'settings.sound.footsteps'); assert.equal(aimed.ui.handheld.reticle.visible, true);
    const before = (await target(page, 'settings.sound.footsteps')).selected;
    await selectXRTarget(page, 'settings.sound.footsteps');
    assert.equal((await target(page, 'settings.sound.footsteps')).selected, !before);
    await capture(page, `model-ray-independent-${layerType}`, [2048, 1539]);
    await mutate(page, { side: pointHand(page), skipRendering: true });
    const skipped = await handState(page); assert.equal(skipped.models.find(model => model.side === pointHand(page)).visible, false);
    const draws = skipped.models.find(model => model.side === pointHand(page)).actualEyeDraws.slice();
    const still = (await target(page, 'settings.sound.footsteps')).selected;
    await selectXRTarget(page, 'settings.sound.footsteps'); assert.equal((await target(page, 'settings.sound.footsteps')).selected, !still);
    assert.deepEqual((await handState(page)).models.find(model => model.side === pointHand(page)).actualEyeDraws, draws, 'Body-only skip does not produce model draw callbacks');
    await mutate(page, { side: pointHand(page), skipRendering: false }); await assertActualModels(page, 'meta-quest-touch-plus');
    await exitXR(page);
  });
});

async function buttonEdge(page, side, button, frames = 2) {
  await mutate(page, { side, button, pressed: true, frames }); await mutate(page, { side, button, pressed: false });
}
async function elapsedFrames(page, milliseconds) {
  return page.evaluate(async duration => { const start = performance.now();
    while (performance.now() - start < duration) await window.xrFixture.mutate({ frames: 1 });
    return performance.now() - start;
  }, milliseconds);
}
async function mainFrame(page) {
  const frame = await page.evaluate(() => window.xrMainFrame);
  assert.equal(frame.phase, 'after'); assert.ok(Number.isSafeInteger(frame.frameId));
  assert.equal(typeof frame.sceneInputReady, 'boolean'); return frame;
}
roleTest('XR-HANDS-07 configured roles preserve every mapped action and reject held re-entry', { timeout }, async t => {
  const page = await newPage(t); await startXR(page); await waitStereo(page);
  const role = menuHand(page), pointer = pointHand(page);
  await mutate(page, { side: role, button: 4, pressed: true });
  assert.equal((await state(page)).open, true);
  await mutate(page, { side: role, button: 4, pressed: true, frames: 20 });
  assert.equal((await state(page)).open, true, 'Held primary does not toggle a second time');
  await mutate(page, { side: role, button: 4, pressed: false }); await readyForSelection(page);
  await buttonEdge(page, role, 4); assert.equal((await state(page)).open, false);
  await mutate(page, { frames: 3 }); assert.equal((await mainFrame(page)).sceneInputReady, true);
  const beforeMove = await eyePose(page);
  await mutate(page, { side: role, axes: [0, -.8], frames: 12 }); await mutate(page, { side: role, axes: [0, 0] });
  const moved = await eyePose(page); assert.ok(Math.hypot(...moved.centre.map((v, i) => v - beforeMove.centre[i])) > .05);
  const beforeSnap = await page.evaluate(() => Object.values(window.xrFixture.eyePoses)[0].yaw);
  await mutate(page, { side: pointer, axes: [1, 0], frames: 2 }); await mutate(page, { side: pointer, axes: [0, 0] });
  assert.ok(Math.abs(await page.evaluate(() => Object.values(window.xrFixture.eyePoses)[0].yaw) - beforeSnap) > .1);
  const ground = (await eyePose(page)).centre[1]; await buttonEdge(page, pointer, 4, 3);
  assert.ok((await eyePose(page)).centre[1] > ground + .03, 'Pointer primary is jump');
  await page.waitForFunction(y => Math.abs((window.xrFixture.eyePoses[0].y + window.xrFixture.eyePoses[320].y) / 2 - y) < .03, ground);
  await buttonEdge(page, role, 5); assert.match(await page.locator('[data-ui-movement]').textContent(), /飛行/);
  const beforeUp = (await eyePose(page)).centre[1]; await buttonEdge(page, pointer, 4, 10);
  const up = (await eyePose(page)).centre[1]; assert.ok(up > beforeUp + .03, 'Pointer primary ascends in flight');
  await buttonEdge(page, pointer, 5, 10); assert.ok((await eyePose(page)).centre[1] < up - .03, 'Pointer secondary descends');
  await buttonEdge(page, role, 5);
  await openXRHome(page); const stationary = await eyePose(page), offset = (await state(page)).scrollOffset;
  await mutate(page, { side: role, axes: [0, -1], frames: 8 }); await mutate(page, { side: role, axes: [0, 0] });
  const masked = await eyePose(page); assert.ok(Math.hypot(...masked.centre.map((v, i) => v - stationary.centre[i])) < .02);
  assert.equal((await state(page)).scrollOffset, offset, 'The movement/menu stick cannot scroll the open menu');
  assert.equal((await mainFrame(page)).sceneInputReady, false);
  await mutate(page, { side: pointer, axes: [0, 1], frames: 2 });
  const scrolling = await state(page);
  assert.ok(scrolling.scrollOffset > offset, 'Only the point stick scrolls the menu content');
  assert.equal(scrolling.scrolling, true); assert.equal(scrolling.hitReady, false, 'Held scrolling rejects new row selection');
  await mutate(page, { side: pointer, axes: [0, 0] }); await readyForSelection(page);
  assert.equal((await state(page)).scrolling, false, 'Neutral ends continuous scrolling before a fresh selection');
  await view(page, 'preferences', 'xr'); await selectXRTarget(page, 'xr.menu.hand');
  const next = role === 'left' ? 'right' : 'left';
  await page.evaluate(async ({ oldPoint, option }) => {
    const f = window.xrFixture; f.aimAtTarget({ id: option, side: oldPoint });
    await f.mutate({ select: { side: oldPoint, phase: 'start' } });
    for (const side of ['left', 'right']) await f.mutate({ side, axes: [.8, .8], button: 0, pressed: true, squeeze: true, frames: 0 });
    await f.mutate({ select: { side: oldPoint, phase: 'commit' } });
    await f.mutate({ frames: 3 }); // Process the new role while every control is still held.
  }, { oldPoint: pointer, option: `xr.menu.hand:${next}` });
  const held = await handState(page); assert.equal(held.menuHand, next); assert.equal(held.rearming, true);
  assert.equal((await state(page)).viewId, 'preferences.xr');
  pageRoles.set(page, next); pagePointers.set(page, role);
  const release = await page.evaluate(async oldPointer => {
    const f = window.xrFixture;
    await f.mutate({ select: { side: oldPointer, phase: 'end' }, frames: 0 });
    for (const side of ['left', 'right']) await f.mutate({ side, axes: [0, 0], button: 0, pressed: false, squeeze: false, frames: 0 });
    await f.mutate({ frames: 1 }); const first = structuredClone(f.ui.handheld);
    await f.mutate({ frames: 1 }); return { first, second: structuredClone(f.ui.handheld) };
  }, pointer);
  await saveEvidence(`role-neutral-${role}`, { held, release });
  assert.equal(release.first.rearming, true); assert.equal(release.second.rearming, false);
  await exitXR(page);
});

async function startPanelPress(page) {
  await page.evaluate(async side => {
    const fixture = window.xrFixture;
    await fixture.mutate({ side, button: 0, pressed: true, select: { side, phase: 'start' } });
    // Select events return immediately. Read feedback only after the next XR
    // frame publishes the panel, without waiting for a particular result.
    await fixture.mutate({ frames: 1 });
  }, pointHand(page));
}

roleTest('XR-HANDS-08 world-fixed anchor, captured hit plane and safety retain the same rendered transform', { timeout }, async t => {
  const page = await newPage(t, { measure: true }); await startXR(page); await openXRHome(page);
  await view(page, 'environment', 'sound');
  await mutate(page, { side: pointHand(page), targetRaySpace: { orientation: { x: 0, y: 1, z: 0, w: 0 } } });
  await elapsedFrames(page, 300);
  const jitter = await page.evaluate(async side => {
    const f = window.xrFixture, source = f.session.inputSources.find(value => value.handedness === side);
    const base = structuredClone(source.gripSpace.transform.position), q = structuredClone(source.gripSpace.transform.orientation);
    const initial = f.ui.panel.matrix.slice(), presentationEpoch = f.ui.handheld.presentationEpoch, start = performance.now(), rows = [];
    for (let i = 0; i < 120; i++) {
      const elapsed = performance.now() - start, wave = Math.sin(elapsed / 1000 * Math.PI * 20), half = .5 * Math.PI / 180 * wave / 2;
      const s = Math.sin(half), c = Math.cos(half);
      await f.mutate({ side, gripSpace: { position: { ...base, x: base.x + .002 * wave },
        orientation: { x: c * q.x + s * q.z, y: c * q.y + s * q.w, z: c * q.z - s * q.x, w: c * q.w - s * q.y } }, frames: 1 });
      rows.push({ elapsed, fixtureFrame: f.frames, panel: f.ui.panel.matrix.slice(), handheld: structuredClone(f.ui.handheld) });
    }
    await f.mutate({ side, gripSpace: { position: base, orientation: q }, frames: 1 });
    return { initial, presentationEpoch, base, q, rows };
  }, menuHand(page));
  await saveEvidence(`anchor-jitter-${menuHand(page)}`, jitter);
  assert.equal(jitter.rows.length, 120);
  for (const row of jitter.rows) {
    const drift = poseDifference(matrix(row.panel), matrix(jitter.initial));
    assert.ok(drift.meters <= 1e-6 && drift.degrees <= .001, 'Grip jitter cannot move the world-fixed reading surface');
    assert.equal(row.handheld.presentationEpoch, jitter.presentationEpoch);
    assert.equal(row.handheld.anchorMode, 'viewer-fallback'); assert.equal(row.handheld.opacity, 1);
    assert.equal(row.handheld.panelVisible && row.handheld.hitReady, true);
  }
  await elapsedFrames(page, 250);
  const step = await page.evaluate(async ({ side, sign }) => {
    const f = window.xrFixture, source = f.session.inputSources.find(value => value.handedness === side);
    const before = structuredClone(f.ui), base = structuredClone(source.gripSpace.transform.position), dx = sign * .1;
    const start = performance.now(), rows = [];
    await f.mutate({ side, gripSpace: { position: { ...base, x: base.x + dx } }, frames: 1 });
    while (true) {
      const elapsed = performance.now() - start;
      rows.push({ elapsed, panel: f.ui.panel.matrix.slice(), handheld: structuredClone(f.ui.handheld) });
      if (elapsed >= 200) break;
      await f.mutate({ frames: 1 });
    }
    return { before, dx, base, rows };
  }, { side: menuHand(page), sign: menuHand(page) === 'left' ? 1 : -1 });
  await saveEvidence(`anchor-step-${menuHand(page)}`, step);
  assert.ok(step.rows.some(row => row.elapsed >= 200));
  for (const row of step.rows) {
    assert.deepEqual(row.panel, step.before.panel.matrix, 'A100mm grip step leaves every displayed panel sample fixed');
    assert.equal(row.handheld.presentationEpoch, step.before.handheld.presentationEpoch);
    assert.equal(row.handheld.opacity, 1); assert.equal(row.handheld.panelVisible && row.handheld.hitReady, true);
  }
  const gaps = [];
  for (const duration of [160, 700]) {
    const initial = await state(page);
    await mutate(page, { side: menuHand(page), gripSpace: { tracked: false }, frames: 1 });
    const early = await state(page); await elapsedFrames(page, duration); const lost = await state(page);
    await mutate(page, { side: menuHand(page), gripSpace: { tracked: true }, frames: 1 });
    await elapsedFrames(page, 700); const recovered = await state(page);
    for (const observed of [early, lost, recovered]) {
      assert.deepEqual(observed.panel.matrix, initial.panel.matrix);
      assert.equal(observed.handheld.presentationEpoch, initial.handheld.presentationEpoch);
      assert.equal(observed.handheld.panelVisible && observed.handheld.hitReady, true);
      assert.equal(observed.handheld.opacity, 1); assert.equal(observed.handheld.anchorMode, 'viewer-fallback');
    }
    gaps.push({ duration, initial, early, lost, recovered });
  }
  await saveEvidence(`anchor-grip-gaps-${menuHand(page)}`, gaps);
  await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: 'settings.sound.footsteps', side: pointHand(page) });
  await page.waitForFunction(() => window.xrFixture.ui.handheld.frozen);
  const before = (await target(page, 'settings.sound.footsteps')).selected;
  await startPanelPress(page);
  const frozen = await state(page);
  await mutate(page, { side: menuHand(page), gripSpace: { position: { ...step.base, x: step.base.x + step.dx + .04 } } });
  const drift = poseDifference(matrix((await state(page)).panel.matrix), matrix(frozen.panel.matrix));
  assert.ok(drift.meters <= .001 && drift.degrees <= .1);
  const geometry = await observeGeometry(page), h = geometry.ui.handheld, plane = matrix(geometry.ui.panel.matrix);
  const origin = new Vector3(...h.ray.origin), direction = new Vector3(...h.ray.direction).normalize(), normal = new Vector3().setFromMatrixColumn(plane, 2).normalize();
  const distance = normal.dot(new Vector3().setFromMatrixPosition(plane).sub(origin)) / normal.dot(direction);
  const hit = origin.clone().addScaledVector(direction, distance), reticle = new Vector3().setFromMatrixPosition(matrix(h.reticle.matrix));
  assert.ok(reticle.distanceTo(hit) <= .002, 'The visible reticle is on the same actual hit plane');
  await capture(page, `anchor-pressed-${menuHand(page)}`);
  await mutate(page, { side: menuHand(page), gripSpace: { position: { ...step.base, x: step.base.x + step.dx + .13 } } });
  assert.equal((await handState(page)).feedback, 'pressed', 'Grip movement does not retire a world-fixed captured hit');
  await mutate(page, { select: { side: pointHand(page), phase: 'commit' } });
  assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, before);
  await mutate(page, { select: { side: pointHand(page), phase: 'commit' } });
  assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, before, 'One captured press invokes only once');
  await mutate(page, { side: pointHand(page), button: 0, pressed: false, select: { side: pointHand(page), phase: 'end' } });
  await readyForSelection(page);
  await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: 'settings.sound.footsteps', side: pointHand(page) });
  await mutate(page, { frames: 2 }); await readyForSelection(page);
  await startPanelPress(page);
  assert.equal((await handState(page)).feedback, 'pressed', 'Grip bounds are exercised during an actual captured press');
  const bounds = [], captured = await state(page), selectedBeforeBounds = (await target(page, 'settings.sound.footsteps')).selected;
  for (const [name, position] of [['near', { x: 0, y: 1.55, z: -.1 }], ['raised', { x: 0, y: 2.1, z: -.5 }],
    ['side', { x: 1, y: 1.35, z: -.4 }], ['behind', { x: 0, y: 1.35, z: .4 }], ['far', { x: 0, y: 1.35, z: -1.5 }]]) {
    await mutate(page, { side: menuHand(page), gripSpace: { position }, frames: 1 });
    const observed = await state(page); bounds.push({ name, position, observed });
    assert.equal(observed.handheld.panelVisible, true); assert.equal(observed.handheld.opacity, 1);
    assert.equal(observed.handheld.anchorMode, 'viewer-fallback');
    assert.equal(observed.viewId, 'environment.sound', 'Automatic placement retains the current shared task');
    assert.ok(observed.handheld.clearance.signedPlaneDistanceMeters >= .45);
    assert.ok(observed.handheld.clearance.nearestDistanceMeters >= .45);
    assert.deepEqual(observed.panel.matrix, captured.panel.matrix);
    assert.equal(observed.handheld.presentationEpoch, captured.handheld.presentationEpoch);
    assert.equal(observed.handheld.feedback, 'pressed');
  }
  await mutate(page, { select: { side: pointHand(page), phase: 'commit' } });
  assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, selectedBeforeBounds,
    'Extreme grip positions retain the same captured hit and complete it once');
  await mutate(page, { side: pointHand(page), button: 0, pressed: false, select: { side: pointHand(page), phase: 'end' } });
  await readyForSelection(page); await tap(page, 'settings.sound.footsteps');
  assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, before);
  await capture(page, `anchor-forward-${menuHand(page)}`);
  await saveEvidence(`anchor-bounds-${menuHand(page)}`, bounds);
  await setSyntheticHands(page); await readyForSelection(page);
  assert.equal((await state(page)).viewId, 'environment.sound');
  assert.equal((await handState(page)).anchorMode, 'viewer-fallback', 'Hand movement does not move the forward panel back');
  await selectXRTarget(page, 'ui.close'); await openXRHome(page); await view(page, 'environment', 'sound');
  await verifyFinalAnchorGuards(page); await exitXR(page);
});

roleTest('XR-HANDS-20 menu opens and selects from unrestricted initial hand positions', { timeout }, async t => {
  const page = await newPage(t); await startXR(page);
  const positions = [['lowered', { x: 0, y: .4, z: -.2 }], ['raised', { x: 0, y: 2.1, z: -.5 }],
    ['near', { x: 0, y: 1.55, z: -.1 }], ['behind', { x: 0, y: 1.35, z: .4 }], ['far', { x: 0, y: 1.35, z: -1.5 }]];
  const records = [];
  for (const [name, position] of positions) {
    await mutate(page, { side: menuHand(page), gripSpace: { position } });
    await openXRHome(page); const observed = await state(page);
    assert.equal(observed.handheld.panelVisible, true); assert.equal(observed.handheld.hitReady, true);
    assert.equal(observed.handheld.anchorMode, 'viewer-fallback');
    await view(page, 'environment', 'sound');
    const before = (await target(page, 'settings.sound.footsteps')).selected;
    await tap(page, 'settings.sound.footsteps');
    assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, before);
    records.push({ name, observed, selected: (await target(page, 'settings.sound.footsteps')).selected });
    await capture(page, `anchor-opening-${menuHand(page)}-${name}`);
    await selectXRTarget(page, 'ui.close');
  }
  await openXRHome(page); await view(page, 'environment', 'sound');
  const before = await state(page), selected = (await target(page, 'settings.sound.footsteps')).selected;
  await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: 'settings.sound.footsteps', side: pointHand(page) });
  await mutate(page, { frames: 2 }); await readyForSelection(page);
  await startPanelPress(page);
  assert.equal((await handState(page)).feedback, 'pressed', 'Head approach starts from an actual captured press');
  await mutate(page, { head: { z: -1.1 }, frames: 1 });
  const relocated = await state(page);
  assert.equal(relocated.handheld.panelVisible, true); assert.equal(relocated.handheld.opacity, 1);
  assert.ok(relocated.handheld.clearance.signedPlaneDistanceMeters >= .45);
  assert.ok(relocated.handheld.clearance.nearestDistanceMeters >= .45);
  assert.notDeepEqual(relocated.panel.matrix, before.panel.matrix);
  assert.notEqual(relocated.handheld.feedback, 'pressed');
  await mutate(page, { select: { side: pointHand(page), phase: 'commit' } });
  assert.equal((await target(page, 'settings.sound.footsteps')).selected, selected);
  await mutate(page, { side: pointHand(page), button: 0, pressed: false, select: { side: pointHand(page), phase: 'end' } });
  await readyForSelection(page); await tap(page, 'settings.sound.footsteps');
  assert.notEqual((await target(page, 'settings.sound.footsteps')).selected, selected);
  await capture(page, `anchor-head-approach-${menuHand(page)}`);
  records.push({ name: 'head-approach', before, relocated, selectedAfter: (await target(page, 'settings.sound.footsteps')).selected });
  await saveEvidence(`anchor-opening-${menuHand(page)}`, records); await exitXR(page);
});

function projectPlane(panel, view, projection) {
  const transform = matrix(projection).multiply(matrix(view)).multiply(matrix(panel.matrix));
  return [-1, 1].flatMap(x => [-1, 1].map(y => new Vector3(x * panel.width / 2, y * panel.height / 2, 0).applyMatrix4(transform).toArray()));
}
roleTest('XR-HANDS-09 appearance, reduced motion and feedback are visible in both actual eyes', { timeout }, async t => {
  for (const condition of [{ id: 'normal', motion: 'system', media: 'no-preference', world: 'coast', place: 'inlet' },
    { id: 'system-reduce', motion: 'system', media: 'reduce', world: 'cinema', place: 'center' },
    { id: 'explicit-reduced', motion: 'reduced', media: 'no-preference', world: 'residence', place: 'living-theater' }]) await t.test(condition.id, async t => {
    const page = await newPage(t, { ...condition, highResolution: true, measure: true });
    await page.emulateMedia({ reducedMotion: condition.media });
    await openView(page, 'preferences.xr'); await uiControl(page, 'xr.menu.motion').selectOption(condition.motion); await closeWorkspace(page);
    await startXR(page); await waitStereo(page);
    const early = await page.evaluate(async ({ menu, point }) => {
      const f = window.xrFixture, inputAt = performance.now();
      await f.mutate({ side: menu, button: 4, pressed: true, frames: 1 });
      const state = structuredClone(f.ui); const image = f.requestStereoCapture();
      f.aimAtTarget({ id: 'nav.preferences.xr', side: point }); await f.mutate({ select: { side: point, phase: 'start' } });
      await f.mutate({ side: menu, button: 4, pressed: false, frames: 1 });
      return { inputAt, state, capture: await image };
    }, { menu: menuHand(page), point: pointHand(page) });
    assert.equal(early.state.handheld.hitReady, false, 'A first appearance-time press is not yet actionable');
    const image = await persistCapture(page, `appearance-${condition.id}-early`, early.capture, [2048, 1539]);
    const reduced = condition.media === 'reduce' || condition.motion === 'reduced';
    for (const eye of image.eyes) {
      assert.ok(Number.isFinite(eye.presentation.opacity));
      if (reduced) assert.equal(eye.presentation.opacity, 1, 'Reduced motion reaches full opacity in one update');
      else assert.ok(eye.presentation.opacity >= 0 && eye.presentation.opacity < 1, 'The normal appearance has a real intermediate framebuffer');
    }
    await page.waitForFunction(() => { const h = window.xrFixture.ui.handheld;
      return h.opacity === 1 && h.fullOpacityEyeEpochs.length === 2 && h.fullOpacityEyeEpochs.every(epoch => epoch === h.fullOpacityEpoch); });
    const heldAppearance = await handState(page); assert.equal(heldAppearance.rearming, true); assert.equal(heldAppearance.hitReady, false);
    await mutate(page, { select: { side: pointHand(page), phase: 'end' } }); await readyForSelection(page);
    await mutate(page, { select: { side: pointHand(page), phase: 'commit' } }); await mutate(page, { select: { side: pointHand(page), phase: 'end' } });
    assert.equal((await state(page)).viewId, 'home', 'An appearance-time press cannot invoke after becoming ready');
    const full = await state(page); assert.equal(full.handheld.opacity, 1);
    assert.ok(full.handheld.fullOpacityEyeEpochs.every(epoch => epoch === full.handheld.fullOpacityEpoch));
    const drift = poseDifference(matrix(image.eyes[0].presentation.panelMatrix), matrix(full.panel.matrix));
    assert.ok(drift.meters <= .001 && drift.degrees <= .1, 'Appearance changes opacity without moving or bouncing the settled reading panel');
    await capture(page, `appearance-${condition.id}-full`, [2048, 1539]);
    await view(page, 'environment', 'sound');
    await page.evaluate(({ id, side }) => { window.xrFixture.aimAtTarget({ id, side });
      window.xrHapticCalls = 0; const source = window.xrFixture.session.inputSources.find(value => value.handedness === side);
      source.gamepad.hapticActuators = [{ type: 'vibration', pulse: async () => { window.xrHapticCalls++; throw new DOMException('', 'NotAllowedError'); } }];
    }, { id: 'settings.sound.footsteps', side: pointHand(page) });
    await mutate(page, { frames: 3 }); assert.equal((await handState(page)).feedback, 'hover');
    await capture(page, `feedback-${condition.id}-hover`, [2048, 1539]);
    const before = (await target(page, 'settings.sound.footsteps')).selected;
    await mutate(page, { select: { side: pointHand(page), phase: 'start' } });
    await mutate(page, { frames: 1 });
    assert.equal((await handState(page)).feedback, 'pressed'); await capture(page, `feedback-${condition.id}-pressed`, [2048, 1539]);
    for (const phase of ['commit', 'commit', 'end']) await mutate(page, { select: { side: pointHand(page), phase } });
    await mutate(page, { frames: 1 });
    assert.equal((await target(page, 'settings.sound.footsteps')).selected, !before);
    assert.ok(await page.evaluate(() => window.xrHapticCalls) <= 1, 'A rejected optional haptic cannot duplicate activation');
    await openXRHome(page);
    const discovery = await capture(page, `readability-${condition.id}-forward`, [2048, 1539]);
    await aimViewAtPanel(page); const aimed = await capture(page, `readability-${condition.id}-aimed`, [2048, 1539]);
    const geometry = await observeGeometry(page), corners = [0, 1].map(eye => projectPlane(geometry.ui.panel,
      geometry.measurement.matrices[`${eye}:viewMatrix`].values, geometry.measurement.matrices[`${eye}:projectionMatrix`].values));
    await saveEvidence(`appearance-readability-${condition.id}-${menuHand(page)}`, { condition, early: { inputAt: early.inputAt, state: early.state }, full,
      discovery: { frame: discovery.frame, eyes: discovery.eyes.map(({ png, ...value }) => value) },
      aimed: { frame: aimed.frame, eyes: aimed.eyes.map(({ png, ...value }) => value) }, geometry, corners, drift,
      interpretation: 'Original aspect-matched actual framebuffer and synthetic pose; forward clipping is recorded separately from looking towards the hand. No HMD PPD or perceptual latency claim.' });
    assert.ok(corners.every(eye => eye.every(point => point.every(Number.isFinite) && Math.abs(point[0]) <= 1 && Math.abs(point[1]) <= 1 && Math.abs(point[2]) <= 1)));
    await exitXR(page);
  });
});

roleTest('XR-SHARED-01 shared semantics and utilities reach both actual eyes', { timeout }, async t => {
  const page = await newPage(t, { world: 'residence', place: 'living-theater' });
  await openView(page, 'environment.sound');
  const masterRange = await uiControl(page, 'settings.sound.master').evaluate(input => ({ min: Number(input.min),
    max: Number(input.max), step: Number(input.step) }));
  const expectedMaster = Number((masterRange.min + Math.round((masterRange.max - masterRange.min) * .33 / masterRange.step) * masterRange.step).toFixed(8));
  await closeWorkspace(page);
  await startXR(page); await waitStereo(page); await openXRHome(page);
  await capture(page, 'shared-home');
  await view(page, 'preferences');
  for (const id of ['settings.fov', 'settings.fov.reset', 'settings.uiScale']) {
    // Disabled controls remain discoverable and expose their reason through a real ray.
    if (!(await target(page, id))) await showTarget(page, id);
    const entry = await target(page, id); assert.equal(entry.enabled, false);
    assert.equal(entry.reasonCode, id === 'settings.uiScale' ? 'display.desktop-ui-scale' : 'display.headset-fov');
    await tap(page, id, { side: pointHand(page) }); await selectXRTarget(page, 'ui.back');
  }
  await capture(page, 'platform-reasons');
  await view(page, 'preferences'); await selectXRTarget(page, 'settings.quality');
  await selectXRTarget(page, 'settings.quality:light', { side: pointHand(page) }); await selectXRTarget(page, 'ui.back');
  await view(page, 'environment', 'sound');
  await selectXRTarget(page, 'settings.sound.master');
  await tap(page, 'settings.sound.master:range:0', { side: pointHand(page), fraction: .33 });
  await selectXRTarget(page, 'ui.back'); await capture(page, 'shared-sound');
  await selectXRTarget(page, 'ui.close'); await selectXRTarget(page, 'ui.open', { side: pointHand(page) });
  assert.equal((await state(page)).viewId, 'home', 'The global entry opens Home after Close');
  await exitXR(page);
  await openView(page, 'environment.sound'); assert.equal(await uiControl(page, 'settings.sound.master').inputValue(), String(expectedMaster));
  await openView(page, 'preferences.display'); assert.equal(await uiControl(page, 'settings.quality').inputValue(), 'light');
  await openRemoteDevice(page, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
  await closeWorkspace(page); await startXR(page); await waitStereo(page);
  await view(page, 'equipment');
  await selectXRTarget(page, 'nav.device.lighting-LD');
  await selectXRTarget(page, 'residence.control.lighting-LD.theater-color');
  await tap(page, 'residence.control.lighting-LD.theater-color:range:0', { side: pointHand(page), fraction: 1 });
  await tap(page, 'residence.control.lighting-LD.theater-color:range:1', { fraction: .5 });
  await tap(page, 'residence.control.lighting-LD.theater-color:range:2', { side: pointHand(page), fraction: 0 });
  await capture(page, 'shared-color'); await selectXRTarget(page, 'ui.back');
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'help.exploration');
  await capture(page, 'shared-output'); await selectXRTarget(page, 'ui.back'); await exitXR(page);
  await openRemoteDevice(page, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
  assert.equal(await uiControl(page, 'residence.control.lighting-LD.theater-color').inputValue(), '#ff8000');
});

roleTest('XR-INPUT-02 both hands select once and cancel stale or missing tracked sources', { timeout }, async t => {
  for (const layerType of ['base', 'projection']) await t.test(layerType, async t => {
    const page = await newPage(t, { layerType }); await startXR(page); await waitStereo(page);
    await view(page, 'environment', 'sound');
    const id = 'settings.sound.footsteps';
    for (const side of [pointHand(page)]) {
      const before = (await target(page, id)).selected;
      await page.evaluate(async ({ id, side }) => {
        const fixture = window.xrFixture; fixture.aimAtTarget({ id, side });
        for (const phase of ['start', 'commit', 'commit', 'end']) await fixture.mutate({ select: { side, phase } });
      }, { id, side });
      await page.waitForFunction(({ id, before }) => window.xrFixture.ui.targets.find(target => target.id === id)?.selected === !before, { id, before });
      for (const failure of ['end', 'ray-loss', 'head-loss', 'blur', 'replacement']) {
        const stable = (await target(page, id)).selected;
        await page.evaluate(async ({ id, side, failure }) => {
          const fixture = window.xrFixture; const source = fixture.session.inputSources.find(input => input.handedness === side);
          fixture.aimAtTarget({ id, side }); await fixture.mutate({ select: { side, phase: 'start' } });
          if (failure === 'end') await fixture.mutate({ select: { side, phase: 'end' } });
          if (failure === 'ray-loss') { await fixture.mutate({ side, targetRaySpace: { tracked: false } }); await fixture.mutate({ side, targetRaySpace: { tracked: true } }); }
          if (failure === 'head-loss') { await fixture.mutate({ head: { tracked: false } }); await fixture.mutate({ head: { tracked: true } }); }
          if (failure === 'blur') { await fixture.mutate({ visibility: 'visible-blurred' }); await fixture.mutate({ visibility: 'visible' }); }
          if (failure === 'replacement') await fixture.mutate({ remove: [side], add: [side] });
          fixture.session.dispatchInput('select', source); fixture.session.dispatchInput('selectend', source);
          await fixture.mutate({ frames: 3 });
        }, { id, side, failure });
        await view(page, 'environment', 'sound');
        assert.equal((await target(page, id)).selected, stable, `${failure} cannot invoke the old press`);
      }
    }
    const beforeMismatch = (await target(page, id)).selected;
    await page.evaluate(async ({ id, side }) => {
      const f = window.xrFixture; f.aimAtTarget({ id, side });
      await f.mutate({ select: { side, phase: 'start' } });
      f.aimAtTarget({ id: 'settings.sound.environment', side });
      await f.mutate({ select: { side, phase: 'commit' } });
      await f.mutate({ select: { side, phase: 'end' } }); await f.mutate({ frames: 2 });
    }, { id, side: pointHand(page) });
    assert.equal((await target(page, id)).selected, beforeMismatch, 'A different target cannot complete a captured press');
    await page.evaluate(async ({ id, side }) => { const f = window.xrFixture; f.aimAtTarget({ id, side });
      await f.mutate({ select: { side, phase: 'start' } }); }, { id, side: pointHand(page) });
    await selectXRTarget(page, 'ui.back');
    await mutate(page, { select: { side: pointHand(page), phase: 'commit' } });
    assert.equal((await state(page)).viewId, 'environment.overview');
    await view(page, 'travel'); await selectXRTarget(page, 'nav.travel.world.lake');
    await showTarget(page, 'travel.lake.hall');
    await page.evaluate(async side => {
      const f = window.xrFixture; f.aimAtTarget({ id: 'travel.lake.hall', side });
      await f.mutate({ select: { side, phase: 'start' } });
    }, pointHand(page));
    await selectXRTarget(page, 'travel.lake.west-window');
    await page.waitForURL(url => url.searchParams.get('world') === 'lake' && url.searchParams.get('place') === 'west-window');
    await mutate(page, { select: { side: pointHand(page), phase: 'commit' } }); await mutate(page, { frames: 3 });
    assert.equal(new URL(page.url()).searchParams.get('place'), 'west-window', 'A previous-world press cannot travel again');
    await openXRHome(page);
    await mutate(page, { remove: [pointHand(page)] });
    await page.waitForFunction(() => window.xrFixture.ui.handheld.inputMode === 'single-controller-fallback' && !window.xrFixture.ui.handheld.rearming);
    const fallback = await handState(page); assert.equal(fallback.menuHand, menuHand(page));
    assert.equal(fallback.inputMode, 'single-controller-fallback'); pagePointers.set(page, menuHand(page));
    await selectXRTarget(page, 'nav.preferences', { side: pointHand(page) });
    await capture(page, `single-left-${layerType}`); await tap(page, 'ui.exit', { side: pointHand(page), draw: false });
    await page.waitForFunction(() => window.xrFixture.ends === 1);
  });
});

roleTest('XR-POSTURE-03 virtual posture preserves physical pose, stereo support, reset and seat travel', { timeout }, async t => {
  const page = await newPage(t, { world: 'atrium', place: 'upper-gallery' });
  await startXR(page); await waitStereo(page);
  await mutate(page, { head: { yaw: .2, pitch: -.1, roll: .12 } });
  const before = await eyePose(page); assert.ok(Math.abs(before.centre[1] - 10.80) < .04);
  const raw = await page.evaluate(() => ({ ...window.xrFixture.head }));
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.posture');
  await selectXRTarget(page, 'exploration.posture:crouch', { side: pointHand(page) });
  const low = await eyePose(page);
  assert.ok(Math.abs(low.centre[1] - before.centre[1] + .5) < .02);
  assert.ok(Math.abs(low.spacing - .064) < .002);
  assert.ok(low.up.every((value, index) => Math.abs(value - before.up[index]) < .002));
  assert.deepEqual(await page.evaluate(() => ({ ...window.xrFixture.head })), raw);
  await mutate(page, { head: { y: raw.y + .12 } });
  const moved = await eyePose(page); assert.ok(Math.abs(moved.centre[1] - low.centre[1] - .12) < .02);
  await mutate(page, { resetReference: true, head: { y: .9, x: .14 } });
  const reset = await eyePose(page); assert.ok(Math.hypot(...reset.centre.map((value, index) => value - moved.centre[index])) < .03);
  await setCoupledPostureTestHands(page); await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.posture');
  await selectXRTarget(page, 'exploration.posture:standing');
  const high = await eyePose(page); assert.ok(Math.abs(high.centre[1] - reset.centre[1] - .5) < .02);
  await capture(page, 'posture-supported');
  await travel(page, 'cinema', 'center');
  assert.equal(await page.locator('[data-ui-movement]').textContent(), '座位');
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
  await exitXR(page);
});

roleTest('XR-BOUNDS-04 actual head, ceiling, air and water conditions refuse unsafe posture changes', { timeout }, async t => {
  const page = await newPage(t, { world: 'residence', place: 'primary-bedroom' });
  await startXR(page); await waitStereo(page); await view(page, 'preferences', 'controls');
  await selectXRTarget(page, 'exploration.posture'); await selectXRTarget(page, 'exploration.posture:crouch');
  let blocked = false;
  for (let step = 0; step < 18; ++step) {
    await mutate(page, { head: { y: 1.65 + step * .1, pitch: -.4 } }); await setCoupledPostureTestHands(page);
    const standing = await target(page, 'exploration.posture:standing');
    const crouch = await target(page, 'exploration.posture:crouch');
    if (!standing.enabled && crouch.enabled) { assert.equal(standing.reasonCode, 'POSTURE_HEAD_BLOCKED'); blocked = true; break; }
  }
  assert.equal(blocked, true, 'A real ceiling blocks the upward sweep while the current crouched head is clear');
  const before = await eyePose(page); await tap(page, 'exploration.posture:standing');
  const after = await eyePose(page); assert.ok(Math.abs(after.centre[1] - before.centre[1]) < .01);
  await capture(page, 'posture-ceiling-refusal');
  await mutate(page, { head: { y: 1.65, pitch: 0 } }); await setCoupledPostureTestHands(page);
  await travel(page, 'coast', 'inlet');
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.flight');
  await selectXRTarget(page, 'exploration.posture');
  assert.equal((await target(page, 'exploration.posture:crouch')).reasonCode, 'POSTURE_GROUND_REQUIRED');
  await selectXRTarget(page, 'ui.back'); await selectXRTarget(page, 'exploration.flight'); await selectXRTarget(page, 'ui.close');
  await mutate(page, { frames: 3 }); // Close must finish neutral rearming before locomotion begins.
  let water = false;
  for (let attempt = 0; attempt < 16; ++attempt) {
    await mutate(page, { side: menuHand(page), axes: [0, -1], frames: 20 }); await mutate(page, { side: menuHand(page), axes: [0, 0] });
    await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.posture');
    const entry = await target(page, 'exploration.posture:crouch');
    if (entry.reasonCode === 'POSTURE_WATER_ACTIVE') { water = true; break; }
    await selectXRTarget(page, 'ui.close'); await mutate(page, { frames: 3 });
  }
  assert.equal(water, true, 'The actual coastal water depth disables virtual crouch');
  await exitXR(page);
});

function observePreparation() {
  const probe = { fileRequests: 0, fileGestures: [], captureRequests: 0, captureGestures: [] };
  window.xrPreparation = probe;
  const click = HTMLInputElement.prototype.click;
  HTMLInputElement.prototype.click = function (...args) {
    if (this.type === 'file') { ++probe.fileRequests; probe.fileGestures.push(navigator.userActivation.isActive); }
    return click.apply(this, args);
  };
  if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { configurable: true,
    value: async () => { ++probe.captureRequests; probe.captureGestures.push(navigator.userActivation.isActive);
      throw new DOMException('', 'NotAllowedError'); } });
}
roleTest('XR-HANDOFF-05 browser preparation requires another trusted input and explicit XR re-entry', { timeout }, async t => {
  await t.test('shared recovery and placement Close/session exit use the same domain state', async t => {
    const page = await newPage(t, { world: 'cinema', place: 'center' });
    await startXR(page); await waitStereo(page); await view(page, 'watch', 'display');
    assert.equal((await target(page, 'monitor.display.edit')).enabled, false);
    await tap(page, 'monitor.display.edit');
    await selectXRTarget(page, 'recovery-monitor.display.target', { side: pointHand(page) });
    assert.ok(await target(page, 'monitor.display.target:floating'), 'Recovery opens the existing choice editor');
    await selectXRTarget(page, 'monitor.display.target:floating'); await selectXRTarget(page, 'ui.back');
    if (!(await target(page, 'monitor.display.visibility')).selected) await selectXRTarget(page, 'monitor.display.visibility');
    await selectXRTarget(page, 'monitor.display.edit');
    assert.equal((await state(page)).viewId, 'watch.placement');
    await selectXRTarget(page, 'ui.close'); await view(page, 'watch', 'display');
    assert.equal((await target(page, 'monitor.display.edit')).selected, false);
    await selectXRTarget(page, 'monitor.display.edit'); await exitXR(page);
    await openView(page, 'watch.display');
    assert.equal(await uiControl(page, 'monitor.display.edit').getAttribute('aria-pressed'), 'false');
  });
  await t.test('simulated keyboard capability retires the same live private field on route exit', async t => {
    const page = await newPage(t); await startXR(page); await waitStereo(page);
    await page.evaluate(() => { window.xrFixture.session.isSystemKeyboardSupported = true; });
    await view(page, 'watch'); await selectXRTarget(page, 'monitor.connect.code');
    assert.equal(await page.evaluate(() => {
      const input = document.querySelector('body > input[data-ui-control="monitor.connect.code"]');
      if (!input || document.activeElement !== input) return false;
      window.retiredXRField = input; input.value = 'SYNTHETIC-PRIVATE-ONLY';
      input.dispatchEvent(new Event('input', { bubbles: true })); return true;
    }), true);
    await selectXRTarget(page, 'ui.back');
    assert.equal(await page.evaluate(() => window.retiredXRField.value === '' && !window.retiredXRField.isConnected
      && document.activeElement !== window.retiredXRField), true);
    assert.equal(await page.evaluate(() => JSON.stringify(window.xrFixture.ui).includes('SYNTHETIC-PRIVATE-ONLY')), false);
    await exitXR(page);
  });
  const page = await newPage(t, { world: 'cinema', place: 'center', probe: observePreparation });
  await openView(page, 'watch.screening'); await uiControl(page, 'cinema.sample').click();
  await startXR(page); await waitStereo(page); await view(page, 'watch', 'screening');
  await showTarget(page, 'cinema.files.open');
  await tap(page, 'cinema.files.open', { side: pointHand(page), draw: false });
  await page.waitForFunction(() => window.xrFixture.ends === 1);
  await workspace(page).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.xrPreparation.fileRequests), 0);
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
  const chooserPromise = page.waitForEvent('filechooser'); await uiControl(page, 'cinema.files.open').click();
  const chooser = await chooserPromise; await chooser.setFiles([]);
  assert.deepEqual(await page.evaluate(() => window.xrPreparation.fileGestures), [true]);
  assert.equal(await uiControl(page, 'cinema.sample').textContent(), '試映を停止', 'Preparation retains the active screening task');
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 1, 'No automatic XR return occurs');
  await closeWorkspace(page);
  await startXR(page); await waitStereo(page);
  await view(page, 'watch', 'screening'); await selectXRTarget(page, 'ui.close');
  await view(page, 'watch');
  await showTarget(page, 'monitor.connect.code');
  await tap(page, 'monitor.connect.code', { draw: false });
  await page.waitForFunction(() => window.xrFixture.ends === 2);
  await workspace(page).waitFor({ state: 'visible' });
  assert.equal(await page.evaluate(() => window.xrPreparation.captureRequests), 0);
  assert.equal(await uiControl(page, 'monitor.connect.code').inputValue(), '', 'Fallback does not invent a code or submit');
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 2);
  await closeWorkspace(page);
  await startXR(page); await waitStereo(page); await view(page, 'watch');
  const pagesBefore = page.context().pages().length;
  await showTarget(page, 'monitor.sender.link');
  await tap(page, 'monitor.sender.link', { draw: false });
  await page.waitForFunction(() => window.xrFixture.ends === 3);
  await workspace(page).waitFor({ state: 'visible' });
  assert.equal(page.context().pages().length, pagesBefore, 'XR preparation itself does not open a sender or picker');
  const opened = page.context().waitForEvent('page'); await uiControl(page, 'monitor.sender.link').click();
  const sender = await opened; await sender.waitForLoadState('domcontentloaded');
  const senderCapture = sender.locator('[data-command="sender.capture"]');
  await senderCapture.waitFor();
  assert.equal(await sender.evaluate(() => window.xrPreparation.captureRequests), 0);
  await senderCapture.click();
  await sender.waitForFunction(() => window.xrPreparation.captureRequests === 1);
  assert.deepEqual(await sender.evaluate(() => window.xrPreparation.captureGestures), [true]);
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 3);
});


test('XR-HANDS-DOM-13 native preference responses retain complete timing and restore settings', { timeout,
  skip: process.env.XR_HANDHELD_RESPONSE !== '1' ? 'Optional native response measurement; set XR_HANDHELD_RESPONSE=1' : false }, async t => {
  const context = await browser.newContext({ viewport: { width: 3840, height: 2160 }, deviceScaleFactor: 1, locale: 'ja-JP' });
  const page = await context.newPage(), errors = [];
  page.setDefaultTimeout(25_000); page.on('pageerror', error => errors.push(error.name));
  try {
    await page.goto(`${origin}/?world=coast&place=inlet&time=night`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-ui-entry]').waitFor();
    const result = await runXRPreferencesDOMMeasurement(page);
    await saveEvidence('dom-preferences-response', result);
    assert.equal(result.summary.selected, 42);
    assert.equal(result.summary.nativeMissing, 0, 'Missing native EventTiming is not replaced by a proxy');
    assert.equal(result.summary.pass, true, 'Native timing and finally restoration meet the frozen acceptance rules');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});

function observeGuideCanvas() {
  const output = { enabled: false, generation: 0, glyphs: [] }; window.xrGuidePaint = output;
  const prototype = CanvasRenderingContext2D.prototype, clear = prototype.clearRect, text = prototype.fillText;
  const panel = context => context.canvas.width === 1280 && context.canvas.height === 960;
  prototype.clearRect = function (x, y, width, height) {
    if (output.enabled && panel(this) && x === 0 && y === 0 && width === 1280 && height === 960) {
      ++output.generation; output.glyphs = [];
    }
    return clear.apply(this, arguments);
  };
  prototype.fillText = function (value, x, y) {
    if (output.enabled && panel(this) && y >= 190 && y <= 722 && /\b44px\b/.test(this.font))
      output.glyphs.push({ value: String(value), x, y, font: this.font, width: this.measureText(value).width });
    return text.apply(this, arguments);
  };
}
const guideMeanings = ['menu-toggle', 'planar-move', 'snap-turn', 'jump', 'swim-ascent', 'swim-descent',
  'flight-toggle', 'flight-ascent', 'flight-descent', 'both-hand-grip', 'release-neutral', 'temporary-pointer-fallback', 'saved-role-unchanged'];
const normalizeGlyphs = value => value.replace(/\s/g, '');
function guideSource(side, { profile = 'meta-quest-touch-plus', buttons = 7, kind = 'controller' } = {}) {
  return { handedness: side, profiles: [profile], targetRayMode: kind === 'gaze' ? 'gaze' : 'tracked-pointer',
    ...(kind === 'controller' ? { gamepad: { mapping: 'xr-standard', buttons: Array.from({ length: buttons }, () => ({ pressed: false, value: 0 })) } } : {}) };
}
test('XR-HANDS-11 complete live guide is painted through continuous scroll for six capability states', { timeout: timeout * 4 }, async t => {
  const { describeImmersiveGuide } = await import('../src/xr/ImmersiveRoles.ts');
  const conditions = [
    { id: 'touch-left', role: 'left', pointer: 'right', mode: 'configured-controller' },
    { id: 'touch-right', role: 'right', pointer: 'left', mode: 'configured-controller' },
    { id: 'single', role: 'left', pointer: 'left', mode: 'single-controller-fallback', sources: [{ side: 'left' }] },
    { id: 'hands', role: 'left', pointer: 'right', mode: 'hand', sources: [{ side: 'left', kind: 'hand' }, { side: 'right', kind: 'hand' }] },
    { id: 'gaze', role: 'left', pointer: 'none', mode: 'gaze', sources: [{ side: 'none', kind: 'gaze', grip: false }] },
    { id: 'unknown', role: 'left', pointer: 'right', mode: 'configured-controller', profile: 'unverified-profile',
      sources: [{ side: 'left', profile: 'unverified-profile', buttonCount: 4 }, { side: 'right', profile: 'unverified-profile', buttonCount: 4 }] },
  ];
  for (const condition of conditions) await t.test(condition.id, async t => {
    activeMenuHand = condition.role;
    const page = await newPage(t, { ...condition, highResolution: true, measure: true, probe: observeGuideCanvas });
    await startXR(page); pagePointers.set(page, condition.pointer); await elapsedFrames(page, 750);
    const h = await handState(page); assert.equal(h.inputMode, condition.mode);
    await view(page, 'preferences', 'xr'); await showTarget(page, 'xr.input.guide');
    await page.evaluate(() => { window.xrGuidePaint.enabled = true; });
    await selectXRTarget(page, 'xr.input.guide');
    if (condition.mode === 'hand' || condition.mode === 'gaze') {
      await readyForSelection(page);
      await page.evaluate(async side => {
        const fixture = window.xrFixture;
        fixture.aimAtTarget({ id: 'ui.scroll-track', side, fractionY: .99 });
        await fixture.mutate({ select: true, side });
      }, pointHand(page));
      await page.waitForFunction(() => Math.abs(window.xrFixture.ui.scrollOffset - window.xrFixture.ui.maxScroll) < 1);
      await scrollXRTo(page, 0, { side: pointHand(page) });
    }
    const pages = [], seen = new Set();
    for (let index = 0; index < 24; ++index) {
      await readyForSelection(page);
      const actual = await page.evaluate(() => ({ paint: structuredClone(window.xrGuidePaint), ui: structuredClone(window.xrFixture.ui) }));
      assert.equal(actual.ui.viewId, 'preferences.xr');
      assert.ok(index === 0 || actual.ui.guide.scrollOffset > pages.at(-1).ui.guide.scrollOffset);
      assert.ok(actual.paint.enabled && actual.paint.generation > 0 && actual.paint.glyphs.length > 0);
      assert.ok(actual.paint.glyphs.every(glyph => glyph.x >= 0 && glyph.y >= 168 && glyph.y < 744 && glyph.width <= 1088 + 1e-6
        && glyph.x + glyph.width <= 1168 && /44px/.test(glyph.font)), 'Actual guide glyphs fit their measured row');
      for (const id of actual.ui.guide.meaningIds) { assert.ok(guideMeanings.includes(id)); seen.add(id); }
      pages.push(actual);
      const aimedGeometry = await aimViewAtPanel(page);
      const corners = [0, 1].map(eye => projectPlane(aimedGeometry.ui.panel, aimedGeometry.measurement.matrices[`${eye}:viewMatrix`].values,
        aimedGeometry.measurement.matrices[`${eye}:projectionMatrix`].values));
      actual.aimed = { corners, panel: aimedGeometry.ui.panel, main: await mainFrame(page) };
      await saveEvidence(`guide-${condition.id}-page-${index}-aimed-geometry`, actual.aimed);
      await capture(page, `guide-${condition.id}-page-${index}-aimed`, [2048, 1539]);
      assert.ok(corners.every(eye => eye.every(point => point.every(Number.isFinite) && Math.abs(point[0]) <= 1 && Math.abs(point[1]) <= 1 && Math.abs(point[2]) <= 1)),
        'Looking at the actual panel includes every guide/footer corner in both actual eye viewports');
      if (actual.ui.guide.scrollOffset === actual.ui.guide.maxScroll) break;
      await scrollXRTo(page, Math.min(actual.ui.guide.maxScroll, actual.ui.guide.scrollOffset + actual.ui.viewport.height), { side: pointHand(page) });
    }
    assert.equal(pages.at(-1).ui.guide.scrollOffset, pages.at(-1).ui.guide.maxScroll);
    assert.deepEqual([...seen].sort(), guideMeanings.slice().sort());
    const controllerSources = (condition.sources ?? [{ side: 'left' }, { side: 'right' }]).filter(source => (source.kind ?? 'controller') === 'controller');
    const makeSource = side => { const source = controllerSources.find(value => value.side === side); return source && guideSource(side,
      { profile: source.profile ?? condition.profile, buttons: source.buttonCount }); };
    const expected = describeImmersiveGuide({ menuHand: condition.role, menuSource: makeSource(condition.role),
      pointSource: makeSource(condition.role === 'left' ? 'right' : 'left'), effectivePointHand: condition.pointer === 'none' ? undefined : condition.pointer,
      temporaryPointer: condition.mode === 'single-controller-fallback', inputMode: condition.mode });
    const contentLines = new Map();
    for (const sample of pages) for (const glyph of sample.paint.glyphs)
      contentLines.set(Math.round((glyph.y + sample.ui.guide.scrollOffset) * 1000), glyph.value);
    const painted = normalizeGlyphs([...contentLines.entries()].sort((a, b) => a[0] - b[0]).map(([, line]) => line).join(''));
    for (const id of guideMeanings) assert.equal(painted.includes(normalizeGlyphs(expected[id])), true, `The actual painted pages preserve ${id} completely`);
    await saveEvidence(`guide-${condition.id}`, { condition, meanings: [...seen], viewports: pages.map(actual => ({ scrollOffset: actual.ui.guide.scrollOffset,
      maxScroll: actual.ui.guide.maxScroll, meaningIds: actual.ui.guide.meaningIds, generation: actual.paint.generation, aimed: actual.aimed,
      glyphHash: createHash('sha256').update(actual.paint.glyphs.map(glyph => glyph.value).join('')).digest('hex'),
      glyphs: actual.paint.glyphs.map(({ value, ...geometry }) => ({ ...geometry, codepoints: [...value].length })) })),
      completeParagraphs: guideMeanings.length, scope: 'Authored guide output and synthetic actual stereo frames; no physical HMD readability claim' });
    await page.evaluate(() => { window.xrGuidePaint.enabled = false; window.xrGuidePaint.glyphs = []; });
    await selectXRTarget(page, 'ui.back'); await selectXRTarget(page, 'ui.close');
    await openXRHome(page); await exitXR(page);
  });
});


roleTest('XR-HANDS-ASSETS-14 five pinned local controller pairs draw in day and night without retained GPU models', { timeout: timeout * 3 }, async t => {
  const manifest = JSON.parse(await readFile(new URL('../public/xr-controllers/manifest.json', import.meta.url), 'utf8'));
  const receipts = []; let verifiedAnimationPlans = 0;
  for (const descriptor of manifest.profiles) await t.test(descriptor.profileId, async t => {
    const page = await newPage(t, { profile: descriptor.profileId, highResolution: true, measure: true, probe: observeModelProbe });
    const loaded = [], pending = [];
    page.on('response', response => {
      const pathname = new URL(response.url()).pathname;
      if (!pathname.startsWith('/xr-controllers/') || !pathname.endsWith('.glb')) return;
      pending.push((async () => {
        try { const bytes = await response.body(); loaded.push({ pathname, status: response.status(), bytes: bytes.length,
          sha256: createHash('sha256').update(bytes).digest('hex') }); }
        catch { loaded.push({ pathname, status: response.status(), bytes: null, sha256: null }); }
      })());
    });
    await startXR(page); await openXRHome(page); await assertActualModels(page, descriptor.profileId);
    const baseline = await handState(page);
    assert.equal(baseline.resources.liveSources, 2); assert.equal(baseline.resources.owned.activeRoots, 2);
    assert.equal(baseline.resources.retainedModelCache, 0);
    assert.ok(baseline.models.every(model => model.representation === descriptor.representation));
    const expectedIntensity = descriptor.profileId === 'meta-quest-touch-pro' ? .8 : descriptor.representation === 'generic-proxy' ? 4 : .65;
    assert.ok(baseline.models.every(model => model.envMapIntensity === expectedIntensity));
    for (const time of ['night', 'day']) {
      await view(page, 'environment'); await selectXRTarget(page, 'settings.time');
      await selectXRTarget(page, `settings.time:${time}`); await selectXRTarget(page, 'ui.back');
      await openXRHome(page); await assertActualModels(page, descriptor.profileId);
      await capture(page, `models-${descriptor.profileId}-${time}`, [2048, 1539]);
    }
    await Promise.all(pending);
    for (const side of ['left', 'right']) {
      const expected = descriptor.layouts[side], receipt = loaded.find(value => value.pathname === `/xr-controllers/${expected.assetPath}`);
      assert.ok(receipt); assert.equal(receipt.status, 200); assert.equal(receipt.bytes, expected.rawBytes); assert.equal(receipt.sha256, expected.sha256);
    }
    const settledRequests = loaded.length; await mutate(page, { frames: 20 }); await Promise.all(pending);
    assert.equal(loaded.length, settledRequests, 'Steady rendering does not request model assets each frame');
    const cycles = [];
    for (let cycle = 0; cycle < 3; ++cycle) {
      await mutate(page, { remove: ['left', 'right'], frames: 3 });
      const removed = await handState(page); assert.equal(removed.models.length, 0); assert.equal(removed.resources.liveSources, 0);
      assert.deepEqual(removed.resources.owned, { activeRoots: 0, geometries: 0, materials: 0, textures: 0 });
      await mutate(page, { add: [{ side: 'left', profile: descriptor.profileId }, { side: 'right', profile: descriptor.profileId }] });
      await setSyntheticHands(page); await openXRHome(page); await assertActualModels(page, descriptor.profileId);
      const restored = await handState(page);
      assert.deepEqual(restored.resources.owned, baseline.resources.owned, 'Repeated source ownership plateaus at the same parsed pair');
      assert.equal(restored.resources.retainedModelCache, 0); cycles.push({ removed: removed.resources, restored: restored.resources });
    }
    await page.evaluate(async () => {
      const f = window.xrFixture, source = f.session.inputSources[0], duplicate = { ...source,
        gamepad: { ...source.gamepad, axes: source.gamepad.axes.slice(), buttons: source.gamepad.buttons.map(button => ({ ...button })) } };
      f.session.inputSources.push(duplicate); f.session.dispatchEvent(Object.assign(new Event('inputsourceschange'), { added: [duplicate], removed: [] }));
      await f.mutate({ frames: 3 });
    });
    assert.equal((await handState(page)).models.length, 2, 'A duplicate handedness does not allocate another model');
    if (menuHand(page) === 'left' && ['meta-quest-touch-pro', 'generic-trigger', 'generic-trigger-squeeze-thumbstick'].includes(descriptor.profileId))
      await verifyRealContextRecovery(page, descriptor);
    const actualAnimationPlans = menuHand(page) === 'left' ? await verifyActualAnimationPlans(page, descriptor) : 0;
    verifiedAnimationPlans += actualAnimationPlans;
    await exitXR(page);
    const endedProbe = await page.evaluate(() => window.xrModelResourceProbe());
    assert.equal(endedProbe?.kind, 'resources'); assert.ok(endedProbe.resources, 'Inactive resources are read through the current count-only runtime RPC');
    const ended = endedProbe.resources;
    assert.equal(ended.liveSources, 0); assert.equal(ended.retainedModelCache, 0);
    assert.deepEqual(ended.owned, { activeRoots: 0, geometries: 0, materials: 0, textures: 0 });
    assert.equal(ended.sharedIblTargets, 1, 'The shared IBL belongs to the live CoastXR instance');
    receipts.push({ profile: descriptor.profileId, role: menuHand(page), actualAnimationPlans, loaded, baseline: baseline.resources, cycles, ended });
    await saveEvidence(`assets-${descriptor.profileId}-${menuHand(page)}`, receipts.at(-1));
  });
  if (activeMenuHand === 'left') assert.equal(verifiedAnimationPlans, 60);
});

test('XR-HANDS-FAILURE-15 a failed or late asset cannot block selection or attach after its source ends', { timeout }, async t => {
  for (const failure of ['404', 'invalid-bytes', 'late']) await t.test(failure, async t => {
    activeMenuHand = 'left'; const page = await newPage(t, { highResolution: true });
    let release, arrived;
    const gate = new Promise(resolve => { release = resolve; }), requested = new Promise(resolve => { arrived = resolve; });
    await page.route('**/xr-controllers/**/*.glb', async route => {
      if (failure === 'late') { arrived(); await gate; }
      if (failure === '404') await route.fulfill({ status: 404, body: '' });
      else if (failure === 'invalid-bytes') await route.fulfill({ status: 200, body: 'synthetic-invalid-model', contentType: 'model/gltf-binary' });
      else await route.continue().catch(() => {});
    });
    try {
      await startXR(page); await openXRHome(page);
      if (failure === 'late') {
        await requested; await mutate(page, { remove: ['left', 'right'], frames: 3 });
        const removed = await handState(page); assert.equal(removed.models.length, 0); release(); await mutate(page, { frames: 8 });
        const after = await handState(page); assert.equal(after.models.length, 0);
        assert.deepEqual(after.resources.owned, { activeRoots: 0, geometries: 0, materials: 0, textures: 0 });
        await saveEvidence('assets-late-no-attachment', { removed, after });
        await page.evaluate(() => window.xrFixture.session.end());
      } else {
        await page.waitForFunction(() => window.xrFixture.ui.handheld.models.length === 2
          && window.xrFixture.ui.handheld.models.every(model => model.assetState === 'failed' && model.representation === 'primitive-proxy'));
        await view(page, 'environment', 'sound'); const before = (await target(page, 'settings.sound.footsteps')).selected;
        await selectXRTarget(page, 'settings.sound.footsteps'); assert.equal((await target(page, 'settings.sound.footsteps')).selected, !before);
        const fallbackState = await handState(page); assert.ok(fallbackState.models.every(model => model.visible));
        await saveEvidence(`assets-${failure}-selection`, fallbackState); await capture(page, `assets-${failure}-visible-fallback`, [2048, 1539]); await exitXR(page);
      }
    } finally { release(); await page.unroute('**/xr-controllers/**/*.glb'); }
  });
});


function observeBackendClassification() {
  const contexts = new Set(), original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function () {
    const context = original.apply(this, arguments); if (context instanceof WebGL2RenderingContext) contexts.add(context); return context;
  };
  window.xrBackendClassification = () => [...contexts].map(gl => {
    const extension = gl.getExtension('WEBGL_debug_renderer_info'), reported = extension ? String(gl.getParameter(extension.UNMASKED_RENDERER_WEBGL)) : '';
    return { backend: /swiftshader/i.test(reported) ? 'reported-swiftshader' : /metal/i.test(reported) ? 'reported-metal' : reported ? 'reported-other-webgl2' : 'unavailable',
      version: gl.getParameter(gl.VERSION), drawingBuffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], lost: gl.isContextLost() };
  });
}
async function finishResponse(page, token, { waitReady = false } = {}) {
  await page.waitForFunction(waitReady => {
    const sample = window.xrHandheldMeasurement.read().sample;
    return sample && (sample.status === 'invalid' || sample.status === 'complete' && (!waitReady || sample.hitReady.at !== null));
  }, waitReady, { timeout: 3000 });
  return page.evaluate(token => window.xrHandheldMeasurement.finish(token).sample, token);
}
test('XR-HANDS-RESPONSE-12 records all168 synthetic event-to-actual-stereo responses with cold operations separate', { timeout: timeout * 3,
  skip: process.env.XR_HANDHELD_RESPONSE !== '1' ? 'Optional synthetic XR response measurement; set XR_HANDHELD_RESPONSE=1' : false }, async t => {
  const samples = [], conditions = [], operations = ['menu-open', 'menu-close', 'hover-feedback', 'trigger-confirm'];
  for (const role of ['left', 'right']) for (const operation of operations) await t.test(`${role}-${operation}`, async t => {
    activeMenuHand = role;
    const page = await newPage(t, { highResolution: true, measure: 'response', probe: observeBackendClassification });
    await openView(page, 'preferences.display'); await uiControl(page, 'settings.quality').selectOption('high');
    const configuredQuality = await uiControl(page, 'settings.quality').inputValue();
    assert.equal(configuredQuality, 'high', 'The current regenerated native quality control confirms the configured model state');
    await closeWorkspace(page); await startXR(page); await waitStereo(page);
    const environment = await page.evaluate(() => ({ viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
      locale: navigator.language, documentLanguage: document.documentElement.lang, visibility: document.visibilityState,
      world: new URL(location.href).searchParams.get('world'), time: new URL(location.href).searchParams.get('time'),
      appliedQualityAttribute: document.querySelector('.coast-ui')?.dataset.uiAppliedQuality ?? null,
      backends: window.xrBackendClassification(), layer: [{ width: window.xrFixture.layer?.textureWidth ?? window.xrFixture.layer?.framebufferWidth,
        height: window.xrFixture.layer?.textureHeight ?? window.xrFixture.layer?.framebufferHeight }], geometry: window.xrHandheldMeasurement.read().geometry }));
    assert.equal(environment.geometry, false); assert.equal(environment.visibility, 'visible');
    assert.deepEqual(environment.layer, [{ width: 4096, height: 1539 }]);
    conditions.push({ role, operation, ...environment, eye: [2048, 1539], projectionDiagonal: [1.3, 1.73], configuredQuality,
      qualityBasis: 'Current regenerated native select readback and applied model attribute; not an independent GPU quality measurement' });
    if (operation !== 'menu-open') { await buttonEdge(page, role, 4); await readyForSelection(page); }
    if (['hover-feedback', 'trigger-confirm'].includes(operation)) await view(page, 'environment', 'sound');
    const targetId = 'settings.sound.footsteps'; let stopped = false;
    for (let trial = 0; trial <= 20; ++trial) {
      if (stopped) { samples.push({ role, operation, trial, status: 'missing', reason: 'not-run-after-operation-failure', nativeEventTiming: null, response: { delayMs: null } }); continue; }
      let token;
      try {
        if (trial > 0 && operation === 'menu-open') { await buttonEdge(page, role, 4); await mutate(page, { frames: 3 }); }
        if (trial > 0 && operation === 'menu-close') { await buttonEdge(page, role, 4); await readyForSelection(page); }
        if (['hover-feedback', 'trigger-confirm'].includes(operation)) {
          await mutate(page, { side: pointHand(page), targetRaySpace: { orientation: { x: 0, y: 1, z: 0, w: 0 } }, frames: 3 });
          assert.equal((await handState(page)).feedback, 'idle');
        }
        await readyForSelection(page);
        const before = operation === 'trigger-confirm' ? (await target(page, targetId)).selected : null;
        if (operation === 'trigger-confirm') {
          assert.equal(typeof before, 'boolean');
          await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: targetId, side: pointHand(page) });
          await mutate(page, { frames: 3 });
        }
        token = await page.evaluate(spec => window.xrHandheldMeasurement.arm(spec), { role, operation, trial,
          targetId: ['hover-feedback', 'trigger-confirm'].includes(operation) ? targetId : null,
          expectedSelected: operation === 'trigger-confirm' ? !before : null });
        if (operation.startsWith('menu-')) await buttonEdge(page, role, 4, 1);
        else if (operation === 'hover-feedback') await page.evaluate(async ({ id, side }) => {
          const f = window.xrFixture; f.aimAtTarget({ id, side }); const source = f.session.inputSources.find(source => source.handedness === side);
          await f.mutate({ side, targetRaySpace: { position: { ...source.targetRaySpace.transform.position }, orientation: { ...source.targetRaySpace.transform.orientation } }, frames: 1 });
        }, { id: targetId, side: pointHand(page) });
        else await mutate(page, { select: true, side: pointHand(page), frames: 1 });
        const sample = await finishResponse(page, token, { waitReady: operation === 'menu-open' }); token = undefined;
        samples.push({ ...sample, usage: trial === 0 ? 'first-use' : 'warm' });
        if (operation === 'trigger-confirm') assert.equal((await target(page, targetId)).selected, !before, 'The same shared toggle result actually changed');
        assert.equal(sample.status, 'complete'); assert.equal(sample.nativeEventTiming, null);
      } catch {
        const unfinished = token === undefined ? null : await page.evaluate(token => window.xrHandheldMeasurement.finish(token).sample, token).catch(() => null);
        if (!samples.some(sample => sample.role === role && sample.operation === operation && sample.trial === trial))
          samples.push(unfinished ?? { role, operation, trial, status: 'missing', reason: 'bounded-response-trial-failed', nativeEventTiming: null, response: { delayMs: null } });
        stopped = true;
      }
    }
    await saveEvidence(`response-${role}-${operation}`, { conditions: conditions.at(-1), samples: samples.filter(sample => sample.role === role && sample.operation === operation),
      scope: 'Synthetic event to semantic result and actual both-eye main submission, not physical input, GPU completion or photon' });
    if (await page.evaluate(() => Boolean(window.xrFixture.session))) await page.evaluate(() => window.xrFixture.session.end());
  });
  const summary = summarizeXRHandheldTrials(samples); await saveEvidence('response168-summary', { conditions, samples, summary });
  assert.equal(samples.length, 168); assert.equal(summary.pass, true, 'All first and warm trials retain their fixed denominators and response limits');
});


roleTest('XR-HANDS-NOOPTIN-16 normal rendering selects a public canvas control without pose or UI diagnostics', { timeout }, async t => {
  const role = activeMenuHand, point = role === 'left' ? 'right' : 'left';
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1, locale: 'ja-JP' });
  const errors = [];
  try {
    await context.addInitScript({ content: `(${installSimulatedXR.toString()})({layerType:'projection',observeUI:false,eyeWidth:2048,eyeHeight:1539});(${observePublicCanvas.toString()})();` });
    const page = await context.newPage(); page.on('pageerror', error => errors.push(error.name)); page.setDefaultTimeout(25_000);
    pageRoles.set(page, role); pagePointers.set(page, point); pageSampling.set(page, { eyeWidth: 2048, eyeHeight: 1539 });
    await page.goto(`${origin}/?world=coast&place=inlet&time=night`, { waitUntil: 'domcontentloaded' });
    await page.locator('[data-ui-entry]').waitFor(); await openView(page, 'preferences.xr');
    await uiControl(page, 'xr.menu.hand').selectOption(role); await closeWorkspace(page); await startSharedXR(page); await setSyntheticHands(page);
    await elapsedFrames(page, 250); await buttonEdge(page, role, 4);
    await page.waitForFunction(() => Boolean(window.xrPublicCanvas.buttons.travel)); await elapsedFrames(page, 250);
    const rect = await page.evaluate(() => window.xrPublicCanvas.buttons.travel);
    // Public default geometry in reference-space coordinates: horizontal panel,
    // 1.5m forward and120mm below the opening head, independent of either grip.
    const panel = new Matrix4().makeTranslation(0, 1.65 - .12, -1.5);
    const target = new Vector3(((rect.x + rect.width / 2) / 1280 - .5) * 1.5,
      (.5 - (rect.y + rect.height / 2) / 960) * 1.125, 0).applyMatrix4(panel);
    const position = { x: point === 'left' ? -.19 : .19, y: 1.38, z: -.12 }, direction = target.sub(new Vector3(position.x, position.y, position.z)).normalize();
    const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), direction);
    await mutate(page, { side: point, targetRaySpace: { position, orientation: { x: q.x, y: q.y, z: q.z, w: q.w } } });
    await mutate(page, { select: true, side: point });
    await page.waitForFunction(() => window.xrPublicCanvas.headings.travel > 0);
    await buttonEdge(page, role, 4); await elapsedFrames(page, 100); await buttonEdge(page, role, 5);
    await page.waitForFunction(() => /飛行/.test(document.querySelector('[data-ui-movement]').textContent)); await buttonEdge(page, role, 5);
    const observed = await page.evaluate(() => ({ uiAbsent: window.xrFixture.ui === undefined,
      measurementAbsent: window.xrHandheldMeasurement === undefined, observedCanvases: document.querySelectorAll('canvas[data-xr-observe]').length,
      eyePoseKeys: Object.keys(window.xrFixture.eyePoses).length, actualXRdraws: window.xrFixture.xrDraws,
      publicCanvas: structuredClone(window.xrPublicCanvas) }));
    await saveEvidence(`normal-no-optin-${role}`, observed);
    assert.equal(observed.uiAbsent, true); assert.equal(observed.measurementAbsent, true); assert.equal(observed.observedCanvases, 0);
    assert.equal(observed.eyePoseKeys, 0); assert.ok(observed.actualXRdraws > 0); assert.deepEqual(errors, []);
    await page.evaluate(() => window.xrFixture.session.end());
  } finally { await context.close(); }
});


roleTest('XR-HANDS-10 tracked-source recovery and global lifetime boundaries retire stale presses and models', { timeout: timeout * 2 }, async t => {
  const page = await newPage(t, { probe: observeModelProbe }); await startXR(page); await waitStereo(page); await view(page, 'environment', 'sound');
  await assertActualModels(page, 'meta-quest-touch-plus');
  const role = menuHand(page), pointer = pointHand(page), id = 'settings.sound.footsteps', records = [];
  const fixed = await state(page);
  const before = (await target(page, id)).selected;
  await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id, side: pointer });
  await mutate(page, { select: { side: pointer, phase: 'start' } });
  const lost = await page.evaluate(async role => {
    const f = window.xrFixture, at = performance.now();
    await f.mutate({ side: role, button: 0, pressed: true, axes: [.8, .8], squeeze: true,
      gripSpace: { tracked: false }, targetRaySpace: { tracked: false }, frames: 1 });
    return { at, sampledAt: performance.now(), ui: structuredClone(f.ui) };
  }, role);
  assert.equal(lost.ui.handheld.panelVisible, true); assert.equal(lost.ui.handheld.opacity, 1);
  assert.deepEqual(lost.ui.panel.matrix, fixed.panel.matrix);
  assert.equal(lost.ui.handheld.presentationEpoch, fixed.handheld.presentationEpoch);
  assert.equal(lost.ui.handheld.hitReady, false);
  assert.equal(lost.ui.handheld.models.find(model => model.side === role).visible, false);
  await elapsedFrames(page, 180);
  const suppression = await page.evaluate(() => ({ sampledAt: performance.now(), ui: structuredClone(window.xrFixture.ui.handheld) }));
  const suppressed = suppression.ui;
  assert.equal(suppressed.panelVisible, true); assert.equal(suppressed.opacity, 1); assert.equal(suppressed.hitReady, false);
  assert.equal(suppressed.presentationEpoch, fixed.handheld.presentationEpoch);
  await saveEvidence(`lifetime-${role}-world-fixed-input-suppression`, { lost, suppression });
  const fallback = await handState(page); assert.equal(fallback.anchorMode, 'viewer-fallback'); assert.equal(fallback.inputMode, 'configured-controller');
  assert.equal(fallback.menuHand, role); assert.equal(fallback.pointHand, pointer);
  assert.equal(fallback.hitReady, false); assert.equal(fallback.rearming, true);
  assert.deepEqual((await state(page)).panel.matrix, fixed.panel.matrix);
  await capture(page, `lifetime-${role}-world-fixed-held`);
  assert.equal((await state(page)).viewId, 'environment.sound');
  await mutate(page, { select: { side: pointer, phase: 'commit' } }); await mutate(page, { select: { side: pointer, phase: 'end' } });
  await readyForSelection(page);
  assert.equal((await target(page, id)).selected, before, 'Source loss retired the pre-loss captured press');
  await mutate(page, { side: role, gripSpace: { tracked: true }, targetRaySpace: { tracked: true }, frames: 1 });
  await elapsedFrames(page, 250); assert.equal((await handState(page)).anchorMode, 'viewer-fallback');
  await elapsedFrames(page, 420);
  const recoveredHeld = await state(page);
  assert.equal(recoveredHeld.handheld.anchorMode, 'viewer-fallback');
  assert.equal(recoveredHeld.handheld.rearming, true, 'Restored held inputs remain quarantined until neutral');
  assert.equal(recoveredHeld.handheld.opacity, 1); assert.deepEqual(recoveredHeld.panel.matrix, fixed.panel.matrix);
  await mutate(page, { side: role, button: 0, pressed: false, axes: [0, 0], squeeze: false, frames: 3 });
  await readyForSelection(page); assert.equal((await handState(page)).anchorMode, 'viewer-fallback');
  assert.deepEqual((await state(page)).panel.matrix, fixed.panel.matrix);
  records.push({ kind: 'held-input-loss-with-fixed-panel', lost, fallback, recoveredHeld, recovered: await handState(page) });
  for (const transition of ['head-loss', 'visible-blurred', 'hidden', 'reference-reset']) {
    await view(page, 'environment', 'sound'); const stable = (await target(page, id)).selected;
    await page.evaluate(({ id, side }) => { const f = window.xrFixture; f.aimAtTarget({ id, side }); window.xrOldSyntheticSource = f.session.inputSources.find(source => source.handedness === side); }, { id, side: pointer });
    await mutate(page, { select: { side: pointer, phase: 'start' } });
    for (const side of ['left', 'right']) await mutate(page, { side, button: 0, pressed: true, squeeze: true, axes: [.8, .8], frames: 0 });
    if (transition === 'head-loss') await mutate(page, { head: { tracked: false }, frames: 1 });
    else if (transition === 'reference-reset') await mutate(page, { resetReference: true, frames: 1 });
    else await mutate(page, { visibility: transition, frames: 1 });
    const retired = await afterMainModelRecords(page);
    await saveEvidence(`lifetime-${role}-${transition}-retired`, retired);
    assert.equal(retired.main.panelVisible, false); assert.equal(retired.main.hitReady, false); assert.equal(retired.main.sceneInputReady, false);
    if (transition !== 'reference-reset') {
      assert.ok(retired.models.every(model => model.observation.groupVisible === false));
      await mutate(page, { frames: 2 }); const stillHidden = await afterMainModelRecords(page);
      await saveEvidence(`lifetime-${role}-${transition}-hidden-draws`, stillHidden);
      for (let index = 0; index < 2; ++index) {
        assert.equal(stillHidden.models[index].observation.groupVisible, false);
        assert.deepEqual(stillHidden.models[index].observation.actualEyeDraws, retired.models[index].observation.actualEyeDraws,
          'Actual model draw callbacks do not advance while the real group is hidden');
        assert.ok(stillHidden.models[index].observation.drawnAtFrame.every(frame => frame < stillHidden.main.frameId));
      }
    }
    if (transition === 'head-loss') await mutate(page, { head: { tracked: true }, frames: 1 });
    else if (transition !== 'reference-reset') await mutate(page, { visibility: 'visible', frames: 1 });
    const held = await handState(page); assert.equal(held.rearming, true); assert.equal((await mainFrame(page)).sceneInputReady, false);
    await page.evaluate(async () => { const f = window.xrFixture; f.session.dispatchInput('select', window.xrOldSyntheticSource); f.session.dispatchInput('selectend', window.xrOldSyntheticSource); await f.mutate({ frames: 1 }); });
    for (const side of ['left', 'right']) await mutate(page, { side, button: 0, pressed: false, squeeze: false, axes: [0, 0], frames: 0 });
    await mutate(page, { frames: 3 }); await view(page, 'environment', 'sound');
    assert.equal((await target(page, id)).selected, stable, `${transition} cannot complete an earlier press`);
    records.push({ kind: transition, retired, held, recovered: await handState(page) });
  }
  await saveEvidence(`lifetime-boundaries-${role}`, records); await exitXR(page);
});


function observeSyntheticMediaOutput() {
  const streamContexts = new WeakSet(), destinations = new Map(), connect = AudioNode.prototype.connect, disconnect = AudioNode.prototype.disconnect;
  const source = AudioContext.prototype.createMediaStreamSource;
  AudioContext.prototype.createMediaStreamSource = function () { streamContexts.add(this); return source.apply(this, arguments); };
  AudioNode.prototype.connect = function (destination) {
    const result = connect.apply(this, arguments);
    if (destination === this.context.destination) {
      let outputs = destinations.get(this); if (!outputs) { outputs = new Map(); destinations.set(this, outputs); }
      const output = arguments[1] ?? 0;
      if (!outputs.has(output)) {
        const analyser = this.context.createAnalyser(); analyser.fftSize = 256;
        connect.call(this, analyser, output, 0); outputs.set(output, { analyser, data: new Float32Array(256) });
      }
    }
    return result;
  };
  AudioNode.prototype.disconnect = function (destination) {
    const result = disconnect.apply(this, arguments), outputs = destinations.get(this);
    if (outputs) {
      if (!arguments.length) outputs.clear();
      else if (typeof destination === 'number') outputs.delete(destination);
      else if (destination === this.context.destination) {
        const retired = arguments.length < 2 ? [...outputs.keys()] : [arguments[1]];
        for (const output of retired) {
          const observation = outputs.get(output);
          if (observation) { try { disconnect.call(this, observation.analyser, output, 0); } catch { /* Only a private observation branch may already be retired. */ } }
          outputs.delete(output);
        }
      }
      if (!outputs.size) destinations.delete(this);
    }
    return result;
  };
  window.xrSyntheticAudioOutput = () => {
    let peak = null;
    for (const [node, outputs] of destinations) if (streamContexts.has(node.context) && node.context.state === 'running') for (const observation of outputs.values()) {
      observation.analyser.getFloatTimeDomainData(observation.data);
      const value = observation.data.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0); peak = Math.max(peak ?? 0, value);
    }
    return { peak, scope: 'Synthetic streamed oscillator at the real WebAudio destination input; no device output or listener loudness claim' };
  };
}
async function aimAtWorldPoint(page, side, worldPoint) {
  const h = await handState(page), tracking = new Vector3(...worldPoint).applyMatrix4(matrix(h.rigMatrix).invert());
  const position = { x: side === 'left' ? -.19 : .19, y: 1.38, z: -.12 };
  const direction = tracking.sub(new Vector3(position.x, position.y, position.z)).normalize();
  const q = new Quaternion().setFromUnitVectors(new Vector3(0, 0, -1), direction);
  await mutate(page, { side, targetRaySpace: { position, orientation: { x: q.x, y: q.y, z: q.z, w: q.w } }, frames: 2 });
}
async function assertSameLiveMedia(page, reference, label) {
  await page.waitForFunction(before => { const video = document.querySelector('[data-monitor-video]');
    return video === before.video && video.currentTime > (before.progressTime ?? before.time) + .1
      && video.getVideoPlaybackQuality().totalVideoFrames > (before.progressFrames ?? before.frames); }, reference);
  const result = await reference.evaluate(before => {
    const video = document.querySelector('[data-monitor-video]'), tracks = video?.srcObject?.getTracks() ?? [];
    before.progressTime = video?.currentTime; before.progressFrames = video?.getVideoPlaybackQuality().totalVideoFrames;
    return { sameVideo: video === before.video, sameStream: video?.srcObject === before.stream,
      sameTracks: tracks.length === before.tracks.length && tracks.every((track, index) => track === before.tracks[index] && track.readyState === 'live'),
      samePeer: window.monitorPeers.length === 1 && window.monitorPeers[0] === before.peer && before.peer.connectionState === 'connected',
      frames: video?.getVideoPlaybackQuality().totalVideoFrames ?? null, time: video?.currentTime ?? null,
      audio: window.xrSyntheticAudioOutput() };
  });
  assert.equal(result.sameVideo, true, `${label}: video object identity`); assert.equal(result.sameStream, true, `${label}: stream identity`);
  assert.equal(result.sameTracks, true, `${label}: live track identities`); assert.equal(result.samePeer, true, `${label}: connected peer identity`);
  await page.waitForFunction(() => window.xrSyntheticAudioOutput().peak > .001);
  return result;
}
roleTest('XR-HANDS-MEDIA-17 real MonitorXR grip and neutral gating preserve peer, streams, tracks, video and audio', { timeout: timeout * 2 }, async t => {
  const page = await newPage(t, { probe: [observePeers, observeSyntheticMediaOutput] });
  const sender = await page.context().newPage(); await sender.addInitScript(installSyntheticCapture);
  await sender.goto(`${origin}/?monitor=sender`, { waitUntil: 'domcontentloaded' });
  await requestPairing(sender, page); await sender.getByRole('button', { name: 'この視聴先を許可', exact: true }).click(); await waitForVideo(page, 1);
  await openView(page, 'watch.display'); await uiControl(page, 'monitor.display.target').selectOption('floating');
  if (await uiControl(page, 'monitor.display.visibility').getAttribute('aria-pressed') !== 'true') await uiControl(page, 'monitor.display.visibility').click();
  await openView(page, 'watch.sound');
  if (await uiControl(page, 'monitor.audio.toggle').getAttribute('aria-pressed') !== 'true') await uiControl(page, 'monitor.audio.toggle').click();
  await closeWorkspace(page); await page.waitForFunction(() => window.xrSyntheticAudioOutput().peak > .001);
  const reference = await page.evaluateHandle(() => { const video = document.querySelector('[data-monitor-video]');
    return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peer: window.monitorPeers[0],
      frames: video.getVideoPlaybackQuality().totalVideoFrames, time: video.currentTime }; });
  const records = [];
  try {
    await startXR(page); await waitStereo(page); await mutate(page, { frames: 3 });
    let observed = await mainFrame(page); await saveEvidence(`media-initial-${menuHand(page)}`, observed); assert.equal(observed.sceneInputReady, true); assert.equal(observed.sceneInput.monitorVisible, true);
    const point = pointHand(page), initialMatrix = observed.sceneInput.monitorMatrix;
    await aimAtWorldPoint(page, point, new Vector3().setFromMatrixPosition(matrix(initialMatrix)).toArray());
    await mutate(page, { side: point, squeeze: true, frames: 3 });
    observed = await mainFrame(page); await saveEvidence(`media-first-grip-${menuHand(page)}`, observed); assert.equal(observed.sceneInput.monitorHeld, true, 'The real MonitorXR consumer acquires the actual surface');
    await mutate(page, { side: point, gripSpace: { position: { x: (point === 'left' ? -.25 : .25) + .15, y: 1.35, z: -.65 } }, frames: 3 });
    const carried = await mainFrame(page); assert.ok(poseDifference(matrix(carried.sceneInput.monitorMatrix), matrix(initialMatrix)).meters > .1);
    await mutate(page, { side: point, squeeze: false, frames: 3 });
    assert.equal((await mainFrame(page)).sceneInput.monitorHeld, false);
    await setSyntheticHands(page);
    await openXRHome(page);
    for (const side of ['left', 'right']) await mutate(page, { side, squeeze: true, frames: 0 });
    await buttonEdge(page, menuHand(page), 4); const closedHeld = await mainFrame(page);
    assert.equal(closedHeld.sceneInputReady, false); assert.equal(closedHeld.sceneInput.monitorHeld, false);
    const parked = closedHeld.sceneInput.monitorMatrix;
    await mutate(page, { side: point, gripSpace: { position: { x: point === 'left' ? -.55 : .55, y: 1.5, z: -.65 } }, frames: 3 });
    const masked = await mainFrame(page); assert.equal(masked.sceneInput.monitorHeld, false);
    assert.ok(poseDifference(matrix(masked.sceneInput.monitorMatrix), matrix(parked)).meters < .001, 'Independent MonitorXR cannot reacquire held grips after menu close');
    for (const side of ['left', 'right']) await mutate(page, { side, squeeze: false, frames: 0 });
    const neutral = await page.evaluate(async () => { const f = window.xrFixture; await f.mutate({ frames: 1 }); const first = structuredClone(window.xrMainFrame);
      await f.mutate({ frames: 1 }); return { first, second: structuredClone(window.xrMainFrame) }; });
    assert.equal(neutral.first.sceneInputReady, false); assert.equal(neutral.second.sceneInputReady, true); assert.equal(neutral.second.sceneInput.monitorHeld, false);
    await setSyntheticHands(page); await aimAtWorldPoint(page, point, new Vector3().setFromMatrixPosition(matrix(parked)).toArray());
    await mutate(page, { side: point, squeeze: true, frames: 3 }); assert.equal((await mainFrame(page)).sceneInput.monitorHeld, true);
    await mutate(page, { side: point, squeeze: false, frames: 3 });
    records.push({ stage: 'real-grab-and-neutral', carried, closedHeld, masked, neutral, media: await assertSameLiveMedia(page, reference, 'real-grab/menu') });
    await view(page, 'preferences', 'xr'); await selectXRTarget(page, 'xr.menu.hand');
    const next = menuHand(page) === 'left' ? 'right' : 'left'; await selectXRTarget(page, `xr.menu.hand:${next}`);
    pageRoles.set(page, next); pagePointers.set(page, next === 'left' ? 'right' : 'left');
    await readyForSelection(page); records.push({ stage: 'role-change', media: await assertSameLiveMedia(page, reference, 'role-change') });
    await travel(page, 'cinema', 'center'); records.push({ stage: 'world-travel', media: await assertSameLiveMedia(page, reference, 'world-travel') });
    await exitXR(page); records.push({ stage: 'session-end', media: await assertSameLiveMedia(page, reference, 'session-end') });
    await startXR(page); await waitStereo(page); records.push({ stage: 'session-reentry', media: await assertSameLiveMedia(page, reference, 'session-reentry') });
    await exitXR(page);
    const continued = await reference.evaluate(before => { const video = document.querySelector('[data-monitor-video]'); return video.currentTime > before.time + .1
      && video.getVideoPlaybackQuality().totalVideoFrames > before.frames; }); assert.equal(continued, true);
    await saveEvidence(`media-lifetimes-${activeMenuHand}`, { records, scope: 'Real browser WebRTC/decoding/WebAudio and production MonitorXR with synthetic capture; OS chooser and physical controller not measured' });
  } finally {
    await reference.dispose(); await sender.getByRole('button', { name: '共有を停止', exact: true }).click().catch(() => {});
    await sender.close();
  }
});


function observeModelProbe() {
  for (const name of ['createElement', 'createElementNS']) {
    const original = document[name]; document[name] = function () {
      const element = original.apply(this, arguments);
      if (element.namespaceURI === 'http://www.w3.org/1999/xhtml' && element.localName === 'canvas') element.setAttribute('data-xr-model-probe', '');
      return element;
    };
  }
  let sequence = 0;
  const requestProbe = fields => {
    const canvas = document.querySelector('canvas.coast-view[data-xr-observe][data-xr-model-probe]');
    if (!canvas) return null;
    const request = ++sequence; let result = null;
    const receive = event => { if (event.detail?.request === request) result = structuredClone(event.detail); };
    canvas.addEventListener('lumen-xr-model-probe-result', receive);
    try { canvas.dispatchEvent(new CustomEvent('lumen-xr-model-probe-request', { detail: { request, ...fields } })); }
    finally { canvas.removeEventListener('lumen-xr-model-probe-result', receive); }
    return result;
  };
  window.xrModelProbe = ({ side, response }) => requestProbe({ side, response });
  window.xrModelResourceProbe = () => requestProbe({ kind: 'resources' });
}
async function verifyActualAnimationPlans(page, descriptor) {
  await mutate(page, { remove: ['left', 'right'], add: [{ side: 'left', profile: descriptor.profileId }, { side: 'right', profile: descriptor.profileId }], frames: 0 });
  for (const side of ['left', 'right']) await mutate(page, { side, button: 3, pressed: true, frames: 0 });
  await setSyntheticHands(page); await assertActualModels(page, descriptor.profileId);
  assert.equal((await handState(page)).rearming, true, 'The independent other-hand held guard masks scene actions while real model nodes animate');
  const rows = [];
  for (const side of ['left', 'right']) for (const plan of descriptor.layouts[side].animationPlan) {
    const endpoints = [];
    for (const fraction of [0, .5, 1]) {
      await page.evaluate(async ({ side, plan, fraction }) => {
        const f = window.xrFixture, source = f.session.inputSources.find(source => source.handedness === side);
        for (const button of source.gamepad.buttons) Object.assign(button, { value: 0, pressed: false, touched: false });
        source.gamepad.axes.fill(0);
        if (plan.gamepadIndices.button !== undefined) Object.assign(source.gamepad.buttons[plan.gamepadIndices.button],
          { value: fraction, pressed: fraction === 1, touched: fraction > 0 });
        const axis = plan.componentProperty === 'xAxis' ? plan.gamepadIndices.xAxis : plan.componentProperty === 'yAxis' ? plan.gamepadIndices.yAxis : undefined;
        if (axis !== undefined) source.gamepad.axes[axis] = fraction * 2 - 1;
        await f.mutate({ frames: 2 });
      }, { side, plan, fraction });
      const result = await page.evaluate(spec => window.xrModelProbe(spec), { side, response: plan.response });
      assert.ok(result && result.observation, 'The explicit on-demand probe returns a loaded actual GLTF node');
      const node = result.observation; assert.equal(node.state, 'ready'); assert.equal(node.profile, descriptor.profileId);
      assert.equal(node.response, plan.response); assert.equal(node.side, side); assert.ok(Number.isInteger(node.sceneRootId));
      matrix(node.modelMatrix); matrix(node.sceneRootMatrix);
      assert.ok(node.value && node.value.position.length === 3 && node.value.quaternion.length === 4);
      if (plan.valueNodeProperty === 'transform') {
        assert.ok(node.min && node.max);
        const position = new Vector3(...node.min.position).lerp(new Vector3(...node.max.position), fraction);
        const quaternion = new Quaternion(...node.min.quaternion).slerp(new Quaternion(...node.max.quaternion), fraction);
        const actual = new Matrix4().compose(new Vector3(...node.value.position), new Quaternion(...node.value.quaternion), new Vector3(1, 1, 1));
        const expected = new Matrix4().compose(position, quaternion, new Vector3(1, 1, 1)), difference = poseDifference(actual, expected);
        assert.ok(difference.meters <= 1e-6 && difference.degrees <= .01, 'The actual value node interpolates the manifest min/max transforms');
        matrix(node.value.parentMatrixWorld); endpoints.push({ fraction, node, difference });
      } else {
        const expected = plan.states.includes(fraction === 1 ? 'pressed' : fraction > 0 ? 'touched' : 'default');
        assert.equal(node.value.visible, expected); endpoints.push({ fraction, node });
      }
    }
    rows.push({ side, response: plan.response, valueNodeProperty: plan.valueNodeProperty, endpoints });
    await page.evaluate(async side => { const f = window.xrFixture, source = f.session.inputSources.find(source => source.handedness === side);
      for (const button of source.gamepad.buttons) Object.assign(button, { value: 0, pressed: false, touched: false }); source.gamepad.axes.fill(0);
      Object.assign(source.gamepad.buttons[3], { value: 1, pressed: true }); await f.mutate({ frames: 1 }); }, side);
  }
  for (const side of ['left', 'right']) await mutate(page, { side, button: 3, pressed: false, frames: 0 });
  await mutate(page, { frames: 3 }); await openXRHome(page);
  assert.equal(rows.length, descriptor.layouts.left.animationPlan.length + descriptor.layouts.right.animationPlan.length);
  await saveEvidence(`actual-animation-${descriptor.profileId}`, { profile: descriptor.profileId, plans: rows.length, rows,
    scope: 'Actual GLTF scene value/min/max local nodes queried one plan per explicit event; no per-frame large snapshot, no physical button travel claim' });
  return rows.length;
}


async function verifyFinalAnchorGuards(page) {
  const role = menuHand(page), point = pointHand(page), sign = role === 'left' ? 1 : -1;
  await mutate(page, { side: point, targetRaySpace: { orientation: { x: 0, y: 1, z: 0, w: 0 } }, frames: 2 }); await elapsedFrames(page, 150);
  const motion = await page.evaluate(async ({ role, point, sign }) => {
    const f = window.xrFixture, source = f.session.inputSources.find(source => source.handedness === role),
      base = { ...source.gripSpace.transform.position }, initial = f.ui.panel.matrix.slice(), rows = [];
    let previous = performance.now(), distance = 0;
    for (let index = 1; index <= 12; ++index) {
      const now = performance.now(); distance += .25 * (now - previous) / 1000; previous = now;
      f.aimAtTarget({ id: 'settings.sound.footsteps', side: point });
      await f.mutate({ side: role, gripSpace: { position: { ...base, x: base.x + sign * distance } }, frames: 1 });
      rows.push({ at: performance.now(), ui: structuredClone(f.ui) });
    }
    return { base, initial, rows };
  }, { role, point, sign });
  assert.equal(motion.rows.length, 12);
  assert.ok(motion.rows.every(row => row.ui.handheld.anchorSpeedMetersPerSecond === 0));
  assert.ok(motion.rows.every(row => row.ui.panel.matrix.every((value, index) => value === motion.initial[index])),
    'Controller motion cannot impart speed or motion to the world-fixed reading surface');
  await elapsedFrames(page, 150); await page.waitForFunction(() => window.xrFixture.ui.handheld.frozen);
  await startPanelPress(page);
  const selected = (await target(page, 'settings.sound.footsteps')).selected;
  const simultaneous = await page.evaluate(async ({ role, point }) => {
    const f = window.xrFixture, source = f.session.inputSources.find(source => source.handedness === role), before = structuredClone(f.ui),
      grip = { ...source.gripSpace.transform.position }, head = { ...f.head };
    await f.mutate({ side: role, head: { x: head.x + .11 }, gripSpace: { position: { ...grip, x: grip.x + .1 } }, frames: 0 });
    await f.mutate({ side: point, targetRaySpace: { orientation: { x: 0, y: 1, z: 0, w: 0 } }, frames: 1 });
    return { before, after: structuredClone(f.ui), headDelta: .11, gripDelta: .1 };
  }, { role, point });
  assert.equal(simultaneous.after.handheld.frozen, false, 'Head displacement beyond100mm retires the freeze while grip movement alone does not');
  assert.ok(simultaneous.after.handheld.presentationEpoch > simultaneous.before.handheld.presentationEpoch);
  assert.notEqual(simultaneous.after.handheld.feedback, 'pressed');
  const c = simultaneous.after.handheld.clearance;
  assert.ok(!simultaneous.after.handheld.panelVisible || c.valid && c.signedPlaneDistanceMeters >= .45 && c.nearestDistanceMeters >= .45,
    'The displayed final filtered/rotated quad respects signed plane and nearest-edge clearance');
  await saveEvidence(`anchor-speed-simultaneous-${role}`, { motion, simultaneous });
  await mutate(page, { select: { side: point, phase: 'commit' } });
  assert.equal((await target(page, 'settings.sound.footsteps')).selected, selected, 'Head displacement cannot complete the retired captured press');
  await mutate(page, { side: point, button: 0, pressed: false, select: { side: point, phase: 'end' }, head: { x: 0 }, frames: 3 });
  await readyForSelection(page);
  await page.evaluate(({ id, side }) => window.xrFixture.aimAtTarget({ id, side }), { id: 'settings.sound.footsteps', side: point });
  await startPanelPress(page);
  const captured = await state(page); assert.equal(captured.handheld.feedback, 'pressed');
  await mutate(page, { head: { yaw: Math.PI }, frames: 1 }); await elapsedFrames(page, 700);
  const heldBehind = await state(page);
  assert.deepEqual(heldBehind.panel.matrix, captured.panel.matrix);
  assert.equal(heldBehind.handheld.presentationEpoch, captured.handheld.presentationEpoch);
  assert.equal(heldBehind.handheld.feedback, 'pressed', 'A captured press prevents behind-gaze reposition even beyond600ms');
  await mutate(page, { side: point, button: 0, pressed: false, select: { side: point, phase: 'end' }, head: { yaw: 0 },
    targetRaySpace: { orientation: { x: 0, y: 1, z: 0, w: 0 } }, frames: 3 });
  await elapsedFrames(page, 150); await readyForSelection(page);
  const behind = await page.evaluate(async () => {
    const f = window.xrFixture, initial = structuredClone(f.ui), interrupted = [], rows = [];
    const firstAt = performance.now(); await f.mutate({ head: { yaw: Math.PI }, frames: 1 });
    while (performance.now() - firstAt < 300) {
      interrupted.push({ elapsed: performance.now() - firstAt, ui: structuredClone(f.ui) }); await f.mutate({ frames: 1 });
    }
    await f.mutate({ head: { yaw: 0 }, frames: 1 }); const reset = structuredClone(f.ui);
    const start = performance.now(); await f.mutate({ head: { yaw: Math.PI }, frames: 1 });
    for (let index = 0; index < 180 && performance.now() - start < 2_000; index++) {
      rows.push({ elapsed: performance.now() - start, ui: structuredClone(f.ui) });
      if (f.ui.handheld.presentationEpoch !== initial.handheld.presentationEpoch) break;
      await f.mutate({ frames: 1 });
    }
    return { initial, interrupted, reset, rows };
  });
  assert.ok(behind.interrupted.length > 0);
  assert.equal(behind.reset.handheld.presentationEpoch, behind.initial.handheld.presentationEpoch, 'Returning gaze resets the incomplete dwell');
  for (const row of [...behind.interrupted, ...behind.rows.filter(row => row.elapsed < 600)]) {
    assert.deepEqual(row.ui.panel.matrix, behind.initial.panel.matrix);
    assert.equal(row.ui.handheld.opacity, 1);
  }
  const relocated = behind.rows.find(row => row.ui.handheld.presentationEpoch !== behind.initial.handheld.presentationEpoch);
  assert.ok(relocated && relocated.elapsed >= 600, 'Only a fresh continuous600ms behind-gaze dwell repositions the uncaptured panel');
  assert.notDeepEqual(relocated.ui.panel.matrix, behind.initial.panel.matrix);
  assert.equal(relocated.ui.handheld.opacity, 1); assert.equal(relocated.ui.viewId, 'environment.sound');
  await saveEvidence(`anchor-behind-gaze-${role}`, { captured, heldBehind, behind });
  await readyForSelection(page); await setSyntheticHands(page); await readyForSelection(page);
}


roleTest('XR-HANDS-WORLD-18 both real WorldXRGrab grips and menu neutral retain the actual floor object', { timeout: timeout * 2 }, async t => {
  const page = await newPage(t, { world: 'lake', place: 'hall' }); await startXR(page); await waitStereo(page);
  let observation = await mainFrame(page); assert.equal(observation.sceneInput.worldTargets.length, 1);
  assert.equal(observation.sceneInput.worldTargets[0].visible, true);
  const path = [], walkingStarted = Date.now();
  for (let step = 0; step < 512 && Date.now() - walkingStarted < 20_000; ++step) {
    observation = await mainFrame(page);
    const target = new Vector3().setFromMatrixPosition(matrix(observation.sceneInput.worldTargets[0].matrix)), head = new Vector3(...(await eyePose(page)).centre);
    const planar = target.clone().sub(head); planar.y = 0; path.push({ step, distance: planar.length() });
    if (planar.length() <= 1.25) break;
    const local = planar.normalize().transformDirection(matrix((await handState(page)).rigMatrix).invert());
    await mutate(page, { side: menuHand(page), axes: [local.x, local.z], frames: 4 });
  }
  await mutate(page, { side: menuHand(page), axes: [0, 0], frames: 3 });
  observation = await mainFrame(page);
  const reached = new Vector3().setFromMatrixPosition(matrix(observation.sceneInput.worldTargets[0].matrix))
    .sub(new Vector3(...(await eyePose(page)).centre)); reached.y = 0;
  await saveEvidence(`world-grip-approach-${menuHand(page)}`, { initialDistance: path[0].distance,
    finalDistance: reached.length(), elapsedMs: Date.now() - walkingStarted, iterations: path.length,
    endedBy: reached.length() <= 1.25 ? 'reached' : path.length >= 512 ? 'iteration-limit' : 'time-limit',
    scope: 'Real stick locomotion bounded by elapsed time; frame count is not a travel-time guarantee' });
  assert.ok(reached.length() <= 1.25, 'Actual locomotion reaches the declared real-grab radius');
  const captures = [];
  for (const side of ['left', 'right']) {
    observation = await mainFrame(page); const before = observation.sceneInput.worldTargets[0].matrix;
    const target = new Vector3(0, .2, 0).applyMatrix4(matrix(before));
    await aimAtWorldPoint(page, side, target.toArray()); await mutate(page, { side, squeeze: true, frames: 3 });
    const held = await mainFrame(page); await saveEvidence(`world-grip-${menuHand(page)}-${side}`, held); assert.equal(held.sceneInput.worldHeld, true, 'Real source squeeze acquires the actual WorldXRGrab target');
    await mutate(page, { side, gripSpace: { position: { x: (side === 'left' ? -.25 : .25) + .15, y: 1.35, z: -.65 } }, frames: 3 });
    const carried = await mainFrame(page); assert.ok(poseDifference(matrix(carried.sceneInput.worldTargets[0].matrix), matrix(before)).meters > .05);
    await mutate(page, { side, squeeze: false, frames: 3 }); const released = await mainFrame(page);
    assert.equal(released.sceneInput.worldHeld, false); captures.push({ side, before, held, carried, released });
  }
  await setSyntheticHands(page); observation = await mainFrame(page);
  await aimAtWorldPoint(page, pointHand(page), new Vector3(0, .2, 0).applyMatrix4(matrix(observation.sceneInput.worldTargets[0].matrix)).toArray());
  await mutate(page, { side: pointHand(page), squeeze: true, frames: 3 }); assert.equal((await mainFrame(page)).sceneInput.worldHeld, true);
  await buttonEdge(page, menuHand(page), 4); assert.equal((await state(page)).open, true); assert.equal((await mainFrame(page)).sceneInput.worldHeld, false);
  await mutate(page, { side: pointHand(page), squeeze: false, frames: 3 }); await readyForSelection(page);
  await mutate(page, { side: pointHand(page), squeeze: true, frames: 2 });
  await buttonEdge(page, menuHand(page), 4); const gated = await mainFrame(page);
  assert.equal(gated.sceneInputReady, false); assert.equal(gated.sceneInput.worldHeld, false);
  await mutate(page, { side: pointHand(page), gripSpace: { position: { x: .5, y: 1.5, z: -.65 } }, frames: 3 });
  const ungrabbed = await mainFrame(page); assert.equal(ungrabbed.sceneInput.worldHeld, false);
  assert.ok(poseDifference(matrix(ungrabbed.sceneInput.worldTargets[0].matrix), matrix(gated.sceneInput.worldTargets[0].matrix)).meters <= .001);
  await mutate(page, { side: pointHand(page), squeeze: false, frames: 3 }); assert.equal((await mainFrame(page)).sceneInputReady, true);
  await saveEvidence(`world-grab-${menuHand(page)}`, { path, captures, gated, ungrabbed, scope: 'Actual lake floor target, production raycast/squeeze/carry/release; simulated poses, no runtime-private invoke' });
  await setSyntheticHands(page); await exitXR(page);
});


async function verifyRealContextRecovery(page, descriptor) {
  await view(page, 'environment'); await selectXRTarget(page, 'settings.time'); await selectXRTarget(page, 'settings.time:night');
  await selectXRTarget(page, 'ui.back'); await openXRHome(page); await assertActualModels(page, descriptor.profileId);
  const before = await handState(page); assert.equal(before.resources.lighting.state, 'ready');
  assert.equal(before.resources.lighting.contextLost, false); assert.ok(Number.isSafeInteger(before.resources.lighting.generation) && before.resources.lighting.generation >= 1);
  const baseline = await capture(page, `context-${descriptor.profileId}-before-night`, [2048, 1539]);
  await exitXR(page); await openView(page, 'preferences.xr'); await uiControl(page, 'xr.session.entry').waitFor({ state: 'visible' });
  assert.equal(await uiControl(page, 'xr.session.entry').isEnabled(), true, 'The cached pre-XR preparation is ready before real context loss');
  const lost = await page.evaluate(() => new Promise((resolveLost, reject) => {
    const canvas = document.querySelector('canvas.coast-view'), gl = canvas?.getContext('webgl2'), extension = gl?.getExtension('WEBGL_lose_context');
    if (!gl || !extension) { resolveLost({ available: false }); return; }
    window.xrContextRecovery = { gl, extension };
    const timer = setTimeout(() => reject(new Error('Actual WebGL loss event was not observed')), 5000);
    canvas.addEventListener('webglcontextlost', event => { clearTimeout(timer); resolveLost({ available: true,
      isContextLost: gl.isContextLost(), applicationPreventedDefault: event.defaultPrevented, at: performance.now() }); }, { once: true });
    extension.loseContext();
  }));
  assert.equal(lost.available, true, 'Missing WEBGL_lose_context is an unperformed required regression, not a proxy pass');
  assert.equal(lost.isContextLost, true); assert.equal(lost.applicationPreventedDefault, true, 'The application retains restoration responsibility without test preventDefault');
  const restored = await page.evaluate(() => new Promise((resolveRestored, reject) => {
    const canvas = document.querySelector('canvas.coast-view'), { gl, extension } = window.xrContextRecovery;
    const timer = setTimeout(() => reject(new Error('Actual WebGL restore event was not observed')), 5000);
    canvas.addEventListener('webglcontextrestored', () => { clearTimeout(timer); resolveRestored({ isContextLost: gl.isContextLost(), at: performance.now() }); }, { once: true });
    extension.restoreContext();
  }));
  assert.equal(restored.isContextLost, false);
  await uiControl(page, 'xr.session.entry').waitFor({ state: 'visible' });
  await page.waitForFunction(() => { const button = document.querySelector('[data-ui-control="xr.session.entry"]'); return button && !button.disabled; });
  await closeWorkspace(page); await startXR(page); await waitStereo(page); await openXRHome(page); await assertActualModels(page, descriptor.profileId);
  await page.waitForFunction(() => window.xrFixture.ui.handheld.resources.lighting.state === 'ready');
  const after = await handState(page), lighting = after.resources.lighting;
  assert.equal(lighting.contextLost, false); assert.ok(lighting.contextEpoch > before.resources.lighting.contextEpoch);
  assert.ok(lighting.generation > before.resources.lighting.generation, 'An actual successful new PMREM target is adopted after restoration');
  assert.equal(lighting.retainedTargets, 1);
  const image = await capture(page, `context-${descriptor.profileId}-after-night`, [2048, 1539]);
  await mutate(page, { frames: 20 }); assert.equal((await handState(page)).resources.lighting.generation, lighting.generation, 'Steady frames do not recreate the lighting target');
  await saveEvidence(`context-recovery-${descriptor.profileId}`, { profile: descriptor.profileId, lost, restored,
    before: before.resources.lighting, after: lighting,
    beforeModels: before.models, afterModels: after.models,
    framebuffer: { before: { frame: baseline.frame, eyes: baseline.eyes.map(({ png, ...eye }) => eye) },
      after: { frame: image.frame, eyes: image.eyes.map(({ png, ...eye }) => eye) } },
    scope: 'Actual pre-XR WebGL resource loss/restoration and real controller IBL recreation; original night both-eye images require direct visual review, no invented image-quality threshold' });
  await page.evaluate(() => { delete window.xrContextRecovery; });
}


async function setCoupledPostureTestHands(page) {
  const head = await page.evaluate(() => ({ x: window.xrFixture.head.x, y: window.xrFixture.head.y, z: window.xrFixture.head.z }));
  for (const side of ['left', 'right']) await mutate(page, { side,
    gripSpace: { position: { x: head.x + (side === 'left' ? -.25 : .25), y: head.y - .30, z: head.z - .65 } },
    targetRaySpace: { position: { x: head.x + (side === 'left' ? -.19 : .19), y: head.y - .27, z: head.z - .12 } } });
}
async function aimViewAtPanel(page) {
  const before = await state(page), h = before.handheld;
  const head = await page.evaluate(() => ({ x: window.xrFixture.head.x, y: window.xrFixture.head.y, z: window.xrFixture.head.z }));
  const trackingPanel = new Vector3().setFromMatrixPosition(matrix(before.panel.matrix)).applyMatrix4(matrix(h.rigMatrix).invert());
  const direction = trackingPanel.sub(new Vector3(head.x, head.y, head.z)).normalize();
  await mutate(page, { head: { yaw: Math.atan2(-direction.x, -direction.z), pitch: Math.asin(Math.max(-1, Math.min(1, direction.y))), roll: 0 }, frames: 3 });
  await readyForSelection(page); return observeGeometry(page);
}


async function afterMainModelRecords(page) {
  const result = await page.evaluate(() => ({ main: structuredClone(window.xrMainFrame), models: ['left', 'right'].map(side =>
    window.xrModelProbe({ side, response: 'xr_standard_trigger_pressed' })) }));
  assert.equal(result.main.phase, 'after');
  for (const model of result.models) {
    assert.ok(model?.observation); assert.equal(model.frameId, result.main.frameId);
    assert.equal(model.sessionEpoch, result.main.sessionEpoch); assert.equal(model.observation.state, 'ready');
    assert.equal(typeof model.observation.groupVisible, 'boolean');
    assert.equal(model.observation.actualEyeDraws.length, 2); assert.equal(model.observation.drawnAtFrame.length, 2);
  }
  return result;
}
