import './immersive-test-loader.mjs';
import { backWorkspace, closeWorkspace, currentView, expectSoundState, openRemoteDevice, openPurpose, openView, requireView, selectNativeChoiceByKeyboard, setQuality, setTime, setWorldLighting, startXR, toggleSound, travelTo, uiControl, workspace } from './exploration-ui-helpers.mjs';
import assert from 'node:assert/strict';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import childProcess from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { registry as playwrightRegistry } from 'playwright-core/lib/coreBundle';
import { basename, dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { chromium } from './isolated-chromium.mjs';
import { preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { RESIDENCE_ROOMS } from '../src/coast/world/residence/residencePlan.ts';

const { residenceFloorHeight } = await import('../src/coast/world/residence/residenceFloorPlan.ts');

const screenshots = process.env.RESIDENCE_SCREENSHOTS;
const viewport = screenshots ? { width: 1280, height: 800 } : { width: 960, height: 600 };
const timeout = 90_000;
const residenceHeading = '都心の70階住戸';
let server;
let browser;
let browserServer;
let ownedBrowserProcess;
const ownedLaunchChildren = [];
let origin;
let nativeStartedAt;
let launchEvidence;
const pageEvidence = new WeakMap();
const buildManifest = process.env.RESIDENCE_BUILD_MANIFEST
  ? JSON.parse(await readFile(process.env.RESIDENCE_BUILD_MANIFEST, 'utf8')) : null;
const sha256 = value => createHash('sha256').update(value).digest('hex');
async function withDeadline(promise, milliseconds) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Residence browser operation exceeded its deadline')), milliseconds);
    })]);
  } finally { clearTimeout(timer); }
}
function waitForOwnedExit(child, milliseconds) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    const exited = () => { clearTimeout(timer); resolve(true); };
    const timer = setTimeout(() => { child.off('exit', exited); resolve(false); }, milliseconds);
    child.once('exit', exited);
  });
}


// Wrap declared Playwright API roles, independent of bundled/minified constructor names.
function createApiGuard(bounded) {
  const proxies = new WeakMap();
  const protectedApiObjects = new WeakMap();
  const locatorMethods = new Set(['locator', 'getByRole', 'getByLabel', 'getByText', 'getByPlaceholder', 'getByTestId', 'getByTitle', 'getByAltText']);
  const returns = {
    Browser: { newContext: 'BrowserContext', newPage: 'Page', newBrowserCDPSession: 'CDPSession' },
    BrowserContext: { newPage: 'Page', browser: 'Browser' },
    Page: { context: 'BrowserContext', mainFrame: 'Frame', frame: 'Frame', waitForFunction: 'JSHandle' },
    Frame: { page: 'Page', waitForFunction: 'JSHandle' },
    Locator: { first: 'Locator', last: 'Locator', nth: 'Locator', filter: 'Locator', and: 'Locator', or: 'Locator' },
    Route: { fetch: 'APIResponse', request: 'Request' },
    Response: { request: 'Request', frame: 'Frame' },
    Request: { frame: 'Frame' },
    JSHandle: { asElement: 'ElementHandle', getProperty: 'JSHandle' },
  };
  function protect(value, role) {
    if (!value || typeof value !== 'object' || !role) return value;
    if (proxies.has(value)) return proxies.get(value);
    const proxy = new Proxy(value, { get(target, name) {
      const member = Reflect.get(target, name, target);
      if (typeof member !== 'function') {
        const propertyRole = role === 'Page' ? { keyboard: 'Keyboard', mouse: 'Mouse', touchscreen: 'Touchscreen' }[name] : null;
        return protect(member, propertyRole);
      }
      return (...args) => {
        const resultRole = locatorMethods.has(String(name)) && ['Page', 'Frame', 'Locator'].includes(role)
          ? 'Locator' : returns[role]?.[name];
        const convert = result => name === 'all' && role === 'Locator' && Array.isArray(result)
          ? result.map(item => protect(item, 'Locator')) : protect(result, resultRole);
        const result = member.apply(target, args);
        if (result && typeof result.then === 'function') {
          const isWait = ['waitFor', 'waitForFunction', 'waitForURL', 'waitForLoadState'].includes(String(name));
          const limit = name === 'close' ? 5000 : isWait ? 140000 : name === 'evaluate' ? 15000 : 20000;
          return bounded(`${role}.${String(name)}`, () => result, limit).then(convert);
        }
        return convert(result);
      };
    } });
    proxies.set(value, proxy);
    protectedApiObjects.set(proxy, role);
    return proxy;
  }
  return { protect, protectedApiObjects };
}

const { protect: protectApi, protectedApiObjects } = createApiGuard((label, operation, milliseconds) =>
  withDeadline(Promise.resolve().then(operation), milliseconds));

const spatialCaseNames = new Set([
  'the residence menu opens individual controls and keeps remote and wall controls in sync',
  'the residence remote directory keeps its bounds when changing equipment categories',
  'the residence plan selects real rooms and keeps the individual device location visible',
]);

before(async () => {
  const channel = process.env.COAST_CHROME_CHANNEL || 'chromium';
  const registered = playwrightRegistry.registry.findExecutable(channel);
  assert.ok(registered, 'The requested Playwright Chromium channel must resolve before loading the product');
  const executablePath = await realpath(registered.executablePathOrDie('javascript'));
  const require = createRequire(import.meta.url);
  const browserMetadata = JSON.parse(await readFile(join(dirname(require.resolve('playwright-core/package.json')), 'browsers.json'), 'utf8'));
  const expectedVersion = channel === 'chromium'
    ? browserMetadata.browsers.find(entry => entry.name === 'chromium')?.browserVersion : null;
  const args = ['--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'];
  launchEvidence = { requestedChannel: channel, profile: channel === 'chromium' ? 'playwright-bundled' : 'explicit-channel',
    expectedVersion, requestedFlags: args };

  // Capture only children spawned by this owned launch, before launch readiness can stall.
  const spawn = childProcess.spawn;
  childProcess.spawn = function (...parameters) {
    const child = spawn.apply(this, parameters);
    if (child.pid) ownedLaunchChildren.push(child);
    return child;
  };
  syncBuiltinESMExports();
  try {
    browserServer = await withDeadline(chromium.launchServer({ channel, executablePath, headless: true,
      host: '127.0.0.1', args }), 30000);
  } finally {
    childProcess.spawn = spawn;
    syncBuiltinESMExports();
  }
  ownedBrowserProcess = browserServer.process();
  nativeStartedAt = new Date().toISOString();
  const actualPath = await realpath(ownedBrowserProcess.spawnfile);
  Object.assign(launchEvidence, { browserPid: ownedBrowserProcess.pid, executableName: basename(actualPath),
    executableMatches: actualPath === executablePath, executablePathHash: sha256(actualPath),
    allowedFlags: args.filter(argument => ownedBrowserProcess.spawnargs.includes(argument)),
    headless: ownedBrowserProcess.spawnargs.some(argument => argument === '--headless' || argument.startsWith('--headless=')) });
  browser = await withDeadline(chromium.connect(browserServer.wsEndpoint()), 10000);
  launchEvidence.version = browser.version();
  launchEvidence.versionMatches = expectedVersion ? browser.version() === expectedVersion : null;
  assert.ok(launchEvidence.executableMatches && (!expectedVersion || launchEvidence.versionMatches),
    'The actual browser executable or bundled version differs from the selected profile');
  assert.ok(args.every(argument => launchEvidence.allowedFlags.includes(argument)) && launchEvidence.headless,
    'The actual browser flags differ from the selected profile');

  // Validate the browser profile before starting the heavier product page.
  server = await withDeadline(preview({ logLevel: 'error', preview: { host: '127.0.0.1', port: 0 } }), 10000);
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    await writeFile(join(screenshots, 'native-owner.json'), JSON.stringify({
      owner: 'residence-browser', pid: process.pid, browserPid: ownedBrowserProcess.pid, origin,
      startedAt: nativeStartedAt, status: 'validated', launch: launchEvidence,
    }, null, 2));
  }
}, { timeout });

after(async () => {
  await withDeadline(browser?.close() ?? Promise.resolve(), 5000).catch(() => {});
  await withDeadline(browserServer?.close() ?? Promise.resolve(), 5000).catch(() => {});
  const children = [...new Set([...ownedLaunchChildren, ownedBrowserProcess].filter(Boolean))];
  const forced = [];
  for (const child of children) {
    if (await waitForOwnedExit(child, 500)) continue;
    child.kill('SIGTERM'); forced.push({ pid: child.pid, signal: 'SIGTERM' });
    if (!await waitForOwnedExit(child, 1000)) {
      child.kill('SIGKILL'); forced.push({ pid: child.pid, signal: 'SIGKILL' });
      await waitForOwnedExit(child, 1000);
    }
  }
  const browserClosed = children.every(child => child.exitCode !== null || child.signalCode !== null);
  let previewClosed = !server;
  if (server) {
    try { await withDeadline(server.close(), 3000); previewClosed = true; }
    catch {
      server.httpServer.closeAllConnections();
      try { await withDeadline(server.close(), 3000); previewClosed = true; } catch { /* recorded below */ }
    }
  }
  if (screenshots && nativeStartedAt) await writeFile(join(screenshots, 'native-owner.json'), JSON.stringify({
    owner: 'residence-browser', pid: process.pid, browserPid: ownedBrowserProcess?.pid, origin, startedAt: nativeStartedAt,
    endedAt: new Date().toISOString(), status: browserClosed && previewClosed ? 'closed' : 'cleanup-incomplete',
    browserClosed, previewClosed, forced, launch: launchEvidence,
  }, null, 2));
  assert.ok(browserClosed && previewClosed, 'The residence browser resources did not finish closing');
}, { timeout: 30_000 });

function observeResidence() {
  const probe = { camera: null, contexts: 0, analyser: null, trafficFilters: new Set(), roomSends: [], loopStarts: 0 };
  window.residenceProbe = probe;
  const gl = WebGL2RenderingContext.prototype;
  const cameraUniforms = new WeakSet();
  const getUniformLocation = gl.getUniformLocation;
  const uniform3f = gl.uniform3f;
  gl.getUniformLocation = function (program, name) {
    const location = getUniformLocation.call(this, program, name);
    if (location && name === 'cameraPosition') cameraUniforms.add(location);
    return location;
  };
  gl.uniform3f = function (location, x, y, z) {
    if (cameraUniforms.has(location)) probe.camera = { x, y, z };
    return uniform3f.call(this, location, x, y, z);
  };

  const NativeAudioContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) {
      super(...args);
      probe.contexts++;
      probe.analyser = this.createAnalyser();
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    if (destination === this.context.destination && probe.analyser?.context === this.context) {
      connect.call(this, probe.analyser);
    }
    if (this instanceof AudioBufferSourceNode && this.loop && destination instanceof BiquadFilterNode) {
      probe.trafficFilters.add(destination);
    }
    if (this instanceof GainNode && destination instanceof ConvolverNode) probe.roomSends.push(this);
    return connect.call(this, destination, ...args);
  };
  probe.audioPeak = () => {
    const signal = new Float32Array(probe.analyser.fftSize);
    probe.analyser.getFloatTimeDomainData(signal);
    return Math.max(...signal.map(Math.abs));
  };
  probe.lowpassCutoffs = () => [...probe.trafficFilters].filter(filter => filter.type === 'lowpass')
    .map(filter => filter.frequency.value);
  (function installResidenceAudioGraphObserver() {
    const probe = window.residenceProbe;
    const edges = new WeakMap();
    const connect = AudioNode.prototype.connect;
    const disconnect = AudioNode.prototype.disconnect;
    probe.firstFilters = start => {
      const filters = new Set();
      const visited = new Set();
      const pending = [[start, 0]];
      while (pending.length) {
        const [node, depth] = pending.shift();
        if (visited.has(node) || depth > 8) continue;
        visited.add(node);
        if (node instanceof BiquadFilterNode) {
          filters.add(node);
          continue;
        }
        for (const target of edges.get(node) ?? []) {
          if (target instanceof AudioNode) pending.push([target, depth + 1]);
        }
      }
      return [...filters];
    };
    AudioNode.prototype.connect = function (destination, ...args) {
      const result = connect.call(this, destination, ...args);
      let targets = edges.get(this);
      if (!targets) edges.set(this, targets = new Set());
      targets.add(destination);
      if (this instanceof AudioBufferSourceNode && this.loop) {
        for (const filter of probe.firstFilters(destination)) probe.trafficFilters.add(filter);
      }
      return result;
    };
    AudioNode.prototype.disconnect = function (...args) {
      const result = disconnect.apply(this, args);
      if (args.length === 0) edges.delete(this);
      else if (args[0] instanceof AudioNode) edges.get(this)?.delete(args[0]);
      return result;
    };
  })();
}

function observeResidenceCamera() {
  window.residenceProbe = { camera: null };
  const gl = WebGL2RenderingContext.prototype;
  const locations = new WeakSet();
  const locate = gl.getUniformLocation;
  gl.getUniformLocation = function (program, name) {
    const location = locate.call(this, program, name);
    if (location && name === 'cameraPosition') locations.add(location);
    return location;
  };
  const write = gl.uniform3f;
  gl.uniform3f = function (location, x, y, z) {
    if (locations.has(location)) window.residenceProbe.camera = { x, y, z };
    return write.call(this, location, x, y, z);
  };
}

