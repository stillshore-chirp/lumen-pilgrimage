import { installBrowserProbes } from './exploration-browser-probes.mjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import {
  closeWorkspace,
  exitXR,
  expectSoundState,
  openView,
  setQuality,
  setTime,
  setWorldLighting,
  startXR,
  toggleSound,
  travelTo,
  uiControl,
} from './exploration-ui-helpers.mjs';
import { installSimulatedXR } from './simulated-xr.mjs';
import { prepareSimulatedXRMenu } from './simulated-xr-menu-setup.mjs';

function observe() {
  const probe = (window.hallView = {});
  const gl = WebGL2RenderingContext.prototype,
    matrices = new WeakSet(),
    clocks = new WeakSet();
  const get = gl.getUniformLocation,
    upload = gl.uniformMatrix4fv,
    scalar = gl.uniform1f,
    bind = gl.bindFramebuffer;
  let main = true;
  gl.getUniformLocation = function (program, name) {
    const location = get.call(this, program, name);
    if (name === 'viewMatrix' && location) matrices.add(location);
    if (name === 'clockTime' && location) clocks.add(location);
    return location;
  };
  gl.uniform1f = function (location, value) {
    if (main && clocks.has(location)) probe.time = value;
    return scalar.call(this, location, value);
  };
  gl.bindFramebuffer = function (target, framebuffer) {
    if (target !== this.READ_FRAMEBUFFER) main = !framebuffer;
    return bind.call(this, target, framebuffer);
  };
  gl.uniformMatrix4fv = function (location, transpose, mat, ...rest) {
    if (main && matrices.has(location)) {
      const coordinate = (i) => -(mat[i] * mat[12] + mat[i + 1] * mat[13] + mat[i + 2] * mat[14]);
      probe.position = { x: coordinate(0), y: coordinate(4), z: coordinate(8), up: -mat[6] };
    }
    return upload.call(this, location, transpose, mat, ...rest);
  };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (destination, ...rest) {
    if (destination === this.context.destination) {
      probe.ctx = this.context;
      probe.meter = this.context.createAnalyser();
      connect.call(this, probe.meter);
    }
    return connect.call(this, destination, ...rest);
  };
  probe.peak = () => {
    if (!probe.meter) return 0;
    const samples = new Float32Array(probe.meter.fftSize);
    probe.meter.getFloatTimeDomainData(samples);
    return Math.max(...samples.map(Math.abs));
  };
}

async function frame(page, id) {
  const directory = process.env.SIDEREAL_SCREENSHOTS;
  if (directory) await mkdir(directory, { recursive: true });
  const image = await page.screenshot({
    path: directory ? join(directory, id + '.png') : undefined,
    style: '.coast-ui {visibility:hidden!important}',
  });
  return page.evaluate(
    async ({ bytes, id }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]));
      const canvas = document.createElement('canvas');
      canvas.width = 184;
      canvas.height = 103;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, 184, 103);
      bitmap.close();
      const region = (x, y, w, h) => {
        const data = ctx.getImageData(x, y, w, h).data;
        let sum = 0,
          squares = 0,
          warmth = 0;
        for (let i = 0; i < data.length; i += 4) {
          const luma = data[i] * 0.21 + data[i + 1] * 0.72 + data[i + 2] * 0.07;
          sum += luma;
          squares += luma * luma;
          warmth += data[i] - data[i + 2];
        }
        const mean = sum / (w * h);
        return { mean, contrast: Math.sqrt(Math.max(0, squares / (w * h) - mean ** 2)), warmth: warmth / (w * h) };
      };
      // Measure the outer masses independently. A moving centre and bright
      // spray can hide a frozen outer bank in a whole-frame comparison.
      const rail = id.startsWith('rail-');
      const movement = rail ? { west: [], east: [], near: [] } : { rim: [], arm: [], wake: [], stone: [], bank: [], crown: [] };
      if (rail || id === 'nave' || id === 'infall') {
        const data = ctx.getImageData(0, 0, 184, 103).data;
        for (let y = 13; y < 97; y++) {
          for (let x = 5; x < 180; x++) {
            const u = x - 86.85,
              v = 52.2 - y;
            const radius = Math.hypot(0.73 * u - 0.684 * v, 1.57 * (0.684 * u + 0.73 * v));
            const i = (184 * y + x) * 4;
            const value = data[i] * 0.21 + data[i + 1] * 0.72 + data[i + 2] * 0.07;
            if (rail) {
              if (x < 36 && y < 60) movement.west.push(value);
              if (x > 150 && y > 45 && y < 76) movement.east.push(value);
              if (x >= 44 && x < 144 && y >= 80) movement.near.push(value);
              continue;
            }
            if (y >= 86) continue;
            if (x >= 27 && x < 44 && y >= 50 && y < 69) movement.bank.push(value);
            if (x >= 42 && x < 57 && y >= 17 && y < 32) movement.crown.push(value);
            if (radius > 10 && radius < 16) movement.rim.push(value);
            if (radius > 18 && radius < 32) movement.arm.push(value);
            if (x >= 99 && x < 123 && y >= 53 && y < 65) movement.wake.push(value);
            if (x < 12) movement.stone.push(value);
          }
        }
      }
      return {
        movement,
        crest: region(81, 44, 5, 4),
        shoulder: region(86, 46, 6, 4),
        root: region(99, 52, 6, 17),
        tip: region(121, 52, 7, 17),
        wake: region(99, 53, 24, 12),
        stars: region(99, 16, 22, 23),
        core: region(83, 50, 5, 4),
        ember: region(86, 47, 6, 3),
        lip: region(81, 54, 7, 5),
        west: region(12, 41, 16, 43),
        east: region(139, 38, 14, 28),
        window: region(162, 22, 19, 20),
        sky: region(46, 25, 76, 45),
        floor: region(55, 95, 66, 7),
        sunlit: region(66, 94, 36, 9),
        shaded: region(119, 94, 12, 9),
      };
    },
    { bytes: image.toString('base64'), id }
  );
}

