import assert from 'node:assert/strict';
import { openView, uiControl, workspace } from './exploration-ui-helpers.mjs';

const videoSelector = '[data-monitor-video]';

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

export function installSyntheticCapture() {
  // Only the browser picker is substituted. The canvas and oscillator produce native media tracks.
  const fixture = { mode: 'audio-video', streams: [] };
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

export async function waitForVideo(viewer, expectedAudioTracks, dimensions = [320, 180]) {
  await viewer.waitForFunction(({ selector, expectedAudioTracks }) => {
    const video = document.querySelector(selector);
    return video?.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.currentTime > 0.15
      && video.getVideoPlaybackQuality().totalVideoFrames > 1
      && video.srcObject?.getAudioTracks().length === expectedAudioTracks;
  }, { selector: videoSelector, expectedAudioTracks });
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