async function createPage(t) {
  const spatialCase = spatialCaseNames.has(t.name);
  const rawPage = await withDeadline(browser.newPage({ viewport }), 15000);
  const page = spatialCase ? protectApi(rawPage, 'Page') : rawPage;
  if (spatialCase) assert.equal(protectedApiObjects.get(page.locator('html')), 'Locator');
  const evidence = { case: t.name, mode: 'acceptance', spatialCase,
    launch: launchEvidence, errors: [], failedRequests: [], bundles: [], pending: [] };
  pageEvidence.set(page, evidence);
  if (screenshots) {
    page.on('requestfailed', request => evidence.failedRequests.push({
      path: new URL(request.url()).pathname, failure: request.failure()?.errorText,
    }));
    page.on('response', response => {
      const path = new URL(response.url()).pathname;
      if (!path.startsWith('/assets/') || !path.endsWith('.js')) return;
      const pending = response.body().then(body => {
        const expected = buildManifest?.artifacts?.[`dist${path}`];
        evidence.bundles.push({ path, status: response.status(), sha256: sha256(body),
          matchesBuild: expected ? sha256(body) === expected : null,
          instrumented: path.includes('CoastApp-') && evidence.originalBundle !== undefined,
          matchesObservation: evidence.observationBundle?.path === path ? sha256(body) === evidence.observationBundle.sha256 : null });
      }).catch(() => { evidence.bundles.push({ path, status: response.status(), bodyUnavailable: true }); });
      evidence.pending.push(pending);
    });
  }
  t.after(async () => {
    if (screenshots && !page.isClosed()) {
      await Promise.race([Promise.allSettled(evidence.pending), new Promise(resolve => setTimeout(resolve, 1000))]);
      evidence.page = await withDeadline(page.evaluate(() => {
        const canvas = document.querySelector('canvas.coast-view');
        const gl = canvas?.getContext('webgl2');
        const debug = gl?.getExtension('WEBGL_debug_renderer_info');
        return { path: location.pathname, world: new URL(location.href).searchParams.get('world'),
          headings: [...document.querySelectorAll('h1,h2')].map(element => element.textContent),
          statuses: [...document.querySelectorAll('[role="status"], [role="alert"]')].map(element => element.textContent),
          appCanvas: !!canvas, glAvailable: !!gl, rendererSource: canvas ? 'app-canvas' : 'not-reached',
          renderer: gl ? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : null,
          sceneReached: !!window.residenceProbe?.scene?.isScene,
          controlHandlesReached: !!window.residenceProbe?.controls?.some(section => section.id === 'kitchen-tap') };
      }), 3000).catch(() => ({ diagnosticUnavailable: 'deadline-or-page-closed' }));
      const { pending, ...record } = evidence;
      const name = t.name.replace(/[^a-zA-Z0-9]+/g, '-');
      await writeFile(join(screenshots, `${name}-diagnostic.json`), JSON.stringify(record, null, 2));
      await withDeadline(page.screenshot({ path: join(screenshots, `${name}-final.png`), timeout: 2000 }), 2500).catch(() => {});
    }
    await withDeadline(page.close(), 5000);
  }, { timeout: 15_000 });
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); evidence.errors.push({ kind: 'pageerror', name: error.name, message: error.message }); });
  page.on('console', message => {
    if (message.type() === 'error') { errors.push(message.text()); evidence.errors.push({ kind: 'console', message: message.text() }); }
  });
  await page.addInitScript(spatialCase || t.name.startsWith('residence furniture admits')
    ? observeResidenceCamera : observeResidence);
  return { page, errors };
}

async function openResidence(t, place = '', inspect = false, simulatedXR = false) {
  const { page, errors } = await createPage(t);
  if (simulatedXR) await page.addInitScript(installSimulatedXR);
  if (inspect) await exposeResidenceScene(page);
  const address = new URL('/?world=residence', origin);
  if (place) address.searchParams.set('place', place);
  const started = Date.now();
  const remaining = () => Math.max(1, 60000 - (Date.now() - started));
  await withDeadline(page.goto(address.href, { waitUntil: 'commit', timeout: 20000 }), 22000);
  await withDeadline(page.locator('.exploration-world').filter({ hasText: residenceHeading }).waitFor({ state: 'attached', timeout: remaining() }), remaining() + 1000);
  await withDeadline(page.bringToFront(), 5000);
  await withDeadline(page.waitForFunction(() => document.hasFocus() && window.residenceProbe.camera, null,
    { timeout: remaining() }), remaining() + 1000);
  const evidence = pageEvidence.get(page);
  if (evidence?.spatialCase) {
    evidence.setup = await withDeadline(page.evaluate(() => {
      const canvas = document.querySelector('canvas.coast-view');
      const gl = canvas?.getContext('webgl2');
      const debug = gl?.getExtension('WEBGL_debug_renderer_info');
      return { camera: window.residenceProbe.camera,
        raster: canvas ? { css: [canvas.clientWidth, canvas.clientHeight], buffer: [canvas.width, canvas.height], dpr: devicePixelRatio } : null,
        renderer: gl ? gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) : null };
    }), 3000);
    assert.ok(evidence.setup.raster && evidence.setup.renderer, 'The spatial UI cases must reach the actual application renderer');
    await page.setViewportSize({ width: 960, height: 600 });
  }
  return { page, errors };
}

function button(page, name) {
  return page.getByRole('button', { name, exact: true });
}

function residenceDialog(page, name) {
  return page.getByRole('dialog', { name, exact: true });
}

async function selectResidenceDevice(page, category, name) {
  const categories = { '照明': 'lighting', 'カーテン': 'curtains', '家電・水栓': 'appliances' };
  const applianceTargets = {
    'キッチンの水栓': { room: 'K', section: 'kitchen-tap' },
    '電子レンジ': { room: 'K', section: 'microwave' },
    '洗濯機（入口側）': { room: 'UT', section: 'washer-front' },
    '洗濯機（奥側）': { room: 'UT', section: 'washer-back' },
  };
  const kind = categories[category];
  assert.ok(kind, 'The regression chooses a known equipment category');
  const room = RESIDENCE_ROOMS.find(room => room.label === name || (name === 'リビング' && room.id === 'LD'));
  const target = kind === 'appliances' ? applianceTargets[name]
    : room && { room: room.id, section: `${kind === 'lighting' ? 'lighting' : 'curtains'}-${room.id}` };
  assert.ok(target, 'The test input identifies a real room and device');
  return openRemoteDevice(page, { ...target, category: kind });
}

async function openResidenceDevice(page, category, name) {
  return selectResidenceDevice(page, category, name);
}

async function travel(page, label, world, place, time) {
  await travelTo(page, { world, place, time, destinationLabel: label });
}

async function hold(page, key, whileHeld) {
  await page.keyboard.down(key);
  try {
    await whileHeld();
  } finally {
    await page.keyboard.up(key);
  }
}

function camera(page) {
  return page.evaluate(() => window.residenceProbe.camera);
}

async function moreMovementFrames(page) {
  await page.evaluate(async () => {
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    let previous = await nextFrame();
    let elapsed = 0;
    // The scene caps per-frame integration on slow renderers.
    while (elapsed < 420) {
      const now = await nextFrame();
      elapsed += Math.min(now - previous, 50);
      previous = now;
    }
  });
}

async function capture(page, name, style) {
  if (screenshots) await page.screenshot({ path: join(screenshots, `${name}.png`), style });
}

async function exposeResidenceScene(page) {
  await page.route('**/assets/CoastApp-*.js', async rawRoute => {
    const route = protectApi(rawRoute, 'Route');
    const response = await route.fetch();
    const source = await response.text();
    const path = new URL(route.request().url()).pathname;
    const evidence = pageEvidence.get(page);
    if (evidence) evidence.originalBundle = { path, sha256: sha256(source),
      matchesBuild: buildManifest?.artifacts?.[`dist${path}`] === sha256(source) };
    const prepare = 'this.world.prepareRender?.(';
    assert.ok(source.includes(prepare), 'The residence test hook requires exploration render preparation');
    const hook = 'window.residenceProbe.scene=this.world.scene,'
      + 'window.residenceProbe.controls=this.views.context.sections,'
      + (evidence?.spatialCase ? '' : 'window.residenceProbe.relocate??=(pose=>this.controls.relocate(pose)),');
    const body = source.replace(prepare, hook + prepare);
    if (evidence) evidence.observationBundle = { path, sha256: sha256(body),
      modification: 'scene/control reference exposure only' };
    await route.fulfill({ response, body });
  });
}

async function brightness(canvas, area = [0, 0, 1, 1]) {
  return canvas.evaluate((source, [x, y, width, height]) => new Promise(resolve => requestAnimationFrame(() => {
    // Select the surface presented in this animation frame, including handoffs.
    source = document.querySelector('canvas.coast-output') ?? source;
    const sample = document.createElement('canvas');
    sample.width = 32;
    sample.height = 20;
    const context = sample.getContext('2d');
    context.drawImage(source, x * source.width, y * source.height, width * source.width,
      height * source.height, 0, 0, sample.width, sample.height);
    const pixels = context.getImageData(0, 0, sample.width, sample.height).data;
    const colors = new Set();
    const channels = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4) {
      const [r, g, b] = [pixels[i], pixels[i + 1], pixels[i + 2]];
      channels[0] += r;
      channels[1] += g;
      channels[2] += b;
      colors.add((r << 16) | (g << 8) | b);
    }
    const rgb = channels.map(channel => channel / (pixels.length / 4));
    resolve({ mean: (rgb[0] + rgb[1] + rgb[2]) / 3, colors: colors.size, rgb });
  })), area);
}

test('the residence accepts startup walking and preserves its views across time, quality and travel', { timeout }, async t => {
  const { page, errors } = await openResidence(t);
  const canvas = page.locator('canvas.coast-view');
  assert.equal(await page.evaluate(() => document.activeElement === document.body
    && document.pointerLockElement === null && window.residenceProbe.contexts === 0), true);

  const spawn = await camera(page);
  assert.ok(Math.hypot(spawn.x - 21.89, spawn.z + 1.12) < 0.22);
  await hold(page, 'd', () => page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return x < 18.3 && Math.abs(z + 1.12) < 0.22 && Math.abs(y - 1.65) < 0.12;
  }));

  for (const key of ['w', 'a', 's']) {
    const start = await camera(page);
    await hold(page, key, () => page.waitForFunction(({ x, z }) => {
      const current = window.residenceProbe.camera;
      return Math.hypot(current.x - x, current.z - z) > 0.15;
    }, start, { timeout: 5000 }));
  }

  // Inspect the initial time only after the untouched first-key/focus checks.
  await openView(page, 'environment.overview');
  assert.equal(await uiControl(page, 'settings.time').inputValue(), 'night');
  await closeWorkspace(page);

  await travel(page, 'リビング南窓', 'residence', 'living-window', 'night');
  await page.waitForFunction(() => {
    const { x, z } = window.residenceProbe.camera;
    return Math.hypot(x - 21.89, z + 1.12) < 0.22;
  });
  await hold(page, 'w', async () => {
    await page.waitForFunction(() => window.residenceProbe.camera.z > -0.47);
    await moreMovementFrames(page);
  });
  const standing = await camera(page);
  assert.ok(standing.z < -0.35 && Math.abs(standing.y - 1.65) < 0.12,
    `South facade should stop walking at floor height: ${JSON.stringify(standing)}`);
  const night = await brightness(canvas);
  assert.ok(night.colors > 40, `Night canvas had ${night.colors} sampled colors`);
  await capture(page, 'residence-south-window-night');

  await setTime(page, 'day');
  await page.waitForURL(address => address.searchParams.get('time') === 'day');
  assert.equal(new URL(page.url()).searchParams.get('time'), 'day');
  const day = await brightness(canvas);
  assert.ok(day.colors > 40 && day.mean > night.mean + 10,
    `Day frame should be brighter at the same window (day=${day.mean}, night=${night.mean})`);
  await capture(page, 'residence-south-window-day');

  await setQuality(page, 'high');
  const renderedWidth = width => canvas.evaluate((element, expected) => element.width === expected, width);
  assert.equal(await renderedWidth(viewport.width), true);
  assert.equal(await page.locator('.coast-ui').getAttribute('data-ui-applied-quality'), 'high');
  assert.ok((await brightness(canvas)).colors > 40);
  assert.deepEqual(await camera(page), standing);
  await capture(page, 'residence-south-window-day-high');
  await setQuality(page, 'light');
  assert.equal(await renderedWidth(Math.floor(viewport.width * 0.8)), true);

  assert.equal(await workspace(page).isVisible(), false);
  const monitor = await openView(page, 'watch.display');
  assert.equal(await uiControl(monitor, 'monitor.display.visibility').getAttribute('aria-pressed'), 'false');
  await closeWorkspace(page);

  await travel(page, '中央展望デッキ', 'overlook', 'main-deck', 'day');
  await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor({ state: 'attached' });
  assert.equal(new URL(page.url()).searchParams.get('time'), 'day');
  await travel(page, '住戸の玄関', 'residence', 'foyer', 'day');
  await page.locator('.exploration-world').filter({ hasText: residenceHeading }).waitFor({ state: 'attached' });
  await page.waitForFunction(() => {
    const pose = window.residenceProbe.camera;
    return pose && Math.hypot(pose.x - 11.8, pose.z + 14.17) < 0.22;
  });
  assert.equal(new URL(page.url()).searchParams.get('time'), 'day');
  await capture(page, 'residence-foyer-day');
  await hold(page, 'Shift', () => hold(page, 'w', () => page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return z > -6.3 && Math.abs(x - 11.8) < 0.22 && Math.abs(y - 1.65) < 0.12;
  })));

  await travel(page, '入り江の浜', 'coast', 'inlet', 'day');
  await page.locator('.exploration-world').filter({ hasText: '入り江と山道' }).waitFor({ state: 'attached' });
  await setTime(page, 'night');
  await travel(page, 'リビング南窓', 'residence', 'living-window', 'night');
  await page.locator('.exploration-world').filter({ hasText: residenceHeading }).waitFor({ state: 'attached' });
  assert.equal(new URL(page.url()).searchParams.get('time'), 'night');
  assert.deepEqual(errors, []);
});

