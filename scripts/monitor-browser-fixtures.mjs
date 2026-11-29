import assert from 'node:assert/strict';
import { openView, uiControl, workspace } from './exploration-ui-helpers.mjs';

const videoSelector = '[data-monitor-video]';

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

export function installSyntheticCapture() {
  // Only the browser picker is substituted. The canvas and oscillator produce native media tracks.
  const fixture = { mode: 'audio-video', streams: [], audioSources: [] };
  window.captureFixture = fixture;
  const nativeConstraints = navigator.mediaDevices.getSupportedConstraints.bind(navigator.mediaDevices);
  Object.defineProperty(navigator.mediaDevices, 'getSupportedConstraints', {
    value: () => ({ ...nativeConstraints(), displaySurface: true, suppressLocalAudioPlayback: true }),
  });
  Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', {
    value: async options => {
      if (fixture.mode === 'denied') throw new DOMException('', 'NotAllowedError');
      const mode = fixture.mode;
      fixture.activeGesture = navigator.userActivation.isActive;

      const canvas = document.createElement('canvas');
      canvas.width = fixture.width ?? (mode === 'video-only' ? 180 : 320);
      canvas.height = fixture.height ?? (mode === 'video-only' ? 320 : 180);
      const context = canvas.getContext('2d');
      let frame = 0;
      const draw = () => {
        const probe = fixture.avProbe;
        if (probe && !probe.cancelled) {
          const clock = probe.context.currentTime;
          const pulse = probe.pulses.find(row => clock >= row.audioTime && clock < row.audioTime + .05);
          if (pulse) {
            context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
            if (probe.frames.length < 128) {
              const frameId = probe.frames.length;
              const data = Array.from({ length: 8 }, (_, index) => (frameId >> index) & 1);
              const bits = [0, 1, ...data, data.reduce((sum, bit) => sum ^ bit, 0), 0];
              bits.forEach((bit, index) => {
                context.fillStyle = bit ? '#fff' : '#000';
                context.fillRect(canvas.width / 4 + index * canvas.width / 32, canvas.height / 4,
                  canvas.width / 32 + 1, canvas.height / 16);
              });
              probe.frames.push({ frameId, pulseIndex: pulse.index, performanceMs: performance.now(), audioContextTime: clock });
            } else probe.overflow = true;
            if (pulse.flashPerformanceMs === undefined) {
              pulse.flashPerformanceMs = performance.now(); pulse.flashAudioTime = clock;
            }
            return;
          }
        }
        if (fixture.cinemaFrame) {
          const left = fixture.cinemaFrame === 'warm-left';
          const dark = fixture.cinemaFrame === 'black';
          context.fillStyle = dark ? '#000' : left ? '#e9ad73' : '#344d77';
          context.fillRect(0, 0, canvas.width / 2, canvas.height);
          context.fillStyle = dark ? '#000' : left ? '#344d77' : '#e9ad73';
          context.fillRect(canvas.width / 2, 0, canvas.width / 2, canvas.height);
          return;
        }
        context.fillStyle = '#ff00d8';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = '#00e68c';
        context.fillRect((fixture.frameRate ? performance.now() * 0.12 : frame++ * 8) % canvas.width, 12, 18, 22);
      };
      draw();
      const stream = canvas.captureStream(fixture.frameRate ?? 15);
      const videoTrack = stream.getVideoTracks()[0];
      if (mode === 'tab-audio-video') {
        const settings = videoTrack.getSettings();
        Object.defineProperty(videoTrack, 'getSettings', { value: () => ({ ...settings, displaySurface: 'browser' }) });
      }
      if (fixture.frameRate) {
        let next = performance.now();
        const period = 1000 / fixture.frameRate;
        const paintTimes = [];
        fixture.paintTimes = paintTimes;
        const paint = now => {
          if (videoTrack.readyState === 'ended') return;
          if (now >= next - .5) {
            draw();
            paintTimes.push(now);
            if (paintTimes.length > 512) paintTimes.shift();
            next += period;
            if (now - next > period) next = now + period;
          }
          requestAnimationFrame(paint);
        };
        requestAnimationFrame(paint);
      } else {
        const timer = setInterval(() => {
          if (videoTrack.readyState === 'ended') clearInterval(timer);
          else draw();
        }, 55);
      }
      fixture.streams.push(stream);
      fixture.options = options;

      if (mode === 'audio-video' || mode === 'tab-audio-video') {
        const audio = new AudioContext();
        const gain = audio.createGain();
        gain.gain.value = 0.2;
        const oscillator = audio.createOscillator();
        oscillator.frequency.value = 720;
        const output = audio.createMediaStreamDestination();
        oscillator.connect(gain).connect(output);
        oscillator.start();
        const observation = { context: audio, oscillator, gain, started: true, ended: false };
        fixture.audioSources.push(observation);
        oscillator.addEventListener('ended', () => { observation.ended = true; }, { once: true });
        await audio.resume();
        const track = output.stream.getAudioTracks()[0];
        if (mode === 'tab-audio-video') {
          const settings = track.getSettings();
          const suppressed = options.audio.suppressLocalAudioPlayback === true;
          Object.defineProperty(track, 'getSettings', { value: () => ({ ...settings, suppressLocalAudioPlayback: suppressed }) });
        }
        stream.addTrack(track);
        const cleanup = setInterval(() => {
          if (track.readyState !== 'ended') return;
          clearInterval(cleanup);
          oscillator.stop();
          void audio.close();
        }, 100);
      }
      if (mode === 'held') await new Promise(resolve => { fixture.resolveCapture = resolve; });
      return stream;
    },
  });
}

