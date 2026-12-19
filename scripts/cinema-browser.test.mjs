import { finishPointerLook, resumeExploration, exitXR, openXRHome, selectXRTarget, closeWorkspace, expectSoundState, openView, setQuality, setWorldLighting, startXR, toggleSound, travelTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { prepareSimulatedXRMenu } from './simulated-xr-menu-setup.mjs';
import { createCinemaScreeningFixture, hasFfmpeg } from './cinema-screening-fixture.mjs';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { installProbe } from './xr-visual-frame-probe.mjs';
import { enterVisualSyntheticXR } from './xr-visual-session-entry.mjs';
import { cinemaGroundHeight } from '../src/coast/world/cinema/cinemaLayout.ts';

const output = process.env.CINEMA_SCREENSHOTS;
const timeout = 90_000;
let browser;
let server;
let origin;

before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({
    channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: ['--enable-unsafe-swiftshader'],
  });
  if (output) await mkdir(output, { recursive: true });
});

after(async () => {
  try { await browser?.close(); }
  finally { await server?.close(); }
});

function observeCinema(captureScreenshots) {
  const uniforms = new WeakMap();
  const fadePrograms = new WeakMap();
  const probe = { position: null, lamps: null, live: null, darkness: 0, peakDarkness: 0, screenLightStrength: null, links: 0 };
  window.cinemaProbe = probe;
  const gl = WebGL2RenderingContext.prototype;
  const locate = gl.getUniformLocation;
  const setVector = gl.uniform3f;
  const setFloat = gl.uniform1f;
  const setMatrix = gl.uniformMatrix4fv;
  const clear = gl.clear;
  const useProgram = gl.useProgram;
  let activeProgram = null;
  if (captureScreenshots) {
    if (window.GPUCommandEncoder) {
      // The multisampled desktop pass clears its own color target. Offscreen
      // lighting passes have no resolve target and must not reset the fade.
      const begin = GPUCommandEncoder.prototype.beginRenderPass;
      GPUCommandEncoder.prototype.beginRenderPass = function (descriptor) {
        const color = descriptor.colorAttachments[0];
        if (color?.resolveTarget && color.loadOp === 'clear') probe.darkness = 0;
        return begin.call(this, descriptor);
      };
    }
    gl.clear = function (mask) {
      // The transition plane stops drawing altogether when fully transparent.
      if ((mask & this.COLOR_BUFFER_BIT) && !this.getParameter(this.DRAW_FRAMEBUFFER_BINDING)) {
        probe.darkness = 0;
      }
      clear.call(this, mask);
    };
    gl.useProgram = function (program) {
      useProgram.call(this, program);
      activeProgram = program;
      if (fadePrograms.has(program)) probe.darkness = fadePrograms.get(program);
    };
  }
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location && ['viewMatrix', 'cinemaLamps', 'cinemaLive', 'darkness', 'cinemaScreenLightStrength'].includes(name)) uniforms.set(location, name);
    return location;
  };
  gl.uniform3f = function (location, x, y, z) {
    if (uniforms.get(location) === 'cinemaLamps') probe.lamps = [x, y, z];
    setVector.call(this, location, x, y, z);
  };
  gl.uniform1f = function (location, value) {
    if (uniforms.get(location) === 'cinemaLive') probe.live = value;
    if (uniforms.get(location) === 'cinemaScreenLightStrength') probe.screenLightStrength = value;
    if (uniforms.get(location) === 'darkness') {
      probe.peakDarkness = Math.max(probe.peakDarkness, value);
      if (activeProgram) fadePrograms.set(activeProgram, value);
      probe.darkness = value;
    }
    setFloat.call(this, location, value);
  };
  const linkProgram = gl.linkProgram;
  gl.linkProgram = function (...args) { ++probe.links; return linkProgram.apply(this, args); };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
    if (String(text).includes('映像に連動する場内光') && String(text).includes('%')) probe.screenLightText = String(text);
    return fillText.call(this, text, ...args);
  };
  gl.uniformMatrix4fv = function (location, transpose, matrix, ...rest) {
    if (uniforms.get(location) === 'viewMatrix') {
      const [tx, ty, tz] = matrix.subarray(12, 15);
      probe.position = [0, 4, 8].map(i => -(matrix[i] * tx + matrix[i + 1] * ty + matrix[i + 2] * tz));
    }
    setMatrix.call(this, location, transpose, matrix, ...rest);
  };
}

function button(page, name) { return page.getByRole('button', { name, exact: true }); }

async function openCinema(t, captureScreenshots = Boolean(output), simulatedXR = false) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.context().close());
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.addInitScript(observeCinema, captureScreenshots);
  if (simulatedXR) await page.addInitScript(installSimulatedXR);
  await page.goto(`${origin}/?world=cinema&time=night`);
  await page.locator('.exploration-world').filter({ hasText: '映画館シアター（大）' }).waitFor({ state: 'attached' });
  await page.waitForFunction(() => document.hasFocus() && window.cinemaProbe.position);
  return { page, errors };
}

async function travel(page, label, place, world = 'cinema') {
  await travelTo(page, { world, place, time: 'night', destinationLabel: label });
}

async function holdKey(page, key, reached) {
  await page.keyboard.down(key);
  try { await page.waitForFunction(reached); }
  finally { await page.keyboard.up(key); }
}

async function screenshot(page, name) {
  if (!output) return;
  await page.waitForFunction(() => window.cinemaProbe.darkness === 0);
  await page.screenshot({ path: join(output, `cinema-${name}.png`) });
}

async function sampleRearSeatLighting(page, quality) {
  await page.waitForFunction(() => window.cinemaProbe.darkness === 0);
  const frame = await page.screenshot({
    path: output ? join(output, `cinema-rear-hidden-${quality}.png`) : undefined,
    style: '.coast-ui { visibility: hidden !important }',
  });
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    function peak(x, y, width, height, measure) {
      const { data } = context.getImageData(x, y, width, height);
      let maximum = 0;
      for (let i = 0; i < data.length; i += 4) {
        maximum = Math.max(maximum, measure(data[i], data[i + 1], data[i + 2]));
      }
      return maximum;
    }
    const luma = (red, green, blue) => 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    return {
      ceiling: peak(35, 25, 1350, 145, luma),
      seats: peak(70, 716, 850, 170, luma),
      exitSign: peak(1190, 580, 25, 38, (red, green) => green - red),
      tread: peak(1253, 724, 38, 15, luma),
    };
  }, frame.toString('base64'));
}

