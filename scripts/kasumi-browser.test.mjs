import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import {
  closeWorkspace,
  exitXR,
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
  const probe = (window.townView = {});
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
    if (name === 'time' && location) clocks.add(location);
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
  const directory = process.env.KASUMI_SCREENSHOTS;
  if (directory) await mkdir(directory, { recursive: true });
  const image = await page.screenshot({
    path: directory ? join(directory, id + '.png') : undefined,
    style: '.coast-ui {visibility:hidden!important}',
  });
  return page.evaluate(
    async ({ bytes }) => {
      const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0))]));
      const canvas = document.createElement('canvas');
      canvas.width = 184;
      canvas.height = 103;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, 184, 103);
      bitmap.close();
      const mean = (x, y, w, h) => {
        const data = ctx.getImageData(x, y, w, h).data;
        let sum = 0;
        for (let i = 0; i < data.length; i += 4) sum += data[i] * 0.21 + data[i + 1] * 0.72 + data[i + 2] * 0.07;
        return sum / (w * h);
      };

      const pixels = ctx.getImageData(0, 0, 184, 103).data;
      const patch = (x, y, w, h) => {
        const values = [];
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) values.push(pixels[(184 * j + i) * 4]);
        return values;
      };
      return {
        water: patch(56, 87, 54, 14),
        gate: patch(85, 33, 15, 6),
        lamp: mean(158, 54, 23, 20),
        sky: mean(87, 6, 13, 14),
        path: mean(67, 71, 51, 25),
      };
    },
    { bytes: image.toString('base64') },
  );
}

test(
  'Kasumi lanterns, moving water, passage through the tea house and uphill XR travel',
  { timeout: 320000 },
  async (t) => {
    const server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
    t.after(() => server.close());
    const browser = await chromium.launch({
      channel: process.env.COAST_CHROME_CHANNEL || 'chromium',
      args: ['--enable-unsafe-swiftshader'],
    });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1104, height: 618 } });
    page.setDefaultTimeout(45000);
    const errors = [];
    page.on('pageerror', () => errors.push('page error'));
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push('console error');
    });
    await page.addInitScript(observe);
    await page.addInitScript(installSimulatedXR);
    await page.goto('http://127.0.0.1:' + server.httpServer.address().port + '/?world=kasumi');
    await page.getByLabel('水都・霞ノ宮の探索画面').waitFor({ state: 'attached' });
    await page.waitForFunction(() => window.townView.position?.z > -0.02);
    const start = await page.evaluate(() => window.townView.position);

    assert.ok(Math.hypot(start.x, start.y - 3.95, start.z) < 0.044 && Math.abs(start.up - 0.075) < 0.008);
    const day = await frame(page, 'wharf');
    const clock = await page.evaluate(() => window.townView.time);
    await page.waitForFunction((t) => window.townView.time > t + 1.4, clock);
    const next = await frame(page, 'current');
    const movement = (k) => day[k].filter((x, i) => Math.abs(x - next[k][i]) > 14).length / day[k].length;
    t.diagnostic(JSON.stringify({ water: movement('water'), gate: movement('gate') }));
    assert.ok(movement('water') > 0.14 && movement('gate') < 0.095);
    const display = await openView(page, 'preferences.display');
    assert.equal(await uiControl(display, 'settings.fov').inputValue(), '40');
    await closeWorkspace(page);
    await setQuality(page, 'high');
    const high = await frame(page, 'high');
    assert.ok(high.lamp > 51 && high.path > 20);
    await setQuality(page, 'light');
    await setTime(page, 'night');
    const night = await frame(page, 'night');
    assert.ok(night.sky < day.sky * 0.78);
    await setWorldLighting(page, 'off');
    const dark = await frame(page, 'off');
    assert.ok(night.lamp > dark.lamp + 16);
    await setWorldLighting(page, 'on');
    await toggleSound(page);
    await page.waitForFunction(() => window.townView.peak() > 0.0001);
    await toggleSound(page);
    await page.waitForFunction(() => window.townView.peak() < 0.00002);
    await travelTo(page, { world: 'kasumi', place: 'tea', time: 'night' });
    await page.waitForFunction(() => Math.abs(window.townView.position.x - 8) < 0.06);
    await setTime(page, 'day');
    async function walkUntil(condition) {
      await page.locator('canvas.coast-view').focus();
      await page.keyboard.down('w');
      try {
        await page.waitForFunction(condition);
      } finally {
        await page.keyboard.up('w');
      }
    }
    await walkUntil(() => window.townView.position.x > 14);
    assert.ok((await frame(page, 'tea')).path > 13);
    await walkUntil(() => window.townView.position.x > 22);
    await travelTo(page, { world: 'kasumi', place: 'arc', time: 'day' });
    await page.waitForFunction(() => Math.abs(window.townView.position.y - 7.95) < 0.05);
    await travelTo(page, { world: 'kasumi', place: 'gate', time: 'day' });
    await walkUntil(() => window.townView.position.z < -197);
    assert.ok(Math.abs((await page.evaluate(() => window.townView.position.y)) - 21.95) < 0.065);
    await frame(page, 'gate');
    await travelTo(page, { world: 'kasumi', place: 'prayer', time: 'day' });
    await startXR(page);
    await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
    const eyes = await page.evaluate(() => [window.xrFixture.eyePoses[0], window.xrFixture.eyePoses[320]]);
    assert.ok(eyes.every((p) => Math.abs(p.z + 229) < 0.1 && Math.abs(p.y - 21.95) < 0.1));
    await prepareSimulatedXRMenu(page);
    await exitXR(page);
    await page.waitForFunction(() => window.xrFixture.ends === 1);
    await travelTo(page, { world: 'overlook', place: 'main-deck', time: 'day' });
    await travelTo(page, { world: 'kasumi', place: 'wharf', time: 'day' });
    await page.waitForFunction(() => Math.abs(window.townView.position.x) < 0.05);
    assert.deepEqual(errors, []);
  },
);
