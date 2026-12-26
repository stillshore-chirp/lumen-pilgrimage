import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, setQuality, travelTo, uiControl } from './exploration-ui-helpers.mjs';

let server, browser, origin;
const required = process.env.WEBGPU_REQUIRED === '1';
before(async () => {
  server = await preview({ logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browser = await chromium.launch({
    headless: true,
    args: [
      '--enable-gpu',
      '--mute-audio',
      ...(process.platform === 'darwin' ? ['--use-angle=metal'] : ['--enable-unsafe-swiftshader']),
    ],
  });
});
after(async () => {
  try {
    await browser?.close();
  } finally {
    await server?.close();
  }
});

async function explore(t, mode, world = 'coast', time = 'day') {
  const page = await browser.newPage({ viewport: { width: 800, height: 450 } });
  t.after(() => page.close());
  page.setDefaultTimeout(60_000);
  const errors = [];
  page.on('pageerror', () => errors.push('exception'));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push('console');
  });
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(installSimulatedXR, { sources: [] });
  await page.addInitScript((mode) => {
    window.attempts = 0;
    window.submissions = { gl: 0, gpu: 0, indexed: 0 };
    for (const method of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
      const original = WebGL2RenderingContext.prototype[method];
      WebGL2RenderingContext.prototype[method] = function (...args) {
        window.submissions.gl++;
        return original.apply(this, args);
      };
    }
    if (window.GPURenderPassEncoder) {
      const pipeline = GPUDevice.prototype.createRenderPipeline;
      window.lightPreservesDepth = false;
      GPUDevice.prototype.createRenderPipeline = function (descriptor) {
        const blend = descriptor.fragment?.targets[0]?.blend;
        if (blend?.color.srcFactor === 'src-alpha' && blend.color.dstFactor === 'one' &&
            blend.alpha.srcFactor === 'zero' && blend.alpha.dstFactor === 'one') {
          window.lightPreservesDepth = true;
        }
        return pipeline.call(this, descriptor);
      };
      for (const method of ['draw', 'drawIndexed']) {
        const original = GPURenderPassEncoder.prototype[method];
        GPURenderPassEncoder.prototype[method] = function (...args) {
          window.submissions.gpu++;
          if (method === 'drawIndexed') window.submissions.indexed++;
          return original.apply(this, args);
        };
      }
    }
    if (mode === 'missing') Object.defineProperty(navigator, 'gpu', { value: undefined });
    if (mode === 'failed' || mode === 'override')
      Object.defineProperty(navigator, 'gpu', {
        value: {
          requestAdapter: async () => {
            window.attempts++;
            throw new Error('unavailable');
          },
        },
      });
  }, mode);
  // Observe the actual production instance without exposing a test API in the application.
  await page.route('**/assets/CoastApp-*.js', async (route) => {
    const response = await route.fetch(),
      source = await response.text(),
      marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length, 2);
    await route.fulfill({ response, body: source.replace(marker, 'window.exploring=this,' + marker) });
  });
  await page.goto(`${origin}/?world=${world}&time=${time}${mode === 'override' ? '&renderer=webgl' : ''}`);
  await page.waitForFunction(() => window.exploring?.renderer.info.render.frame > 3);
  return page;
}

for (const mode of ['missing', 'failed', 'override']) {
  test(`WebGL stays interactive with ${mode} WebGPU`, { timeout: 120_000 }, async (t) => {
    const page = await explore(t, mode);
    assert.equal(await page.evaluate(() => window.attempts), mode === 'failed' ? 1 : 0);
    assert.equal(await page.locator('.coast-output').count(), 0);
    await setQuality(page, 'high');
    assert.equal(await page.locator('.coast-view').evaluate((c) => c.width), 800);
  });
}