test('cinema keeps its exits sealed and uses fast travel to return to the inlet', { timeout }, async t => {
  const { page, errors } = await openCinema(t);
  const initial = await page.evaluate(() => window.cinemaProbe.position);
  assert.ok(Math.abs(initial[1] - 4.400) < .01);
  assert.ok(Math.abs(initial[2] - 33.45) < .01);
  await page.getByText('座位', { exact: true }).waitFor({ state: 'attached' });
  await holdKey(page, 'w', () => window.cinemaProbe.position[2] < 33.22);
  await page.keyboard.press('c');
  await page.getByText('歩行', { exact: true }).waitFor({ state: 'attached' });
  await holdKey(page, 'd', () => window.cinemaProbe.position[0] > 6.42);
  await holdKey(page, 's', () => window.cinemaProbe.position[2] > 51);
  assert.ok(Math.abs((await page.evaluate(() => window.cinemaProbe.position))[1] - 9.040) < .09);
  await travel(page, '後方側席（R20）', 'rear');
  await page.waitForFunction(() => Math.abs(window.cinemaProbe.position[1] - 8.540) < .01);
  assert.equal(await page.evaluate(() => window.cinemaProbe.peakDarkness), 1);
  await screenshot(page, 'rear');
  await travel(page, '車いす席（R08）', 'accessible');
  await page.waitForFunction(() => Math.abs(window.cinemaProbe.position[1] - 3.800) < .01);
  await screenshot(page, 'accessible');
  await page.keyboard.press('c');
  await holdKey(page, 'w', () => window.cinemaProbe.position[2] < 29.82);
  await resumeExploration(page);
  await page.waitForFunction(() => document.pointerLockElement?.classList.contains('coast-view'));
  const rotation = Math.atan2(-12.715, 31.75);
  await page.locator('canvas.coast-view').evaluate((canvas, movementX) => {
    canvas.dispatchEvent(new MouseEvent('mousemove', { movementX }));
  }, (rotation - Math.PI / 2) / .0022);
  await holdKey(page, 'w', () => window.cinemaProbe.position[0] < -18.1);
  const atExit = await page.evaluate(() => window.cinemaProbe.position);
  assert.ok(Math.hypot(atExit[0] + 20, atExit[2] - 29.7) < 2.35, 'E is tested within reach of exit E3');
  assert.equal(await page.getByRole('button', { name: /出口|シアターを退出/ }).count(), 0,
    'sealed exit scenery has no E-key action');
  await screenshot(page, 'exit');
  await page.keyboard.press('e');
  await page.keyboard.press('e');
  assert.equal(new URL(page.url()).searchParams.get('world'), 'cinema', 'E at a sealed exit does not change worlds');
  await holdKey(page, 'w', () => window.cinemaProbe.position[0] < -19.60);
  assert.ok((await page.evaluate(() => window.cinemaProbe.position))[0] >= -19.66,
    'the west auditorium boundary blocks walking through the exit');
  await finishPointerLook(page);
  await page.waitForFunction(() => !document.querySelector('.coast')?.classList.contains('coast-locked'));
  assert.equal(new URL(page.url()).searchParams.get('world'), 'cinema', 'releasing pointer lock keeps the current world');
  await travel(page, '入り江の浜', 'inlet', 'coast');
  await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor({ state: 'attached' });
  await travel(page, '中段中央（R09）', 'center');
  await page.locator('.exploration-world').filter({ hasText: '映画館シアター（大）' }).waitFor({ state: 'attached' });
  assert.deepEqual(errors, []);
});

test('cinema can jump, fly over seat backs and land below the auditorium ceiling', { timeout }, async t => {
  const { page, errors } = await openCinema(t);
  const flight = uiControl(workspace(page), 'exploration.flight');
  await page.locator('canvas.coast-view').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(() => window.cinemaProbe.position[1] > 4.8);
  await page.waitForFunction(() => Math.abs(window.cinemaProbe.position[1] - 4.4) < .01);

  await openView(page, 'preferences.controls');
  await flight.click();
  assert.equal(await flight.getAttribute('aria-pressed'), 'true');
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await holdKey(page, 'Space', () => window.cinemaProbe.position[1] > 21.74);
  const top = await page.evaluate(() => window.cinemaProbe.position);
  assert.ok(top[1] < 21.76);

  await holdKey(page, 's', () => window.cinemaProbe.position[2] > 34.05);
  await page.keyboard.press('f');
  await openView(page, 'preferences.controls');
  assert.equal(await flight.getAttribute('aria-pressed'), 'false');
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await page.waitForFunction(() => window.cinemaProbe.position[1] < 6);
  await page.getByText('歩行', { exact: true }).waitFor({ state: 'attached' });
  await holdKey(page, 'w', () => window.cinemaProbe.position[2] < 33.98);
  assert.deepEqual(errors, []);
});

