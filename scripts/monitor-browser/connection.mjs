import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, exitXR, finishPointerLook, openPurpose, openView, requestXR, requireView, resumeExploration, setQuality, toggleSound, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { runXRColorProbeBrowserTests } from '../xr-color-probe-browser.mjs';
import { browser, button, drag, newPage, screenPixels, screenshotDirectory, setSliderValue, timeout, url, videoSelector, waitForMix } from './support.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

test('the independent XR color probe preserves measured and unavailable results', { timeout }, async t => {
  await runXRColorProbeBrowserTests(t, { browser, url, screenshotDirectory });
});

test('separate tabs pair with approval, render native WebRTC media and control audio and placement', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  sender.on('pageerror', () => errors.push('sender'));
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    // Set the shared master before the monitor view is lazily created.
    await setSliderValue(viewer, '全体音量', 0);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();

    await requestPairing(sender, viewer);
    const captureRequest = await sender.evaluate(() => {
      const { activeGesture, options } = window.captureFixture;
      return { activeGesture, video: options.video, requestedAudio: Boolean(options.audio) };
    });
    assert.deepEqual(captureRequest, { activeGesture: true, video: { frameRate: { ideal: 60, max: 60 } }, requestedAudio: true });
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.deepEqual(await viewer.evaluate(() =>
      window.monitorPeers.map(peer => peer.connectionState)), ['connected']);
    assert.deepEqual(await sender.evaluate(() =>
      window.monitorPeers[0].getSenders().map(sender => sender.track.kind).sort()), ['audio', 'video']);

    const original = await screenPixels(viewer, 'monitor-video');
    assert.ok(original.count > 2_000, 'synthetic frame pixels are rendered in the scenery');
    assert.ok(Math.abs(original.width / original.height - 16 / 9) < 0.15, 'scene preserves the video aspect ratio');

    await closeWorkspace(viewer);
    await toggleSound(viewer, 'environment', { close: false, from: false });
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    assert.equal(await workspace(viewer).locator('[data-ui-control="monitor.audio.toggle"]').count(), 1);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().some(context => context.hasStream)), false);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await waitForMix(viewer, { natural: false, monitor: false });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '全体音量が0%' }).waitFor();
    await setSliderValue(viewer, '全体音量', 100);
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    // Simulate persisted pageshow to observe the master callback on an existing monitor.
    await viewer.evaluate(() => {
      const key = 'lumen-pilgrimage:sound';
      const saved = JSON.parse(localStorage.getItem(key));
      localStorage.setItem(key, JSON.stringify({ ...saved, master: 0 }));
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    });
    await waitForMix(viewer, { natural: false, monitor: false });
    await setSliderValue(viewer, '全体音量', 100);
    await waitForMix(viewer, { natural: true, monitor: true });
    await closeWorkspace(viewer);
    await toggleSound(viewer, 'environment', { close: false, from: true });
    await waitForMix(viewer, { natural: false, monitor: true });
    await toggleSound(viewer, 'environment', { close: false, from: false });
    await waitForMix(viewer, { natural: true, monitor: true });
    await toggleSound(viewer, 'footsteps', { close: false, from: true });
    await waitForMix(viewer, { natural: true, monitor: true });
    await toggleSound(viewer, 'footsteps', { close: false, from: false });
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await waitForMix(viewer, { natural: true, monitor: false });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');

    const volume = viewer.getByRole('slider', { name: 'モニター音量' });
    await volume.press('Home');
    await waitForMix(viewer, { natural: true, monitor: false });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声の音量が0%' }).waitFor();
    await volume.press('End');
    await waitForMix(viewer, { natural: true, monitor: true });

    const audioOutput = sender.getByRole('combobox', { name: '共有する音声' });
    await audioOutput.selectOption('pc');
    await sender.waitForFunction(() => !window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    const pcOnly = '配信元で「共有元のみ」が選ばれています。配信画面で「共有元と共有先」または「共有先のみ」を選んでください。';
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: pcOnly }).waitFor();
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    const description = await audioToggle.evaluate(button => button.getAttribute('aria-describedby').split(/\s+/)
      .map(id => document.getElementById(id)?.textContent).join(' '));
    assert.ok(description.includes(pcOnly), 'The disabled native control describes the actual output restriction');
    await waitForMix(viewer, { natural: true, monitor: false });
    await audioOutput.selectOption('both');
    await sender.waitForFunction(() => window.captureFixture.streams[0].getAudioTracks()[0].enabled);
    await waitForMix(viewer, { natural: true, monitor: true });
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声を止める');
    await audioOutput.selectOption('viewer');
    await sender.locator('[data-monitor-capture-audio]').filter({ hasText: /現在は「共有元と共有先」/ }).waitFor();
    await waitForMix(viewer, { natural: true, monitor: true });

    const audioMode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.sound');
    await audioMode.selectOption('spatial');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: true });
    await closeWorkspace(viewer);
    await setQuality(viewer, 'high');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: true });
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().length), 2);
    await setQuality(viewer, 'light');
    await openView(viewer, 'watch.display');
    const spatialBeforeDrag = await viewer.evaluate(() =>
      window.monitorSound.read().find(context => context.hasStream).panners[0]);
    assert.equal(spatialBeforeDrag[3], 'HRTF');

    const edit = uiControl(viewer, 'monitor.display.edit');
    const reset = uiControl(viewer, 'monitor.display.reset');
    await edit.click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    assert.equal(await workspace(viewer).isVisible(), false, 'Editing leaves the canvas interactive');
    await uiControl(viewer, 'monitor.placement.mode').selectOption('move');
    await drag(viewer, original, 72, -24);
    const moved = await screenPixels(viewer, 'monitor-moved');
    assert.ok(moved.x > original.x + 35 && moved.y < original.y - 10, 'the mouse drag repositions the scene object');
    await viewer.waitForFunction(previous => {
      const panner = window.monitorSound.read().find(context => context.hasStream)?.panners[0];
      return panner && Math.hypot(panner[0] - previous[0], panner[1] - previous[1], panner[2] - previous[2]) > 0.1;
    }, spatialBeforeDrag);
    await reset.click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('rotate');
    await drag(viewer, original, 105, -25);
    const rotated = await screenPixels(viewer, 'monitor-rotated');
    assert.ok(rotated.count > 1_000 && Math.abs(rotated.width - original.width) > 25,
      'mouse rotation changes the screen projection');
    await reset.click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('scale');
    await drag(viewer, original, 65, -20);
    const resized = await screenPixels(viewer, 'monitor-resized');
    assert.ok(resized.width > original.width * 1.20, 'mouse scaling increases the projected screen size');
    await reset.click();
    const restored = await screenPixels(viewer);
    assert.ok(Math.abs(restored.width - original.width) <= 4 && Math.abs(restored.x - original.x) <= 4,
      'reset restores the display position and size');
    assert.ok(await viewer.evaluate(() => document.pointerLockElement === null));

    await uiControl(viewer, 'monitor.placement.done').click();
    await requireView(viewer, 'watch.display');
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    await openView(viewer, 'watch.sound');
    await audioMode.selectOption('stereo');
    await waitForMix(viewer, { natural: true, monitor: true, spatial: false });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.ok((await screenPixels(viewer)).count > 2_000);
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    await closeWorkspace(viewer);
    await viewer.bringToFront();
    await resumeExploration(viewer);
    await viewer.waitForFunction(() => document.pointerLockElement?.matches('canvas.coast-view'));
    await finishPointerLook(viewer);

    await button(sender, '共有を停止').click();
    await openView(viewer, 'watch.source');
    const viewerStatus = viewer.locator('[data-ui-status]');
    await viewerStatus.filter({ hasText: /切断|終了|停止/ }).waitFor();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    assert.ok(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')));
    assert.ok(await sender.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    assert.ok(await viewer.evaluate(() => window.monitorPeers[0].signalingState === 'closed'));
    await waitForMix(viewer, { natural: true, monitor: false });
    assert.equal((await screenPixels(viewer)).count, 0);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('F carries a floating monitor on the desktop and leaves its video and sound at the released pose', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture), sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers), viewer.addInitScript(observeAudio), viewer.addInitScript(installSimulatedXR),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    const canvas = viewer.locator('canvas.coast-view');
    const mode = viewer.locator('[data-ui-movement]');
    const hint = viewer.locator('.coast-grab-hint[role="status"]');
    const pickup = hint.filter({ hasText: /^F 浮遊モニターを掴む$/ });
    const release = hint.filter({ hasText: /^F 浮遊モニターを置く$/ });
    const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
    const pose = () => viewer.evaluate(() => window.monitorSound.placement());
    const moveRight = async ({ eye }) => {
      await viewer.keyboard.down('d');
      try {
        await viewer.waitForFunction(previous => {
          const position = window.monitorSound.placement()?.eye;
          return position && Math.hypot(position[0] - previous[0], position[2] - previous[2]) > 0.65;
        }, eye);
      } finally {
        await viewer.keyboard.up('d');
      }
    };

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await openView(viewer, 'watch.source');
    const input = uiControl(viewer, 'monitor.connect.code');
    const initialMode = await mode.textContent();
    await input.press('f');
    assert.equal(await input.inputValue(), 'f');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    await input.clear();

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound');
    await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('spatial');
    await openView(viewer, 'watch.sound');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => {
      const pose = window.monitorSound.placement();
      return pose && Math.hypot(...pose.source.map((value, i) => value - pose.eye[i])) > 3;
    });

    await openView(viewer, 'watch.display');
    const edit = uiControl(viewer, 'monitor.display.edit');
    await edit.click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    const beforeEdit = await pose();
    await canvas.focus();
    await viewer.keyboard.press('f');
    assert.equal(await uiControl(viewer, 'monitor.placement.mode').inputValue(), 'move');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    assert.ok(distance((await pose()).source, beforeEdit.source) < 0.02);
    await uiControl(viewer, 'monitor.placement.done').click();
    await requireView(viewer, 'watch.display');
    assert.equal(await edit.getAttribute('aria-pressed'), 'false');
    for (const focusOrigin of ['keyboard', 'canvas']) {
      await edit.click();
      await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
      if (focusOrigin === 'canvas') await canvas.focus();
      else await uiControl(viewer, 'monitor.placement.mode').focus();
      await viewer.keyboard.press('Escape');
      await requireView(viewer, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false', 'Escape clears the actual placement mode');
      assert.equal(await edit.evaluate(node => node === document.activeElement), true, 'Escape restores the placement origin');
      assert.equal(await viewer.locator('.exploration-edit-bar').isVisible(), false);
      assert.equal(await workspace(viewer).isVisible(), true, 'One Escape returns to display without also closing the dialog');
    }
    for (const transition of ['another-purpose', 'close']) {
      await edit.click();
      await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
      await viewer.locator('[data-ui-entry]').click();
      await requireView(viewer, 'home');
      if (transition === 'another-purpose') {
        await uiControl(workspace(viewer), 'nav.preferences').click();
        await requireView(viewer, 'preferences.display');
      } else await closeWorkspace(viewer);
      assert.equal(await viewer.locator('.exploration-edit-bar').isVisible(), false);
      await openView(viewer, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false', 'Opening another purpose or closing clears placement');
    }
    await closeWorkspace(viewer);
    await canvas.focus();
    await pickup.waitFor();
    assert.equal(await viewer.evaluate(() => document.pointerLockElement), null);
    const initial = await pose();
    const initialPixels = await screenPixels(viewer);
    assert.ok(initialPixels.count > 2_000);

    await viewer.keyboard.press('f');
    await release.waitFor();
    await moveRight(await pose());
    const carried = await pose();
    const carriedPixels = await screenPixels(viewer, 'monitor-desktop-carried');
    assert.ok(distance(carried.source, initial.source) > 0.5, 'the spatial source travels with the player');
    assert.ok(carriedPixels.count > 2_000 && Math.abs(carriedPixels.x - initialPixels.x) < 24,
      'the rendered video stays in front of the moving player');

    await viewer.keyboard.press('f');
    await release.waitFor({ state: 'hidden' });
    const placed = await pose();
    assert.ok(distance(placed.source, carried.source) < 0.2, 'releasing keeps the carried world position');
    await moveRight(placed);
    const walked = await pose();
    const placedPixels = await screenPixels(viewer, 'monitor-desktop-placed');
    assert.ok(distance(walked.source, placed.source) < 0.02, 'the spatial source stays at the released position');
    assert.ok(placedPixels.count > 2_000 && placedPixels.x < carriedPixels.x - 32,
      'after release, walking shifts the stationary video across the view');
    assert.equal(await mode.textContent(), initialMode);

    // Reset to the wider default distance used by portrait canvases.
    await viewer.setViewportSize({ width: 540, height: 900 });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.reset').click();
    await closeWorkspace(viewer);
    await canvas.focus();
    await pickup.waitFor();
    const portrait = await pose();
    assert.ok(distance(portrait.source, portrait.eye) > 4.5);
    await viewer.keyboard.press('f');
    await release.waitFor();

    await requestXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.frames > 3 && window.xrFixture.xrDraws > 0);
    const immersive = await pose();
    await canvas.focus();
    await viewer.keyboard.press('f');
    assert.equal(await hint.isVisible(), false);
    assert.equal(await mode.textContent(), initialMode);
    assert.ok(distance((await pose()).source, immersive.source) < 0.02);
    await prepareSimulatedXRMenu(viewer);
    await exitXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.ends === 1);
    await canvas.focus();
    await pickup.waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('the audio toggle cancels and retries a pending start, and begins off after a new pairing', { timeout }, async () => {
  const sender = await newPage();
  const viewer = await newPage();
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
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    const audioStatus = viewer.locator('[data-ui-command-status="monitor.audio.toggle"]');
    assert.equal(await audioToggle.isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'hold'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: '共有音声を開始しています。' }).waitFor();
    assert.equal(await audioToggle.isEnabled(), true);
    await audioStatus.filter({ hasText: '再試行してください' }).waitFor();
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.heldResumeInUserGesture), true);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);

    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'reject'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: '再試行してください' }).waitFor();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.rejectedResumeInUserGesture), true);

    await viewer.evaluate(() => { window.monitorSound.monitorResume = 'hold'; });
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await audioStatus.filter({ hasText: 'もう一度押すと取り消せます。' }).waitFor();
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    assert.equal(await audioToggle.textContent(), '音声の開始を取り消す');
    await audioToggle.press('Space');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await audioToggle.textContent(), '共有映像の音を再生');
    const resumedAt = await viewer.evaluate(async () => {
      await window.monitorSound.releaseMonitorResume();
      return window.monitorSound.read().find(context => context.hasStream).time;
    });
    await viewer.waitForFunction(resumedAt => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio.state === 'running' && audio.time > resumedAt + .15;
    }, resumedAt);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    const latePeak = await viewer.evaluate(() => window.monitorSound.read().find(context => context.hasStream).peak);
    assert.ok(latePeak < .0001, 'late context resume keeps the cancelled stream silent');

    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    const audible = () => window.monitorSound.read().some(context => context.hasStream && context.peak > .001 && context.state === 'running');
    await viewer.waitForFunction(audible);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
    await openPurpose(viewer, 'watch');
    await requireView(viewer, 'watch.session');
    await uiControl(viewer, 'monitor.disconnect').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await openView(viewer, 'watch.sound');
    assert.equal(await audioToggle.isDisabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    assert.equal(await audioToggle.isEnabled(), true);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().filter(context => context.hasStream).length), 1);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(audible);
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'true');
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});

