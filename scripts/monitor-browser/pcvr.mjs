import { exitXR, openView, openXRHome, requestXR, selectXRTarget, setQuality, uiControl } from '../exploration-ui-helpers.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { exposeResidencePreparationReset, observeShaderPreparation } from './shader-support.mjs';
import { button, navigateMonitorWithEvidence, newPage, screenshotDirectory, timeout, url, xrStatus } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

test('PCVR rechecks Link without opening XR, then uses one tracked desktop session across travel', { timeout }, async () => {
  const page = await newPage();
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  try {
    await page.addInitScript(installSimulatedXR, { supported: false, profile: 'oculus-touch' });
    await page.goto(new URL('?vr=pc&world=coast&place=inlet&time=night', url).href);
    await openView(page, 'preferences.xr');
    const recheck = uiControl(page, 'xr.session.entry').and(button(page, 'VRの接続を再確認'));
    const startVR = uiControl(page, 'xr.session.entry').and(button(page, 'VRを開始'));
    const vrStatus = (await xrStatus(page));
    const canvas = page.locator('.coast-view');
    await canvas.evaluate(canvas => {
      const probe = window.pcvrMovement = { phase: 'admission', admission: [], frames: [], inputs: [], before: null, after: null };
      canvas.addEventListener('lumen-xr-frame-observation', event => {
        if (event.detail.phase !== 'after' || !['admission', 'movement'].includes(probe.phase)) return;
        const fixture = window.xrFixture, observedHand = fixture.ui?.handheld;
        const handCoherent = Boolean(observedHand && Number.isSafeInteger(observedHand.frameId)
          && observedHand.frameId === event.detail.frameId && observedHand.sessionEpoch === event.detail.sessionEpoch
          && observedHand.inputEpoch === event.detail.inputEpoch);
        const hand = handCoherent ? observedHand : null;
        const sources = fixture.session.inputSources.map(source => ({ side: source.handedness,
          axes: source.gamepad?.axes.slice(), neutral: source.gamepad?.axes.every(value => value === 0)
            && source.gamepad?.buttons.every(button => !button.pressed && button.value === 0),
          rayTracked: source.targetRaySpace?.tracked !== false, gripTracked: source.gripSpace?.tracked !== false }));
        const row = { observedAt: performance.now(), frameId: event.detail.frameId, fixtureFrames: fixture.frames,
          sessionEpoch: event.detail.sessionEpoch, inputEpoch: event.detail.inputEpoch, handCoherent, handSource: 'current fixture.ui update, never previous panel mainDraw', poseEpoch: hand?.poseEpoch ?? null,
          sceneInputReady: event.detail.sceneInputReady, menuOpen: event.detail.open,
          dialogOpen: Boolean(document.querySelector('dialog[open]')), rearming: hand?.rearming ?? null,
          menuHand: hand?.menuHand ?? null, sources,
          eyes: [0, 320].map(key => { const eye = fixture.eyePoses[key];
            return eye ? { x: eye.x, y: eye.y, z: eye.z, yaw: eye.yaw } : null; }),
          xrRafTimestamp: null, clockScope: 'observedAt is main-render completion wall time; actual XR callback timestamp/integration dt not exposed here' };
        const rows = probe.phase === 'admission' ? probe.admission : probe.frames;
        rows.push(row); if (rows.length > 64) rows.shift();
      });
    });
    await recheck.waitFor();
    assert.match(await vrStatus.innerText(), /Meta Horizon Link.*OpenXR/);
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await page.waitForFunction(() => window.xrFixture.desktopDraws > 0);
    const highSize = await canvas.evaluate(view => {
      window.pcViewerCanvas = view;
      return view.width;
    });
    await setQuality(page, 'light');
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.ok(await canvas.evaluate(view => view.width) < highSize);

    await openView(page, 'preferences.xr');
    await recheck.click();
    await page.waitForFunction(() => window.xrFixture.checks === 2);
    await recheck.waitFor();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
    await page.evaluate(() => { window.xrFixture.supported = true; });
    await openView(page, 'preferences.xr');
    await recheck.click();
    await openView(page, 'preferences.xr');
    await startVR.waitFor();
    assert.match(await vrStatus.innerText(), /Windows の Chrome でこのページの「VRを開始」/);
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0, 'rechecking never enters VR');

    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await startVR.click();
    await vrStatus.filter({ hasText: /VRを開始できませんでした.*Meta Horizon Link/ }).waitFor();
    await startVR.click();
    await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
    const entered = await page.evaluate(() => {
      const { activations, features, eyePoses, session } = window.xrFixture;
      const { width, height } = window.pcViewerCanvas;
      const { 0: left, 320: right } = eyePoses;
      return {
        activations, features, width, height, spacing: Math.hypot(left.x - right.x, left.z - right.z),
        profiles: session.inputSources.map(source => source.profiles[0]),
      };
    });
    assert.deepEqual(entered.activations, [true, true]);
    assert.deepEqual(entered.features, {
      mode: 'immersive-vr', requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'],
    });
    assert.deepEqual(entered.profiles, ['oculus-touch', 'oculus-touch']);
    assert.ok(Math.abs(entered.spacing - .064) < .002, 'both eyes use independent tracked positions');
    assert.deepEqual([entered.width, entered.height], [640, 480], 'the session provides the stereo target size');

    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const press = async (side, index) => {
      await change({ side, button: index, pressed: true });
      await change({ side, button: index, pressed: false });
    };
    await page.waitForFunction(() => {
      const rows = window.pcvrMovement.admission.slice(-2);
      return rows.length === 2 && rows[0].frameId !== rows[1].frameId && rows[0].sessionEpoch === rows[1].sessionEpoch
        && rows[0].inputEpoch === rows[1].inputEpoch && rows[0].poseEpoch === rows[1].poseEpoch
        && rows.every(row => row.handCoherent && row.sceneInputReady && !row.menuOpen
          && !row.dialogOpen && row.rearming === false && row.menuHand === 'left'
          && row.sources.length === 2 && row.sources.every(source => source.neutral && source.rayTracked && source.gripTracked));
    });
    const firstZ = await page.evaluate(() => {
      const fixture = window.xrFixture, probe = window.pcvrMovement, address = new URL(location.href);
      probe.before = { at: performance.now(), firstZ: fixture.eyePoses[0].z, admittedFrames: structuredClone(probe.admission.slice(-2)),
        route: { vr: address.searchParams.get('vr'), world: address.searchParams.get('world'), place: address.searchParams.get('place'), time: address.searchParams.get('time') } };
      probe.phase = 'movement';
      fixture.observeInput(row => { if (probe.phase === 'movement' && probe.inputs.length < 32) probe.inputs.push(row); });
      return probe.before.firstZ;
    });
    await change({ side: 'left', axes: [0, -1], frames: 8 });
    await change({ side: 'left', axes: [0, 0] });
    await page.evaluate(() => {
      const probe = window.pcvrMovement;
      probe.after = { at: performance.now(), z: window.xrFixture.eyePoses[0].z,
        deltaZ: window.xrFixture.eyePoses[0].z - probe.before.firstZ };
      probe.phase = 'completed-movement';
    });
    assert.ok(await page.evaluate(() => window.xrFixture.eyePoses[0].z) < firstZ - .1);
    await press('left', 5);
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    await selectXRTarget(page, 'ui.close');
    await page.waitForFunction(() => window.xrFixture.ui.handheld.sceneInputReady && !window.xrFixture.ui.open
      && window.xrFixture.ui.handheld.rearming === false);
    await press('left', 5);
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.overlook');
    await selectXRTarget(page, 'travel.overlook.main-deck');
    await page.waitForURL(address => address.searchParams.get('vr') === 'pc'
      && address.searchParams.get('world') === 'overlook' && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.eyePoses[0]?.y > 345);
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.equal(await canvas.evaluate(view => view === window.pcViewerCanvas), true);
    assert.deepEqual(await page.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 2, ends: 0, strayDraws: 0 });

    const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await startVR.waitFor();
    await page.waitForFunction(draws => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > draws, desktopDraws);
    assert.equal(new URL(page.url()).searchParams.get('vr'), 'pc');
    await navigateMonitorWithEvidence(page, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
    await page.waitForURL(address => address.searchParams.get('vr') === 'pc'
      && address.searchParams.get('world') === 'coast');
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'light');
    assert.equal(await canvas.evaluate(view => view === window.pcViewerCanvas), true);
    assert.deepEqual(errors, []);
  } finally {
    const observation = await page.evaluate(() => window.pcvrMovement ?? null).catch(() => null);
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-pcvr-movement.json'), JSON.stringify(observation));
    await page.close();
  }
});

