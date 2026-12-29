import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openPurpose, openView, requireView, setQuality, uiControl } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, observeVideoTextures, requestPairing, scheduleAVSyncSource, startAVSyncObservation, stopAVSyncObservation, stopAVSyncSource, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { browser, button, newPage, screenPixels, screenshotDirectory, timeout, url, videoSelector, viewport } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

async function enableMonitorAudioByKeyboard(viewer) {
  await openView(viewer, 'watch.sound');
  const master = uiControl(viewer, 'settings.sound.master');
  await master.press('Home');
  for (let index = 0; index < 3; ++index) await master.press('PageUp');
  for (let index = 0; index < 10; ++index) await master.press('ArrowRight');
  assert.equal(await master.inputValue(), '100', 'Trusted keyboard input sets the normal master level');
  await uiControl(viewer, 'monitor.audio.volume').press('End');
  assert.equal(await uiControl(viewer, 'monitor.audio.volume').inputValue(), '100');
  await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('stereo');
  const toggle = uiControl(viewer, 'monitor.audio.toggle');
  if (await toggle.getAttribute('aria-pressed') !== 'true') await toggle.click();
}

async function audioDiagnostic(sender, viewer) {
  const results = await Promise.allSettled([
    sender.evaluate(() => ({
      sources: (window.captureFixture?.audioSources ?? []).map(row => ({ state: row.context.state,
        started: row.started, ended: row.ended, gain: row.gain.gain.value, frequency: row.oscillator.frequency.value })),
      audioTracks: (window.captureFixture?.streams ?? []).flatMap(stream => stream.getAudioTracks())
        .map(track => ({ enabled: track.enabled, muted: track.muted, readyState: track.readyState })),
    })),
    viewer.evaluate(async () => {
      const peers = (window.monitorPeers ?? []).filter(peer => peer.connectionState === 'connected');
      const tracks = peers.flatMap(peer => peer.getReceivers().map(receiver => receiver.track));
      const video = document.querySelector('[data-monitor-video]');
      const toggle = document.querySelector('[data-ui-control="monitor.audio.toggle"]');
      const fixedTexts = ['音声を止める', '共有映像の音を再生', '音声を再開', '音声の開始を取り消す'];
      const text = toggle?.textContent?.trim();
      const before = window.containerLifecycle;
      const inboundAudio = [];
      for (const peer of peers) (await peer.getStats()).forEach(row => {
        if (row.type !== 'inbound-rtp' || row.kind !== 'audio') return;
        const keys = ['timestamp', 'packetsReceived', 'bytesReceived', 'totalSamplesReceived', 'concealedSamples', 'jitterBufferDelay', 'jitterBufferEmittedCount'];
        inboundAudio.push(Object.fromEntries(keys.filter(key => Number.isFinite(row[key])).map(key => [key, row[key]])));
      });
      return {
        contexts: (window.monitorSound?.read() ?? []).map(row => ({ hasStream: row.hasStream, state: row.state,
          peak: row.peak, rms: row.rms, sourceCount: row.streamSources, stereo: row.stereo, spatial: row.spatial,
          surround: row.surround, master: row.master })),
        sources: (window.monitorSound?.sourceReferences() ?? []).map(row => ({ state: row.context.state,
          audioTracks: row.stream?.getAudioTracks().length, videoTracks: row.stream?.getVideoTracks().length,
          audioTracksAreNative: row.stream?.getAudioTracks().every(track => tracks.includes(track)),
          sameContext: before ? row.context === before.context : null, sameSource: before ? row.source === before.source : null })),
        dom: { audioTracks: video?.srcObject?.getAudioTracks().length ?? null, videoTracks: video?.srcObject?.getVideoTracks().length ?? null,
          paused: video?.paused, readyState: video?.readyState, videoTracksAreNative: video?.srcObject?.getVideoTracks().every(track => tracks.includes(track)) ?? null },
        networkTracks: tracks.map(track => ({ kind: track.kind, enabled: track.enabled, muted: track.muted, readyState: track.readyState })),
        inboundAudio, toggle: { pressed: toggle?.getAttribute('aria-pressed'), disabled: toggle?.disabled,
          textState: fixedTexts.includes(text) ? text : 'other-or-unavailable' },
        masterPercent: Number(document.querySelector('[data-ui-control="settings.sound.master"]')?.value ?? NaN),
        monitorPercent: Number(document.querySelector('[data-ui-control="monitor.audio.volume"]')?.value ?? NaN),
      };
    }),
  ]);
  return Object.fromEntries(results.map((value, index) => [index === 0 ? 'sender' : 'viewer',
    value.status === 'fulfilled' ? value.value : { observationUnavailable: true }]));
}

