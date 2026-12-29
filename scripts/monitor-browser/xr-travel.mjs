import { observeAudio } from './audio-observation.mjs';
import { CINEMA_DESTINATIONS, cinemaGroundHeight } from '../../src/coast/world/cinema/cinemaLayout.ts';
import { exitXR, openView, openXRHome, requestXR, selectXRTarget, setQuality, toggleSound, uiControl } from '../exploration-ui-helpers.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { newPage, observeMonitorColdStart, screenshotDirectory, timeout, url, videoSelector, viewport, waitForMonitorColdStart, xrStatus } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

test('Quest exploration enters without a monitor and keeps one stereo XR session through controller travel', { timeout }, async () => {
  const page = await newPage();
  page.setDefaultTimeout(25_000);
  const errors = [];
  page.on('pageerror', () => errors.push('page'));
  try {
    await page.addInitScript(installSimulatedXR);
    await page.addInitScript(observeAudio);
    await page.goto(new URL('?world=coast&place=inlet&time=night', url).href);
    await toggleSound(page, 'environment', { close: false, from: false });
    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: 'VRを開始できませんでした' }).waitFor();
    assert.equal(await page.locator(videoSelector).count(), 0);
    await requestXR(page);
    await page.waitForFunction(() => Boolean(window.xrFixture.eyePoses[320]) && window.xrFixture.frames > 4);
    const support = await page.evaluate(() => ({
      activation: window.xrFixture.activations, features: window.xrFixture.features,
    }));
    assert.deepEqual(support.activation, [true, true], 'entry and retry use the live page gesture');
    assert.deepEqual(support.features, {
      mode: 'immersive-vr', requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking'],
    });

    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const pose = () => page.evaluate(() => {
      const { eyePoses } = window.xrFixture;
      return {
        x: (eyePoses[0].x + eyePoses[320].x) / 2,
        y: (eyePoses[0].y + eyePoses[320].y) / 2,
        z: (eyePoses[0].z + eyePoses[320].z) / 2,
        yaw: eyePoses[0].yaw,
        eyeSpacing: Math.hypot(eyePoses[0].x - eyePoses[320].x, eyePoses[0].z - eyePoses[320].z),
      };
    });
    const clickController = async (side, index) => {
      await change({ side, button: index, pressed: true });
      await change({ side, button: index, pressed: false });
    };
    const choose = async () => { await change({ select: true }); };

    const initial = await pose();
    assert.ok(Math.abs(initial.eyeSpacing - .064) < .002, 'both eye cameras render with distinct positions');
    assert.ok(Math.abs(initial.x + 12) < .02 && Math.abs(initial.z - 79) < .02);
    await change({ head: { yaw: Math.PI / 2 } });
    const turned = await pose();
    assert.ok(Math.abs(turned.yaw - initial.yaw - Math.PI / 2) < .002);
    await page.waitForFunction(({ x, y, z, yaw }) => {
      const listener = window.monitorSound.listener();
      return listener && Math.hypot(listener[0] - x, listener[1] - y, listener[2] - z) < .02
        && Math.abs(listener[3] + Math.sin(yaw)) < .002 && Math.abs(listener[5] + Math.cos(yaw)) < .002;
    }, turned);
    await page.evaluate(() => { window.xrFixture.session.inputSources[0].gamepad.axes[3] = -1; });
    await page.waitForFunction(x => (window.xrFixture.eyePoses[0].x + window.xrFixture.eyePoses[320].x) / 2 < x - .25, turned.x);
    await change({ side: 'left', axes: [0, 0] });
    const moved = await pose();
    assert.ok(Math.abs(moved.z - turned.z) < .08, 'left-stick forward follows the headset yaw');

    await change({ head: { x: .21, z: .19 } });
    const offset = await pose();
    await change({ side: 'right', axes: [1, 0], frames: 8 });
    const snapped = await pose();
    assert.ok(Math.abs(snapped.yaw - offset.yaw + Math.PI / 6) < .002, 'holding a stick gives a single 30 degree snap');
    assert.ok(Math.hypot(snapped.x - offset.x, snapped.z - offset.z) < .02, 'snap pivots about the tracked head');
    await change({ side: 'right', axes: [0, 0] });
    await clickController('left', 5);
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '自由飛行');
    await change({ side: 'right', button: 4, pressed: true, frames: 4 });
    const airborne = await pose();
    assert.ok(airborne.y > snapped.y + .05, 'A ascends through the shared flight path');
    await change({ side: 'right', button: 4, pressed: false });
    await clickController('left', 5);

    await clickController('left', 4);
    await page.waitForFunction(() => window.xrFixture.ui?.open && window.xrFixture.ui.viewId === 'home');
    await prepareSimulatedXRMenu(page);
    const atMenu = await pose();
    await change({ side: 'left', axes: [0, -1], frames: 5 });
    const modalPose = await pose();
    assert.ok(Math.hypot(modalPose.x - atMenu.x, modalPose.z - atMenu.z) < .02, 'menu pauses locomotion');
    await change({ side: 'left', axes: [0, 0] });
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.residence');
    await selectXRTarget(page, 'travel.residence.primary-bedroom');
    await page.waitForURL(address => address.searchParams.get('place') === 'primary-bedroom'
      && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を開ける'));
    const bedroom = await pose();
    await change({ head: { x: -.17 } });
    const leaning = await pose();
    assert.ok(Math.abs(leaning.x - bedroom.x - .38) < .015, 'physical head lean still moves the rendered viewpoint');
    await change({ side: 'left', axes: [0, -1], frames: 14 });
    const againstDoor = await pose();
    assert.ok(againstDoor.x <= leaning.x + .03, 'stick movement cannot push a leaning viewer into the closed door');
    await change({ side: 'left', axes: [0, 1] });
    await page.waitForFunction(x => (window.xrFixture.eyePoses[0].x + window.xrFixture.eyePoses[320].x) / 2 < x - .16, leaning.x);
    await change({ side: 'left', axes: [0, 0] });
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を開ける'));

    await choose();
    await page.waitForFunction(() => window.xrFixture.hint?.includes('バルコニーの引戸を閉める'));

    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.cinema');
    await selectXRTarget(page, 'travel.cinema.center');
    await page.waitForURL(address => address.searchParams.get('world') === 'cinema'
      && address.searchParams.get('place') === 'center' && address.searchParams.get('time') === 'night');
    const seat = CINEMA_DESTINATIONS[0];
    await page.waitForFunction(({ z, y }) => {
      const eye = window.xrFixture.eyePoses[0];
      return eye && Math.abs(eye.z - z) < .04 && Math.abs(eye.y - y) < .02;
    }, { z: seat.z, y: cinemaGroundHeight(seat.x, seat.z) + seat.seatedEyeHeight });
    assert.equal(await page.locator('[data-ui-movement]').textContent(), '座位');

    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    await selectXRTarget(page, 'nav.travel');
    await selectXRTarget(page, 'nav.travel.world.overlook');
    await selectXRTarget(page, 'travel.overlook.main-deck');
    await page.waitForURL(address => address.searchParams.get('world') === 'overlook'
      && address.searchParams.get('place') === 'main-deck' && address.searchParams.get('time') === 'night');
    await page.waitForFunction(() => window.xrFixture.eyePoses[0]?.y > 345);
    assert.equal(await page.locator(videoSelector).count(), 0, 'travel did not require a monitor instance');
    assert.deepEqual(await page.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 2, ends: 0, strayDraws: 0 });

    const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await uiControl(page, 'xr.session.entry').waitFor();
    await page.waitForFunction(draws => window.xrFixture.desktopDraws > draws && window.xrFixture.ends === 1, desktopDraws);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});