export function observePeers() {
  const NativePeer = window.RTCPeerConnection;
  const peers = [];
  window.monitorPeers = peers;
  window.RTCPeerConnection = class extends NativePeer {
    constructor(...args) {
      super(...args);
      peers.push(this);
    }
  };
}

export function observeVideoTextures() {
  // Observe native submissions and disposal without changing media or renderer responses.
  const textures = new Map();
  let nextId = 0;
  window.monitorTextureObservation = {
    read: () => [...textures.values()].map(row => ({ ...row })),
  };
  for (const prototype of [WebGLRenderingContext.prototype, WebGL2RenderingContext.prototype]) {
    for (const name of ['texImage2D', 'texSubImage2D']) {
      const native = prototype[name];
      prototype[name] = function (...args) {
        const result = Reflect.apply(native, this, args);
        if (args.some(value => value instanceof HTMLVideoElement && value.matches('[data-monitor-video]'))) {
          const texture = this.getParameter(this.TEXTURE_BINDING_2D);
          let row = textures.get(texture);
          if (!row) textures.set(texture, row = { id: ++nextId, submissions: 0, deleted: false });
          ++row.submissions;
          row.lastSubmissionMs = performance.now();
        }
        return result;
      };
    }
    const nativeDelete = prototype.deleteTexture;
    prototype.deleteTexture = function (texture) {
      const result = Reflect.apply(nativeDelete, this, [texture]);
      const row = textures.get(texture);
      if (row) row.deleted = true;
      return result;
    };
  }
}

export async function requestPairing(sender, viewer) {
  const previousSenderPeers = await sender.evaluate(() => window.monitorPeers.length);
  const previousViewerPeers = await viewer.evaluate(() => window.monitorPeers.length);
  await button(sender, '共有する画面を選ぶ').click();
  await sender.waitForFunction(() => Boolean(document.querySelector('[data-monitor-pair-code]')?.textContent));
  const pairCode = await sender.evaluate(() => document.querySelector('[data-monitor-pair-code]')?.textContent);
  assert.ok(pairCode?.trim(), 'a fresh pairing code is available');

  await openView(viewer, 'watch.source');
  const input = uiControl(workspace(viewer), 'monitor.connect.code');
  await input.waitFor();
  // Keep temporary pairing credentials out of assertion output and action logs.
  await input.evaluate((node, value) => {
    node.value = value.trim();
    node.dispatchEvent(new Event('input', { bubbles: true }));
  }, pairCode);
  await workspace(viewer).locator('[data-ui-submit="monitor.connect.code"]').click();
  await button(sender, 'この視聴先を許可').waitFor();

  await viewer.waitForFunction(() => Boolean(document.querySelector('[data-ui-control="monitor.connection.verification"]')?.textContent));
  const verification = await sender.evaluate(() => document.querySelector('[data-monitor-verification]')?.textContent?.trim());
  const confirmed = await viewer.evaluate(value =>
    document.querySelector('[data-ui-control="monitor.connection.verification"]')?.textContent?.trim() === value, verification);
  assert.ok(verification && confirmed,
    'the sender and viewer display the same verification number');
  assert.equal(await sender.evaluate(() => window.monitorPeers.length), previousSenderPeers);
  assert.equal(await viewer.evaluate(() => window.monitorPeers.length), previousViewerPeers);
  assert.equal(await viewer.locator(videoSelector).evaluate(video => video.srcObject), null);
}

