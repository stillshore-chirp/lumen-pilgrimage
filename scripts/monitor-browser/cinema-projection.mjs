import { observeAudio } from './audio-observation.mjs';
import { observeCinemaLighting } from './cinema-lighting.mjs';
import { closeWorkspace, currentView, openView, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { assertWorldLightingKeepsPlayback, button, newPage, restoreMonitorTask, screenPixels, screenshotDirectory, timeout, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

async function sampleCinemaCarpet(sender, viewer, frame) {
  await sender.evaluate(value => { window.captureFixture.cinemaFrame = value; }, frame);
  await viewer.waitForFunction(({ selector, frame }) => {
    const video = document.querySelector(selector);
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 1;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(video, 0, 0, 2, 1);
    const colors = context.getImageData(0, 0, 2, 1).data;
    const red = [colors[0], colors[4]];
    if (frame === 'black') return red.every(value => value < 8);
    const warm = frame === 'warm-left' ? 0 : 1;
    return red[warm] > 175 && red[1 - warm] < 100;
  }, { selector: videoSelector, frame });
  // Wait past one 15 Hz light sample and its 33 ms interpolation window.
  await viewer.waitForTimeout(140);
  return measureCinemaCarpet(viewer);
}

async function measureCinemaCarpet(viewer, file) {
  const restoreView = await workspace(viewer).isVisible() ? await currentView(viewer) : undefined;
  const media = await viewer.evaluateHandle(selector => {
    const video = document.querySelector(selector);
    return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peers: window.monitorPeers.slice(), time: video.currentTime };
  }, videoSelector);
  try {
    if (restoreView) await closeWorkspace(viewer);
    const path = screenshotDirectory && file ? join(screenshotDirectory, `${file}.png`) : undefined;
    const screenshot = await viewer.screenshot({ path, style: '.coast-ui { visibility: hidden !important }' });
    assert.equal(await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return video === before.video && video.srcObject === before.stream && !video.paused && video.currentTime >= before.time
        && window.monitorPeers.length === before.peers.length
        && before.peers.every((peer, index) => window.monitorPeers[index] === peer && peer.connectionState === 'connected')
        && before.tracks.length === before.stream.getTracks().length
        && before.tracks.every(track => before.stream.getTracks().includes(track) && track.readyState === 'live');
    }, videoSelector), true, 'Closing the task for carpet sampling preserves its video, peer, stream and live tracks');
    return await viewer.evaluate(async encoded => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = document.createElement('canvas');
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      bitmap.close();
      // The two carpet patches are between the bottom of the screen and the first seat row.
      return [-1, 1].map(side => {
        const x = Math.round(canvas.width / 2 + canvas.height * (0.22 * side - 0.04));
        const y = Math.round(canvas.height * 0.771);
        const { data } = context.getImageData(x, y, Math.round(canvas.height * 0.08), Math.round(canvas.height * 0.026));
        const rgb = [0, 0, 0];
        for (let index = 0; index < data.length; index += 4) {
          for (let channel = 0; channel < rgb.length; channel++) rgb[channel] += data[index + channel];
        }
        return rgb.map(sum => sum / (data.length / 4));
      });
    }, screenshot.toString('base64'));
  } finally {
    const connected = await media.evaluate(before => Boolean(before.stream));
    await media.dispose();
    if (restoreView) await restoreMonitorTask(viewer, restoreView, connected);
  }
}

test('cinema projects one native WebRTC stream and pauses its own output during an emergency check', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  viewer.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
      viewer.addInitScript(observeCinemaLighting),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=cinema', url).href);
    await openView(viewer, 'watch.screening');
    const panel = workspace(viewer);
    await uiControl(panel, 'cinema.mode').selectOption('screening');
    await button(panel, '閉じる').click();
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'world-screen');
    assert.equal(await target.locator('option:checked').textContent(), '映画館のスクリーン');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'cinema');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    const picture = await screenPixels(viewer, 'cinema-shared');
    assert.ok(picture.count > 8_000, 'the source is visible on the cinema screen');
    assert.ok(Math.abs(picture.width / picture.height - 16 / 9) < .25, 'video retains its aspect');

    const audible = () => window.monitorSound.read().find(context => context.hasStream)?.peak > .001;
    const silent = () => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001;
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(audible);
    await openView(viewer, 'watch.sound');
    await mode.selectOption('stereo');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.stereo > .98 && audio.peak > .001;
    });
    await openView(viewer, 'watch.sound');
    await mode.selectOption('cinema');

    await viewer.waitForFunction(() => window.cinemaArrivalLamp === 0);
    const warmLeft = await sampleCinemaCarpet(sender, viewer, 'warm-left');
    const warmRight = await sampleCinemaCarpet(sender, viewer, 'warm-right');

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
    const hidden = await measureCinemaCarpet(viewer, 'cinema-hidden-after-warm-frame');
    assert.ok(hidden.flat().every(channel => channel < 1), 'hiding the monitor clears the prior reflection');
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 1);
    const resumed = await measureCinemaCarpet(viewer, 'cinema-restored-warm-frame');
    assert.ok(resumed[1][0] - resumed[1][2] > hidden[1][0] - hidden[1][2] + 4,
      'showing the same stream restores its reflected color');

    const black = await sampleCinemaCarpet(sender, viewer, 'black');
    for (const side of [0, 1]) {
      const warm = side === 0 ? warmLeft[side] : warmRight[side];
      const cool = side === 0 ? warmRight[side] : warmLeft[side];
      assert.ok(warm[0] - warm[2] > cool[0] - cool[2] + 4, 'the reflected warm color moves across the carpet');
      assert.ok(black[side][0] + 6 < warm[0] && black[side][0] < 4, 'a black frame removes that reflected color');
    }
    await sender.evaluate(() => { window.captureFixture.cinemaFrame = null; });
    await openView(viewer, 'watch.screening');
    await uiControl(panel, 'cinema.mode').selectOption('emergency');
    await button(panel, '閉じる').click();
    await viewer.waitForFunction(silent);
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    await openView(viewer, 'watch.screening');
    await uiControl(panel, 'cinema.mode').selectOption('screening');
    await button(panel, '閉じる').click();
    await viewer.waitForFunction(audible);
    assert.ok((await screenPixels(viewer)).count > 8_000);
    await assertWorldLightingKeepsPlayback(viewer);

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await closeWorkspace(viewer);
    await sender.evaluate(() => { window.captureFixture.mode = 'video-only'; });
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const silentPicture = await screenPixels(viewer, 'cinema-silent-portrait');
    assert.ok(silentPicture.count > 2_000);
    assert.ok(Math.abs(silentPicture.width / silentPicture.height - 9 / 16) < .12);
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声を取得できていません' }).waitFor();
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});
