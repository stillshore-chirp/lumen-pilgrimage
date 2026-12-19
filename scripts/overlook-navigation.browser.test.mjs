import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { requestXR, setTime, travelTo } from './exploration-ui-helpers.mjs';
import { installSimulatedXR } from './simulated-xr.mjs';

const artifacts = process.env.OVERLOOK_NAVIGATION_ARTIFACTS;
const viewport = { width: 960, height: 600 };
const hash = value => createHash('sha256').update(value).digest('hex');
const idle = { forward: 0, right: 0, vertical: 0, jump: false, dive: false, flight: false };
let server, browser, browserServer, origin;
async function bounded(promise, ms = 20000) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('OVERLOOK_BROWSER_DEADLINE')), ms);
  })]); } finally { clearTimeout(timer); }
}
before(async () => {
  server = await preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  browserServer = await bounded(chromium.launchServer({ channel: 'chromium', args: ['--enable-unsafe-swiftshader'] }));
  browser = await bounded(chromium.connect(browserServer.wsEndpoint()));
  if (artifacts) await mkdir(artifacts, { recursive: true });
});
after(async () => {
  try { await bounded(browser?.close(), 10000); }
  finally {
    try { await bounded(browserServer?.close(), 10000); }
    catch { browserServer?.process()?.kill(); }
    finally { await server?.close(); }
  }
});

