import { prepareSimulatedXRMenu } from './simulated-xr-menu-setup.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { installSyntheticCapture, observePeers, requestPairing, waitForVideo } from './monitor-browser-fixtures.mjs';
import { installSimulatedXR } from './simulated-xr.mjs';
import {
  backWorkspace, closeWorkspace, currentView, exitXR, openHome, openPurpose, openView,
  prepareNativeSelectKey, requireView, setQuality, startXR, travelTo, uiControl, workspace,
} from './exploration-ui-helpers.mjs';

const timeout = 90_000;
const evidenceDirectory = process.env.EXPLORATION_UI_SCREENSHOTS;
let context;
let server;
let origin;
let ownedDirectory;
let zoomWorker;

before(async () => {
  ownedDirectory = await mkdtemp(join(tmpdir(), 'lumen-exploration-ui-'));
  const extension = join(ownedDirectory, 'zoom-extension');
  await mkdir(extension);
  // A test-only extension uses no content script, host/tabs permission, storage or network.
  await writeFile(join(extension, 'manifest.json'), JSON.stringify({
    manifest_version: 3, name: 'Owned tab zoom regression fixture', version: '1.0',
    background: { service_worker: 'worker.js' },
  }));
  await writeFile(join(extension, 'worker.js'), 'chrome.runtime.onMessage.addListener(() => false);\n');
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  // Playwright documents extension side-loading for its bundled Chromium persistent context.
  // Branded Chrome/Edge do not support those side-loading flags.
  context = await chromium.launchPersistentContext(join(ownedDirectory, 'profile'), {
    channel: 'chromium', viewport: null,
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, '--enable-unsafe-swiftshader'],
  });
  [zoomWorker] = context.serviceWorkers();
  if (!zoomWorker) zoomWorker = await context.waitForEvent('serviceworker', { timeout: 15_000 });
  if (evidenceDirectory) await mkdir(evidenceDirectory, { recursive: true });
});

after(async () => {
  try { await context?.close(); }
  finally {
    try { await server?.close(); }
    finally { if (ownedDirectory) await rm(ownedDirectory, { recursive: true, force: true }); }
  }
});

function installInputProbe() {
  const probe = { camera: null, viewRotation: null, pad: { axes: [0, 0, 0, 0], pressed: [] } };
  window.explorationUIProbe = probe;
  const gl = WebGL2RenderingContext.prototype;
  const location = gl.getUniformLocation;
  const vector = gl.uniform3f;
  const matrix = gl.uniformMatrix4fv;
  const cameraUniforms = new WeakSet();
  const viewUniforms = new WeakSet();
  gl.getUniformLocation = function (program, name) {
    const value = location.call(this, program, name);
    if (value && name === 'cameraPosition') cameraUniforms.add(value);
    if (value && name === 'viewMatrix') viewUniforms.add(value);
    return value;
  };
  gl.uniform3f = function (uniform, x, y, z) {
    if (cameraUniforms.has(uniform)) probe.camera = [x, y, z];
    return vector.call(this, uniform, x, y, z);
  };
  gl.uniformMatrix4fv = function (uniform, transpose, value, ...rest) {
    if (viewUniforms.has(uniform)) probe.viewRotation = Array.from(value).slice(0, 12);
    return matrix.call(this, uniform, transpose, value, ...rest);
  };
  Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [{
    id: 'Regression standard controller', index: 0, connected: true, mapping: 'standard',
    timestamp: performance.now(), axes: probe.pad.axes,
    buttons: Array.from({ length: 17 }, (_, index) => ({ pressed: probe.pad.pressed.includes(index),
      touched: probe.pad.pressed.includes(index), value: probe.pad.pressed.includes(index) ? 1 : 0 })),
  }] });
}

async function newPage(t, { world = 'coast', viewport = { width: 1280, height: 800 }, deviceScaleFactor } = {}) {
  const ownedContext = deviceScaleFactor === undefined ? undefined
    : await context.browser().newContext({ viewport, deviceScaleFactor });
  const page = await (ownedContext ?? context).newPage();
  t.after(async () => {
    await page.close();
    await ownedContext?.close();
  });
  page.setDefaultTimeout(15_000);
  if (viewport) await page.setViewportSize(viewport);
  const errors = [];
  page.on('pageerror', () => errors.push('page error'));
  await page.addInitScript(installInputProbe);
  await page.goto(`${origin}/?world=${world}&time=night`, { waitUntil: 'commit' });
  await page.locator('[data-ui-entry]').waitFor();
  await page.waitForFunction(() => Boolean(window.explorationUIProbe.camera && window.explorationUIProbe.viewRotation));
  const scripts = await page.locator('script[src]').evaluateAll(nodes => nodes.map(node => new URL(node.src).pathname));
  assert.ok(scripts.some(path => /^\/assets\/main-[^/]+\.js$/.test(path)), 'Use the built product entry');
  assert.ok(scripts.every(path => !path.includes('@vite/client')), 'Do not substitute development modules');
  return { page, errors };
}

async function frames(page, count = 4) {
  await page.evaluate(count => new Promise(resolve => {
    let remaining = count;
    const next = () => { if (--remaining <= 0) resolve(); else requestAnimationFrame(next); };
    requestAnimationFrame(next);
  }), count);
}

async function metrics(page) {
  return page.evaluate(() => ({
    inner: [innerWidth, innerHeight], client: [document.documentElement.clientWidth, document.documentElement.clientHeight],
    outer: [outerWidth, outerHeight], screen: [screen.width, screen.height], dpr: devicePixelRatio,
    visualViewport: visualViewport && { width: visualViewport.width, height: visualViewport.height, scale: visualViewport.scale,
      offsetLeft: visualViewport.offsetLeft, offsetTop: visualViewport.offsetTop },
  }));
}

function pngBounds(bytes) {
  assert.ok(bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])), 'Capture is a native PNG');
  assert.equal(bytes.toString('ascii', 12, 16), 'IHDR');
  const size = { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  assert.ok(size.width > 0 && size.height > 0, 'The PNG has a measured surface extent');
  return size;
}