test('bounded native flash and output PCM pulses measure A/V offset on one receiver clock', {
  timeout: 180_000, skip: process.env.MONITOR_AV_SYNC_PROBE !== '1',
}, async t => {
  // This content-clock comparison requires communicating realms in one browsing context.
  const context = await browser.newContext({ viewport });
  const sender = await context.newPage();
  const viewer = await context.newPage();
  sender.setDefaultTimeout(12_000); viewer.setDefaultTimeout(12_000);
  const result = { sourceGeometry: [1920, 1080, 60], viewport, quality: 'light', world: 'coast/inlet/day',
    warmupSeconds: 30, pulseCount: 10, burstCount: 2, burstStartDifferenceSeconds: 61,
    pulsePeriodSeconds: .8, audioPulseSeconds: .04, flashSeconds: .05,
    browser: browser.version(), buildCase: process.env.MONITOR_TEST_CASE ?? 'default',
    dist: process.env.MONITOR_TEST_DIST ?? 'dist',
    scope: 'Decoded video rVFC known-patch detection and actual original Web Audio output PCM; output performance time is a browser estimate. Not Three GPU scanout, physical sound/display or source-click latency.' };
  let observing = false;
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.addInitScript(observePeers);
    await viewer.addInitScript(observePeers);
    await viewer.addInitScript(observeAudio);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { Object.assign(window.captureFixture, { frameRate: 60, width: 1920, height: 1080 }); });
    await viewer.goto(new URL('?world=coast&place=inlet&time=day', url).href);
    await setQuality(viewer, 'light');
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1, null);
    result.captureTrack = await sender.evaluate(() => {
      const track = window.captureFixture.streams[0].getVideoTracks()[0], settings = track.getSettings();
      return { canvas: [track.canvas.width, track.canvas.height], width: settings.width, height: settings.height, frameRate: settings.frameRate };
    });
    result.receiverTargets = await viewer.evaluate(() => window.monitorPeers[0].getReceivers().map(receiver => ({
      kind: receiver.track.kind, supported: 'jitterBufferTarget' in receiver,
      value: 'jitterBufferTarget' in receiver ? receiver.jitterBufferTarget : null,
    })));
    assert.ok(result.receiverTargets.every(row => !row.supported || row.value === null));
    await sender.evaluate(() => {
      const channel = window.avClockChannel = new BroadcastChannel('lumen-test-av-clock');
      let minimumDelta = Infinity, previous = performance.now();
      for (let index = 0; index < 10_000; ++index) {
        const next = performance.now(); if (next > previous) minimumDelta = Math.min(minimumDelta, next - previous); previous = next;
      }
      channel.onmessage = event => {
        if (event.data?.kind === 'ping') channel.postMessage({ kind: 'pong', sequence: event.data.sequence,
          sourceNow: performance.now(), sourceOrigin: performance.timeOrigin,
          observedNowStepMs: Number.isFinite(minimumDelta) ? minimumDelta : null });
      };
    });
    result.clockVerification = await viewer.evaluate(async () => {
      const channel = window.avClockChannel = new BroadcastChannel('lumen-test-av-clock'), exchanges = [];
      let minimumDelta = Infinity, previous = performance.now();
      for (let index = 0; index < 10_000; ++index) {
        const next = performance.now(); if (next > previous) minimumDelta = Math.min(minimumDelta, next - previous); previous = next;
      }
      for (let sequence = 0; sequence < 3; ++sequence) {
        exchanges.push(await new Promise((resolve, reject) => {
          const sent = performance.now();
          const timer = setTimeout(() => reject(new Error('Same-context clock channel did not reply')), 2000);
          channel.onmessage = event => {
            const value = event.data;
            if (value?.kind !== 'pong' || value.sequence !== sequence) return;
            const received = performance.now(); clearTimeout(timer);
            const translated = value.sourceNow + (value.sourceOrigin - performance.timeOrigin);
            resolve({ sequence, sent, received, sourceNow: value.sourceNow, sourceOrigin: value.sourceOrigin,
              viewerOrigin: performance.timeOrigin, translated, roundTripMs: received - sent,
              sourceObservedNowStepMs: value.observedNowStepMs,
              insideRoundTrip: translated >= sent && translated <= received });
          };
          channel.postMessage({ kind: 'ping', sequence });
        }));
      }
      return { sharedContext: true, transport: 'same-origin BroadcastChannel', exchanges,
        allInsideRoundTrip: exchanges.every(row => row.insideRoundTrip),
        sourceMonotonic: exchanges.every((row, index) => !index || row.sourceNow >= exchanges[index - 1].sourceNow),
        viewerObservedNowStepMs: Number.isFinite(minimumDelta) ? minimumDelta : null };
    });
    await enableMonitorAudioByKeyboard(viewer);
    result.afterAudioAction = await audioDiagnostic(sender, viewer);
    await viewer.waitForFunction(() => window.monitorSound.read().some(context => context.hasStream && context.state === 'running' && context.peak > .001));
    result.syncGroups = await sender.evaluate(() => {
      const text = window.monitorPeers[0].localDescription?.sdp ?? '';
      const sections = text.split(/(?=^m=)/m);
      const first = kind => sections.filter(section => section.startsWith(`m=${kind} `))
        .map(section => /^a=msid:([^\s]+)/m.exec(section)?.[1]).filter(Boolean);
      const audio = first('audio'), video = first('video');
      // Identifiers are compared locally, never returned or persisted.
      return { audioSectionsWithMsid: audio.length, videoSectionsWithMsid: video.length,
        firstStreamIdsEqual: audio.length && video.length ? audio[0] === video[0] : null };
    });
    await new Promise(resolve => setTimeout(resolve, 30_000));
    result.decodedBefore = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    await viewer.evaluate(startAVSyncObservation); observing = true;
    result.sourceSchedule = await sender.evaluate(scheduleAVSyncSource);
    await new Promise(resolve => setTimeout(resolve, 1000));
    const earlyStarted = performance.now();
    [result.sent, result.received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
    assert.equal(result.received.passiveUIState.canvasEditing, false);
    assert.equal(result.received.passiveUIState.placementBarHidden, true);
    await new Promise(resolve => setTimeout(resolve, Math.max(0, earlyStarted + 60_050 - performance.now())));
    result.metrologyWindowStartDifferenceMs = performance.now() - earlyStarted;
    result.lateDecodedBefore = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    [result.lateSent, result.lateReceived] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
    assert.equal(result.lateReceived.passiveUIState.canvasEditing, false);
    assert.equal(result.lateReceived.passiveUIState.placementBarHidden, true);
    await new Promise(resolve => setTimeout(resolve, 7000));
    result.source = await sender.evaluate(stopAVSyncSource);
    result.observation = await viewer.evaluate(stopAVSyncObservation); observing = false;
    result.decodedAfter = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
    const audio = result.observation.audio, video = result.observation.video, source = result.source.pulses;
    result.unmatchedVideoFrames = video.filter((frame, index) => !result.source.frames.some(value =>
      value.frameId === frame.frameId && value.pulseIndex === index)).map(frame => ({ frameId: frame.frameId }));
    result.complete = audio.length === 10 && video.length === 10 && source.every(pulse => Number.isFinite(pulse.flashPerformanceMs))
      && !result.source.overflow && result.unmatchedVideoFrames.length === 0
      && result.observation.processing?.frames > 0 && result.observation.terminalOutputs === 0;
    assert.equal(result.complete, true, 'Ten source flashes, decoded flashes and actual output PCM onsets must be observed');
    result.offsets = audio.map((pulse, index) => {
      const sourceFrame = result.source.frames.find(frame => frame.frameId === video[index].frameId);
      const epochSourceOffsetMs = sourceFrame.performanceMs - source[index].audioSchedulePerformanceEstimateMs;
      const nearSourceOffsetMs = (sourceFrame.audioContextTime - source[index].audioTime) * 1000;
      const sourceInViewerClock = sourceFrame.performanceMs + (result.source.timeOrigin - result.observation.timeOrigin);
      const clockValid = result.clockVerification.allInsideRoundTrip && result.clockVerification.sourceMonotonic
        && result.clockVerification.exchanges.every(row => row.sourceOrigin === result.source.timeOrigin && row.viewerOrigin === result.observation.timeOrigin);
      const videoMinusAudioMs = Number.isFinite(pulse.outputPerformanceEstimateMs)
        ? video[index].expectedDisplayTime - pulse.outputPerformanceEstimateMs : null;
      return { index, frameId: sourceFrame.frameId, sourceFlashMinusScheduledAudioEpochEstimateMs: epochSourceOffsetMs,
        videoMinusAudioOutputEstimateMs: videoMinusAudioMs, sourceFlashClockMinusScheduledAudioMs: nearSourceOffsetMs,
        sourceEpochMinusNearClockPhaseMs: epochSourceOffsetMs - nearSourceOffsetMs,
        contentClockAgeMs: clockValid ? video[index].expectedDisplayTime - sourceInViewerClock : null,
        sourceAdjustedOffsetEstimateMs: videoMinusAudioMs === null ? null : videoMinusAudioMs - nearSourceOffsetMs,
        sourceEpochAdjustedOffsetEstimateMs: videoMinusAudioMs === null ? null : videoMinusAudioMs - epochSourceOffsetMs,
        callbackMinusAudioRenderEstimateMs: video[index].callbackPerformanceMs - pulse.renderPerformanceEstimateMs };
    });
    const intervals = rows => rows.slice(1).map((row, index) => (row.contextTime - rows[index].contextTime) * 1000);
    result.audioIntervalsMs = intervals(audio);
    result.videoIntervalsMs = video.slice(1).map((row, index) => row.expectedDisplayTime - video[index].expectedDisplayTime);
    assert.ok([result.audioIntervalsMs, result.videoIntervalsMs].every(intervals => intervals.every((value, index) =>
      Math.abs(value - (index === 4 ? 57_800 : 800)) < 150)),
      'Count and spacing must support pairing pulses by order; ambiguous matches are unavailable');
    result.outputTimestampAvailable = audio.every(pulse => pulse.outputTimestamp !== null);
    result.rawOffsetGrowthMs = result.outputTimestampAvailable
      ? result.offsets.at(-1).videoMinusAudioOutputEstimateMs - result.offsets[0].videoMinusAudioOutputEstimateMs : null;
    result.offsetGrowthMs = result.outputTimestampAvailable
      ? result.offsets.at(-1).sourceAdjustedOffsetEstimateMs - result.offsets[0].sourceAdjustedOffsetEstimateMs : null;
    const percentile = (values, p) => values.filter(Number.isFinite).sort((a, b) => a - b)[Math.ceil(values.filter(Number.isFinite).length * p) - 1] ?? null;
    result.bursts = [0, 1].map(burst => {
      const rows = result.offsets.slice(burst * 5, burst * 5 + 5);
      return { burst, rawMedianMs: percentile(rows.map(row => row.videoMinusAudioOutputEstimateMs), .5),
        rawP95AbsMs: percentile(rows.map(row => row.videoMinusAudioOutputEstimateMs === null ? null : Math.abs(row.videoMinusAudioOutputEstimateMs)), .95),
        correctedMedianMs: percentile(rows.map(row => row.sourceAdjustedOffsetEstimateMs), .5),
        correctedP95AbsMs: percentile(rows.map(row => row.sourceAdjustedOffsetEstimateMs === null ? null : Math.abs(row.sourceAdjustedOffsetEstimateMs)), .95),
        contentClockAgeP95Ms: percentile(rows.map(row => row.contentClockAgeMs), .95) };
    });
    result.rawBurstMedianGrowthMs = result.outputTimestampAvailable ? result.bursts[1].rawMedianMs - result.bursts[0].rawMedianMs : null;
    result.correctedBurstMedianGrowthMs = result.outputTimestampAvailable ? result.bursts[1].correctedMedianMs - result.bursts[0].correctedMedianMs : null;
    const mappingOffsets = audio.filter(row => row.outputTimestamp).map(row => row.outputTimestamp.performanceTime - row.outputTimestamp.contextTime * 1000);
    result.observedUncertainty = { receiverSampleMs: 1000 / result.observation.sampleRate,
      sourceSampleMs: 1000 / result.source.sampleRate,
      receiverQuantumMs: Math.max(...audio.map(row => row.renderQuantumFrames / row.sampleRate * 1000)),
      rVFCMaxGapMs: result.observation.maxCallbackGapMs,
      outputClockMappingOffsetRangeMs: mappingOffsets.length ? Math.max(...mappingOffsets) - Math.min(...mappingOffsets) : null,
      physicalSystematicError: 'uncalibrated; no invented millisecond bound',
      interpretation: 'Observed sample/quantum/rVFC/mapping variability accompanies raw and corrected estimates; no physical or GPU scanout guarantee. Large raw offset or drift is not excused by source-phase correction.' };
    result.adoptionEligibility = {
      adoptionPass: null, probeCompletenessOnly: result.complete,
      clockTransformVerified: result.offsets.every(row => Number.isFinite(row.contentClockAgeMs)),
      outputTimestampSamples: audio.filter(row => row.outputTimestamp !== null).length,
      nativeTimingCoverage: { early: result.received.presentationObservation.metadataAvailability,
        late: result.lateReceived.presentationObservation.metadataAvailability },
      decodedDimensionsStableWithinRun: [result.lateDecodedBefore, result.decodedAfter]
        .every(value => JSON.stringify(value) === JSON.stringify(result.decodedBefore)),
      measuredFps: { early: { capture: result.sent.frames, receive: result.received.framesReceived,
        video: result.received.presentedFps, surface: result.received.suppliedFps },
        late: { capture: result.lateSent.frames, receive: result.lateReceived.framesReceived,
          video: result.lateReceived.presentedFps, surface: result.lateReceived.suppliedFps } },
      sourcePhaseAgreementEvaluated: false,
      unjudgedReasons: ['Baseline/candidate relative comparison is not performed by this single-arm test',
        'Native captureTime meaning and coverage must match across arms before comparison',
        'Source epoch-extrapolated versus near-audio-clock phase disagreement is recorded but not evaluated'],
      measurementLimits: ['Source audio render-head quantization is not an absolute clock guarantee',
        'Physical systematic error is uncalibrated; this is a limitation, not a new owner-device development gate'],
      engineeringScreen: { ageP95MaxMs: 120, minimumAgeImprovementMs: 50, correctedOffsetMedianAndP95AbsMaxMs: 40,
        rawOffsetAndDriftMustRemainAcceptable: true, minimumDriftSeparationSeconds: 60 },
    };
    result.actualBurstFlashStartDifferenceMs = source[5].flashPerformanceMs - source[0].flashPerformanceMs;
    assert.ok(result.actualBurstFlashStartDifferenceMs >= 60_000 && result.metrologyWindowStartDifferenceMs >= 60_000);
    t.diagnostic(JSON.stringify({ syncGroups: result.syncGroups, complete: result.complete,
      outputTimestampAvailable: result.outputTimestampAvailable, offsetGrowthMs: result.offsetGrowthMs,
      decodedBefore: result.decodedBefore, decodedAfter: result.decodedAfter }));
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    await sender.waitForFunction(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')
      && window.captureFixture.audioSources.every(row => row.context.state === 'closed'));
    await viewer.waitForFunction(() => window.monitorSound.sourceReferences().every(row => row.context.state === 'closed'));
    result.mediaCleanupObserved = true;
  } finally {
    if (observing) result.partialObservation = await viewer.evaluate(stopAVSyncObservation).catch(() => null);
    if (!result.source) result.source = await sender.evaluate(stopAVSyncSource).catch(() => null);
    result.finalDiagnostic = await audioDiagnostic(sender, viewer);
    await sender.evaluate(() => window.avClockChannel?.close()).catch(() => {});
    await viewer.evaluate(() => window.avClockChannel?.close()).catch(() => {});
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-av-sync-probe.json'), `${JSON.stringify(result, null, 2)}\n`);
    await context.close();
  }
});

