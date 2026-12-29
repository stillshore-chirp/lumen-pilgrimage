import { exitXR, openView, openXRHome, requestXR, selectXRTarget, setQuality, uiControl } from '../exploration-ui-helpers.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { exposeResidencePreparationReset, observeShaderPreparation } from './shader-support.mjs';
import { button, newPage, timeout, url, xrStatus } from './support.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('the residence prepares the first interior view before starting projection XR by day and night', { timeout }, async () => {
  for (const time of ['day', 'night']) {
    const page = await newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
      await page.addInitScript(installSimulatedXR, 'projection');
      await page.addInitScript(observeShaderPreparation, true);
      // Observe the initial controlled gate as soon as the document is available,
      // without holding it closed while unrelated load-event resources finish.
      await page.goto(new URL(`?world=residence&place=living-window&time=${time}`, url).href, { waitUntil: 'commit' });
      await page.locator('[data-ui-entry]').waitFor({ state: 'visible', timeout: 25_000 });
      await openView(page, 'preferences.xr');
      const entry = uiControl(page, 'xr.session.entry');
      const waitForReadyEntry = () => page.waitForFunction(({ startLabel, retryLabel }) => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_INITIAL_PREPARATION_RETRY_REQUIRED');
        return entry?.getClientRects().length > 0 && getComputedStyle(entry).visibility === 'visible'
          && !entry.disabled && entry.getAttribute('aria-busy') === 'false' && entry.textContent.trim() === startLabel;
      }, { startLabel: 'VR\u3092\u958b\u59cb', retryLabel: '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059' }, { timeout: 25_000 });
      await page.waitForFunction(retryLabel => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_INITIAL_PREPARATION_RETRY_REQUIRED');
        return window.shaderPreparation.polls > 0;
      }, '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059', { timeout: 25_000 });
      assert.equal(await entry.isDisabled(), true);
      assert.equal(await (await xrStatus(page)).innerText(), 'VRの描画を準備しています。');
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
      await setQuality(page, 'high');
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await openView(page, 'preferences.xr');
      assert.equal(await entry.isDisabled(), true, 'Quality changes preserve the preparation gate');

      await page.evaluate(() => { window.shaderPreparation.allow = true; });
      await waitForReadyEntry();
      await entry.click();
      await page.waitForFunction(() => window.xrFixture.eyePoses[320] && window.xrFixture.frames >= 5);
      const result = await page.evaluate(async () => {
        const probe = window.shaderPreparation;
        const { links, firstUses } = probe;
        const fixture = window.xrFixture;
        const before = fixture.eyePoses[0].yaw;
        await fixture.mutate({ head: { yaw: Math.PI }, frames: 5 });
        const after = fixture.eyePoses[0].yaw;
        return { links: probe.links - links, firstUses: probe.firstUses - firstUses,
          turned: Math.cos(before - after) < -.99, activation: fixture.activations };
      });
      assert.deepEqual(result, { links: 0, firstUses: 0, turned: true, activation: [true] }, time);

      if (time === 'night') {
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        await selectXRTarget(page, 'nav.travel');
        await selectXRTarget(page, 'nav.travel.world.coast');
        await selectXRTarget(page, 'travel.coast.inlet');
        await page.waitForURL(address => address.searchParams.get('world') === 'coast');
        await prepareSimulatedXRMenu(page);
        await openXRHome(page);
        assert.equal(await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled), true);
        assert.deepEqual(await page.evaluate(() => [window.xrFixture.requests, window.xrFixture.ends]), [1, 0]);
      }

      const desktopDraws = await page.evaluate(() => window.xrFixture.desktopDraws);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
      await page.waitForFunction(draws => window.xrFixture.desktopDraws > draws && window.xrFixture.ends === 1, desktopDraws);
      await openView(page, 'preferences.xr');
      const expectedWorld = time === 'night' ? 'coast' : 'residence';
      assert.equal(new URL(page.url()).searchParams.get('world'), expectedWorld, time);
      await page.waitForFunction(({ expectedWorld, expectedLabel, retryLabel }) => {
        const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
        if (entry?.textContent.trim() === retryLabel) throw new Error('XR_REENTRY_PREPARATION_RETRY_REQUIRED');
        return new URL(location.href).searchParams.get('world') === expectedWorld && window.xrFixture.ends === 1
          && entry?.getClientRects().length > 0 && getComputedStyle(entry).visibility === 'visible'
          && !entry.disabled && entry.getAttribute('aria-busy') === 'false' && entry.textContent.trim() === expectedLabel;
      }, { expectedWorld, expectedLabel: 'VR\u3092\u958b\u59cb',
        retryLabel: '\u63cf\u753b\u6e96\u5099\u3092\u3084\u308a\u76f4\u3059' }, { timeout: 25_000 });
      assert.equal(await entry.isEnabled(), true);
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