async function capture(page, name, details, { physicalSurface = false } = {}) {
  if (!evidenceDirectory && !physicalSurface) return;
  const dom = await metrics(page);
  let bytes;
  let captureDetails;
  if (physicalSurface) {
    const session = await page.context().newCDPSession(page);
    try {
      const layout = await session.send('Page.getLayoutMetrics');
      const parameters = { format: 'png', fromSurface: true, captureBeyondViewport: false };
      // CDP clip rectangles use DIP; DOM rects use CSS pixels after page zoom.
      // Capturing the surface without a clip avoids passing CSS dimensions as DIP.
      const result = await session.send('Page.captureScreenshot', parameters);
      bytes = Buffer.from(result.data, 'base64');
      const png = pngBounds(bytes);
      const visual = layout.cssVisualViewport;
      const cssToPhysical = dom.dpr * visual.scale;
      const expected = { width: Math.round(visual.clientWidth * cssToPhysical), height: Math.round(visual.clientHeight * cssToPhysical) };
      const controls = await workspace(page).locator('[data-ui-back], [data-ui-close]').evaluateAll(nodes =>
        nodes.filter(node => node.getClientRects().length).map(node => {
          const box = node.getBoundingClientRect();
          return { id: node.hasAttribute('data-ui-close') ? 'close' : 'back',
            css: { x: box.x, y: box.y, width: box.width, height: box.height } };
        }));
      const physical = box => ({ x: (box.x - visual.offsetX) * cssToPhysical, y: (box.y - visual.offsetY) * cssToPhysical,
        width: box.width * cssToPhysical, height: box.height * cssToPhysical });
      const physicalControls = controls.map(control => ({ ...control, physical: physical(control.css) }));
      const physicalWorkspace = details.layout?.box && physical(details.layout.box);
      captureDetails = { api: 'CDP.Page.captureScreenshot', parameters, clipOmitted: true,
        viewportEmulation: page.viewportSize(), dom, cssLayoutViewport: layout.cssLayoutViewport,
        cssVisualViewport: visual, cssContentSize: layout.cssContentSize,
        legacyDeviceViewportDiagnostic: { layout: layout.layoutViewport, visual: layout.visualViewport },
        png, expectedPhysicalExtent: expected, cssToPhysical, physicalWorkspace, controls: physicalControls };
      assert.ok(Math.abs(png.width - expected.width) <= 1 && Math.abs(png.height - expected.height) <= 1,
        'The PNG covers the measured browser surface rather than a CSS-sized crop');
      for (const id of ['close', 'back']) assert.ok(physicalControls.some(control => control.id === id),
        'The captured task has measured Close and Back targets');
      for (const box of [physicalWorkspace, ...physicalControls.map(control => control.physical)]) {
        assert.ok(box && box.width > 0 && box.height > 0 && box.x >= -1 && box.y >= -1
          && box.x + box.width <= png.width + 1 && box.y + box.height <= png.height + 1,
        'The workspace and its utilities fit inside the captured physical PNG');
      }
    } finally { await session.detach(); }
  } else {
    bytes = await page.screenshot({ scale: 'device' });
    captureDetails = { api: 'Playwright.page.screenshot', scale: 'device', requestedClip: null,
      viewportEmulation: page.viewportSize(), dom, png: pngBounds(bytes) };
  }
  if (evidenceDirectory) {
    await writeFile(join(evidenceDirectory, `${name}.png`), bytes);
    await writeFile(join(evidenceDirectory, `${name}.json`), JSON.stringify({ ...details, capture: captureDetails }, null, 2) + '\n');
  }
}

async function assertLayout(page) {
  const shell = workspace(page);
  const layout = await shell.evaluate(element => {
    const box = element.getBoundingClientRect();
    const controls = [...element.querySelectorAll('button, input, select, textarea')]
      .filter(node => node.getClientRects().length && !node.closest('[inert]'));
    return {
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      horizontalOverflow: element.scrollWidth > element.clientWidth,
      fonts: controls.map(node => Number.parseFloat(getComputedStyle(node).fontSize)),
      targets: controls.map(node => ({ id: node.dataset.uiControl ?? node.dataset.uiBack ?? node.dataset.uiClose ?? node.tagName,
        width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })),
    };
  });
  const { inner } = await metrics(page);
  assert.ok(layout.box.x >= 0 && layout.box.y >= 0);
  assert.ok(layout.box.x + layout.box.width <= inner[0] + 1);
  assert.ok(layout.box.y + layout.box.height <= inner[1] + 1);
  assert.equal(layout.horizontalOverflow, false, 'The workspace has no horizontal scrolling');
  assert.ok(layout.fonts.length > 0 && layout.fonts.every(size => size >= 20), 'Primary interactive text retains the design size');
  assert.ok(layout.targets.every(target => target.width >= 44 && target.height >= 44), 'Controls retain usable targets');
  for (const utility of ['[data-ui-back]', '[data-ui-close]']) {
    const control = shell.locator(utility);
    if (!(await control.isVisible())) continue;
    assert.ok(await control.evaluate(element => {
      const box = element.getBoundingClientRect();
      return box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
        && element.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), 'Back and Close stay reachable above scrolling content');
  }
  return layout;
}

test('the shared workspace follows purposes, Back and Close with native names and restored focus', { timeout }, async t => {
  const { page, errors } = await newPage(t, { world: 'residence' });
  for (const purpose of ['travel', 'watch', 'environment', 'equipment', 'preferences']) {
    await openPurpose(page, purpose);
    const view = await currentView(page);
    assert.ok(view.startsWith(purpose), 'The purpose opens its own task');
    await backWorkspace(page, 'home');
    await closeWorkspace(page);
    assert.equal(await page.locator('[data-ui-entry]').evaluate(node => document.activeElement === node), true);
  }
  assert.deepEqual(errors, []);
});

test('the open workspace owns keyboard and gamepad input while native Tab stays inside', { timeout }, async t => {
  const { page, errors } = await newPage(t);
  await openHome(page);
  const shell = workspace(page);
  const before = await page.evaluate(() => window.explorationUIProbe.camera);
  const beforeRotation = await page.evaluate(() => window.explorationUIProbe.viewRotation);
  for (const key of ['w', 'a', 's', 'd', 't', 'e', 'f', 'c']) await page.keyboard.press(key);
  await page.evaluate(() => { window.explorationUIProbe.pad.axes = [1, -1, 1, 0]; });
  await frames(page, 8);
  await page.evaluate(() => { window.explorationUIProbe.pad.axes = [0, 0, 0, 0]; });
  assert.deepEqual(await page.evaluate(() => window.explorationUIProbe.camera), before);
  assert.deepEqual(await page.evaluate(() => window.explorationUIProbe.viewRotation), beforeRotation);
  assert.equal(await currentView(page), 'home');
  const focusables = shell.locator('button:visible:not(:disabled), input:visible:not(:disabled), select:visible:not(:disabled), [tabindex="0"]:visible');
  const first = focusables.first();
  const last = focusables.last();
  await first.focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await last.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Tab');
  assert.equal(await first.evaluate(node => node === document.activeElement), true);
  await page.keyboard.press('Escape');
  await shell.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-ui-entry]').evaluate(node => document.activeElement === node), true);
  await page.locator('canvas.coast-view').focus();
  await page.keyboard.down('w');
  try { await page.waitForFunction(previous => window.explorationUIProbe.camera.some((value, index) => Math.abs(value - previous[index]) > .05), before); }
  finally { await page.keyboard.up('w'); }
  assert.deepEqual(errors, []);
});

