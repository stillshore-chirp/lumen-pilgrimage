import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { launchPCVR, parsePCVROptions, pcvrChromeOptions } from './pcvr-chrome.mjs';
import { startPCVR } from './pcvr-start.mjs';

const options = args => parsePCVROptions(args, 'win32');

test('usual Windows entry reuses dedicated compatibility ownership and forwards the native-layer comparison', async () => {
  const calls = [], handle = { close() {}, closed: Promise.resolve() };
  const io = { platform: 'win32', launchWindows: async value => { calls.push(value); return handle; },
    preview: () => { throw new Error('Windows must not open the default browser'); } };
  assert.equal(await startPCVR([], io), handle);
  assert.deepEqual(calls[0], { serve: true, nativeLayers: false, url: 'http://127.0.0.1:4173/?vr=pc' });
  assert.equal(await startPCVR(['--native-layers'], io), handle);
  assert.equal(calls[1].nativeLayers, true);
  await assert.rejects(startPCVR(['--url=http://outside.example/'], io), error => error.code === 'INVALID_URL');
  assert.equal(calls.length, 2, 'invalid arguments never acquire Windows resources');
});

test('non-Windows usual entry retains strict loopback/default-browser behavior and waits for its own server close', async () => {
  const events = new EventEmitter(), calls = [];
  let releaseClose, ended = false;
  const handle = await startPCVR([], { platform: 'darwin', events, notify() {},
    launchWindows: () => { throw new Error('No Windows launcher on this platform'); },
    preview: async settings => {
      calls.push(settings);
      if (settings.preview.open) calls.push('auto-open');
      return { close: () => new Promise(resolve => { releaseClose = resolve; }) };
    } });
  assert.deepEqual(calls[0].preview, { host: '127.0.0.1', port: 4173, strictPort: true, open: '/?vr=pc' });
  assert.deepEqual(calls.slice(1), ['auto-open'], 'Vite alone opens the configured URL once');
  handle.closed.then(() => { ended = true; }); events.emit('SIGINT');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ended, false); releaseClose(); await handle.closed;
  assert.equal(ended, true); assert.equal(events.listenerCount('SIGTERM'), 0);
});

test('non-Windows preview conflict does not open a browser or stop an existing server', async () => {
  const events = new EventEmitter(); let opened = false;
  await assert.rejects(startPCVR([], { platform: 'linux', events, notify() {},
    preview: async () => { throw new Error('PRIVATE_FAILURE'); },
    launchWindows: () => { opened = true; } }), error => error.code === 'PREVIEW_START_FAILED' && !error.message.includes('PRIVATE_FAILURE'));
  assert.equal(opened, false); assert.equal(events.listenerCount('SIGINT'), 0);
});

test('non-Windows startup interruption closes the late preview even if Vite already auto-opened its URL', async () => {
  const events = new EventEmitter(); let opens = 0, closes = 0;
  await assert.rejects(startPCVR([], { platform: 'linux', events, notify() {}, preview: async settings => {
    events.emit('SIGINT');
    if (settings.preview.open) opens++;
    return { close: async () => { closes++; } };
  } }), error => error.code === 'STARTUP_CANCELLED');
  assert.equal(opens, 1); assert.equal(closes, 1); assert.equal(events.listenerCount('SIGTERM'), 0);
});
function fixture({ projection = false, fail = '', interruptDuringLaunch = false } = {}) {
  const events = new EventEmitter(), browser = new EventEmitter(), page = new EventEmitter();
  const calls = [], notices = [];
  let connected = true, pageClosed = false, serverCloses = 0, browserCloses = 0;
  browser.on('disconnected', () => { connected = false; });
  page.on('close', () => { pageClosed = true; });
  page.isClosed = () => pageClosed;
  browser.close = async () => { browserCloses++; connected = false; browser.emit('disconnected'); };
  browser.isConnected = () => connected;
  browser.newContext = async settings => {
    calls.push(['context', settings]);
    return { newPage: async () => page };
  };
  page.route = async url => { calls.push(['route', url]); };
  page.unroute = async url => { calls.push(['unroute', url]); };
  page.goto = async url => { calls.push(['goto', url]); if (fail === 'page') throw new Error('PRIVATE_DETAIL'); };
  page.evaluate = async () => ({ secure: true, xr: true, baseLayer: true, projection });
  const io = { events, notify: message => notices.push(message),
    preview: async config => { calls.push(['preview', config]); if (fail === 'port') throw new Error('PRIVATE_DETAIL');
      return { close: async () => { serverCloses++; } }; },
    checkServer: async url => { calls.push(['server-check', url]); return fail !== 'server'; },
    launch: async settings => {
      calls.push(['launch', settings]);
      if (fail === 'launch') throw new Error('PRIVATE_DETAIL');
      if (interruptDuringLaunch) events.emit('SIGINT');
      return browser;
    } };
  return { io, calls, notices, events, page, browser, counts: () => ({ serverCloses, browserCloses }) };
}

