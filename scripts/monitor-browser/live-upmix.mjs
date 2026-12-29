import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openView, uiControl } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { button, navigateMonitorWithEvidence, newPage, observeMonitorColdStart, screenshotDirectory, url, waitForMonitorColdStart } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

test('live RTC residence upmix measures speaker feeds and retains usable module-failure fallback', { timeout: 180_000 }, async t => {
  const observations = [], startupEvidence = [];
  const persist = async () => {
    if (screenshotDirectory) await Promise.all([
      writeFile(join(screenshotDirectory, 'monitor-residence-upmix-rtc.json'), `${JSON.stringify(observations)}\n`),
      writeFile(join(screenshotDirectory, 'monitor-upmix-rtc-startup.json'), JSON.stringify(startupEvidence)),
    ]);
  };
  try {
    for (const condition of [{ channels: 1, rejectModule: false, holdModule: false },
      { channels: 2, rejectModule: false, holdModule: true }, { channels: 2, rejectModule: true, holdModule: false },
      { channels: 2, rejectModule: false, holdModule: true, beforeRelease: 'mode' },
      { channels: 2, rejectModule: false, holdModule: true, beforeRelease: 'mute' }]) {
      const sender = await newPage(t), viewer = await newPage(t);
      let pageErrors = 0;
      viewer.on('pageerror', () => { pageErrors++; });
      try {
        // One ordered init; use the fixture's supported held hook, never overwrite its read-only picker.
        await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();
(${observePeers.toString()})();
window.captureFixture.mode = 'held'; window.captureFixture.width = 320; window.captureFixture.height = 180;` });
        await viewer.addInitScript(observePeers);
        await viewer.addInitScript(observeAudio);
        await viewer.addInitScript(observeMonitorColdStart);
        await Promise.all([sender.goto(new URL('?monitor=sender', url).href),
          viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href)]);
        const startup = await waitForMonitorColdStart(viewer, 'RTC_COLD_START_PREPARATION_FAILED');
        startupEvidence.push({ condition, phase: 'cold-start-preparation', boundMs: 60_000, actionTimeoutMs: 12_000, ...startup, pageErrors });
        await persist();
        assert.equal(pageErrors, 0, 'cold preparation has no page errors');
        await closeWorkspace(viewer);
        await openView(viewer, 'watch.display');
        await uiControl(viewer, 'monitor.display.target').selectOption('world-screen');
        const observation = { condition, phase: 'capture-pending', source: null, capture: null };
        observations.push(observation);
        const pairing = requestPairing(sender, viewer).then(() => ({ ok: true }), error => ({ ok: false, error }));
        await Promise.race([
          sender.waitForFunction(() => typeof window.captureFixture?.resolveCapture === 'function'),
          pairing.then(outcome => { if (!outcome.ok) throw outcome.error; throw new Error('Held capture was not observed'); }),
        ]);
        observation.source = await sender.evaluate(async ({ channels }) => {
          const fixture = window.captureFixture, stream = fixture.streams.at(-1);
          if (!stream || typeof fixture.resolveCapture !== 'function') throw new Error('Held capture unavailable');
          const context = new AudioContext(), destination = context.createMediaStreamDestination();
          destination.channelCount = channels; destination.channelCountMode = 'explicit'; destination.channelInterpretation = 'discrete';
          const source = context.createBufferSource(), buffer = context.createBuffer(channels, context.sampleRate, context.sampleRate);
          const level = 10 ** (-12 / 20);
          for (let channel = 0; channel < channels; channel++) {
            const values = buffer.getChannelData(channel);
            for (let frame = 0; frame < values.length; frame++) {
              const time = frame / context.sampleRate;
              values[frame] = level * (.6 * Math.sin(2 * Math.PI * 1000 * time)
                + .25 * Math.sin(2 * Math.PI * (channel ? 1277 : 733) * time) + .15 * Math.sin(2 * Math.PI * 40 * time));
            }
          }
          source.buffer = buffer; source.loop = true; source.connect(destination); source.start();
          await context.resume();
          if (context.state !== 'running') throw new Error('Native fixture audio did not resume');
          const track = destination.stream.getAudioTracks()[0], settings = track.getSettings.bind(track);
          const nativeMetadataChannels = settings().channelCount ?? null;
          window.upmixCapture = { context, source, sourceChannels: channels, nativeMetadataChannels };
          Object.defineProperty(track, 'getSettings', { value: () => ({ ...settings(), channelCount: 6 }) });
          stream.addTrack(track);
          track.addEventListener('ended', () => { source.stop(); void context.close(); }, { once: true });
          const result = { sourceChannels: channels, nativeMetadataChannels, advertisedMetadataChannels: 6,
            captureStartedInGesture: fixture.activeGesture, sourceContextRunning: context.state === 'running',
            sameHeldStream: fixture.streams.at(-1) === stream };
          fixture.resolveCapture(); return result;
        }, condition);
        observation.phase = 'capture-released'; await persist();
        const paired = await pairing; if (!paired.ok) throw paired.error;
        await button(sender, 'この視聴先を許可').click();
        await waitForVideo(viewer, 1);
        await viewer.evaluate(({ rejectModule, holdModule }) => {
          window.monitorSound.rejectSurroundModule = rejectModule; window.monitorSound.holdSurroundModule = holdModule;
          window.monitorSound.pinSurroundModuleRejection = rejectModule;
        }, condition);
        await openView(viewer, 'watch.sound');
        await uiControl(viewer, 'monitor.audio.toggle').click();
        const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
        await mode.selectOption('surround');
        let moduleTransition, counterexample;
        if (condition.holdModule && !condition.beforeRelease) {
          await viewer.waitForFunction(() => typeof window.monitorSound.releaseSurroundModule === 'function'
            && window.monitorSound.surroundReferences()[0]?.node instanceof GainNode
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const began = await viewer.evaluate(() => window.monitorSound.beginSurroundTransition());
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .75, began);
          const released = await viewer.evaluate(() => {
            const time = window.monitorSound.markSurroundTransitionRelease(); window.monitorSound.releaseSurroundModule(); return time;
          });
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.surroundReferences()[0].context.currentTime > time + .15, released);
          moduleTransition = await viewer.evaluate(() => window.monitorSound.finishSurroundTransition());
          const windowFrames = Math.max(1, Math.round(moduleTransition.sampleRate * .002));
          const envelope = channels => {
            const values = [];
            for (let frame = 0; frame + windowFrames <= channels[0].length; frame += windowFrames) {
              let sum = 0;
              for (const data of channels) for (let i = frame; i < frame + windowFrames; i++) sum += data[i] ** 2;
              values.push(Math.sqrt(sum / (windowFrames * channels.length)));
            }
            return values;
          };
          moduleTransition.dips = Object.fromEntries(['source', 'ears'].map(scope => {
            const baseline = envelope(moduleTransition.baseline[scope]).slice(-Math.ceil(.2 / .002)).sort((a, b) => a - b);
            const stableRms = baseline[Math.floor(baseline.length / 2)];
            const values = envelope(moduleTransition.pcm[scope]);
            const visibleStart = moduleTransition.finished - moduleTransition.pcm[scope][0].length / moduleTransition.sampleRate;
            const available = stableRms > 1e-8 && visibleStart <= moduleTransition.releaseTime - .05
              && moduleTransition.finished >= moduleTransition.releaseTime + .1 && values.every(Number.isFinite);
            let maximum = 0, run = 0;
            for (let index = 0; index < values.length; index++) {
              const time = visibleStart + index * windowFrames / moduleTransition.sampleRate;
              if (time < moduleTransition.releaseTime - 128 / moduleTransition.sampleRate) continue;
              run = values[index] < stableRms / 2 ? run + 1 : 0; maximum = Math.max(maximum, run);
            }
            return [scope, { available, stableRms, visibleStart, longestDipMs: available ? maximum * windowFrames / moduleTransition.sampleRate * 1000 : null,
              thresholdRatio: .5, envelopeMs: windowFrames / moduleTransition.sampleRate * 1000,
              timeAlignmentUncertaintyMs: 128 / moduleTransition.sampleRate * 1000 }];
          }));
          const events = moduleTransition.automation;
          const downIndex = events.findIndex(event => event.method === 'linearRampToValueAtTime' && event.args[0] === 0);
          const upIndex = events.findIndex((event, index) => index > downIndex && event.method === 'linearRampToValueAtTime' && event.args[0] === 1);
          const downStart = events.slice(0, downIndex).reverse().find(event => event.method === 'setValueAtTime');
          const upStart = events.slice(downIndex + 1, upIndex).reverse().find(event => event.method === 'setValueAtTime');
          const down = events[downIndex], up = events[upIndex];
          moduleTransition.scheduledRecoveryMs = down && up && downStart ? (up.args[1] - downStart.args[1]) * 1000 : null;
          moduleTransition.fadeDownMs = down && downStart ? (down.args[1] - downStart.args[1]) * 1000 : null;
          moduleTransition.fadeUpMs = up && upStart ? (up.args[1] - upStart.args[1]) * 1000 : null;
          observations.push({ lateModuleTransition: moduleTransition });
          assert.ok(moduleTransition.scheduledRecoveryMs !== null && moduleTransition.scheduledRecoveryMs <= 50,
            'the actual scheduled fade and return fit the frozen 50ms native bound');
          assert.ok(moduleTransition.fadeDownMs > 0 && moduleTransition.fadeDownMs <= 5.1
            && moduleTransition.fadeUpMs > 0 && moduleTransition.fadeUpMs <= 5.1, 'both native scheduled fades retain the 5ms design');
          for (const dip of Object.values(moduleTransition.dips)) {
            assert.equal(dip.available, true, 'the native ring window must contain baseline, switch and recovery');
            assert.ok(dip.longestDipMs <= 50, 'actual source and ear PCM dips stay within 50ms');
          }
        }
        if (condition.beforeRelease) {
          await viewer.waitForFunction(() => typeof window.monitorSound.releaseSurroundModule === 'function'
            && window.monitorSound.surroundReferences()[0]?.node instanceof GainNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const began = await viewer.evaluate(() => window.monitorSound.beginSurroundTransition());
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .75, began);
          const entry = await viewer.evaluate(({ beforeRelease }) => {
            const reference = window.monitorSound.surroundReferences()[0], media = window.monitorSound.sourceReferences()[0];
            window.upmixCounterexample = { node: reference.node, source: media.source, context: media.context,
              stream: media.stream, tracks: media.stream.getTracks(), peer: window.monitorPeers[0] };
            const releaseTime = window.monitorSound.markSurroundTransitionRelease();
            // Both UI dispatch and module release occur in one task; no Playwright timing gap chooses the race.
            if (beforeRelease === 'mode') {
              const control = document.querySelector('[data-ui-control="monitor.audio.mode"]');
              control.value = 'stereo'; control.dispatchEvent(new Event('change', { bubbles: true }));
            } else document.querySelector('[data-ui-control="monitor.audio.toggle"]').click();
            const state = { releaseTime, modeGainAtRelease: reference.mode.gain.value,
              masterGainAtRelease: reference.master.gain.value, sameLegacyAtRelease: window.monitorSound.surroundReferences()[0].node === reference.node,
              controlsAtRelease: window.monitorSound.surroundControlAutomation(),
              dispatchScope: 'Synthetic DOM action through existing visible UI handler and module release in one JS task, not physical input timing' };
            window.monitorSound.releaseSurroundModule(); return state;
          }, condition);
          await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + .3, entry.releaseTime);
          const cancelled = await viewer.evaluate(() => {
            const reference = window.monitorSound.surroundReferences()[0], current = window.monitorSound.sourceReferences()[0];
            const saved = window.upmixCounterexample;
            const detail = document.querySelector('[data-ui-command-status="monitor.audio.toggle"]')?.textContent ?? '';
            return { sameLegacy: reference.node === saved.node && reference.node instanceof GainNode,
              sameSource: current.source === saved.source, sameContext: current.context === saved.context,
              sameStreamTracks: current.stream === saved.stream && current.stream.getTracks().length === saved.tracks.length
                && current.stream.getTracks().every(track => saved.tracks.includes(track) && track.readyState === 'live'),
              samePeer: window.monitorPeers[0] === saved.peer, attachGain: reference.attach.gain.value,
              modeGainAfter: reference.mode.gain.value, masterGainAfter: reference.master.gain.value,
              transitionExplanationVisible: detail.includes('自動拡張への切替を保留'),
              pcm: window.monitorSound.finishSurroundTransition() };
          });
          counterexample = { kind: condition.beforeRelease, entry, cancelled,
            explanationBoundary: 'Inactive stereo/muted UI intentionally omits surround processing detail; reason/wording are source/CPU evidence' };
          observations.push({ counterexample });
          assert.equal(entry.sameLegacyAtRelease, true);
          assert.ok((condition.beforeRelease === 'mode' ? entry.modeGainAtRelease : entry.masterGainAtRelease) > 0,
            'the counterexample is admitted only while its old audible gain is still nonzero');
          assert.equal(cancelled.sameLegacy, true, 'module completion during a user fade keeps the old branch');
          assert.ok(cancelled.sameSource && cancelled.sameContext && cancelled.sameStreamTracks && cancelled.samePeer,
            'cancellation preserves the live source/context/media/peer identity');
          assert.ok(Math.abs(cancelled.attachGain - 1) < 1e-6);
          assert.deepEqual(cancelled.pcm.controlsAutomation, entry.controlsAtRelease, 'module completion leaves existing mode/master reservations intact');
          assert.equal(cancelled.transitionExplanationVisible, false, 'inactive surround detail is not introduced into the stereo/muted UI');
          const target = condition.beforeRelease === 'mode' ? 'mode' : 'master';
          const events = entry.controlsAtRelease.filter(row => row.target === target);
          const ramp = events.find(row => row.method === 'linearRampToValueAtTime' && row.args[0] === 0);
          const start = events.find(row => row.method === 'setValueAtTime');
          assert.ok(ramp && start, 'the actual user fade reservation must be observed');
          const durationMs = (ramp.args[1] - start.args[1]) * 1000;
          counterexample.originalFadeMs = durationMs;
          assert.ok(Math.abs(durationMs - (condition.beforeRelease === 'mode' ? 120 : 80)) < .1,
            'the original 120ms mode or 80ms master fade is preserved');
          const rmsWindow = values => Math.sqrt(values.reduce((sum, value) => sum + value * value, 0) / values.length);
          const sourceRms = cancelled.pcm.pcm.source.map(data => rmsWindow(data.slice(-4096)));
          const earsRms = cancelled.pcm.pcm.ears.map(data => rmsWindow(data.slice(-4096)));
          counterexample.settledSourceRms = sourceRms; counterexample.settledEarsRms = earsRms;
          assert.ok(sourceRms.some(value => value > 1e-5), 'actual source PCM advances through cancellation');
          if (condition.beforeRelease === 'mute') assert.ok(earsRms.every(value => value < .0001), 'the requested master mute reaches actual output PCM');
          else assert.ok(earsRms.some(value => value > 1e-5), 'the requested stereo output remains audible');
          // Retry only after the original audio-time fade end, through the existing explicit UI operation.
          if (condition.beforeRelease === 'mode') await mode.selectOption('surround');
          else await uiControl(viewer, 'monitor.audio.toggle').click();
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98
            && window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
          const recovered = await viewer.evaluate(() => {
            const current = window.monitorSound.sourceReferences()[0], saved = window.upmixCounterexample;
            return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
              && window.monitorPeers[0] === saved.peer;
          });
          counterexample.explicitRetryRecovered = recovered;
          assert.equal(recovered, true, 'explicit retry reaches the real worklet without replacing source or transport');
        }
        await viewer.waitForFunction(({ rejectModule }) => {
          const reference = window.monitorSound.surroundReferences()[0];
          const audio = window.monitorSound.read().find(row => row.hasStream);
          return audio?.surround > .98 && audio.peak > .0001 && reference?.splitter
            && (rejectModule ? reference.node instanceof GainNode : reference.node instanceof AudioWorkletNode && reference.formats.length);
        }, condition);
        const initialTime = await viewer.evaluate(() => window.monitorSound.surroundReferences()[0].context.currentTime);
        await viewer.waitForFunction(time => window.monitorSound.surroundReferences()[0].context.currentTime > time + 1.25, initialTime);
        const capture = await viewer.evaluate(async () => {
          const { context, node, splitter, formats, master } = window.monitorSound.surroundReferences()[0];
          const analysers = Array.from({ length: 6 }, (_, channel) => {
            const analyser = context.createAnalyser(); analyser.fftSize = 8192;
            analyser.channelCount = 1; analyser.channelCountMode = 'explicit'; analyser.channelInterpretation = 'discrete';
            splitter.connect(analyser, channel); return analyser;
          });
          const outputSplit = context.createChannelSplitter(2); master.connect(outputSplit);
          const ears = [0, 1].map(channel => {
            const analyser = context.createAnalyser(); analyser.fftSize = 8192;
            outputSplit.connect(analyser, channel); return analyser;
          });
          const start = context.currentTime;
          await new Promise(resolve => {
            const timer = setInterval(() => { if (context.currentTime > start + .3) { clearInterval(timer); resolve(); } }, 25);
          });
          const read = analyser => {
            const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data);
            const power = data.reduce((sum, sample) => sum + sample * sample, 0);
            return { rms: Math.sqrt(power / data.length), peak: data.reduce((value, sample) => Math.max(value, Math.abs(sample)), 0),
              finite: data.every(Number.isFinite), samples: Array.from(data) };
          };
          const feeds = analysers.map(read), earWindows = ears.map(read);
          analysers.forEach((analyser, channel) => { splitter.disconnect(analyser, channel); analyser.disconnect(); });
          master.disconnect(outputSplit); outputSplit.disconnect(); ears.forEach(analyser => analyser.disconnect());
          const source = window.monitorSound.sourceReferences()[0];
          window.upmixLifetime = { source: source.source, context, stream: source.stream, tracks: source.stream.getTracks(),
            peer: window.monitorPeers[0], node };
          return { nodeType: node.constructor.name, formats: [...formats], sampleRate: context.sampleRate,
            moduleRejections: window.monitorSound.surroundModuleRejections,
            moduleRejectionPinned: window.monitorSound.pinSurroundModuleRejection,
            timeProgress: context.currentTime - start, feeds, ears: earWindows,
            sourceMetadataChannels: source.stream.getAudioTracks()[0]?.getSettings().channelCount ?? null,
            windowScope: 'Unnormalized native Analyser PCM snippets, not a continuous recording or dropout counter',
            renderThreadCPU: null, dropoutCount: null };
        });
        Object.assign(observation, { phase: 'native-pcm-captured', moduleTransition, counterexample, capture });
        await persist(); // Preserve PCM before the later sender-metadata observation can fail.
        observation.source = { ...observation.source, ...await sender.evaluate(() => ({
          sourceChannels: window.upmixCapture.sourceChannels, nativeMetadataChannels: window.upmixCapture.nativeMetadataChannels,
          advertisedMetadataChannels: 6 })) };
        observation.phase = 'source-metadata-observed';
        assert.ok(capture.timeProgress >= .3 && capture.feeds.every(row => row.finite) && capture.ears.every(row => row.finite));
        assert.ok(capture.ears.some(row => row.rms > .00001), 'the actual residence spatial output remains audible');
        assert.equal(capture.moduleRejectionPinned, condition.rejectModule, 'only the requested module-failure condition pins rejection');
        if (!condition.rejectModule) {
          assert.equal(capture.moduleRejections, 0, 'ordinary and held module paths retain their default behavior');
          const actual = capture.formats.at(-1);
          assert.ok([1, 2].includes(actual), 'actual RTC input count is observed independently of fake metadata6');
          assert.ok(capture.feeds[3].rms > .00001, 'generated common bass reaches the physical sub feed');
          if (condition.channels === 1) assert.ok(capture.feeds[2].rms > .00001, 'coherent mono/dualmono retains a center feed');
          else assert.ok([0, 1, 4, 5].every(channel => capture.feeds[channel].rms > 1e-7), 'stereo residuals reach distinct front and surround feeds');
        } else {
          assert.ok(capture.moduleRejections >= 1, 'fallback PCM is measured after an actual requested module rejection');
          assert.equal(capture.formats.length, 0);
          assert.ok(capture.feeds[0].rms > .00001 && capture.feeds[1].rms > .00001, 'module failure retains the legacy native surround route');
          const detail = await viewer.locator('.exploration-control').filter({ has: uiControl(viewer, 'monitor.audio.toggle') }).textContent();
          assert.match(detail, /自動拡張/);
        }
        if (condition.rejectModule) await viewer.evaluate(() => {
          // Keep rejection active through fallback PCM; release only before the
          // existing explicit stereo-to-surround recovery action below.
          window.monitorSound.pinSurroundModuleRejection = false;
          window.monitorSound.rejectSurroundModule = false;
        });
        await mode.selectOption('stereo');
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.stereo > .98);
        await mode.selectOption('surround');
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.surround > .98);
        await uiControl(viewer, 'monitor.audio.toggle').click();
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.peak < .0001);
        await uiControl(viewer, 'monitor.audio.toggle').click();
        await viewer.waitForFunction(() => window.monitorSound.read().find(row => row.hasStream)?.peak > .0001);
        assert.equal(await viewer.evaluate(() => {
          const current = window.monitorSound.sourceReferences()[0], saved = window.upmixLifetime;
          return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
            && current.stream.getTracks().every(track => saved.tracks.includes(track)) && window.monitorPeers[0] === saved.peer;
        }), true, 'mode and mute changes preserve source/context/transport');
        if (condition.rejectModule) {
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode);
          observations.at(-1).explicitRetryRecovered = true;
        }
        if (!condition.rejectModule && condition.channels === 2) {
          await closeWorkspace(viewer);
          await navigateMonitorWithEvidence(viewer, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
          await navigateMonitorWithEvidence(viewer, { world: 'residence', place: 'living-theater', destinationLabel: 'リビングのホームシアター' });
          await openView(viewer, 'watch.sound');
          await mode.selectOption('surround');
          await viewer.waitForFunction(() => window.monitorSound.surroundReferences()[0]?.node instanceof AudioWorkletNode
            && window.monitorSound.read().find(row => row.hasStream)?.surround > .98);
          assert.equal(await viewer.evaluate(() => {
            const current = window.monitorSound.sourceReferences()[0], saved = window.upmixLifetime;
            return current.source === saved.source && current.context === saved.context && current.stream === saved.stream
              && window.monitorPeers[0] === saved.peer && !current.context.probe.edges.has(saved.node);
          }), true, 'world changes retire the old processor branch while retaining the live source');
        }
        await openView(viewer, 'watch.session');
        await uiControl(viewer, 'monitor.disconnect').click();
        await viewer.waitForFunction(() => window.monitorSound.read().filter(row => row.hasStream).every(row => row.state === 'closed'));
      } finally { await Promise.all([sender.context().close(), viewer.context().close()]); }
    }
  } finally {
    await persist();
  }
});