test('house light scenes, preview projection and quality change together through the normal controls', { timeout }, async t => {
  const { page, errors } = await openCinema(t, true);
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.live === 0);
  await screenshot(page, 'arrival');
  await openView(page, 'watch.display');
  await uiControl(workspace(page), 'monitor.display.visibility').click();
  await button(page, 'スクリーンに映す').waitFor();
  await closeWorkspace(page);
  const dialog = workspace(page);
  await openView(page, 'watch.screening');
  await uiControl(dialog, 'cinema.mode').selectOption('screening');
  assert.equal(await button(dialog, '試映を再生').isEnabled(), true);
  await button(dialog, '閉じる').click();
  await travel(page, '後方側席（R20）', 'rear');
  await page.waitForFunction(() => Math.abs(window.cinemaProbe.position?.[1] - 8.540) < .01
    && window.cinemaProbe.lamps?.every(level => level === 0) && window.cinemaProbe.live === 0);
  for (const quality of ['軽量', '高品質']) {
    if (quality === '高品質') await setQuality(page, 'high');
    const room = await sampleRearSeatLighting(page, quality === '軽量' ? 'light' : 'high');
    assert.ok(room.ceiling < 1 && room.seats < 1, `${quality}: the upper room receives no unpowered fill`);
    assert.ok(room.exitSign > 40 && room.tread > 20, `${quality}: the exit sign and tread are visible`);
  }

  await openView(page, 'watch.screening');
  await button(dialog, '試映を再生').click();
  await page.waitForFunction(() => window.cinemaProbe.live === 1);
  await openView(page, 'environment.overview');
  await expectSoundState(page, 'environment', true);
  await toggleSound(page, 'environment', { close: false });
  await expectSoundState(page, 'environment', false);
  await toggleSound(page, 'environment', { close: false });
  await expectSoundState(page, 'environment', true);
  await closeWorkspace(page);
  await screenshot(page, 'screening');
  await openView(page, 'watch.screening');
  await uiControl(dialog, 'cinema.mode').selectOption('emergency');
  await page.waitForFunction(() => window.cinemaProbe.live === 0 && window.cinemaProbe.lamps?.[2] > .8);
  assert.equal(await button(dialog, '試映を再生').isDisabled(), true);
  await uiControl(dialog, 'cinema.mode').selectOption('service');
  await button(dialog, '閉じる').click();
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[1] > 1 && window.cinemaProbe.live === 0);
  await screenshot(page, 'service');
  assert.deepEqual(errors, []);
});

async function auditoriumBrightness(page) {
  return page.locator('canvas.coast-view').evaluate(source => new Promise(resolve => requestAnimationFrame(() => {
    // Select the surface presented in this animation frame, including handoffs.
    source = document.querySelector('canvas.coast-output') ?? source;
    const sample = document.createElement('canvas');
    sample.width = 32;
    sample.height = 20;
    const context = sample.getContext('2d');
    context.drawImage(source, 0, 0, sample.width, sample.height);
    const { data } = context.getImageData(0, 0, sample.width, sample.height);
    let total = 0;
    for (let i = 0; i < data.length; i += 4) total += data[i] + data[i + 1] + data[i + 2];
    resolve(total / (sample.width * sample.height * 3));
  })));
}

test('world lighting changes house lights while projection and safety lighting retain their modes', { timeout }, async t => {
  const { page, errors } = await openCinema(t);
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.live === 0);
  const lighting = workspace(page);
  const arrival = await auditoriumBrightness(page);
  await screenshot(page, 'arrival-world-light-on');
  await setWorldLighting(page, 'off');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] === 0);
  const dark = await auditoriumBrightness(page);
  assert.ok(arrival - dark > 6, `Auditorium lighting: ${arrival} → ${dark}`);
  t.diagnostic(`Auditorium light ${dark.toFixed(1)} → ${arrival.toFixed(1)}`);
  await screenshot(page, 'arrival-world-light-off');
  await setWorldLighting(page, 'auto');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8);

  const dialog = workspace(page);
  await openView(page, 'watch.screening');
  await uiControl(dialog, 'cinema.mode').selectOption('screening');
  await button(dialog, '試映を再生').click();
  await page.waitForFunction(() => window.cinemaProbe.live === 1);
  await closeWorkspace(page);
  await setWorldLighting(page, 'on');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.lamps?.[1] > 1
    && window.cinemaProbe.live === 1);
  await setWorldLighting(page, 'off');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] === 0 && window.cinemaProbe.lamps?.[1] === 0
    && window.cinemaProbe.live === 1);
  await openView(page, 'watch.screening');
  await uiControl(dialog, 'cinema.mode').selectOption('emergency');
  await page.waitForFunction(() => window.cinemaProbe.live === 0 && window.cinemaProbe.lamps?.[2] > .8);
  assert.equal(await button(dialog, '試映を再生').isDisabled(), true);
  await button(dialog, '閉じる').click();
  await openView(page, 'environment.lighting');
  const status = lighting.locator('[data-ui-reason="settings.lighting.on"]');
  await status.filter({ hasText: '非常点検中は照明の一括操作を利用できません。' }).waitFor();
  for (const name of ['一括点灯', '一括消灯', '既定']) {
    assert.equal(await button(lighting, name).isDisabled(), true);
  }
  await button(lighting, '一括点灯').dispatchEvent('click');
  assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.off"]').textContent(), '選択中');
  await closeWorkspace(page);
  await screenshot(page, 'emergency-world-light-locked');
  await openView(page, 'watch.screening');
  await uiControl(dialog, 'cinema.mode').selectOption('service');
  await button(dialog, '閉じる').click();
  await openView(page, 'environment.lighting');
  await status.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] === 0 && window.cinemaProbe.lamps?.[1] === 0
    && window.cinemaProbe.live === 0);
  assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.off"]').textContent(), '選択中');
  await setWorldLighting(page, 'on');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.lamps?.[1] > 1);
  assert.deepEqual(errors, []);
});


