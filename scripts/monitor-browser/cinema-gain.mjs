import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openView, setQuality, setWorldLighting, uiControl } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { observeCinemaLighting } from './cinema-lighting.mjs';
import { button, navigateMonitorWithEvidence, newPage, recordMonitorFailure, screenshotDirectory, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { preview } from 'vite';

function installCinemaSolidInput() {
  // Extend only the existing synthetic capture canvas; keep the native picker/stream/track contract.
  const capture = HTMLCanvasElement.prototype.captureStream;
  HTMLCanvasElement.prototype.captureStream = function (...args) {
    const stream = capture.apply(this, args); window.cinemaSolidCanvas = this; return stream;
  };
  const fill = CanvasRenderingContext2D.prototype.fillRect;
  CanvasRenderingContext2D.prototype.fillRect = function (...args) {
    const color = window.captureFixture?.screenLightColor;
    if (color && this.canvas === window.cinemaSolidCanvas) {
      this.save(); this.fillStyle = color;
      fill.call(this, 0, 0, this.canvas.width, this.canvas.height); this.restore(); return;
    }
    return fill.apply(this, args);
  };
  window.captureFixture.cinemaFrame = 'black'; window.captureFixture.screenLightColor = '#ffffff';
}

function observeCinemaGain() {
  const gl = WebGL2RenderingContext.prototype, locations = new WeakMap(), programs = new WeakMap();
  const probe = window.cinemaGainProbe = { gain: null, links: 0, programs: 0, textures: 0, readbacks: 0,
    draws: 0, drawHistory: [], drawAccounting: [], drawTotals: { default: 0, tile: 0, transport: 0, other: 0 }, view: null, projection: null, mainCamera: null, lamps: null };
  let serial = 0, activeProgram = null, drawTarget = null, viewport = null;
  const contexts = new WeakMap();
  const contextState = context => {
    if (!contexts.has(context)) contexts.set(context, { program: null, framebuffer: null });
    return contexts.get(context);
  };
  const state = program => {
    let value = programs.get(program);
    if (!value) { value = { serial: ++serial, room: false, strength: false, steps: false }; programs.set(program, value); }
    return value;
  };
  const locate = gl.getUniformLocation, scalar = gl.uniform1f, vector = gl.uniform3f;
  const matrix = gl.uniformMatrix4fv, link = gl.linkProgram, use = gl.useProgram;
  const bind = gl.bindFramebuffer, setViewport = gl.viewport;
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location) {
      const owner = state(program); locations.set(location, { owner, name });
      if (name === 'cinemaScreenLightStrength') owner.room = owner.strength = true;
      if (name === 'cinemaSteps') owner.room = owner.steps = true; // Room-only marker also present in the unchanged baseline.
      if (name === 'cinemaSamples') owner.tile = true; // Unique active tile-pass uniform.
      if (name === 'cinemaTileColors') owner.transport = true; // Unique active transport-pass uniform.
    }
    return location;
  };
  gl.useProgram = function (program) { activeProgram = program; contextState(this).program = program; return use.call(this, program); };
  gl.bindFramebuffer = function (target, framebuffer) {
    if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) {
      drawTarget = framebuffer; contextState(this).framebuffer = framebuffer;
    }
    return bind.call(this, target, framebuffer);
  };
  gl.viewport = function (...values) { viewport = values.slice(); return setViewport.apply(this, values); };
  gl.uniform1f = function (location, value) {
    if (locations.get(location)?.name === 'cinemaScreenLightStrength') probe.gain = value;
    return scalar.call(this, location, value);
  };
  gl.uniform3f = function (location, ...values) {
    if (locations.get(location)?.name === 'cinemaLamps') probe.lamps = values.slice();
    return vector.call(this, location, ...values);
  };
  gl.uniformMatrix4fv = function (location, transpose, values, ...rest) {
    const entry = locations.get(location);
    if (entry?.name === 'viewMatrix') entry.owner.view = Array.from(values);
    if (entry?.name === 'projectionMatrix') entry.owner.projection = Array.from(values);
    return matrix.call(this, location, transpose, values, ...rest);
  };
  gl.linkProgram = function (...args) { ++probe.links; return link.apply(this, args); };
  for (const [method, key] of [['createProgram', 'programs'], ['createTexture', 'textures'], ['readPixels', 'readbacks']]) {
    const native = gl[method]; gl[method] = function (...args) { ++probe[key]; return native.apply(this, args); };
  }
  for (const method of ['drawArrays', 'drawElements']) {
    const native = gl[method];
    gl[method] = function (...args) {
      ++probe.draws;
      const actual = contextState(this), program = actual.program && programs.get(actual.program);
      const mainCanvas = this.canvas?.matches?.('canvas.coast-view') === true;
      const category = !mainCanvas ? 'other' : actual.framebuffer === null ? 'default'
        : program?.tile && !program.transport ? 'tile' : program?.transport && !program.tile ? 'transport' : 'other';
      ++probe.drawTotals[category]; // Every observed draw belongs to exactly one bucket, including unknown draws.
      const owner = activeProgram && programs.get(activeProgram);
      if (drawTarget === null && owner?.room && owner.view && owner.projection) {
        probe.view = owner.view.slice(); probe.projection = owner.projection.slice();
        probe.mainCamera = { view: probe.view, projection: probe.projection, viewport: viewport?.slice(),
          defaultTarget: true, programSerial: owner.serial, strengthMarker: owner.strength, stepsMarker: owner.steps,
          capturedAt: performance.now(), draw: probe.draws };
      }
      return native.apply(this, args);
    };
  }
  let previous = 0, previousBuckets = { ...probe.drawTotals };
  const sample = () => {
    const total = probe.draws - previous, buckets = Object.fromEntries(Object.entries(probe.drawTotals)
      .map(([key, value]) => [key, value - previousBuckets[key]]));
    probe.drawHistory.push(total); probe.drawAccounting.push({ total, ...buckets });
    previous = probe.draws; previousBuckets = { ...probe.drawTotals };
    if (probe.drawHistory.length > 60) probe.drawHistory.shift();
    if (probe.drawAccounting.length > 60) probe.drawAccounting.shift();
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}