test('Back restores its frame while the global entry opens Home and sound values remain available', { timeout }, async t => {
  const { page, errors } = await newPage(t);
  const shell = await openPurpose(page, 'environment');
  const sound = uiControl(shell, 'nav.environment.sound');
  await sound.focus();
  const scroll = await shell.locator('[data-ui-view]').evaluate(node => node.scrollTop);
  await sound.click();
  await requireView(page, 'environment.sound');
  const footsteps = uiControl(shell, 'settings.sound.level.footsteps');
  await footsteps.focus();
  await footsteps.press('End');
  await footsteps.press('ArrowLeft');
  const value = await footsteps.inputValue();
  await backWorkspace(page, 'environment.overview');
  assert.equal(await sound.evaluate(node => node === document.activeElement), true);
  assert.ok(Math.abs(await shell.locator('[data-ui-view]').evaluate(node => node.scrollTop) - scroll) <= 1);
  await page.keyboard.press('Escape');
  await shell.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-ui-entry]').evaluate(node => node === document.activeElement), true);
  await page.locator('[data-ui-entry]').click();
  await requireView(page, 'home');
  await openView(page, 'environment.sound');
  assert.equal(await footsteps.inputValue(), value);
  await footsteps.press('End');
  await closeWorkspace(page);
  assert.deepEqual(errors, []);
});

test('purpose views reflow at 4K CSS size and narrow low-height layouts without hiding utilities', { timeout }, async t => {
  const { page, errors } = await newPage(t, { world: 'residence' });
  for (const size of [{ width: 3840, height: 2160 }, { width: 1920, height: 1080 },
    { width: 960, height: 540 }, { width: 667, height: 375 }, { width: 320, height: 300 }]) {
    await page.setViewportSize(size);
    for (const purpose of ['travel', 'watch', 'environment', 'equipment', 'preferences']) {
      await openPurpose(page, purpose);
      const layout = await assertLayout(page);
      await capture(page, `ui-reflow-${size.width}x${size.height}-${purpose}`, {
        condition: 'CSS viewport reflow; not actual browser zoom or physical monitor measurement',
        metrics: await metrics(page), layout,
      });
      await closeWorkspace(page);
    }
  }
  assert.deepEqual(errors, []);
});

test('unavailable tasks expose a visible reason and reject synthetic invocation', { timeout }, async t => {
  const { page, errors } = await newPage(t);
  const home = await openHome(page);
  const equipment = uiControl(home, 'nav.equipment');
  assert.equal(await equipment.isDisabled(), true);
  const reason = home.locator('[data-ui-reason="nav.equipment"]');
  assert.equal(await reason.isVisible(), true);
  assert.ok((await reason.textContent())?.trim());
  const relationship = await equipment.evaluate(node => {
    const references = node.getAttribute('aria-describedby')?.split(/\s+/).filter(Boolean) ?? [];
    return references.some(id => {
      const reason = document.getElementById(id);
      return reason?.dataset.uiReason === node.dataset.uiControl && reason.textContent.trim();
    });
  });
  assert.equal(Boolean(relationship), true, 'The unavailable reason belongs to its native control');
  await equipment.dispatchEvent('click');
  assert.equal(await currentView(page), 'home');
  await closeWorkspace(page);
  assert.deepEqual(errors, []);
});

test('product UI scaling reflows independently of the browser viewport and projection', { timeout }, async t => {
  const { page, errors } = await newPage(t, { viewport: { width: 960, height: 540 } });
  const shell = await openView(page, 'preferences.display');
  const scale = uiControl(shell, 'settings.uiScale');
  const fov = uiControl(shell, 'settings.fov');
  await scale.selectOption('100');
  const initial = await metrics(page);
  const initialFont = await shell.getByRole('heading').first().evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
  const initialFov = await fov.inputValue();
  try {
    for (const percent of ['150', '200']) {
      await scale.selectOption(percent);
      assert.equal(await scale.inputValue(), percent);
      const font = await shell.getByRole('heading').first().evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
      assert.ok(font >= initialFont * Number(percent) / 100 - 1, 'The product scales text rather than a screenshot');
      const measured = await metrics(page);
      assert.deepEqual(measured.inner, initial.inner);
      assert.equal(measured.dpr, initial.dpr);
      assert.equal(await fov.inputValue(), initialFov, 'UI scale does not change scene projection');
      const layout = await assertLayout(page);
      await capture(page, `ui-product-scale-${percent}`, { condition: 'product UI scale', percent, metrics: measured, layout });
    }
  } finally { await scale.selectOption('100'); }
  await closeWorkspace(page);
  assert.deepEqual(errors, []);
});

