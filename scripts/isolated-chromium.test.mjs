import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import config from '../vite.config.mjs';
import { runInNewContext } from 'node:vm';
import { chromium as driver } from 'playwright';
import { chromium, simulatePointerLock } from './isolated-chromium.mjs';
import { instrumentApp, observeApp, prepareRender } from './app-observation.mjs';

test('observation retains the actual loader and signal and rejects ambiguous markers', () => {
  const frame = prepareRender + 'a,b)';
  for (const factory of ['case "coast":return {id:"coast",world:await Z.create({signal})}',
    'coast:async a=>({id:"coast",world:await b3.create({signal:a})})']) {
    const source = factory + ';' + frame;
    const { body, record } = instrumentApp(source, 'probe(this),', true);
    assert.equal(record.factoryCount, 1);
    assert.equal(record.renderCount, 1);
    assert.notEqual(record.originalSha256, record.observationSha256);
    assert.ok(body.includes('observeBuild(()=>' + factory.match(/await (.+?\}\))/)[1] + ')'));
    assert.ok(body.endsWith('probe(this),' + frame));
    for (const drift of [factory, frame, factory + source, source + frame]) {
      assert.equal(instrumentApp(drift, 'probe(this),', true).body, undefined);
    }
  }
});

test('observation reports drift without leaving navigation waiting or replacing the application', async () => {
  let check, intercept, result;
  await observeApp({ after(fn) { check = fn; } }, { route(_, fn) { intercept = fn; } }, 'observe(),');
  assert.throws(check, /BUNDLE_NOT_SEEN/);
  const response = { text: () => 'throw new Error("application failure");' };
  await intercept({ fetch: () => response, fulfill(value) { result = value; } });
  assert.deepEqual(result, { response });
  assert.throws(check, /MARKER_MISMATCH/);
});

test('lock and release never call the host and do not escape a document', async () => {
  const createDocument = () => {
    class Element {
      isConnected = true;
      requestPointerLock() { assert.fail('native request'); }
    }
    class Document extends EventTarget {
      get pointerLockElement() { assert.fail('native query'); }
      exitPointerLock() { assert.fail('native release'); }
    }
    const document = new Document(), window = new EventTarget();
    const canvas = new Element();
    runInNewContext(`(${simulatePointerLock.toString()})()`,
      { Element, Document, window, document, Event, DOMException, queueMicrotask });
    const changes = [];
    document.addEventListener('pointerlockchange', () => changes.push(document.pointerLockElement));
    return { document, window, canvas, changes };
  };
  const a = createDocument(), b = createDocument();
  await a.canvas.requestPointerLock();
  assert.equal(a.document.pointerLockElement, a.canvas);
  assert.equal(b.document.pointerLockElement, null);
  a.document.exitPointerLock();
  await a.canvas.requestPointerLock();
  a.window.dispatchEvent(new Event('blur'));
  await Promise.resolve();
  assert.deepEqual(a.changes, [a.canvas, null, a.canvas, null]);
  a.canvas.isConnected = false;
  await assert.rejects(a.canvas.requestPointerLock(), { name: 'InvalidStateError' });
});

test('all browser creation paths install the page guard before use', async t => {
  const scripts = [];
  const context = () => ({ async addInitScript(script) { scripts.push(script); } });
  const browser = () => ({ newContext: context, newPage: () => ({ context }) });
  t.mock.method(driver, 'launch', async options => {
    assert.equal(options.headless, true);
    assert.ok(options.args.includes('--mute-audio'));
    return browser();
  });
  t.mock.method(driver, 'connect', browser);
  t.mock.method(driver, 'launchServer', async options => {
    assert.equal(options.headless, true);
    assert.ok(options.args.includes('--mute-audio'));
    assert.equal(options.args.includes('--use-angle=metal'), process.platform === 'darwin');
  });
  t.mock.method(driver, 'launchPersistentContext', context);
  await assert.rejects(chromium.launch({ headless: false }));
  await (await chromium.launch()).newContext();
  await chromium.launchServer({ channel: 'chromium-headless-shell' });
  await (await chromium.connect('test')).newPage();
  await chromium.launchPersistentContext('test');
  assert.deepEqual(scripts, Array(3).fill(simulatePointerLock));
  t.mock.method(driver, 'launch', () => ({ ...browser(), newContext: () => ({
    async addInitScript() { throw new Error('unavailable'); },
  }) }));
  await assert.rejects((await chromium.launch()).newContext(), /unavailable/);
});

test('automated browser scripts use the isolated launcher', async () => {
  const root = new URL('./', import.meta.url);
  const excluded = new Set(['isolated-chromium.mjs', 'isolated-chromium.test.mjs', 'pcvr-chrome.mjs']);
  for (const name of await readdir(root, { recursive: true })) {
    if (excluded.has(name) || !name.endsWith('.mjs')) continue;
    const text = await readFile(new URL(name.replaceAll('\\', '/'), root), 'utf8');
    assert.doesNotMatch(text, /(?:from\s*|(?:require|import)\s*\(\s*)['"]playwright['"]/, name);
  }
});

test('test servers deny native pointer capture independently of the page shim', () => {
  const policy = config({ command: 'build' }).server.headers['Content-Security-Policy'];
  assert.match(policy, /^sandbox /);
  assert.doesNotMatch(policy, /allow-pointer-lock/);
});