test('the night residence preserves oak grain, speaker contours and the unlit screen color', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&place=living-theater&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate && window.residenceProbe.scene?.children.length > 0);
  await setQuality(page, 'high');
  const canvas = page.locator('canvas.coast-view');
  const relocate = async (x, z, yaw, pitch) => {
    await page.evaluate(pose => window.residenceProbe.relocate(pose), { x, z, yaw, pitch });
    await page.waitForFunction(({ x, z }) => {
      const pose = window.residenceProbe.camera;
      return pose && Math.hypot(pose.x - x, pose.z - z) < .02;
    }, { x, z });
  };
  await relocate(21.25, -2.37, .41, -.15);
  const floorArea = [385 / 768, 358 / 480, 125 / 768, 38 / 480];
  const oakAtNight = await brightness(canvas, floorArea);
  const [red, green, blue] = oakAtNight.rgb;
  assert.ok(red > green && green > blue && blue >= 29, `Warm oak with distinct blue-channel detail: ${JSON.stringify(oakAtNight)}`);
  assert.ok(oakAtNight.colors > 35, 'the wood retains visible texture');
  await setTime(page, 'day');
  const oakByDay = await brightness(canvas, floorArea);
  assert.ok(oakByDay.mean > oakAtNight.mean + 15, 'day and night keep visibly different floor lighting');
  await setTime(page, 'night');

  await relocate(21.25, -4.21, -.28, -.23);
  const cone = await brightness(canvas, [412 / 768, 177 / 480, 35 / 768, 24 / 480]);
  const casing = await brightness(canvas, [406 / 768, 151 / 480, 41 / 768, 13 / 480]);
  const screen = await brightness(canvas, [80 / 768, 78 / 480, 169 / 768, 144 / 480]);
  const buildings = await brightness(canvas, [552 / 768, 226 / 480, 204 / 768, 152 / 480]);
  assert.ok(cone.mean > casing.mean + 14 && cone.mean < 36,
    `The speaker cone is visible while its enclosure stays dark: ${JSON.stringify({ cone, casing })}`);
  assert.ok(screen.rgb.every((channel, index) => Math.abs(channel - [17, 23, 27][index]) <= 1),
    `The screen keeps its fixed sRGB color: ${JSON.stringify(screen.rgb)}`);
  assert.ok(buildings.mean > 29 && buildings.colors > 40, 'facades and window lights are visible through the east window');
  assert.deepEqual(errors, []);
});

test('C crouches and stands at the living-room window and fast travel restores standing', { timeout }, async t => {
  const { page, errors } = await openResidence(t);
  const mode = page.locator('[data-ui-movement]');
  const spawn = await camera(page);
  assert.ok(Math.abs(spawn.y - 1.65) < 0.001);
  await capture(page, 'residence-south-window-standing');

  await page.keyboard.press('c');
  await page.waitForFunction(() => Math.abs(window.residenceProbe.camera.y - 1.15) < 0.001);
  const crouched = await camera(page);
  assert.deepEqual([crouched.x, crouched.z], [spawn.x, spawn.z]);
  assert.equal(await mode.textContent(), 'しゃがみ');
  await capture(page, 'residence-south-window-crouched');
  await page.keyboard.press('c');
  await page.waitForFunction(() => Math.abs(window.residenceProbe.camera.y - 1.65) < 0.001);
  assert.deepEqual(await camera(page), spawn);
  assert.equal(await mode.textContent(), '歩行');

  await page.keyboard.press('t');
  const dialog = await requireView(page, 'travel');
  await dialog.waitFor();
  await page.keyboard.press('c');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await camera(page), spawn);
  assert.equal(await mode.textContent(), '歩行');

  await page.keyboard.press('c');
  await page.waitForFunction(() => Math.abs(window.residenceProbe.camera.y - 1.15) < 0.001);
  await hold(page, 'd', () => page.waitForFunction(x => window.residenceProbe.camera.x < x - 0.7, spawn.x));
  assert.ok(Math.abs((await camera(page)).y - 1.15) < 0.001);
  await travel(page, 'リビング南窓', 'residence', 'living-window', 'night');
  await page.waitForFunction(() => Math.abs(window.residenceProbe.camera.y - 1.65) < 0.001);
  assert.deepEqual(await camera(page), spawn);
  assert.equal(await mode.textContent(), '歩行');
  assert.deepEqual(errors, []);
});

test('the residence jumps and flies within the living room ceiling and windows', { timeout }, async t => {
  const { page, errors } = await openResidence(t);
  const mode = page.locator('[data-ui-movement]');
  const flight = uiControl(workspace(page), 'exploration.flight');
  const start = await camera(page);
  await openView(page, 'preferences.controls');
  assert.equal(await flight.getAttribute('aria-pressed'), 'false');
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await page.keyboard.press('Space');
  await page.waitForFunction(y => window.residenceProbe.camera.y > y + .35, start.y);
  await page.waitForFunction(y => Math.abs(window.residenceProbe.camera.y - y) < .01, start.y);

  await page.keyboard.press('f');
  assert.equal(await mode.textContent(), '自由飛行');
  await openView(page, 'preferences.controls');
  assert.equal(await flight.getAttribute('aria-pressed'), 'true');
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await hold(page, 'Space', () => page.waitForFunction(() => window.residenceProbe.camera.y > 2.74));
  assert.ok((await camera(page)).y < 2.76);

  await hold(page, 'w', async () => {
    await page.waitForFunction(() => window.residenceProbe.camera.z > -.75);
    await moreMovementFrames(page);
  });
  const byWindow = await camera(page);
  assert.ok(byWindow.z < -.35 && byWindow.y < 2.76, JSON.stringify(byWindow));
  await openView(page, 'preferences.controls');
  await flight.click();
  assert.equal(await flight.getAttribute('aria-pressed'), 'false');
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await page.waitForFunction(y => Math.abs(window.residenceProbe.camera.y - y) < .01, start.y);
  const landed = await camera(page);
  assert.ok(Math.hypot(landed.x - byWindow.x, landed.z - byWindow.z) < .01);
  assert.deepEqual(errors, []);
});

test('tea room and study are accessible in the travel panel and have flush walking paths', { timeout }, async t => {
  const { page, errors } = await openResidence(t, 'foyer');
  const landscape = '.coast-ui { visibility: hidden; }';
  await travel(page, '茶室04', 'residence', 'tea-room', 'night');
  await page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return Math.hypot(x - 6.57, z + 3.92) < .19 && Math.abs(y - 1.65) < .10;
  });
  await capture(page, 'residence-tea-room-night', landscape);
  await hold(page, 'w', () => page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return z > -3.08 && x < 6.1 && Math.abs(y - 1.65) < .10;
  }));

  await setTime(page, 'day');
  await travel(page, '書斎05', 'residence', 'study', 'day');
  await page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return Math.hypot(x - 8.97, z + 3.91) < .19 && Math.abs(y - 1.65) < .10;
  });
  await capture(page, 'residence-study-day', landscape);
  await hold(page, 'w', () => page.waitForFunction(() => {
    const { x, y, z } = window.residenceProbe.camera;
    return z > -2.99 && x > 9.19 && Math.abs(y - 1.65) < .10;
  }));
  assert.deepEqual(errors, []);
});