test('DPR emulation preserves controls in a 4K-equivalent rendering surface', { timeout }, async t => {
  const { page, errors } = await newPage(t, {
    world: 'residence', viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2,
  });
  await openPurpose(page, 'equipment');
  const measured = await metrics(page);
  assert.equal(measured.dpr, 2);
  assert.deepEqual(measured.inner, [1920, 1080]);
  const layout = await assertLayout(page);
  await capture(page, 'ui-4k-equivalent-dpr2', {
    condition: '1920x1080 CSS viewport at emulated DPR2; not physical 4K or actual browser zoom', metrics: measured, layout,
  });
  await closeWorkspace(page);
  assert.deepEqual(errors, []);
});

test('equipment plan content is isolated across task changes and repeated equipment visits', { timeout }, async t => {
  const { page, errors } = await newPage(t, { world: 'residence', viewport: { width: 1920, height: 1080 } });
  const expectedControl = { equipment: 'residence.remote.room', watch: 'nav.watch.display',
    environment: 'settings.time', preferences: 'settings.quality' };
  for (const [index, purpose] of ['equipment', 'watch', 'environment', 'preferences', 'equipment'].entries()) {
    const shell = await openPurpose(page, purpose);
    await uiControl(shell, expectedControl[purpose]).waitFor();
    const expectedPlans = purpose === 'equipment' ? 1 : 0;
    assert.equal(await page.locator('[data-residence-plan]').count(), expectedPlans,
      'Only the equipment task owns one plan extension');
    assert.equal(await shell.locator('[data-residence-plan]').count(), expectedPlans);
    if (expectedPlans) {
      assert.ok(await shell.locator('[data-residence-plan] [role="button"]').count() > 0,
        'The equipment extension contains the real room selection plan');
    } else {
      assert.equal(await shell.locator('[data-ui-control^="residence.remote."]').count(), 0);
      assert.equal(await shell.locator('[data-ui-control^="residence.control."]').count(), 0);
    }
    assert.equal(await page.locator('#exploration-ui-dialog').count(), 1);
    const layout = await assertLayout(page);
    await capture(page, `ui-plan-lifecycle-${index}-${purpose}`, {
      condition: 'route-specific content and single plan lifecycle', purpose, expectedPlans, metrics: await metrics(page), layout,
    });
    await closeWorkspace(page);
    assert.equal(await page.locator('[data-residence-plan]').count(), 0, 'Closing the task removes its plan extension');
  }
  assert.deepEqual(errors, []);
});

test('native quality selection keeps the same enabled focused select through application in both directions', { timeout }, async t => {
  const { page, errors } = await newPage(t);
  // Starting-state setup is separate from the two measured native keyboard choices.
  await setQuality(page, 'light');
  let previous;
  try {
    for (const [from, to] of [['light', 'high'], ['high', 'light']]) {
      const shell = await openView(page, 'preferences.display');
      const select = uiControl(shell, 'settings.quality');
      const handle = await select.elementHandle();
      assert.ok(handle, 'The public task exposes the actual native quality select');
      if (previous) {
        assert.equal(await handle.evaluate((node, old) => node === old, previous), false,
          'Public Close and reopen create a fresh select before another typeahead sequence');
        assert.equal(await previous.evaluate(node => node.isConnected), false);
        await previous.dispose();
      }
      previous = handle;
      assert.equal(await select.inputValue(), from);
      const action = await prepareNativeSelectKey(page, select, to);
      try {
        await select.evaluate(node => {
          const root = node.closest('.coast-ui');
          const canvas = document.querySelector('canvas.coast-view');
          const gl = canvas.getContext('webgl2');
          const samples = [], events = [];
          let frame, stopped = false;
          const sample = phase => {
            if (stopped || samples.length >= 512) return;
            samples.push({ phase, sameNode: root.querySelector('[data-ui-control="settings.quality"]') === node,
              connected: node.isConnected, focused: document.activeElement === node, enabled: !node.disabled,
              value: node.value, busy: node.getAttribute('aria-busy') === 'true',
              pending: root.dataset.uiPendingQuality ?? null, applied: root.dataset.uiAppliedQuality,
              buffer: gl && [gl.drawingBufferWidth, gl.drawingBufferHeight],
              canvas: [canvas.width, canvas.height], css: [canvas.clientWidth, canvas.clientHeight], dpr: devicePixelRatio });
          };
          const event = event => {
            if (event.target !== node) return;
            events.push({ type: event.type, key: event.key ?? null, trusted: event.isTrusted,
              prevented: event.defaultPrevented });
            queueMicrotask(() => sample(event.type));
          };
          for (const type of ['keydown', 'keyup', 'input', 'change', 'focusout']) document.addEventListener(type, event, true);
          const observer = new MutationObserver(() => sample('mutation'));
          observer.observe(root, { attributes: true, childList: true, subtree: true });
          const tick = () => { sample('frame'); if (!stopped) frame = requestAnimationFrame(tick); };
          sample('before'); frame = requestAnimationFrame(tick);
          window.qualityFocusObservation = { stop() {
            if (!stopped) {
              sample('after'); stopped = true; observer.disconnect(); cancelAnimationFrame(frame);
              for (const type of ['keydown', 'keyup', 'input', 'change', 'focusout']) document.removeEventListener(type, event, true);
            }
            return { samples, events };
          } };
        });
        await action.invoke();
        await page.waitForFunction(value => {
          const root = document.querySelector('.coast-ui');
          return root?.dataset.uiAppliedQuality === value && !root.dataset.uiPendingQuality;
        }, to);
        await frames(page, 4);
        const observation = await page.evaluate(() => window.qualityFocusObservation.stop());
        const { samples, events } = observation;
        assert.ok(samples.length > 2, 'The actual transition is sampled before, during and after application');
        assert.ok(samples.every(sample => sample.sameNode && sample.connected), 'The same native select survives the entire quality transition');
        assert.ok(samples.every(sample => sample.focused), 'Keyboard focus stays on the native select during preparation and after application');
        assert.ok(samples.every(sample => sample.enabled), 'Preparation never disables the native choice');
        assert.equal(events.filter(event => event.type === 'focusout').length, 0);
        for (const type of ['input', 'change']) {
          const native = events.filter(event => event.type === type);
          assert.equal(native.length, 1);
          assert.ok(native.every(event => event.trusted && !event.prevented));
        }
        const before = samples[0], after = samples.at(-1);
        assert.equal(before.applied, from);
        assert.equal(before.pending, null);
        const pending = samples.filter(sample => sample.pending === to && sample.applied === from);
        assert.ok(pending.length > 0, 'Requested quality is observed separately from the currently applied quality');
        assert.ok(pending.every(sample => sample.value === to && sample.busy && sample.enabled));
        assert.ok(pending.every(sample => sample.buffer?.every((value, index) => value === before.buffer[index])),
          'The actual drawing buffer keeps the applied quality while the new quality is preparing');
        assert.equal(after.applied, to);
        assert.equal(after.pending, null);
        assert.equal(after.value, to);
        assert.equal(after.busy, false);
        const expectedBuffer = sample => {
          const ratio = sample.applied === 'light' ? Math.min(sample.dpr, 1) * .8 : Math.min(sample.dpr, 1.75);
          return sample.css.map(value => Math.floor(value * ratio));
        };
        assert.deepEqual(before.buffer, expectedBuffer(before));
        assert.deepEqual(after.buffer, expectedBuffer(after));
        assert.deepEqual(after.canvas, after.buffer, 'Canvas allocation agrees with the real WebGL drawing buffer');
        assert.notDeepEqual(after.buffer, before.buffer);
        assert.equal(await handle.evaluate(node => node === document.activeElement), true);
        await capture(page, `ui-quality-native-focus-${to}`, {
          condition: 'trusted native typeahead; requested/applied quality, drawing buffer and continuous focus',
          from, to, observation, metrics: await metrics(page),
        });
      } finally {
        await action.dispose();
        await page.evaluate(() => window.qualityFocusObservation?.stop());
      }
      await closeWorkspace(page);
    }
  } finally { await previous?.dispose(); }
  assert.deepEqual(errors, []);
});

