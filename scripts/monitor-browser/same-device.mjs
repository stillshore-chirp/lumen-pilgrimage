import { openView, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { browser, button, screenshotDirectory, timeout, url, videoSelector, viewport } from './support.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

test('same-device sharing hands off one code without bypassing the chooser or sender approval', { timeout }, async () => {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(installSyntheticCapture);
  await context.addInitScript(observePeers);
  const viewer = await context.newPage();
  try {
    await viewer.goto(url.href);
    await openView(viewer, 'watch.source');
    const popup = viewer.waitForEvent('popup');
    await uiControl(workspace(viewer), 'monitor.connect.local').click();
    const sender = await popup;
    await sender.locator('[data-share-button]').waitFor();
    assert.equal(await sender.evaluate(() => window.opener), null);
    assert.equal(await sender.evaluate(() => window.captureFixture.streams.length), 0);
    assert.equal(await uiControl(workspace(viewer), 'monitor.connect.code').inputValue(), '');
    await button(sender, '共有する画面を選ぶ').click();
    await sender.locator('[data-monitor-verification]').filter({ hasText: /^\d{6}$/ }).waitFor();
    const number = await sender.locator('[data-monitor-verification]').textContent();
    assert.equal(await viewer.evaluate(value => document.querySelector('[data-ui-control="monitor.connection.verification"]')?.textContent === value, number), true);
    assert.equal(await uiControl(workspace(viewer), 'monitor.connect.code').count(), 0, 'The submitted code field is removed from the approval task');
    assert.equal(await sender.evaluate(() => window.captureFixture.activeGesture), true);
    assert.equal(await sender.evaluate(() => window.monitorPeers.length), 0);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.length), 0);
    assert.equal(await viewer.locator(videoSelector).evaluate(video => video.srcObject), null);
    assert.equal(new URL(sender.url()).search, '?monitor=sender');
    assert.equal(new URL(viewer.url()).searchParams.has('code'), false);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')), true);
    if (screenshotDirectory) {
      for (const size of [{ width: 375, height: 812 }, { width: 1440, height: 900 }]) {
        await sender.setViewportSize(size);
        await viewer.setViewportSize(size);
        for (const [name, page] of [['sender', sender], ['viewer', viewer]]) {
          assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'monitor controls must not create horizontal page overflow');
          await page.screenshot({ path: join(screenshotDirectory, `monitor-${name}-${size.width}.png`) });
        }
      }
    }
  } finally {
    await context.close();
  }
});
