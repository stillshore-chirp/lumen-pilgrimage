import { closeWorkspace, openPurpose, openView, requireView, resumeExploration, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { button, newPage, screenPixels, timeout, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('picker denial, rejected pairing, video-only restart and viewer disconnect release capture', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { window.captureFixture.mode = 'denied'; });
    await button(sender, '共有する画面を選ぶ').click();
    const senderStatus = sender.locator('[data-monitor-sender]').getByRole('status');
    await senderStatus.filter({ hasText: /キャンセル|許可されません/ }).waitFor();
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);

    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await sender.evaluate(() => { window.captureFixture.mode = 'audio-video'; });
    await requestPairing(sender, viewer);
    await button(sender, '接続を拒否して終了').click();
    await openView(viewer, 'watch.source');
    const viewerStatus = viewer.locator('[data-ui-status]');
    await viewerStatus.filter({ hasText: /拒否|終了|切断/ }).waitFor();
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.length), 0);

    await sender.evaluate(() => { window.captureFixture.mode = 'video-only'; });
    await requestPairing(sender, viewer);
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /映像のみ共有中/ }).waitFor();
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const portrait = await screenPixels(viewer);
    assert.ok(portrait.count > 1_000 && Math.abs(portrait.width / portrait.height - 9 / 16) < 0.1,
      'portrait video fits the monitor without stretching');
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[1].getTracks().every(track => track.readyState === 'ended'));
    assert.ok(await viewer.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    assert.ok(await sender.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('leaving the sender while capture is pending releases late tracks', { timeout }, async () => {
  const sender = await newPage();
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { window.captureFixture.mode = 'held'; });
    await button(sender, '共有する画面を選ぶ').click();
    await sender.waitForFunction(() => typeof window.captureFixture.resolveCapture === 'function');
    await sender.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide'));
      window.captureFixture.resolveCapture();
    });
    await sender.waitForFunction(() =>
      window.captureFixture.streams[0].getVideoTracks()[0].readyState === 'ended');
    await button(sender, '共有する画面を選ぶ').waitFor();
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
  } finally {
    await sender.context().close();
  }
});

test('switching from a locally suppressed tab to PC only stops sending and reports pending playback', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
    ]);
    await Promise.all([sender.goto(new URL('?monitor=sender', url).href), viewer.goto(url.href)]);
    await sender.evaluate(() => { window.captureFixture.mode = 'tab-audio-video'; });
    const output = sender.getByRole('combobox', { name: '共有する音声' });
    await output.selectOption('viewer');
    await closeWorkspace(viewer);
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await output.selectOption('pc');
    await sender.waitForFunction(() => !window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    const expectedDetail = '共有先への音声送信は停止中です。元のタブの音も抑止されています。配信画面で音声付きの共有対象を選び直してください。';
    const audioStatus = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]');
    await audioStatus.filter({ hasText: expectedDetail }).waitFor();
    assert.equal(await audioStatus.textContent(), expectedDetail);
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false', 'source routing cannot change the initial OFF intent');
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await viewer.locator('[data-ui-recovery="monitor.audio.toggle"]').isVisible(), false,
      'the receiver cannot repair a suppressed source by retrying local playback');
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /PC側の再生を戻すには/ }).waitFor();
    await waitForVideo(viewer, 1);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('a browser without screen capture presents an unsupported state', { timeout }, async () => {
  const sender = await newPage();
  try {
    await sender.addInitScript(() => {
      Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined });
    });
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.locator('[data-monitor-sender]').getByRole('status').filter({ hasText: /利用できません|対応していません/ }).waitFor();
    assert.equal(await button(sender, '共有する画面を選ぶ').isDisabled(), true);
    await sender.waitForFunction(() => !document.querySelector('[data-monitor-pair-code]')?.textContent);
  } finally {
    await sender.context().close();
  }
});

test('a secure browser without immersive support labels VR as unavailable and keeps desktop controls', { timeout }, async () => {
  const page = await newPage();
  try {
    await page.addInitScript(() => {
      const xr = new EventTarget();
      xr.isSessionSupported = async () => false;
      Object.defineProperty(navigator, 'xr', { value: xr });
    });
    await page.goto(url.href);
    await openView(page, 'preferences.xr');
    const vr = uiControl(page, 'xr.session.entry');
    await vr.waitFor();
    assert.equal(await vr.isDisabled(), true);
    assert.equal(await vr.textContent(), 'VRを開始');
    assert.match(await workspace(page).locator('[data-ui-reason="xr.session.entry"]').textContent(), /没入型VRを利用できません/);
    await closeWorkspace(page);
    await resumeExploration(page);
    await page.waitForFunction(() => document.pointerLockElement?.classList.contains('coast-view'));
  } finally {
    await page.close();
  }
});