test('only loopback HTTP and explicit launcher options are accepted; PCVR query survives custom local paths', () => {
  for (const address of ['https://127.0.0.1:4173/', 'http://example.com/', 'http://127.0.0.1.evil.test/',
    'http://user:pass@127.0.0.1/', 'file:///C:/secret', 'http://0.0.0.0/', 'http://127.0.0.1\\@example.com/']) {
    assert.throws(() => options([`--url=${address}`]), error => error.code === 'INVALID_URL');
  }
  assert.throws(() => options(['--no-sandbox']), error => error.code === 'INVALID_ARGUMENT');
  assert.throws(() => options(['--serve', '--serve']), error => error.code === 'INVALID_ARGUMENT');
  assert.throws(() => options(['--serve', '--url=http://localhost:5000/']), error => error.code === 'SERVER_URL_MISMATCH');
  assert.throws(() => parsePCVROptions([], 'linux'), error => error.code === 'WINDOWS_REQUIRED');
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    const value = new URL(options([`--url=http://${host}:5000/play?world=residence&vr=wrong`]).url);
    assert.equal(value.hostname, host); assert.equal(value.pathname, '/play'); assert.equal(value.searchParams.get('world'), 'residence');
    assert.equal(value.searchParams.get('vr'), 'pc');
  }
});

test('dedicated installed Chrome preserves GPU and sandbox; native-layer comparison removes only compatibility flag', () => {
  const compatibility = pcvrChromeOptions(false), native = pcvrChromeOptions(true);
  assert.equal(compatibility.channel, 'chrome'); assert.equal(compatibility.headless, false); assert.equal(compatibility.chromiumSandbox, true);
  assert.ok(compatibility.args.includes('--enable-gpu'));
  assert.ok(compatibility.args.some(value => value.startsWith('--disable-blink-features=') && value.includes('WebXRLayersCommon')));
  assert.deepEqual(native.args, ['--enable-gpu']);
  assert.equal(Object.hasOwn(compatibility, 'userDataDir'), false);
  assert.ok(!compatibility.args.some(value => /no-sandbox|disable-gpu|user-data-dir|remote-debugging|ignore-certificate/i.test(value)));
});

test('owned preview is strict and closes once when the owned Chrome window closes', async () => {
  const f = fixture(), handle = await launchPCVR(options(['--serve']), f.io);
  const preview = f.calls.find(([name]) => name === 'preview')[1];
  assert.deepEqual(preview.preview, { host: '127.0.0.1', port: 4173, strictPort: true, open: false });
  assert.deepEqual(f.calls.find(([name]) => name === 'context')[1], { viewport: null });
  assert.equal(f.calls.filter(([name]) => name === 'goto').length, 2, 'preflight precedes any game UI');
  f.page.emit('close'); await handle.closed; await handle.close();
  assert.deepEqual(f.counts(), { serverCloses: 1, browserCloses: 1 });
  assert.equal(f.events.listenerCount('SIGINT'), 0);
});

test('browser-only reuses supplied server and never acquires or closes it; SIGINT closes only owned browser', async () => {
  const f = fixture(), handle = await launchPCVR(options([]), f.io);
  assert.ok(!f.calls.some(([name]) => name === 'preview'));
  f.events.emit('SIGINT'); await handle.closed;
  assert.deepEqual(f.counts(), { serverCloses: 0, browserCloses: 1 });
});