test('room switches draw, reverse and reopen the same woven curtain panels', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await page.addInitScript(() => {
    window.curtainPanels = room => {
      const panels = [];
      window.residenceProbe.scene?.getObjectByName(`Residence curtains ${room}`)?.traverse(mesh => {
        if (mesh.name !== 'Residence curtain panel') return;
        const { widthSegments } = mesh.geometry.parameters;
        const position = mesh.geometry.attributes.position;
        let fabric = 0;
        for (let col = 1; col <= widthSegments; col++) {
          fabric += Math.hypot(position.getX(col) - position.getX(col - 1),
            position.getZ(col) - position.getZ(col - 1));
        }
        panels.push({ span: Math.abs(position.getX(widthSegments) - position.getX(0)), fabric });
      });
      return panels;
    };
  });
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence`, { waitUntil: 'commit' });
  await page.locator('.exploration-world').filter({ hasText: residenceHeading }).waitFor({ state: 'attached' });
  await page.waitForFunction(() => window.curtainPanels('LD').length === 6);
  const start = await page.evaluate(() => window.curtainPanels('LD'));
  const close = button(page, 'リビングのカーテンを閉める');
  const open = button(page, 'リビングのカーテンを開ける');
  await close.waitFor({ state: 'hidden' });
  await hold(page, 'd', () => page.waitForFunction(() => window.residenceProbe.camera.x < 18.06));
  await close.waitFor();

  async function waitForExpansion(range) {
    await page.waitForFunction(({ range: [low, high], start }) => window.curtainPanels('LD')
      .every(({ span }, i) => span >= start[i].span * low && span <= start[i].span * high), { range, start });
  }

  await page.keyboard.press('e');
  await open.waitFor();
  await waitForExpansion([2.2, 5]);
  await page.keyboard.press('e');
  await close.waitFor();
  await waitForExpansion([.99, 1.01]);

  // Walk clear of the switch and change the time while the same cloth is still moving.
  await page.keyboard.press('e');
  await hold(page, 'd', () => page.waitForFunction(() => window.residenceProbe.camera.x < 17.28));
  await open.waitFor({ state: 'hidden' });
  await setTime(page, 'day');
  await waitForExpansion([6.60, 6.64]);
  const closed = await page.evaluate(() => window.curtainPanels('LD'));
  for (const [i, panel] of closed.entries()) {
    assert.ok(Math.abs(panel.fabric / start[i].fabric - 1) < .025,
      `Panel ${i} changed its unrolled width from ${start[i].fabric} to ${panel.fabric}`);
  }

  async function relocate(x, z, yaw) {
    await page.evaluate(({ x, z, yaw }) => window.residenceProbe.relocate({ x, z, yaw, pitch: -.10 }), { x, z, yaw });
    await page.waitForFunction(({ x, z }) => {
      const pose = window.residenceProbe.camera;
      return pose && Math.hypot(pose.x - x, pose.z - z) < .015;
    }, { x, z });
  }

  const landscape = '.coast-ui { visibility: hidden; }';
  await relocate(20.34, -2.93, -2.36);
  await capture(page, 'residence-curtains-closed-day', landscape);
  await relocate(17.91, -1.23, Math.PI);
  await open.click();
  await waitForExpansion([.99, 1.01]);
  await capture(page, 'residence-curtain-switch-day', landscape);
  await relocate(20.34, -2.93, -2.36);
  await capture(page, 'residence-curtains-open-day', landscape);
  await setTime(page, 'night');
  await capture(page, 'residence-curtains-open-night', landscape);

  await relocate(7.06, -5.48, Math.PI);
  const roomLabel = id => RESIDENCE_ROOMS.find(room => room.id === id).label;
  await button(page, roomLabel('04') + 'のカーテンを閉める').waitFor({ state: 'hidden' });
  for (const [id, x, z, yaw] of [
    ['02', 18.57, -9.53, 0],
    ['03', 3.24, -4.45, 0],
    ['04', 6.76, -4.33, -Math.PI / 2],
    ['05', 9.22, -4.35, 0],
  ]) {
    await relocate(x, z, yaw);
    const label = roomLabel(id);
    const curtain = button(page, `${label}のカーテンを閉める`);
    const reopen = button(page, `${label}のカーテンを開ける`);
    const initial = await page.evaluate(room => window.curtainPanels(room).map(panel => panel.span), id);
    await curtain.click();
    await reopen.waitFor();
    await page.waitForFunction(({ id, initial }) => window.curtainPanels(id)
      .every((panel, i) => panel.span > initial[i] * 2.5), { id, initial });
    await reopen.click();
  }

  await relocate(17.91, -1.23, Math.PI);
  await close.waitFor();
  await waitForExpansion([.99, 1.01]);
  assert.deepEqual(errors, []);
});

test('tea room shoji and curtain independently control the window through local and menu actions', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const getLocation = gl.getUniformLocation;
    const setFloat = gl.uniform1f;
    const shojiUniforms = new WeakSet();
    gl.getUniformLocation = function (program, name) {
      const location = getLocation.call(this, program, name);
      if (location && name === 'residenceTeaShojiTransmission') shojiUniforms.add(location);
      return location;
    };
    gl.uniform1f = function (location, value) {
      if (shojiUniforms.has(location)) window.shojiDiffuseTransmission = value;
      return setFloat.call(this, location, value);
    };
  });
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&place=tea-room&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);

  const curtainGroup = workspace(page).locator('[data-ui-view="device:curtains-04:remote"]');
  const shoji = curtainGroup.getByRole('button', { name: '障子', exact: true });
  const curtain = curtainGroup.getByRole('button', { name: 'カーテン', exact: true });
  const close = button(page, '茶室の障子を閉める');
  const reopen = button(page, '茶室の障子を開ける');
  const landscape = '.coast-ui { visibility: hidden; }';
  const waitForShoji = (x, gain) => page.waitForFunction(({ x, gain }) => {
    const leaf = window.residenceProbe.scene.getObjectByName('Tea room shoji sliding west');
    return leaf && Math.abs(leaf.position.x - x) < .005
      && Math.abs(window.shojiDiffuseTransmission - gain) < .003;
  }, { x, gain });
  const paperLight = () => page.evaluate(() => {
    const leaf = window.residenceProbe.scene.getObjectByName('Tea room shoji sliding west');
    let light = 0;
    leaf.traverse(node => {
      if (node.material?.name === 'Tea room shoji paper') light = node.material.emissiveIntensity;
    });
    return light;
  });
  const view = { x: 5.48, z: -2.43, yaw: Math.PI, pitch: -.055 };
  const near = { ...view, z: -1.56 };
  await page.evaluate(view => window.residenceProbe.relocate(view), view);
  await waitForShoji(4.505, .561);
  await capture(page, 'residence-tea-shoji-open-day', landscape);
  await page.evaluate(near => window.residenceProbe.relocate(near), near);
  await close.waitFor();
  await page.keyboard.press('e');
  await reopen.waitFor();
  await waitForShoji(5.135, .389);
  await page.evaluate(view => window.residenceProbe.relocate(view), view);
  await capture(page, 'residence-tea-shoji-closed-day', landscape);
  const openCurtainLight = await paperLight();
  assert.ok(openCurtainLight > .25);

  await openResidenceDevice(page, 'カーテン', '茶室04');
  await curtainGroup.getByRole('button', { name: '障子', exact: true, pressed: false }).waitFor();
  assert.equal(await curtain.getAttribute('aria-pressed'), 'true');
  await curtain.click();
  await page.keyboard.press('Escape');
  await waitForShoji(5.135, .389);
  await page.waitForFunction(() => {
    let light = 0;
    window.residenceProbe.scene.getObjectByName('Tea room shoji sliding west').traverse(node => {
      if (node.material?.name === 'Tea room shoji paper') light = node.material.emissiveIntensity;
    });
    return light > 0 && light < .12;
  });
  await capture(page, 'residence-tea-shoji-curtain-closed-day', landscape);
  await openResidenceDevice(page, 'カーテン', '茶室04');
  await shoji.click();
  assert.equal(await curtain.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await waitForShoji(4.505, .561);
  await capture(page, 'residence-tea-curtain-only-closed-day', landscape);
  await setQuality(page, 'high');
  await setTime(page, 'night');
  assert.ok((await paperLight()) < .018);
  assert.deepEqual(errors, []);
});

test('tea room fusuma moves, stops passage when closed, and leaves the window curtain independent', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const locations = new WeakMap();
    const getLocation = gl.getUniformLocation;
    const setArray = gl.uniform1fv;
    window.teaLight = {};
    gl.getUniformLocation = function (program, name) {
      const location = getLocation.call(this, program, name);
      if (location && name.startsWith('residenceWindowTransmission')) locations.set(location, 'window');
      return location;
    };
    gl.uniform1fv = function (location, values, ...rest) {
      if (locations.get(location) === 'window') window.teaLight.window = Math.min(...values);
      return setArray.call(this, location, values, ...rest);
    };
  });
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&place=tea-room&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);
  const doorOpen = button(page, '茶室の襖を開ける');
  const doorClose = button(page, '茶室の襖を閉める');
  const closedAt = 5.996;
  const openAt = 5.008;
  const waitForFusuma = x => page.waitForFunction(x => {
    const door = window.residenceProbe.scene.getObjectByName('Tea room fusuma');
    return door && Math.abs(door.position.x - x) < .005;
  }, x);
  const waitForCurtainLight = open => page.waitForFunction(open => {
    const light = window.teaLight.window;
    return open ? light > .99 : light < .45;
  }, open);

  await page.evaluate(() => window.residenceProbe.relocate({ x: 6.49, z: -5.7, yaw: Math.PI, pitch: 0 }));
  await doorClose.waitFor();
  await waitForFusuma(openAt);
  await waitForCurtainLight(true);
  await page.keyboard.press('e');
  await doorOpen.waitFor();
  await waitForFusuma(closedAt);
  await waitForCurtainLight(true);
  await hold(page, 'w', async () => {
    await moreMovementFrames(page);
    assert.ok((await camera(page)).z < -5, 'The closed fusuma must stop passage');
  });
  await hold(page, 's', () => page.waitForFunction(() => window.residenceProbe.camera.z < -5.58));
  await doorOpen.click();
  await waitForFusuma(openAt);
  await hold(page, 'w', () => page.waitForFunction(() => window.residenceProbe.camera.z > -4.64));

  await page.evaluate(() => window.residenceProbe.relocate({ x: 6.76, z: -4.33, yaw: -Math.PI / 2, pitch: 0 }));
  await button(page, '茶室04のカーテンを閉める').click();
  await button(page, '茶室04のカーテンを開ける').waitFor();
  await waitForFusuma(openAt);
  await waitForCurtainLight(false);
  await page.evaluate(() => window.residenceProbe.relocate({ x: 6.28, z: -4.00, yaw: 0, pitch: 0 }));
  await capture(page, 'residence-tea-fusuma-open', '.coast-ui { visibility: hidden; }');
  await doorClose.click();
  await waitForFusuma(closedAt);
  await waitForCurtainLight(false);
  await capture(page, 'residence-tea-fusuma-closed', '.coast-ui { visibility: hidden; }');
  assert.deepEqual(errors, []);
});

test('the residence menu opens individual controls and keeps remote and wall controls in sync', { timeout }, async t => {
  const { page, errors } = await openResidence(t);
  const trigger = page.locator('[data-ui-entry]');
  const menu = residenceDialog(page, 'メニュー');
  const remote = uiControl(menu, 'nav.equipment');
  const directory = residenceDialog(page, '設備');
  const livingChoice = uiControl(directory, 'nav.device.lighting-LD');
  const livingLights = residenceDialog(page, 'リビング・ダイニング');
  const west = button(livingLights, 'ペンダント灯（西）');
  const east = button(livingLights, 'ペンダント灯（東）');
  const atStart = await camera(page);
  await trigger.focus();
  await trigger.press('Enter');
  await menu.waitFor();
  await hold(page, 'd', () => moreMovementFrames(page));
  assert.deepEqual(await camera(page), atStart, 'A modal must suspend scene movement');
  await page.keyboard.press('Tab');
  assert.ok(await button(menu, '閉じる').evaluate(node => node === document.activeElement));
  // Traverse the real five-purpose Home rather than assuming the previous two-button layout.
  for (let tab = 0; tab < 12 && !(await remote.evaluate(node => node === document.activeElement)); tab += 1) {
    await page.keyboard.press('Tab');
  }
  assert.ok(await remote.evaluate(node => node === document.activeElement));
  await page.keyboard.press('Enter');
  await requireView(page, 'equipment.rooms');
  const roomChoice = uiControl(directory, 'residence.remote.room');
  await roomChoice.focus();
  await roomChoice.selectOption('LD');
  await requireView(page, 'equipment.devices');
  await uiControl(directory, 'residence.remote.category').selectOption('lighting');
  assert.equal(await directory.locator('figure[data-residence-section]:has([data-residence-plan])').count(), 0);
  await capture(page, 'residence-remote-directory');
  await livingChoice.press('Enter');
  await requireView(page, 'device:lighting-LD:remote');
  assert.equal(await livingLights.locator('figure[data-residence-section]:has([data-residence-plan])').count(), 1);
  assert.equal(await west.getAttribute('aria-pressed'), 'true');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  await west.click();
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  await button(livingLights, '一括消灯').click();
  assert.equal(await east.getAttribute('aria-pressed'), 'false');
  await button(livingLights, '一括点灯').click();
  assert.equal(await west.getAttribute('aria-pressed'), 'true');
  await west.click();
  await capture(page, 'residence-remote-lighting');
  await backWorkspace(page, 'equipment.devices');
  assert.ok(await livingChoice.evaluate(node => node === document.activeElement));
  await backWorkspace(page, 'equipment.rooms');
  assert.ok(await roomChoice.evaluate(node => node === document.activeElement));
  await backWorkspace(page, 'home');
  assert.ok(await remote.evaluate(node => node === document.activeElement));
  const readCloseFocus = () => page.evaluate(() => ({ activeTag: document.activeElement?.tagName,
    activeIsCanvas: document.activeElement === document.querySelector('canvas.coast-view'),
    activeConnected: document.activeElement?.isConnected ?? false,
    dialogOpen: document.querySelector('#exploration-ui-dialog')?.open ?? null,
    documentFocused: document.hasFocus() }));
  const closeFocus = { before: await readCloseFocus(), after: null };
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  closeFocus.after = await readCloseFocus();
  if (screenshots) await writeFile(join(screenshots, 'residence-menu-close-focus.json'), JSON.stringify(closeFocus));
  assert.ok(await page.locator('canvas.coast-view').evaluate(node => node === document.activeElement));
  await setTime(page, 'day');
  await setQuality(page, 'high');
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');

  await backWorkspace(page, 'equipment.devices');
  const curtains = await selectResidenceDevice(page, 'カーテン', 'リビング');
  const drape = button(curtains, 'カーテン');
  await drape.click();
  assert.equal(await drape.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await setQuality(page, 'light');
  await page.locator('canvas.coast-view').focus();
  await hold(page, 'd', () => page.waitForFunction(() => window.residenceProbe.camera.x < 18.06));
  await button(page, 'リビングのカーテンを開ける').click();

  await page.setViewportSize({ width: 375, height: 710 });
  await trigger.click();
  assert.ok(await menu.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await remote.click();
  assert.ok(await directory.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await selectResidenceDevice(page, 'カーテン', 'リビング');
  assert.ok(await curtains.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  assert.equal(await drape.getAttribute('aria-pressed'), 'true');
  await capture(page, 'residence-remote-curtains-mobile');
  await backWorkspace(page, 'equipment.devices');
  await selectResidenceDevice(page, '照明', 'リビング・ダイニング');
  assert.ok(await livingLights.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await capture(page, 'residence-remote-lighting-mobile');
  assert.deepEqual(errors, []);
});

test('world lighting changes every room and restores the residence light settings', { timeout }, async t => {
  const { page, errors } = await openResidence(t, 'living-theater');
  const lights = workspace(page);
  const off = uiControl(lights, 'settings.lighting.off');
  const canvas = page.locator('canvas.coast-view');
  const landscape = '.coast-ui { visibility: hidden; }';
  const room = await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  const west = button(room, 'ペンダント灯（西）');
  const east = button(room, 'ペンダント灯（東）');
  const theater = button(room, 'シアター照明');
  await west.click();
  await page.keyboard.press('Escape');
  await setWorldLighting(page, 'on');
  const lit = await brightness(canvas, [.20, .18, .60, .67]);
  await capture(page, 'residence-world-light-on', landscape);
  await setWorldLighting(page, 'off');
  const dark = await brightness(canvas, [.20, .18, .60, .67]);
  await capture(page, 'residence-world-light-off', landscape);
  assert.ok(lit.mean - dark.mean > 6, `Living room light: ${dark.mean} → ${lit.mean}`);
  t.diagnostic(`Living room light ${dark.mean.toFixed(1)} → ${lit.mean.toFixed(1)}`);
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  for (const fixture of [west, east, theater]) assert.equal(await fixture.getAttribute('aria-pressed'), 'false');
  await east.click();
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await openView(page, 'environment.lighting');
  await lights.locator('[data-ui-command-status^="settings.lighting."]')
    .filter({ hasText: /^選択中$/ }).waitFor({ state: 'hidden' });
  await closeWorkspace(page);

  await setTime(page, 'day');
  const study = await openResidenceDevice(page, '照明', '書斎05');
  assert.equal(await button(study, 'デスクライト').getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await setWorldLighting(page, 'on');
  await openResidenceDevice(page, '照明', '書斎05');
  assert.equal(await button(study, 'デスクライト').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');

  await setTime(page, 'night');
  await setWorldLighting(page, 'auto');
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  assert.equal(await theater.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 375, height: 710 });
  await setWorldLighting(page, 'off', { close: false });
  assert.equal(await lights.locator('[data-ui-command-status="settings.lighting.off"]').textContent(), '選択中');
  assert.ok(await lights.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  await capture(page, 'residence-world-light-mobile');
  assert.deepEqual(errors, []);
});

test('the residence remote directory keeps its bounds when changing equipment categories', { timeout }, async t => {
  const { page, errors } = await openResidence(t, '', true);
  const directory = await openPurpose(page, 'equipment');
  const room = uiControl(directory, 'residence.remote.room');
  const category = uiControl(directory, 'residence.remote.category');
  const categoryCases = [['lighting', '照明'], ['curtains', 'カーテン'], ['appliances', '家電・水栓']];
  const devices = () => directory.locator('[data-ui-control^="nav.device."]');
  const listViewport = () => directory.locator('[data-ui-equipment-list]');
  await room.selectOption('');
  const expected = await page.evaluate(() => window.residenceProbe.controls.map(section => ({ id: section.id, category: section.category })));
  assert.ok(expected.length > 0, 'The actual residence model supplies the equipment directory');
  let bounds;
  const shortViewport = { width: 320, height: 300 };
  for (const size of [{ width: 960, height: 600 }, { width: 375, height: 710 }, shortViewport]) {
    await page.setViewportSize(size);
    const categoryBounds = [];
    for (const [index, [value]] of categoryCases.entries()) {
      await category.selectOption(value);
      assert.equal(await category.inputValue(), value);
      assert.equal(await directory.locator('[data-ui-control="residence.remote.category"]').count(), 1);
      assert.deepEqual(await devices().evaluateAll(nodes => nodes.map(node => node.dataset.uiControl).sort()),
        expected.filter(section => section.category === value).map(section => `nav.device.${section.id}`).sort(),
        'Only the selected equipment category is exposed, with every real device present');
      categoryBounds.push(await directory.boundingBox());
      assert.ok(await listViewport().evaluate(element => element.clientHeight > 0), 'The directory retains a usable scrolling viewport');
      await capture(page, `residence-remote-${size.width}x${size.height}-${index + 1}`);
    }
    [bounds] = categoryBounds;
    assert.ok(bounds);
    for (const box of categoryBounds) assert.deepEqual(box, bounds, `Layout moved at ${size.width}×${size.height}`);
    if (size !== shortViewport) {
      await category.selectOption('curtains');
      await directory.locator('[data-residence-plan] [role="button"]').last().focus();
      const first = devices().first();
      for (let step = 0; step < 8 && !(await first.evaluate(element => element === document.activeElement)); step += 1) await page.keyboard.press('Tab');
      assert.ok(await first.evaluate(element => element === document.activeElement), 'Tab proceeds from the real plan through native selectors to the first device');
    }
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= size.width);
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= size.height);
    assert.ok(await directory.evaluate(element => element.scrollWidth <= element.clientWidth));
    if (screenshots) t.diagnostic(`${size.width}×${size.height}: ${JSON.stringify(bounds)}`);
  }

  await uiControl(directory, 'residence.remote.plan').click();
  const enlargedPlan = residenceDialog(page, '平面図');
  assert.ok(await enlargedPlan.locator('[data-residence-plan]').isVisible());
  await capture(page, 'residence-plan-expanded-320x300');
  await enlargedPlan.locator('[data-ui-back]').click();
  assert.deepEqual(await directory.boundingBox(), bounds);
  await category.selectOption('curtains');
  assert.ok(await listViewport().evaluate(element => {
    element.scrollTop = element.scrollHeight;
    return element.scrollTop > 0 && element.scrollHeight - element.clientHeight - element.scrollTop <= 1;
  }));
  assert.ok(await directory.evaluate(element => element.scrollTop === 0 && element.scrollHeight === element.clientHeight));
  for (const control of [devices().last(), category, directory.locator('[data-ui-close]')]) {
    assert.ok(await control.evaluate(element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return x >= 0 && y >= 0 && x + width <= innerWidth && y + height <= innerHeight
        && element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
    }), 'The last device, category selector and Close remain usable together at the scroll end');
  }
  assert.deepEqual(await directory.boundingBox(), bounds);
  await capture(page, 'residence-remote-320x300-curtains-end');

  await category.selectOption('appliances');
  await listViewport().evaluate(element => { element.scrollTop = 0; });
  const appliances = devices();
  const lastAppliance = appliances.last();
  const applianceName = await lastAppliance.textContent();
  assert.ok(await lastAppliance.evaluate(element => element.getBoundingClientRect().bottom
    > element.closest('[data-ui-view]').getBoundingClientRect().bottom), 'The short viewport requires scrolling');
  await appliances.nth(-2).press('Tab');
  assert.ok(await lastAppliance.evaluate(element => element === document.activeElement));
  assert.ok(await listViewport().evaluate(element => element.scrollTop > 0));
  await page.keyboard.press('Enter');
  const device = residenceDialog(page, applianceName);
  assert.equal(await device.locator('figure[data-residence-section]:has([data-residence-plan])').count(), 1);
  await device.locator('[data-ui-back]').press('Enter');
  assert.ok(await lastAppliance.evaluate(element => element === document.activeElement));
  assert.deepEqual(await directory.boundingBox(), bounds);

  await selectNativeChoiceByKeyboard(page, category, 'curtains');
  assert.equal(await category.inputValue(), 'curtains', 'The native category choice works by keyboard');
  await page.keyboard.press('Shift+Tab');
  assert.ok(await room.evaluate(element => element === document.activeElement));
  await uiControl(directory, 'residence.remote.plan').focus();
  await page.keyboard.press('Tab');
  assert.ok(await devices().first().evaluate(element => element === document.activeElement));
  await page.keyboard.press('Escape');
  await directory.waitFor({ state: 'hidden' });
  assert.ok(await page.locator('canvas.coast-view').evaluate(element => element === document.activeElement));
  assert.deepEqual(errors, []);
});

test('the residence plan selects real rooms and keeps the individual device location visible', { timeout }, async t => {
  const { page, errors } = await openResidence(t, '', true);
  await page.waitForFunction(() => window.residenceProbe.scene?.isScene
    && window.residenceProbe.controls.some(section => section.id === 'kitchen-tap'));
  const entryScripts = await page.evaluate(() => [...document.scripts].filter(script => script.src)
    .map(script => new URL(script.src).pathname));
  assert.ok(entryScripts.some(path => /^\/assets\/main-[^/]+\.js$/.test(path)), 'Use the actual built product entry');
  assert.ok(entryScripts.every(path => !path.includes('@vite/client')), 'The acceptance page must use preview, not dev modules');
  await page.locator('[data-ui-entry]').click();
  await button(residenceDialog(page, 'メニュー'), '設備').click();
  const directory = residenceDialog(page, '設備');
  const room = directory.getByLabel('部屋', { exact: true });
  const focusEnds = await directory.evaluate(element => {
    const nodes = [...element.querySelectorAll('button, select, [tabindex="0"]')]
      .filter(node => !node.closest('[inert]') && !node.disabled && node.getClientRects().length);
    nodes[0].dataset.focusEnd = 'first';
    nodes.at(-1).dataset.focusEnd = 'last';
    return nodes.length;
  });
  assert.ok(focusEnds > 2);
  await directory.locator('[data-focus-end="first"]').focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await directory.locator('[data-focus-end="last"]').evaluate(element => element === document.activeElement));
  await directory.locator('[data-focus-end="last"]').focus();
  await page.keyboard.press('Tab');
  assert.ok(await directory.locator('[data-focus-end="first"]').evaluate(element => element === document.activeElement));
  await directory.getByRole('heading', { name: '設備', exact: true }).focus();
  await page.keyboard.press('Shift+Tab');
  assert.ok(await directory.locator('[data-focus-end="last"]').evaluate(element => element === document.activeElement));
  const kitchen = directory.locator('[data-residence-plan] [data-residence-room="K"]');
  await kitchen.press('Space');
  assert.equal(await room.inputValue(), 'K');
  assert.equal(await kitchen.getAttribute('aria-current'), 'true');
  assert.equal(await directory.locator('[data-ui-control^="nav.device."]').count(), 1);
  await uiControl(directory, 'residence.remote.category').selectOption('appliances');
  assert.equal(await directory.locator('[data-ui-control^="nav.device."]').count(), 2);
  await button(directory, 'キッチンの水栓').press('Enter');
  const device = residenceDialog(page, 'キッチンの水栓');
  assert.equal(await device.locator('figure[data-residence-section]:has([data-residence-plan])').getAttribute('data-residence-room'), 'K');
  const marker = device.locator('.residence-plan-markers circle');
  assert.equal(await marker.count(), 1);
  const point = await marker.evaluate(element => ({ east: Number(element.dataset.planEast), north: Number(element.dataset.planNorth) }));
  assert.ok(point.east >= 12.8 && point.east <= 17.35 && point.north >= 6.65 && point.north <= 9.95);
  const actualWater = await page.evaluate(() => {
    const flow = window.residenceProbe.scene.getObjectByName('kitchen-tap').children[0];
    const at = flow.getWorldPosition(flow.position.clone());
    return { east: at.x, north: -at.z, running: flow.visible };
  });
  assert.ok(Math.abs(point.east - actualWater.east) < 1e-8 && Math.abs(point.north - actualWater.north) < 1e-8,
    'The remote marker must identify the actual rendered water outlet');
  assert.equal(actualWater.running, false);
  const tap = button(device, '水栓');
  await tap.press('Space');
  assert.equal(await tap.getAttribute('aria-pressed'), 'true');
  assert.ok(await page.evaluate(() => window.residenceProbe.scene.getObjectByName('kitchen-tap').children[0].visible));
  assert.match(await device.locator('.residence-plan-caption').textContent(), /キッチン.*水栓/);
  await capture(page, 'residence-spatial-kitchen-tap');
  const setWater = on => page.evaluate(on => window.residenceProbe.controls.find(section => section.id === 'kitchen-tap')
    .controls.find(control => control.id === 'flow').set(on), on);
  await setWater(false);
  await page.waitForFunction(() => document.querySelector('[data-ui-control="residence.control.kitchen-tap.flow"]').getAttribute('aria-pressed') === 'false');
  await setWater(true);
  await page.waitForFunction(() => document.querySelector('[data-ui-control="residence.control.kitchen-tap.flow"]').getAttribute('aria-pressed') === 'true');
  await tap.press('Space');
  assert.equal(await tap.getAttribute('aria-pressed'), 'false');
  await device.locator('[data-ui-back]').click();
  assert.ok(await button(directory, 'キッチンの水栓').evaluate(element => element === document.activeElement));
  await room.selectOption('');
  await uiControl(directory, 'residence.remote.category').selectOption('lighting');
  await button(directory, 'リビング・ダイニング').click();
  const lights = residenceDialog(page, 'リビング・ダイニング');
  const west = button(lights, 'ペンダント灯（西）');
  const tabPaths = [];
  const tabToWest = async () => {
    await page.mouse.move(4, 4);
    await lights.getByRole('heading', { name: 'リビング・ダイニング', exact: true }).focus();
    const path = [];
    for (let step = 0; step < 60; step++) {
      await page.keyboard.press('Tab');
      const target = await page.evaluate(() => document.activeElement?.getAttribute('data-ui-control'));
      path.push(target);
      if (target === 'residence.control.lighting-LD.LD-pendant-west') {
        tabPaths.push(path);
        return;
      }
    }
    assert.fail('Real Tab must reach the west fixture within the finite focus path');
  };
  await tabToWest();
  const lit = on => page.waitForFunction(on => {
    let amount;
    window.residenceProbe.scene.traverse(object => {
      if (object.material?.userData?.residenceFixtureId === 'LD-pendant-west') amount = object.material.emissiveIntensity;
    });
    return typeof amount === 'number' && (amount > 0) === on;
  }, on);
  const initialOn = await west.getAttribute('aria-pressed') === 'true';
  await button(lights, '一括点灯').hover();
  assert.ok(await west.evaluate(node => node === document.activeElement),
    'Hovering another control must retain the real keyboard target');
  const hoverPreview = { caption: await lights.locator('.residence-plan-caption').textContent(),
    markerCount: await lights.locator('.residence-plan-markers circle').count() };
  await page.keyboard.press('Space');
  assert.equal(await west.getAttribute('aria-pressed'), String(!initialOn));
  await lit(!initialOn);
  assert.equal(await lights.locator('.residence-plan-markers circle').count(), 1);
  assert.match(await lights.locator('.residence-plan-caption').textContent(), /ペンダント灯（西）/);
  pageEvidence.get(page).mixedInput = { hoverPreview, activatedControl: 'LD-pendant-west', tabPaths };
  await page.evaluate(() => window.residenceProbe.controls.find(section => section.id === 'lighting-LD')
    .controls.find(control => control.id === 'LD-pendant-west').set(true));
  await page.waitForFunction(() => document.querySelector('[data-ui-control="residence.control.lighting-LD.LD-pendant-west"]').getAttribute('aria-pressed') === 'true');
  await lit(true);
  const pendant = lights.locator('.residence-plan-markers circle');
  assert.equal(Number(await pendant.getAttribute('data-plan-east')), 15.36);
  assert.equal(Number(await pendant.getAttribute('data-plan-north')), 4.72);
  await capture(page, 'residence-spatial-pendant');
  await page.setViewportSize({ width: 375, height: 710 });
  await tabToWest();
  assert.ok(await west.evaluate(node => {
    const box = node.getBoundingClientRect();
    return node === document.activeElement && box.x >= 0 && box.y >= 0
      && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1;
  }), 'Real Tab scrolls the focused mobile control into the visible viewport');
  await capture(page, 'residence-spatial-pendant-mobile');
  await page.setViewportSize({ width: 320, height: 300 });
  await button(lights, '図を拡大').click();
  const expanded = residenceDialog(page, '平面図');
  await expanded.locator('[data-ui-close]').focus();
  await page.keyboard.press('Shift+Tab');
  const svgFocus = await expanded.evaluate(dialog => {
    const active = document.activeElement;
    const path = active?.querySelector('.residence-plan-floor');
    const groupStyle = active ? getComputedStyle(active) : null;
    const pathStyle = path ? getComputedStyle(path) : null;
    const box = path?.getBoundingClientRect();
    return { activeSvg: active instanceof SVGElement && dialog.contains(active),
      focusVisible: active?.matches(':focus-visible'), outlineStyle: groupStyle?.outlineStyle,
      stroke: pathStyle?.stroke, strokeWidth: Number.parseFloat(pathStyle?.strokeWidth ?? '0'),
      pathVisible: Boolean(box?.width && box?.height && pathStyle?.display !== 'none'
        && pathStyle?.visibility === 'visible' && Number(pathStyle?.opacity) > 0) };
  });
  if (screenshots) await writeFile(join(screenshots, 'residence-spatial-svg-focus.json'),
    JSON.stringify(svgFocus, null, 2));
  assert.ok(svgFocus.activeSvg && svgFocus.focusVisible && svgFocus.outlineStyle === 'none',
    'The keyboard-focused SVG room must suppress its outer outline');
  assert.ok(svgFocus.pathVisible && svgFocus.stroke?.replace(/\s/g, '') === 'rgb(159,51,8)' && svgFocus.strokeWidth > 0,
    'The visible room path must retain its red keyboard focus stroke');
  await capture(page, 'residence-spatial-pendant-expanded');
  await expanded.locator('[data-ui-back]').click();
  assert.ok(await button(lights, '図を拡大').evaluate(element => element === document.activeElement));
  assert.ok(await lights.evaluate(element => element.scrollWidth <= element.clientWidth));
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('canvas.coast-view').evaluate(element => element === document.activeElement));
  const previousDocument = await page.evaluate(() => {
    window.previousResidencePanel = document.querySelector('#exploration-ui-dialog [data-ui-control^="residence.control."]');
    return { timeOrigin: performance.timeOrigin };
  });
  await setTime(page, 'night');
  await travel(page, '中央展望デッキ', 'overlook', 'main-deck', 'night');
  await page.locator('.exploration-world').filter({ hasText: '丘陵展望台' }).waitFor({ state: 'attached' });
  assert.equal(await page.locator('[data-residence-plan], [data-ui-view^="device:"], [data-ui-control^="residence.control."]').count(), 0);
  const replacement = await page.evaluate(previous => ({
    newDocument: performance.timeOrigin !== previous.timeOrigin,
    oldPanelConnected: window.previousResidencePanel?.isConnected ?? null,
  }), previousDocument);
  assert.ok(replacement.newDocument || replacement.oldPanelConnected === false,
    'A full document navigation or in-place replacement must remove the old active residence UI');
  pageEvidence.get(page).worldReplacement = replacement;
  assert.deepEqual(errors, []);
});

test('the open foyer door lights the gallery floor with its own fixtures off', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);

  const canvas = page.locator('canvas').first();
  const view = { x: 11.90, z: -10.28, yaw: 0, pitch: -.46 };
  const reachDoor = { ...view, z: -11.22 };
  const area = [.38, .80, .25, .16];
  async function move(pose) {
    await page.evaluate(pose => window.residenceProbe.relocate(pose), pose);
    await page.waitForFunction(({ x, z }) => {
      const at = window.residenceProbe.camera;
      return at && Math.hypot(at.x - x, at.z - z) < .015;
    }, pose);
  }
  const leafAt = x => page.waitForFunction(x => {
    const door = window.residenceProbe.scene.getObjectByName('Foyer pocket door');
    return door && Math.abs(door.position.x - x) < .005;
  }, x);

  const gallery = await openResidenceDevice(page, '照明', '玄関ギャラリー');
  await button(gallery, '一括消灯').click();
  await gallery.locator('[data-ui-back]').click();
  const kitchen = await selectResidenceDevice(page, '照明', 'キッチン');
  await button(kitchen, '一括消灯').click();
  await kitchen.locator('[data-ui-back]').click();
  const foyer = await selectResidenceDevice(page, '照明', '玄関・前室');
  await button(foyer, '一括点灯').click();
  await page.keyboard.press('Escape');

  await move(view);
  await leafAt(9.298);
  const lit = await brightness(canvas, area);
  await capture(page, 'residence-spill-foyer-open', '.coast-ui { visibility: hidden; }');
  await move(reachDoor);
  await button(page, '玄関前室の引戸を閉める').click();
  await leafAt(11.056);
  await move(view);
  const shaded = await brightness(canvas, area);
  await capture(page, 'residence-spill-foyer-closed', '.coast-ui { visibility: hidden; }');
  assert.ok(lit.mean > shaded.mean + .8, JSON.stringify({ lit, shaded }));
  t.diagnostic(`Foyer spill brightness ${JSON.stringify({ lit: lit.mean, shaded: shaded.mean })}`);
  assert.deepEqual(errors, []);
});

test('theater mode sets RGB illumination and restores the normal living-room light settings', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await page.addInitScript(() => {
    const gl = WebGL2RenderingContext.prototype;
    const getLocation = gl.getUniformLocation;
    const setFloat = gl.uniform1f;
    const setColor = gl.uniform3f;
    const stateUniforms = new WeakSet();
    const tintUniforms = new WeakSet();
    window.theaterLight = {};
    gl.getUniformLocation = function (program, name) {
      const location = getLocation.call(this, program, name);
      if (location && name === 'residenceTheaterEnabled') stateUniforms.add(location);
      if (location && name === 'residenceTheaterTint') tintUniforms.add(location);
      return location;
    };
    gl.uniform1f = function (location, value) {
      if (stateUniforms.has(location)) window.theaterLight.on = value === 1;
      return setFloat.call(this, location, value);
    };
    gl.uniform3f = function (location, red, green, blue) {
      if (tintUniforms.has(location)) window.theaterLight.tint = [red, green, blue];
      return setColor.call(this, location, red, green, blue);
    };
  });
  await page.goto(`${origin}/?world=residence&place=living-theater&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.theaterLight.on === false);
  const living = await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  const toggle = living.getByRole('button', { name: 'シアター照明', exact: true });
  const tint = living.getByLabel('シアター照明の色', { exact: true });
  const west = living.getByRole('button', { name: 'ペンダント灯（西）', exact: true });
  const east = living.getByRole('button', { name: 'ペンダント灯（東）', exact: true });
  const allOff = living.getByRole('button', { name: '一括消灯', exact: true });
  const landscape = '.coast-ui { visibility: hidden; }';

  await west.click();
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  await toggle.focus();
  await toggle.press('Space');
  assert.equal(await west.isEnabled(), true);
  assert.equal(await east.isEnabled(), true);
  assert.equal(await east.getAttribute('aria-pressed'), 'false');
  assert.equal(await tint.inputValue(), '#ffb875');
  await living.locator('[data-ui-back]').click();
  const kitchen = await selectResidenceDevice(page, '照明', 'キッチン');
  const kitchenLight = kitchen.getByRole('button', { pressed: true }).first();
  await kitchenLight.waitFor();
  assert.equal(await kitchenLight.isEnabled(), true);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.theaterLight.on && window.theaterLight.tint[0] > window.theaterLight.tint[2]);
  await setQuality(page, 'high');
  await capture(page, 'residence-theater-rgb-warm', landscape);

  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  await tint.fill('#70bdff');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.theaterLight.on && window.theaterLight.tint[2] > window.theaterLight.tint[0]);
  await capture(page, 'residence-theater-rgb-blue', landscape);
  await setQuality(page, 'light');
  await setTime(page, 'day');
  await page.waitForFunction(() => window.theaterLight.on);
  await setTime(page, 'night');
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  assert.equal(await tint.inputValue(), '#70bdff');
  await west.click();
  assert.equal(await west.getAttribute('aria-pressed'), 'true');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  await toggle.click();
  assert.equal(await west.isEnabled(), true);
  assert.equal(await west.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'true');
  await toggle.click();
  await allOff.click();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.equal(await east.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.theaterLight.on === false);
  await capture(page, 'residence-theater-rgb-off', landscape);
  assert.deepEqual(errors, []);
});