test('the residence prepares the first projection XR turn without parallel shader compilation support', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR, 'projection');
    await page.addInitScript(observeShaderPreparation, false);
    await page.goto(new URL('?world=residence&place=living-window&time=night', url).href);
    await openView(page, 'preferences.xr');
      const entry = uiControl(page, 'xr.session.entry');
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
    // The fallback may finish before the visitor opens this task; click waits for its real preparation gate.
    await entry.click();
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    const result = await page.evaluate(async () => {
      const probe = window.shaderPreparation;
      const { links, firstUses } = probe;
      const fixture = window.xrFixture;
      const before = fixture.eyePoses[0].yaw;
      await fixture.mutate({ head: { yaw: Math.PI }, frames: 5 });
      return {
        polls: probe.polls, links: probe.links - links, firstUses: probe.firstUses - firstUses,
        turned: Math.cos(before - fixture.eyePoses[0].yaw) < -.99, activation: fixture.activations,
      };
    });
    assert.deepEqual(result, { polls: 0, links: 0, firstUses: 0, turned: true, activation: [true] });
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await openView(page, 'preferences.xr');
    await uiControl(page, 'xr.session.entry').waitFor();
  } finally {
    await page.close();
  }
});

test('residence shader timeout and completion errors require preparation retry before a fresh XR start', { timeout }, async () => {
  for (const failure of ['timeout', 'exception']) {
    const page = await newPage();
    try {
      await page.addInitScript(installSimulatedXR, 'projection');
      await page.addInitScript({ content: `(${observeShaderPreparation.toString()})(true);
        window.shaderPreparation.throwCompletion = ${failure === 'exception'};` });
      await page.goto(new URL('?world=residence&place=living-window&time=night', url).href);
      await openView(page, 'preferences.xr');
      await button(page, '描画準備をやり直す').waitFor();
      assert.match(await (await xrStatus(page)).innerText(), /描画を準備できませんでした/);
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0);
      await setQuality(page, 'high');
      assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
      await openView(page, 'preferences.xr');
      assert.equal(await button(page, '描画準備をやり直す').isEnabled(), true,
        'Quality remains usable without clearing the failed preparation state');
      await page.evaluate(() => {
        window.shaderPreparation.allow = true;
        window.shaderPreparation.throwCompletion = false;
      });
      await button(page, '描画準備をやり直す').click();
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 0,
        'Preparation retry must not request a session during the same click');
      await requestXR(page);
      await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
      assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
      await prepareSimulatedXRMenu(page);
      await exitXR(page);
    } finally {
      await page.close();
    }
  }
});

test('residence preparation gates a denied XR retry while preserving the active session exit', { timeout }, async t => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR, 'projection');
    await page.addInitScript({ content: `(${observeShaderPreparation.toString()})(true);
      window.shaderPreparation.allow = true;` });
    await exposeResidencePreparationReset(t, page);
    await page.goto(new URL('?world=residence&place=living-window&time=day', url).href);
    await page.evaluate(() => { window.xrFixture.denyNext = true; });
    await requestXR(page);
    await (await xrStatus(page)).filter({ hasText: /機器の接続と許可/ }).waitFor();
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);

    const waiting = await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
      const entry = document.querySelector('[data-ui-control="xr.session.entry"]');
      return { disabled: entry.disabled, label: entry.textContent,
        status: entry.closest('.exploration-control').querySelector('[role="status"][aria-live="polite"]').innerText };
    });
    assert.deepEqual(waiting, { disabled: true, label: 'VRの描画を準備中', status: 'VRの描画を準備しています。' });
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 1);
    await page.evaluate(() => { window.shaderPreparation.allow = true; });
    await page.waitForFunction(() => !document.querySelector('[data-ui-control="xr.session.entry"]').disabled);
    assert.match(await (await xrStatus(page)).innerText(), /機器の接続と許可/,
      'The session-start failure remains distinct from preparation failure');
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);

    await page.evaluate(() => {
      window.shaderPreparation.allow = false;
      window.resetResidenceShaderPreparation();
    });
    await prepareSimulatedXRMenu(page);
    await openXRHome(page);
    const active = await page.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'ui.exit')?.enabled);
    assert.equal(active, true, 'Shader preparation keeps the actual immersive Exit action available');
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await page.waitForFunction(() => window.xrFixture.ends === 1);
    assert.equal(await page.evaluate(() => window.xrFixture.requests), 2);
  } finally {
    await page.close();
  }
});

test('a diagonal stick input cannot push a leaning Quest viewer into a closed balcony door', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(installSimulatedXR);
    await page.goto(new URL('?world=residence&place=primary-bedroom&time=night', url).href);
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    const change = input => page.evaluate(value => window.xrFixture.mutate(value), input);
    const pose = () => page.evaluate(() => {
      const { eyePoses } = window.xrFixture;
      return [(eyePoses[0].x + eyePoses[320].x) / 2, (eyePoses[0].z + eyePoses[320].z) / 2];
    });
    const [x, z] = await pose();
    await change({ head: { x: .45, z: -.45 } });
    const [leanX, leanZ] = await pose();
    assert.ok(Math.abs(leanX - x - .45) < .015 && Math.abs(leanZ - z - .45) < .015,
      'the tracked view follows the diagonal lean at the closed door');
    await change({ side: 'left', axes: [-.8, -.6], frames: 14 });
    const [pushedX] = await pose();
    assert.ok(pushedX <= leanX + .03, 'sliding along a wall cannot cancel an inward component');
    await change({ side: 'left', axes: [0, 1] });
    await page.waitForFunction(lean => {
      const { eyePoses } = window.xrFixture;
      return (eyePoses[0].x + eyePoses[320].x) / 2 < lean - .15;
    }, leanX);
    await change({ side: 'left', axes: [0, 0] });
  } finally {
    await page.close();
  }
});
