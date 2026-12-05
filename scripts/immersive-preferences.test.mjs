import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImmersivePreferences, IMMERSIVE_PREFERENCES_STORAGE_KEY } from '../src/xr/ImmersivePreferences.ts';

function storageFixture(raw = null) {
  const writes = [];
  return { writes, getItem(key) { assert.equal(key, IMMERSIVE_PREFERENCES_STORAGE_KEY); return raw; },
    setItem(key, value) { assert.equal(key, IMMERSIVE_PREFERENCES_STORAGE_KEY); writes.push(JSON.parse(value)); raw = value; } };
}

function motionFixture(matches = false) {
  const listeners = new Set();
  return { matches, listeners, adds: 0, removes: 0,
    addEventListener(type, listener) { assert.equal(type, 'change'); ++this.adds; listeners.add(listener); },
    removeEventListener(type, listener) { assert.equal(type, 'change'); ++this.removes; listeners.delete(listener); },
    change(value) { this.matches = value; for (const listener of listeners) listener(); },
  };
}

test('preferences default safely and restore only the versioned, validated setting contract', () => {
  const invalid = [null, '', '{', 'null', '[]', '1', '{}',
    JSON.stringify({ version: 2, menuHand: 'right', menuMotion: 'reduced' }),
    JSON.stringify({ version: 1, menuHand: 'other', menuMotion: 'system' }),
    JSON.stringify({ version: 1, menuHand: 'left', menuMotion: 'animated' }),
    JSON.stringify({ version: 1, menuHand: 'right' })];
  for (const raw of invalid) {
    const storage = storageFixture(raw), prefs = new ImmersivePreferences({ storage, mediaQuery: null });
    assert.deepEqual(prefs.read(), { menuHand: 'left', menuMotion: 'system', vignette: false });
    assert.equal(prefs.reducedMotion, false); assert.deepEqual(storage.writes, []); prefs.dispose();
  }
  const storage = storageFixture(JSON.stringify({ version: 1, menuHand: 'right', menuMotion: 'reduced', pose: 'discarded' }));
  const prefs = new ImmersivePreferences({ storage, mediaQuery: null });
  assert.deepEqual(prefs.read(), { menuHand: 'right', menuMotion: 'reduced', vignette: false });
  assert.equal(Object.isFrozen(prefs.read()), true); assert.equal(prefs.reducedMotion, true);
  assert.deepEqual(storage.writes, []); prefs.dispose();
});

test('accepted settings are synchronous, immutable and saved without runtime or unrelated fields', () => {
  const storage = storageFixture(), prefs = new ImmersivePreferences({ storage, mediaQuery: null });
  const original = prefs.read(), notifications = [];
  prefs.observe(() => notifications.push(prefs.read()));
  assert.deepEqual(notifications, [], 'The consumer owns its initial read');
  prefs.setMenuHand('right');
  assert.equal(prefs.read().menuHand, 'right'); assert.equal(notifications.length, 1);
  assert.deepEqual(original, { menuHand: 'left', menuMotion: 'system', vignette: false });
  prefs.setMenuMotion('reduced');
  assert.deepEqual(prefs.read(), { menuHand: 'right', menuMotion: 'reduced', vignette: false });
  assert.equal(notifications[1], prefs.read());
  assert.deepEqual(storage.writes, [
    { version: 1, menuHand: 'right', menuMotion: 'system', vignette: false }, { version: 1, menuHand: 'right', menuMotion: 'reduced', vignette: false },
  ]);
  assert.throws(() => { prefs.read().menuHand = 'left'; }, TypeError); prefs.dispose();
});

test('unchanged and invalid requests do not persist or publish a fictitious change', () => {
  const storage = storageFixture(), prefs = new ImmersivePreferences({ storage, mediaQuery: null });
  let notifications = 0; prefs.observe(() => ++notifications);
  const original = prefs.read();
  prefs.setMenuHand('left'); prefs.setMenuMotion('system'); prefs.setMenuHand('unknown'); prefs.setMenuMotion('unknown'); prefs.setVignette(false); prefs.setVignette('true');
  assert.equal(prefs.read(), original); assert.equal(notifications, 0); assert.deepEqual(storage.writes, []); prefs.dispose();
});

test('storage denial keeps defaults and later settings usable for the page', () => {
  const prefs = new ImmersivePreferences({ mediaQuery: null, storage: {
    getItem() { throw new Error('storage unavailable'); }, setItem() { throw new Error('storage unavailable'); },
  } });
  assert.deepEqual(prefs.read(), { menuHand: 'left', menuMotion: 'system', vignette: false });
  let notifications = 0; prefs.observe(() => ++notifications);
  prefs.setMenuHand('right'); prefs.setMenuMotion('reduced'); prefs.setVignette(true);
  assert.deepEqual(prefs.read(), { menuHand: 'right', menuMotion: 'reduced', vignette: true });
  assert.equal(prefs.reducedMotion, true); assert.equal(notifications, 3); prefs.dispose();
});

