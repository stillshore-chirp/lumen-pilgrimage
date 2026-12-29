import { closeWorkspace, currentView, openPurpose, openView, requireView, travelTo as navigateTo, uiControl, workspace } from '../exploration-ui-helpers.mjs';
import { chromium } from '../isolated-chromium.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before } from 'node:test';
import { preview } from 'vite';

const timeout = 90_000;
const viewport = { width: 1024, height: 680 };
const screenshotDirectory = process.env.COAST_SCREENSHOTS;
const rendererRequestMode = process.env.MONITOR_BROWSER_GPU === 'native' ? 'native'
  : process.env.MONITOR_BROWSER_GPU === 'metal' ? 'metal' : 'default';
const videoSelector = '[data-monitor-video]';
let server;
let browser;
let url;

let monitorFailureSequence = 0;
async function recordMonitorFailure(page, category, read, input) {
  if (!screenshotDirectory) return;
  let timer;
  try {
    const snapshot = await Promise.race([
      page.evaluate(read, input).catch(() => ({ unavailable: true })),
      new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: true, rendererUnresponsive: true }), 2000); }),
    ]);
    await writeFile(join(screenshotDirectory, `monitor-failure-${++monitorFailureSequence}.json`),
      JSON.stringify({ category, snapshot })).catch(() => {});
  } finally { clearTimeout(timer); }
}
async function recordTravelFailure(page, target) {
  await recordMonitorFailure(page, 'TRAVEL_ACTION_FAILED', ({ world, place }) => {
    const worlds = ['coast', 'residence', 'cinema', 'overlook', 'atrium', 'lake'];
    const places = ['inlet', 'living-theater', 'center', 'main-deck'];
    const safeWorld = value => worlds.includes(value) ? value : 'other';
    const safePlace = value => places.includes(value) ? value : 'other';
    const dialog = document.getElementById('exploration-ui-dialog'), body = dialog?.querySelector('[data-ui-view]');
    const views = ['home', 'travel', 'watch.source', 'watch.session', 'watch.sound', 'watch.screening', 'preferences.xr',
      'preferences.display', 'environment.sound', 'environment.lighting'];
    const node = worlds.includes(world) && places.includes(place)
      ? dialog?.querySelector(`[data-ui-control="travel.${world}.${place}"]`) : null;
    const box = node?.getBoundingClientRect(), style = node ? getComputedStyle(node) : null;
    const current = new URL(location.href);
    return { requested: { world: safeWorld(world), place: safePlace(place) },
      current: { world: safeWorld(current.searchParams.get('world')), place: safePlace(current.searchParams.get('place')) },
      view: views.includes(body?.dataset.uiView) ? body.dataset.uiView : 'other',
      travelStage: ['worlds', 'places'].includes(body?.dataset.uiTravelStage) ? body.dataset.uiTravelStage : 'other',
      dialogOpen: dialog?.open === true,
      destination: { exists: Boolean(node), connected: node?.isConnected ?? false, disabled: node?.disabled ?? null,
        visible: Boolean(node?.getClientRects().length && style?.display !== 'none' && style?.visibility === 'visible'),
        bounds: box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null },
      viewport: { width: innerWidth, height: innerHeight } };
  }, { world: target.world, place: target.place });
}
async function navigateMonitorWithEvidence(page, target) {
  try { return await navigateTo(page, target); }
  catch (error) { await recordTravelFailure(page, target); throw error; }
}