test('house ON preserves legible carpet output in both actual synthetic XR eyes', { timeout }, async t => {
  const page = await browser.newPage({ viewport: { width: 960, height: 640 } });
  t.after(() => page.context().close());
  const errors = [], evidence = { conditions: { source: 'none', quality: 'light', layer: 'base',
    place: 'center', pitch: -.9, headHeight: 1.15, eyeSize: 320, samples: 4 }, frames: {} };
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  await page.addInitScript(installSimulatedXR, { layerType: 'base', eyeWidth: 320, eyeHeight: 320,
    reuseAnimationFrame: true, sources: [], observeUI: false });
  await page.addInitScript(installProbe, { frames: 4 });
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length, 2);
    await route.fulfill({ response, body: source.replace(marker, 'window.xrVisualHook?.(this),' + marker) });
  });
  try {
    await page.goto(`${origin}/?vr=pc&world=cinema&place=center&time=day`);
    await page.waitForFunction(() => window.xrVisual?.ready);
    await page.evaluate(async () => { const app = window.xrVisual.app; await app.requestQuality('light'); app.uiHost.close(); });
    evidence.entry = await enterVisualSyntheticXR(page, 'xrVisual');
    await page.evaluate(async () => {
      const p = window.xrVisual; p.app.xr.closeMenu();
      await window.xrFixture.mutate({ head: { pitch: -.9, y: 1.15 }, frames: 12 });
    });
    for (const lighting of ['off', 'on']) {
      await page.evaluate(async lighting => {
        const p = window.xrVisual; p.active = false; p.app.world.setArtificialLightingMode(lighting);
        await window.xrFixture.mutate({ frames: 4 }); p.resetCapture();
      }, lighting);
      await page.waitForFunction(() => window.xrVisual.failure || window.xrVisual.rows.length === 4, null, { timeout: 10_000 });
      const result = await page.evaluate(() => ({ failure: window.xrVisual.failure, rows: window.xrVisual.rows }));
      evidence.frames[lighting] = result;
      assert.equal(result.failure, null); assert.equal(result.rows.length, 4);
      for (const row of result.rows) {
        assert.equal(row.quality, 'light'); assert.equal(row.lighting, lighting); assert.equal(row.eyes.length, 2);
        assert.equal(row.glError, 0); assert.equal(row.darkness, false);
        assert.equal(row.mirrorCopied && row.mirrorStatePreserved, true); assert.equal(row.mirrorDifference.maximumRGB, 0);
        const carpetDraws = row.actualDraws.filter(draw => draw.object === 'Carpeted seating decks');
        assert.deepEqual(carpetDraws.map(draw => draw.eye).sort(), [0, 1]);
        for (const draw of carpetDraws) {
          assert.equal(draw.values.cinemaLive, 0, 'no movie or shared picture contributes to this house-light test');
          assert.equal(draw.values.cinemaLamps[0] > .8, lighting === 'on');
          assert.equal(draw.values.cinemaLamps[1] > 1, lighting === 'on');
        }
        for (const eye of row.eyes) {
          assert.equal(eye.statePreserved, true); assert.equal(eye.footRectangle.alphaMin, 255);
          assert.ok(eye.matrixDelta <= 1e-10 && eye.frameDelta.maxRGB <= 1);
          if (lighting === 'on') {
            // Authored fixed-output regression bound, not a human/HMD visibility threshold.
            // The measured candidate is .02214; the incomplete ON circuit produced .00565.
            assert.ok(eye.footRectangle.meanRelativeLuminance >= .015, 'both normal circuits illuminate the actual carpet');
          }
        }
      }
      for (const eye of result.rows[0].eyes) {
        assert.ok(eye.surfaceSamples.walkingSurfaceSamples >= 12);
        assert.ok(eye.surfaceSamples.samples.filter(sample => sample.object === 'Carpeted seating decks'
          && sample.worldGeometricNormal[1] > .95).length >= 12, 'the foot region samples actual upward-facing carpet');
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    if (output) await writeFile(join(output, 'cinema-house-on-stereo-carpet.json'), JSON.stringify(evidence, null, 2));
    await page.evaluate(() => window.xrFixture?.session?.end()).catch(() => undefined);
  }
});