async function openHallPage(t, viewport, timeout) {
  const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  const browser = await chromium.launch({
    channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
    args: ['--enable-unsafe-swiftshader'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  page.setDefaultTimeout(timeout);
  return { page, url: `http://127.0.0.1:${server.httpServer.address().port}/` };
}

test('music starts alone, releases its graph and remembers an independent level', { timeout: 65_000 }, async t => {
  const wide = process.env.COAST_CHROME_CHANNEL || process.env.COAST_SCREENSHOTS;
  const { page, url } = await openHallPage(t, wide ? { width: 1280, height: 800 } : { width: 768, height: 480 }, 15_000);
  const fetched = [];
  try {
    await page.addInitScript(installBrowserProbes);
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (path.startsWith('/sound/')) fetched.push(path);
    });
    await page.goto(url + '?world=sidereal', { waitUntil: 'commit' });
    const shell = await openView(page, 'environment.sound');
    const music = uiControl(shell, 'settings.sound.level.music');
    assert.equal(await music.inputValue(), '50');
    await music.focus();
    await music.press('ArrowLeft');
    assert.equal(await music.inputValue(), '49');
    assert.deepEqual(fetched, []);
    await toggleSound(page, 'music', { close: false, from: false });
    await expectSoundState(page, 'environment', false);
    await expectSoundState(page, 'footsteps', false);
    await page.waitForFunction(() => window.coastProbe.sourceStarts === 1 && window.coastProbe.peak() > 0.0001);
    assert.deepEqual(fetched, ['/sound/orbit.flac']);
    await music.fill('0');
    await page.waitForFunction(() => window.coastProbe.peak() < 0.000001);
    await toggleSound(page, 'music', { close: false, from: true });
    await page.waitForFunction(() => window.coastProbe.snapshot().every(entry => entry.state === 'closed'));
    await page.reload({ waitUntil: 'commit' });
    await expectSoundState(page, 'music', false);
    assert.equal(await music.inputValue(), '0');
    assert.deepEqual(fetched, ['/sound/orbit.flac']);
  } finally { await page.close(); }
});

test('sidereal photo, locomotion, spatial audio, simulated eyes and return travel', { timeout: 260000 }, async (t) => {
  const { page, url } = await openHallPage(t, { width: 1104, height: 618 }, 45_000);
  const errors = [];
  page.on('pageerror', () => errors.push('page error'));
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push('console error');
  });
  await page.addInitScript(observe);
  await page.addInitScript(installSimulatedXR);
  await page.goto(url + '?world=sidereal');
  await page.getByLabel('星渦の大広間の探索画面').waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.hallView.position?.z > -0.02);
  const start = await page.evaluate(() => window.hallView.position);
  assert.ok(Math.hypot(start.x - 8, start.y - 1.65, start.z) < 0.04 && Math.abs(start.up - 0.3075) < 0.01);
  const day = await frame(page, 'nave');
  // The far side is hot and the nearer lip is pale. A flat black centre
  // surrounded by a uniform orange ring must not pass on motion alone.
  function checkDepth(view) {
    const { core, ember, lip, wake, stars, west, east, window, floor } = view;
    const { crest, shoulder, root, tip, sunlit, shaded } = view;
    // A continuous white rim or a uniformly thick ribbon can both move.
    // Compare separate sectors and full-height slices through the stream.
    assert.ok(crest.mean > 164 && crest.mean > shoulder.mean + 7 && shoulder.mean < 205, 'localised upper highlight');
    assert.ok(root.mean > tip.mean + 17, 'eastern arm thins into shadow');
    assert.ok(core.mean > 57 && core.contrast > 3, 'shading extends into the throat');
    assert.ok(lip.mean > core.mean + 24 && ember.mean > core.mean + 16, 'both edges frame the dark centre');
    assert.ok(ember.warmth > lip.warmth + 18, 'hot far side behind a cooler foreground');
    assert.ok(wake.mean > stars.mean + 32 && wake.contrast > 12, 'broken eastern stream below open sky');
    assert.ok(west.mean > east.mean * 1.3 && east.mean > 37 && east.contrast > 6, 'lit west and shaded colonnade');
    assert.ok(window.mean > east.mean + 15 && window.contrast > 21, 'clerestory clear of the pediment');
    assert.ok(floor.mean > 45 && floor.contrast > 17, 'broken reflections across the nave');
    assert.ok(sunlit.mean > 85 && sunlit.mean < 158 && sunlit.contrast > 31, 'shadows break up the window light');
    assert.ok(sunlit.mean > shaded.mean + 24, 'the bright panes end before the eastern aisle');
  }
  checkDepth(day);
  async function motion(start, id) {
    const clock = await page.evaluate(() => window.hallView.time);
    await page.waitForFunction((t) => window.hallView.time > t + 1.25, clock);
    const later = await frame(page, id);
    const drift = {};
    for (const [key, values] of Object.entries(start.movement)) {
      const next = later.movement[key];
      drift[key] = values.filter((v, i) => Math.abs(v - next[i]) > 16).length / values.length;
    }
    t.diagnostic(JSON.stringify(drift));
    return drift;
  }
  const drift = await motion(day, 'infall');
  assert.ok(drift.rim > 0.18 && drift.arm > 0.12 && drift.stone < 0.02, 'visible inflow against steady masonry');
  assert.ok(drift.wake > 0.12, 'the eastern stream moves beyond the bright rim');
  assert.ok(drift.bank > 0.15 && drift.crown > 0.08, 'west bank and upper curl both move');
  const display = await openView(page, 'preferences.display');
  assert.equal(await uiControl(display, 'settings.fov').inputValue(), '48');
  await closeWorkspace(page);
  await setQuality(page, 'high');
  checkDepth(await frame(page, 'nave-high'));
  await setQuality(page, 'light');
  await setTime(page, 'night');
  const night = await frame(page, 'night');
  assert.ok(night.sky.mean < day.sky.mean * 0.81);
  await setWorldLighting(page, 'off');
  await frame(page, 'unlit');
  await setWorldLighting(page, 'on');
  await toggleSound(page);
  await page.waitForFunction(() => window.hallView.peak() > 0.0001);
  await toggleSound(page);
  await page.waitForFunction(() => window.hallView.peak() < 0.00002);
  await travelTo(page, { world: 'sidereal', place: 'gallery', time: 'night' });
  await page.waitForFunction(() => Math.abs(window.hallView.position.y - 6.45) < 0.05);
  await setTime(page, 'day');
  await travelTo(page, { world: 'sidereal', place: 'rim', time: 'day' });
  await page.locator('canvas.coast-view').focus();
  await page.keyboard.down('w');
  try {
    // Leave a full 0.15 m movement step before the rail limit at -59.68.
    await page.waitForFunction(() => window.hallView.position.z < -59.5);
  } finally {
    await page.keyboard.up('w');
  }
  const atRail = await page.evaluate(() => window.hallView.position);
  assert.ok(atRail.z >= -59.681 && atRail.z < -59.5 && Math.abs(atRail.x) < 0.02, 'inside the central rail');
  const rail = await motion(await frame(page, 'rail-start'), 'rail-later');
  assert.ok(rail.west > 0.12 && rail.east > 0.08 && rail.near > 0.22, 'both flanks and foreground move at the rail');
  for (const place of ['west', 'east']) {
    await travelTo(page, { world: 'sidereal', place, time: 'day' });
    await page.waitForFunction(() => Math.abs(window.hallView.position.z + 70) < 0.15);
    await page.locator('canvas.coast-view').focus();
    await page.keyboard.press('f');
    await page.keyboard.down('w');
    try {
      await page.waitForFunction(() => window.hallView.position.z < -78);
    } finally {
      await page.keyboard.up('w');
    }
    await page.keyboard.press('f');
    await page.keyboard.down('Space');
    try {
      await page.waitForFunction(() => window.hallView.position.y > 7);
    } finally {
      await page.keyboard.up('Space');
    }
    await frame(page, place + '-flight');
  }
  await travelTo(page, { world: 'sidereal', place: 'rim', time: 'day' });
  await startXR(page);
  await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
  const eyes = await page.evaluate(() => [window.xrFixture.eyePoses[0], window.xrFixture.eyePoses[320]]);
  assert.ok(eyes.every((p) => Math.abs(p.z + 57) < 0.1 && Math.abs(p.y - 1.65) < 0.1));
  await prepareSimulatedXRMenu(page);
  await exitXR(page);
  await page.waitForFunction(() => window.xrFixture.ends === 1);
  await travelTo(page, { world: 'overlook', place: 'main-deck', time: 'day' });
  await travelTo(page, { world: 'sidereal', place: 'nave', time: 'day' });
  await page.waitForFunction(() => Math.abs(window.hallView.position.x - 8) < 0.05);
  assert.deepEqual(errors, []);
});