test('native pause and play retain portrait hit bounds and release obsolete video textures', { timeout }, async t => {
  const sender = await newPage();
  const viewer = await newPage();
  const observations = {};
  async function pointerHits(points) {
    const hits = [];
    for (const point of points) {
      await viewer.mouse.move(point.x, point.y);
      await viewer.evaluate(() => {
        window.monitorPointerId = null;
        document.addEventListener('pointerdown', event => { window.monitorPointerId = event.pointerId; }, { once: true, capture: true });
      });
      try {
        await viewer.mouse.down();
        hits.push(await viewer.evaluate(() => document.querySelector('canvas.coast-view').hasPointerCapture(window.monitorPointerId)));
      } finally {
        await viewer.mouse.up();
      }
    }
    return hits;
  }
  try {
    await sender.addInitScript(installSyntheticCapture);
    await sender.addInitScript(observePeers);
    await viewer.addInitScript(observePeers);
    await viewer.addInitScript(observeVideoTextures);
    await sender.goto(new URL('?monitor=sender', url).href);
    await sender.evaluate(() => { Object.assign(window.captureFixture, { mode: 'video-only', width: 180, height: 320 }); });
    await viewer.goto(url.href);
    await closeWorkspace(viewer);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 0, [180, 320]);
    const original = await screenPixels(viewer, 'monitor-portrait-before-pause');
    observations.originalFrame = original;
    assert.ok(original.count > 2_000 && Math.abs(original.width / original.height - 180 / 320) < .08);
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.edit').click();
    await uiControl(viewer, 'monitor.placement.mode').selectOption('move');
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await viewer.waitForFunction(() => {
      const bar = document.querySelector('.exploration-edit-bar');
      return !document.querySelector('dialog.exploration-workspace')?.open
        && bar && !bar.hidden && bar.querySelector(':scope > .exploration-workspace-body')
        && document.querySelector('canvas.coast-view')?.classList.contains('monitor-editing')
        && document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value === 'move'
        && document.pointerLockElement === null;
    });
    await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const layoutScreenshot = await viewer.screenshot({
      ...(screenshotDirectory ? { path: join(screenshotDirectory, 'monitor-portrait-hit-layout.png') } : {}),
      fullPage: true, scale: 'css',
    });
    observations.hitLayout = await viewer.evaluate(async ({ original, encoded }) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const sample = document.createElement('canvas');
      sample.width = bitmap.width; sample.height = bitmap.height;
      const context = sample.getContext('2d'); context.drawImage(bitmap, 0, 0); bitmap.close();
      const image = context.getImageData(0, 0, sample.width, sample.height);
      const neighbourhood = point => [-2, 0, 2].flatMap(dy => [-2, 0, 2].map(dx => {
        const x = Math.round(point.x + dx), y = Math.round(point.y + dy), offset = (y * image.width + x) * 4;
        return { canvas: Boolean(document.elementFromPoint(x, y)?.matches('canvas.coast-view')),
          sourcePixel: image.data[offset] >= 180 && image.data[offset + 1] <= 60 && image.data[offset + 2] >= 145 };
      }));
      const offsets = [0, -.1, .1, -.2, .2, -.3, .3, -.4, .4];
      const rows = offsets.map(offset => ({ offset, points: [0, -.42, .42, -.7, .7].map(x => {
        const point = { x: original.x + original.width * x, y: original.y + original.height * offset };
        const element = document.elementFromPoint(point.x, point.y);
        const nearby = neighbourhood(point);
        return { ...point, canvas: Boolean(element?.matches('canvas.coast-view')), targetTag: element?.tagName,
          command: element?.closest('[data-ui-control]')?.dataset.uiControl,
          canvasNeighbourCount: nearby.filter(value => value.canvas).length,
          visibleSourceNeighbourCount: nearby.filter(value => value.canvas && value.sourcePixel).length };
      }) }));
      for (const row of rows) {
        row.insideCanvasCount = row.points.slice(0, 3).filter(point => point.canvas).length;
        row.outsideCanvasCount = row.points.slice(3).filter(point => point.canvas).length;
      }
      const internalExposure = [.15, .5, .85].flatMap(y => [.15, .5, .85].map(x => {
        const point = { x: original.x + original.width * (x - .5), y: original.y + original.height * (y - .5) };
        const nearby = neighbourhood(point);
        return { ...point, canvasNeighbourCount: nearby.filter(value => value.canvas).length,
          visibleSourceNeighbourCount: nearby.filter(value => value.canvas && value.sourcePixel).length };
      }));
      const rectangles = ['canvas.coast-view', 'dialog.exploration-workspace', '.exploration-edit-bar',
        '.exploration-hud', '.exploration-edit-bar > .exploration-workspace-body'].map(selector => {
        const element = document.querySelector(selector), box = element.getBoundingClientRect(), style = getComputedStyle(element);
        return { selector, x: box.x, y: box.y, width: box.width, height: box.height, hidden: element.hidden,
          display: style.display, visibility: style.visibility, pointerEvents: style.pointerEvents };
      });
      return { rows, rectangles, internalExposure, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
        dialogOpen: document.querySelector('dialog.exploration-workspace').open,
        bodyInEditBar: Boolean(document.querySelector('.exploration-edit-bar > .exploration-workspace-body')),
        canvasEditing: document.querySelector('canvas.coast-view').classList.contains('monitor-editing'),
        pointerLocked: document.pointerLockElement !== null,
        selected: rows.find(row => row.points.every(point => point.canvas && point.canvasNeighbourCount === 9)
          && row.points.slice(0, 3).every(point => point.visibleSourceNeighbourCount === 9)) ?? null,
        mode: document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value };
    }, { original, encoded: layoutScreenshot.toString('base64') });
    assert.equal(observations.hitLayout.mode, 'move');
    assert.ok(observations.hitLayout.selected,
      'The completed placement mode must expose one actual canvas row through the portrait surface');
    const points = observations.hitLayout.selected.points.map(({ x, y }) => ({ x, y }));
    observations.regressionSensitivity = {
      axis: 'one selected exposed horizontal line only; vertical bounds are covered separately by CPU pose tests',
      selectedY: points[0].y,
      aspect: 180 / 320, transientDefaultAspect: 16 / 9,
      outsidePointsWithinDefaultWidth: points.slice(3).every(point => Math.abs(point.x - original.x) < original.height * (16 / 9) / 2),
    };
    assert.equal(observations.regressionSensitivity.outsidePointsWithinDefaultWidth, true);
    observations.beforeHits = await pointerHits(points);
    assert.deepEqual(observations.beforeHits, [true, true, true, false, false]);
    observations.beforeTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.ok(observations.beforeTextures.some(row => !row.deleted && row.submissions > 0));
    await viewer.locator(videoSelector).evaluate(video => {
      window.pausedMonitorStream = video.srcObject;
      video.pause();
    });
    await viewer.waitForFunction(() => window.monitorTextureObservation.read().every(row => row.deleted));
    observations.pausedHits = await pointerHits(points);
    observations.pausedPixels = await screenPixels(viewer, 'monitor-portrait-paused-status');
    observations.pausedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.deepEqual(observations.pausedHits, observations.beforeHits, 'Native pause preserves the fitted hit rectangle');
    assert.equal(observations.pausedPixels.count, 0, 'Pause displays status instead of a stale source frame');
    await viewer.locator(videoSelector).evaluate(video => video.play());
    await waitForVideo(viewer, 0, [180, 320]);
    observations.resumedHits = await pointerHits(points);
    observations.resumedPixels = await screenPixels(viewer, 'monitor-portrait-resumed');
    observations.resumedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    assert.deepEqual(observations.resumedHits, observations.beforeHits);
    for (const key of ['x', 'y', 'width', 'height']) {
      assert.ok(Math.abs(observations.resumedPixels[key] - original[key]) <= 4, `Pause/play preserves projected ${key}`);
    }
    assert.equal(await viewer.locator(videoSelector).evaluate(video => video.srcObject === window.pausedMonitorStream
      && video.srcObject.getTracks().every(track => track.readyState === 'live')), true);
    assert.ok(observations.resumedTextures.some(row => !row.deleted && row.submissions > 0));
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    await viewer.waitForFunction(() => window.monitorTextureObservation.read().every(row => row.deleted));
    assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getTracks().every(track => track.readyState === 'ended')
      && window.monitorPeers.every(peer => peer.signalingState === 'closed')), true);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.every(peer => peer.signalingState === 'closed')), true);
    assert.equal((await screenPixels(viewer, 'monitor-portrait-stopped')).count, 0);
    observations.stoppedTextures = await viewer.evaluate(() => window.monitorTextureObservation.read());
    // A short native render window verifies that disposal is not followed by more video uploads.
    await viewer.evaluate(() => new Promise(resolve => {
      let remaining = 5;
      const next = () => --remaining ? requestAnimationFrame(next) : resolve();
      requestAnimationFrame(next);
    }));
    assert.deepEqual(await viewer.evaluate(() => window.monitorTextureObservation.read()), observations.stoppedTextures);
    t.diagnostic('portrait native pause/play: stable hit map, status pixels, texture disposal, live resume and explicit stop passed');
  } finally {
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-playback-stability.json'), `${JSON.stringify(observations, null, 2)}\n`);
    await sender.context().close();
    await viewer.context().close();
  }
});