test(
  'WebGPU resolves real pixels, suspends for XR and retains the scene on fallback',
  { timeout: 240_000 },
  async (t) => {
    const page = await explore(t, 'auto');
    if (
      !(await page.evaluate(async () => {
        const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
        return adapter && !adapter.info?.isFallbackAdapter;
      }))
    ) {
      assert.equal(required, false, 'A hardware WebGPU adapter is required');
      return t.skip('No hardware WebGPU adapter');
    }
    await page.waitForSelector('.coast-output');
    const pixels = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const source = document.querySelector('.coast-view'),
            output = document.querySelector('.coast-output');
          window.originalSurface = source;
          window.device = window.exploring.presentation.device;
          const sample = (canvas) => {
            const copy = document.createElement('canvas');
            copy.width = 80;
            copy.height = 45;
            const ctx = copy.getContext('2d');
            ctx.drawImage(canvas, 0, 0, 80, 45);
            return ctx.getImageData(0, 0, 80, 45).data;
          };
          const presentation = window.exploring.presentation,
            present = presentation.present;
          presentation.present = function (...args) {
            presentation.present = present;
            const before = { ...window.submissions };
            present.apply(this, args);
            const { gl, gpu, indexed } = window.submissions;
            const b = sample(output);
            const rgb = b.filter((_, i) => i % 4 !== 3);
            resolve({
              range: Math.max(...rgb) - Math.min(...rgb),
              gl: gl - before.gl,
              gpu: gpu - before.gpu,
              indexed: indexed - before.indexed,
              size: [source.width, output.width],
              hit: document.elementFromPoint(300, 200) === source,
            });
          };
        }),
    );
    assert.deepEqual(pixels.size, [640, 800]);
    assert.ok(
      pixels.hit && pixels.range > 100 && pixels.gl === 0 && pixels.indexed > 10 && pixels.gpu > 50,
      JSON.stringify(pixels),
    );
    t.diagnostic(JSON.stringify(pixels));
    await page.setViewportSize({ width: 900, height: 540 });
    await setQuality(page, 'high');
    await page.waitForFunction(
      () => document.querySelector('.coast-output')?.width === 900 && window.originalSurface.width === 900,
    );
    const pose = () =>
      page.evaluate(() => {
        const { camera, time, quality } = window.exploring;
        return { x: camera.position.x, z: camera.position.z, yaw: camera.rotation.y, time, quality };
      });
    // Count one submitted desktop frame, not hundreds of indexed draws at the same height.
    const standing = await page.evaluate(() => {
      const app = window.exploring;
      const presentation = app.presentation, present = presentation.present;
      const samples = window.postureSamples = { inputs: [], frames: [] };
      const onKey = event => {
        if (event.code === 'KeyC') samples.inputs.push(performance.now());
      };
      window.addEventListener('keydown', onKey, true);
      presentation.present = function (...args) {
        const before = window.submissions.indexed;
        present.apply(this, args);
        if (window.submissions.indexed > before && document.querySelector('.coast-output')) {
          samples.frames.push({ at: app.lastFrame, end: performance.now(), y: app.desktopCamera.position.y,
            input: samples.inputs.length });
        }
      };
      window.restoreDraw = () => {
        presentation.present = present;
        window.removeEventListener('keydown', onKey, true);
      };
      return app.desktopCamera.position.y;
    });
    const endpoint = y => page.waitForFunction(
      target => Math.abs(window.postureSamples.frames.at(-1)?.y - target) < 0.001, y);
    await page.keyboard.press('c');
    await endpoint(standing - 0.5);
    await page.keyboard.press('c');
    await endpoint(standing);
    const { inputs, frames } = await page.evaluate(() => {
      window.restoreDraw();
      return window.postureSamples;
    });
    assert.equal(inputs.length, 2);
    for (const [index, input] of inputs.entries()) {
      const path = frames.filter(row => row.input === index + 1);
      const direction = index === 0 ? -1 : 1;
      const evidence = path.slice(0, 24).map(row => [row.at - input, row.end - input, row.y].map(v => +v.toFixed(4)));
      t.diagnostic(`FRAME ${JSON.stringify(evidence)}`);
      assert.ok(path.some(({ y }) => y > standing - 0.48 && y < standing - 0.02),
        'Each direction presents a distinct intermediate height');
      assert.ok(path.every((row, i) => row.y >= standing - 0.501 && row.y <= standing + 0.001 &&
        (!i || (row.at > path[i - 1].at && direction * (row.y - path[i - 1].y) >= -0.0001))),
        'Indexed WebGPU frames move monotonically without overshoot');
    }
    const start = await pose();
    await page.keyboard.down('w');
    await page.waitForFunction(
      ({ x, z }) => Math.hypot(window.exploring.camera.position.x - x, window.exploring.camera.position.z - z) > 0.1,
      start,
    );
    await page.keyboard.up('w');
    for (let i = 1; i <= 2; i++) {
      const shell = await openView(page, 'preferences.xr');
      const previous = await pose();
      const calls = await page.evaluate(() => window.submissions);
      await uiControl(shell, 'xr.session.entry').click();
      await page.waitForFunction(
        (i) =>
          window.xrFixture.requests === i &&
          window.exploring.renderer.xr.isPresenting &&
          window.exploring.xr.previouslyTracked,
        i,
      );
      assert.equal(await page.locator('.coast-output').count(), 0);
      assert.equal(await page.evaluate(() => window.exploring.presentation.frame === undefined), true);
      const xr = await page.evaluate(() => window.submissions);
      assert.ok(xr.gl > calls.gl);
      await page.evaluate(() => window.xrFixture.mutate({ head: { yaw: 0.22 }, frames: 4 }));
      assert.equal(await page.evaluate(() => window.submissions.gpu), xr.gpu);
      const yaw = await page.evaluate(() => window.exploring.xr.pose.rotation.clone().reorder('YXZ').y);
      await page.evaluate(() => window.xrFixture.session.end());
      await page.waitForSelector('.coast-output');
      assert.equal(await page.evaluate(() => window.exploring.xr.menu.elements.some((mesh) => mesh.visible)), false);
      const next = await pose();
      assert.ok(Math.hypot(next.x - previous.x, next.z - previous.z) < 0.01);
      assert.ok(Math.cos(next.yaw - yaw) > 0.999999);
      assert.equal(next.time, previous.time);
      assert.equal(next.quality, previous.quality);
    }
    await travelTo(page, { world: 'overlook', place: 'main-deck', time: 'day' });
    await page.waitForFunction(() => window.exploring.worldId === 'overlook');
    assert.equal(
      await page.evaluate(
        () =>
          window.exploring.presentation.device === window.device &&
          document.querySelector('.coast-view') === window.originalSurface,
      ),
      true,
    );
    await page.waitForSelector('.coast-output');
    assert.equal(await page.locator('.coast-output').count(), 1);
    await page.evaluate(() => window.device.destroy());
    await page.waitForSelector('.coast-output', { state: 'detached' });
    await setQuality(page, 'light');
    assert.equal(await page.evaluate(() => window.originalSurface.width), 720);
  },
);