test('closing the fusuma reduces street treble and adjoining-room reverb at a fixed hallway viewpoint', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&place=tea-room&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);
  await page.evaluate(() => window.residenceProbe.relocate({ x: 6.49, z: -5.62, yaw: Math.PI, pitch: 0 }));
  const close = button(page, '茶室の襖を閉める');
  await close.waitFor();
  await toggleSound(page, 'environment', { close: false, from: false });
  await expectSoundState(page, 'environment', true);
  await page.waitForFunction(() => {
    const probe = window.residenceProbe;
    return probe.roomSends[5]?.gain.value > .015 && probe.lowpassCutoffs().length >= 3
      && probe.lowpassCutoffs().every(value => value < 900);
  });
  const measure = () => page.evaluate(() => ({
    cutoffs: window.residenceProbe.lowpassCutoffs(),
    teaReverb: window.residenceProbe.roomSends[5].gain.value,
  }));
  const opened = await measure();
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await close.click();
  await page.waitForFunction(() => window.residenceProbe.roomSends[5].gain.value < .003);
  await page.waitForFunction(opened => window.residenceProbe.lowpassCutoffs()
    .some((value, i) => value < opened[i] - 18), opened.cutoffs);
  const closed = await measure();
  t.diagnostic(`Fusuma acoustic parameters ${JSON.stringify({ opened, closed })}`);
  await button(page, '茶室の襖を開ける').click();
  await page.waitForFunction(() => window.residenceProbe.roomSends[5].gain.value > .015);
  assert.deepEqual(errors, []);
});