before(async () => {
  server = await preview({ logLevel: 'error',
    ...(process.env.MONITOR_TEST_DIST ? { build: { outDir: process.env.MONITOR_TEST_DIST } } : {}),
    preview: { host: '127.0.0.1', port: 0 } });
  url = new URL(`http://127.0.0.1:${server.httpServer.address().port}/`);
  browser = await chromium.launch({
    channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: [...(rendererRequestMode === 'native' ? ['--enable-gpu']
      : rendererRequestMode === 'metal' ? ['--enable-gpu', '--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
      '--disable-background-timer-throttling', '--disable-renderer-backgrounding'],
  });
  if (screenshotDirectory) {
    await mkdir(screenshotDirectory, { recursive: true });
    await writeFile(join(screenshotDirectory, 'monitor-browser-runner.json'), JSON.stringify({ browserVersion: browser.version(), rendererRequestMode, viewport }));
  }
});

after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

function observeOwnedRendererEnvironment() {
  let captured = false;
  const observe = () => {
    const canvas = document.querySelector('canvas.coast-view');
    if (!canvas || captured) return;
    captured = true; observer.disconnect();
    requestAnimationFrame(() => {
      let rendererClass = 'unknown', contextLost = null;
      let bufferWidth = null, bufferHeight = null;
      try {
        // This canvas is attached by the already-created application renderer.
        // Raw driver strings stay local and are never retained or serialized.
        const gl = canvas.getContext('webgl2'), info = gl?.getExtension('WEBGL_debug_renderer_info');
        const name = gl ? String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : '';
        if (/SwiftShader|llvmpipe|softpipe|software|\bWARP\b|Microsoft Basic/i.test(name)) rendererClass = 'software';
        else if (/\bNVIDIA\b|\bAMD\b|\bATI\b|\bIntel\b|\bQualcomm\b|\bAdreno\b|\bApple\b/i.test(name)) rendererClass = 'hardware';
        contextLost = gl?.isContextLost() ?? null; bufferWidth = gl?.drawingBufferWidth ?? null; bufferHeight = gl?.drawingBufferHeight ?? null;
      } catch { /* Keep the fixed unknown classification. */ }
      const snapshot = { rendererClass, contextLost, bufferWidth, bufferHeight, width: innerWidth, height: innerHeight, dpr: devicePixelRatio };
      window.monitorBrowserEnvironment = snapshot;
      window.__recordMonitorEnvironment?.(snapshot).catch(() => {});
    });
  };
  const observer = new MutationObserver(observe);
  observer.observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] }); observe();
}
let monitorEnvironmentSequence = 0;
const monitorAbortClosures = new Set();
async function newPage(testContext) {
  // A subsequent test must not create a renderer until an aborted owner's contexts have closed.
  await Promise.all([...monitorAbortClosures]);
  const page = await browser.newPage({ viewport });
  if (testContext) {
    // Node marks a timed-out test failed without cancelling its outstanding Playwright actions.
    // Close only this test's owned context so its body cannot keep rendering beside the next test.
    const closeOnAbort = () => {
      const closing = page.context().close().catch(() => { throw new Error('MONITOR_ABORT_CONTEXT_CLOSE_FAILED'); });
      monitorAbortClosures.add(closing);
      void closing.then(() => monitorAbortClosures.delete(closing), () => {});
    };
    testContext.signal.addEventListener('abort', closeOnAbort, { once: true });
    page.once('close', () => testContext.signal.removeEventListener('abort', closeOnAbort));
    if (testContext.signal.aborted) closeOnAbort();
  }
  page.setDefaultTimeout(12_000);
  if (screenshotDirectory) {
    await page.exposeFunction('__recordMonitorEnvironment', async value => {
      const numeric = key => Number.isFinite(value?.[key]) ? value[key] : null;
      const snapshot = { rendererClass: ['hardware', 'software', 'unknown'].includes(value?.rendererClass) ? value.rendererClass : 'unknown',
        contextLost: typeof value?.contextLost === 'boolean' ? value.contextLost : null,
        bufferWidth: numeric('bufferWidth'), bufferHeight: numeric('bufferHeight'), width: numeric('width'), height: numeric('height'), dpr: numeric('dpr') };
      await writeFile(join(screenshotDirectory, `monitor-environment-${++monitorEnvironmentSequence}.json`),
        JSON.stringify({ browserVersion: browser.version(), rendererRequestMode, ...snapshot })).catch(() => {});
    });
    await page.addInitScript(observeOwnedRendererEnvironment);
  }
  return page;
}