function observeMainDraws() {
  const probe = { draws: 0, camera: null };
  window.overlookDrawProbe = probe;
  const locations = new WeakSet(), gl = WebGL2RenderingContext.prototype;
  const locate = gl.getUniformLocation, vector = gl.uniform3f, bind = gl.bindFramebuffer;
  const elements = gl.drawElements, arrays = gl.drawArrays;
  let target = null;
  gl.bindFramebuffer = function (kind, value) { if (kind === this.FRAMEBUFFER || kind === this.DRAW_FRAMEBUFFER) target = value; return bind.call(this, kind, value); };
  gl.getUniformLocation = function (program, name) { const location = locate.call(this, program, name); if (location && name === 'cameraPosition') locations.add(location); return location; };
  gl.uniform3f = function (location, x, y, z) { if (!target && locations.has(location)) probe.camera = [x, y, z]; return vector.call(this, location, x, y, z); };
  gl.drawElements = function (...args) { if (!target) probe.draws++; return elements.apply(this, args); };
  gl.drawArrays = function (...args) { if (!target) probe.draws++; return arrays.apply(this, args); };
}
async function fixture(name, xr = false) {
  const page = await browser.newPage({ viewport }); page.setDefaultTimeout(20000);
  const evidence = { name, browser: browser.version(), viewport, condition: 'Built app; reference observation only; fixed 50ms simulated Controls input with intermediate draws', bundles: [], states: [], errors: [] };
  page.on('pageerror', () => evidence.errors.push('PAGE_ERROR'));
  await page.addInitScript(observeMainDraws);
  if (xr) await page.addInitScript(installSimulatedXR, { eyeWidth: 320, eyeHeight: 320 });
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text();
    const marker = 'this.world.prepareRender?.(';
    assert.equal(source.split(marker).length - 1, 1, 'One existing pre-render boundary for reference observation');
    const body = source.replace(marker, 'window.overlookProbe={controls:this.controls,camera:this.camera,scene:this.world.scene,xr:this.xr},' + marker);
    evidence.bundles.push({ path: new URL(route.request().url()).pathname, originalSha256: hash(source), observationSha256: hash(body) });
    await route.fulfill({ response, body });
  });
  const evaluate = (fn, value) => bounded(page.evaluate(fn, value));
  const draw = () => evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  async function record(label, screenshot = false) {
    await draw();
    const state = await evaluate(label => {
      const { controls, camera } = window.overlookProbe, p = camera.position, nav = controls.navigation;
      return { label, position: p.toArray(), eyeHeight: controls.eyeHeight, grounded: controls.isGrounded,
        movement: controls.currentMovement, ground: nav.groundHeight(p.x, p.z) ?? null,
        support: nav.supportAt?.(p.x, p.z, p.y - controls.eyeHeight + .025) ?? null,
        url: location.search, draw: { ...window.overlookDrawProbe } };
    }, label);
    evidence.states.push(state);
    assert.ok(state.position.every(Number.isFinite));
    assert.ok(state.draw.draws > 0, 'The actual application rendered');
    if (artifacts && screenshot) await bounded(page.screenshot({ path: join(artifacts, `${name}-${label}.png`) }));
    return state;
  }
  async function ready() { await page.waitForFunction(() => window.overlookProbe?.controls && window.overlookDrawProbe.draws > 0); }
  async function setup(x, y, z, flying = false) {
    await evaluate(({ x, y, z, flying }) => {
      const { controls, camera, xr } = window.overlookProbe;
      controls.relocate({ x, z, yaw: 0, pitch: -.2, floorY: y - 1.65 });
      controls.setDesktopInputEnabled(false); camera.position.set(x, y, z);
      if (flying) controls.toggleFlight();
      if (xr.menuOpen) xr.closeMenu();
    }, { x, y, z, flying });
  }
  async function moveTo(x, z, y) {
    return evaluate(async ({ x, z, y }) => {
      const { controls, camera } = window.overlookProbe;
      controls.setDesktopInputEnabled(false);
      const offset = camera.position.clone().set(0, 0, 0), trace = [];
      for (let i = 0; i < 3000; ++i) {
        const dx = x - camera.position.x, dz = z - camera.position.z, dy = y === undefined ? 0 : y - camera.position.y;
        const distance = Math.hypot(dx, dy, dz);
        if (distance < .08) return { position: camera.position.toArray(), trace };
        const speed = controls.currentMovement === 'flight' ? 6 : 2.7, scale = Math.min(1, distance / (speed * .05));
        const before = camera.position.clone();
        controls.updateXR(.05, { forward: -dz / distance * scale, right: dx / distance * scale, vertical: dy / distance * scale,
          jump: false, dive: false, flight: false }, { yaw: 0, headOffset: offset });
        if (i % 20 === 0) { trace.push(camera.position.toArray()); await new Promise(requestAnimationFrame); }
        if (camera.position.distanceTo(before) < 1e-7) throw new Error('OVERLOOK_ROUTE_BLOCKED');
      }
      throw new Error('OVERLOOK_ROUTE_EXCEEDED_STEP_BUDGET');
    }, { x, z, y });
  }
  async function save() {
    if (artifacts) await writeFile(join(artifacts, `${name}.json`), JSON.stringify(evidence, null, 2) + '\n');
  }
  return { page, evidence, evaluate, draw, ready, setup, record, moveTo, save };
}

function renderedTerrainHeight() {
  const { scene, camera } = window.overlookProbe, x = camera.position.x, z = camera.position.z;
  let height = -Infinity, triangles = 0;
  const a = camera.position.clone(), b = a.clone(), c = a.clone();
  for (const name of ['Measured basin terrain and street beds', 'Road excavation, formation, and supported retaining sides']) {
    scene.getObjectByName(name)?.traverse(mesh => {
      if (!mesh.isMesh) return;
      const geometry = mesh.geometry, position = geometry.getAttribute('position'), index = geometry.index;
      const box = geometry.boundingBox?.clone().applyMatrix4(mesh.matrixWorld);
      if (box && (x < box.min.x || x > box.max.x || z < box.min.z || z > box.max.z)) return;
      const start = geometry.drawRange.start, end = Math.min(index?.count ?? position.count, start + geometry.drawRange.count);
      for (let i = start; i < end; i += 3) {
        a.fromBufferAttribute(position, index ? index.getX(i) : i).applyMatrix4(mesh.matrixWorld);
        b.fromBufferAttribute(position, index ? index.getX(i + 1) : i + 1).applyMatrix4(mesh.matrixWorld);
        c.fromBufferAttribute(position, index ? index.getX(i + 2) : i + 2).applyMatrix4(mesh.matrixWorld);
        const normalY = (b.z - a.z) * (c.x - a.x) - (b.x - a.x) * (c.z - a.z);
        if (normalY <= 1e-10) continue;
        const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        const u = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
        const v = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
        if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
        const y = u * a.y + v * b.y + (1 - u - v) * c.y;
        if (y <= camera.position.y) { height = Math.max(height, y); triangles++; }
      }
    });
  }
  return { height, triangles };
}

