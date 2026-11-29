import { closeWorkspace, expectSoundState, openView, setQuality, setWorldLighting, startXR, toggleSound, travelTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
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
  const probe = { position: null, lamps: null, live: null, darkness: 0, peakDarkness: 0 };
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
    if (location && ['viewMatrix', 'cinemaLamps', 'cinemaLive', 'darkness'].includes(name)) uniforms.set(location, name);
    return location;
  };
  gl.uniform3f = function (location, x, y, z) {
    if (uniforms.get(location) === 'cinemaLamps') probe.lamps = [x, y, z];
    setVector.call(this, location, x, y, z);
  };
  gl.uniform1f = function (location, value) {
    if (uniforms.get(location) === 'cinemaLive') probe.live = value;
    if (uniforms.get(location) === 'darkness') {
      probe.peakDarkness = Math.max(probe.peakDarkness, value);
      if (activeProgram) fadePrograms.set(activeProgram, value);
      probe.darkness = value;
    }
    setFloat.call(this, location, value);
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
  await page.locator('.exploration-world').filter({ hasText: '映画館シアター（大）' }).waitFor();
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
  await page.getByText('座位', { exact: true }).waitFor();
  await holdKey(page, 'w', () => window.cinemaProbe.position[2] < 33.22);
  await page.keyboard.press('c');
  await page.getByText('歩行', { exact: true }).waitFor();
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
  await button(page, '見回す').click();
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
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForFunction(() => !document.querySelector('.coast')?.classList.contains('coast-locked'));
  assert.equal(new URL(page.url()).searchParams.get('world'), 'cinema', 'releasing pointer lock keeps the current world');
  await travel(page, '入り江の浜', 'inlet', 'coast');
  await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor();
  await travel(page, '中段中央（R09）', 'center');
  await page.locator('.exploration-world').filter({ hasText: '映画館シアター（大）' }).waitFor();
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
  await page.getByText('歩行', { exact: true }).waitFor();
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
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.live === 1);
  await setWorldLighting(page, 'off');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] === 0 && window.cinemaProbe.live === 1);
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
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] === 0 && window.cinemaProbe.lamps?.[1] > 1
    && window.cinemaProbe.live === 0);
  assert.equal(await lighting.locator('[data-ui-command-status="settings.lighting.off"]').textContent(), '選択中');
  await setWorldLighting(page, 'on');
  await page.waitForFunction(() => window.cinemaProbe.lamps?.[0] > .8 && window.cinemaProbe.lamps?.[1] > 1);
  assert.deepEqual(errors, []);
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