for (const simulatedXR of [false, true]) {
  test(`cinema furniture admits seated departure across a back and retains its wall (${simulatedXR ? 'XR' : 'desktop'})`,
    { timeout }, async t => {
      const { page, errors } = await openCinema(t, Boolean(output), simulatedXR);
      assert.equal(await workspace(page).isVisible(), false);
      await page.locator('canvas.coast-view').focus();
      assert.ok(Math.abs((await page.evaluate(() => window.cinemaProbe.position))[1] - 4.400) < .01);
      if (simulatedXR) {
        await startXR(page);
        await page.waitForFunction(() => window.xrFixture.ui?.open === false
          && window.xrFixture.ui.handheld?.rearming === false
          && window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
        // A physical head offset after anchoring; locomotion still uses the real Controls.
        await page.evaluate(() => window.xrFixture.mutate({ head: { x: .12, z: .08 } }));
      }
      const admission = simulatedXR ? await page.evaluate(() => {
        const fixture = window.xrFixture, ui = fixture.ui, hand = ui.handheld;
        return { frames: fixture.frames, open: ui.open, rearming: hand.rearming,
          sceneInputReady: hand.sceneInputReady, inputEpoch: hand.inputEpoch,
          presentationEpoch: hand.presentationEpoch, rawHead: { ...fixture.head } };
      }) : null;
      await page.evaluate(xr => {
        const trace = window.cinemaProbe.furnitureTrace = { active: true, points: [], xr };
        const sample = () => {
          if (!trace.active) return;
          const fixture = window.xrFixture;
          const eyes = xr ? [fixture.eyePoses[0], fixture.eyePoses[320]] : null;
          const p = eyes ? [0, 1, 2].map((_, i) => (eyes[0][['x', 'y', 'z'][i]] + eyes[1][['x', 'y', 'z'][i]]) / 2)
            : window.cinemaProbe.position.slice();
          const yaw = eyes ? eyes[0].yaw - fixture.head.yaw : 0;
          const body = eyes ? [p[0] - Math.cos(yaw) * fixture.head.x - Math.sin(yaw) * fixture.head.z,
            p[1], p[2] + Math.sin(yaw) * fixture.head.x - Math.cos(yaw) * fixture.head.z] : p.slice();
          trace.current = { head: p, body };
          if (trace.points.length < 1800) trace.points.push(trace.current);
          requestAnimationFrame(sample);
        };
        sample();
      }, simulatedXR);
      async function move(key, axes, axis, threshold, direction, settle = false) {
        if (simulatedXR) {
          await page.waitForFunction(() => window.xrFixture.ui.open === false && !window.xrFixture.ui.handheld.rearming);
          await page.evaluate(axes => window.xrFixture.mutate({ side: 'left', axes, frames: 1 }), axes);
        } else await page.keyboard.down(key);
        try {
          await page.waitForFunction(({ axis, threshold, direction }) =>
            direction * (window.cinemaProbe.furnitureTrace.current.body[axis] - threshold) > 0,
          { axis, threshold, direction });
          if (settle) {
            const stopped = await page.evaluate(async () => {
              const advance = async () => {
                let elapsed = 0, previous = performance.now();
                while (elapsed < 400) {
                  const now = await new Promise(requestAnimationFrame);
                  elapsed += Math.min(now - previous, 50); previous = now;
                }
              };
              await advance();
              const first = window.cinemaProbe.furnitureTrace.current.body;
              await advance();
              const last = window.cinemaProbe.furnitureTrace.current.body;
              return Math.hypot(last[0] - first[0], last[2] - first[2]);
            });
            assert.ok(stopped < .025, 'the retained boundary stops ongoing input');
          }
        } finally {
          if (simulatedXR) await page.evaluate(() => window.xrFixture.mutate({ side: 'left', axes: [0, 0], frames: 1 }));
          else await page.keyboard.up(key);
        }
      }
      await move('s', [0, 1], 2, 34.05, 1);
      const departure = await page.evaluate(() => window.cinemaProbe.furnitureTrace.points.slice());
      const back = departure.filter(({ body }) => body[2] >= 33.60 && body[2] <= 33.90);
      assert.ok(back.length > 0, 'the rendered trajectory enters the actual R09 seat-back band');
      for (const { body } of departure) assert.ok(Math.abs(body[1] - 1.15 - cinemaGroundHeight(body[0], body[2])) < .04,
        'seated departure follows the auditorium floor rather than the chair top');
      assert.ok(Math.abs(back[0].body[0] - .39) < .15, 'the route crosses a chair, not its aisle');
      await move('a', [-1, 0], 0, -19.45, -1, true);
      const wall = await page.evaluate(() => window.cinemaProbe.furnitureTrace.current);
      assert.ok(wall.head[0] >= -19.66 && wall.head[0] < -19.45,
        'the west auditorium boundary still stops the rendered head');
      await page.evaluate(() => { window.cinemaProbe.furnitureTrace.active = false; });
      if (output) {
        await writeFile(join(output, `cinema-furniture-${simulatedXR ? 'xr' : 'desktop'}.json`),
          JSON.stringify({ simulatedXR, admission, departure, wall }, null, 2));
        await page.screenshot({ path: join(output, `cinema-furniture-${simulatedXR ? 'xr' : 'desktop'}.png`) });
      }
      assert.deepEqual(errors, []);
    });
}

async function pausedCinemaPixels(page, label) {
  const png = await page.screenshot({ path: output ? join(output, `cinema-paused-screen-light-${label}.png`) : undefined, style: '.coast-ui { visibility: hidden !important }' });
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), value => value.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext('2d', { willReadFrequently: true }); context.drawImage(image, 0, 0); image.close();
    const floor = context.getImageData(Math.round(canvas.width / 2 - canvas.height * .26), Math.round(canvas.height * .771),
      Math.round(canvas.height * .08), Math.round(canvas.height * .026)).data;
    let sum = 0; for (let i = 0; i < floor.length; i += 4) sum += .2126 * floor[i] + .7152 * floor[i + 1] + .0722 * floor[i + 2];
    return { floorY: sum / (floor.length / 4), screen: Array.from(context.getImageData(canvas.width / 2 - 10, canvas.height / 2 - 10, 20, 20).data) };
  }, png.toString('base64'));
}

const screenLightId = 'cinema.screen-light.strength';
async function setScreenLight(page, percent, view = 'watch.screening') {
  await openView(page, view);
  const slider = uiControl(page, screenLightId);
  await slider.evaluate((node, value) => {
    node.value = String(value); node.dispatchEvent(new Event('input', { bubbles: true }));
  }, percent);
  await page.waitForFunction(value => window.cinemaProbe.screenLightStrength === value / 100, percent);
  assert.equal(await slider.inputValue(), String(percent));
}

