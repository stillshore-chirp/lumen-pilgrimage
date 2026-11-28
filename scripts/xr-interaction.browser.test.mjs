import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { closeWorkspace, exitXR, openRemoteDevice, openView, openXRHome, selectXRTarget, startXR,
  uiControl, workspace } from './exploration-ui-helpers.mjs';

const timeout = 150_000;
const evidence = process.env.XR_INTERACTION_EVIDENCE ?? fileURLToPath(new URL('../artifacts/xr-interaction/', import.meta.url));
let server, browser, origin;
before(async () => {
  await mkdir(evidence, { recursive: true });
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: [...(process.env.XR_BROWSER_GPU === 'metal' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
});
after(async () => { try { await browser?.close(); } finally { await server?.close(); } });

async function newPage(t, { world = 'coast', place = 'inlet', layerType = 'projection', probe } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  if (probe) await context.addInitScript(probe);
  const page = await context.newPage(); const errors = [];
  page.setDefaultTimeout(25_000);
  page.on('pageerror', error => errors.push(error.name));
  await page.addInitScript(installSimulatedXR, { layerType });
  await page.goto(`${origin}/?world=${world}&place=${place}&time=night`, { waitUntil: 'commit' });
  await page.locator('[data-ui-movement]').waitFor();
  t.after(async () => { try { assert.deepEqual(errors, []); } finally { await context.close(); } });
  return page;
}
const mutate = (page, change) => page.evaluate(value => window.xrFixture.mutate(value), change);
const state = page => page.evaluate(() => window.xrFixture.ui);
const eyePose = page => page.evaluate(() => {
  const { eyePoses } = window.xrFixture; const left = eyePoses[0], right = eyePoses[320];
  return { centre: ['x', 'y', 'z'].map(key => (left[key] + right[key]) / 2),
    spacing: Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z), up: left.up };
});
async function waitStereo(page) {
  const baseline = await page.evaluateHandle(() => ({ session: window.xrFixture.session, frame: window.xrFixture.frames,
    left: window.xrFixture.eyePoses[0], right: window.xrFixture.eyePoses[320] }));
  try {
    await page.waitForFunction(before => {
      const fixture = window.xrFixture, left = fixture.eyePoses[0], right = fixture.eyePoses[320];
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
async function tap(page, id, { side = 'right', fraction = .5, draw = true } = {}) {
  const previous = await page.evaluate(async ({ id, side, fraction }) => {
    const fixture = window.xrFixture; const before = fixture.uiMainDraw?.mainEyeDraws?.slice() ?? [0, 0];
    fixture.aimAtTarget({ id, side, fraction }); await fixture.mutate({ select: true, side }); return before;
  }, { id, side, fraction });
  if (draw) await waitDraw(page, previous);
}
async function view(page, purpose, child) {
  await openXRHome(page); await selectXRTarget(page, `nav.${purpose}`);
  if (purpose === 'watch') await page.waitForFunction(() => !window.xrFixture.ui.targets.some(target => target.id === 'monitor.prepare'));
  if (child) await selectXRTarget(page, `nav.${purpose}.${child}`);
}
async function travel(page, world, place) {
  await view(page, 'travel'); await selectXRTarget(page, `nav.travel.world.${world}`);
  await selectXRTarget(page, `travel.${world}.${place}`);
  await page.waitForURL(url => url.searchParams.get('world') === world && url.searchParams.get('place') === place);
  await waitStereo(page);
}
async function capture(page, name) {
  const result = await page.evaluate(() => window.xrFixture.requestStereoCapture());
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
    assert.deepEqual([eye.width, eye.height], [320, 480]);
  }
}
async function target(page, id) {
  return page.evaluate(id => window.xrFixture.ui.targets.find(target => target.id === id), id);
}
async function showTarget(page, id) {
  for (let step = 0; step < 24 && (await state(page)).page > 0; ++step) await selectXRTarget(page, 'ui.previous');
  for (let step = 0; step < 24; ++step) {
    if (await target(page, id)) return;
    assert.equal((await target(page, 'ui.next'))?.enabled, true, 'The target is reachable through bounded pages');
    await selectXRTarget(page, 'ui.next');
  }
  assert.fail('The target was not found in bounded pages');
}

test('XR-SHARED-01 shared semantics and utilities reach both actual eyes', { timeout }, async t => {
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
    if (!(await target(page, id))) await selectXRTarget(page, 'ui.next');
    const entry = await target(page, id); assert.equal(entry.enabled, false);
    assert.equal(entry.reasonCode, id === 'settings.uiScale' ? 'display.desktop-ui-scale' : 'display.headset-fov');
    await tap(page, id, { side: 'left' }); await selectXRTarget(page, 'ui.back');
  }
  await capture(page, 'platform-reasons');
  await view(page, 'preferences'); await selectXRTarget(page, 'settings.quality');
  await selectXRTarget(page, 'settings.quality:light', { side: 'left' }); await selectXRTarget(page, 'ui.back');
  await view(page, 'environment', 'sound');
  await selectXRTarget(page, 'settings.sound.master');
  await tap(page, 'settings.sound.master:range:0', { side: 'left', fraction: .33 });
  await selectXRTarget(page, 'ui.back'); await capture(page, 'shared-sound');
  await selectXRTarget(page, 'ui.close'); await selectXRTarget(page, 'ui.open', { side: 'left' });
  assert.equal((await state(page)).viewId, 'home', 'The global entry opens Home after Close');
  await exitXR(page);
  await openView(page, 'environment.sound'); assert.equal(await uiControl(page, 'settings.sound.master').inputValue(), String(expectedMaster));
  await openView(page, 'preferences.display'); assert.equal(await uiControl(page, 'settings.quality').inputValue(), 'light');
  await openRemoteDevice(page, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
  await closeWorkspace(page); await startXR(page); await waitStereo(page);
  await view(page, 'equipment');
  await selectXRTarget(page, 'nav.device.lighting-LD');
  await selectXRTarget(page, 'residence.control.lighting-LD.theater-color');
  await tap(page, 'residence.control.lighting-LD.theater-color:range:0', { side: 'left', fraction: 1 });
  await tap(page, 'residence.control.lighting-LD.theater-color:range:1', { fraction: .5 });
  await tap(page, 'residence.control.lighting-LD.theater-color:range:2', { side: 'left', fraction: 0 });
  await capture(page, 'shared-color'); await selectXRTarget(page, 'ui.back');
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'help.exploration');
  await capture(page, 'shared-output'); await selectXRTarget(page, 'ui.back'); await exitXR(page);
  await openRemoteDevice(page, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
  assert.equal(await uiControl(page, 'residence.control.lighting-LD.theater-color').inputValue(), '#ff8000');
});

test('XR-INPUT-02 both hands select once and cancel stale or missing tracked sources', { timeout }, async t => {
  for (const layerType of ['base', 'projection']) await t.test(layerType, async t => {
    const page = await newPage(t, { layerType }); await startXR(page); await waitStereo(page);
    await view(page, 'environment', 'sound');
    const id = 'settings.sound.footsteps';
    for (const side of ['left', 'right']) {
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
        assert.equal((await target(page, id)).selected, stable, `${failure} cannot invoke the old press`);
      }
    }
    const beforeMismatch = (await target(page, id)).selected;
    await page.evaluate(async id => {
      const f = window.xrFixture; f.aimAtTarget({ id, side: 'left' });
      await f.mutate({ select: { side: 'left', phase: 'start' } });
      f.aimAtTarget({ id: 'settings.sound.environment', side: 'left' });
      await f.mutate({ select: { side: 'left', phase: 'commit' } });
      await f.mutate({ select: { side: 'left', phase: 'end' } }); await f.mutate({ frames: 2 });
    }, id);
    assert.equal((await target(page, id)).selected, beforeMismatch, 'A different target cannot complete a captured press');
    await page.evaluate(async id => { const f = window.xrFixture; f.aimAtTarget({ id, side: 'left' });
      await f.mutate({ select: { side: 'left', phase: 'start' } }); }, id);
    await selectXRTarget(page, 'ui.back');
    await mutate(page, { select: { side: 'left', phase: 'commit' } });
    assert.equal((await state(page)).viewId, 'environment.overview');
    await view(page, 'travel'); await selectXRTarget(page, 'nav.travel.world.lake');
    await showTarget(page, 'travel.lake.hall');
    await page.evaluate(async () => {
      const f = window.xrFixture; f.aimAtTarget({ id: 'travel.lake.hall', side: 'left' });
      await f.mutate({ select: { side: 'left', phase: 'start' } });
    });
    await selectXRTarget(page, 'travel.lake.west-window');
    await page.waitForURL(url => url.searchParams.get('world') === 'lake' && url.searchParams.get('place') === 'west-window');
    await mutate(page, { select: { side: 'left', phase: 'commit' } }); await mutate(page, { frames: 3 });
    assert.equal(new URL(page.url()).searchParams.get('place'), 'west-window', 'A previous-world press cannot travel again');
    await openXRHome(page);
    await mutate(page, { remove: ['right'] }); await selectXRTarget(page, 'nav.preferences', { side: 'left' });
    await capture(page, `single-left-${layerType}`); await tap(page, 'ui.exit', { side: 'left', draw: false });
    await page.waitForFunction(() => window.xrFixture.ends === 1);
  });
});

test('XR-POSTURE-03 virtual posture preserves physical pose, stereo support, reset and seat travel', { timeout }, async t => {
  const page = await newPage(t, { world: 'atrium', place: 'upper-gallery' });
  await startXR(page); await waitStereo(page);
  await mutate(page, { head: { yaw: .2, pitch: -.1, roll: .12 } });
  const before = await eyePose(page); assert.ok(Math.abs(before.centre[1] - 10.80) < .04);
  const raw = await page.evaluate(() => ({ ...window.xrFixture.head }));
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.posture');
  await selectXRTarget(page, 'exploration.posture:crouch', { side: 'left' });
  const low = await eyePose(page);
  assert.ok(Math.abs(low.centre[1] - before.centre[1] + .5) < .02);
  assert.ok(Math.abs(low.spacing - .064) < .002);
  assert.ok(low.up.every((value, index) => Math.abs(value - before.up[index]) < .002));
  assert.deepEqual(await page.evaluate(() => ({ ...window.xrFixture.head })), raw);
  await mutate(page, { head: { y: raw.y + .12 } });
  const moved = await eyePose(page); assert.ok(Math.abs(moved.centre[1] - low.centre[1] - .12) < .02);
  await mutate(page, { resetReference: true, head: { y: .9, x: .14 } });
  const reset = await eyePose(page); assert.ok(Math.hypot(...reset.centre.map((value, index) => value - moved.centre[index])) < .03);
  await selectXRTarget(page, 'exploration.posture:standing');
  const high = await eyePose(page); assert.ok(Math.abs(high.centre[1] - reset.centre[1] - .5) < .02);
  await capture(page, 'posture-supported');
  await travel(page, 'cinema', 'center');
  assert.equal(await page.locator('[data-ui-movement]').textContent(), '座位');
  assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
  await exitXR(page);
});

test('XR-BOUNDS-04 actual head, ceiling, air and water conditions refuse unsafe posture changes', { timeout }, async t => {
  const page = await newPage(t, { world: 'residence', place: 'primary-bedroom' });
  await startXR(page); await waitStereo(page); await view(page, 'preferences', 'controls');
  await selectXRTarget(page, 'exploration.posture'); await selectXRTarget(page, 'exploration.posture:crouch');
  let blocked = false;
  for (let step = 0; step < 18; ++step) {
    await mutate(page, { head: { y: 1.65 + step * .1, pitch: -.4 } });
    const standing = await target(page, 'exploration.posture:standing');
    const crouch = await target(page, 'exploration.posture:crouch');
    if (!standing.enabled && crouch.enabled) { assert.equal(standing.reasonCode, 'POSTURE_HEAD_BLOCKED'); blocked = true; break; }
  }
  assert.equal(blocked, true, 'A real ceiling blocks the upward sweep while the current crouched head is clear');
  const before = await eyePose(page); await tap(page, 'exploration.posture:standing');
  const after = await eyePose(page); assert.ok(Math.abs(after.centre[1] - before.centre[1]) < .01);
  await capture(page, 'posture-ceiling-refusal');
  await mutate(page, { head: { y: 1.65, pitch: 0 } });
  await travel(page, 'coast', 'inlet');
  await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.flight');
  await selectXRTarget(page, 'exploration.posture');
  assert.equal((await target(page, 'exploration.posture:crouch')).reasonCode, 'POSTURE_GROUND_REQUIRED');
  await selectXRTarget(page, 'ui.back'); await selectXRTarget(page, 'exploration.flight'); await selectXRTarget(page, 'ui.close');
  let water = false;
  for (let attempt = 0; attempt < 16; ++attempt) {
    await mutate(page, { side: 'left', axes: [0, -1], frames: 20 }); await mutate(page, { side: 'left', axes: [0, 0] });
    await view(page, 'preferences', 'controls'); await selectXRTarget(page, 'exploration.posture');
    const entry = await target(page, 'exploration.posture:crouch');
    if (entry.reasonCode === 'POSTURE_WATER_ACTIVE') { water = true; break; }
    await selectXRTarget(page, 'ui.close');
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
test('XR-HANDOFF-05 browser preparation requires another trusted input and explicit XR re-entry', { timeout }, async t => {
  await t.test('shared recovery and placement Close/session exit use the same domain state', async t => {
    const page = await newPage(t, { world: 'cinema', place: 'center' });
    await startXR(page); await waitStereo(page); await view(page, 'watch', 'display');
    assert.equal((await target(page, 'monitor.display.edit')).enabled, false);
    await tap(page, 'monitor.display.edit');
    await selectXRTarget(page, 'recovery-monitor.display.target', { side: 'left' });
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
  await tap(page, 'cinema.files.open', { side: 'left', draw: false });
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
