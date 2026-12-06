import assert from 'node:assert/strict';
import { installSyntheticCapture, observePeers, waitForVideo } from './monitor-browser-fixtures.mjs';

export { observePeers as observeMotionMediaPeers };

function configureSource() {
  Object.assign(window.captureFixture, { mode: 'video-only', width: 1920, height: 1080, frameRate: 60 });
}

function installMediaOwnership(key) {
  const p = window[key], app = p.app, video = document.querySelector('[data-monitor-video]');
  if (!video?.srcObject || video.videoWidth !== 1920 || video.videoHeight !== 1080) throw Error('SHARED_MEDIA_SOURCE_MISMATCH');
  p.syntheticSharedMedia = { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peers: window.monitorPeers.slice(),
    materials: [], projectedTexture: null, projectedAspect: null };
  const seen = new Set();
  app.world.scene.traverse(object => {
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
      if (!material?.isMeshStandardMaterial || seen.has(material)) continue;
      seen.add(material); p.syntheticSharedMedia.materials.push(material);
    }
  });
  const cinema = app.world.theater.cinema, project = cinema.project;
  cinema.project = function(texture, aspect) {
    // Retain only the current binding; snapshot reads/allocation stay outside timing.
    p.syntheticSharedMedia.projectedTexture = texture; p.syntheticSharedMedia.projectedAspect = aspect;
    return project.call(this, texture, aspect);
  };
  p.readSyntheticSharedMedia = () => {
    const owned = p.syntheticSharedMedia, quality = video.getVideoPlaybackQuality?.();
    const uniforms = owned.materials.map(material => app.renderer.properties.get(material).uniforms).filter(value => value?.cinemaLive);
    const imageSize = texture => [texture?.image?.width ?? 0, texture?.image?.height ?? 0];
    return {
    width: video.videoWidth, height: video.videoHeight, mediaTimeSeconds: video.currentTime,
    totalVideoFrames: quality?.totalVideoFrames ?? null, droppedVideoFrames: quality?.droppedVideoFrames ?? null,
    audioTrackCount: video.srcObject?.getAudioTracks().length ?? 0, videoTrackCount: video.srcObject?.getVideoTracks().length ?? 0,
    sameVideo: app.monitor.video === video, sameAVContainer: video.srcObject === owned.stream,
    sameLiveTracks: owned.tracks.every(track => track.readyState === 'live' && owned.stream.getTracks().includes(track)),
    sameConnectedPeers: window.monitorPeers.length === owned.peers.length
      && owned.peers.every((peer, index) => window.monitorPeers[index] === peer && peer.connectionState === 'connected'),
    projection: { present: Boolean(owned.projectedTexture), isVideo: owned.projectedTexture?.isVideoTexture === true,
      ownVideo: owned.projectedTexture?.image === video, version: owned.projectedTexture?.version ?? null, aspect: owned.projectedAspect },
    atlas: { receiverCount: uniforms.length, liveReceiverCount: uniforms.filter(value => value.cinemaLive.value === 1).length,
      active: uniforms.some(value => value.cinemaLive.value === 1 && imageSize(value.cinemaLightNext?.value).every(size => size > 1)),
      nextDimensions: uniforms.length ? imageSize(uniforms[0].cinemaLightNext?.value) : null,
      lamps: uniforms[0]?.cinemaLamps?.value.toArray() ?? null },
    };
  };
}

function readMediaSnapshot(key) { return window[key].readSyntheticSharedMedia(); }

/** Called before XR warm/timing. The chooser alone is replaced; canvas capture,
 * WebRTC, decoding, VideoTexture upload and the cinema light atlas remain native. */
export async function prepareMotionSharedMedia(browser, viewer, origin, key = 'xrMotion') {
  assert.equal(key, 'xrMotion');
  const sender = await browser.newPage({ viewport: { width: 960, height: 640 } });
  sender.setDefaultTimeout(20_000);
  let stage = 'SOURCE_PAGE';
  try {
    await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();(${observePeers.toString()})();(${configureSource.toString()})();` });
    await sender.goto(`${origin}/?monitor=sender`);
    stage = 'VIEWER_PREPARATION';
    await viewer.evaluate(async key => {
      const app = window[key].app; await app.ensureMonitor();
      app.cinemaControls.setMode('screening'); app.monitor.setDisplayTarget('world-screen'); app.uiHost.close();
    }, key);
    stage = 'CAPTURE'; await sender.getByRole('button', { name: '共有する画面を選ぶ', exact: true }).click();
    await sender.waitForFunction(() => Boolean(document.querySelector('[data-monitor-pair-code]')?.textContent));
    const code = await sender.evaluate(() => document.querySelector('[data-monitor-pair-code]').textContent.trim());
    stage = 'PAIRING'; await viewer.evaluate(({ key, code }) => window[key].app.monitor.connectCode(code), { key, code });
    await sender.getByRole('button', { name: 'この視聴先を許可', exact: true }).click();
    stage = 'DECODE'; await waitForVideo(viewer, 0, null);
    // Native RTC may begin with a smaller adaptation frame before settling at
    // the source dimensions. Require actual 1080p rather than assert the first frame.
    stage = 'DECODE_DIMENSIONS'; await viewer.waitForFunction(() => {
      const video = document.querySelector('[data-monitor-video]');
      return video?.videoWidth === 1920 && video.videoHeight === 1080;
    });
    await viewer.evaluate(installMediaOwnership, key);
    stage = 'LIGHT_ATLAS'; await viewer.waitForFunction(key => {
      const p = window[key], owned = p.syntheticSharedMedia;
      return owned.projectedTexture?.image === owned.video && owned.materials.some(material =>
        p.app.renderer.properties.get(material).uniforms?.cinemaLive?.value === 1);
    }, key, { timeout: 15_000 });
    return {
      async snapshot() {
        const [receiver, source] = await Promise.all([
          viewer.evaluate(readMediaSnapshot, key),
          sender.evaluate(() => {
            const fixture = window.captureFixture, settings = fixture.streams[0].getVideoTracks()[0].getSettings();
            return { requestedWidth: fixture.width, requestedHeight: fixture.height, requestedFrameRate: fixture.frameRate,
              captureNominalFrameRate: settings.frameRate ?? null, boundedPaintCount: fixture.paintTimes?.length ?? null };
          }),
        ]);
        return { receiver, source };
      },
      async close() { await sender.context().close(); },
    };
  } catch {
    const mediaDiagnostics = await viewer.evaluate(() => {
      const video = document.querySelector('[data-monitor-video]');
      return { width: video?.videoWidth ?? 0, height: video?.videoHeight ?? 0,
        readyState: video?.readyState ?? 0, totalVideoFrames: video?.getVideoPlaybackQuality?.().totalVideoFrames ?? 0,
        audioTrackCount: video?.srcObject?.getAudioTracks().length ?? 0,
        videoTrackCount: video?.srcObject?.getVideoTracks().length ?? 0 };
    }).catch(() => null);
    await sender.context().close().catch(() => {});
    const error = new Error(`SYNTHETIC_SHARED_MEDIA_${stage}_FAILED`);
    error.code = error.message; error.mediaDiagnostics = mediaDiagnostics; throw error;
  }
}