test('XR quality adjusts both layer types and survives travel and desktop return', { timeout }, async t => {
  const startupEvidence = [], entryEvidence = [];
  for (const layer of ['projection', 'base']) {
    const page = await newPage(t);
    let pageErrors = 0;
    page.on('pageerror', () => { pageErrors++; });
    const readEntry = async phase => {
      const state = await page.evaluate(() => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]'), fixture = window.xrFixture;
        const labels = { 'VRを開始': 'start', 'VRを終了': 'exit', 'VRの描画を準備中': 'preparing',
          '描画準備をやり直す': 'preparation-retry', 'VRの接続を再確認': 'support-recheck' };
        const status = entry ? labels[entry.textContent.trim()] ?? 'other' : 'absent';
        return { status, disabled: entry?.disabled ?? null, busy: entry?.getAttribute('aria-busy') === 'true',
          requests: fixture?.requests ?? null, ends: fixture?.ends ?? null, frames: fixture?.frames ?? null,
          xrDraws: fixture?.xrDraws ?? null, hasExpectedEyePose: Boolean(fixture?.eyePoses[320]),
          sessionActive: Boolean(fixture?.session && !fixture.session.ended),
          contextLost: document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null };
      });
      const row = { layer, phase, ...state, pageErrors }; entryEvidence.push(row);
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-xr-quality-entry.json'), JSON.stringify(entryEvidence));
      return row;
    };
    try {
      await page.addInitScript(installSimulatedXR, layer);
      await page.addInitScript(observeMonitorColdStart);
      await page.goto(new URL('?world=residence&place=living-theater&time=night', url).href);
      // Cold shader first-use can occupy the first two desktop frames on the unchanged baseline.
      // Observe those actual frames as a separate bounded preparation phase; UI actions retain12s.
      const startup = await waitForMonitorColdStart(page, 'XR_COLD_START_PREPARATION_FAILED');
      startupEvidence.push({ layer, phase: 'cold-start-preparation', boundMs: 60_000, actionTimeoutMs: 12_000, ...startup, pageErrors });
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-xr-quality-startup.json'), JSON.stringify(startupEvidence));
      assert.equal(pageErrors, 0, 'cold preparation has no page errors');
      const shell = await openView(page, 'preferences.xr');
      try {
        await page.waitForFunction(() => {
          const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled;
        });
        const before = await readEntry('before-entry');
        assert.equal(before.sessionActive, false); assert.equal(before.contextLost, false);
        if (before.status === 'preparation-retry') {
          // The explicit shader-preparation reset is not a session request or a failed-session retry.
          await uiControl(shell, 'xr.session.entry').click();
          await page.waitForFunction(requests => {
            const fixture = window.xrFixture, entry = document.querySelector('[data-ui-control="xr.session.entry"]');
            return fixture.requests !== requests || fixture.session && !fixture.session.ended
              || entry && !entry.disabled && entry.textContent.trim() === 'VRを開始';
          }, before.requests);
          const prepared = await readEntry('after-preparation-reset');
          assert.equal(prepared.requests, before.requests, 'preparation reset cannot request or retry a session');
          assert.equal(prepared.sessionActive, false); assert.equal(prepared.status, 'start');
        } else assert.equal(before.status, 'start', 'a normal entry must expose the actual start action');
        assert.equal(before.requests, 0, 'this fresh page has not requested an XR session');
        await uiControl(shell, 'xr.session.entry').click();
        await readEntry('after-start-click');
        await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.xrDraws > 0);
        const presenting = await readEntry('presenting');
        assert.equal(presenting.requests, before.requests + 1, 'one trusted start makes exactly one session request');
        assert.equal(presenting.sessionActive, true);
      } catch (error) {
        await readEntry('entry-failed').catch(() => {});
        throw error;
      }
      const foveation = () => page.evaluate(() => ({
        value: window.xrFixture.layer.fixedFoveation, scale: window.xrFixture.scaleFactor,
      }));
      assert.deepEqual(await foveation(), { value: 0, scale: 1 }, layer);
      await prepareSimulatedXRMenu(page);
      await openXRHome(page);
      await selectXRTarget(page, 'nav.preferences');
      await selectXRTarget(page, 'settings.quality');
      await page.waitForFunction(() => window.xrFixture.ui.targets.some(target => target.id === 'settings.quality:light' && target.selected));
      await selectXRTarget(page, 'settings.quality:high');
      await page.waitForFunction(() => window.xrFixture.ui.targets.some(target => target.id === 'settings.quality:high' && target.selected));
      await page.waitForFunction(() => document.querySelector('.coast-ui')?.dataset.uiAppliedQuality === 'high'
        && !document.querySelector('.coast-ui')?.dataset.uiPendingQuality);
      assert.deepEqual(await foveation(), { value: 0, scale: 1 }, layer);
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      if (layer === 'projection') {
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        await selectXRTarget(page, 'nav.travel');
        await selectXRTarget(page, 'nav.travel.world.coast');
        await selectXRTarget(page, 'travel.coast.inlet');
        await page.waitForURL(address => address.searchParams.get('world') === 'coast');
        assert.deepEqual(await foveation(), { value: 0, scale: 1 }, 'travel preserves the projection layer quality');
        assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
        assert.equal(await page.evaluate(() => window.xrFixture.requests), 1, 'travel continues the current session');
      }
      const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
      await page.waitForFunction(draws => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > draws, desktopDraws);
      await page.waitForFunction(width => document.querySelector('canvas.coast-view').width === width, viewport.width);
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await setQuality(page, 'light');
      await page.waitForFunction(width => document.querySelector('canvas.coast-view').width === width, Math.floor(viewport.width * .8));
      assert.equal(await page.evaluate(() => window.monitorColdStartPreparation.contextLost), false);
      assert.equal(pageErrors, 0, 'quality, travel and desktop return have no page errors');
    } finally {
      await page.close();
    }
  }
});