test('automatic tab zoom changes the browser layout and returns to the same task', { timeout }, async t => {
  const { page, errors } = await newPage(t, { viewport: null });
  await page.bringToFront();
  const changeZoom = factor => zoomWorker.evaluate(async factor => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab?.id) throw new Error('Owned active tab unavailable');
    await chrome.tabs.setZoomSettings(tab.id, { mode: 'automatic', scope: 'per-tab' });
    await chrome.tabs.setZoom(tab.id, factor);
    return { factor: await chrome.tabs.getZoom(tab.id), settings: await chrome.tabs.getZoomSettings(tab.id) };
  }, factor);
  try {
    assert.equal((await changeZoom(1)).factor, 1);
    await openPurpose(page, 'environment');
    const task = await currentView(page);
    const initial = await metrics(page);
    const zoom = await changeZoom(2);
    assert.equal(zoom.factor, 2);
    assert.equal(zoom.settings.mode, 'automatic');
    assert.equal(zoom.settings.scope, 'per-tab');
    await page.waitForFunction(width => innerWidth < width * .6, initial.inner[0]);
    const enlarged = await metrics(page);
    assert.ok(enlarged.dpr > initial.dpr * 1.9, 'Browser page zoom changes DPR without device emulation');
    assert.ok(Math.abs((enlarged.visualViewport?.scale ?? 1) - (initial.visualViewport?.scale ?? 1)) < .01,
      'The condition changes page zoom rather than applying pinch-only magnification');
    await requireView(page, task);
    const layout = await assertLayout(page);
    await page.keyboard.press('Tab');
    assert.equal(await workspace(page).evaluate(node => node.contains(document.activeElement)), true);
    await capture(page, 'ui-actual-tab-zoom-200', { condition: 'actual automatic browser tab zoom', zoom, initial, enlarged, layout }, { physicalSurface: true });
    assert.equal((await changeZoom(1)).factor, 1);
    await page.waitForFunction(width => Math.abs(innerWidth - width) <= 2, initial.inner[0]);
    await requireView(page, task);
    assert.ok(Math.abs((await metrics(page)).dpr - initial.dpr) < .02);

    // This is CSS viewport reflow after resetting actual tab zoom, a separate condition.
    await page.setViewportSize({ width: 320, height: 300 });
    await requireView(page, 'environment.overview');
    await workspace(page).getByRole('heading', { name: '音・環境を整える', exact: true }).focus();
    const firstBodyControl = uiControl(workspace(page), 'settings.sound.environment');
    for (let step = 0; step < 20 && !(await firstBodyControl.evaluate(node => node === document.activeElement)); step += 1) {
      await page.keyboard.press('Tab');
    }
    const focus = await firstBodyControl.evaluate(node => {
      const style = getComputedStyle(node), box = node.getBoundingClientRect();
      const body = node.closest('[data-ui-view]'), region = body.getBoundingClientRect();
      const outline = Number.parseFloat(style.outlineWidth) + Math.max(0, Number.parseFloat(style.outlineOffset));
      return { active: document.activeElement === node, visible: node.matches(':focus-visible'), outline,
        outlineStyle: style.outlineStyle, scrollTop: body.scrollTop,
        entirelyVisible: box.left - outline >= Math.max(region.left + body.clientLeft, 0)
          && box.right + outline <= Math.min(region.left + body.clientLeft + body.clientWidth, innerWidth)
          && box.top - outline >= Math.max(region.top + body.clientTop, 0)
          && box.bottom + outline <= Math.min(region.top + body.clientTop + body.clientHeight, innerHeight),
        hit: node.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)) };
    });
    assert.ok(focus.active && focus.visible && focus.outline > 0 && focus.outlineStyle !== 'none',
      'Tab reaches a real control with its visible keyboard focus outline');
    assert.ok(focus.entirelyVisible && focus.hit, 'The entire control and focus outline appear inside the short scrolling body');
    await capture(page, 'ui-long-title-320x300-keyboard-focus', {
      condition: '320x300 CSS viewport reflow at actual tab zoom 100%; long environment title', focus,
      metrics: await metrics(page), layout: await assertLayout(page),
    }, { physicalSurface: true });
    const back = workspace(page).locator('[data-ui-back]');
    for (let step = 0; step < 30 && !(await back.evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
    assert.equal(await back.evaluate(node => node === document.activeElement), true, 'Tab can return from the body to Back');
    await page.keyboard.press('Enter');
    await requireView(page, 'home');
    const close = workspace(page).locator('[data-ui-close]');
    for (let step = 0; step < 20 && !(await close.evaluate(node => node === document.activeElement)); step += 1) await page.keyboard.press('Tab');
    assert.equal(await close.evaluate(node => node === document.activeElement), true, 'Tab can reach Close after Back');
    await page.keyboard.press('Enter');
    await workspace(page).waitFor({ state: 'hidden' });
    assert.equal(await page.locator('[data-ui-entry]').evaluate(node => node === document.activeElement), true);
  } finally { await changeZoom(1); }
  assert.deepEqual(errors, []);
});

