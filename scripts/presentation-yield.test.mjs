import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { yieldPresentationFrames } from '../src/xr/presentationYield.ts';

function clock() {
  let next = 0;
  const pending = new Map(), history = [], cancelled = [];
  return { pending, history, cancelled,
    request(callback) { const handle = ++next; pending.set(handle, callback); history.push(callback); return handle; },
    cancel(handle) { cancelled.push(handle); pending.delete(handle); },
    frame() { const callbacks = [...pending.values()]; pending.clear(); for (const callback of callbacks) callback(0, {}); },
  };
}
function fixture({ immersive = false, hidden = false } = {}) {
  const window = clock(), xr = clock(), session = new EventTarget(), document = new EventTarget();
  document.visibilityState = hidden ? 'hidden' : 'visible';
  session.requestAnimationFrame = callback => xr.request(callback);
  session.cancelAnimationFrame = handle => xr.cancel(handle);
  const controller = new AbortController();
  const source = { isPresenting: immersive, getSession: () => session };
  const environment = { document, requestWindowFrame: callback => window.request(callback), cancelWindowFrame: handle => window.cancel(handle) };
  let settled = false;
  return { window, xr, session, document, controller,
    begin() { return yieldPresentationFrames(source, controller.signal, environment).then(() => { settled = true; }); },
    get settled() { return settled; },
    end() { session.dispatchEvent(new Event('end')); },
    hide() { document.visibilityState = 'hidden'; document.dispatchEvent(new Event('visibilitychange')); },
    clean() {
      assert.equal(window.pending.size, 0); assert.equal(xr.pending.size, 0);
      assert.equal(getEventListeners(session, 'end').length, 0);
      assert.equal(getEventListeners(document, 'visibilitychange').length, 0);
      assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    },
  };
}

test('visible desktop yields exactly two separate Window frames and releases listeners', async () => {
  const f = fixture(), pending = f.begin();
  assert.equal(f.window.pending.size, 1); assert.equal(f.xr.pending.size, 0);
  f.window.frame(); await Promise.resolve(); assert.equal(f.settled, false); assert.equal(f.window.pending.size, 1);
  f.window.frame(); await pending; assert.equal(f.window.history.length, 2); f.clean();
});

test('immersive presentation completes through two XR frames while Window RAF is withheld', async () => {
  const f = fixture({ immersive: true }), pending = f.begin();
  assert.equal(f.window.history.length, 0);
  f.xr.frame(); await Promise.resolve(); assert.equal(f.settled, false);
  f.xr.frame(); await pending;
  assert.equal(f.xr.history.length, 2); assert.equal(f.window.history.length, 0); f.clean();
});

test('session end cancels XR work and completes the remaining presentation frames on Window', async () => {
  const f = fixture({ immersive: true }), pending = f.begin();
  const late = f.xr.history[0]; f.end();
  assert.equal(f.xr.pending.size, 0); assert.equal(f.window.pending.size, 1);
  late(0, {}); assert.equal(f.window.pending.size, 1, 'late XR callback cannot consume the Window fallback');
  f.window.frame(); f.window.frame(); await pending; f.clean();
});

for (const result of ['zero', 'throw', 'end-during-registration']) test(`XR ${result} falls back without leaked handles`, async () => {
  const f = fixture({ immersive: true });
  f.session.requestAnimationFrame = callback => {
    if (result === 'throw') throw new Error('fixture');
    if (result === 'zero') return 0;
    const handle = f.xr.request(callback); f.end(); return handle;
  };
  const pending = f.begin();
  assert.equal(f.xr.pending.size, 0); assert.equal(f.window.pending.size, 1);
  f.window.frame(); f.window.frame(); await pending; f.clean();
});

test('abort before registration and during an XR wait settles without future work', async () => {
  const before = fixture({ immersive: true }); before.controller.abort(); await before.begin();
  assert.equal(before.xr.history.length, 0); before.clean();
  const during = fixture({ immersive: true }), pending = during.begin(), late = during.xr.history[0];
  during.controller.abort(); await pending; late(0, {}); during.end();
  assert.equal(during.window.history.length, 0); during.clean();
});

test('abort during frame registration cancels the handle returned after the race', async () => {
  const f = fixture({ immersive: true });
  f.session.requestAnimationFrame = callback => { const handle = f.xr.request(callback); f.controller.abort(); return handle; };
  await f.begin(); f.clean();
});

test('hidden desktop has no paint wait, and becoming hidden cancels its pending frame', async () => {
  const hidden = fixture({ hidden: true }); await hidden.begin(); assert.equal(hidden.window.history.length, 0); hidden.clean();
  const changing = fixture(), pending = changing.begin(), late = changing.window.history[0];
  changing.hide(); await pending; late(0); changing.clean();
});

test('hidden desktop does not replace an active XR presentation clock', async () => {
  const f = fixture({ immersive: true }), pending = f.begin(); f.hide();
  assert.equal(f.xr.pending.size, 1); assert.equal(f.window.history.length, 0);
  f.xr.frame(); f.xr.frame(); await pending; f.clean();
});

test('visible Window scheduling failure rejects after cleanup', async () => {
  const f = fixture(); f.window.request = () => { throw new Error('fixture-window'); };
  await assert.rejects(f.begin(), /fixture-window/); f.clean();
});
