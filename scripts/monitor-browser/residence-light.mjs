import { observeApp } from '../app-observation.mjs';
import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openRemoteDevice, openView, requireView, selectNativeChoiceByKeyboard, setQuality, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { button, newPage, screenPixels, timeout, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';

test('residence lighting, display and page state changes preserve the monitor connection', { timeout }, async t => {
  const sender = await newPage();
  const viewer = await newPage();
  viewer.setDefaultTimeout(25_000);
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    // Set the visitor's position only. The wall switch is operated by the real scene controls.
    await observeApp(t, viewer, 'window.relocateMonitorViewer??=(pose=>this.controls.relocate(pose)),');
    await viewer.goto(new URL('?world=residence&place=living-theater&time=night', url).href);
    const panel = workspace(viewer);
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(selector => {
      const video = document.querySelector(selector);
      const [peer] = window.monitorPeers;
      const stream = video.srcObject;
      window.sharedMonitor = { video, peer, stream, tracks: stream.getTracks() };
    }, videoSelector);
    await sender.evaluate(() => {
      const [peer] = window.monitorPeers;
      const [stream] = window.captureFixture.streams;
      window.sharedMonitor = { peer, stream, tracks: stream.getTracks() };
    });
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();

    async function assertPlaybackSince(frames) {
      await viewer.waitForFunction(before =>
        window.sharedMonitor.video.getVideoPlaybackQuality().totalVideoFrames > before + 1, frames);
      assert.equal(await viewer.evaluate(selector => {
        const { peer, stream, video, tracks } = window.sharedMonitor;
        return window.monitorPeers.length === 1 && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && document.querySelector(selector) === video && video.srcObject === stream
          && tracks.length === stream.getTracks().length
          && stream.getTracks().every(track => tracks.includes(track) && track.readyState === 'live');
      }, videoSelector), true, 'viewer retains the original peer, element, stream and tracks');
      assert.equal(await sender.evaluate(() => {
        const { peer, stream, tracks } = window.sharedMonitor;
        return window.monitorPeers.length === 1 && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && window.captureFixture.streams.length === 1 && window.captureFixture.streams[0] === stream
          && tracks.every(track => track.readyState === 'live');
      }), true, 'sender retains the original peer and capture tracks');
      await viewer.waitForFunction(() => window.monitorSound.read().some(
        context => context.hasStream && context.state === 'running' && context.peak > .001));
    }

    const frameCount = () => viewer.locator(videoSelector).evaluate(video => video.getVideoPlaybackQuality().totalVideoFrames);
    for (const display of ['world-screen', 'floating']) {
      await openView(viewer, 'watch.display');
      await target.selectOption(display);
      const beforeSwitching = await frameCount();
      const lights = await openRemoteDevice(viewer, { room: 'LD', category: 'lighting', section: 'lighting-LD' });
      await requireView(viewer, 'device:lighting-LD:remote');
      const pendant = button(lights, 'ペンダント灯（東）');
      await button(lights, '一括消灯').click();
      assert.equal(await pendant.getAttribute('aria-pressed'), 'false');
      await assertPlaybackSince(beforeSwitching);
      const lightOff = await frameCount();
      await button(lights, '一括点灯').click();
      assert.equal(await pendant.getAttribute('aria-pressed'), 'true');
      await viewer.keyboard.press('Escape');
      await lights.waitFor({ state: 'hidden' });
      await assertPlaybackSince(lightOff);
      assert.ok((await screenPixels(viewer)).count > 2_000, 'scene still renders the shared image');

      const atWall = await frameCount();
      await viewer.evaluate(() => window.relocateMonitorViewer({ x: 11.65, z: -4.78, yaw: Math.PI / 2, pitch: -.35 }));
      const wallOff = button(viewer, 'リビング・ダイニングの照明を一括消灯');
      const wallOn = button(viewer, 'リビング・ダイニングの照明を一括点灯');
      await wallOff.waitFor();
      await viewer.keyboard.press('e');
      await wallOn.waitFor();
      await assertPlaybackSince(atWall);
      const beforeTurningOn = await frameCount();
      await wallOn.click();
      await wallOff.waitFor();
      await assertPlaybackSince(beforeTurningOn);
      await viewer.evaluate(() => window.relocateMonitorViewer({ x: 19.99, z: -3.06, yaw: 0, pitch: -.115 }));
      assert.ok((await screenPixels(viewer)).count > 2_000, 'the image is visible after using the wall switch');

      await openView(viewer, 'watch.display');
      await panel.waitFor();
    }
    const beforeDisplay = await frameCount();
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);
    await assertPlaybackSince(beforeDisplay);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await closeWorkspace(viewer);
    const beforeSettings = await frameCount();
    await openView(viewer, 'environment.overview');
    await selectNativeChoiceByKeyboard(viewer, uiControl(viewer, 'settings.time'), 'day');
    await viewer.waitForURL(address => address.searchParams.get('time') === 'day');
    await closeWorkspace(viewer);
    await setQuality(viewer, 'high');
    assert.equal(await viewer.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
    await assertPlaybackSince(beforeSettings);
    assert.ok((await screenPixels(viewer)).count > 2_000, 'the new scene quality still displays the video');

    await setQuality(viewer, 'light');
    // Exercise the app's persisted events with native WebRTC; the browser's cache eligibility is independent.
    const beforeHide = await frameCount();
    await viewer.evaluate(() => {
      window.dispatchEvent(new PageTransitionEvent('pagehide', { persisted: true }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await assertPlaybackSince(beforeHide);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});