test('closed waits for owned preview asynchronous port release, including repeated close requests', async () => {
  const f = fixture(); let releaseServer, closeCompleted = false, closeRequests = 0;
  f.io.preview = async () => ({ close: () => {
    closeRequests++; return new Promise(resolve => { releaseServer = resolve; });
  } });
  const handle = await launchPCVR(options(['--serve']), f.io);
  handle.closed.then(() => { closeCompleted = true; });
  const closing = handle.close();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(closeCompleted, false); assert.equal(closeRequests, 1);
  const repeated = handle.close(); releaseServer(); await closing; await repeated; await handle.closed;
  assert.equal(closeCompleted, true); assert.equal(closeRequests, 1);
});

test('API exposure mismatch prevents loading game UI and cleans up both owned resources', async () => {
  const f = fixture({ projection: true });
  await assert.rejects(launchPCVR(options(['--serve']), f.io), error => error.code === 'COMPATIBILITY_UNAVAILABLE');
  assert.equal(f.calls.filter(([name]) => name === 'goto').length, 1);
  assert.deepEqual(f.counts(), { serverCloses: 1, browserCloses: 1 });
  const native = fixture({ projection: true }), handle = await launchPCVR(options(['--native-layers']), native.io);
  assert.equal(native.calls.filter(([name]) => name === 'goto').length, 2); await handle.close();
});

for (const [fail, code, browsers, servers] of [['port', 'PREVIEW_START_FAILED', 0, 0], ['server', 'SERVER_UNAVAILABLE', 0, 1],
  ['launch', 'CHROME_START_FAILED', 0, 1], ['page', 'PAGE_LOAD_FAILED', 1, 1]]) {
  test(`${fail} failure preserves ownership and returns a fixed failure without private exception detail`, async () => {
    const f = fixture({ fail });
    await assert.rejects(launchPCVR(options(['--serve']), f.io), error => error.code === code && !error.message.includes('PRIVATE_DETAIL'));
    assert.deepEqual(f.counts(), { serverCloses: servers, browserCloses: browsers });
    assert.equal(f.events.listenerCount('SIGTERM'), 0);
  });
}

test('interrupt during asynchronous startup prevents game navigation and releases late-acquired browser', async () => {
  const f = fixture({ interruptDuringLaunch: true });
  await assert.rejects(launchPCVR(options(['--serve']), f.io), error => error.code === 'STARTUP_CANCELLED');
  assert.ok(!f.calls.some(([name]) => name === 'goto'));
  assert.deepEqual(f.counts(), { serverCloses: 1, browserCloses: 1 });
});

test('startup page close or browser disconnect cannot return success or retain owned preview', async t => {
  for (const terminal of ['page-close-on-game-load', 'browser-disconnect-on-game-load', 'already-closed-page', 'disconnect-during-page-acquisition']) {
    await t.test(terminal, async () => {
      const f = fixture();
      if (terminal === 'already-closed-page') f.page.emit('close');
      if (terminal === 'disconnect-during-page-acquisition') {
        f.browser.newContext = async () => ({ newPage: async () => {
          f.browser.emit('disconnected'); return f.page;
        } });
      } else {
        const goto = f.page.goto;
        f.page.goto = async url => {
          await goto(url);
          if (url.includes('__lumen_pcvr_launcher_check__')) return;
          if (terminal === 'page-close-on-game-load') f.page.emit('close');
          if (terminal === 'browser-disconnect-on-game-load') f.browser.emit('disconnected');
        };
      }
      await assert.rejects(launchPCVR(options(['--serve']), f.io), error => error.code === 'STARTUP_CANCELLED');
      assert.deepEqual(f.counts(), { serverCloses: 1, browserCloses: 1 });
      assert.equal(f.events.listenerCount('SIGINT'), 0);
      assert.ok(!f.notices.some(message => message.includes('開きました')), 'closed startup must not report readiness');
    });
  }
});