function observeMonitorColdStart() {
  const state = window.monitorColdStartPreparation = { entryAtMs: null, frames: [], contextLost: false,
    entryConnected: false, entryVisible: false };
  document.addEventListener('webglcontextlost', () => { state.contextLost = true; }, true);
  const observer = new MutationObserver(() => {
    const entry = document.querySelector('[data-ui-entry]');
    if (!entry || state.entryAtMs !== null) return;
    state.entryAtMs = performance.now(); observer.disconnect();
    const frame = timestamp => {
      state.frames.push({ timestampMs: timestamp, atMs: performance.now() });
      if (state.frames.length < 2) { window.requestAnimationFrame(frame); return; }
      const box = entry.getBoundingClientRect(), style = getComputedStyle(entry);
      state.entryConnected = entry.isConnected;
      state.entryVisible = entry.isConnected && box.width > 0 && box.height > 0
        && style.display !== 'none' && style.visibility !== 'hidden';
      state.contextLost ||= document.querySelector('canvas.coast-view')?.getContext('webgl2')?.isContextLost() ?? false;
    };
    window.requestAnimationFrame(frame);
  });
  observer.observe(document, { childList: true, subtree: true });
}

async function waitForMonitorColdStart(page, category) {
  // This conditions only explicitly opted-in cold fixtures; actual UI actions retain their old bounds.
  try {
    await page.waitForFunction(() => window.monitorColdStartPreparation?.frames.length === 2, null, { timeout: 60_000 });
    const startup = await page.evaluate(() => window.monitorColdStartPreparation);
    assert.equal(startup.entryConnected && startup.entryVisible, true, 'two actual post-entry Window frames precede UI actuation');
    assert.ok(startup.frames[1].timestampMs > startup.frames[0].timestampMs, 'preparation observes distinct Window frames');
    assert.equal(startup.contextLost, false, 'cold preparation retains the actual context');
    return startup;
  } catch {
    await recordMonitorFailure(page, category, () => window.monitorColdStartPreparation ?? { unavailable: true });
    throw new Error(category);
  }
}

async function setSliderValue(page, name, value) {
  const previous = await workspace(page).isVisible() ? await currentView(page) : undefined;
  await openView(page, 'environment.sound');
  await page.getByRole('slider', { name, exact: true }).evaluate((slider, nextValue) => {
    slider.value = String(nextValue);
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }, value);
  if (previous) await openView(page, previous); else await closeWorkspace(page);
}

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

