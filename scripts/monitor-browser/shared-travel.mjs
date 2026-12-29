import { observeAudio } from './audio-observation.mjs';
import { closeWorkspace, exitXR, openPurpose, openView, openXRHome, requestXR, selectXRTarget, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from '../monitor-browser-fixtures.mjs';
import { prepareSimulatedXRMenu } from '../simulated-xr-menu-setup.mjs';
import { installSimulatedXR } from '../simulated-xr.mjs';
import { assertWorldLightingKeepsPlayback, button, newPage, recordTravelFailure, screenPixels, screenshotDirectory, setSliderValue, url, videoSelector, viewport } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';

test('residence and cinema transfer one live WebRTC stream to a floating monitor in each destination', { timeout: 180_000 }, async t => {
  const sender = await newPage(t);
  const viewer = await newPage(t);
  viewer.setDefaultTimeout(25_000);
  const errors = [];
  viewer.on('pageerror', () => errors.push('viewer'));
  try {
    await Promise.all([
      sender.addInitScript(installSyntheticCapture),
      sender.addInitScript(observePeers),
      viewer.addInitScript(observePeers),
      viewer.addInitScript(observeAudio),
      viewer.addInitScript(installSimulatedXR),
    ]);
    await sender.goto(new URL('?monitor=sender', url).href);
    await viewer.goto(new URL('?world=residence&place=living-theater&time=day', url).href);
    await closeWorkspace(viewer);
    const target = uiControl(viewer, 'monitor.display.target');
    const mode = viewer.getByRole('combobox', { name: 'モニターの音響' });
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isDisabled(), true);

    await requestPairing(sender, viewer);
    await button(sender, 'この視聴先を許可').click();
    await waitForVideo(viewer, 1);
    const active = await screenPixels(viewer, 'residence-television');
    assert.ok(active.width > viewport.width * .4 && active.width < viewport.width * .55,
      'the shared video fills the enlarged television from the theater travel position');
    assert.ok(Math.abs(active.width / active.height - 16 / 9) < .15);
    const video = viewer.locator(videoSelector);
    await video.evaluate(element => { window.originalMonitorStream = element.srcObject; });

    await viewer.evaluate(() => {
      const prototype = window.AudioContext.prototype;
      const createSource = prototype.createMediaStreamSource;
      prototype.createMediaStreamSource = function (...args) {
        const source = createSource.apply(this, args);
        window.monitorTravelAudioSource = source;
        return source;
      };
    });
    await openView(viewer, 'watch.sound');
    const audioToggle = uiControl(viewer, 'monitor.audio.toggle');
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await openView(viewer, 'watch.sound');
    await mode.selectOption('television');
    await viewer.waitForFunction(() => {
      const contexts = window.monitorSound.read().filter(context => context.hasStream);
      const audio = contexts[0];
      const video = document.querySelector('[data-monitor-video]');
      return contexts.length === 1 && audio.streamSources === 1 && audio.state === 'running'
        && video.srcObject === window.originalMonitorStream && audio.master > 0
        && audio.spatial > .98 && audio.peak > .001 && !audio.routesTruncated
        && audio.spatialRoutes.some(({ pose: source, contributing }) => contributing
          && Math.abs(source[0] - 19.99) < .02 && Math.abs(source[2] + 6.49) < .02 && source[3] === 'HRTF');
    });

    await openView(viewer, 'watch.sound');

    await mode.selectOption('surround');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.surround > .98 && audio.stereo < .02 && audio.spatial < .02 && audio.peak > .001;
    });
    const routes = await viewer.evaluate(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return { channels: audio.surroundRouteChannels, truncated: audio.routesTruncated };
    });
    assert.equal(routes.truncated, false);
    const speakers = routes.channels.map(channel => channel.filter(route => route.contributing).map(route => route.pose));
    assert.equal(speakers.length, 6);
    assert.ok(speakers.every(channel => channel.length >= 1), 'each speaker channel has a contributing spatial route');
    assert.ok(speakers.every(channel => channel.every(source => source[3] === 'HRTF')));
    assert.ok(speakers.slice(0, 4).every(channel => channel.some(source => source[2] < -6)));
    assert.ok(speakers.slice(4).every(channel => channel.some(source => source[2] > -2)));

    await closeWorkspace(viewer);
    await assertWorldLightingKeepsPlayback(viewer);
    await closeWorkspace(viewer);

    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await openView(viewer, 'watch.display');
    await target.selectOption('floating');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'surround');
    const floating = await screenPixels(viewer);
    assert.ok(floating.count > 2_000 && Math.abs(floating.y - active.y) > 12,
      'the same video is visible at the floating monitor position');
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    assert.ok(Math.abs((await screenPixels(viewer)).width - active.width) <= 4);
    assert.equal(await video.evaluate(element => element.srcObject === window.originalMonitorStream), true);
    assert.deepEqual(await viewer.evaluate(() => window.monitorPeers.map(peer => peer.connectionState)), ['connected']);

    await openView(viewer, 'watch.sound');

    await mode.selectOption('stereo');
    await viewer.waitForFunction(() => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return audio?.stereo > .98 && audio.spatial < .02 && audio.surround < .02 && audio.peak > .001;
    });
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    assert.equal((await screenPixels(viewer)).count, 0);

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.visibility').click();
    await openView(viewer, 'watch.sound');
    await mode.selectOption('surround');
    await setSliderValue(viewer, '全体音量', 125);
    await uiControl(viewer, 'monitor.audio.volume').evaluate(input => {
      input.value = '50';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await viewer.evaluate(selector => {
      const video = document.querySelector(selector);
      const audioSource = window.monitorTravelAudioSource;
      window.sharedMonitor = {
        video, peer: window.monitorPeers[0], canvas: document.querySelector('.coast-view'),
        stream: video.srcObject, tracks: video.srcObject.getTracks(),
        audioSource, audioContext: audioSource.context,
      };
    }, videoSelector);

    let inXR = false;
    async function selectDestination(label) {
      const destinations = { '中央展望デッキ': ['overlook', 'main-deck'], '中段中央（R09）': ['cinema', 'center'], '入り江の浜': ['coast', 'inlet'] };
      const [world, place] = destinations[label];
      if (inXR) {
        await prepareSimulatedXRMenu(viewer);
        await openXRHome(viewer);
        await selectXRTarget(viewer, 'nav.travel');
        await selectXRTarget(viewer, `nav.travel.world.${world}`);
        await selectXRTarget(viewer, `travel.${world}.${place}`);
      } else {
        const shell = await openPurpose(viewer, 'travel');
        await uiControl(shell, `nav.travel.world.${world}`).click();
        const destination = uiControl(shell, `travel.${world}.${place}`);
        assert.ok((await destination.textContent()).includes(label));
        try { await destination.click(); }
        catch (error) { await recordTravelFailure(viewer, { world, place }); throw error; }
      }
    }

    async function travelTo(label, world, place) {
      await selectDestination(label);
      await waitForArrival(world, place);
    }

    async function waitForArrival(world, place) {
      await viewer.waitForURL(address => address.searchParams.get('world') === world
        && address.searchParams.get('place') === place && address.searchParams.get('time') === 'day');
      const title = { cinema: '映画館シアター（大）', coast: '入り江と山道', residence: '都心の70階住戸' };
      await viewer.locator('.exploration-world').filter({ hasText: title[world] }).waitFor({ state: 'attached' });
      await viewer.waitForFunction(() => document.activeElement === document.querySelector('.coast-view'));
      assert.equal(await viewer.locator('.coast-view').count(), 1);
      if (!inXR) await openView(viewer, 'watch.display');
    }

    async function assertLiveMedia(beforeTravel, muted = false) {
      assert.equal(await viewer.evaluate(selector => {
        const { video, peer, canvas, stream, tracks, audioSource, audioContext } = window.sharedMonitor;
        return video === document.querySelector(selector) && video.srcObject === stream
          && canvas === document.querySelector('.coast-view') && window.monitorPeers.length === 1
          && window.monitorPeers[0] === peer && peer.connectionState === 'connected'
          && stream.getTracks().length === tracks.length
          && stream.getTracks().every(track => tracks.includes(track) && track.readyState === 'live')
          && window.monitorTravelAudioSource === audioSource && audioSource.context === audioContext
          && audioContext.state === 'running' && audioContext.probe.sources.length === 1
          && audioContext.probe.sources[0] === audioSource;
      }, videoSelector), true, 'the receiver, tracks, media element, canvas, audio source and context are preserved');
      await viewer.waitForFunction(({ selector, beforeTravel, muted }) => {
        const video = document.querySelector(selector);
        const audio = window.monitorSound.read().filter(context => context.hasStream);
        return video.currentTime > beforeTravel + .1 && audio.length === 1 && audio[0].streamSources === 1
          && audio[0].state === 'running' && (muted ? audio[0].peak < .0001 : audio[0].peak > .001);
      }, { selector: videoSelector, beforeTravel, muted });
    }

    async function assertFloatingSound() {
      await viewer.waitForFunction(() => {
        const audio = window.monitorSound.read().find(context => context.hasStream);
        const routes = audio?.spatialRoutes.filter(route => route.contributing) ?? [];
        return audio?.spatial > .98 && audio.stereo < .02 && audio.surround < .02 && audio.peak > .001
          && audio.master > 0 && !audio.routesTruncated
          && routes.length === 2 && routes.every(route => route.pose[3] === 'HRTF'
            && route.pose.slice(0, 3).every(Number.isFinite))
          && Math.hypot(...routes[0].pose.slice(0, 3).map((value, axis) => value - routes[1].pose[axis])) > .25;
      });
      try {
        await viewer.evaluate(() => {
          const { audioSource, audioContext } = window.sharedMonitor;
          const edges = node => audioContext.probe.edges.get(node) ?? [];
          const layout = edges(audioSource).map(edge => edge.node).find(node => node instanceof GainNode
            && node.channelCount === 2 && node.channelCountMode === 'explicit'
            && edges(node).some(edge => edge.node instanceof ChannelSplitterNode));
          const splitter = edges(layout).find(edge => edge.node instanceof ChannelSplitterNode)?.node;
          const feeds = [0, 1].map(channel => edges(splitter).find(edge => edge.output === channel)?.node);
          if (feeds.some(feed => !(feed instanceof GainNode)) || feeds[0] === feeds[1]) {
            throw new Error('Floating audio must retain separate splitter outputs for L and R');
          }
          window.sharedMonitor.edgeTaps = [];
          for (const feed of feeds) {
            const analyser = audioContext.createAnalyser();
            window.sharedMonitor.edgeTaps.push({ feed, analyser });
            feed.connect(analyser);
          }
        });
        await viewer.waitForFunction(() => {
          const taps = window.sharedMonitor.edgeTaps;
          return taps.length === 2 && taps.every(({ analyser }) => {
            const samples = new Float32Array(analyser.fftSize);
            analyser.getFloatTimeDomainData(samples);
            return samples.every(Number.isFinite) && samples.some(sample => Math.abs(sample) > .001);
          });
        });
      } finally {
        await viewer.evaluate(() => {
          const { audioContext, edgeTaps = [] } = window.sharedMonitor;
          for (const { feed, analyser } of edgeTaps) {
            if ((audioContext.probe.edges.get(feed) ?? []).some(edge => edge.node === analyser)) {
              feed.disconnect(analyser);
            }
            analyser.disconnect();
          }
          window.sharedMonitor.edgeTaps = [];
        });
      }
    }

    async function assertPlaybackContinues(beforeTravel, muted = false) {
      await assertLiveMedia(beforeTravel, muted);
      if (!muted) await assertFloatingSound();
      await openView(viewer, 'watch.sound');
      assert.equal(await uiControl(viewer, 'monitor.audio.volume').inputValue(), '50');
      assert.equal(await viewer.getByRole('slider', { name: '全体音量', exact: true }).inputValue(), '125');
      await openView(viewer, 'watch.display');
      assert.equal(await uiControl(viewer, 'monitor.display.visibility').getAttribute('aria-pressed'), 'true');
      await openView(viewer, 'watch.display');
      assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
      assert.ok((await screenPixels(viewer)).count > 2_000, 'shared video is drawn at the new viewpoint');
      await closeWorkspace(viewer);
    }

    const beforeFailure = viewer.url();
    const terrain = '**/coast-overlook/overlook-elevation.bin';
    const failedTravel = [];
    async function observeFailedTravel(stage, trigger, name) {
      const attempt = { name, stage, phase: 'setup', task: null, global: null };
      failedTravel.push(attempt);
      const release = Promise.withResolvers();
      let focusedHandle, controlHandle;
      const handler = async route => {
        await release.promise;
        await route.fulfill({ contentType: 'application/octet-stream', body: 'invalid terrain' });
      };
      await viewer.route(terrain, handler, { times: 1 });
      const requested = viewer.waitForRequest(request => new URL(request.url()).pathname.endsWith('/coast-overlook/overlook-elevation.bin'), { timeout: 15_000 });
      requested.catch(() => {}); // The original promise is awaited below; setup failure still releases the intercepted request.
      try {
        await trigger();
        await requested;
        attempt.phase = 'request-intercepted';
        await openPurpose(viewer, 'travel');
        if (stage === 'places') await uiControl(viewer, 'nav.travel.world.overlook').click();
        await workspace(viewer).locator(`[data-ui-travel-stage="${stage}"]`).waitFor();
        const loading = workspace(viewer).locator('[data-ui-status]').filter({ hasText: '読み込んでいます' });
        await loading.waitFor({ state: 'visible' });
        const retainedId = stage === 'worlds' ? 'nav.travel.world.overlook' : 'travel.overlook.main-deck';
        focusedHandle = await viewer.evaluateHandle(() => document.activeElement);
        controlHandle = await uiControl(viewer, retainedId).elementHandle();
        attempt.loading = await loading.evaluate(node => ({ visible: Boolean(node.getClientRects().length), text: node.textContent }));
        attempt.focusBefore = await focusedHandle.evaluate(node => ({ connected: node.isConnected, tag: node.tagName,
          control: node.getAttribute('data-ui-control'), active: node === document.activeElement }));
        attempt.phase = 'task-opened-before-response';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-loading.png`) });
        }
        assert.ok(attempt.loading.visible && attempt.focusBefore.connected && attempt.focusBefore.active);
        assert.ok(controlHandle, 'the existing task control is retained before releasing the response');
        release.resolve();
        const status = workspace(viewer).locator('[data-ui-status]').filter({ hasText: '読み込めませんでした' });
        await status.waitFor();
        const task = attempt.task = await status.evaluate(node => ({ text: node.textContent, role: node.getAttribute('role'),
          live: node.getAttribute('aria-live'), atomic: node.getAttribute('aria-atomic'), stage: node.closest('[data-ui-travel-stage]').dataset.uiTravelStage }));
        attempt.stability = await viewer.evaluate(({ focused, control, id }) => ({
          focusConnected: focused.isConnected, sameFocus: document.activeElement === focused,
          controlConnected: control.isConnected, sameControl: document.querySelector(`[data-ui-control="${id}"]`) === control,
        }), { focused: focusedHandle, control: controlHandle, id: retainedId });
        attempt.phase = 'task-error-visible';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-task.png`) });
        }
        assert.deepEqual(attempt.stability, { focusConnected: true, sameFocus: true, controlConnected: true, sameControl: true },
          'the later task-status update preserves actual focus and the same existing control without interaction');
        assert.equal(task.role, 'status');
        assert.equal(task.live, 'polite');
        assert.equal(task.atomic, 'true');
        assert.equal(task.stage, stage, 'the later failure is visible inside the still-open travel task');
        await closeWorkspace(viewer);
        const toast = viewer.locator('.exploration-travel-status');
        await toast.waitFor({ state: 'visible' });
        const global = attempt.global = await toast.evaluate(node => {
          const rect = node.getBoundingClientRect();
          return { text: node.textContent, role: node.getAttribute('role'), explicitLive: node.getAttribute('aria-live'),
            inert: Boolean(node.closest('[inert]')), rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
            viewport: [innerWidth, innerHeight] };
        });
        const location = await viewer.evaluate(() => ({ world: new URL(location.href).searchParams.get('world'),
          place: new URL(location.href).searchParams.get('place') }));
        attempt.location = location;
        attempt.phase = 'closed-scene-error-visible';
        if (screenshotDirectory) {
          await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
          await viewer.screenshot({ path: join(screenshotDirectory, `monitor-failed-travel-${name}-global.png`) });
        }
        assert.match(global.text, /読み込めませんでした/);
        assert.equal(global.role, 'status', 'the closed-scene toast has the implicit polite status role');
        assert.equal(global.inert, false);
        assert.ok(global.rect.left >= 0 && global.rect.right <= global.viewport[0]
          && global.rect.top >= 0 && global.rect.bottom <= global.viewport[1]);
      } finally {
        release.resolve();
        await Promise.all([focusedHandle?.dispose(), controlHandle?.dispose()]);
        // Preserve the last reached stage even if a later feedback assertion or wait fails.
        attempt.final = await viewer.evaluate(() => {
          const status = document.querySelector('[data-ui-status]'), toast = document.querySelector('.exploration-travel-status');
          const video = document.querySelector('[data-monitor-video]'), saved = window.sharedMonitor;
          return { stage: document.querySelector('[data-ui-travel-stage]')?.getAttribute('data-ui-travel-stage'),
            taskVisible: Boolean(status?.getClientRects().length), taskError: status?.textContent.includes('読み込めませんでした') ?? false,
            toastVisible: Boolean(toast?.getClientRects().length), toastError: toast?.textContent.includes('読み込めませんでした') ?? false,
            sameMedia: Boolean(saved && video === saved.video && video.srcObject === saved.stream
              && saved.tracks.every(track => video.srcObject.getTracks().includes(track) && track.readyState === 'live')
              && window.monitorPeers[0] === saved.peer && saved.peer.connectionState === 'connected'),
            videoTime: video?.currentTime ?? null, audioPeak: window.monitorSound.read().find(row => row.hasStream)?.peak ?? null };
        }).catch(() => null);
        if (screenshotDirectory) await writeFile(join(screenshotDirectory, 'monitor-failed-travel.json'), JSON.stringify(failedTravel));
        await viewer.unroute(terrain, handler);
      }
    }
    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.target').selectOption('floating');
    assert.equal(await uiControl(viewer, 'monitor.display.target').inputValue(), 'floating');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').isEnabled(), true);
    await uiControl(viewer, 'monitor.display.edit').click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await observeFailedTravel('worlds', () => selectDestination('中央展望デッキ'), 'destination');
    assert.equal(viewer.url(), beforeFailure, 'failed target loading leaves the active world URL in place');
    await openView(viewer, 'watch.display');
    assert.equal(await uiControl(viewer, 'monitor.display.edit').getAttribute('aria-pressed'), 'false', 'Even a failed destination leaves placement safely ended');
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === window.sharedMonitor.stream
      && window.sharedMonitor.peer.connectionState === 'connected', videoSelector);

    const requestedTerrain = Promise.withResolvers();
    const resumeTerrain = Promise.withResolvers();
    await viewer.route(terrain, async route => {
      requestedTerrain.resolve();
      await resumeTerrain.promise;
      await route.continue();
    }, { times: 1 });
    await selectDestination('中央展望デッキ');
    await requestedTerrain.promise;
    let beforeTravel = await video.evaluate(element => element.currentTime);
    try {
      await travelTo('中段中央（R09）', 'cinema', 'center');
    } finally {
      resumeTerrain.resolve();
    }
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'spatial');
    await assertPlaybackContinues(beforeTravel);
    assert.equal(await viewer.locator('.exploration-travel-status').textContent().then(text => text.includes('読み込めませんでした')), false, 'successful retry clears the previous travel error');

    const cinemaUrl = viewer.url();
    await observeFailedTravel('places', () => viewer.evaluate(() => history.back()), 'back');
    await viewer.waitForURL(cinemaUrl);
    await viewer.evaluate(() => history.back());
    await waitForArrival('residence', 'living-theater');
    assert.equal(viewer.url(), beforeFailure, 'a failed Back preserves the destination for retry');
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await viewer.evaluate(() => history.forward());
    await waitForArrival('cinema', 'center');
    assert.equal(viewer.url(), cinemaUrl);

    // Assign the transferred stream to the cinema screen and leave with that room's audio path active.
    await openView(viewer, 'watch.display');
    await target.selectOption('world-screen');
    await openView(viewer, 'watch.sound');
    await mode.selectOption('cinema');
    assert.ok((await screenPixels(viewer)).count > 8_000);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    beforeTravel = await video.evaluate(element => element.currentTime);
    await travelTo('入り江の浜', 'coast', 'inlet');
    await openView(viewer, 'watch.display');
    assert.deepEqual(await uiControl(viewer, 'monitor.display.target').locator('option').evaluateAll(nodes => nodes.map(node => node.value)), ['floating'],
      'A destination without a fixed screen exposes only its supported floating target');
    assert.equal(await target.inputValue(), 'floating', 'The prior world screen cannot remain selected');
    await openView(viewer, 'watch.sound');
    assert.equal(await mode.inputValue(), 'spatial');
    assert.equal(await audioToggle.getAttribute('aria-pressed'), 'false');
    await assertPlaybackContinues(beforeTravel, true);
    await openView(viewer, 'watch.sound');
    await audioToggle.click();
    await assertFloatingSound();
    await setSliderValue(viewer, '全体音量', 0);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak < .0001);
    await setSliderValue(viewer, '全体音量', 125);
    await viewer.waitForFunction(() => window.monitorSound.read().find(context => context.hasStream)?.peak > .001);

    beforeTravel = await video.evaluate(element => element.currentTime);
    await viewer.evaluate(() => history.back());
    await waitForArrival('cinema', 'center');
    await openView(viewer, 'watch.display');
    assert.equal(await target.inputValue(), 'floating');
    await assertPlaybackContinues(beforeTravel);

    beforeTravel = await video.evaluate(element => element.currentTime);
    await viewer.evaluate(() => history.forward());
    await waitForArrival('coast', 'inlet');
    await assertPlaybackContinues(beforeTravel);

    await openView(viewer, 'watch.display');
    await uiControl(viewer, 'monitor.display.edit').click();
    await viewer.locator('.exploration-edit-bar').waitFor({ state: 'visible' });
    await requestXR(viewer);
    inXR = true;
    await viewer.waitForFunction(() => window.xrFixture.xrDraws > 10);
    const xrInput = input => viewer.evaluate(value => window.xrFixture.mutate(value), input);
    beforeTravel = await video.evaluate(element => element.currentTime);
    await xrInput({ side: 'left', axes: [0, -1], frames: 6 });
    await xrInput({ side: 'left', axes: [0, 0] });
    await assertLiveMedia(beforeTravel);

    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.sound');

    beforeTravel = await video.evaluate(element => element.currentTime);
    await selectXRTarget(viewer, 'monitor.audio.toggle');
    await viewer.waitForFunction(() => document.querySelector('[data-ui-control="monitor.audio.toggle"]')?.getAttribute('aria-pressed') === 'false');
    await assertLiveMedia(beforeTravel, true);
    beforeTravel = await video.evaluate(element => element.currentTime);
    await selectXRTarget(viewer, 'monitor.audio.toggle');
    await viewer.waitForFunction(() => document.querySelector('[data-ui-control="monitor.audio.toggle"]')?.getAttribute('aria-pressed') === 'true');
    await assertLiveMedia(beforeTravel);
    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.display');
    await selectXRTarget(viewer, 'monitor.display.edit');
    await viewer.waitForFunction(() => window.xrFixture.ui.viewId === 'watch.placement');
    await selectXRTarget(viewer, 'ui.back');
    await viewer.waitForFunction(() => window.xrFixture.ui.viewId === 'watch.display');
    assert.equal(await viewer.evaluate(() => window.xrFixture.ui.targets.find(target => target.id === 'monitor.display.edit')?.selected), false,
      'Immersive Back clears the same controller placement mode');
    await selectXRTarget(viewer, 'ui.close');

    beforeTravel = await video.evaluate(element => element.currentTime);
    await travelTo('中段中央（R09）', 'cinema', 'center');
    const firstXRDraws = await viewer.evaluate(() => window.xrFixture.xrDraws);
    await viewer.waitForFunction(before => window.xrFixture.xrDraws > before + 10, firstXRDraws);
    assert.deepEqual(await viewer.evaluate(() => {
      const { requests, ends, strayDraws } = window.xrFixture;
      return { requests, ends, strayDraws };
    }), { requests: 1, ends: 0, strayDraws: 0 });
    await prepareSimulatedXRMenu(viewer);
    await openXRHome(viewer);
    await selectXRTarget(viewer, 'nav.watch');
    await selectXRTarget(viewer, 'nav.watch.display');
    await selectXRTarget(viewer, 'monitor.display.target');
    assert.equal(await viewer.evaluate(() => window.xrFixture.ui.targets.some(target => target.id === 'monitor.display.target:floating' && target.selected)), true);
    await assertLiveMedia(beforeTravel);
    const oldDesktopDraws = await viewer.evaluate(() => window.xrFixture.desktopDraws);
    await prepareSimulatedXRMenu(viewer);
    await exitXR(viewer);
    inXR = false;
    await viewer.waitForFunction(before => window.xrFixture.ends === 1 && window.xrFixture.desktopDraws > before,
      oldDesktopDraws);
    await assertPlaybackContinues(beforeTravel);

    await button(sender, '共有を停止').click();
    await viewer.waitForFunction(selector => document.querySelector(selector)?.srcObject === null, videoSelector);
    await viewer.waitForFunction(() => window.sharedMonitor.peer.connectionState === 'closed'
      && window.sharedMonitor.tracks.every(track => track.readyState === 'ended')
      && window.monitorSound.read().some(context => context.hasStream && context.state === 'closed'));

    await viewer.evaluate(() => history.back());
    await waitForArrival('coast', 'inlet');
    assert.equal(await video.evaluate(element => element.srcObject), null);
    assert.deepEqual(errors, []);
  } finally {
    await Promise.all([sender.context().close(), viewer.context().close()]);
  }
});