test('overlook open exploration preserves arrivals stairs terrain support and round trips', { timeout: 180000 }, async t => {
  const f = await fixture('overlook-exploration'), { page } = f;
  try {
    await page.goto(`${origin}/?world=overlook&place=main-deck&time=night`, { waitUntil: 'commit' }); await f.ready();
    for (const time of ['night', 'day']) {
      await setTime(page, time);
      for (const [place, label, x, z, y] of [['main-deck', '中央展望デッキ', -7, -20.9, 347.65], ['west-terrace', '西テラス', -29, -21.2, 347.65],
        ['upper-deck', '2階展望デッキ', 17.4, 13.35, 354.85], ['east-terrace', '東テラス', 29, -21.2, 347.65]]) {
        await travelTo(page, { world: 'overlook', place, time, destinationLabel: label });
        const state = await f.record(`${place}-${time}`, place === 'main-deck' || place === 'upper-deck');
        assert.ok(Math.hypot(state.position[0] - x, state.position[2] - z) < .01 && Math.abs(state.position[1] - y) < .01);
        assert.equal(state.grounded, true); assert.equal(state.movement, 'walk');
      }
    }
    await f.moveTo(25.85, -4); await f.moveTo(25.85, 4.2);
    const middle = await f.record('stair-middle'); assert.ok(Math.abs(middle.position[1] - 351.25) < .05);
    await f.moveTo(25.85, 13.5); await f.moveTo(21, 13.5);
    const upper = await f.record('stair-upper', true); assert.ok(Math.abs(upper.position[1] - 354.85) < .02);
    await f.moveTo(25.85, 13.5); await f.moveTo(25.85, -4);
    const lower = await f.record('stair-lower'); assert.ok(Math.abs(lower.position[1] - 347.65) < .02);
    await f.evaluate(() => window.overlookProbe.controls.toggleFlight());
    await f.moveTo(29, -20, 355); await f.moveTo(50, -50, 355);
    await f.record('old-boundary-crossed', true);
    await f.moveTo(50, -50, 460); const high = await f.record('above-old-ceiling'); assert.ok(high.position[1] > 451);
    for (const [x, z] of [[50, -50], [0, -200]]) {
      const ground = await f.evaluate(([x, z]) => window.overlookProbe.controls.navigation.groundHeight(x, z), [x, z]);
      await f.moveTo(x, z, 460); await f.moveTo(x, z, ground + .35);
      await f.evaluate(() => window.overlookProbe.controls.toggleFlight());
      await f.draw(); const landed = await f.record(`terrain-${x}-${z}`, true), mesh = await f.evaluate(renderedTerrainHeight);
      f.evidence.states.at(-1).actualTriangle = mesh;
      assert.ok(mesh.triangles > 0 && Math.abs(landed.position[1] - landed.eyeHeight - mesh.height) < .002);
      assert.equal(landed.grounded, true);
      await f.moveTo(x + 2, z); const walked = await f.record(`terrain-walk-${x}-${z}`);
      assert.ok(walked.position[0] - landed.position[0] > 1.8 && walked.grounded);
      await setTime(page, 'night'); await f.record(`terrain-night-${x}-${z}`, true); await setTime(page, 'day');
      await f.evaluate(() => window.overlookProbe.controls.toggleFlight());
    }
    await travelTo(page, { world: 'coast', place: 'inlet', time: 'day', destinationLabel: '入り江の浜' }); await f.ready();
    const coast = await f.record('coast-return'); assert.ok(Math.hypot(coast.position[0] + 12, coast.position[2] - 79) < .01);
    await setTime(page, 'night');
    await travelTo(page, { world: 'overlook', place: 'main-deck', time: 'night', destinationLabel: '中央展望デッキ' }); await f.ready();
    const returned = await f.record('overlook-return'); assert.ok(Math.abs(returned.position[1] - 347.65) < .01);
    assert.deepEqual(f.evidence.errors, []); t.diagnostic('8 arrivals; stair up/down; old bounds/ceiling crossed; 2 rendered-triangle landings and walks; coast round trip');
  } finally { await f.save(); await page.close(); }
});