async function xrStatus(page) {
  const control = uiControl(page, 'xr.session.entry');
  const row = page.locator('.exploration-control').filter({ has: control });
  const messages = row.locator('[role="status"][aria-live="polite"]');
  await messages.waitFor({ state: 'visible' });
  assert.equal(await messages.count(), 1, 'The actual VR control row exposes one polite live status');
  assert.equal(await messages.getAttribute('aria-atomic'), 'true');
  assert.deepEqual(await control.evaluate(node => {
    const ids = (node.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const region = node.closest('.exploration-control').querySelector('[role="status"][aria-live="polite"]');
    return { descriptions: ids.length, distinct: new Set(ids).size === ids.length,
      associated: ids.every(id => region.contains(document.getElementById(id))) };
  }), { descriptions: 2, distinct: true, associated: true },
  'Both native descriptions remain associated with the single user-visible VR status region');
  return messages;
}



async function assertWorldLightingKeepsPlayback(viewer) {
  const lighting = await openView(viewer, 'environment.lighting');
  const video = viewer.locator(videoSelector);
  await video.evaluate(element => {
    window.lightingPlayback = { stream: element.srcObject, peer: window.monitorPeers[0] };
  });
  for (const [label, mode] of [['一括点灯', 'on'], ['一括消灯', 'off'], ['既定', 'auto']]) {
    const before = await video.evaluate(element => element.currentTime);
    const control = uiControl(lighting, `settings.lighting.${mode}`);
    await control.click();
    assert.equal(await lighting.locator(`[data-ui-command-status="settings.lighting.${mode}"]`).textContent(), '選択中');
    assert.equal(await video.evaluate(element => {
      const { stream, peer } = window.lightingPlayback;
      return element.srcObject === stream && window.monitorPeers.length === 1
        && window.monitorPeers[0] === peer && peer.connectionState === 'connected';
    }), true, `the same connection and stream survive ${label}`);
    await viewer.waitForFunction(({ selector, before }) => {
      const audio = window.monitorSound.read().find(context => context.hasStream);
      return document.querySelector(selector).currentTime > before + .1 && audio?.peak > .001;
    }, { selector: videoSelector, before });
  }
  await closeWorkspace(viewer);
}

async function restoreMonitorTask(viewer, view, connected) {
  if (view === 'watch.source' || view === 'watch.session') {
    await openPurpose(viewer, 'watch');
    await requireView(viewer, connected ? 'watch.session' : 'watch.source');
  } else await openView(viewer, view);
}

async function screenPixels(viewer, file) {
  const restoreView = await workspace(viewer).isVisible() ? await currentView(viewer) : undefined;
  const media = await viewer.evaluateHandle(selector => {
    const video = document.querySelector(selector);
    return { video, stream: video.srcObject, tracks: video.srcObject?.getTracks() ?? [], peers: window.monitorPeers.slice() };
  }, videoSelector);
  try {
    if (restoreView) await closeWorkspace(viewer);
    const path = screenshotDirectory && file ? join(screenshotDirectory, `${file}.png`) : undefined;
    // The public Close returns to unobstructed scenery. A nonmodal placement bar
    // stays active; only its ordinary overlay is omitted from the scene sample.
    const screenshot = await viewer.screenshot({ path, style: '.coast-ui { visibility: hidden !important }' });
    assert.equal(await media.evaluate((before, selector) => {
      const video = document.querySelector(selector);
      return video === before.video && video.srcObject === before.stream
        && window.monitorPeers.length === before.peers.length
        && before.peers.every((peer, index) => window.monitorPeers[index] === peer)
        && (!before.stream || before.tracks.length === before.stream.getTracks().length
          && before.tracks.every(track => before.stream.getTracks().includes(track) && track.readyState === 'live'));
    }, videoSelector), true, 'Closing only the viewing task preserves its video, peer, stream and live tracks');
    return await viewer.evaluate(async encoded => {
    const binary = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([binary], { type: 'image/png' }));
    const { width, height } = bitmap;
    const sample = document.createElement('canvas');
    sample.width = width;
    sample.height = height;
    const context = sample.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const { data } = context.getImageData(0, 0, width, height);
    let count = 0;
    let left = width;
    let top = height;
    let right = 0;
    let bottom = 0;
    for (let y = 0; y < height; y += 2) {
      for (let x = 0; x < width; x += 2) {
        const index = (y * width + x) * 4;
        if (data[index] < 180 || data[index + 1] > 60 || data[index + 2] < 145) continue;
        count += 1;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
      }
    }
    return { count, width: right - left, height: bottom - top, x: (left + right) / 2, y: (top + bottom) / 2 };
  }, screenshot.toString('base64'));
  } finally {
    const connected = await media.evaluate(before => Boolean(before.stream));
    await media.dispose();
    if (restoreView) await restoreMonitorTask(viewer, restoreView, connected);
  }
}

let dragObservation = 0;