// Exercise the production diagnostics: one three-second interval includes transport,
// video composition, the main-camera surface draw and distinct VideoTexture versions.
async function measurePipelinePage(page) {
  const sender = new URL(page.url()).searchParams.get('monitor') === 'sender';
  if (sender) {
    const details = page.locator('details').filter({ has: page.locator('[data-monitor-measure-video]') });
    if (!(await details.evaluate(node => node.open))) await details.locator('summary').click();
  } else {
    await openPurpose(page, 'watch');
    await requireView(page, 'watch.session');
  }
  const selectors = sender
    ? { control: '[data-monitor-measure-video]', output: '[data-monitor-video-statistics]' }
    : { control: '[data-ui-control="monitor.video.measure"]', output: '[data-ui-command-status="monitor.video.measure"]' };
  return page.evaluate(async selectors => {
    const control = document.querySelector(selectors.control);
    const output = document.querySelector(selectors.output);
    const started = Date.now();
    const video = document.querySelector('[data-monitor-video]');
    const peer = window.monitorPeers.find(peer => peer.connectionState === 'connected');
    const observeStats = async () => {
      if (!peer) return null;
      const result = {};
      const names = ['timestamp', 'frames', 'framesEncoded', 'framesSent', 'framesReceived', 'framesDecoded',
        'totalEncodeTime', 'totalPacketSendDelay', 'packetsSent', 'jitterBufferDelay', 'jitterBufferTargetDelay',
        'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'totalProcessingDelay', 'totalDecodeTime',
        'freezeCount', 'totalFreezesDuration', 'frameWidth', 'frameHeight', 'width', 'height'];
      const report = await peer.getStats();
      report.forEach(row => {
        if (['audio', 'video'].includes(row.kind) && ['outbound-rtp', 'inbound-rtp'].includes(row.type)) {
          const nativeCodec = report.get(row.codecId);
          if (nativeCodec) {
            const safe = { ...(typeof nativeCodec.mimeType === 'string' ? { mimeType: nativeCodec.mimeType } : {}),
              ...(Number.isFinite(nativeCodec.clockRate) ? { clockRate: nativeCodec.clockRate } : {}),
              ...(Number.isFinite(nativeCodec.channels) ? { channels: nativeCodec.channels } : {}) };
            result.codecs ??= { audio: [], video: [] };
            if (!result.codecs[row.kind].some(value => JSON.stringify(value) === JSON.stringify(safe))) result.codecs[row.kind].push(safe);
          }
        }
        if (row.kind !== 'video' || !['media-source', 'outbound-rtp', 'inbound-rtp'].includes(row.type)) return;
        result[row.type] = Object.fromEntries(names.filter(key => Number.isFinite(row[key])).map(key => [key, row[key]]));
        const codec = report.get(row.codecId);
        if (codec) result[row.type].codec = {
          ...(typeof codec.mimeType === 'string' ? { mimeType: codec.mimeType } : {}),
          ...(Number.isFinite(codec.clockRate) ? { clockRate: codec.clockRate } : {}),
          ...(Number.isFinite(codec.channels) ? { channels: codec.channels } : {}),
        };
      });
      return result;
    };
    const directStatsBefore = await observeStats();
    const observationStarted = performance.now();
    const domQualityBefore = video?.getVideoPlaybackQuality?.();
    let firstObservation;
    let lastObservation;
    let observationCallbacks = 0;
    let observationHandle;
    const metadataAvailability = { captureTime: 0, receiveTime: 0, processingDuration: 0 };
    const captureAges = [], receiveAges = [];
    const observe = (now, metadata) => {
      const frame = { now, frames: metadata.presentedFrames };
      firstObservation ??= frame;
      lastObservation = frame;
      ++observationCallbacks;
      for (const key of Object.keys(metadataAvailability)) {
        if (Number.isFinite(metadata[key])) ++metadataAvailability[key];
      }
      if (Number.isFinite(metadata.expectedDisplayTime) && Number.isFinite(metadata.captureTime)) {
        captureAges.push(metadata.expectedDisplayTime - metadata.captureTime);
      }
      if (Number.isFinite(metadata.expectedDisplayTime) && Number.isFinite(metadata.receiveTime)) {
        receiveAges.push(metadata.expectedDisplayTime - metadata.receiveTime);
      }
      observationHandle = video.requestVideoFrameCallback(observe);
    };
    if (video) observationHandle = video.requestVideoFrameCallback(observe);
    control.click();
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { observer.disconnect(); reject(new Error('Video measurement did not complete')); }, 10_000);
      const observer = new MutationObserver(() => {
        if (control.disabled) return;
        clearTimeout(timer);
        observer.disconnect();
        resolve();
      });
      observer.observe(control, { attributes: true });
    });
    const observationEnded = performance.now();
    const domQualityAfter = video?.getVideoPlaybackQuality?.();
    const domQualityObservation = domQualityBefore && domQualityAfter ? { scope: video.hidden ? 'unavailable-for-hidden-webgl-video' : 'visible-dom', totalDelta: domQualityAfter.totalVideoFrames - domQualityBefore.totalVideoFrames, droppedDelta: domQualityAfter.droppedVideoFrames - domQualityBefore.droppedVideoFrames } : undefined;
    if (observationHandle !== undefined) video.cancelVideoFrameCallback(observationHandle);
    const presentationObservation = video ? {
      elapsedMs: observationEnded - observationStarted, callbacks: observationCallbacks,
      firstDelayMs: firstObservation ? firstObservation.now - observationStarted : undefined,
      lastGapMs: lastObservation ? observationEnded - lastObservation.now : undefined,
      frameSpan: firstObservation && lastObservation ? lastObservation.frames - firstObservation.frames + 1 : 0,
      metadataAvailability,
      captureAgeRangeMs: captureAges.length ? [Math.min(...captureAges), Math.max(...captureAges)] : null,
      receiveAgeRangeMs: receiveAges.length ? [Math.min(...receiveAges), Math.max(...receiveAges)] : null,
      captureAgeP95Ms: captureAges.length ? captureAges.slice().sort((a, b) => a - b)[Math.floor((captureAges.length - 1) * .95)] : null,
      receiveAgeP95Ms: receiveAges.length ? receiveAges.slice().sort((a, b) => a - b)[Math.floor((receiveAges.length - 1) * .95)] : null,
    } : undefined;
    const directStatsAfter = await observeStats();
    const directStageMs = {};
    for (const [type, numerator, denominator, output] of [
      ['outbound-rtp', 'totalEncodeTime', 'framesEncoded', 'encodeMs'],
      ['outbound-rtp', 'totalPacketSendDelay', 'packetsSent', 'packetSendWaitMs'],
      ['inbound-rtp', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferMs'],
      ['inbound-rtp', 'jitterBufferTargetDelay', 'jitterBufferEmittedCount', 'jitterBufferTargetMs'],
      ['inbound-rtp', 'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'jitterBufferMinimumMs'],
      ['inbound-rtp', 'totalProcessingDelay', 'framesDecoded', 'receiveToDecodeMs'],
      ['inbound-rtp', 'totalDecodeTime', 'framesDecoded', 'decodeMs'],
    ]) {
      const before = directStatsBefore?.[type], after = directStatsAfter?.[type];
      if (!before || !after || ![before[numerator], after[numerator], before[denominator], after[denominator]].every(Number.isFinite)) continue;
      const count = after[denominator] - before[denominator], seconds = after[numerator] - before[numerator];
      if (count > 0 && seconds >= 0) directStageMs[output] = seconds * 1000 / count;
    }
    const text = output.textContent;
    const measured = JSON.parse(output.dataset.monitorVideoMeasurement ?? 'null');
    if (!measured) throw new Error('Raw video measurement is unavailable');
    const canvas = document.querySelector('canvas');
    const gl = canvas?.getContext('webgl2');
    const extension = gl?.getExtension('WEBGL_debug_renderer_info');
    const renderer = extension ? gl.getParameter(extension.UNMASKED_RENDERER_WEBGL) : '';
    const placementBar = document.querySelector('.exploration-edit-bar');
    const passiveUIState = { canvasEditing: Boolean(canvas?.classList.contains('monitor-editing')),
      placementBarHidden: placementBar?.hidden ?? null,
      placementBarDisplay: placementBar ? getComputedStyle(placementBar).display : null,
      dialogOpen: document.querySelector('dialog.exploration-workspace')?.open ?? null,
      pointerLocked: document.pointerLockElement !== null };
    const graphicsApi = /metal/i.test(renderer) ? 'Metal' : /vulkan/i.test(renderer) ? 'Vulkan' : /opengl/i.test(renderer) ? 'OpenGL' : /d3d/i.test(renderer) ? 'D3D' : 'unknown';
    const backend = /swiftshader|software|llvmpipe/i.test(renderer) ? 'software'
      : /metal|apple|nvidia|amd|intel/i.test(renderer) ? 'hardware' : 'unknown';
    return {
      started, elapsedMs: Date.now() - started, visibility: document.visibilityState, backend, graphicsApi,
      presentationObservation, domQualityObservation, directStatsBefore, directStatsAfter, directStageMs, passiveUIState,
      frames: measured.captureFps, framesEncoded: measured.encodedFps, framesSent: measured.sentFps,
      framesReceived: measured.receivedFps, framesDecoded: measured.decodedFps, presentedFps: measured.presentedFps,
      renderedFps: measured.renderedFps, suppliedFps: measured.suppliedFps, uploadFps: measured.uploadFps, playbackPresentedFps: measured.playbackPresentedFps, playbackDroppedFps: measured.playbackDroppedFps, raw: measured,
      surface: text.includes('（浮遊面）') ? 'floating' : text.includes('（テレビ面）') ? 'television' : 'unavailable',
    };
  }, selectors);
}