test('late native receiver audio attaches without restarting video and trusted recovery resumes the same context', { timeout }, async () => {
  const sender = await newPage(), viewer = await newPage();
  const evidence = { scope: 'Native WebRTC and final-destination Web Audio PCM; synthetic source and picker, no OS capture or physical hearing',
    stages: [], identities: {}, programmaticTrackEvents: null };
  const evidenceDirectory = join(process.cwd(), 'node_modules', '.cache', 'lumen-local-setup', 'vr-usability');
  async function observeStage(reason) {
    const observation = await viewer.evaluate(selector => {
      const video = document.querySelector(selector), stream = video?.srcObject;
      return {
        contexts: window.monitorSound.read().map(row => ({ state: row.state, hasStream: row.hasStream,
          rms: row.rms, peak: row.peak, sourceCount: row.streamSources })),
        audioTrackCount: stream?.getAudioTracks().length ?? 0,
        videoTrackCount: stream?.getVideoTracks().length ?? 0,
        peerCount: window.monitorPeers.length,
      };
    }, videoSelector);
    evidence.stages.push({ reason, ...observation });
  }
  function holdReceiverAudio() {
    const NativePeer = window.RTCPeerConnection;
    window.RTCPeerConnection = class extends NativePeer {
      addEventListener(type, listener, options) {
        if (type !== 'track') return super.addEventListener(type, listener, options);
        return super.addEventListener(type, event => {
          if (event.track.kind === 'audio') window.releaseSharedAudioTrack = () => listener.call(this, event);
          else listener.call(this, event);
        }, options);
      }
    };
  }
  try {
    await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();(${observePeers.toString()})();` });
    await viewer.addInitScript({ content: `(${observePeers.toString()})();(${observeAudio.toString()})();(${holdReceiverAudio.toString()})();` });
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(url.href);
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await viewer.waitForFunction(selector => {
      const video = document.querySelector(selector);
      return video?.srcObject && video.readyState >= 2 && !video.paused && window.releaseSharedAudioTrack;
    }, videoSelector);
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await audioToggle.click();
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: '共有音声のトラックを待っています' }).waitFor();
    await observeStage('receiver-missing');
    assert.equal(await viewer.evaluate(() => window.monitorSound.read().filter(row => row.hasStream).length), 0,
      'context activation without a received audio track does not invent a media source');
    const media = await viewer.evaluateHandle(selector => {
      const video = document.querySelector(selector), stream = video.srcObject;
      window.programmaticTrackEvents = 0;
      stream.addEventListener('addtrack', () => { ++window.programmaticTrackEvents; });
      return { video, stream, peer: window.monitorPeers[0] };
    }, videoSelector);
    await viewer.evaluate(() => window.releaseSharedAudioTrack());
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await observeStage('ready-after-late-track');
    evidence.programmaticTrackEvents = await viewer.evaluate(() => window.programmaticTrackEvents);
    assert.equal(evidence.programmaticTrackEvents, 0,
      'the native AV container does not emit addtrack for the receiver script addition');
    evidence.identities.afterAttach = await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return { sameVideo: video === before.video, sameAVContainer: video.srcObject === before.stream, videoPlaying: !video.paused,
        samePeer: window.monitorPeers[0] === before.peer, peerConnected: before.peer.connectionState === 'connected',
        oneAudioTrack: video.srcObject.getAudioTracks().length === 1 };
    }, videoSelector);
    assert.ok(Object.values(evidence.identities.afterAttach).every(value => value === true));
    const audioOwner = await viewer.evaluateHandle(() => window.monitorSound.sourceReferences()[0]);
    await audioOwner.evaluate(async ({ context }) => { await context.suspend(); });
    await viewer.locator('[data-ui-command-status="monitor.audio.toggle"]').filter({ hasText: 'ブラウザーの音声再生が停止' }).waitFor();
    await observeStage('context-suspended');
    assert.equal(await audioToggle.textContent(), '音声を再開');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await observeStage('ready-after-trusted-resume');
    evidence.identities.afterResume = await audioOwner.evaluate(before => {
      const current = window.monitorSound.sourceReferences()[0];
      return { sameContext: current.context === before.context, sameSource: current.source === before.source,
        sameAudioContainer: current.stream === before.stream };
    });
    assert.ok(Object.values(evidence.identities.afterResume).every(value => value === true),
      'recovery preserves the native source, context and track container');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().every(row => !row.hasStream || row.peak < .0001));
    await audioOwner.evaluate(async ({ context }) => { await context.suspend(); await context.resume(); });
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await viewer.waitForFunction(() => window.monitorSound.read().every(row => !row.hasStream || row.peak < .0001));
    await observeStage('off-after-native-resume');
  } finally {
    try {
      await mkdir(evidenceDirectory, { recursive: true });
      await writeFile(join(evidenceDirectory, 'audio-late-receiver-evidence.json'), `${JSON.stringify(evidence, null, 2)}\n`);
    } finally {
      await Promise.all([sender.context().close(), viewer.context().close()]);
    }
  }
});