test('connected placement keeps the scene entry reachable through scaling, keyboard scrolling and every exit',
  { timeout: 180_000 }, async t => {
    const { page, errors } = await newPage(t);
    await page.addInitScript(observePeers);
    await page.addInitScript(installSimulatedXR);
    await page.reload({ waitUntil: 'commit' });
    await page.locator('[data-ui-entry]').waitFor();
    await page.waitForFunction(() => Boolean(window.explorationUIProbe.camera));
    const sender = await context.newPage();
    t.after(() => sender.close());
    sender.on('pageerror', () => errors.push('sender page error'));
    await sender.addInitScript(installSyntheticCapture);
    await sender.addInitScript(observePeers);
    await sender.goto(`${origin}/?monitor=sender`, { waitUntil: 'commit' });
    await requestPairing(sender, page);
    await sender.getByRole('button', { name: 'この視聴先を許可', exact: true }).click();
    await waitForVideo(page, 1);
    await page.bringToFront();
    assert.equal(await sender.evaluate(() => window.captureFixture.activeGesture), true);
    const media = await page.evaluateHandle(() => {
      const video = document.querySelector('[data-monitor-video]');
      return { video, stream: video.srcObject, tracks: video.srcObject.getTracks(), peer: window.monitorPeers[0] };
    });
    const dock = page.locator('[data-ui-scene-dock]');
    const hud = page.locator('[data-ui-hud]');
    const bar = page.locator('[data-ui-edit-bar]');
    const scroll = page.locator('[data-ui-edit-scroll]');
    const entry = page.locator('[data-ui-entry]');
    const canvas = page.locator('canvas.coast-view');
    const edit = uiControl(page, 'monitor.display.edit');
    const point = () => page.evaluate(() => window.explorationUIProbe.camera);
    const distance = (a, b) => Math.hypot(...a.map((value, index) => value - b[index]));
    const browserZoom = async () => {
      await page.bringToFront();
      return zoomWorker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
        if (!tab?.id) throw new Error('Owned active placement tab unavailable');
        return chrome.tabs.getZoom(tab.id);
      });
    };
    const liveMedia = async () => {
      assert.equal(await media.evaluate(before => {
        const video = document.querySelector('[data-monitor-video]');
        return video === before.video && video.srcObject === before.stream && !video.paused
          && window.monitorPeers.length === 1 && window.monitorPeers[0] === before.peer
          && before.peer.connectionState === 'connected' && before.tracks.length === before.stream.getTracks().length
          && before.tracks.every(track => before.stream.getTracks().includes(track) && track.readyState === 'live');
      }), true, 'The same video, peer, stream and live tracks survive UI, world and XR transitions');
      const time = await media.evaluate(before => before.video.currentTime);
      await page.waitForFunction(({ before, time }) => before.video.currentTime > time + .03, { before: media, time });
    };
    const setProductScale = async percent => {
      await openView(page, 'preferences.display');
      await uiControl(page, 'settings.uiScale').selectOption(percent);
      assert.equal(await uiControl(page, 'settings.uiScale').inputValue(), percent);
      await closeWorkspace(page);
    };
    const beginPlacement = async () => {
      assert.equal(await page.locator('.exploration-session-bar').isVisible(), true,
        'The connected session summary is present before editing changes the HUD presentation');
      await openView(page, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false');
      await edit.click();
      await bar.waitFor({ state: 'visible' });
      assert.equal(await workspace(page).isVisible(), false);
      assert.equal(await canvas.evaluate(node => node.classList.contains('monitor-editing')), true);
      assert.equal(await uiControl(bar, 'monitor.placement.mode').inputValue(), 'move');
      await liveMedia();
    };
    const placementGeometry = async () => {
      assert.equal(await dock.count(), 1);
      assert.equal(await hud.count(), 1);
      assert.equal(await bar.count(), 1);
      assert.equal(await entry.count(), 1, 'Editing retains the same single global entry');
      const geometry = await dock.evaluate(node => {
        const bar = node.querySelector('[data-ui-edit-bar]');
        const hud = node.querySelector('[data-ui-hud]');
        const entry = node.querySelector('[data-ui-entry]');
        const rect = element => {
          const box = element.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
        };
        const box = entry.getBoundingClientRect();
        const center = [box.x + box.width / 2, box.y + box.height / 2];
        return { bar: rect(bar), hud: rect(hud), entry: rect(entry), center,
          ownsChildren: bar.parentElement === node && hud.parentElement === node,
          barBeforeHud: Boolean(bar.compareDocumentPosition(hud) & Node.DOCUMENT_POSITION_FOLLOWING),
          hit: entry.contains(document.elementFromPoint(...center)),
          scroll: { client: bar.clientHeight, extent: bar.scrollHeight, top: bar.scrollTop }, viewport: [innerWidth, innerHeight] };
      });
      assert.equal(geometry.ownsChildren && geometry.barBeforeHud, true);
      assert.ok(geometry.bar.height > 0 && geometry.hud.height > 0);
      assert.ok(geometry.bar.bottom <= geometry.hud.y + .5, 'The real edit scrollport does not overlap the HUD');
      assert.ok(geometry.center.every((value, index) => value >= 0 && value < geometry.viewport[index]));
      assert.equal(geometry.hit, true, 'The entry center hits the real entry, rather than an edit-bar overlay');
      assert.ok(geometry.entry.width >= 44 && geometry.entry.height >= 44);
      return geometry;
    };
    let focusObservation = 0;
    const focusedControlVisible = async control => {
      const observed = await control.evaluate(node => {
        const viewport = node.closest('[data-ui-edit-scroll]');
        const box = node.getBoundingClientRect(), bounds = viewport.getBoundingClientRect();
        const style = getComputedStyle(node);
        const outline = Math.max(0, Number.parseFloat(style.outlineWidth) + Number.parseFloat(style.outlineOffset));
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        const rect = value => ({ x: value.x, y: value.y, width: value.width, height: value.height,
          right: value.right, bottom: value.bottom });
        const checks = {
          outlineY: box.top - outline >= bounds.top - .5 && box.bottom + outline <= bounds.bottom + .5,
          outlineX: box.left - outline >= bounds.left - .5 && box.right + outline <= bounds.right + .5,
          viewport: box.top >= 0 && box.bottom <= innerHeight,
          hit: node.contains(hit),
        };
        return { id: node.dataset.uiControl, focused: node === document.activeElement,
          mode: document.querySelector('[data-ui-control="monitor.placement.mode"]')?.value,
          productScale: getComputedStyle(node.closest('.coast-ui')).getPropertyValue('--ui-scale').trim(),
          control: rect(box), scrollport: rect(bounds), viewport: [innerWidth, innerHeight], dpr: devicePixelRatio,
          scroll: { top: viewport.scrollTop, left: viewport.scrollLeft, width: viewport.clientWidth,
            height: viewport.clientHeight, extentWidth: viewport.scrollWidth, extentHeight: viewport.scrollHeight },
          style: { fontSize: style.fontSize, lineHeight: style.lineHeight, outlineWidth: style.outlineWidth,
            outlineOffset: style.outlineOffset, paddingInline: style.paddingInline, paddingBlock: style.paddingBlock,
            minBlockSize: style.minBlockSize }, outline, checks,
          hitTarget: { tag: hit?.tagName, control: hit?.closest('[data-ui-control]')?.dataset.uiControl,
            entry: Boolean(hit?.closest('[data-ui-entry]')), canvas: hit?.matches('canvas.coast-view') === true } };
      });
      const name = `ui-placement-focus-${++focusObservation}`;
      if (evidenceDirectory) await writeFile(join(evidenceDirectory, `${name}.json`), JSON.stringify(observed, null, 2) + '\n');
      if (!observed.focused || !Object.values(observed.checks).every(Boolean)) await capture(page, `${name}-failure`, observed);
      assert.equal(observed.focused, true);
      assert.equal(Object.values(observed.checks).every(Boolean), true,
        'Keyboard scrolling fully reveals the active control and its focus outline inside the edit scrollport');
      await placementGeometry();
    };
    const noHeldMovement = async () => {
      await frames(page, 4);
      const before = await point();
      await frames(page, 8);
      assert.ok(distance(await point(), before) < .002, 'An input held before leaving editing does not carry into the scene');
    };
    const sceneInputWorks = async () => {
      await canvas.focus();
      const before = await point();
      await page.keyboard.down('w');
      try {
        await page.waitForFunction(before => Math.hypot(...window.explorationUIProbe.camera.map((value, index) => value - before[index])) > .05, before);
      } finally { await page.keyboard.up('w'); }
    };
    try {
      await closeWorkspace(page);
      assert.equal(await browserZoom(), 1);
      const initialDpr = (await metrics(page)).dpr;
      for (const viewport of [{ width: 320, height: 300 }, { width: 1280, height: 720 }, { width: 3840, height: 2160 }]) {
        await page.setViewportSize(viewport);
        let baseFont;
        for (const percent of ['100', '150', '200']) {
          await setProductScale(percent);
          const measured = await metrics(page);
          assert.deepEqual(measured.inner, [viewport.width, viewport.height]);
          assert.equal(measured.dpr, initialDpr, 'Product scaling does not emulate DPR');
          assert.equal(await browserZoom(), 1, 'This matrix changes product scale, not browser zoom');
          await beginPlacement();
          const font = await entry.evaluate(node => Number.parseFloat(getComputedStyle(node).fontSize));
          if (percent === '100') baseFont = font;
          assert.ok(font >= baseFont * Number(percent) / 100 - 1, 'The actual entry text responds to product scaling');
          const first = uiControl(bar, 'monitor.placement.mode');
          const done = uiControl(bar, 'monitor.placement.done');
          const focusOrder = await bar.locator('button, select, input').evaluateAll(nodes => nodes
            .filter(node => !node.disabled && node.tabIndex >= 0 && !node.closest('[inert]')
              && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
            .map(node => node.dataset.uiControl ?? null));
          await bar.focus();
          await page.keyboard.press('Tab');
          await focusedControlVisible(first);
          const firstGeometry = await placementGeometry();
          if (viewport.width === 320 && percent === '200') await capture(page, 'ui-placement-320x300-scale200-first', {
            condition: 'connected editing; CSS viewport and product scale; browser zoom100', percent, metrics: measured, geometry: firstGeometry,
          });
          const count = focusOrder.length;
          assert.ok(count > 2 && count < 40);
          assert.equal(focusOrder[0], 'monitor.placement.mode');
          assert.equal(focusOrder.at(-1), 'monitor.placement.done');
          for (let index = 1; index < count; index++) await page.keyboard.press('Tab');
          await focusedControlVisible(done);
          const lastGeometry = await placementGeometry();
          assert.equal(await scroll.evaluate(node => node === node.closest('[data-ui-edit-bar]')), true,
            'The bounded edit bar itself owns scrolling');
          if (lastGeometry.scroll.extent > lastGeometry.scroll.client + 1) assert.ok(lastGeometry.scroll.top > 0);
          await capture(page, `ui-placement-${viewport.width}x${viewport.height}-scale${percent}-last`, {
            condition: 'connected editing; keyboard first-to-last; product scale distinct from DPR/browser zoom',
            percent, metrics: measured, firstGeometry, lastGeometry,
          });
          await page.keyboard.press('Enter');
          await requireView(page, 'watch.display');
          assert.equal(await edit.getAttribute('aria-pressed'), 'false');
          assert.equal(await edit.evaluate(node => node === document.activeElement), true);
          await closeWorkspace(page);
          for (const position of ['first', 'last']) {
            await beginPlacement();
            await bar.focus();
            await page.keyboard.press('Tab');
            if (position === 'last') for (let index = 1; index < count; index++) await page.keyboard.press('Tab');
            await focusedControlVisible(position === 'first' ? first : done);
            await entry.click();
            await requireView(page, 'home');
            assert.equal(await bar.isVisible(), false);
            assert.equal(await canvas.evaluate(node => node.classList.contains('monitor-editing')), false);
            const before = await point();
            await page.keyboard.press('w');
            await page.evaluate(() => { window.explorationUIProbe.pad.axes = [1, -1, 1, 0]; });
            await frames(page, 6);
            await page.evaluate(() => { window.explorationUIProbe.pad.axes = [0, 0, 0, 0]; });
            assert.ok(distance(await point(), before) < .002, 'Opening Home excludes scene locomotion');
            assert.equal(await page.evaluate(() => document.pointerLockElement === null), true);
            await liveMedia();
            await closeWorkspace(page);
          }
        }
      }
      await page.setViewportSize({ width: 320, height: 300 });
      await setProductScale('200');
      for (const mode of ['rotate', 'scale']) {
        await beginPlacement();
        const select = uiControl(bar, 'monitor.placement.mode');
        const action = await prepareNativeSelectKey(page, select, mode);
        try { await action.invoke(); }
        finally { await action.dispose(); }
        assert.equal(await select.inputValue(), mode);
        const order = await bar.locator('button, select, input').evaluateAll(nodes => nodes
          .filter(node => !node.disabled && node.tabIndex >= 0 && !node.closest('[inert]')
            && node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden')
          .map(node => node.dataset.uiControl));
        assert.ok(order.length > 2 && order.length < 40);
        assert.equal(order[0], 'monitor.placement.mode');
        assert.equal(order.at(-1), 'monitor.placement.done');
        await bar.focus();
        await page.keyboard.press('Tab');
        await focusedControlVisible(select);
        await page.keyboard.press('Tab');
        await focusedControlVisible(uiControl(bar, order[1]));
        for (let index = 2; index < order.length; index++) await page.keyboard.press('Tab');
        const done = uiControl(bar, 'monitor.placement.done');
        await focusedControlVisible(done);
        await capture(page, `ui-placement-320x300-scale200-${mode}`, {
          condition: 'connected low-height UI200; native mode choice and real first/action/Done focus', mode,
          metrics: await metrics(page), geometry: await placementGeometry(),
        });
        await page.keyboard.press('Enter');
        await requireView(page, 'watch.display');
        assert.equal(await edit.getAttribute('aria-pressed'), 'false');
        assert.equal(await edit.evaluate(node => node === document.activeElement), true);
        await liveMedia();
        await closeWorkspace(page);
      }
      await page.setViewportSize({ width: 1280, height: 720 });
      await setProductScale('100');
      for (const exit of ['done', 'escape-canvas', 'escape-select', 'home', 'close', 'world', 'xr']) {
        await canvas.focus();
        const moving = await point();
        await page.keyboard.down('w');
        try {
          await page.waitForFunction(before => Math.hypot(...window.explorationUIProbe.camera.map((value, index) => value - before[index])) > .05, moving);
          await beginPlacement();
          const before = await point();
          await frames(page, 6);
          assert.ok(distance(await point(), before) < .002, 'Editing releases the actual scene input while its native key remains held');
          if (exit === 'done') await uiControl(bar, 'monitor.placement.done').click();
          else if (exit.startsWith('escape')) {
            if (exit === 'escape-canvas') await canvas.focus();
            else {
              // Focus alone leaves the native select popup closed; Escape belongs to editing.
              await uiControl(bar, 'monitor.placement.mode').focus();
              assert.equal(await uiControl(bar, 'monitor.placement.mode').evaluate(node => node === document.activeElement), true);
            }
            await page.keyboard.press('Escape');
          } else {
            await entry.click();
            await requireView(page, 'home');
            if (exit === 'close') await closeWorkspace(page);
            else if (exit === 'world') await travelTo(page, { world: 'overlook', place: 'east-terrace' });
            else if (exit === 'xr') {
              await startXR(page);
              await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
              const head = await page.evaluate(() => [0, 320].map(eye => window.xrFixture.eyePoses[eye]).reduce((a, eye) =>
                a.map((value, index) => value + [eye.x, eye.y, eye.z][index] / 2), [0, 0, 0]));
              await page.evaluate(() => window.xrFixture.mutate({ frames: 8 }));
              const after = await page.evaluate(() => [0, 320].map(eye => window.xrFixture.eyePoses[eye]).reduce((a, eye) =>
                a.map((value, index) => value + [eye.x, eye.y, eye.z][index] / 2), [0, 0, 0]));
              assert.ok(distance(after, head) < .002, 'A held desktop key does not become XR locomotion');
              await prepareSimulatedXRMenu(page);
              await exitXR(page);
            }
          }
          if (exit === 'done' || exit.startsWith('escape')) {
            await requireView(page, 'watch.display');
            assert.equal(await edit.getAttribute('aria-pressed'), 'false');
            assert.equal(await edit.evaluate(node => node === document.activeElement), true);
            assert.equal(await workspace(page).isVisible(), true, 'A single editing Escape does not also cancel the dialog');
          }
          assert.equal(await bar.isVisible(), false);
          assert.equal(await canvas.evaluate(node => node.classList.contains('monitor-editing')), false);
          if (await workspace(page).isVisible()) await closeWorkspace(page);
          await noHeldMovement();
        } finally { await page.keyboard.up('w'); }
        await liveMedia();
        await sceneInputWorks();
        if (exit === 'world') await travelTo(page, { world: 'coast', place: 'inlet' });
      }
      await openView(page, 'watch.display');
      assert.equal(await edit.getAttribute('aria-pressed'), 'false');
      await liveMedia();
      await closeWorkspace(page);
      assert.deepEqual(errors, []);
    } finally {
      await page.keyboard.up('w');
      await page.evaluate(() => { window.explorationUIProbe.pad.axes = [0, 0, 0, 0]; });
      await media.dispose();
      if (!sender.isClosed()) {
        const stop = sender.getByRole('button', { name: '共有を停止', exact: true });
        if (await stop.isVisible()) await stop.click();
      }
    }
  });