export async function waitForVideo(viewer, expectedNetworkAudioTracks, dimensions = [320, 180], { expectedDOMAudioTracks = expectedNetworkAudioTracks } = {}) {
  await viewer.waitForFunction(({ selector, expectedNetworkAudioTracks, expectedDOMAudioTracks }) => {
    const video = document.querySelector(selector);
    const receivers = window.monitorPeers.filter(peer => peer.connectionState === 'connected').flatMap(peer => peer.getReceivers());
    return video?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime > 0.15
      && video.getVideoPlaybackQuality().totalVideoFrames > 1
      && video.srcObject?.getAudioTracks().length === expectedDOMAudioTracks
      && receivers.filter(receiver => receiver.track.kind === 'audio' && receiver.track.readyState === 'live').length === expectedNetworkAudioTracks
      && video.srcObject.getVideoTracks().every(track => receivers.some(receiver => receiver.track === track));
  }, { selector: videoSelector, expectedNetworkAudioTracks, expectedDOMAudioTracks });
  const playback = await viewer.locator(videoSelector).evaluate(video => ({
    width: video.videoWidth,
    height: video.videoHeight,
    muted: video.muted,
    playsInline: video.playsInline,
    frames: video.getVideoPlaybackQuality().totalVideoFrames,
  }));
  if (dimensions) {
    assert.equal(playback.width, dimensions[0]);
    assert.equal(playback.height, dimensions[1]);
  }
  assert.equal(playback.muted, true);
  assert.equal(playback.playsInline, true);
  assert.ok(playback.frames > 1, 'Chrome decoded successive native WebRTC video frames');
}

export function scheduleAVSyncSource() {
  const fixture = window.captureFixture;
  const source = fixture.audioSources[0];
  const context = source.context, now = context.currentTime;
  const epoch = { contextTime: now, performanceTime: performance.now() };
  source.gain.gain.cancelScheduledValues(now);
  source.gain.gain.setValueAtTime(0, now);
  const pulses = Array.from({ length: 10 }, (_, index) => ({ index,
    audioTime: now + (index < 5 ? 2 + index * .8 : 63 + (index - 5) * .8) }));
  for (const pulse of pulses) {
    pulse.scheduledSampleFrameCeiling = Math.ceil(pulse.audioTime * context.sampleRate);
    pulse.sampleBoundaryRoundingMs = (pulse.scheduledSampleFrameCeiling / context.sampleRate - pulse.audioTime) * 1000;
    source.gain.gain.setValueAtTime(.2, pulse.audioTime);
    source.gain.gain.setValueAtTime(0, pulse.audioTime + .04);
    pulse.audioSchedulePerformanceEstimateMs = epoch.performanceTime + (pulse.audioTime - epoch.contextTime) * 1000;
  }
  fixture.avProbe = { context, epoch, pulses, frames: [], overflow: false, sampleRate: context.sampleRate,
    timeOrigin: performance.timeOrigin, cancelled: false };
  return { epoch, sampleRate: context.sampleRate, pulses };
}

export function stopAVSyncSource() {
  const probe = window.captureFixture.avProbe;
  if (!probe) return null;
  probe.cancelled = true;
  const parameter = window.captureFixture.audioSources[0].gain.gain;
  parameter.cancelScheduledValues(probe.context.currentTime);
  parameter.setValueAtTime(.2, probe.context.currentTime);
  return { epoch: probe.epoch, sampleRate: probe.sampleRate, pulses: probe.pulses,
    frames: probe.frames, frameLimit: 128, overflow: probe.overflow, timeOrigin: probe.timeOrigin };
}