test('screen-linked room light uses shared controls, saved values and a paused local picture', { timeout: 120_000 }, async t => {
  const { page, errors } = await openCinema(t, true);
  const observations = { layouts: [], paused: null };
  try {
    await openView(page, 'environment.lighting');
    const slider = uiControl(page, screenLightId);
    assert.deepEqual(await slider.evaluate(node => [node.min, node.max, node.step, node.value]), ['0', '500', '5', '100']);
    assert.equal(await page.getByRole('slider', { name: '映像に連動する場内光', exact: true }).count(), 1);
    await slider.focus(); await page.keyboard.press('End');
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 5);
    await page.keyboard.press('ArrowLeft'); assert.equal(await slider.inputValue(), '495');
    await page.keyboard.press('Home'); assert.equal(await slider.inputValue(), '0');
    await page.keyboard.press('ArrowRight'); assert.equal(await slider.inputValue(), '5');
    const rail = await slider.boundingBox();
    await slider.click({ position: { x: rail.width * .75, y: rail.height / 2 } });
    const clicked = Number(await slider.inputValue());
    assert.ok(clicked >= 350 && clicked <= 400 && clicked % 5 === 0, 'a single native rail click changes the finite stepped gain');
    await setScreenLight(page, 245, 'environment.lighting');
    await openView(page, 'watch.screening'); assert.equal(await slider.inputValue(), '245');
    assert.match(await slider.locator('..').innerText(), /245%/);
    await uiControl(page, 'cinema.mode').selectOption('screening');
    assert.equal(await slider.inputValue(), '245');
    await closeWorkspace(page);
    await travel(page, '入り江の浜', 'inlet', 'coast');
    await openView(page, 'environment.lighting'); assert.equal(await uiControl(page, screenLightId).count(), 0);
    await closeWorkspace(page);
    await travel(page, '中段中央（R09）', 'center');
    await openView(page, 'environment.lighting'); assert.equal(await slider.inputValue(), '245');
    await page.reload(); await openView(page, 'watch.screening');
    assert.equal(await slider.inputValue(), '245');
    await page.evaluate(() => localStorage.setItem('lumen-pilgrimage:cinema-screen-light-strength', 'not-json'));
    await page.reload(); await openView(page, 'watch.screening');
    assert.equal(await slider.inputValue(), '100', 'invalid saved JSON restores the100% default');
    await page.evaluate(() => localStorage.setItem('lumen-pilgrimage:cinema-screen-light-strength', '1.23'));
    await page.reload(); await openView(page, 'watch.screening');
    assert.equal(await slider.inputValue(), '125');
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 1.25);
    assert.match(await slider.locator('..').innerText(), /125%/, 'saved finite1.23 is normalized to the same125% domain, native thumb and displayed text');
    await setScreenLight(page, 500);
    await uiControl(page, 'cinema.screen-light.reset').click();
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 1);
    assert.equal(await slider.inputValue(), '100');
    for (const condition of [{ width: 3840, height: 2160, scale: '100' }, { width: 3840, height: 2160, scale: '200' },
      { width: 960, height: 540, scale: '200' }, { width: 320, height: 300, scale: '100' }]) {
      const { width, height, scale } = condition, size = { width, height };
      await page.setViewportSize(size);
      await openView(page, 'preferences.display'); await uiControl(page, 'settings.uiScale').selectOption(scale);
      await openView(page, 'environment.lighting');
      await slider.focus(); await page.keyboard.press('Tab');
      const layout = await page.evaluate(() => {
        const focused = document.activeElement, rect = focused.getBoundingClientRect();
        return { width: innerWidth, height: innerHeight, dpr: devicePixelRatio, scrollWidth: document.documentElement.scrollWidth,
          focused: focused.getAttribute('data-ui-control'), focusRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
          label: document.querySelector('[data-ui-control="cinema.screen-light.strength"]').labels[0].textContent };
      });
      observations.layouts.push({ condition: 'Independent CSS viewport and product UI scale; not physical4K or browser page zoom', scale, ...layout });
      await screenshot(page, `screen-light-ui-${size.width}-${scale}`);
      assert.equal(layout.focused, 'cinema.screen-light.reset');
      assert.ok(layout.scrollWidth <= size.width && layout.focusRect.left >= 0 && layout.focusRect.right <= size.width
        && layout.focusRect.top >= 0 && layout.focusRect.bottom <= size.height, 'keyboard focus scrolls the reset into the actual reflowed viewport');
      await page.keyboard.press('Escape'); assert.equal(await workspace(page).isVisible(), false);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await openView(page, 'preferences.display'); await uiControl(page, 'settings.uiScale').selectOption('100');
    if (hasFfmpeg()) {
      const directory = await mkdtemp(join(tmpdir(), 'lumen-screen-light-pause-'));
      try {
        const fixture = await createCinemaScreeningFixture(directory);
        await openView(page, 'watch.screening'); await uiControl(page, 'cinema.mode').selectOption('screening');
        const [chooser] = await Promise.all([page.waitForEvent('filechooser'), uiControl(page, 'cinema.files.open').click()]);
        await chooser.setFiles(fixture.files);
        await page.waitForFunction(() => !document.querySelector('[data-ui-control="cinema.playback"]').disabled);
        await uiControl(page, 'cinema.playback').click();
        await page.waitForFunction(() => Number(document.querySelector('[data-ui-control="cinema.seek"]').value) > .3);
        await uiControl(page, 'cinema.playback').click();
        await closeWorkspace(page);
        await page.waitForFunction(() => window.cinemaProbe.live === 1 && window.cinemaProbe.lamps?.every(level => level === 0));
        await setScreenLight(page, 0); await closeWorkspace(page);
        await page.waitForTimeout(140);
        const beforePixels = await pausedCinemaPixels(page, 'before');
        const before = await page.evaluate(() => ({ links: window.cinemaProbe.links, gain: window.cinemaProbe.screenLightStrength }));
        await setScreenLight(page, 500); await closeWorkspace(page);
        const after = await page.evaluate(() => ({ links: window.cinemaProbe.links, gain: window.cinemaProbe.screenLightStrength, live: window.cinemaProbe.live }));
        const afterPixels = await pausedCinemaPixels(page, 'after');
        observations.paused = { before, after, beforePixels, afterPixels, scope: 'Actual paused local movie; partial measurements retained before assertions' };
        assert.ok(afterPixels.floorY - beforePixels.floorY >= 1, 'the paused local frame changes actual carpet output on the next gain draw');
        assert.deepEqual(afterPixels.screen, beforePixels.screen, 'the actual paused projected image is unchanged');
        assert.equal(after.gain, 5); assert.equal(after.live, 1); assert.equal(after.links, before.links, 'paused picture gain changes only uniforms, not shader programs');
        await openView(page, 'watch.screening');
        const position = await uiControl(page, 'cinema.seek').inputValue(); await page.waitForTimeout(140);
        assert.equal(await uiControl(page, 'cinema.seek').inputValue(), position, 'the local movie remains actually paused while gain is edited');
        observations.paused = { before, after, beforePixels, afterPixels, position, scope: 'Actual local movie paused through product UI; no App reference or source behavior override' };
        await uiControl(page, 'cinema.files.close').click();
      } finally { await rm(directory, { recursive: true, force: true }); }
    } else observations.paused = { unperformed: 'Existing local screening fixture requires ffmpeg' };
    assert.deepEqual(errors, []);
  } finally { if (output) await writeFile(join(output, 'cinema-screen-light-controls.json'), JSON.stringify(observations)); }
});