async function drag(viewer, frame, dx, dy) {
  const name = `monitor-drag-${++dragObservation}`;
  await viewer.evaluate(() => {
    window.monitorDragProbe?.abort.abort();
    const canvas = document.querySelector('canvas.coast-view');
    const abort = new AbortController(), events = [];
    window.monitorDragProbe = { abort, events };
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'gotpointercapture', 'lostpointercapture', 'click']) {
      document.addEventListener(type, event => {
        if (events.length >= 80) return;
        const target = event.target;
        const command = target instanceof Element ? target.closest('[data-ui-control]')?.dataset.uiControl : undefined;
        // Only geometry and fixed command IDs are observed, never text or input values.
        queueMicrotask(() => events.push({ type, command, targetTag: target?.tagName,
          targetIsCanvas: target === canvas, pointerId: event.pointerId, button: event.button,
          buttons: event.buttons, x: event.clientX, y: event.clientY, trusted: event.isTrusted,
          prevented: event.defaultPrevented, capture: Number.isInteger(event.pointerId) && canvas.hasPointerCapture(event.pointerId) }));
      }, { capture: true, signal: abort.signal });
    }
  });
  let downAttempted = false, captured, trace;
  try {
    const beforePath = screenshotDirectory ? join(screenshotDirectory, `${name}-normal-before.png`) : undefined;
    const screenshot = await viewer.screenshot({ path: beforePath, scale: 'css' });
    const observed = await viewer.evaluate(async ({ encoded, frame, dx, dy }) => {
      const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const sample = document.createElement('canvas');
      sample.width = bitmap.width; sample.height = bitmap.height;
      const context = sample.getContext('2d'); context.drawImage(bitmap, 0, 0); bitmap.close();
      const image = context.getImageData(0, 0, sample.width, sample.height);
      const canvas = document.querySelector('canvas.coast-view');
      const rect = element => {
        const box = element.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height };
      };
      const geometry = ['canvas.coast-view', '.exploration-edit-bar', '.exploration-hud'].map(selector => {
        const element = document.querySelector(selector), style = getComputedStyle(element);
        return { selector, rect: rect(element), hidden: element.hidden, display: style.display, pointerEvents: style.pointerEvents };
      });
      const controls = [...document.querySelectorAll('.exploration-edit-bar [data-ui-control]')]
        .map(element => ({ id: element.dataset.uiControl, rect: rect(element) }));
      const identify = (x, y) => {
        const target = document.elementFromPoint(x, y);
        return { x, y, targetTag: target?.tagName, command: target?.closest('[data-ui-control]')?.dataset.uiControl,
          canvas: target === canvas };
      };
      const magenta = (x, y) => {
        const index = (Math.round(y) * image.width + Math.round(x)) * 4;
        return image.data[index] >= 180 && image.data[index + 1] <= 60 && image.data[index + 2] >= 145;
      };
      const left = frame.x - frame.width / 2, top = frame.y - frame.height / 2;
      const grid = (minimum, size, center) => [...new Set([
        minimum + 4, minimum + 8, minimum + 12, center,
        ...Array.from({ length: Math.max(0, Math.floor((size - 36) / 12) + 1) }, (_, index) => minimum + 18 + index * 12),
        minimum + size - 12, minimum + size - 8, minimum + size - 4,
      ])].filter(value => value > minimum && value < minimum + size);
      const candidates = [];
      for (const y of grid(top, frame.height, frame.y)) {
        for (const x of grid(left, frame.width, frame.x)) {
          const neighbourhood = [-2, 0, 2].flatMap(yOffset => [-2, 0, 2].map(xOffset => ({ x: x + xOffset, y: y + yOffset })));
          if (!neighbourhood.every(point => magenta(point.x, point.y) && document.elementFromPoint(point.x, point.y) === canvas)) continue;
          if (x + dx < 0 || x + dx >= innerWidth || y + dy < 0 || y + dy >= innerHeight) continue;
          const clearance = Math.min(x - left, left + frame.width - x, y - top, top + frame.height - y,
            ...geometry.filter(item => item.selector !== 'canvas.coast-view' && !item.hidden && item.display !== 'none')
              .map(({ rect: box }) => Math.hypot(Math.max(box.x - x, 0, x - box.x - box.width), Math.max(box.y - y, 0, y - box.y - box.height))));
          candidates.push({ x, y, clearance });
        }
      }
      candidates.sort((a, b) => b.clearance - a.clearance || a.y - b.y || a.x - b.x);
      return { viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, image: [image.width, image.height], geometry, controls,
        centroidHit: identify(frame.x, frame.y), candidateCount: candidates.length,
        candidateHits: candidates.slice(0, 12).map(point => ({ ...point, ...identify(point.x, point.y) })), start: candidates[0],
        mode: document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value,
        editing: canvas.classList.contains('monitor-editing'), delta: [dx, dy] };
    }, { encoded: screenshot.toString('base64'), frame, dx, dy });
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${name}-before.json`), JSON.stringify(observed, null, 2) + '\n');
    assert.deepEqual(observed.image, observed.viewport, 'The normal UI snapshot and mouse coordinates both use CSS pixels');
    assert.equal(observed.dpr, 1, 'The existing monitor geometry case uses its original DPR1 condition');
    assert.equal(observed.editing, true);
    assert.ok(['move', 'rotate', 'scale'].includes(observed.mode));
    assert.ok(observed.start, 'The visible UI must leave a real monitor surface exposed for ordinary dragging');
    const point = observed.start;
    await viewer.mouse.move(point.x, point.y);
    downAttempted = true;
    await viewer.mouse.down();
    captured = await viewer.evaluate(() => {
      const down = window.monitorDragProbe.events.findLast(event => event.type === 'pointerdown');
      const canvas = document.querySelector('canvas.coast-view');
      return { down, capture: Boolean(down && canvas.hasPointerCapture(down.pointerId)) };
    });
    if (screenshotDirectory) await writeFile(join(screenshotDirectory, `${name}-down.json`), JSON.stringify(captured, null, 2) + '\n');
    assert.ok(captured.down?.targetIsCanvas && captured.down.trusted && captured.down.button === 0,
      'An ordinary primary pointerdown reaches the visible canvas surface');
    assert.equal(captured.capture, true, 'The production monitor ray hit must accept the drag and capture its pointer');
    // gotpointercapture may arrive with the next event; hasPointerCapture above is immediate.
    await viewer.mouse.move(point.x + dx, point.y + dy, { steps: 4 });
  } finally {
    if (downAttempted) await viewer.mouse.up();
    await viewer.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    trace = await viewer.evaluate(() => {
      const probe = window.monitorDragProbe;
      probe.abort.abort();
      const down = probe.events.findLast(event => event.type === 'pointerdown');
      return { events: probe.events, captureAfterUp: Boolean(down
        && document.querySelector('canvas.coast-view').hasPointerCapture(down.pointerId)) };
    });
    if (screenshotDirectory) {
      await writeFile(join(screenshotDirectory, `${name}-events.json`), JSON.stringify(trace, null, 2) + '\n');
      await viewer.screenshot({ path: join(screenshotDirectory, `${name}-normal-after.png`), scale: 'css' });
    }
  }
  assert.ok(trace.events.some(event => event.type === 'gotpointercapture' && event.pointerId === captured.down.pointerId && event.targetIsCanvas));
  assert.ok(trace.events.some(event => event.type === 'lostpointercapture' && event.pointerId === captured.down.pointerId && event.targetIsCanvas));
  assert.equal(trace.captureAfterUp, false);
  assert.equal(trace.events.filter(event => event.type === 'click' && event.command).length, 0,
    'A canvas drag must not activate an editing command underneath its old centroid');
}

async function waitForMix(viewer, { natural, monitor, spatial }) {
  await viewer.waitForFunction(({ natural, monitor, spatial }) => {
    const contexts = window.monitorSound.read();
    const scenery = contexts.find(context => !context.hasStream);
    const screen = contexts.find(context => context.hasStream);
    const matches = ({ peak, state }, audible) =>
      audible ? state === 'running' && peak > 0.001 : state === 'closed' || peak < 0.0001;
    if (!scenery || !screen || !matches(scenery, natural) || !matches(screen, monitor)) return false;
    if (spatial === undefined) return true;
    // The two native branch gains settle at 1 and 0 after crossfade.
    return spatial ? screen.spatial > 0.98 && screen.stereo < 0.02 : screen.stereo > 0.98 && screen.spatial < 0.02;
  }, { natural, monitor, spatial }, { polling: 100 });
}

export { assertWorldLightingKeepsPlayback, browser, button, drag, navigateMonitorWithEvidence, newPage, observeMonitorColdStart, recordMonitorFailure, recordTravelFailure, restoreMonitorTask, screenPixels, screenshotDirectory, setSliderValue, timeout, url, videoSelector, viewport, waitForMix, waitForMonitorColdStart, xrStatus };