test('the primary bedroom slider gates balcony access and the glass rail stops walking', { timeout }, async t => {
  const { page, errors } = await openResidence(t, 'primary-bedroom');
  const open = button(page, 'バルコニーの引戸を開ける');
  const close = button(page, 'バルコニーの引戸を閉める');
  const bedroom = await camera(page);
  assert.ok(Math.hypot(bedroom.x - 20.07, bedroom.z + 13.575) < 0.22,
    `Unexpected primary bedroom spawn ${JSON.stringify(bedroom)}`);
  await open.waitFor();
  await capture(page, 'residence-bedroom-night');
  await hold(page, 'a', () => page.waitForFunction(() => window.residenceProbe.camera.z < -14.84));
  await button(page, '主寝室のカーテンを閉める').click();
  await button(page, '主寝室のカーテンを開ける').waitFor();
  await page.evaluate(() => document.activeElement.blur());
  await hold(page, 'd', () => page.waitForFunction(() => window.residenceProbe.camera.z > -13.67));
  await open.waitFor();

  await toggleSound(page, 'environment', { close: false, from: false });
  await expectSoundState(page, 'environment', true);
  await page.waitForFunction(() => {
    const peak = window.residenceProbe.audioPeak();
    return peak > 0.0001 && peak < 0.98;
  });
  const traffic = uiControl(workspace(page), 'settings.sound.level.traffic');
  await traffic.fill('0');
  await page.waitForFunction(() => window.residenceProbe.audioPeak() < .000001);
  await traffic.fill('100');
  await page.waitForFunction(() => window.residenceProbe.audioPeak() > .0001);
  assert.equal(await page.evaluate(() => window.residenceProbe.contexts), 1);
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();

  async function walkEastTo(x) {
    await page.waitForFunction(limit => window.residenceProbe.camera.x > limit, x);
  }

  await hold(page, 'w', async () => {
    await walkEastTo(20.19);
    await moreMovementFrames(page);
  });
  const sill = await camera(page);
  assert.ok(sill.x < 20.7, `Walked through the closed slider at E=${sill.x}`);
  const closedCutoffs = await page.evaluate(() => window.residenceProbe.lowpassCutoffs());
  assert.ok(closedCutoffs.length >= 3 && closedCutoffs.every(cutoff => cutoff < 520),
    `Closed glass should attenuate the high frequencies: ${closedCutoffs}`);

  await page.keyboard.press('e');
  await open.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => window.residenceProbe.lowpassCutoffs()
    .filter(cutoff => cutoff > 1000).length >= 3);
  await hold(page, 'w', () => walkEastTo(20.61));
  await close.waitFor({ state: 'hidden' });
  await page.keyboard.press('e');
  await hold(page, 'w', () => walkEastTo(21.9));
  await close.waitFor({ state: 'hidden' });
  const balcony = await camera(page);
  assert.ok(Math.abs(balcony.y - bedroom.y) < 0.12, 'The balcony threshold should be flush');
  await capture(page, 'residence-balcony-night');

  await hold(page, 'w', async () => {
    await walkEastTo(22.35);
    await moreMovementFrames(page);
  });
  const rail = await camera(page);
  assert.ok(rail.x < 22.8 && Math.abs(rail.y - balcony.y) < 0.1,
    `The rail should stop walking at floor height: ${JSON.stringify(rail)}`);

  await hold(page, 's', () => page.waitForFunction(() => window.residenceProbe.camera.x < 20.12));
  await close.click();
  await open.waitFor();
  await page.waitForFunction(() => window.residenceProbe.lowpassCutoffs().every(cutoff => cutoff < 520));
  assert.equal(await page.evaluate(() => window.residenceProbe.contexts), 1);
  assert.deepEqual(errors, []);
});

test('captures the designed seated and balcony sightlines', { timeout, skip: !screenshots }, async t => {
  const { page, errors } = await createPage(t);
  const landscape = '.coast-ui { visibility: hidden; }';
  // The central sofa cushion is near E20/N1.30 and finishes at 0.50 m above the floor.
  let eye = { x: 20, y: 1.15, z: -1.30, yaw: 179.83, pitch: -17 };
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch();
    const source = await response.text();
    const prepare = 'this.world.prepareRender?.(';
    assert.ok(source.includes(prepare), 'The capture hook requires the exploration render preparation');
    assert.ok(source.includes('copyDesktopView(') && source.includes('this.desktopCamera'),
      'The fixed-view fixture requires the actual desktop presentation camera');
    const updateView = 'this.controls.updateDesktopView(';
    assert.equal(source.split(updateView).length - 1, 1,
      'The fixed-view fixture has one boundary after physics and before presentation, listener and rendering');
    // Draw the built scene from fixed review points on this screenshot page only.
    const { x, y, z, yaw, pitch } = eye;
    const pose = `this.camera.position.set(${x},${y},${z}),`
      + `this.camera.rotation.set(${pitch}*Math.PI/180,${yaw}*Math.PI/180,0),`;
    // Use the normal production copy/listener/render sequence for this existing fixed-view page.
    await route.fulfill({ response, body: source.replace(updateView, pose + updateView) });
  });

  async function loadView(place) {
    await page.goto(`${origin}/?world=residence&place=${place}`, { waitUntil: 'commit' });
    await page.waitForFunction(({ x, y, z }) => {
      const pose = window.residenceProbe.camera;
      return pose && Math.hypot(pose.x - x, pose.y - y, pose.z - z) < 0.001;
    }, eye);
  }

  async function captureDayNight(name, place = 'living-window') {
    await loadView(place);
    await setQuality(page, 'high');
    await capture(page, `${name}-night`, landscape);
    await setTime(page, 'day');
    await capture(page, `${name}-day`, landscape);
  }

  await captureDayNight('residence-south-window-seated');

  eye = { ...eye, pitch: -24 };
  await captureDayNight('residence-south-window-seated-down');

  eye = { x: 17.25, y: 1.65, z: -3.55, yaw: -141, pitch: -6 };
  await captureDayNight('residence-living-room');

  eye = { x: 21.94, y: 1.63, z: -12.94, yaw: -96, pitch: -38 };
  await captureDayNight('residence-balcony-street', 'primary-bedroom');

  eye = { x: 21.94, y: 1.63, z: -12.94, yaw: -72, pitch: -38 };
  await captureDayNight('residence-balcony-northeast', 'primary-bedroom');

  eye = { x: 21.89, y: 1.65, z: -0.42, yaw: 151, pitch: -26 };
  await captureDayNight('residence-southwest-window');
  assert.deepEqual(errors, []);
});