async function cinemaGainFrame(page, file, requirePeriodic = false) {
  await closeWorkspace(page);
  let accounting = null;
  if (requirePeriodic) {
    const capture = await page.waitForFunction(() => {
      const probe = window.cinemaGainProbe, rows = probe.drawAccounting.slice(-6);
      if (rows.length !== 6 || !rows.some(row => row.tile > 0) || !rows.some(row => row.tile === 0)) return false;
      return { capturedAtMs: performance.now(), drawSerial: probe.draws, gain: probe.gain,
        drawHistory: probe.drawHistory.slice(-6), drawAccounting: rows.map(row => ({ ...row })) };
    });
    try { accounting = await capture.jsonValue(); } finally { await capture.dispose(); }
  }
  const screenshot = await page.screenshot({ path: screenshotDirectory ? join(screenshotDirectory, `${file}.png`) : undefined,
    style: '.coast-ui { visibility: hidden !important }' });
  const measurement = await page.evaluate(async ({ encoded, accounting }) => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0); image.close();
    const probe = window.cinemaGainProbe, roiErrors = [], projectedPoints = {};
    const multiply = (matrix, vector) => [0, 1, 2, 3].map(row => vector.reduce((sum, value, column) => sum + matrix[column * 4 + row] * value, 0));
    const project = (name, point) => {
      const clip = multiply(probe.mainCamera.projection, multiply(probe.mainCamera.view, [...point, 1]));
      const pixel = [(clip[0] / clip[3] * .5 + .5) * canvas.width, (-clip[1] / clip[3] * .5 + .5) * canvas.height];
      projectedPoints[name] = { world: point, clip, w: clip[3], pixel };
      if (clip[3] <= 0) roiErrors.push({ name, reason: 'worldpoint-behind-camera', clip });
      return pixel;
    };
    const patch = (name, x, y, width, height, worldPoint = null) => {
      x = Math.round(x); y = Math.round(y); width = Math.round(width); height = Math.round(height);
      if (![x, y, width, height].every(Number.isFinite) || x < 0 || y < 0 || x + width > canvas.width || y + height > canvas.height || width < 1 || height < 1) {
        roiErrors.push({ name, reason: 'outside-actual-image', rect: { x, y, width, height }, image: [canvas.width, canvas.height] }); return null;
      }
      const pixels = Array.from(context.getImageData(x, y, width, height).data), rgb = [0, 0, 0];
      for (let i = 0; i < pixels.length; i += 4) for (let c = 0; c < 3; c++) rgb[c] += pixels[i + c] / (width * height);
      return { name, rect: { x, y, width, height }, worldPoint, rgb, y: .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2], pixels };
    };
    // Interior wall station and exposed R07 upper back are selected from layout, not pixel brightness.
    const screen = project('screen', [0, 9.8, 0]), wall = project('wall', [-19.7, 5, 8]), seat = project('seat-R07-upper-back', [.39, 3.02, 27.2]);
    const world = document.querySelector('canvas.coast-view');
    return { roiErrors, projectedPoints, condition: { mainCamera: probe.mainCamera, viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, image: [canvas.width, canvas.height],
      drawingBuffer: [world.width, world.height], view: probe.view, projection: probe.projection, gain: probe.gain, lamps: probe.lamps,
      rendererCounters: { links: probe.links, programs: probe.programs, textures: probe.textures, readbacks: probe.readbacks,
        sampledAtMs: performance.now(), drawSerial: probe.draws },
      // Frozen history can precede the screenshot; it proves same-gain accounting, not same-frame pixels.
      accountingCapture: accounting ?? { capturedAtMs: performance.now(), drawSerial: probe.draws, gain: probe.gain,
        drawHistory: probe.drawHistory.slice(-6), drawAccounting: probe.drawAccounting.slice(-6).map(row => ({ ...row })) },
      setterReadbacks: probe.setterReadbacks?.slice() ?? [] },
      rois: { screen: patch('screen', screen[0] - 12, screen[1] - 12, 24, 24, [0, 9.8, 0]),
        wall: patch('wall', wall[0] - 3, wall[1] - 3, 6, 6, [-19.7, 5, 8]),
        seat: patch('seat', seat[0] - 2, seat[1] - 2, 4, 4, [.39, 3.02, 27.2]),
        floor: patch('floor', canvas.width / 2 - canvas.height * .26, canvas.height * .771, canvas.height * .08, canvas.height * .026) } };
  }, { encoded: screenshot.toString('base64'), accounting });
  if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${file}-measurement.json`), JSON.stringify(measurement));
  assert.deepEqual(measurement.roiErrors, [], 'all geometric ROI coordinates are inside the actual main-camera image; diagnostics were saved first');
  return measurement;
}

async function waitCinemaGainLamps(page, expected) {
  await page.waitForFunction(expected => {
    const levels = window.cinemaGainProbe.lamps;
    return levels?.every((value, channel) => expected[channel] === 0 ? value === 0 : Math.abs(value - expected[channel]) < 1e-9);
  }, expected);
}

async function cinemaGainPercent(page, percent) {
  await openView(page, 'watch.screening');
  const setter = await uiControl(page, 'cinema.screen-light.strength').evaluate((node, value) => {
    const probe = window.cinemaGainProbe, before = probe.readbacks;
    node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true }));
    const result = { percent: value, before, after: probe.readbacks, draws: probe.draws, roomDraw: probe.mainCamera?.draw ?? null,
      scope: 'Synchronous input dispatch only; ordinary quarter-second meter readbacks remain active' };
    (probe.setterReadbacks ??= []).push(result);
    probe.drawHistory.length = probe.drawAccounting.length = 0;
    return result;
  }, percent);
  assert.equal(setter.after, setter.before, 'the gain setter adds no synchronous readback request');
  try { await page.waitForFunction(value => window.cinemaGainProbe.gain === value / 100, percent); }
  catch (error) {
    await recordMonitorFailure(page, 'CINEMA_GAIN_WAIT_FAILED', ({ percent, draws, roomDraw }) => {
      const probe = window.cinemaGainProbe, node = document.querySelector('[data-ui-control="cinema.screen-light.strength"]');
      const finite = value => Number.isFinite(value) ? value : null;
      const last = probe?.setterReadbacks?.at(-1), camera = probe?.mainCamera;
      return { requestedPercent: percent, domValue: finite(Number(node?.value)), domValueAsNumber: finite(node?.valueAsNumber),
        uploadedGain: finite(probe?.gain), setterReadbackCount: probe?.setterReadbacks?.length ?? 0,
        lastSetter: last ? { percent: finite(last.percent), before: finite(last.before), after: finite(last.after) } : null,
        roomProgram: camera ? { serial: finite(camera.programSerial), strengthMarker: camera.strengthMarker === true,
          stepsMarker: camera.stepsMarker === true } : null,
        counters: { beforeDraws: finite(draws), draws: finite(probe?.draws),
          drawsAdvanced: Number.isFinite(draws) && Number.isFinite(probe?.draws) ? probe.draws > draws : null,
          beforeRoomDraw: finite(roomDraw), roomDraw: finite(camera?.draw),
          roomDrawAdvanced: Number.isFinite(roomDraw) && Number.isFinite(camera?.draw) ? camera.draw > roomDraw : null },
        contextLost: document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null };
    }, { percent, draws: setter.draws, roomDraw: setter.roomDraw });
    throw error;
  }
  await closeWorkspace(page); await page.waitForTimeout(140);
}

async function cinemaSolidFrame(sender, viewer, color) {
  const rgb = color.match(/\w\w/g).map(value => parseInt(value, 16));
  const read = async ({ side, selector, requestedRGB, before = null }) => {
    const finite = value => Number.isFinite(value) ? value : null;
    const choose = (value, allowed) => allowed.includes(value) ? value : 'other';
    const video = side === 'viewer' ? document.querySelector(selector) : null;
    const source = side === 'sender' ? window.cinemaSolidCanvas : video;
    let actualRGB = null;
    try {
      if (source) {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
        const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(source, 0, 0, 2, 2);
        actualRGB = Array.from(context.getImageData(0, 0, 2, 2).data.slice(0, 3));
      }
    } catch { /* Unavailable pixels remain null; never serialize browser exception text. */ }
    const configured = side === 'sender' ? window.captureFixture?.screenLightColor : null;
    const configuredRGB = typeof configured === 'string' && /^#[0-9a-f]{6}$/i.test(configured)
      ? configured.match(/\w\w/g).map(value => parseInt(value, 16)) : null;
    const track = side === 'sender' ? window.captureFixture?.streams?.at(-1)?.getVideoTracks()[0]
      : video?.srcObject?.getVideoTracks?.()[0];
    const settings = track?.getSettings?.();
    const quality = video?.getVideoPlaybackQuality?.();
    const peers = await Promise.all((window.monitorPeers ?? []).slice(0, 4).map(async peer => {
      let stats = null;
      try {
        const report = await peer.getStats();
        stats = [...report.values()].filter(row => ['outbound-rtp', 'inbound-rtp', 'remote-inbound-rtp'].includes(row.type)
          && (row.kind === 'video' || row.mediaType === 'video')).slice(0, 8).map(row => {
          const result = { type: row.type };
          for (const key of ['framesEncoded', 'framesSent', 'framesReceived', 'framesDecoded', 'framesDropped',
            'keyFramesEncoded', 'keyFramesDecoded', 'packetsSent', 'packetsReceived', 'packetsLost', 'bytesSent',
            'bytesReceived', 'freezeCount', 'totalFreezesDuration']) result[key] = finite(row[key]);
          return result;
        });
      } catch { /* Stats unavailable is distinct from zero traffic. */ }
      return { connection: choose(peer.connectionState, ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed']),
        ice: choose(peer.iceConnectionState, ['new', 'checking', 'connected', 'completed', 'disconnected', 'failed', 'closed']),
        signaling: choose(peer.signalingState, ['stable', 'have-local-offer', 'have-remote-offer', 'have-local-pranswer', 'have-remote-pranswer', 'closed']), stats };
    }));
    return { side, requestedRGB, before, current: { actualRGB, configuredRGB,
      sourceSize: side === 'sender' && source ? { width: source.width, height: source.height } : null,
      track: track ? { state: choose(track.readyState, ['live', 'ended']), enabled: track.enabled, muted: track.muted,
        width: finite(settings?.width), height: finite(settings?.height), frameRate: finite(settings?.frameRate) } : null,
      video: video ? { readyState: video.readyState, paused: video.paused, ended: video.ended,
        currentTime: finite(video.currentTime), width: video.videoWidth, height: video.videoHeight,
        totalVideoFrames: finite(quality?.totalVideoFrames), droppedVideoFrames: finite(quality?.droppedVideoFrames),
        corruptedVideoFrames: finite(quality?.corruptedVideoFrames) } : null,
      peers, contextLost: side === 'viewer' ? document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? null : null } };
  };
  const inputs = ['sender', 'viewer'].map(side => ({ side, selector: videoSelector, requestedRGB: rgb }));
  const before = screenshotDirectory ? await Promise.all([sender, viewer].map(async (page, index) => {
    let timer;
    try {
      return await Promise.race([page.evaluate(read, inputs[index]).then(value => value.current).catch(() => ({ unavailable: true })),
        new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: true, rendererUnresponsive: true }), 2000); })]);
    } finally { clearTimeout(timer); }
  })) : [];
  await sender.evaluate(color => { window.captureFixture.screenLightColor = color; }, color);
  let observed;
  try {
    const frame = await viewer.waitForFunction(({ selector, rgb }) => {
      const video = document.querySelector(selector), canvas = document.createElement('canvas'); canvas.width = canvas.height = 2;
      const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(video, 0, 0, 2, 2);
      const data = context.getImageData(0, 0, 2, 2).data;
      const actualRGB = Array.from(data.slice(0, 3)), requestedMaximum = Math.max(...rgb), actualMaximum = Math.max(...actualRGB);
      // Lossy RTC pixels establish source-color freshness, not encoded RGB identity or room-light quality.
      // Keep black's absolute bound; other palette colors need matching chroma and more than half brightness.
      const chromaDeviation = requestedMaximum > 0 && actualMaximum > 0
        ? actualRGB.map((value, channel) => Math.abs(255 * value / actualMaximum - 255 * rgb[channel] / requestedMaximum)) : null;
      const fresh = requestedMaximum === 0 ? actualRGB.every(value => value < 12)
        : actualMaximum > requestedMaximum / 2 && chromaDeviation.every(value => value < 12);
      return fresh ? { requestedRGB: rgb, actualRGB,
        absoluteRGBDeviation: actualRGB.map((value, channel) => Math.abs(value - rgb[channel])), chromaDeviation } : false;
    }, { selector: videoSelector, rgb });
    try { observed = await frame.jsonValue(); } finally { await frame.dispose(); }
  } catch (error) {
    await Promise.all([sender, viewer].map((page, index) => recordMonitorFailure(page, 'CINEMA_SOURCE_FRAME_WAIT_FAILED',
      read, { ...inputs[index], before: before[index] ?? null })));
    throw error;
  }
  await viewer.waitForTimeout(140); // Existing15Hz atlas plus33ms interpolation, after actual decoded source pixels.
  return observed;
}

const cinemaPixelDifference = (a, b) => {
  assert.equal(a.length, b.length); let maximum = 0, sum = 0, count = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) { const delta = Math.abs(a[i] - b[i]); maximum = Math.max(maximum, delta); sum += delta; count++; }
  return { maximum, mean: sum / count };
};

test('cinema screen gain changes real room pixels while one native shared picture and audio remain intact', { timeout: 180_000 }, async () => {
  const evidence = { frames: [], sourceFrames: [], baseline: null, lifetime: null };
  const pairs = []; let baselineServer;
  async function pair(originUrl) {
    const sender = await newPage(), viewer = await newPage(); pairs.push([sender, viewer]);
    await viewer.setViewportSize({ width: 1440, height: 900 });
    await sender.addInitScript({ content: `(${installSyntheticCapture.toString()})();(${observePeers.toString()})();(${installCinemaSolidInput.toString()})();` });
    await viewer.addInitScript({ content: `(${observePeers.toString()})();(${observeAudio.toString()})();(${observeCinemaLighting.toString()})();(${observeCinemaGain.toString()})();` });
    await sender.goto(new URL('?monitor=sender', originUrl).href);
    await viewer.goto(new URL('?world=cinema&time=night&renderer=webgl', originUrl).href);
    await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption('screening');
    await requestPairing(sender, viewer); await button(sender, 'この視聴先を許可').click(); await waitForVideo(viewer, 1);
    await openView(viewer, 'watch.sound'); await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.peak > .001));
    await setQuality(viewer, 'light'); await closeWorkspace(viewer);
    await viewer.waitForFunction(() => window.cinemaArrivalLamp === 0 && window.cinemaProjectionLive === 1
      && window.cinemaGainProbe.view && window.cinemaGainProbe.projection);
    await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await cinemaSolidFrame(sender, viewer, '#ffffff'); return { sender, viewer };
  }
  try {
    const { sender, viewer } = await pair(url);
    await openView(viewer, 'watch.sound');
    const soundSettings = { mode: await uiControl(viewer, 'monitor.audio.mode').inputValue(), volume: await uiControl(viewer, 'monitor.audio.volume').inputValue() };
    await closeWorkspace(viewer);
    const live = await viewer.evaluateHandle(selector => {
      const video = document.querySelector(selector), source = window.monitorSound.sourceReferences()[0];
      return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peers: window.monitorPeers.slice(),
        audioSource: source.source, audioContext: source.context };
    }, videoSelector);
    async function intact() {
      assert.equal(await live.evaluate((before, selector) => {
        const video = document.querySelector(selector), source = window.monitorSound.sourceReferences()[0];
        return video === before.video && video.srcObject === before.stream && !video.paused && video.readyState >= 2
          && before.tracks.every(track => video.srcObject.getTracks().includes(track) && track.readyState === 'live')
          && before.peers.length === window.monitorPeers.length && before.peers.every((peer, i) => peer === window.monitorPeers[i] && peer.connectionState === 'connected')
          && source.source === before.audioSource && source.context === before.audioContext && source.context.state === 'running'
          && window.monitorSound.read().some(row => row.hasStream && row.peak > .001);
      }, videoSelector), true, 'gain, view and quality keep the actual source/context/peer/stream/tracks and audible output');
    }
    const whites = {};
    for (const quality of ['light', 'high']) {
      await setQuality(viewer, quality); await cinemaSolidFrame(sender, viewer, '#ffffff');
      whites[quality] = {};
      for (const gain of [0, 1, 5]) {
        await cinemaGainPercent(viewer, gain * 100); await intact();
        // Capture the qualifying six-row pair atomically; later screenshots cannot evict its periodic row.
        const frame = await cinemaGainFrame(viewer, `cinema-room-white-${quality}-${gain}`, true);
        whites[quality][gain] = frame; evidence.frames.push({ quality, color: 'white', gain, ...frame });
        const capture = frame.condition.accountingCapture, counters = frame.condition.rendererCounters;
        assert.equal(capture.gain, frame.condition.gain, 'history capture and screenshot measurement retain the same gain');
        assert.ok(capture.drawSerial <= counters.drawSerial && capture.capturedAtMs <= counters.sampledAtMs,
          'frozen accounting precedes the separately recorded post-screenshot counters');
      }
      for (const surface of ['wall', 'floor', 'seat']) {
        const levels = [0, 1, 5].map(gain => whites[quality][gain].rois[surface].y);
        assert.ok(levels[2] - levels[0] >= 2 && levels[1] >= levels[0] - .5 && levels[2] >= levels[1] - .5,
          `${quality}/${surface}: actual surface response increases without changing projector calibration`);
        if (surface === 'floor') assert.ok(levels[1] - levels[0] >= 1 && levels[2] - levels[1] >= 1);
      }
      for (const gain of [1, 5]) {
        assert.equal(cinemaPixelDifference(whites[quality][0].rois.screen.pixels, whites[quality][gain].rois.screen.pixels).maximum, 0);
        for (const counter of ['links', 'programs', 'textures']) assert.equal(whites[quality][gain].condition.rendererCounters[counter], whites[quality][0].condition.rendererCounters[counter], 'gain-only updates add no observed GL allocations or recompiles');
        const baseFrames = whites[quality][0].condition.accountingCapture.drawAccounting;
        const gainFrames = whites[quality][gain].condition.accountingCapture.drawAccounting;
        const histories = [whites[quality][0], whites[quality][gain]].map(frame => frame.condition.accountingCapture.drawHistory);
        for (const [index, frames] of [baseFrames, gainFrames].entries()) {
          assert.equal(frames.length, 6);
          assert.deepEqual(frames.map(frame => frame.total), histories[index], 'each accounting row matches the original same-frame total draw history');
          for (const frame of frames) {
            assert.ok(frame.default > 0, 'the observed main/default framebuffer actually contains draw calls');
            assert.equal(frame.total, frame.default + frame.tile + frame.transport + frame.other, 'all actual GL draws are accounted');
            assert.equal(frame.other, 0, 'unclassified or other-context/offscreen draws cannot be discarded');
            assert.ok(frame.tile === 0 || frame.tile === 1);
            assert.equal(frame.transport, frame.tile, 'the existing periodic tile and transport update occurs as a pair');
            assert.equal(frame.default, baseFrames[0].default, 'gain keeps the same actual main/default-framebuffer draw count');
          }
        }
        for (const update of [0, 1]) {
          const baseline = baseFrames.filter(frame => frame.tile === update);
          const changed = gainFrames.filter(frame => frame.tile === update);
          assert.ok(baseline.length > 0 && changed.length > 0, 'both periodic transport phases are actually observed');
          assert.ok(changed.every(frame => frame.total === baseline[0].total), 'same-quality/same-update-phase total draw count remains unchanged');
        }
      }
    }
    await setQuality(viewer, 'light'); await cinemaGainPercent(viewer, 500);
    await cinemaSolidFrame(sender, viewer, '#000000'); const freshBlack = await cinemaGainFrame(viewer, 'cinema-room-black-before');
    evidence.frames.push({ color: 'black-before', gain: 5, ...freshBlack });
    for (const [index, color] of ['#ff0000', '#00ff00', '#0000ff'].entries()) {
      evidence.sourceFrames.push(await cinemaSolidFrame(sender, viewer, color)); const frames = {};
      for (const gain of [0, 5]) { await cinemaGainPercent(viewer, gain * 100); frames[gain] = await cinemaGainFrame(viewer, `cinema-room-rgb-${index}-${gain}`); evidence.frames.push({ color, gain, ...frames[gain] }); }
      for (const surface of ['wall', 'floor']) {
        const delta = frames[5].rois[surface].rgb.map((value, channel) => value - frames[0].rois[surface].rgb[channel]);
        assert.ok(delta[index] >= 2 && delta.every((value, channel) => channel === index || delta[index] - value >= 1), `${surface}: the actual reflected color follows the native source channel`);
      }
    }
    await cinemaSolidFrame(sender, viewer, '#000000'); const returnedBlack = await cinemaGainFrame(viewer, 'cinema-room-black-after');
    evidence.frames.push({ color: 'black-after', gain: 5, ...returnedBlack });
    for (const surface of ['wall', 'floor', 'seat']) for (let channel = 0; channel < 3; channel++) {
      assert.ok(Math.abs(returnedBlack.rois[surface].rgb[channel] - freshBlack.rois[surface].rgb[channel]) <= 1,
        'same-gain black returns to its original contrast-floor color without a stale RGB reflection');
    }
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
    const off = [];
    for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); off.push(await cinemaGainFrame(viewer, `cinema-room-projectionoff-${percent}`)); }
    for (const surface of ['screen', 'wall', 'floor', 'seat']) assert.equal(cinemaPixelDifference(off[0].rois[surface].pixels, off[1].rois[surface].pixels).maximum, 0);
    assert.deepEqual(off[0].condition.lamps, off[1].condition.lamps);
    evidence.frames.push(...off.map((frame, i) => ({ color: 'projection-off', gain: i * 5, ...frame })));
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.visibility').click();
    await viewer.waitForFunction(() => window.cinemaProjectionLive === 1); await cinemaSolidFrame(sender, viewer, '#ffffff');
    for (const mode of ['emergency', 'service']) {
      await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption(mode);
      await closeWorkspace(viewer); await viewer.waitForFunction(() => window.cinemaProjectionLive === 0);
      await waitCinemaGainLamps(viewer, mode === 'emergency' ? [0, 0, .96] : [.12, 1.12, 0]);
      const frames = [];
      for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); frames.push(await cinemaGainFrame(viewer, `cinema-room-${mode}-${percent}`)); }
      assert.deepEqual(frames[0].condition.lamps, frames[1].condition.lamps);
      for (const surface of ['screen', 'wall', 'floor', 'seat']) assert.equal(cinemaPixelDifference(frames[0].rois[surface].pixels, frames[1].rois[surface].pixels).maximum, 0, 'inactive projection leaves architectural/emergency output independent of screen gain');
      evidence.frames.push(...frames.map((frame, index) => ({ mode, gain: index * 5, ...frame })));
    }
    await openView(viewer, 'watch.screening'); await uiControl(viewer, 'cinema.mode').selectOption('screening');
    await closeWorkspace(viewer); await viewer.waitForFunction(() => window.cinemaProjectionLive === 1);
    await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await setWorldLighting(viewer, 'on');
    await waitCinemaGainLamps(viewer, [.92, 1.12, 0]);
    const lit = [];
    for (const percent of [0, 500]) { await cinemaGainPercent(viewer, percent); lit.push(await cinemaGainFrame(viewer, `cinema-room-architectural-on-${percent}`)); }
    assert.deepEqual(lit[0].condition.lamps, lit[1].condition.lamps);
    assert.equal(cinemaPixelDifference(lit[0].rois.screen.pixels, lit[1].rois.screen.pixels).maximum, 0);
    assert.ok(lit[1].rois.floor.y - lit[0].rois.floor.y >= 1, 'screen-driven carpet light still changes while house lighting remains on');
    evidence.frames.push(...lit.map((frame, index) => ({ mode: 'screening-house-on', gain: index * 5, ...frame })));
    await setWorldLighting(viewer, 'off'); await waitCinemaGainLamps(viewer, [0, 0, 0]);
    await cinemaGainPercent(viewer, 100); await intact();
    await openView(viewer, 'watch.sound');
    assert.deepEqual({ mode: await uiControl(viewer, 'monitor.audio.mode').inputValue(), volume: await uiControl(viewer, 'monitor.audio.volume').inputValue() }, soundSettings);
    const before = await viewer.locator(videoSelector).evaluate(video => video.currentTime);
    await closeWorkspace(viewer); await navigateMonitorWithEvidence(viewer, { world: 'coast', place: 'inlet', destinationLabel: '入り江の浜' });
    await navigateMonitorWithEvidence(viewer, { world: 'cinema', place: 'center', destinationLabel: '中段中央（R09）' });
    await intact();
    assert.ok(await viewer.locator(videoSelector).evaluate(video => video.currentTime) > before);
    await openView(viewer, 'watch.screening'); assert.equal(await uiControl(viewer, 'cinema.screen-light.strength').inputValue(), '100');
    evidence.lifetime = { sameNativeObjectsAndClock: true, soundSettings, scope: 'actual native RTC and audio graph; OS picker simulated; no IDs serialized' };
    await live.dispose();
    const baselineDist = process.env.CINEMA_SCREEN_LIGHT_BASELINE_DIST;
    if (baselineDist) {
      baselineServer = await preview({ logLevel: 'error', build: { outDir: baselineDist }, preview: { host: '127.0.0.1', port: 0 } });
      const baselineUrl = new URL(`http://127.0.0.1:${baselineServer.httpServer.address().port}/`);
      const baseline = await pair(baselineUrl); const comparisons = [];
      evidence.baseline = { dist: baselineDist, comparisons };
      for (const quality of ['light', 'high']) {
        await setQuality(baseline.viewer, quality); await cinemaSolidFrame(baseline.sender, baseline.viewer, '#ffffff');
        const frame = await cinemaGainFrame(baseline.viewer, `cinema-room-baseline-${quality}`);
        assert.deepEqual(frame.condition.viewport, whites[quality][1].condition.viewport);
        assert.deepEqual(frame.condition.view, whites[quality][1].condition.view);
        assert.deepEqual(frame.condition.projection, whites[quality][1].condition.projection);
        for (const surface of ['screen', 'wall', 'floor', 'seat']) {
          const old = frame.rois[surface], current = whites[quality][1].rois[surface];
          const difference = cinemaPixelDifference(old.pixels, current.pixels);
          comparisons.push({ quality, surface, difference });
          assert.ok(difference.mean <= 1 && old.rgb.every((value, channel) => Math.abs(value - current.rgb[channel]) <= 2), '100% preserves same-condition baseline screen and room output');
        }
      }
      evidence.baseline = { dist: baselineDist, comparisons };
    } else evidence.baseline = { unperformed: 'Optional parent-sealed baseline distribution was not supplied' };
    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector).srcObject === null, videoSelector);
    assert.equal(await viewer.evaluate(() => window.monitorPeers.every(peer => peer.connectionState === 'closed')), true);
  } finally {
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'cinema-screen-light-output.json'), JSON.stringify(evidence));
    await Promise.all(pairs.flatMap(pair => pair.map(page => page.context().close()))); await baselineServer?.close();
  }
});