test('screen-linked room light edits the same percentage through the simulated XR shared range', { timeout }, async t => {
  const { page, errors } = await openCinema(t, Boolean(output), true);
  const observation = { simulated: true, phase: 'starting', admission: null, edited: null };
  observation.selections = [];
  async function observeSelection(target, moment) {
    const row = await page.evaluate(({ target, moment }) => {
      const ui = window.xrFixture.ui, hand = ui?.handheld;
      return { target, moment, at: performance.now(), viewId: ui?.viewId, viewRevision: ui?.viewRevision,
        worldRevision: ui?.worldRevision, epoch: ui?.epoch, page: ui?.page, textureVersion: ui?.textureVersion,
        uploadedVersion: ui?.uploadedVersion, hitReady: hand?.hitReady ?? ui?.hitReady, rearming: hand?.rearming,
        selectedTarget: hand?.targetId ?? ui?.targetId, inputEpoch: hand?.inputEpoch,
        presentationEpoch: hand?.presentationEpoch, sessionEpoch: hand?.sessionEpoch,
        fullOpacityEpoch: ui?.fullOpacityEpoch, fullOpacityEyeEpochs: ui?.fullOpacityEyeEpochs?.slice(),
        mainEyeDraws: ui?.mainEyeDraws?.slice(), targetPresent: ui?.targets.some(row => row.id === target) ?? false };
    }, { target, moment });
    observation.selections.push(row);
    if (output) await writeFile(join(output, 'cinema-screen-light-xr.json'), JSON.stringify(observation));
  }
  async function observedSelect(target) {
    await observeSelection(target, 'before');
    try { await selectXRTarget(page, target); }
    finally { await observeSelection(target, 'after'); }
  }
  try {
    await startXR(page);
    observation.phase = 'admission';
    await page.waitForFunction(() => window.xrFixture.ui?.handheld?.rearming === false && window.xrFixture.eyePoses[320]);
    observation.admission = await page.evaluate(() => ({ rearming: window.xrFixture.ui.handheld.rearming,
      open: window.xrFixture.ui.open, eyeReady: Boolean(window.xrFixture.eyePoses[320]) }));
    observation.phase = 'shared-edit';
    await prepareSimulatedXRMenu(page); await openXRHome(page);
    await observedSelect('nav.environment'); await observedSelect('nav.environment.lighting');
    await observedSelect(screenLightId);
    await observedSelect(`${screenLightId}:increase:0`);
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 1.05);
    await observedSelect(`${screenLightId}:decrease:0`);
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 1);
    const edited = await page.evaluate(() => ({ label: window.cinemaProbe.screenLightText, gain: window.cinemaProbe.screenLightStrength,
      rangeTarget: window.xrFixture.ui.targets.find(target => target.id === 'cinema.screen-light.strength:range:0') }));
    observation.edited = edited;
    assert.match(edited.label, /100%/); assert.equal(edited.gain, 1); assert.equal(edited.rangeTarget.enabled, true);
    await observedSelect('ui.back'); await observedSelect('ui.close');
    await page.waitForFunction(() => window.xrFixture.ui.handheld.rearming === false);
    await prepareSimulatedXRMenu(page); await openXRHome(page);
    await observedSelect('nav.watch'); await observedSelect('nav.watch.screening');
    await page.waitForFunction(() => window.xrFixture.ui?.viewId === 'watch.screening');
    assert.equal(await page.evaluate(() => window.xrFixture.ui.viewId), 'watch.screening', 'the cold shared command actually reaches the screening view before editing gain');
    await observedSelect(screenLightId); await observedSelect(`${screenLightId}:increase:0`);
    await observedSelect('ui.back'); await observedSelect('cinema.screen-light.reset');
    await page.waitForFunction(() => window.cinemaProbe.screenLightStrength === 1);
    await exitXR(page); await openView(page, 'watch.screening');
    assert.equal(await uiControl(page, screenLightId).inputValue(), '100'); assert.deepEqual(errors, []);
    observation.phase = 'completed';
  } finally {
    observation.final = await page.evaluate(() => ({ gain: window.cinemaProbe.screenLightStrength,
      uiObserved: Boolean(window.xrFixture.ui), menu: window.xrFixture.ui?.viewId, rearming: window.xrFixture.ui?.handheld?.rearming })).catch(() => null);
    if (output) await writeFile(join(output, 'cinema-screen-light-xr.json'), JSON.stringify(observation));
  }
});