test('PCVR reconnection retains residence shader preparation, retry, and session exit gates', { timeout }, async t => {
  const page = await newPage();
  try {
    await exposeResidencePreparationReset(t, page);
    await page.addInitScript(installSimulatedXR, { layerType: 'projection', supported: false, profile: 'oculus-touch' });
    await page.addInitScript(observeShaderPreparation, true);
    await page.goto(new URL('?vr=pc&world=residence&place=living-window&time=night', url).href);
    await openView(page, 'preferences.xr');
    await button(page, 'VRの接続を再確認').waitFor();
    assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await page.evaluate(() => { window.xrFixture.supported = true; });
    await button(page, 'VRの接続を再確認').click();
    await page.waitForFunction(() => window.shaderPreparation.polls > 0);
    await openView(page, 'preferences.xr');
    assert.equal(await uiControl(page, 'xr.session.entry').isDisabled(), true);
    assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);

    await page.evaluate(() => { window.shaderPreparation.throwCompletion = true; });
    await button(page, '描画準備をやり直す').waitFor();
    assert.match(await (await xrStatus(page)).innerText(), /描画を準備できませんでした/);
    await page.evaluate(() => {
      window.shaderPreparation.throwCompletion = false;
      window.shaderPreparation.allow = true;
      window.xrFixture.denyNext = true;
    });
    await button(page, '描画準備をやり直す').click();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0,
      'Reconnection and preparation retry must not start XR');
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: /VRを開始できませんでした.*Meta Horizon Link/ }).waitFor();
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.xrDraws > 0);
    assert.equal(await page.evaluate(() => window.xrFixture.layer.fixedFoveation), 0);
    await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
    });
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    assert.equal(await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled), true,
      'Shader preparation cannot block an active session from ending');
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await page.waitForFunction(() => window.xrFixture.ends === 1);
    await openView(page, 'preferences.xr');
    assert.equal(await uiControl(page, 'xr.session.entry').isDisabled(), true);
    assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
    assert.deepEqual(await page.evaluate(() => window.xrFixture.activations), [true, true]);
  } finally {
    await page.close();
  }
});