for (const simulatedXR of [false, true]) {
  test(`nearby water outlets switch directly without interrupting exploration (${simulatedXR ? 'XR' : 'desktop'})`,
    { timeout }, async t => {
      const { page, errors } = await openResidence(t, 'living-theater', true, simulatedXR);
      await page.waitForFunction(() => window.residenceProbe.relocate && window.residenceProbe.controls);
      const locations = [
        [14.52, -9.03, 'kitchen-tap'], [1.30, -8.30, 'ba-tub'], [1.14, -8.93, 'ba-vanity'],
        [4.38, -8.63, 'bb-shower'], [5.63, -9.00, 'bb-vanity'], [14.03, -15.01, 'mb-tub'],
        [14.50, -14.08, 'mb-shower'], [13.84, -12.81, 'mb-vanity'], [8.98, -10.96, 'wc-vanity'],
      ];
      const flow = id => page.evaluate(id => window.residenceProbe.controls.find(section => section.id === id)
        .controls.find(control => control.id === 'flow').get(), id);
      const rendered = id => page.evaluate(id => window.residenceProbe.scene.getObjectByName(id).children[0].visible, id);
      async function go(x, z) {
        await page.evaluate(({ x, z }) => window.residenceProbe.relocate({ x, z, yaw: 0, pitch: 0 }), { x, z });
        if (simulatedXR && await page.evaluate(() => !!window.xrFixture.session)) {
          await page.waitForFunction(({ x, z }) => {
            const fixture = window.xrFixture, eyes = Object.values(fixture.eyePoses);
            return !fixture.ui.open && fixture.ui.handheld.sceneInputReady && eyes.length === 2
              && Math.abs((eyes[0].x + eyes[1].x) / 2 - x) < .05
              && Math.abs((eyes[0].z + eyes[1].z) / 2 - z) < .05;
          }, { x, z });
        } else {
          await page.locator('canvas.coast-view').focus();
          await page.waitForFunction(({ x, z }) => Math.abs(window.residenceProbe.camera.x - x) < .05
            && Math.abs(window.residenceProbe.camera.z - z) < .05, { x, z });
        }
      }
      async function select(phase = 'click') {
        await page.evaluate(phase => window.xrFixture.mutate({ side: 'right',
          targetRaySpace: { position: { y: .7 } }, select: { phase } }), phase);
      }
      await go(locations[0][0], locations[0][1]);
      if (simulatedXR) {
        await startXR(page);
        await page.waitForFunction(() => window.xrFixture.ui?.handheld.sceneInputReady);
      }
      for (const [x, z, id] of locations) {
        await go(x, z);
        assert.equal(await flow(id), false);
        if (simulatedXR) await select();
        else {
          await button(page, `${await page.evaluate(id => window.residenceProbe.controls.find(section => section.id === id).title, id)}の水を出す`).waitFor();
          await page.keyboard.down('e');
          await page.keyboard.down('e');
          await page.keyboard.up('e');
        }
        assert.equal(await flow(id), true);
        assert.equal(await rendered(id), true);
        assert.equal(await workspace(page).isVisible(), false);
        if (simulatedXR) {
          assert.equal(await page.evaluate(() => window.xrFixture.ui.open), false);
          // A duplicate select for the same press cannot toggle the outlet twice.
          await select('start'); await select('commit'); await select('commit'); await select('end');
        } else await button(page, `${await page.evaluate(id => window.residenceProbe.controls.find(section => section.id === id).title, id)}の水を止める`).click();
        assert.equal(await flow(id), false);
        assert.equal(await rendered(id), false);
      }
      if (simulatedXR) {
        await go(14.52, -9.03);
        await select('start');
        await page.evaluate(() => window.xrFixture.mutate({ head: { tracked: false }, frames: 2 }));
        await page.evaluate(() => window.xrFixture.mutate({ head: { tracked: true }, frames: 2 }));
        await select('commit'); await select('end');
        await page.evaluate(() => window.xrFixture.mutate({ frames: 3 }));
        assert.equal(await flow('kitchen-tap'), false, 'Tracking loss retires the earlier scene press');
        await page.waitForFunction(() => window.xrFixture.ui.handheld.sceneInputReady);
        await select();
        assert.equal(await flow('kitchen-tap'), true, 'A new press works after tracking and neutral input recover');
        await select();
      } else {
        const remote = await openResidenceDevice(page, '家電・水栓', 'キッチンの水栓');
        const remoteFlow = button(remote, '水栓');
        assert.equal(await remoteFlow.getAttribute('aria-pressed'), 'false');
        await remoteFlow.click();
        await closeWorkspace(page);
        await go(14.52, -9.03);
        await page.keyboard.press('e');
        assert.equal(await flow('kitchen-tap'), false, 'Local input uses the same state after remote changes');
      }
      assert.equal(await workspace(page).isVisible(), false);
      assert.deepEqual(errors, []);
    });
}

test('nearby appliances open individual controls and start localized audio', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await exposeResidenceScene(page);
  await page.addInitScript(() => {
    const start = AudioBufferSourceNode.prototype.start;
    const connect = AudioBufferSourceNode.prototype.connect;
    const chimes = new WeakSet();
    window.residenceProbe.completionStarts = 0;
    AudioBufferSourceNode.prototype.connect = function (target, ...args) {
      const duration = this.buffer?.duration ?? 0;
      const completion = [3.44, .78].some(seconds => Math.abs(duration - seconds) < .01);
      if (!this.loop && completion && window.residenceProbe.firstFilters(target).length > 0) chimes.add(this);
      return connect.call(this, target, ...args);
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.loop) window.residenceProbe.loopStarts++;
      if (chimes.has(this)) window.residenceProbe.completionStarts++;
      return start.apply(this, args);
    };
  });
  await page.goto(`${origin}/?world=residence&place=living-theater&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);
  await page.evaluate(() => window.residenceProbe.relocate({ x: 13.48, z: -8.99, yaw: 0, pitch: 0 }));
  await button(page, '電子レンジを操作').waitFor();
  await toggleSound(page, 'environment', { close: false, from: false });
  await expectSoundState(page, 'environment', true);
  await page.waitForFunction(() => window.residenceProbe.loopStarts > 0);
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  const initialLoops = await page.evaluate(() => window.residenceProbe.loopStarts);
  const atStart = await camera(page);
  await page.keyboard.press('e');
  const microwave = residenceDialog(page, '電子レンジ');
  await microwave.waitFor();
  assert.equal(await currentView(page), 'device:microwave:local');
  assert.equal(await microwave.locator('[data-ui-back]').isVisible(), false);
  assert.equal(await microwave.locator('[data-residence-plan]').count(), 0);
  assert.equal(await microwave.locator('[data-ui-control="residence.remote.plan"]').count(), 0);
  assert.equal(await microwave.locator('[data-ui-control="nav.equipment"]').count(), 0);
  assert.equal(await microwave.getByRole('combobox').count(), 0);
  await page.keyboard.press('t');
  assert.equal(await currentView(page), 'device:microwave:local');
  await hold(page, 'd', () => moreMovementFrames(page));
  assert.deepEqual(await camera(page), atStart);
  await capture(page, 'residence-local-microwave');
  const addSeconds = microwave.getByRole('button', { name: '+10秒', exact: true });
  const addMinute = microwave.getByRole('button', { name: '+1分', exact: true });
  const heat = microwave.getByRole('button', { name: '加熱開始・再開', exact: true });
  const stopHeat = microwave.getByRole('button', { name: '停止', exact: true });
  await addSeconds.click();
  await microwave.getByText('00:10', { exact: true }).waitFor();
  await addMinute.click();
  await microwave.getByText('01:10', { exact: true }).waitFor();
  await microwave.getByRole('button', { name: '時間をリセット' }).click();
  await addSeconds.click();
  await heat.click();
  await microwave.getByText('加熱中', { exact: true }).waitFor();
  await page.waitForFunction(initial => window.residenceProbe.loopStarts > initial, initialLoops);
  await microwave.getByText(/^00:0[7-9]$/).waitFor();
  await stopHeat.click();
  await microwave.getByText('停止中', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.residenceProbe.completionStarts), 0);

  await button(microwave, '閉じる').click();
  await page.waitForFunction(() => document.activeElement?.matches('.coast-view'));
  await hold(page, 'd', () => page.waitForFunction(x => Math.abs(window.residenceProbe.camera.x - x) > .08, atStart.x));

  const kitchen = await openResidenceDevice(page, '家電・水栓', 'キッチンの水栓');
  const tap = button(kitchen, '水栓');
  await tap.click();
  assert.equal(await tap.getAttribute('aria-pressed'), 'true');
  await kitchen.locator('[data-ui-back]').click();
  await selectResidenceDevice(page, '家電・水栓', '電子レンジ');
  await microwave.getByText('停止中', { exact: true }).waitFor();
  await heat.click();
  await microwave.getByText('加熱完了', { exact: true }).waitFor();
  await page.waitForFunction(() => window.residenceProbe.completionStarts === 1);
  await microwave.locator('[data-ui-back]').click();
  await selectResidenceDevice(page, '家電・水栓', 'キッチンの水栓');
  assert.equal(await tap.getAttribute('aria-pressed'), 'true');
  await tap.click();
  assert.equal(await tap.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.residenceProbe.relocate({ x: 7.44, z: -8.55, yaw: Math.PI / 2, pitch: -.12 }));

  await button(page, '洗濯機（入口側）を操作').click();
  const washer = residenceDialog(page, '洗濯機（入口側）');
  assert.equal(await washer.locator('[data-ui-back]').isVisible(), false);
  assert.equal(await washer.locator('[data-residence-plan]').count(), 0);
  assert.equal(await washer.locator('[data-ui-control="residence.remote.plan"]').count(), 0);
  assert.equal(await washer.locator('[data-ui-control="nav.equipment"]').count(), 0);
  assert.equal(await button(washer, '加熱開始・再開').count(), 0);
  const mode = washer.getByRole('combobox', { name: '運転モード' });
  assert.deepEqual(await mode.locator('option').allTextContents(), ['洗浄', 'すすぎ', '脱水', '乾燥']);
  for (const selected of ['wash', 'rinse', 'dry', 'spin']) {
    await mode.selectOption(selected);
    assert.equal(await mode.inputValue(), selected);
  }
  const power = washer.getByRole('button', { name: '運転', exact: true });
  const addWashSeconds = washer.getByRole('button', { name: '+10秒', exact: true });
  const addWashMinute = washer.getByRole('button', { name: '+1分', exact: true });
  const subtractWashMinute = washer.getByRole('button', { name: '−1分', exact: true });
  const resetWash = washer.getByRole('button', { name: '標準時間に戻す', exact: true });
  await washer.getByText('待機中・設定 00:22', { exact: true }).waitFor();
  await addWashMinute.click();
  await washer.getByText('待機中・設定 01:22', { exact: true }).waitFor();
  await resetWash.click();
  await addWashSeconds.click();
  await washer.getByText('待機中・設定 00:32', { exact: true }).waitFor();
  const loopsBeforeWasher = await page.evaluate(() => window.residenceProbe.loopStarts);
  await power.click();
  await washer.getByText(/脱水中/).waitFor();
  assert.ok(await mode.isDisabled());
  assert.ok(await addWashSeconds.isDisabled());
  assert.ok(await resetWash.isDisabled());
  await page.waitForFunction(initial => window.residenceProbe.loopStarts > initial, loopsBeforeWasher);
  await power.click();
  await washer.getByText(/停止中/).waitFor();
  assert.ok(await mode.isEnabled());
  await addWashMinute.click();
  await washer.getByText(/停止中・残り 01:/).waitFor();
  assert.equal(await page.evaluate(() => window.residenceProbe.completionStarts), 1);
  await resetWash.click();
  await washer.getByText('停止中・残り 00:22', { exact: true }).waitFor();
  await subtractWashMinute.click();
  await washer.getByText('停止中・残り 00:10', { exact: true }).waitFor();
  await capture(page, 'residence-washer-adjustment');
  await button(washer, '閉じる').click();
  const otherWasher = await openResidenceDevice(page, '家電・水栓', '洗濯機（奥側）');
  await otherWasher.getByText('待機中・設定 00:40', { exact: true }).waitFor();
  await otherWasher.locator('[data-ui-back]').click();
  await selectResidenceDevice(page, '家電・水栓', '洗濯機（入口側）');
  await power.click();
  await washer.getByText('完了', { exact: true }).waitFor();
  await page.waitForFunction(() => window.residenceProbe.completionStarts === 2);
  await page.keyboard.press('Escape');
  await washer.waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
});

test('the foyer pocket door closes locally while the gallery, living room and kitchen remain open', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await page.addInitScript(() => {
    const dryGains = new WeakMap();
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (destination, ...args) {
      if (this instanceof BiquadFilterNode && destination instanceof GainNode && !dryGains.has(this)) {
        dryGains.set(this, destination.gain);
      }
      return connect.call(this, destination, ...args);
    };
    window.foyerTrafficGains = () => [...window.residenceProbe.trafficFilters]
      .map(filter => dryGains.get(filter)?.value ?? 0);
  });
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&time=day`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);
  const open = button(page, '玄関前室の引戸を開ける');
  const close = button(page, '玄関前室の引戸を閉める');
  const waitForLeaf = opened => page.waitForFunction(expected => {
    const leaf = window.residenceProbe.scene.getObjectByName('Foyer pocket door');
    return leaf && Math.abs(leaf.position.x - expected) < .005;
  }, opened ? 9.298 : 11.056);
  const foyer = { x: 11.90, z: -12.94, yaw: Math.PI, pitch: -.04 };
  const gallery = { x: 11.90, z: -11.22, yaw: 0, pitch: -.04 };
  async function relocate(pose) {
    await page.evaluate(pose => window.residenceProbe.relocate(pose), pose);
    await page.waitForFunction(({ x, z }) => {
      const at = window.residenceProbe.camera;
      return at && Math.hypot(x - at.x, z - at.z) < .015;
    }, pose);
  }
  const landscape = '.coast-ui { visibility: hidden; }';
  async function walkAcrossLivingBoundary() {
    await relocate({ x: 11.90, z: -7.72, yaw: -Math.PI / 2, pitch: 0 });
    await hold(page, 'w', () => page.waitForFunction(() => window.residenceProbe.camera.x > 13.14));
    for (const x of [11.35, 11.90, 12.45, 13.25, 14.05, 15.5, 16.9]) {
      await relocate({ x, z: -7.12, yaw: Math.PI, pitch: 0 });
      await hold(page, 'w', () => page.waitForFunction(x => {
        const pose = window.residenceProbe.camera;
        return pose.z > -6.27 && Math.abs(pose.x - x) < .045 && Math.abs(pose.y - 1.65) < .04;
      }, x));
    }
  }

  await relocate(foyer);
  await close.waitFor();
  await waitForLeaf(true);
  await relocate({ ...foyer, z: -14.75, pitch: -.11 });
  await capture(page, 'foyer-door-open', landscape);
  await relocate(foyer);
  await toggleSound(page, 'environment', { close: false, from: false });
  await closeWorkspace(page);
  await page.locator('canvas.coast-view').focus();
  await page.waitForFunction(() => window.foyerTrafficGains().some(gain => gain > .0002));
  await moreMovementFrames(page);
  const openGains = await page.evaluate(() => window.foyerTrafficGains());
  await relocate({ ...foyer, z: -12.10 });
  await close.waitFor();
  await page.keyboard.press('e');
  await open.waitFor();
  await moreMovementFrames(page);
  const pausedEast = await page.evaluate(() => window.residenceProbe.scene.getObjectByName('Foyer pocket door').position.x);
  assert.ok(pausedEast + 1.688 <= foyer.x - .24, JSON.stringify(pausedEast));
  await relocate(foyer);
  await waitForLeaf(false);
  await page.waitForFunction(opened => window.foyerTrafficGains()
    .some((gain, index) => opened[index] > .0002 && gain < opened[index] * .38), openGains);
  const closedGains = await page.evaluate(() => window.foyerTrafficGains());
  const index = openGains.findIndex((gain, i) => gain > .0002 && closedGains[i] < gain * .38);
  t.diagnostic(`Foyer traffic dry gain ${JSON.stringify({ open: openGains[index], closed: closedGains[index] })}`);
  await relocate({ ...foyer, z: -14.75, pitch: -.11 });
  await capture(page, 'foyer-door-closed', landscape);
  await relocate(foyer);
  await hold(page, 'w', async () => {
    await page.waitForFunction(() => window.residenceProbe.camera.z > -12.69);
    await moreMovementFrames(page);
    const pose = await camera(page);
    assert.ok(pose.z < -12.36 && pose.z > -12.58, JSON.stringify(pose));
  });
  await open.click();
  await waitForLeaf(true);
  await hold(page, 'w', () => page.waitForFunction(() => window.residenceProbe.camera.z > -11.55));
  await relocate(gallery);
  await page.keyboard.press('e');
  await waitForLeaf(false);
  await relocate({ ...gallery, z: -9.50, pitch: -.11 });
  await capture(page, 'foyer-door-gallery-side', landscape);
  await walkAcrossLivingBoundary();
  await relocate(gallery);
  await page.keyboard.press('e');
  await waitForLeaf(true);
  await hold(page, 'w', () => page.waitForFunction(() => window.residenceProbe.camera.z < -12.68));
  await walkAcrossLivingBoundary();
  await relocate({ x: 9.94, z: -5.72, yaw: 0, pitch: 0 });
  await hold(page, 'w', () => page.waitForFunction(() => window.residenceProbe.camera.z < -7.14));
  assert.deepEqual(errors, []);
});