test('system motion follows live changes, while explicit reduction keeps its effective behavior', () => {
  const mediaQuery = motionFixture(), prefs = new ImmersivePreferences({ storage: null, mediaQuery });
  const notifications = []; prefs.observe(() => notifications.push({ ...prefs.read(), reduced: prefs.reducedMotion }));
  mediaQuery.change(true); mediaQuery.change(true);
  assert.equal(prefs.reducedMotion, true); assert.equal(notifications.length, 1);
  prefs.setMenuMotion('reduced');
  assert.equal(notifications.length, 2, 'A stored preference change matters even if the effective motion is unchanged');
  mediaQuery.change(false);
  assert.equal(prefs.reducedMotion, true); assert.equal(notifications.length, 2);
  prefs.setMenuMotion('system');
  assert.equal(prefs.reducedMotion, false); assert.equal(notifications.length, 3);
  assert.deepEqual(notifications.map(state => state.reduced), [true, true, false]); prefs.dispose();
});

test('unsubscribe and disposal retire media observation and prevent late setting changes', () => {
  const mediaQuery = motionFixture(), storage = storageFixture();
  const prefs = new ImmersivePreferences({ storage, mediaQuery });
  let first = 0, second = 0;
  const unsubscribe = prefs.observe(() => ++first); prefs.observe(() => ++second);
  unsubscribe(); unsubscribe(); prefs.setMenuHand('right');
  assert.equal(first, 0); assert.equal(second, 1); assert.equal(mediaQuery.listeners.size, 1);
  const state = prefs.read(), writes = storage.writes.length;
  prefs.dispose(); prefs.dispose(); mediaQuery.change(true); prefs.setMenuHand('left'); prefs.setMenuMotion('reduced'); prefs.setVignette(true);
  prefs.observe(() => assert.fail('A retired preference owner cannot publish'))();
  assert.equal(prefs.read(), state); assert.equal(prefs.reducedMotion, false);
  assert.equal(second, 1); assert.equal(storage.writes.length, writes);
  assert.equal(mediaQuery.adds, 1); assert.equal(mediaQuery.removes, 1); assert.equal(mediaQuery.listeners.size, 0);
});

test('platform access failure is optional and browser motion observation is owned until disposal', t => {
  const originals = ['localStorage', 'matchMedia'].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  t.after(() => { for (const [key, descriptor] of originals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key];
  } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('denied'); } });
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value() { throw new Error('unavailable'); } });
  const unavailable = new ImmersivePreferences(); unavailable.setMenuHand('right');
  assert.equal(unavailable.read().menuHand, 'right'); unavailable.dispose();
  const mediaQuery = motionFixture(true);
  Object.defineProperty(globalThis, 'matchMedia', { configurable: true, value(query) {
    assert.equal(query, '(prefers-reduced-motion: reduce)'); return mediaQuery;
  } });
  const prefs = new ImmersivePreferences(); assert.equal(prefs.reducedMotion, true);
  assert.equal(mediaQuery.listeners.size, 1); prefs.dispose(); assert.equal(mediaQuery.listeners.size, 0);
});


test('vignette restores only booleans and preserves valid legacy roles when absent or invalid', () => {
  for (const vignette of [undefined, null, 'true', 1, {}, false, true]) {
    const storage = storageFixture(JSON.stringify({ version: 1, menuHand: 'right', menuMotion: 'reduced', vignette }));
    const prefs = new ImmersivePreferences({ storage, mediaQuery: null });
    assert.deepEqual(prefs.read(), { menuHand: 'right', menuMotion: 'reduced', vignette: vignette === true });
    assert.deepEqual(storage.writes, []); prefs.dispose();
  }
});

test('vignette switches synchronously, publishes changes only and round-trips the minimal saved contract', () => {
  const storage = storageFixture(JSON.stringify({ version: 1, menuHand: 'right', menuMotion: 'system', unrelated: 'discard' }));
  const prefs = new ImmersivePreferences({ storage, mediaQuery: null });
  const snapshots = []; prefs.observe(() => snapshots.push(prefs.read()));
  prefs.setVignette(true); prefs.setVignette(true); prefs.setVignette(1);
  assert.deepEqual(snapshots, [{ menuHand: 'right', menuMotion: 'system', vignette: true }]);
  assert.deepEqual(storage.writes, [{ version: 1, menuHand: 'right', menuMotion: 'system', vignette: true }]);
  const restored = new ImmersivePreferences({ storage, mediaQuery: null });
  assert.equal(restored.read().vignette, true); restored.dispose();
  prefs.setVignette(false);
  assert.equal(snapshots.length, 2); assert.equal(snapshots[1].vignette, false);
  assert.equal(prefs.read().menuHand, 'right'); assert.equal(prefs.reducedMotion, false);
  prefs.dispose();
});
