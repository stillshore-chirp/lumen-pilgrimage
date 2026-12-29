import { observeApp } from '../app-observation.mjs';
import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, openView, openXRHome, requestXR, selectXRTarget, uiControl } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { button, newPage, screenshotDirectory, url, videoSelector } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

// Eleven journey attempts retain one media identity through failures, history, desktop and XR.
// This aggregate workflow budget preserves the individual25s action bounds; it is not a latency criterion.
test('cooperative Coast construction preserves moving stereo XR and one live shared PCM source', { timeout: 180_000 }, async t => {
  const sender = await newPage(t), viewer = await newPage(t);
  viewer.setDefaultTimeout(25_000);
  const evidence = { scope: 'Synthetic capture over native RTC; actual stereo uniforms and final-destination PCM during cold Coast construction; no physical headset or hearing measurement',
    clockScope: 'Existing simulated XR callbacks while Window RAF is withheld; 250ms covers construction, preparation and first-world handoff, not FPS or physical comfort',
    bundles: [], observerErrors: [], errors: [] };
  sender.on('pageerror', () => evidence.errors.push('SENDER_PAGE_ERROR'));
  viewer.on('pageerror', () => evidence.errors.push('VIEWER_PAGE_ERROR'));
  function installConstructionObservation() {
    const probe = window.cooperativeAV = { phase: 'idle', rows: [], overflow: false, world: null,
      buildStart: null, buildEnd: null, firstCoastDraw: null, buildingCallbacks: 0, moving: false };
    const gl = WebGL2RenderingContext.prototype, bufferData = gl.bufferData;
    probe.bytes = 0;
    gl.bufferData = function (...args) {
      if (probe.moving && ArrayBuffer.isView(args[1])) probe.bytes += args[1].byteLength;
      return bufferData.apply(this, args);
    };
    probe.observeWorld = app => {
      probe.world = app.worldId;
      probe.beforeDraw = performance.now();
      const preparation = app.travelShaders;
      if (preparation) {
        // Numeric metadata only, immediately before the existing main render.
        // The callback's later preparation advance may finish after this snapshot.
        const scalars = value => Object.fromEntries(Object.entries(value ?? {})
          .filter(([, item]) => ['number', 'boolean', 'string'].includes(typeof item)));
        probe.preparation = { phase: 'before-main-render', shaderState: preparation.preparation?.state,
          shaderCoverage: scalars(preparation.preparation?.coverage), shaderTimings: scalars(preparation.preparation?.timings),
          textureState: preparation.textures?.state, textureCoverage: scalars(preparation.textures?.coverage),
          textureTimings: scalars(preparation.textures?.timings) };
      }
    };
    probe.observeBuild = async create => {
      probe.buildStart = performance.now(); probe.phase = 'building'; probe.moving = true;
      probe.holdWindow();
      try { return await create(); }
      finally { probe.buildEnd = performance.now(); probe.phase = 'built'; }
    };
    probe.start = () => {
      const fixture = window.xrFixture, session = fixture.session;
      const original = session.requestAnimationFrame;
      const windowRAF = window.requestAnimationFrame, windowCancel = window.cancelAnimationFrame;
      const queued = new Map(); let handle = -1;
      probe.window = { queued: 0, executed: 0, cancelled: 0, restored: false };
      probe.holdWindow = () => {
        window.requestAnimationFrame = callback => {
          const id = handle--;
          queued.set(id, time => { ++probe.window.executed; callback(time); });
          ++probe.window.queued; return id;
        };
        window.cancelAnimationFrame = id => {
          if (queued.delete(id)) ++probe.window.cancelled; else windowCancel.call(window, id);
        };
        window.requestAnimationFrame(() => {});
      };
      probe.restoreWindow = () => {
        if (probe.window.restored) return;
        probe.window.restored = true;
        window.requestAnimationFrame = windowRAF; window.cancelAnimationFrame = windowCancel;
        for (const callback of queued.values()) windowRAF.call(window, callback);
        queued.clear();
      };
      const head = { ...fixture.head };
      let lastPCM = -Infinity;
      const samples = new Float32Array(probe.source.context.probe.analyser.fftSize);
      probe.session = session; probe.inputSources = [...session.inputSources];
      probe.restore = () => { probe.restoreWindow(); probe.moving = false; session.requestAnimationFrame = original; Object.assign(fixture.head, head); };
      session.requestAnimationFrame = function (callback) {
        return original.call(this, (time, frame) => {
          if (probe.moving) {
            const seconds = (performance.now() - probe.buildStart) / 1000;
            // Supply only the synthetic fixture head; the application receives its normal XR pose.
            Object.assign(fixture.head, { x: head.x + Math.sin(seconds * 2) * .05,
              yaw: head.yaw + Math.sin(seconds * 1.7) * .18 });
          }
          const supplied = { x: fixture.head.x, y: fixture.head.y, z: fixture.head.z, yaw: fixture.head.yaw };
          const phase = probe.phase, draws = fixture.xrDraws;
          if (phase === 'building') ++probe.buildingCallbacks;
          const callbackStart = performance.now(), bytes = probe.bytes;
          callback(time, frame);
          const world = probe.world;
          // The fixture commits actual view-uniform observations after the callback returns.
          queueMicrotask(() => {
            if (!probe.moving || fixture.xrDraws === draws) return;
            const at = performance.now(), context = probe.source.context;
            if (world === 'coast' && probe.firstCoastDraw === null) probe.firstCoastDraw = at;
            let pcm = null;
            if (at - lastPCM >= 100) {
              lastPCM = at; context.probe.analyser.getFloatTimeDomainData(samples);
              let energy = 0;
              for (const sample of samples) energy += sample * sample;
              pcm = { rms: Math.sqrt(energy / samples.length), time: context.currentTime, running: context.state === 'running' };
            }
            const row = { at, callbackStart, bufferBytes: probe.bytes - bytes, beforeDraw: probe.beforeDraw, xrTime: time, phase, world, frame: fixture.frames,
              head: supplied, eyes: [0, 320].map(key => {
                const eye = fixture.eyePoses[key];
                return eye ? { x: eye.x, y: eye.y, z: eye.z, yaw: eye.yaw } : null;
              }), pcm, sameSession: fixture.session === session,
              sameInputs: session.inputSources.length === probe.inputSources.length
                && session.inputSources.every((source, i) => source === probe.inputSources[i]) };
            if (probe.rows.length < 4000) probe.rows.push(row); else probe.overflow = true;
          });
        });
      };
    };
  }
  async function save() {
    if (!screenshotDirectory || viewer.isClosed()) return;
    const observed = await viewer.evaluate(() => {
      const { rows, overflow, buildStart, buildEnd, firstCoastDraw, buildingCallbacks, window: windowClock } = window.cooperativeAV;
      return { rows, overflow, buildStart, buildEnd, firstCoastDraw, buildingCallbacks, windowClock,
        preparation: window.cooperativeAV.preparation ?? null };
    });
    await writeFile(join(screenshotDirectory, 'cooperative-coast-xr-av.json'), JSON.stringify({ ...evidence, observed }, null, 2) + '\n');
  }
  try {
    await Promise.all([sender.addInitScript(installSyntheticCapture), sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers), viewer.addInitScript(observeAudio),
      viewer.addInitScript(installSimulatedXR), viewer.addInitScript(installConstructionObservation)]);
    await observeApp(t, viewer, 'window.cooperativeAV.observeWorld(this),', {
      cooperative: true,
      onMismatch: () => evidence.observerErrors.push('COOPERATIVE_OBSERVER_MARKER_MISMATCH'),
      record: row => evidence.bundles.push(row),
    });
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href);
    try {
      await viewer.waitForFunction(() => window.cooperativeAV.world === 'residence', undefined, { polling: 25 });
      await viewer.locator('[data-ui-entry]').waitFor({ state: 'visible' });
    } finally {
      // Lazy application imports finish after navigation; also retain the explicit marker failure if readiness fails.
      assert.deepEqual(evidence.observerErrors, [], 'The actual built factory and render boundaries are each observed once');
      assert.equal(evidence.bundles.length, 1, 'One application bundle carries the read-only observer');
    }
    await requestPairing(sender, viewer); await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    await viewer.evaluate(() => {
      const prototype = window.AudioContext.prototype, original = prototype.createMediaStreamSource;
      prototype.createMediaStreamSource = function (...args) {
        const source = original.apply(this, args); window.cooperativeAV.source = source; return source;
      };
    });
    await openView(viewer, 'watch.display'); await uiControl(viewer, 'monitor.display.target').selectOption('floating');
    await openView(viewer, 'watch.sound');
    await viewer.getByRole('combobox', { name: 'モニターの音響' }).selectOption('stereo');
    await uiControl(viewer, 'monitor.audio.toggle').click();
    await viewer.waitForFunction(() => window.monitorSound.read().some(row => row.hasStream && row.state === 'running' && row.rms > .001));
    await closeWorkspace(viewer); await requestXR(viewer);
    await viewer.waitForFunction(() => window.xrFixture.frames > 4 && window.xrFixture.eyePoses[320]);
    await prepareSimulatedXRMenu(viewer); await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.travel'); await selectXRTarget(viewer, 'nav.travel.world.coast');
    await viewer.evaluate(selector => {
      const probe = window.cooperativeAV, video = document.querySelector(selector);
      probe.media = { video, stream: video.srcObject, tracks: [...video.srcObject.getTracks()],
        peer: window.monitorPeers[0], source: probe.source, context: probe.source.context,
        videoTime: video.currentTime, audioTime: probe.source.context.currentTime };
      probe.start();
    }, videoSelector);
    const selected = selectXRTarget(viewer, 'travel.coast.inlet').then(() => null, error => error);
    await viewer.waitForFunction(() => new URL(location.href).searchParams.get('world') === 'coast'
      && new URL(location.href).searchParams.get('place') === 'inlet'
      && window.cooperativeAV.rows.filter(row => row.world === 'coast').length >= 8
      && window.cooperativeAV.rows.some(row => row.world === 'coast' && row.pcm?.running && row.pcm.rms > .001),
    undefined, { polling: 25, timeout: 25_000 });
    const result = await viewer.evaluate(selector => {
      const probe = window.cooperativeAV, { media } = probe, fixture = window.xrFixture;
      const video = document.querySelector(selector);
      return { rows: probe.rows, overflow: probe.overflow, buildStart: probe.buildStart, buildEnd: probe.buildEnd,
        firstCoastDraw: probe.firstCoastDraw, buildingCallbacks: probe.buildingCallbacks,
        requests: fixture.requests, ends: fixture.ends, windowClock: { ...probe.window },
        identities: { session: fixture.session === probe.session,
          peer: window.monitorPeers.length === 1 && window.monitorPeers[0] === media.peer && media.peer.connectionState === 'connected',
          stream: video === media.video && video.srcObject === media.stream,
          tracks: media.stream.getTracks().length === media.tracks.length
            && media.stream.getTracks().every(track => media.tracks.includes(track) && track.readyState === 'live'),
          source: probe.source === media.source && media.context.probe.sources.length === 1 && media.context.probe.sources[0] === media.source,
          context: probe.source.context === media.context && media.context.state === 'running' },
        videoAdvance: video.currentTime - media.videoTime, audioAdvance: media.context.currentTime - media.audioTime };
    }, videoSelector);
    await viewer.evaluate(() => window.cooperativeAV.restoreWindow());
    const selectionError = await selected;
    if (selectionError) throw selectionError;
    const building = result.rows.filter(row => row.phase === 'building');
    const boundaries = [result.buildStart, ...building.map(row => row.at), result.buildEnd];
    const gaps = boundaries.slice(1).map((at, i) => at - boundaries[i]);
    const sortedGaps = gaps.toSorted((a, b) => a - b);
    const untilCommit = result.rows.filter(row => row.at <= result.firstCoastDraw);
    const journeyBoundaries = [result.buildStart, ...untilCommit.map(row => row.at)];
    const journeyGaps = journeyBoundaries.slice(1).map((at, i) => at - journeyBoundaries[i]);
    const previousWorldDraw = untilCommit.findLast(row => row.world === 'residence');
    const firstDraw = untilCommit.at(-1);
    const handoff = previousWorldDraw && firstDraw?.world === 'coast' ? {
      firstDrawBufferBytes: firstDraw.bufferBytes,
      betweenCallbacksMs: firstDraw.callbackStart - previousWorldDraw.at,
      updateMs: firstDraw.beforeDraw - firstDraw.callbackStart,
      drawAndMirrorMs: firstDraw.at - firstDraw.beforeDraw,
    } : null;
    t.diagnostic(`XRFRAME ${JSON.stringify(handoff)}`);
    evidence.summary = { buildMs: result.buildEnd - result.buildStart, buildFrames: building.length,
      buildingCallbacks: result.buildingCallbacks,
      buildRenderGapsMs: gaps, maximumBuildRenderGapMs: Math.max(...gaps),
      p95BuildRenderGapMs: sortedGaps[Math.ceil(sortedGaps.length * .95) - 1],
      medianBuildRenderGapMs: (sortedGaps[Math.floor((sortedGaps.length - 1) / 2)] + sortedGaps[Math.ceil((sortedGaps.length - 1) / 2)]) / 2,
      firstNewWorldRenderAfterFactoryMs: result.firstCoastDraw - result.buildEnd,
      // Factory-to-first-world is loading duration; old-world frames may continue throughout it.
      journeyRenderGapsMs: journeyGaps, maximumJourneyRenderGapMs: Math.max(...journeyGaps),
      handoff, handoffRenderGapMs: previousWorldDraw ? result.firstCoastDraw - previousWorldDraw.at : null,
      identities: result.identities, videoAdvance: result.videoAdvance, audioAdvance: result.audioAdvance, windowClock: result.windowClock };
    await save();
    assert.equal(result.overflow, false);
    assert.ok(building.length >= 8, 'The actual factory advances through multiple rendered XR callbacks');
    assert.ok(gaps.every(gap => gap >= 0 && gap <= 250), 'Construction has no gross render stall above 250ms, including its first and last boundaries');
    assert.ok(journeyGaps.every(gap => gap >= 0 && gap <= 250), 'Preparation and handoff also preserve actual old/new render callbacks within the same gross-stall bound');
    assert.equal(result.windowClock.restored, false, 'Coast commits before restoring the Window frame clock');
    assert.ok(result.windowClock.queued >= 1, 'The controlled Window callback remains queued while XR progresses');
    assert.equal(result.windowClock.executed, 0);
    assert.ok(building.every(row => row.world === 'residence' && row.sameSession && row.sameInputs),
      'The original world, XR session and input sources remain active throughout construction');
    assert.ok(building.every(row => row.eyes.every(eye => eye && Object.values(eye).every(Number.isFinite))
      && Math.abs(Math.hypot(row.eyes[0].x - row.eyes[1].x, row.eyes[0].z - row.eyes[1].z) - .064) < .002),
    'Both actual eye uniforms remain finite with the tracked stereo separation');
    const first = building[0];
    assert.ok(Math.max(...building.map(row => Math.abs(row.head.yaw - first.head.yaw))) > .05,
      'The construction observation includes changing supplied head poses');
    const originYaw = first.eyes[0].yaw - first.head.yaw;
    const midpoint = row => [(row.eyes[0].x + row.eyes[1].x) / 2,
      (row.eyes[0].z + row.eyes[1].z) / 2];
    const initialCentre = midpoint(first);
    for (const row of building) {
      for (const [i, eye] of row.eyes.entries()) assert.ok(Math.abs((eye.yaw - first.eyes[i].yaw)
        - (row.head.yaw - first.head.yaw)) < .003, 'Each eye follows the actual changing head yaw');
      const dx = row.head.x - first.head.x, dz = row.head.z - first.head.z, centre = midpoint(row);
      assert.ok(Math.hypot(centre[0] - initialCentre[0] - (Math.cos(originYaw) * dx + Math.sin(originYaw) * dz),
        centre[1] - initialCentre[1] - (-Math.sin(originYaw) * dx + Math.cos(originYaw) * dz)) < .003,
      'The stereo midpoint follows the supplied head translation through the unchanged old-world rig');
    }
    assert.ok(handoff && Object.values(handoff).every(value => Number.isFinite(value) && value >= 0));
    assert.ok(building.filter(row => row.pcm).length >= 3);
    assert.ok(untilCommit.every(row => row.sameSession && row.sameInputs && row.eyes.every(eye =>
      eye && Object.values(eye).every(Number.isFinite))
      && Math.abs(Math.hypot(row.eyes[0].x - row.eyes[1].x, row.eyes[0].z - row.eyes[1].z) - .064) < .002),
    'Stereo rendering continues through resource preparation and the first new frame');
    const pcm = untilCommit.filter(row => row.pcm).map(row => row.pcm);
    assert.ok(pcm.length >= 3 && pcm.every(row => row.running && row.rms > .001)
      && pcm.at(-1).time > pcm[0].time + .1, 'The same final-destination PCM remains nonzero and its audio clock advances through handoff');
    assert.ok(Object.values(result.identities).every(Boolean), 'Commit preserves the live session, peer, stream, tracks, source and context');
    assert.equal(result.requests, 1); assert.equal(result.ends, 0);
    assert.ok(result.videoAdvance > .1 && result.audioAdvance > .1);
    assert.deepEqual(evidence.errors, []);
  } finally {
    await save().catch(() => {});
    if (!viewer.isClosed()) await viewer.evaluate(() => window.cooperativeAV?.restore?.()).catch(() => {});
    await viewer.close(); await sender.close();
  }
});