test('nearby lighting controls switch a zone or one lamp without opening the residence menu', { timeout }, async t => {
  const { page, errors } = await createPage(t);
  await exposeResidenceScene(page);
  await page.goto(`${origin}/?world=residence&time=night`, { waitUntil: 'commit' });
  await page.waitForFunction(() => window.residenceProbe.relocate);

  const dialog = workspace(page);
  const living = residenceDialog(page, 'リビング・ダイニング');
  const study = residenceDialog(page, '書斎05');
  const tea = residenceDialog(page, '茶室04');
  const table = living.getByRole('button', { name: 'ソファ横のランプ', exact: true });
  const pendant = living.getByRole('button', { name: 'ペンダント灯（東）', exact: true });
  const theater = living.getByRole('button', { name: 'シアター照明', exact: true });
  const nightLight = living.getByRole('button', { name: '常夜灯', exact: true });
  const desk = study.getByRole('button', { name: 'デスクライト', exact: true });
  const lantern = tea.getByRole('button', { name: '行灯', exact: true });
  const canvas = page.locator('canvas.coast-view');
  const landscape = '.coast-ui { visibility: hidden; }';
  const go = pose => page.evaluate(pose => window.residenceProbe.relocate(pose), pose);
  const pressed = (control, on) => control.and(dialog.getByRole('button', { pressed: on })).waitFor();
  const light = (id, on) => page.waitForFunction(({ id, on }) => {
    let amount;
    window.residenceProbe.scene.traverse(object => {
      if (object.material?.userData?.residenceFixtureId === id) amount = object.material.emissiveIntensity;
    });
    return typeof amount === 'number' && (amount > 0) === on;
  }, { id, on });

  await go({ x: 11.65, z: -4.78, yaw: Math.PI / 2, pitch: -.35 });
  await button(page, 'リビング・ダイニングの照明を一括消灯').waitFor();
  await page.keyboard.press('e');
  await button(page, 'リビング・ダイニングの照明を一括点灯').waitFor();
  assert.equal(await dialog.isVisible(), false);
  await light('LD-table', false);
  await light('LD-pendant-east', false);
  await light('K-strip-east', true);
  await button(page, 'リビング・ダイニングの照明を一括点灯').click();
  await light('LD-table', true);
  await light('LD-pendant-east', true);

  await go({ x: 17.97, z: -1.55, yaw: Math.PI, pitch: -.72 });
  await button(page, 'ソファ横のランプを消す').click();
  await light('LD-table', false);
  await light('LD-pendant-east', true);
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  await pressed(table, false);
  await pressed(pendant, true);
  await pressed(nightLight, true);

  await pendant.click();
  await theater.click();
  assert.equal(await table.isEnabled(), true);
  assert.equal(await pendant.isEnabled(), true);
  await pressed(pendant, false);
  await page.keyboard.press('Escape');

  await go({ x: 11.65, z: -4.78, yaw: Math.PI / 2, pitch: -.35 });
  await button(page, 'リビング・ダイニングの照明を一括点灯').waitFor();
  await page.keyboard.press('e');
  await light('LD-pendant-east', true);
  assert.equal(await dialog.isVisible(), false);
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  await pressed(theater, true);
  await pressed(pendant, true);
  await pressed(nightLight, true);
  await nightLight.click();
  await pressed(nightLight, false);
  await page.waitForFunction(() => {
    const fixture = window.residenceProbe.scene.getObjectByName('Residence light fixture LD-night');
    return fixture && fixture.material.isMeshStandardMaterial === true;
  });
  await page.keyboard.press('Escape');
  await button(page, 'リビング・ダイニングの照明を一括消灯').click();
  await light('LD-pendant-east', false);

  await go({ x: 17.97, z: -1.55, yaw: Math.PI, pitch: -.72 });
  await button(page, 'ソファ横のランプを点ける').waitFor();
  const dark = await brightness(canvas, [.29, .44, .42, .39]);
  await capture(page, 'residence-local-light-theater-off', landscape);
  await page.keyboard.press('e');
  await light('LD-table', true);
  await light('LD-pendant-east', false);
  const lit = await brightness(canvas, [.29, .44, .42, .39]);
  assert.ok(lit.mean > dark.mean + 1, JSON.stringify({ dark, lit }));
  await capture(page, 'residence-local-light-theater-table', landscape);
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  await pressed(theater, true);
  await pressed(table, true);
  await table.click();
  await pendant.click();
  await pressed(pendant, true);
  await pressed(theater, true);
  await page.keyboard.press('Escape');
  await light('LD-pendant-east', true);
  await button(page, 'ソファ横のランプを点ける').waitFor();
  await button(page, 'ソファ横のランプを点ける').click();
  await light('LD-table', true);
  await openResidenceDevice(page, '照明', 'リビング・ダイニング');
  await theater.click();
  await pressed(table, false);
  await pressed(pendant, false);
  await pressed(nightLight, true);
  await page.keyboard.press('Escape');
  await light('LD-table', false);

  await go({ x: 12.72, z: -1.27, yaw: Math.PI / 2, pitch: -.18 });
  await button(page, 'フロアランプを消す').click();
  await light('LD-floor', false);

  await go({ x: 6.20, z: -3.414, yaw: -Math.PI / 2, pitch: -.8 });
  await button(page, '行灯を消す').click();
  await light('04-alcove', true);
  await openResidenceDevice(page, '照明', '茶室04');
  await pressed(lantern, false);
  await page.keyboard.press('Escape');

  await go({ x: 8.63, z: -2.025, yaw: Math.PI / 2, pitch: -.54 });
  await button(page, 'デスクライトを消す').click();
  await light('05-desk', false);
  await light('05-reading', true);
  await openResidenceDevice(page, '照明', '書斎05');
  await pressed(desk, false);
  await desk.click();
  await page.keyboard.press('Escape');
  await button(page, 'デスクライトを消す').waitFor();
  await light('05-desk', true);

  await go({ x: 10.68, z: -4.42, yaw: 0, pitch: -.35 });
  await button(page, '書斎05の照明を一括消灯').click();
  await light('05-reading', false);
  await light('05-desk', false);
  assert.equal(await dialog.isVisible(), false);

  await go({ x: 7.24, z: -2.025, yaw: -Math.PI / 2, pitch: -.54 });
  await page.waitForFunction(() => window.residenceProbe.camera.x < 7.30);
  assert.equal(await button(page, 'デスクライトを点ける').isVisible(), false);

  await go({ x: 19.77, z: -14.53, yaw: 0, pitch: -.7 });
  await button(page, 'ベッド脇のランプ（東）を消す').click();
  await light('01-bed-east', false);
  await light('01-bed-west', true);
  assert.deepEqual(errors, []);
});


for (const simulatedXR of [false, true]) {
  test(`residence furniture admits the balcony chair through its real slider and retains the pot and rail (${simulatedXR ? 'XR' : 'desktop'})`,
    { timeout }, async t => {
      const { page, errors } = await openResidence(t, 'primary-bedroom', false, simulatedXR);
      assert.equal(await workspace(page).isVisible(), false);
      await page.locator('canvas.coast-view').focus();
      if (simulatedXR) {
        await startXR(page);
        await page.waitForFunction(() => window.xrFixture.ui?.open === false
          && window.xrFixture.ui.handheld?.rearming === false
          && window.xrFixture.eyePoses[0] && window.xrFixture.eyePoses[320]);
        await page.evaluate(() => window.xrFixture.mutate({ head: { x: .10, z: .08 } }));
      }
      const admission = simulatedXR ? await page.evaluate(() => {
        const fixture = window.xrFixture, ui = fixture.ui, hand = ui.handheld;
        return { frames: fixture.frames, open: ui.open, rearming: hand.rearming,
          sceneInputReady: hand.sceneInputReady, inputEpoch: hand.inputEpoch,
          presentationEpoch: hand.presentationEpoch, rawHead: { ...fixture.head } };
      }) : null;
      await page.evaluate(xr => {
        const trace = window.residenceProbe.furnitureTrace = { active: true, points: [], xr };
        const sample = () => {
          if (!trace.active) return;
          const fixture = window.xrFixture;
          const eyes = xr ? [fixture.eyePoses[0], fixture.eyePoses[320]] : null;
          const p = eyes ? [0, 1, 2].map((_, i) => (eyes[0][['x', 'y', 'z'][i]] + eyes[1][['x', 'y', 'z'][i]]) / 2)
            : ['x', 'y', 'z'].map(axis => window.residenceProbe.camera[axis]);
          const yaw = eyes ? eyes[0].yaw - fixture.head.yaw : 0;
          const body = eyes ? [p[0] - Math.cos(yaw) * fixture.head.x - Math.sin(yaw) * fixture.head.z,
            p[1], p[2] + Math.sin(yaw) * fixture.head.x - Math.cos(yaw) * fixture.head.z] : p.slice();
          trace.current = { head: p, body };
          if (trace.points.length < 2400) trace.points.push(trace.current);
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
            direction * (window.residenceProbe.furnitureTrace.current.body[axis] - threshold) > 0,
          { axis, threshold, direction });
          if (settle) {
            await moreMovementFrames(page);
            const first = await page.evaluate(() => window.residenceProbe.furnitureTrace.current);
            await moreMovementFrames(page);
            const last = await page.evaluate(() => window.residenceProbe.furnitureTrace.current);
            assert.ok(Math.hypot(last.body[0] - first.body[0], last.body[2] - first.body[2]) < .025,
              'the retained boundary stops ongoing input');
          }
        } finally {
          if (simulatedXR) await page.evaluate(() => window.xrFixture.mutate({ side: 'left', axes: [0, 0], frames: 1 }));
          else await page.keyboard.up(key);
        }
      }
      await move('w', [0, -1], 0, 20.19, 1, true);
      const closed = await page.evaluate(() => window.residenceProbe.furnitureTrace.current);
      assert.ok(closed.head[0] < 20.7, 'the closed real slider stops entry');
      if (simulatedXR) {
        await page.evaluate(() => window.xrFixture.mutate({ side: 'right',
          targetRaySpace: { position: { y: .7 } }, select: true }));
      } else await page.keyboard.press('e');
      await button(page, 'バルコニーの引戸を開ける').waitFor({ state: 'hidden' });
      await move('w', [0, -1], 0, simulatedXR ? 21.24 : 21.10, 1);
      await move('a', [-1, 0], 2, -15, -1);
      const start = await page.evaluate(() => window.residenceProbe.furnitureTrace.points.length);
      await move('w', [0, -1], 0, 21.98, 1);
      const chair = await page.evaluate(start => window.residenceProbe.furnitureTrace.points.slice(start), start);
      assert.ok(chair.some(({ body }) => body[0] > 21.25 && body[0] < 21.65 && Math.abs(body[2] + 15) < .18),
        'the body crosses the balcony chair footprint');
      for (const { body } of chair) assert.ok(Math.abs(body[1] - 1.65 - residenceFloorHeight(body[0], body[2])) < .04,
        'the chair does not raise the body above the sloped balcony floor');
      await move('w', [0, -1], 0, 22.35, 1, true);
      const rail = await page.evaluate(() => window.residenceProbe.furnitureTrace.current);
      assert.ok(rail.head[0] < 22.8, 'the glass rail still stops the rendered head');
      await move('s', [0, 1], 0, 21.725, -1);
      await move('d', [1, 0], 2, -12.8, 1, true);
      const pot = await page.evaluate(() => window.residenceProbe.furnitureTrace.current);
      assert.ok(pot.head[2] < -12.3, 'the retained balcony pot stops the approach');
      await page.evaluate(() => { window.residenceProbe.furnitureTrace.active = false; });
      if (screenshots) {
        await writeFile(join(screenshots, `residence-furniture-${simulatedXR ? 'xr' : 'desktop'}.json`),
          JSON.stringify({ simulatedXR, admission, closed, chair, rail, pot }, null, 2));
        await capture(page, `residence-furniture-${simulatedXR ? 'xr' : 'desktop'}`);
      }
      assert.deepEqual(errors, []);
    });
}