// Run the full matrix explicitly on machines with a hardware adapter. Each
// variant must settle on WebGPU, including the indexed 3D draw calls.
if (process.env.WEBGPU_WORLDS === '1') {
  for (const world of ['coast', 'sidereal', 'kasumi', 'residence', 'lake', 'cinema', 'atrium', 'overlook']) {
    for (const time of ['day', 'night']) {
      test(`WebGPU geometry in ${world} at ${time}`, { timeout: 150_000 }, async (t) => {
        const page = await explore(t, 'auto', world, time);
        if (time === 'night') await setQuality(page, 'high');
        await page.waitForSelector('.coast-output');
        const sample = await page.evaluate(async () => {
          const step = () => new Promise(requestAnimationFrame);
          for (let i = 0; i < 20; i++) await step();
          const before = { ...window.submissions };
          const intervals = [];
          let last = await step();
          for (let i = 0; i < 60; i++) {
            const current = await step();
            intervals.push(current - last);
            last = current;
          }
          intervals.sort((a, b) => a - b);
          const { gl, gpu, indexed } = window.submissions;
          const { worldId, quality } = window.exploring;
          return {
            worldId,
            quality,
            gl: gl - before.gl,
            gpu: gpu - before.gpu,
            indexed: indexed - before.indexed,
            medianMs: intervals[30].toFixed(1),
            p95Ms: intervals[56].toFixed(1),
            output: !!document.querySelector('.coast-output'),
            lightPreservesDepth: window.lightPreservesDepth,
          };
        });
        t.diagnostic(JSON.stringify(sample));
        assert.equal(sample.worldId, world);
        if (time === 'night') assert.equal(sample.quality, 'high');
        if (world === 'kasumi') assert.equal(sample.lightPreservesDepth, true);
        assert.ok(sample.output && sample.gpu > 60 && sample.indexed > 60 && sample.gl === 0);
        // A quarter turn can expose new programs, including transmission glass
        // outside the arrival view. Wait for preparation and verify each handoff.
        if (time === 'night') {
          for (let turn = 1; turn < 4; turn++) {
            const before = await page.evaluate(async () => {
              window.exploring.camera.rotation.y += Math.PI / 2;
              for (let i = 0; i < 4; i++) await new Promise(requestAnimationFrame);
              return window.submissions.indexed;
            });
            await page.waitForFunction((previous) =>
              window.exploring.presentation.disposed ||
              (document.querySelector('.coast-output') && window.submissions.indexed > previous), before);
            assert.equal(await page.locator('.coast-output').count(), 1, `${world} at turn ${turn}`);
          }
        }
      });
    }
  }
}