test('overlook simulated XR head meets the real rail and can retreat while tracking remains free', { timeout: 90000 }, async t => {
  const f = await fixture('overlook-xr-rail', true), { page } = f;
  try {
    await page.goto(`${origin}/?world=overlook&place=east-terrace&time=day`, { waitUntil: 'commit' }); await f.ready();
    await f.setup(34, 347.65, 0, true);
    await requestXR(page);
    await page.waitForFunction(() => window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
    await f.evaluate(() => window.overlookProbe.xr.closeMenu());
    const eyesBefore = await f.evaluate(() => structuredClone(window.xrFixture.eyePoses));
    await f.evaluate(() => window.xrFixture.mutate({ head: { x: .9, y: .6 }, frames: 3 }));
    const tracked = await f.evaluate(() => ({ eyes: structuredClone(window.xrFixture.eyePoses), head: { ...window.xrFixture.head } }));
    const centre = eyes => [(eyes[0].x + eyes[320].x) / 2, (eyes[0].y + eyes[320].y) / 2, (eyes[0].z + eyes[320].z) / 2];
    const before = centre(eyesBefore), after = centre(tracked.eyes);
    assert.ok(Math.abs(after[0] - before[0] - .9) < .003 && Math.abs(after[1] - before[1] + 1.05) < .003, 'Tracked head remains one-to-one even during overlap');
    const blocked = await f.evaluate(({ idle }) => {
      const { controls, camera } = window.overlookProbe, start = camera.position.toArray();
      const offset = camera.position.clone().set(.9, -1.05, 0);
      for (let i = 0; i < 10; ++i) controls.updateXR(.05, { ...idle, right: 1 }, { yaw: 0, headOffset: offset });
      const stopped = camera.position.toArray();
      const actualHeadBlocked = controls.navigation.blocksHead(camera.position.x + offset.x,
        camera.position.y + offset.y, camera.position.z, .25);
      for (let i = 0; i < 4; ++i) controls.updateXR(.05, { ...idle, right: -1 }, { yaw: 0, headOffset: offset });
      return { start, stopped, actualHeadBlocked, retreated: camera.position.toArray() };
    }, { idle });
    f.evidence.xr = { tracked, before, after, blocked };
    assert.equal(blocked.actualHeadBlocked, true, 'The supplied head overlaps actual finite rail geometry');
    assert.ok(Math.abs(blocked.stopped[0] - blocked.start[0]) < .001, 'Approach into the actual rail is stopped');
    assert.ok(blocked.retreated[0] < blocked.stopped[0] - .8, 'Retreat out of tracked-head overlap remains possible');
    await f.draw(); await f.record('retreated');
    assert.ok(await f.evaluate(() => window.xrFixture.xrDraws > 0));
    await f.evaluate(() => window.xrFixture.session.end());
    assert.deepEqual(f.evidence.errors, []); t.diagnostic('Actual simulated XR eyes; one-to-one head offset; rail approach blocked and retreat permitted');
  } finally { await f.save(); await page.close(); }
});
