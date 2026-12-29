import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openPurpose, openView, requireView, uiControl } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { button, newPage, timeout, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('a transient signaling poll failure leaves one established WebRTC session running', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const pollPath = '**/api/virtual-monitor/poll';
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    const video = viewer.locator(videoSelector);
    const beforePoll = await video.evaluate(element => {
      window.originalMonitorStream = element.srcObject;
      return element.getVideoPlaybackQuality().totalVideoFrames;
    });

    const isPoll = message => message.url().endsWith('/virtual-monitor/poll');
    const pollRecovered = (page, interrupted) => interrupted.then(() =>
      page.waitForResponse(response => isPoll(response) && response.ok(), { timeout: 25_000 }));

    const viewerRecovered = pollRecovered(viewer, viewer.waitForEvent('requestfailed', isPoll));
    const senderRecovered = pollRecovered(sender,
      sender.waitForResponse(response => isPoll(response) && response.status() === 503));
    await Promise.all([
      viewer.route(pollPath, route => route.abort('failed'), { times: 1 }),
      sender.route(pollPath, route => route.fulfill({ status: 503 }), { times: 1 }),
    ]);
    await Promise.all([viewerRecovered, senderRecovered]);
    assert.equal(await video.evaluate(element => element.srcObject === window.originalMonitorStream
      && element.srcObject.getTracks().every(track => track.readyState === 'live')), true);
    assert.ok(await sender.evaluate(() => window.captureFixture.streams.length === 1
      && window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'live')));
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.ok(await video.evaluate((element, before) =>
      element.getVideoPlaybackQuality().totalVideoFrames > before, beforePoll));
    await viewer.waitForFunction(() => window.monitorSound.read().some(
      context => context.hasStream && context.state === 'running' && context.peak > .001));

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['closed', 'connected']);
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['closed', 'connected']);
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[1].getTracks().every(track => track.readyState === 'ended'));
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('audio routing recovers from a lost acknowledgment and keeps screen sharing stoppable', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const audioPath = '**/api/virtual-monitor/audio';
  const applied = Promise.withResolvers();
  const loseResponse = Promise.withResolvers();
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();

    const video = viewer.locator(videoSelector);
    const before = await video.evaluate(element => {
      window.originalMonitorStream = element.srcObject;
      return element.getVideoPlaybackQuality().totalVideoFrames;
    });
    const output = sender.getByRole('combobox', { name: '共有する音声' });
    const pending = sender.getByRole('status').filter({ hasText: '音声の設定を視聴先に反映中です。' });
    const viewerPCOnly = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有元のみ' });

    await sender.route(audioPath, async route => {
      applied.resolve((await route.fetch()).ok());
      await loseResponse.promise;
      await route.abort('failed');
    }, { times: 1 });
    await output.selectOption('pc');
    assert.equal(await applied.promise, true, 'the server accepted PC-only before its response was lost');
    await pending.waitFor();
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled), false);
    await viewerPCOnly.waitFor();
    await output.selectOption('both');
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled), true);

    loseResponse.resolve();
    await pending.waitFor({ state: 'hidden' });
    await viewerPCOnly.waitFor({ state: 'hidden' });
    assert.deepEqual(await sender.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.ok(await video.evaluate((element, before) => element.srcObject === window.originalMonitorStream
      && element.srcObject.getTracks().every(track => track.readyState === 'live')
      && element.getVideoPlaybackQuality().totalVideoFrames > before, before));
    await viewer.waitForFunction(() => window.monitorSound.read().some(
      context => context.hasStream && context.state === 'running' && context.peak > .001));

    await sender.route(audioPath, route => route.fulfill({ status: 503 }));
    const rejected = sender.waitForResponse(response => response.url().endsWith('/virtual-monitor/audio')
      && response.status() === 503);
    await output.selectOption('pc');
    await rejected;
    await pending.waitFor();
    await button(sender, '共有を停止').click();
    await pending.waitFor({ state: 'hidden' });
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended'));
  } finally {
    loseResponse.resolve();
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});