test('60fps HD native metadata separates measured delay from frame throughput', {
  timeout: 120_000, skip: process.env.MONITOR_STABILITY_PHASE1 !== '1',
}, async t => {
  const results = [];
  for (const resolution of [[1920, 1080], [3840, 2160]]) {
    const sender = await newPage();
    const viewer = await newPage();
    try {
      await sender.addInitScript(installSyntheticCapture);
      await sender.addInitScript(observePeers);
      await viewer.addInitScript(observePeers);
      await sender.goto(new URL('?monitor=sender', url).href);
      await sender.evaluate(resolution => {
        Object.assign(window.captureFixture, { frameRate: 60, width: resolution[0], height: resolution[1] });
      }, resolution);
      await viewer.goto(url.href);
      await setQuality(viewer, 'light');
      await closeWorkspace(viewer);
      await openView(viewer, 'watch.display');
      await uiControl(viewer, 'monitor.display.visibility').click();
      await requestPairing(sender, viewer);
      await button(sender, 'この視聴先を許可').click();
      await waitForVideo(viewer, 1, null);
      // Fixed preparation is an experimental condition, not an achieved-fps assertion.
      await new Promise(resolve => setTimeout(resolve, 10_000));
      const capture = await sender.evaluate(() => {
        const track = window.captureFixture.streams[0].getVideoTracks()[0];
        const { width, height, frameRate } = track.getSettings();
        return { canvas: [track.canvas.width, track.canvas.height], track: { width, height, frameRate } };
      });
      const [sent, received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
      const decodedResolution = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
      const result = { resolution, requestedFps: 60, warmupSeconds: 10, capture, decodedResolution,
        buildCase: process.env.MONITOR_TEST_CASE ?? 'default', dist: process.env.MONITOR_TEST_DIST ?? 'dist',
        viewport, quality: 'light', content: 'solid field with an 18x22 moving marker',
        sent, received, browser: browser.version(),
        delayScope: 'browser WebRTC capture-time estimate and local receive-time metadata; not independent source pixels or physical display' };
      results.push(result);
      assert.deepEqual(capture.canvas, resolution);
      assert.ok(received.framesReceived > 0 && received.framesDecoded > 0 && received.presentedFps > 0);
      assert.ok(received.renderedFps > 0 && received.suppliedFps > 0);
      assert.ok(received.presentationObservation.callbacks > 0);
      t.diagnostic(JSON.stringify({ resolution, captureFps: sent.frames, receivedFps: received.framesReceived,
        suppliedFps: received.suppliedFps, metadataAvailability: received.presentationObservation.metadataAvailability,
        captureToDisplayEstimateP95Ms: received.raw.captureToDisplayEstimateP95Ms ?? null,
        receiveToDisplayP95Ms: received.raw.receiveToDisplayP95Ms ?? null,
        jitterBufferMs: received.raw.jitterBufferMs ?? null }));
      await button(sender, '共有を停止').click();
      await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    } finally {
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-hd-delay-metadata.json'), `${JSON.stringify({ results }, null, 2)}\n`);
      await sender.context().close();
      await viewer.context().close();
    }
  }
});

test('15 30 and 60fps inputs are measured separately across the native video pipeline', { timeout: 120_000 }, async t => {
  const resolution = (process.env.MONITOR_FRAME_SIZE ?? '320x180').split('x').map(Number);
  assert.ok(resolution.length === 2 && resolution.every(value => Number.isSafeInteger(value) && value > 0 && value <= 3840), 'frame fixture dimensions must be valid');
  const results = [];
  for (const inputFps of [15, 30, 60]) {
    const sender = await newPage();
    const viewer = await newPage();
    try {
      await sender.addInitScript(installSyntheticCapture);
      await sender.addInitScript(observePeers);
      await viewer.addInitScript(observePeers);
      await sender.goto(new URL('?monitor=sender', url).href);
      await viewer.goto(url.href);
      await sender.evaluate(({ fps, resolution }) => {
        Object.assign(window.captureFixture, { frameRate: fps, width: resolution[0], height: resolution[1] });
      }, { fps: inputFps, resolution });
      await closeWorkspace(viewer);
      await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
      await requestPairing(sender, viewer);
      await button(sender, 'この視聴先を許可').click();
      await waitForVideo(viewer, 1, null);
      const captureGeometry = await sender.evaluate(() => {
        const track = window.captureFixture.streams[0].getVideoTracks()[0];
        const settings = track.getSettings();
        return {
          canvas: track.canvas instanceof HTMLCanvasElement ? [track.canvas.width, track.canvas.height] : null,
          settings: [settings.width, settings.height], frameRate: settings.frameRate,
          requestedFrameRate: window.captureFixture.options.video.frameRate,
        };
      });
      assert.deepEqual(captureGeometry.canvas, resolution, 'the actual canvas pixel dimensions must remain identical across rates');
      assert.deepEqual(captureGeometry.settings, resolution, 'native track settings must agree with the actual canvas');
      // Allow the encoder's initial ramp and ICE setup to settle before using cumulative counters.
      const warmupSeconds = Number(process.env.MONITOR_FRAME_WARMUP_SECONDS ?? 2);
      assert.ok(Number.isFinite(warmupSeconds) && warmupSeconds >= 0 && warmupSeconds <= 30);
      // Fixed warm-up is an explicit measurement condition, not a readiness substitute.
      await new Promise(resolve => setTimeout(resolve, warmupSeconds * 1000));
      const encoder = await sender.evaluate(async () => {
        const peer = window.monitorPeers[0];
        const sender = peer.getSenders().find(sender => sender.track.kind === 'video');
        const params = sender.getParameters();
        const stats = await peer.getStats();
        const report = { encodings: params.encodings.map(row => ({
          maxFramerate: row.maxFramerate, scaleResolutionDownBy: row.scaleResolutionDownBy,
          maxBitrate: row.maxBitrate, active: row.active,
        })), source: [], outbound: [] };
        stats.forEach(row => {
          if (row.kind !== 'video') return;
          if (row.type === 'media-source') report.source.push({ width: row.width, height: row.height, framesPerSecond: row.framesPerSecond });
          if (row.type === 'outbound-rtp') report.outbound.push({ codec: stats.get(row.codecId)?.mimeType, width: row.frameWidth, height: row.frameHeight,
            framesPerSecond: row.framesPerSecond, qualityLimitation: row.qualityLimitationReason,
            qualityLimitationDurations: row.qualityLimitationDurations, targetBitrate: row.targetBitrate, powerEfficientEncoder: row.powerEfficientEncoder });
        });
        const paints = window.captureFixture.paintTimes;
        const deltas = paints.slice(1).map((time, index) => time - paints[index]).sort((a, b) => a - b);
        report.paintCadence = deltas.length ? { samples: deltas.length, minMs: deltas[0], medianMs: deltas[Math.floor(deltas.length / 2)], maxMs: deltas.at(-1) } : null;
        return report;
      });
      const [sent, received] = await Promise.all([measurePipelinePage(sender), measurePipelinePage(viewer)]);
      const stages = { capture: sent.frames, encode: sent.framesEncoded, send: sent.framesSent, receive: received.framesReceived, decode: received.framesDecoded, videoComposition: received.presentedFps, surfaceSupply: received.suppliedFps };
      const frameWindowTolerance = 1000 / Math.min(sent.raw.durationMs, received.raw.durationMs, received.raw.presentationDurationMs);
      const target60Compatible = inputFps === 60 ? Object.values(stages).every(value => Number.isFinite(value) && Math.abs(value - 60) <= frameWindowTolerance) : undefined;
      const decodedResolution = await viewer.locator(videoSelector).evaluate(video => [video.videoWidth, video.videoHeight]);
      const result = { inputFps, resolution, captureGeometry, decodedResolution, encoder, warmupSeconds, durationMs: 3000, startSkewMs: Math.abs(sent.started - received.started), sent, received, stages, frameWindowTolerance, target60Compatible };
      results.push(result);
      if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-frame-rates.json'), `${JSON.stringify({ browser: browser.version(), results }, null, 2)}\n`);
      t.diagnostic(JSON.stringify(result));
      assert.ok(sent.frames > inputFps * .65 && sent.frames <= inputFps * 1.2, 'source rate must identify the supplied input');
      assert.ok(sent.framesSent > 0 && received.framesReceived > 0 && received.framesDecoded > 0);
      assert.ok(received.presentedFps > 0 && received.presentedFps <= received.framesDecoded * 1.3);
      assert.equal(received.surface, 'floating');
      assert.ok(received.renderedFps > 0 && received.suppliedFps > 0);
      assert.ok(received.suppliedFps <= received.renderedFps * 1.1, 'reflections and extra passes must not be counted as displayed frames');
      if (inputFps === 60 && process.env.MONITOR_REQUIRE_60_FPS === '1') {
        assert.equal(target60Compatible, true, 'every raw measured stage must match60 within one frame per observation window;56fps is not60');
      }
      assert.ok((await screenPixels(viewer)).count > 2_000, 'the actual scene contains the received video texture');
      assert.equal(await sender.evaluate(() => window.monitorPeers[0].getSenders().find(sender => sender.track.kind === 'video').getParameters().encodings[0].maxFramerate), 60);
      assert.equal(await sender.evaluate(() => window.captureFixture.streams[0].getVideoTracks()[0].contentHint), 'motion');
    } finally {
      await sender.context().close();
      await viewer.context().close();
    }
  }
  const high = results.find(row => row.inputFps === 60);
  const low = results.find(row => row.inputFps === 15);
  assert.ok(high.sent.framesSent > low.sent.framesSent * 2, 'the transport must preserve a materially higher rate for the 60fps source');
});