test('a single captured cold cinema selection survives sharing readiness while the trigger remains held', { timeout }, async t => {
  const { page, errors } = await openCinema(t, Boolean(output), true);
  const chunk = /\/assets\/monitorView-[^/]+\.js(?:\?.*)?$/;
  const release = Promise.withResolvers();
  const observation = { simulated: true, completed: false, phase: 'starting', requested: 0, snapshots: [],
    cleanup: { releaseRequested: false, routeRemoved: false, contextClosed: false },
    scope: 'Readiness is released only after one actual selectstart is captured; no pre-selection warmup, retry or direct DOM route',
    eyePixels: { held: null, ready: null, arrival: null,
      unperformed: 'Existing requestStereoCapture allowlist excludes watch.* for private-media protection. No allowlist override; actual per-eye draws/epochs are saved instead.' } };
  const route = async request => {
    ++observation.requested;
    try { await release.promise; await request.continue(); }
    catch (error) { observation.routeErrorClass = error.name; throw error; }
  };
  async function persist() {
    if (output) await writeFile(join(output, 'cinema-cold-held-selection.json'), JSON.stringify(observation));
  }
  async function snapshot(phase) {
    const row = await page.evaluate(phase => {
      const fixture = window.xrFixture, ui = fixture.ui, hand = ui?.handheld;
      const target = ui?.targets.find(row => row.id === 'nav.watch.screening');
      const prepare = document.querySelector('[data-ui-control="monitor.prepare"]');
      const point = fixture.session?.inputSources.find(source => source.handedness === 'right');
      return { phase, at: performance.now(), viewId: ui?.viewId, viewRevision: ui?.viewRevision,
        worldRevision: ui?.worldRevision, epoch: ui?.epoch, textureVersion: ui?.textureVersion, uploadedVersion: ui?.uploadedVersion,
        inputEpoch: hand?.inputEpoch, presentationEpoch: hand?.presentationEpoch, sessionEpoch: hand?.sessionEpoch,
        fullOpacityEpoch: ui?.fullOpacityEpoch, fullOpacityEyeEpochs: ui?.fullOpacityEyeEpochs?.slice(), mainEyeDraws: ui?.mainEyeDraws?.slice(),
        hitReady: hand?.hitReady, rearming: hand?.rearming, feedback: hand?.feedback, selectedTarget: hand?.targetId,
        target: target ? { id: target.id, rect: { ...target.rect }, enabled: target.enabled } : null,
        readyControl: prepare ? { label: prepare.textContent, disabled: prepare.disabled } : null,
        rightRay: point ? Array.from(point.targetRaySpace.transform.matrix) : null,
        sameSession: fixture.session === window.coldWatchSession, requests: fixture.requests, ends: fixture.ends,
        mediaPresent: [...document.querySelectorAll('video')].some(video => Boolean(video.srcObject || video.currentSrc || video.getAttribute('src'))),
        inputEvents: window.coldWatchInputs?.map(({ kind, side, sequence, sessionEpoch, at }) => ({ kind, side, sequence, sessionEpoch, at })) ?? [],
        screeningStrengthPresent: ui?.targets.some(target => target.id === 'cinema.screen-light.strength') ?? false };
    }, phase);
    observation.phase = phase; observation.snapshots.push(row); await persist(); return row;
  }
  try {
    await page.route(chunk, route, { times: 1 });
    await startXR(page);
    await page.waitForFunction(() => window.xrFixture.ui?.handheld?.rearming === false && window.xrFixture.eyePoses[320]);
    await page.evaluate(() => { window.coldWatchSession = window.xrFixture.session; });
    await prepareSimulatedXRMenu(page); await openXRHome(page);
    const requested = page.waitForRequest(request => /\/assets\/monitorView-[^/]+\.js(?:\?.*)?$/.test(request.url()), { timeout: 15_000 });
    requested.catch(() => {}); // Awaited below; finally still releases an intercepted request after setup failure.
    await selectXRTarget(page, 'nav.watch');
    await requested;
    await page.waitForFunction(() => {
      const ui = window.xrFixture.ui;
      return ui?.viewId === 'watch.source' && ui.handheld.hitReady && !ui.handheld.rearming
        && ui.targets.some(target => target.id === 'nav.watch.screening' && target.enabled);
    });
    const cold = await snapshot('cold-source-request-held');
    assert.equal(observation.requested, 1);
    assert.equal(cold.readyControl.disabled, true, 'the actual sharing module is still blocked, not warmed before selection');
    assert.equal(cold.mediaPresent, false);
    await page.evaluate(async () => {
      const fixture = window.xrFixture;
      fixture.aimAtTarget({ id: 'nav.watch.screening', side: 'right' });
      await fixture.mutate({ frames: 2 });
    });
    await page.waitForFunction(() => window.xrFixture.ui.handheld.targetId === 'nav.watch.screening'
      && window.xrFixture.ui.handheld.hitReady && !window.xrFixture.ui.handheld.rearming);
    await page.evaluate(() => {
      window.coldWatchInputs = [];
      window.xrFixture.observeInput(row => {
        if (row.side === 'right' && ['selectstart', 'select', 'selectend'].includes(row.kind)) window.coldWatchInputs.push(row);
      });
    });
    await page.evaluate(() => window.xrFixture.mutate({ select: { side: 'right', phase: 'start' } }));
    await page.waitForFunction(() => window.xrFixture.ui.handheld.feedback === 'pressed'
      && window.xrFixture.ui.handheld.targetId === 'nav.watch.screening');
    const held = await snapshot('held-before-ready');
    assert.equal(held.viewId, 'watch.source');
    assert.deepEqual(held.inputEvents.map(row => row.kind), ['selectstart']);
    assert.equal(held.readyControl.disabled, true);
    assert.equal(held.target.enabled, true);
    // Inject the asynchronous completion while the real Menu capture remains held.
    release.resolve();
    await page.waitForFunction(() => {
      const ui = window.xrFixture.ui, prepare = document.querySelector('[data-ui-control="monitor.prepare"]');
      return prepare?.textContent === '共有操作を開く' && !prepare.disabled
        && ui?.uploadedVersion >= ui?.textureVersion && ui.handheld.hitReady && !ui.handheld.rearming;
    });
    const ready = await snapshot('ready-while-held');
    assert.equal(ready.feedback, 'pressed', 'asynchronous readiness keeps the actual captured press');
    assert.equal(ready.selectedTarget, 'nav.watch.screening');
    assert.deepEqual(ready.target, held.target, 'the same enabled navigation target retains its exact real projected rectangle');
    for (const key of ['viewId', 'viewRevision', 'worldRevision', 'epoch', 'inputEpoch', 'presentationEpoch', 'sessionEpoch', 'fullOpacityEpoch']) {
      assert.equal(ready[key], held[key], `the captured ${key} remains valid through readiness`);
    }
    assert.deepEqual(ready.rightRay, held.rightRay, 'no retargeting is used to repair a held selection');
    assert.ok(ready.mainEyeDraws.every((count, eye) => count > held.mainEyeDraws[eye]));
    assert.deepEqual(ready.fullOpacityEyeEpochs, [ready.fullOpacityEpoch, ready.fullOpacityEpoch]);
    assert.deepEqual(ready.inputEvents.map(row => row.kind), ['selectstart']);
    assert.equal(ready.sameSession, true); assert.equal(ready.mediaPresent, false);
    await page.evaluate(() => window.xrFixture.mutate({ select: { side: 'right', phase: 'commit' } }));
    await page.evaluate(() => window.xrFixture.mutate({ select: { side: 'right', phase: 'end' } }));
    await page.waitForFunction(() => window.xrFixture.ui?.viewId === 'watch.screening'
      && window.xrFixture.ui.handheld.hitReady && window.xrFixture.ui.uploadedVersion >= window.xrFixture.ui.textureVersion);
    const arrival = await snapshot('screening-arrived');
    assert.deepEqual(arrival.inputEvents.map(row => row.kind), ['selectstart', 'select', 'selectend'], 'one start, one select and one end reach the independent screening route');
    assert.equal(arrival.viewId, 'watch.screening'); assert.equal(arrival.screeningStrengthPresent, true);
    assert.equal(arrival.sameSession, true); assert.equal(arrival.requests, 1); assert.equal(arrival.ends, 0);
    assert.equal(arrival.mediaPresent, false); assert.deepEqual(errors, []);
    observation.completed = true; observation.phase = 'completed';
  } finally {
    release.resolve(); observation.cleanup.releaseRequested = true;
    try {
      await snapshot('finally');
      await page.unroute(chunk, route); observation.cleanup.routeRemoved = true;
    } finally {
      try { await page.context().close(); observation.cleanup.contextClosed = true; }
      catch (error) { observation.cleanup.closeErrorClass = error.name; throw error; }
      finally { await persist(); }
    }
  }
});