export async function startAVSyncObservation() {
  const output = window.monitorSound.outputReferences();
  if (output.length !== 1) throw new Error('One original Web Audio output is required');
  const { context, node: feeder } = output[0];
  const processor = String.raw`
    class BoundedAVOnsets extends AudioWorkletProcessor {
      constructor() {
        super(); this.quiet = 0; this.armed = false; this.onsets = []; this.quanta = 0; this.frames = 0; this.stopped = false;
        this.port.onmessage = event => {
          if (event.data !== 'stop') return;
          this.stopped = true;
          this.port.postMessage({ kind: 'finished', quanta: this.quanta, frames: this.frames });
        };
      }
      process(inputs) {
        if (this.stopped) return false;
        ++this.quanta;
        const channels = inputs[0] || [], count = channels[0]?.length || 0;
        this.frames += count;
        for (let index = 0; index < count; ++index) {
          let magnitude = 0;
          for (const channel of channels) magnitude = Math.max(magnitude, Math.abs(channel[index]));
          if (magnitude < .005) {
            if (++this.quiet >= sampleRate * .08) this.armed = true;
          } else {
            if (magnitude >= .01 && this.armed) {
              if (this.onsets.length < 12) {
                const onset = { kind: 'onset', contextTime: (currentFrame + index) / sampleRate, sampleRate,
                  renderQuantumFrames: count, magnitude };
                this.onsets.push(onset); this.port.postMessage(onset);
              }
              this.armed = false;
            }
            if (!this.armed) this.quiet = 0;
          }
        }
        return true;
      }
    }
    registerProcessor('bounded-av-onsets', BoundedAVOnsets);
  `;
  const moduleURL = URL.createObjectURL(new Blob([processor], { type: 'text/javascript' }));
  try { await context.audioWorklet.addModule(moduleURL); } finally { URL.revokeObjectURL(moduleURL); }
  const recorder = new AudioWorkletNode(context, 'bounded-av-onsets', { numberOfInputs: 1, numberOfOutputs: 0 });
  const observation = { context, feeder, recorder, audio: [], video: [], timestamps: [], stopped: false,
    timeOrigin: performance.timeOrigin,
    sampleRate: context.sampleRate, baseLatency: context.baseLatency, outputLatency: context.outputLatency,
    terminalOutputs: recorder.numberOfOutputs, videoCallbacks: 0 };
  observation.maxCallbackGapMs = 0; observation.missedPresentedFrames = 0;
  observation.markerReadFailures = 0;
  let finish;
  observation.finished = new Promise(resolve => { finish = resolve; });
  recorder.port.onmessage = event => {
    if (event.data.kind === 'finished') { observation.processing = event.data; finish(); return; }
    if (event.data.kind !== 'onset' || observation.audio.length >= 12) return;
    const receivedAt = performance.now(), pair = { contextTime: context.currentTime, performanceTime: receivedAt };
    let timestamp = null;
    try {
      const value = context.getOutputTimestamp?.();
      if (value && Number.isFinite(value.contextTime) && Number.isFinite(value.performanceTime) && value.performanceTime > 0) timestamp = value;
    } catch { /* Missing native timing remains missing. */ }
    const onset = { ...event.data, messagePerformanceMs: receivedAt, renderClockPair: pair, outputTimestamp: timestamp,
      renderPerformanceEstimateMs: pair.performanceTime + (event.data.contextTime - pair.contextTime) * 1000,
      outputPerformanceEstimateMs: timestamp ? timestamp.performanceTime + (event.data.contextTime - timestamp.contextTime) * 1000 : null };
    observation.audio.push(onset);
  };
  feeder.connect(recorder);
  const video = document.querySelector('[data-monitor-video]');
  // One decoded-frame copy supplies every pixel decision in this callback.
  // At 256px wide each marker cell has an 8px interior, away from resampling edges.
  const canvas = document.createElement('canvas'); canvas.width = 256; canvas.height = 144;
  const pixels = canvas.getContext('2d', { willReadFrequently: true });
  observation.readbackSamples = 0; observation.readbackTotalMs = 0; observation.readbackMaxMs = 0;
  let white = false;
  const observe = (now, metadata) => {
    if (observation.stopped) return;
    ++observation.videoCallbacks;
    if (observation.previousCallback !== undefined) observation.maxCallbackGapMs = Math.max(observation.maxCallbackGapMs, now - observation.previousCallback);
    if (observation.previousPresented !== undefined) observation.missedPresentedFrames += Math.max(0, metadata.presentedFrames - observation.previousPresented - 1);
    observation.previousCallback = now; observation.previousPresented = metadata.presentedFrames;
    const readbackStarted = performance.now();
    pixels.drawImage(video, 0, 0, canvas.width, canvas.height);
    const data = pixels.getImageData(0, 0, canvas.width, canvas.height).data;
    const readbackMs = performance.now() - readbackStarted;
    ++observation.readbackSamples; observation.readbackTotalMs += readbackMs;
    observation.readbackMaxMs = Math.max(observation.readbackMaxMs, readbackMs);
    const bright = Array.from({ length: 64 }, (_, index) =>
      ((68 + Math.floor(index / 8)) * canvas.width + 124 + index % 8) * 4)
      .every(index => data[index] > 200 && data[index + 1] > 200 && data[index + 2] > 200);
    if (bright && !white && observation.video.length < 12) {
      const bits = [];
      for (let index = 0; index < 12; ++index) {
        const offset = (40 * canvas.width + 68 + index * 8) * 4;
        bits.push(data[offset] > 200 && data[offset + 1] > 200 && data[offset + 2] > 200 ? 1
          : data[offset] < 55 && data[offset + 1] < 55 && data[offset + 2] < 55 ? 0 : null);
      }
      const valid = bits.every(bit => bit !== null) && bits[0] === 0 && bits[1] === 1 && bits[11] === 0
        && bits.slice(2, 10).reduce((sum, bit) => sum ^ bit, 0) === bits[10];
      if (valid) {
        observation.video.push({ callbackPerformanceMs: now, frameId: bits.slice(2, 10).reduce((sum, bit, index) => sum + (bit << index), 0),
          expectedDisplayTime: metadata.expectedDisplayTime, presentationTime: metadata.presentationTime,
          mediaTime: metadata.mediaTime, presentedFrames: metadata.presentedFrames, callbackLatenessMs: now - metadata.expectedDisplayTime });
        white = true;
      } else ++observation.markerReadFailures;
    }
    if (!bright) white = false;
    observation.callback = video.requestVideoFrameCallback(observe);
  };
  observation.callback = video.requestVideoFrameCallback(observe);
  window.avSyncObservation = observation;
}

export async function stopAVSyncObservation() {
  const observation = window.avSyncObservation;
  if (!observation) return null;
  observation.stopped = true;
  document.querySelector('[data-monitor-video]').cancelVideoFrameCallback(observation.callback);
  observation.recorder.port.postMessage('stop');
  await Promise.race([observation.finished, new Promise(resolve => setTimeout(resolve, 1000))]);
  observation.feeder.disconnect(observation.recorder);
  observation.recorder.port.close();
  return { audio: observation.audio, video: observation.video, processing: observation.processing ?? null,
    sampleRate: observation.sampleRate, baseLatency: observation.baseLatency, outputLatency: observation.outputLatency,
    terminalOutputs: observation.terminalOutputs, videoCallbacks: observation.videoCallbacks,
    maxCallbackGapMs: observation.maxCallbackGapMs, missedPresentedFrames: observation.missedPresentedFrames,
    markerReadFailures: observation.markerReadFailures, timeOrigin: observation.timeOrigin,
    snapshotSize: [256, 144], readbackSamples: observation.readbackSamples,
    readbackMeanMs: observation.readbackSamples ? observation.readbackTotalMs / observation.readbackSamples : null,
    readbackMaxMs: observation.readbackMaxMs };
}
