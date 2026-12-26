import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { BoxGeometry, Group, Mesh, MeshBasicMaterial, PerspectiveCamera, Ray, Raycaster, Scene, Triangle, Vector2, Vector3 } from 'three';
import { createDesktopGrabOcclusion } from '../src/coast/desktopGrabOcclusion.ts';
import { blocksPavilionFlight, pavilionDomeProfile, PAVILION_DOME } from '../src/coast/world/overlook/overlookPavilionPlan.ts';
import {
  COAST_REST_SITES, COAST_WALKS, FOREST_WALKS, INARI_WALKS, UPLAND_LAKE, UPLAND_WALKS,
  groundHeight, restSiteYaw, SEA_LEVEL, SPAWN,
} from '../src/coast/terrain.ts';

const soundControlsUrl = new URL('../src/coast/CoastSoundControls.ts', import.meta.url).href;
const controlsUrl = new URL('../src/coast/CoastControls.ts', import.meta.url).href;
// Resolve only extensionless relative TypeScript inside this source tree. Other
// packages and explicit JS imports retain Node's resolver/fallback semantics.
const sourceRoot = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(sourceRoot)
      && !/\.[a-z]+$/i.test(specifier)) {
      const target = new URL(`${specifier}.ts`, context.parentURL);
      if (target.href.startsWith(sourceRoot) && existsSync(fileURLToPath(target))) return nextResolve(target.href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.endsWith('.css')) return { format: 'module', source: 'export {};', shortCircuit: true };
    return nextLoad(url, context);
  },
});
const { CoastControls, describeCoastInputOperations, desktopPostureFrameSeconds } = await import(controlsUrl);
const { CoastApp } = await import('../src/coast/CoastApp.ts');
const { bindCoastSoundControls } = await import(soundControlsUrl);
const { createOverlookDeck } = await import('../src/coast/world/overlook/overlookDeck.ts');
const { createOverlookNavigation } = await import('../src/coast/world/overlook/overlookNavigation.ts');
hooks.deregister();

class FakeEventTarget {
  listeners = new Map();

  addEventListener(type, listener) {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  removeEventListener(type, listener) {
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== listener));
  }

  dispatch(type, event = {}) {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type, target: this, preventDefault() {}, ...event });
    }
  }
}

class FakeElement extends FakeEventTarget {
  closest() { return null; }
  focus() { globalThis.document.activeElement = this; }
}

function overrideGlobal(name, value) {
  const original = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  return () => original
    ? Object.defineProperty(globalThis, name, original)
    : delete globalThis[name];
}

function createBrowser(gamepads = []) {
  const fakeWindow = new FakeEventTarget();
  const fakeDocument = new FakeEventTarget();
  fakeDocument.body = new FakeElement();
  fakeDocument.activeElement = fakeDocument.body;
  fakeDocument.pointerLockElement = null;
  fakeDocument.visibilityState = 'visible';
  fakeDocument.hasFocus = () => true;
  fakeDocument.exitPointerLock = () => { fakeDocument.pointerLockElement = null; };
  const canvas = new FakeElement();
  fakeDocument.activeElement = canvas;
  const restore = [
    overrideGlobal('window', fakeWindow),
    overrideGlobal('document', fakeDocument),
    overrideGlobal('Element', FakeElement),
    overrideGlobal('navigator', { getGamepads: () => gamepads })
  ];

  return {
    canvas,
    document: fakeDocument,
    window: fakeWindow,
    cleanup: () => restore.reverse().forEach(restoreGlobal => restoreGlobal())
  };
}

function createControls(browser, camera, callbacks = {}, navigation) {
  return new CoastControls(camera, browser.canvas, {
    onMovementChange: callbacks.onMovementChange ?? (() => {}),
    onLockChange: callbacks.onLockChange ?? (() => {}),
    onLockError: callbacks.onLockError ?? (() => {}),
    onGrabKey: callbacks.onGrabKey,
    diveObstacleHeight: callbacks.diveObstacleHeight
  }, navigation);
}

test('released and menu-held walking keys reject repeats until a fresh press', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const down = (repeat = false, target = browser.canvas) => browser.window.dispatch('keydown', { code: 'KeyW', target, repeat });
  const up = () => browser.window.dispatch('keyup', { code: 'KeyW' });
  const step = () => { controls.update(.05); return camera.position.clone(); };
  try {
    const start = camera.position.clone();
    down(); step();
    assert.ok(camera.position.distanceTo(start) > .2, 'A fresh walking press moves the camera');
    for (const clear of [() => controls.releaseInput(), () => browser.window.dispatch('blur')]) {
      clear();
      const stopped = camera.position.clone();
      down(true); assert.deepEqual(step(), stopped, 'An old held key cannot re-enter movement after input release');
      up(); down();
      assert.ok(step().distanceTo(stopped) > .2, 'A new press rearms walking');
    }
    controls.releaseInput();
    const field = new FakeElement();
    field.closest = () => field;
    browser.document.activeElement = field;
    down(false, field);
    const stopped = camera.position.clone();
    browser.document.activeElement = browser.canvas;
    down(true);
    assert.deepEqual(step(), stopped, 'A key first pressed in a menu/form does not start walking on close');
    up(); down();
    assert.ok(step().distanceTo(stopped) > .2);
  } finally { controls.dispose(); browser.cleanup(); }
});

test('pointer unlock notification distinguishes internal releases and focus loss from external transitions', () => {
  const browser = createBrowser();
  const changes = [];
  const controls = createControls(browser, new PerspectiveCamera(), { onLockChange: (locked, external) => changes.push({ locked, external }) });
  const lock = () => { browser.document.pointerLockElement = browser.canvas; browser.document.dispatch('pointerlockchange'); };
  const unlock = () => { browser.document.pointerLockElement = null; browser.document.dispatch('pointerlockchange'); };
  try {
    assert.deepEqual(changes, [{ locked: false, external: undefined }], 'Construction is not an unlock');
    lock(); unlock();
    assert.deepEqual(changes.at(-1), { locked: false, external: true });
    browser.document.dispatch('pointerlockchange');
    assert.deepEqual(changes.at(-1), { locked: false, external: false }, 'A duplicate unlocked notification is not a new transition');
    lock(); controls.releaseInput(); browser.document.dispatch('pointerlockchange');
    assert.deepEqual(changes.at(-1), { locked: false, external: false });
    lock(); browser.document.pointerLockElement = null; controls.releaseInput(); browser.document.dispatch('pointerlockchange');
    assert.deepEqual(changes.at(-1), { locked: false, external: false }, 'Intent also covers a queued unlock notification');
    lock(); browser.window.dispatch('blur'); browser.window.dispatch('focus'); unlock();
    assert.deepEqual(changes.at(-1), { locked: false, external: false }, 'Refocus before notification cannot turn a blur unlock into a menu gesture');
    lock(); browser.document.visibilityState = 'hidden'; browser.document.dispatch('visibilitychange');
    browser.document.visibilityState = 'visible'; unlock();
    assert.deepEqual(changes.at(-1), { locked: false, external: false });
    lock(); unlock(); assert.equal(changes.at(-1).external, true, 'A new lock clears the prior focus-loss generation');
  } finally { controls.dispose(); browser.cleanup(); }
});

function createMenuInputFixture() {
  const browser = createBrowser();
  const app = Object.assign(Object.create(CoastApp.prototype), {
    renderer: { domElement: browser.canvas, xr: { isPresenting: false } },
    ui: { isConnected: true }, disposed: false, loadingTravel: false,
    uiHost: { active: false, opens: 0, openHome() { app.controls.releaseInput(); this.active = true; ++this.opens; } },
  });
  const controls = createControls(browser, new PerspectiveCamera(), {
    onLockChange: (_locked, external) => { if (external) app.openMenuAfterPointerUnlock(); },
  });
  app.controls = controls;
  return { app, browser, controls,
    escape(fields = {}) {
      const event = { key: 'Escape', code: 'Escape', target: browser.document.activeElement, defaultPrevented: false,
        repeat: false, ctrlKey: false, metaKey: false, altKey: false,
        preventDefault() { this.defaultPrevented = true; }, ...fields };
      app.handleMenuEscape(event); return event;
    },
    cleanup() { controls.dispose(); browser.cleanup(); },
  };
}

test('desktop Escape opens Home once from gameplay and leaves modal/default editing ownership intact', () => {
  const f = createMenuInputFixture();
  try {
    assert.equal(f.escape().defaultPrevented, true); assert.equal(f.app.uiHost.opens, 1);
    assert.equal(f.escape().defaultPrevented, false, 'An open modal keeps its native cancel path');
    assert.equal(f.escape({ repeat: true }).defaultPrevented, true, 'Held Escape cannot default-cancel the newly opened task');
    f.app.uiHost.active = false;
    f.escape({ repeat: true }); assert.equal(f.app.uiHost.opens, 1, 'The same held key cannot reopen a closed task');
    const entry = new FakeElement(); entry.closest = selector => selector === '[data-ui-entry]' ? entry : entry;
    f.browser.document.activeElement = entry;
    f.escape(); assert.equal(f.app.uiHost.opens, 2, 'The nonmodal menu entry is an allowed origin');
    f.app.uiHost.active = false;
    const field = new FakeElement(); field.closest = selector => selector === '[data-ui-entry]' ? null : field;
    f.browser.document.activeElement = field;
    assert.equal(f.escape().defaultPrevented, false); assert.equal(f.app.uiHost.opens, 2);
    f.browser.document.activeElement = f.browser.canvas;
    for (const fields of [{ defaultPrevented: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true }]) {
      f.escape(fields); assert.equal(f.app.uiHost.opens, 2);
    }
    for (const [object, key, value] of [[f.app, 'loadingTravel', true], [f.app, 'seatTransition', { active: true }],
      [f.app.renderer.xr, 'isPresenting', true], [f.browser.document, 'visibilityState', 'hidden']]) {
      const previous = object[key]; object[key] = value; f.escape(); object[key] = previous;
      assert.equal(f.app.uiHost.opens, 2);
    }
    f.browser.document.hasFocus = () => false; f.escape(); assert.equal(f.app.uiHost.opens, 2);
  } finally { f.cleanup(); }
});

test('an external focused pointer unlock opens Home once without requiring an Escape keydown', () => {
  const f = createMenuInputFixture();
  const lock = () => { f.browser.document.pointerLockElement = f.browser.canvas; f.browser.document.dispatch('pointerlockchange'); };
  const unlock = () => { f.browser.document.pointerLockElement = null; f.browser.document.dispatch('pointerlockchange'); };
  try {
    lock(); unlock(); assert.equal(f.app.uiHost.opens, 1);
    f.browser.document.dispatch('pointerlockchange'); assert.equal(f.app.uiHost.opens, 1);
    f.app.uiHost.active = false; lock(); f.controls.releaseInput();
    f.browser.document.dispatch('pointerlockchange'); assert.equal(f.app.uiHost.opens, 1, 'Programmatic menu/travel release does not open Home');
    lock(); f.browser.window.dispatch('blur'); unlock(); assert.equal(f.app.uiHost.opens, 1);
    lock(); f.app.loadingTravel = true; unlock(); assert.equal(f.app.uiHost.opens, 1);
    f.app.loadingTravel = false; lock(); f.app.renderer.xr.isPresenting = true; unlock(); assert.equal(f.app.uiHost.opens, 1);
    f.app.renderer.xr.isPresenting = false; lock(); f.app.disposed = true; unlock(); assert.equal(f.app.uiHost.opens, 1);
  } finally { f.cleanup(); }
});

test('a delivered Escape opens Home and releases pointer lock once even without a browser unlock gesture', () => {
  const f = createMenuInputFixture();
  try {
    f.browser.document.pointerLockElement = f.browser.canvas;
    f.browser.document.dispatch('pointerlockchange');
    assert.equal(f.escape().defaultPrevented, true, 'The newly opened modal cannot receive this key as its default cancel');
    assert.equal(f.app.uiHost.opens, 1);
    assert.equal(f.browser.document.pointerLockElement, null, 'Opening Home explicitly releases pointer lock');
    f.browser.document.dispatch('pointerlockchange');
    assert.equal(f.app.uiHost.opens, 1, 'The queued internal unlock does not reopen Home');
    f.escape({ repeat: true }); assert.equal(f.app.uiHost.opens, 1);
  } finally { f.cleanup(); }
});

test('coast input metadata is static, separate from commands and isolated from its consumer', () => {
  const restore = ['window', 'document', 'navigator'].map(name => {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, get() { throw new Error('Live input access'); } });
    return () => original ? Object.defineProperty(globalThis, name, original) : delete globalThis[name];
  });
  try {
    const operations = describeCoastInputOperations();
    const ids = [...['walk', 'sprint', 'jump', 'swim', 'dive'].map(name => `exploration.${name}`), 'exploration.flight.scene'];
    assert.deepEqual(operations.map(operation => operation.id), ids);
    for (const operation of operations) {
      assert.deepEqual(Object.keys(operation).sort(),
        ['adapter', 'featureBindings', 'id', 'invokes', 'kind', 'routes', 'source', 'surface']);
      assert.equal(operation.kind, 'scene-input');
      assert.equal(operation.surface, 'scene-input');
      assert.equal(operation.invokes, true);
      assert.equal(operation.adapter, 'CoastControls');
      assert.equal(operation.source, `src/coast/CoastControls.ts#coastInputDefinitions.${operation.id.split('.')[1]}`);
      assert.deepEqual(operation.featureBindings, operation.id === 'exploration.flight.scene'
        ? [{ featureId: 'exploration.flight', option: 'scene' }] : [{ featureId: operation.id }]);
      assert.deepEqual(operation.routes, []);
    }
    operations[0].featureBindings[0].featureId = 'consumer.changed';
    operations[0].routes.push({ kind: 'home' });
    operations.pop();
    const fresh = describeCoastInputOperations();
    assert.deepEqual(fresh.map(operation => operation.id), ids);
    assert.deepEqual(fresh[0].featureBindings, [{ featureId: 'exploration.walk' }]);
    assert.deepEqual(fresh[0].routes, []);
  } finally {
    restore.reverse().forEach(restoreGlobal => restoreGlobal());
  }
});

test('walking passes through each coastal rest bench at ground level', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    for (const site of COAST_REST_SITES) {
      const yaw = restSiteYaw(site);
      const east = Math.sin(yaw);
      const south = Math.cos(yaw);
      controls.relocate({ x: site.x - east * 0.9, z: site.z - south * 0.9, yaw: yaw + Math.PI, pitch: 0 });
      browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
      for (let frame = 0; frame < 7; frame += 1) controls.update(0.04);
      const { x, y, z } = camera.position;
      const pastBench = (x - site.x) * east + (z - site.z) * south;
      assert.ok(pastBench > 0.75, `${site.id} blocked walking after ${pastBench.toFixed(2)} m`);
      assert.equal(controls.currentMovement, 'walk');
      assert.ok(Math.abs(y - groundHeight(x, z) - 1.65) < 1e-6);
    }
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('F gives grabbing priority and preserves flight when no target accepts it', () => {
  const browser = createBrowser();
  let grabCount = 0;
  let hasTarget = true;
  const controls = createControls(browser, new PerspectiveCamera(), {
    onGrabKey: () => {
      ++grabCount;
      return hasTarget;
    },
  });
  const press = (options = {}) => {
    let prevented = false;
    browser.window.dispatch('keydown', {
      code: 'KeyF', target: browser.canvas, preventDefault: () => { prevented = true; }, ...options,
    });
    return prevented;
  };

  try {
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { defaultPrevented: true }]) {
      assert.equal(press(options), false);
    }
    assert.equal(grabCount, 0);
    assert.equal(press(), true);
    assert.equal(press({ repeat: true }), true);
    assert.equal(grabCount, 1);
    assert.equal(controls.currentMovement, 'walk');

    hasTarget = false;
    assert.equal(press(), true);
    assert.equal(grabCount, 2);
    assert.equal(controls.currentMovement, 'flight');

    controls.setDesktopInputEnabled(false);
    assert.equal(press(), false);
    assert.equal(grabCount, 2);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('only visible opaque surfaces in front of the grab target block the aim ray', () => {
  const scene = new Scene();
  const target = new Group();
  const geometry = new BoxGeometry(1, 1, 0.1);
  const material = new MeshBasicMaterial();
  const wall = new Mesh(geometry, material);
  const wallParent = new Group();
  scene.add(wallParent, target);
  wallParent.add(wall);
  target.add(new Mesh(geometry, material));
  target.position.z = -3;
  wall.position.z = -1;
  const ray = new Raycaster(new Vector3(), new Vector3(0, 0, -1));
  const isOccluded = createDesktopGrabOcclusion(scene);

  assert.equal(isOccluded(ray, target, 3), true);
  wallParent.visible = false;
  assert.equal(isOccluded(ray, target, 3), false);
  wallParent.visible = true;
  material.transparent = true;
  assert.equal(isOccluded(ray, target, 3), false);
  material.transparent = false;
  wall.position.z = -4;
  assert.equal(isOccluded(ray, target, 3), false);
});

test('walking approaches a steep cliff without crossing it or losing ground contact', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const startX = 111;
    const steepZ = -141.9;
    assert.ok(groundHeight(startX, steepZ) > 0.08, 'slope fixture must start on dry ground');
    camera.position.set(startX, groundHeight(startX, steepZ) + 1.65, steepZ);
    camera.rotation.x = 0;
    camera.rotation.y = 0;
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW', repeat: false });
    for (let frame = 0; frame < 10; frame += 1) controls.update(0.001);
    assert.equal(camera.position.z, steepZ, 'small frame steps climbed a slope above the walk limit');

    const startZ = -140.5;
    camera.position.set(startX, groundHeight(startX, startZ) + 1.65, startZ);
    for (let frame = 0; frame < 40; frame += 1) controls.update(0.05);

    assert.ok(camera.position.z < startZ - 0.1, `player did not approach the cliff: ${camera.position.z}`);
    assert.ok(camera.position.z > steepZ, `player crossed the cliff: ${camera.position.z}`);
    assert.ok(Math.abs(camera.position.y - groundHeight(camera.position.x, camera.position.z) - 1.65) < 1e-6);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('low flight meets a cliff without snapping the camera upward', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const x = 111;
    const z = -144.5;
    const startY = groundHeight(x, z) + 1.65;
    camera.position.set(x, startY, z);
    camera.rotation.x = 0;
    camera.rotation.y = 0;
    controls.toggleFlight();
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW', repeat: false });
    controls.update(0.05);

    assert.ok(camera.position.z <= z && camera.position.z > z - 20.5 * .05,
      'flight retains only the clear portion of the horizontal step');
    assert.ok(camera.position.y >= groundHeight(x, camera.position.z) + .25,
      'the retained sample remains above the actual cliff surface');
    assert.equal(camera.position.y, startY, 'flight was pushed vertically to the cliff top');
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('flight sweeps vertical and diagonal paths and retains the last safe height', async t => {
  for (const direction of ['up', 'down', 'diagonal']) {
    await t.test(direction, () => {
      const browser = createBrowser();
      const camera = new PerspectiveCamera();
      const samples = [];
      const controls = createControls(browser, camera, {}, {
        bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
        spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: () => 0, flightCeiling: 10,
        blocksFlight: (_x, _z, eyeY, clearance) => {
          samples.push({ eyeY, clearance });
          return eyeY >= 2 - clearance && eyeY <= 2.2 + clearance;
        },
      });
      try {
        if (direction === 'down') camera.position.y = 3.2;
        controls.toggleFlight();
        const key = code => browser.window.dispatch('keydown', { target: browser.canvas, code });
        key(direction === 'down' ? 'KeyC' : 'Space');
        if (direction === 'diagonal') key('KeyW');
        for (let frame = 0; frame < 5; frame++) controls.update(0.05);
        assert.ok(samples.length > 0, 'pure vertical travel must be sampled');
        assert.ok(samples.every(sample => sample.clearance === .25 && Number.isFinite(sample.eyeY)));
        if (direction === 'down') {
          assert.ok(camera.position.y > 2.45 && camera.position.y < 3.2, 'descent retains the clear sample above the volume');
        } else {
          assert.ok(camera.position.y < 1.75, 'upward movement never commits a height inside or beyond the volume');
        }
      } finally {
        controls.dispose(); browser.cleanup();
      }
    });
  }
});

test('XR flight applies the height-aware volume to the actual head and permits retreat', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: () => 0, flightCeiling: 10,
    blocksWalking: () => true,
    blocksFlight: (_x, _z, eyeY, clearance) => eyeY >= 2.4 - clearance && eyeY <= 3 + clearance,
  });
  const motion = { forward: 0, right: 0, vertical: 0, jump: false, dive: false, flight: false };
  try {
    controls.toggleFlight();
    const view = { yaw: 0, headOffset: new Vector3(0, .45, 0) };
    controls.updateXR(.05, { ...motion, vertical: 1 }, view);
    assert.equal(camera.position.y, 1.65, 'the head, not just the locomotion origin, stops at the underside');
    const overlappedView = { yaw: 0, headOffset: new Vector3(0, .7, 0) };
    controls.updateXR(.05, { ...motion, vertical: 1 }, overlappedView);
    assert.equal(camera.position.y, 1.65, 'existing head overlap cannot advance upward');
    controls.updateXR(.05, { ...motion, vertical: -1 }, overlappedView);
    assert.ok(camera.position.y < 1.5, 'descending away from an existing head overlap remains possible');
    camera.position.y = 4;
    controls.updateXR(.05, { ...motion, forward: 1 }, view);
    assert.ok(camera.position.z < 0, 'above the roof, the walking footprint does not become an infinite head wall');
  } finally {
    controls.dispose(); browser.cleanup();
  }
});

test('legacy planar flight blockers retain horizontal stops and allow vertical movement', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: () => 0, flightCeiling: 10,
    blocksFlight: (_x, z) => z <= -.5,
  });
  try {
    controls.toggleFlight();
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    controls.update(.05);
    assert.ok(camera.position.z < 0 && camera.position.z > -.5);
    const stoppedZ = camera.position.z;
    browser.window.dispatch('keyup', { code: 'KeyW' });
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space' });
    controls.update(.05);
    assert.equal(camera.position.z, stoppedZ);
    assert.ok(camera.position.y > 2.5);
  } finally {
    controls.dispose(); browser.cleanup();
  }
});

test('pavilion flight clearance follows the stepped roofs and dome without restricting high airspace', () => {
  assert.equal(blocksPavilionFlight(0, 20, 3, .25), true, 'main body remains closed');
  assert.equal(blocksPavilionFlight(16.8, 16, 7.6, .25), false, 'air above the low east roof remains available');
  assert.equal(blocksPavilionFlight(16.8, 27, 8, .25), true, 'raised rear east roof is solid');
  assert.equal(blocksPavilionFlight(-21.7, 21, 9.4, .25), true, 'west roof tower is solid');
  assert.equal(blocksPavilionFlight(0, 19.1, 16, .25), true, 'dome interior is solid');
  assert.equal(blocksPavilionFlight(7.5, 19.1, 16, .25), false, 'the tapered dome has no full-height cylindrical wall');
  for (const [x, z] of [[0, 20], [16.8, 27], [-21.7, 21]]) {
    assert.equal(blocksPavilionFlight(x, z, 54, .25), false, 'air at world Y400 remains open');
  }
});

test('dome clearance includes crown and sloping normals on both sides of the boundary', () => {
  assert.equal(blocksPavilionFlight(.7, 19.1, 18.11, .25), true, 'camera sphere cannot enter the dome crown');
  const profile = pavilionDomeProfile();
  const shell = Math.max(PAVILION_DOME.seamOffset + PAVILION_DOME.seamRadius,
    Math.hypot(PAVILION_DOME.raisedPanelOffset, PAVILION_DOME.raisedPanelRise));
  for (const index of [4, 10, 16]) {
    const a = profile[index], b = profile[index + 1];
    const dr = b.radius - a.radius, dy = b.height - a.height, length = Math.hypot(dr, dy);
    for (const epsilon of [-.00001, .00001]) {
      const distance = .25 + shell + epsilon;
      const x = (a.radius + b.radius) / 2 + dy / length * distance;
      const y = PAVILION_DOME.spring + (a.height + b.height) / 2 - dr / length * distance;
      assert.equal(blocksPavilionFlight(x, 19.1, y, .25), epsilon < 0,
        `dome segment ${index}, normal boundary ${epsilon}`);
    }
  }
});

test('a diagonal at the edge of the east trail slides along the traversable axis', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const x = 133;
    const z = -13;
    camera.position.set(x, groundHeight(x, z) + 1.65, z);
    camera.rotation.set(0, 0, 0);
    for (const code of ['KeyW', 'KeyA']) browser.window.dispatch('keydown', { target: browser.canvas, code });
    controls.update(0.015);
    assert.ok(Math.hypot(camera.position.x - x, camera.position.z - z) > 0.04,
      'a diagonal input stalled even though part of the movement was walkable');
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('a steep descent can be entered and lands at the surface', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const x = 115;
    const z = -6;
    camera.position.set(x, groundHeight(x, z) + 1.65, z);
    camera.rotation.set(0, 0, 0);
    for (const code of ['KeyW', 'KeyA']) browser.window.dispatch('keydown', { target: browser.canvas, code });
    controls.update(0.015);
    assert.ok(camera.position.x < x - 0.04 && camera.position.z < z - 0.04);
    for (const code of ['KeyW', 'KeyA']) browser.window.dispatch('keyup', { code });
    for (let frame = 0; frame < 30; frame += 1) controls.update(0.05);
    assert.ok(Math.abs(camera.position.y - groundHeight(camera.position.x, camera.position.z) - 1.65) < 1e-6);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('Space jumps once per press, lands, and works again after releasing', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const startY = camera.position.y;
    assert.equal(controls.isGrounded, true);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space' });
    let apex = startY;
    for (let frame = 0; frame < 120; frame += 1) {
      browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space', repeat: true });
      controls.update(1 / 60);
      apex = Math.max(apex, camera.position.y);
      if (camera.position.y > startY + 0.08) assert.equal(controls.isGrounded, false);
      if (frame > 55) assert.ok(Math.abs(camera.position.y - startY) < 1e-6, 'held Space triggered another jump');
    }
    assert.equal(controls.isGrounded, true);
    assert.ok(apex - startY > 1.0 && apex - startY < 1.5, `jump height: ${apex - startY}`);
    browser.window.dispatch('keyup', { code: 'Space' });
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space' });
    controls.update(1 / 60);
    assert.ok(camera.position.y > startY + 0.08);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('indoor jumps settle after hitting the ceiling and flying respects lower adjacent ceilings', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 },
    groundHeight: () => 0,
    flightCeiling: 3,
    ceilingHeight: (_x, z) => z < -.7 ? 2.2 : 3,
  });
  try {
    const key = (type, code) => browser.window.dispatch(type, { code, target: browser.canvas });
    const advance = frames => {
      for (let frame = 0; frame < frames; frame++) controls.update(0.05);
    };

    key('keydown', 'Space');
    let apex = camera.position.y;
    for (let frame = 0; frame < 24; frame++) {
      advance(1);
      apex = Math.max(apex, camera.position.y);
    }
    assert.equal(apex, 2.75);
    assert.equal(camera.position.y, 1.65);
    key('keyup', 'Space');

    key('keydown', 'KeyF');
    key('keydown', 'Space');
    advance(4);
    assert.equal(controls.currentMovement, 'flight');
    assert.equal(camera.position.y, 2.75);
    key('keyup', 'Space');
    key('keydown', 'KeyW');
    key('keydown', 'ShiftLeft');
    advance(2);
    assert.ok(camera.position.z >= -.7);
    key('keyup', 'KeyW');
    key('keyup', 'ShiftLeft');

    key('keydown', 'KeyC');
    advance(5);
    assert.equal(camera.position.y, .25);
    key('keyup', 'KeyC');
    key('keydown', 'KeyW');
    advance(2);
    assert.ok(camera.position.z < -1);
    key('keyup', 'KeyW');
    key('keyup', 'KeyF');
    key('keydown', 'KeyF');
    assert.equal(controls.currentMovement, 'walk');
    assert.equal(camera.position.y, 1.65);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('ending flight aloft reports ground contact only after reaching the floor', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    controls.toggleFlight();
    assert.equal(controls.isGrounded, false);
    camera.position.y += 2;
    controls.toggleFlight();
    assert.equal(controls.currentMovement, 'walk');
    assert.equal(controls.isGrounded, false);
    for (let i = 0; i < 40; i += 1) controls.update(1 / 60);
    assert.equal(controls.isGrounded, true);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('C changes eye height only and preserves walking, sprinting and jumping', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const down = (code, options = {}) => browser.window.dispatch('keydown', { target: browser.canvas, code, ...options });
  const up = code => browser.window.dispatch('keyup', { code });
  const tap = code => { down(code); up(code); };
  const move = sprint => {
    if (sprint) down('ShiftLeft');
    down('KeyW');
    for (let frame = 0; frame < 5; frame += 1) controls.update(0.05);
    up('KeyW');
    up('ShiftLeft');
    return camera.position.z;
  };

  try {
    const start = camera.position.clone();
    down('KeyC');
    controls.update(0.05);
    down('KeyC', { repeat: true });
    controls.update(0.05);
    up('KeyC');
    assert.equal(controls.currentMovement, 'crouch');
    assert.equal(controls.eyeHeight, 1.15);
    assert.deepEqual(camera.position.toArray(), [start.x, start.y - 0.5, start.z]);

    tap('KeyC');
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'walk');
    assert.deepEqual(camera.position.toArray(), start.toArray());

    tap('KeyC');
    tap('KeyC');
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'walk');

    for (const sprint of [false, true]) {
      const standing = move(sprint);
      controls.relocate(SPAWN);
      tap('KeyC');
      controls.update(0.05);
      assert.equal(move(sprint), standing);
      const { x, y, z } = camera.position;
      assert.ok(Math.abs(y - groundHeight(x, z) - 1.15) < 1e-6);
      controls.relocate(SPAWN);
      assert.equal(controls.currentMovement, 'walk');
      assert.deepEqual(camera.position.toArray(), start.toArray());
    }

    tap('KeyC');
    controls.update(0.05);
    tap('Space');
    controls.update(0.05);
    assert.ok(camera.position.y > start.y - 0.5 + 0.3);
    tap('KeyC');
    for (let frame = 0; frame < 20; frame += 1) controls.update(0.05);
    assert.equal(controls.currentMovement, 'crouch');
    assert.deepEqual(camera.position.toArray(), [start.x, start.y - 0.5, start.z]);

    tap('KeyF');
    assert.equal(controls.currentMovement, 'flight');
    assert.equal(camera.position.y, start.y);
    down('Space');
    controls.update(0.05);
    up('Space');
    const airborne = camera.position.y;
    down('KeyC');
    controls.update(0.05);
    up('KeyC');
    assert.ok(camera.position.y < airborne - 0.9);
    assert.equal(controls.currentMovement, 'flight');
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('a queued crouch is cleared by blur and key repeat does not toggle after refocus', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const press = options => browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyC', ...options });
  try {
    press({ metaKey: true });
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'walk');
    press();
    browser.window.dispatch('blur');
    browser.window.dispatch('focus');
    press({ repeat: true });
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'walk');
    browser.window.dispatch('keyup', { code: 'KeyC' });
    press();
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'crouch');
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('gamepad A jumps on land and Space does not lift a swimmer out of deep water', () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const browser = createBrowser([{ connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons }]);
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const startY = camera.position.y;
    buttons[0] = { pressed: true, value: 1 };
    controls.update(1 / 60);
    assert.ok(camera.position.y > startY + 0.08);
    buttons[0] = { pressed: false, value: 0 };
    camera.position.set(30, 0.63, -10);
    for (let frame = 0; frame < 25; frame += 1) controls.update(0.05);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space' });
    controls.update(0.05);
    assert.ok(Math.abs(camera.position.y - 0.63) < 1e-6);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('walking starts when document focus returns after the focus notification', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const move = () => browser.window.dispatch('keydown', { target: browser.document.body, code: 'KeyW' });
  let focused = false;
  browser.document.hasFocus = () => focused;
  browser.document.activeElement = browser.document.body;

  try {
    browser.window.dispatch('focus');
    move();
    controls.update(0.05);
    assert.equal(camera.position.z, SPAWN.z);

    focused = true;
    controls.update(0.05);
    assert.equal(camera.position.z, SPAWN.z);
    move();
    controls.update(0.05);
    assert.ok(camera.position.z < SPAWN.z - 0.25);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('gamepad Y toggles on press edges and does not trigger while focus is lost', () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const gamepad = { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons };
  const browser = createBrowser([gamepad]);
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  const setY = pressed => { buttons[3] = { pressed, value: Number(pressed) }; };

  try {
    setY(true);
    controls.update(0);
    controls.update(0);
    setY(false);
    controls.update(0);
    let focused = false;
    browser.document.hasFocus = () => focused;
    browser.window.dispatch('blur');
    setY(true);
    controls.update(0);
    browser.window.dispatch('focus');
    focused = true;
    controls.update(0);
    assert.deepEqual(modes, ['flight']);

    setY(false);
    controls.update(0);
    setY(true);
    controls.update(0);
    assert.deepEqual(modes, ['flight', 'walk']);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('crouch ends when walking into the water, and swimming again leads to standing on land', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  const move = (key, frames) => {
    browser.window.dispatch('keydown', { target: browser.canvas, code: key });
    for (let i = 0; i < frames; i += 1) controls.update(0.05);
    browser.window.dispatch('keyup', { target: browser.canvas, code: key });
  };
  try {
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyC' });
    controls.update(0.05);
    assert.equal(controls.currentMovement, 'crouch');
    move('KeyW', 133);
    browser.window.dispatch('keyup', { code: 'KeyC' });
    assert.deepEqual(modes, ['crouch', 'wade', 'swim']);
    assert.ok(groundHeight(camera.position.x, camera.position.z) < SEA_LEVEL - 1.1);
    assert.ok(camera.position.y > SEA_LEVEL + 0.4 && camera.position.y < SEA_LEVEL + 1);
    move('KeyS', 152);
    assert.deepEqual(modes, ['crouch', 'wade', 'swim', 'wade', 'walk']);
    assert.ok(camera.position.z >= SPAWN.z - 1.0);
    assert.ok(Math.abs(camera.position.y - groundHeight(camera.position.x, camera.position.z) - 1.65) < 1e-6);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('C starts a dive, release holds depth, and Space resurfaces for travel onto land', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  const hold = code => browser.window.dispatch('keydown', { target: browser.canvas, code });
  const release = code => browser.window.dispatch('keyup', { code });
  const update = frames => {
    for (let i = 0; i < frames; i += 1) {
      controls.update(0.05);
      assert.ok(camera.position.y > groundHeight(camera.position.x, camera.position.z));
    }
  };
  try {
    camera.position.set(-12, SEA_LEVEL + 0.63, 49);
    camera.rotation.set(0, 0, 0);
    update(2);
    hold('KeyC');
    release('KeyC');
    update(12);
    assert.equal(controls.currentMovement, 'dive');
    const diveY = camera.position.y;
    assert.ok(diveY < SEA_LEVEL - 0.5);
    update(20);
    assert.equal(camera.position.y, diveY);

    hold('KeyW');
    update(10);
    release('KeyW');
    assert.ok(camera.position.z < 47.3);
    assert.equal(camera.position.y, diveY);

    hold('Space');
    release('Space');
    update(20);
    assert.equal(controls.currentMovement, 'swim');
    assert.ok(Math.abs(camera.position.y - SEA_LEVEL - 0.63) < 1e-6);
    hold('KeyS');
    update(140);
    assert.deepEqual(modes, ['swim', 'dive', 'swim', 'wade', 'walk']);
    assert.ok(camera.position.z > 68);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('gamepad B descends to the seabed and A surfaces without a jump', () => {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, value: 0 }));
  const browser = createBrowser([{ connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons }]);
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const setButton = (index, pressed) => { buttons[index] = { pressed, value: Number(pressed) }; };
  try {
    camera.position.set(30, SEA_LEVEL + 0.63, 58);
    setButton(1, true);
    for (let i = 0; i < 40; i += 1) controls.update(0.05);
    assert.equal(controls.currentMovement, 'dive');
    assert.ok(camera.position.y - groundHeight(30, 58) > 0.5);
    assert.ok(camera.position.y - groundHeight(30, 58) < 0.8);
    const bottomY = camera.position.y;
    setButton(1, false);
    for (let i = 0; i < 20; i += 1) controls.update(0.05);
    assert.equal(camera.position.y, bottomY);
    setButton(0, true);
    for (let i = 0; i < 40; i += 1) controls.update(0.05);
    assert.equal(controls.currentMovement, 'swim');
    assert.ok(Math.abs(camera.position.y - SEA_LEVEL - 0.63) < 1e-6);
    setButton(0, false);
    controls.update(0.05);
    setButton(1, true);
    for (let i = 0; i < 40; i += 1) controls.update(0.05);
    assert.equal(camera.position.y, bottomY);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('a shelving seabed brings a diver back to the surface before reaching the beach', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  try {
    camera.position.set(-12, SEA_LEVEL + 0.63, 55);
    camera.rotation.set(0, 0, 0);
    controls.update(0.05);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyC' });
    for (let i = 0; i < 15; i += 1) controls.update(0.05);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyS' });
    for (let i = 0; i < 110; i += 1) controls.update(0.05);
    assert.deepEqual(modes, ['swim', 'dive', 'wade', 'walk']);
    assert.ok(camera.position.z > 68);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('an underwater cliff blocks horizontal travel at the bottom', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    camera.position.set(99, SEA_LEVEL + 0.63, -133.5);
    camera.rotation.set(0, 0, 0);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyC' });
    for (let i = 0; i < 80; i += 1) controls.update(0.05);
    const startY = camera.position.y;
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyS' });
    for (let i = 0; i < 40; i += 1) controls.update(0.05);
    assert.equal(controls.currentMovement, 'dive');
    assert.ok(camera.position.z < -132.5);
    assert.ok(camera.position.y - startY < 0.2);
    assert.ok(camera.position.y > groundHeight(camera.position.x, camera.position.z));
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('a submerged rock blocks a deep dive and leaves room to swim over it', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const rockHeight = SEA_LEVEL - 1.65;
  const rock = new Triangle(new Vector3(-12.8, rockHeight, 49.5), new Vector3(-11.2, rockHeight, 49.5),
    new Vector3(-12, rockHeight, 48.5));
  const down = new Ray(new Vector3(), new Vector3(0, -1, 0));
  const hit = new Vector3();
  const controls = createControls(browser, camera, {
    diveObstacleHeight(x, z) {
      down.origin.set(x, SEA_LEVEL, z);
      return down.intersectTriangle(rock.a, rock.b, rock.c, false, hit)?.y;
    },
  });
  const hold = code => browser.window.dispatch('keydown', { target: browser.canvas, code });
  const release = code => browser.window.dispatch('keyup', { code });
  const update = frames => { for (let i = 0; i < frames; i += 1) controls.update(0.05); };
  try {
    camera.position.set(-12, SEA_LEVEL + 0.63, 50.3);
    camera.rotation.set(0, 0, 0);
    hold('KeyC');
    update(25);
    hold('KeyW');
    update(15);
    assert.equal(controls.currentMovement, 'dive');
    assert.ok(camera.position.y < rockHeight && camera.position.z >= 49.5 && camera.position.z < 49.7);

    release('KeyW');
    release('KeyC');
    hold('Space');
    release('Space');
    update(25);
    assert.equal(controls.currentMovement, 'swim');
    hold('KeyC');
    release('KeyC');
    update(15);
    hold('KeyW');
    update(3);
    release('KeyW');
    assert.ok(camera.position.z < 49.5 && camera.position.z > 48.5);
    assert.ok(camera.position.y > rockHeight);

    hold('KeyC');
    update(15);
    assert.ok(camera.position.y - rockHeight > 0.5 && camera.position.y - rockHeight < 0.8);
    hold('KeyW');
    update(8);
    assert.ok(camera.position.z < 48.5);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('ending flight above deep water settles into swimming at the same horizontal position', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  try {
    controls.toggleFlight();
    camera.position.set(30, 12, -10);
    controls.toggleFlight();
    for (let i = 0; i < 60; i += 1) controls.update(0.05);
    assert.equal(modes.at(-1), 'swim');
    assert.equal(camera.position.x, 30);
    assert.equal(camera.position.z, -10);
    assert.ok(camera.position.y > SEA_LEVEL && camera.position.y < SEA_LEVEL + 1);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('both flight transitions need a landing site, including XR input', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: () => 0,
    flightUnavailable: x => x < 10 ? 'landing site required' : undefined,
  });
  try {
    controls.toggleFlight();
    assert.equal(controls.currentMovement, 'walk');
    camera.position.x = 11;
    controls.toggleFlight();
    assert.equal(controls.currentMovement, 'flight');
    camera.position.x = 8;
    controls.updateXR(0, { flight: true }, { yaw: 0 });
    assert.equal(controls.currentMovement, 'flight');
    camera.position.x = 11;
    controls.updateXR(0, { flight: true }, { yaw: 0 });
    assert.equal(controls.currentMovement, 'walk');
  } finally { controls.dispose(); browser.cleanup(); }
});

test('dry land, open water and free flight use the faster travel speeds', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const travelForHalfSecond = () => {
    const start = camera.position.z;
    for (let frame = 0; frame < 10; frame += 1) controls.update(0.05);
    return start - camera.position.z;
  };
  try {
    camera.rotation.set(0, 0, 0);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    assert.ok(Math.abs(travelForHalfSecond() - 3.2) < 1e-6);
    camera.position.set(30, 0.63, -10);
    assert.ok(Math.abs(travelForHalfSecond() - 2.05) < 1e-6);
    camera.position.set(30, 100, -10);
    controls.toggleFlight();
    assert.ok(Math.abs(travelForHalfSecond() - 10.25) < 1e-6);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('walking near the edge of the ravine tread passes the inside of its bend', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  try {
    const x = -60.9333, z = 308.4256;
    camera.position.set(x, groundHeight(x, z) + 1.65, z);
    camera.rotation.set(0, Math.atan2(-0.3327, -0.9430), 0);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    for (let frame = 0; frame < 24; frame += 1) controls.update(1 / 60);
    assert.ok(camera.position.z > z + 2, 'walking stopped on the worn part of the bend');
    assert.equal(controls.currentMovement, 'walk');
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('the upland lake uses its own water level for floating, diving, and surfacing', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const controls = createControls(browser, camera);
  const { x, z, level } = UPLAND_LAKE;
  const press = code => browser.window.dispatch('keydown', { target: browser.canvas, code });
  const release = code => browser.window.dispatch('keyup', { code });
  const advance = frames => { for (let frame = 0; frame < frames; frame++) controls.update(0.05); };
  try {
    camera.position.set(x, level + 0.63, z);
    advance(1);
    assert.equal(controls.currentMovement, 'swim');
    press('KeyC');
    advance(18);
    release('KeyC');
    assert.equal(controls.currentMovement, 'dive');
    assert.ok(camera.position.y < level - 1 && camera.position.y > groundHeight(x, z));
    press('Space');
    advance(26);
    assert.equal(controls.currentMovement, 'swim');
    assert.ok(Math.abs(camera.position.y - level - 0.63) < 0.0001);
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('walking connects the beach, forest, lake, ridge and both vermilion stairs', () => {
  const browser = createBrowser();
  const camera = new PerspectiveCamera();
  const modes = [];
  const controls = createControls(browser, camera, { onMovementChange: mode => modes.push(mode) });
  const walkThrough = (id, points) => {
    for (const point of points) {
      for (let frame = 0; frame < 48; frame += 1) {
        const dx = point.x - camera.position.x;
        const dz = point.z - camera.position.z;
        const distance = Math.hypot(dx, dz);
        if (distance < 0.035) break;
        camera.rotation.set(0, Math.atan2(-dx, -dz), 0);
        controls.update(Math.min(0.05, distance / 6.4));
      }
      assert.ok(Math.hypot(point.x-camera.position.x, point.z-camera.position.z) < 0.08,
        `${id} trail is blocked near (${Math.round(point.x)}, ${Math.round(point.z)})`);
    }
  };
  try {
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    const [approach, ravine, ford, headwater] = FOREST_WALKS;
    const entrance = approach.points[0];
    const coastAccess = [...COAST_WALKS[0].points].reverse();
    const startOfForest = coastAccess.findIndex(point => Math.hypot(point.x - entrance.x, point.z - entrance.z) < 0.08);
    assert.ok(startOfForest > 0);
    walkThrough('beach to forest', coastAccess.slice(0, startOfForest + 1));
    walkThrough(approach.id, approach.points);
    walkThrough(ravine.id, ravine.points);
    const [saddle, lake, ridge] = UPLAND_WALKS;
    walkThrough(saddle.id, saddle.points);
    walkThrough(lake.id, lake.points);
    const ridgeStart = ridge.points[0];
    const lakeToRidge = lake.points.findIndex(point => Math.hypot(point.x - ridgeStart.x, point.z - ridgeStart.z) < 0.06);
    assert.ok(lakeToRidge > 0);
    walkThrough('lake to ridge', lake.points.slice(1, lakeToRidge + 1));
    walkThrough(ridge.id, ridge.points);
    const [vermilionApproach, westSteps, eastSteps, hillsideReturn] = INARI_WALKS;
    walkThrough(vermilionApproach.id, vermilionApproach.points);
    walkThrough(westSteps.id, westSteps.points);
    walkThrough('west stairs downhill', [...westSteps.points].reverse());
    walkThrough(eastSteps.id, eastSteps.points);
    walkThrough(hillsideReturn.id, hillsideReturn.points);
    const oldOverlook = ford.points.at(-1);
    camera.position.set(oldOverlook.x, groundHeight(oldOverlook.x, oldOverlook.z) + 1.65, oldOverlook.z);
    walkThrough(ford.id, [...ford.points].reverse());
    const creekFork = headwater.points[0];
    walkThrough('fork to headwater', ford.points.slice(0,
      ford.points.findIndex(point => Math.hypot(point.x - creekFork.x, point.z - creekFork.z) < 0.08) + 1));
    walkThrough(headwater.id, headwater.points);

    for (const { id, points } of COAST_WALKS) {
      const start = points[0];
      camera.position.set(start.x, groundHeight(start.x, start.z) + 1.65, start.z);
      walkThrough(id, points.slice(1));
    }
    assert.ok(modes.includes('wade'), 'the forest ford did not enter shallow water');
    assert.equal(modes.at(-1), 'walk');
    assert.ok(modes.every(mode => mode === 'walk' || mode === 'wade'));
  } finally {
    controls.dispose();
    browser.cleanup();
  }
});

test('XR walking, flying and diving can retreat from head clearance without diagonal motion advancing into it', async t => {
  for (const mode of ['walk', 'flight', 'dive']) {
    await t.test(mode, () => {
      const browser = createBrowser();
      const camera = new PerspectiveCamera();
      const controls = createControls(browser, camera, {}, {
        bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
        spawn: { x: 0, z: 0, yaw: -Math.PI / 2, pitch: 0 },
        groundHeight: () => mode === 'dive' ? -3 : 0,
        waterLevel: () => mode === 'dive' ? 2 : -Infinity,
        blocksWalking: x => x >= .35,
        flightCeiling: 10,
      });
      try {
        const view = { yaw: -Math.PI / 2, headOffset: new Vector3(.45, 0, .45) };
        const motion = { forward: 0, right: 0, vertical: 0, jump: false, dive: false, flight: false };
        controls.updateXR(.025, { ...motion, flight: mode === 'flight', dive: mode === 'dive' }, view);
        assert.equal(controls.currentMovement, mode);
        for (let frame = 0; frame < 15; frame += 1) {
          controls.updateXR(.025, { ...motion, forward: .6, right: -.8 }, view);
        }
        assert.ok(camera.position.x <= .001, 'diagonal input never advances toward the wall on X');
        for (let frame = 0; frame < 7; frame += 1) {
          controls.updateXR(.025, { ...motion, forward: -1 }, view);
        }
        assert.ok(camera.position.x < -.2, 'movement directly away from the wall is retained');
      } finally {
        controls.dispose();
        browser.cleanup();
      }
    });
  }
});


class SoundFixtureElement extends EventTarget {
  textContent = '';
  hidden = false;
  valueAsNumber = 100;
  attributes = new Map();
  nextElementSibling;
  setAttribute(name, value) { this.attributes.set(name, value); }
  closest() { return null; }
}

function createSoundControlsFixture({ initialOn = false, rejectStart = false } = {}) {
  const windowTarget = new EventTarget(), panel = new SoundFixtureElement();
  const controls = new Map();
  panel.insertAdjacentHTML = () => {};
  panel.querySelector = selector => {
    if (!controls.has(selector)) {
      const element = new SoundFixtureElement();
      element.nextElementSibling = new SoundFixtureElement();
      controls.set(selector, element);
    }
    return controls.get(selector);
  };
  const controllers = [], NativeController = globalThis.AbortController;
  const saved = { master: 1, environmentOn: initialOn, footstepsOn: false, levels: {} };
  let finish, running = false;
  const pending = new Promise((resolve, reject) => { finish = () => {
    if (rejectStart) reject(new Error('fixture start failure')); else { running = true; resolve(); }
  }; });
  const audio = { starts: 0, mixes: [],
    start() { this.starts++; return pending; }, isRunning: () => running,
    setMix(mix) { this.mixes.push(mix); } };
  const restore = [
    overrideGlobal('window', windowTarget),
    overrideGlobal('localStorage', { getItem: () => JSON.stringify(saved), setItem() {} }),
    overrideGlobal('AbortController', class extends NativeController {
      constructor() { super(); controllers.push(this); }
    }),
  ];
  const sound = bindCoastSoundControls(panel, 'cinema', audio, () => {});
  const events = () => ['pageshow', 'click', 'keydown'].reduce((sum, type) => sum + getEventListeners(windowTarget, type).length, 0)
    + [...controls.values()].reduce((sum, element) => sum
      + getEventListeners(element, 'click').length + getEventListeners(element, 'input').length, 0);
  const snapshot = () => [...controls].map(([selector, element]) => ({ selector,
    text: element.textContent, hidden: element.hidden, attributes: [...element.attributes] }));
  return { sound, audio, controls, controllers, finish, pending, events, snapshot,
    cleanup() { sound.dispose(); restore.reverse().forEach(restoreGlobal => restoreGlobal()); } };
}

for (const rejectStart of [false, true]) {
  test(`sound controls retire UI subscriptions without a stack reason and ignore late ${rejectStart ? 'rejection' : 'resolution'}`, async () => {
    const f = createSoundControlsFixture({ rejectStart });
    try {
      assert.equal(f.events(), 10, 'music and existing sound input/button/pageshow registrations');
      f.controls.get('.coast-audio').dispatchEvent(new Event('click'));
      assert.equal(f.audio.starts, 1);
      const signal = f.controllers[0].signal;
      let aborted = 0;
      signal.addEventListener('abort', () => aborted++);
      f.sound.dispose(); f.sound.dispose();
      assert.equal(signal.aborted, true);
      assert.equal(signal.reason, null, 'private UI cancellation does not retain an exception stack');
      assert.equal(aborted, 1);
      assert.equal(f.events(), 0, 'input, button and global subscriptions are removed');
      const snapshot = f.snapshot(), mixes = f.audio.mixes.length;
      f.controls.get('.coast-audio').dispatchEvent(new Event('click'));
      f.controls.get('#coast-volume').dispatchEvent(new Event('input'));
      assert.equal(f.audio.starts, 1); assert.equal(f.audio.mixes.length, mixes);
      f.finish(); await f.pending.catch(() => {}); await Promise.resolve();
      assert.deepEqual(f.snapshot(), snapshot, 'late start does not update retired UI');
    } finally { f.cleanup(); }
  });
}

test('sound control retirement preserves the distinct restore-retry cancellation contract', async () => {
  const f = createSoundControlsFixture({ initialOn: true });
  try {
    assert.equal(f.controllers.length, 2);
    assert.equal(f.events(), 12, 'restore retry adds its two global subscriptions');
    f.sound.dispose();
    assert.equal(f.controllers[0].signal.reason, null);
    assert.equal(f.controllers[1].signal.aborted, true);
    assert.equal(f.controllers[1].signal.reason.name, 'AbortError', 'other cancellation reasons are unchanged');
    assert.equal(f.events(), 0);
    f.finish(); await f.pending;
  } finally { f.cleanup(); }
});

test('explicit posture preserves support and seat height, rejects water/air and sweeps the tracked head', () => {
  const browser = createBrowser(), camera = new PerspectiveCamera();
  let water = -Infinity, obstacle = false;
  const controls = createControls(browser, camera, {}, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 }, spawn: { x: 0, z: 0, yaw: 0, pitch: 0 },
    groundHeight: () => 3, waterLevel: () => water, flightCeiling: 20,
    blocksWalking: (x, _z, foot) => obstacle && x > .3 && foot > 3.95 && foot < 4.22,
  });
  try {
    assert.equal(controls.viewPosture, 'standing');
    const foot = camera.position.y - controls.eyeHeight;
    const low = controls.requestPosture('crouch', { headOffset: new Vector3() });
    assert.equal(low.changed, true); assert.ok(Math.abs(low.eyeHeightDelta + .5) < 1e-10);
    assert.ok(Math.abs(camera.position.y - controls.eyeHeight - foot) < 1e-10);
    assert.deepEqual(controls.requestPosture('crouch'), { changed: false, posture: 'crouch', eyeHeightDelta: 0 });
    obstacle = true;
    const denied = controls.requestPosture('standing', { headOffset: new Vector3(.45, 0, 0) });
    assert.equal(denied.changed, false); assert.equal(denied.reason.code, 'POSTURE_HEAD_BLOCKED');
    assert.equal(controls.viewPosture, 'crouch');
    obstacle = false; assert.equal(controls.requestPosture('standing').changed, true);
    water = 3.5; assert.equal(controls.readPostureAvailability('crouch').enabled, false);
    water = -Infinity; controls.toggleFlight(); assert.equal(controls.readPostureAvailability('crouch').enabled, false);
    controls.relocate({ x: 0, z: 0, yaw: 0, pitch: 0, seatedEyeHeight: 1 });
    assert.equal(controls.viewPosture, 'crouch'); assert.equal(controls.eyeHeight, 1);
    assert.ok(Math.abs(controls.requestPosture('standing').eyeHeightDelta - .65) < 1e-10);
    assert.ok(Math.abs(controls.requestPosture('crouch').eyeHeightDelta + .65) < 1e-10);
  } finally { controls.dispose(); browser.cleanup(); }
});

function createPostureViewFixture(patch = {}) {
  const browser = createBrowser(), camera = new PerspectiveCamera(), view = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    bounds: { minX: -10, maxX: 10, minZ: -10, maxZ: 10 },
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: () => 0, flightCeiling: 20, ...patch,
  });
  return { browser, camera, view, controls,
    read() { controls.copyDesktopView(view); return view.position.y; },
    cleanup() { controls.dispose(); browser.cleanup(); },
  };
}

test('desktop posture view is continuous on reversal while body support and posture results stay immediate', () => {
  const f = createPostureViewFixture();
  try {
    const initial = f.read();
    const result = f.controls.requestPosture('crouch');
    assert.equal(result.changed, true);
    assert.ok(Math.abs(result.eyeHeightDelta + .5) < 1e-12);
    assert.equal(f.controls.eyeHeight, 1.15);
    assert.equal(f.camera.position.y, 1.15);
    assert.equal(f.camera.position.y - f.controls.eyeHeight, 0);
    assert.equal(f.controls.isGrounded, true);
    assert.equal(f.read(), initial, 'logical posture change does not jump the desktop view');
    f.controls.updateDesktopView(.06);
    const reversedAt = f.read();
    assert.ok(reversedAt > 1.15 && reversedAt < initial);
    const geometry = new BoxGeometry(.08, .08, .08), material = new MeshBasicMaterial();
    const target = new Mesh(geometry, material), pointer = new Vector2(), ray = new Raycaster();
    try {
      target.position.copy(f.view.position).addScaledVector(f.view.getWorldDirection(new Vector3()), 2);
      target.updateMatrixWorld(true);
      ray.setFromCamera(pointer, f.view);
      assert.equal(ray.intersectObject(target).length, 2, 'the displayed centre ray hits the real mesh in the intermediate view');
      f.camera.updateMatrixWorld(true);
      ray.setFromCamera(pointer, f.camera);
      assert.equal(ray.intersectObject(target).length, 0, 'the logical camera ray misses because its height has already changed');
    } finally { geometry.dispose(); material.dispose(); }
    f.controls.requestPosture('standing');
    assert.equal(f.read(), reversedAt, 'reversal starts at the current displayed height');
    f.controls.updateDesktopView(.09);
    assert.ok(f.read() > reversedAt && f.read() < initial);
    f.controls.updateDesktopView(.09);
    assert.equal(f.read(), initial, 'finite duration finishes at the exact body height');
    f.camera.rotation.set(.3, .7, 0);
    f.camera.fov = 74; f.camera.updateProjectionMatrix();
    f.controls.copyDesktopView(f.view);
    assert.ok(f.view.quaternion.equals(f.camera.quaternion), 'event-time copy uses the latest look rotation');
    assert.ok(f.view.projectionMatrix.equals(f.camera.projectionMatrix));
    assert.ok(f.view.getWorldPosition(new Vector3()).equals(f.view.position));
  } finally { f.cleanup(); }
});

test('XR travel does not mount desktop movement handlers until return or lose pending lock events', () => {
  const browser = createBrowser();
  const controls = new CoastControls(new PerspectiveCamera(), browser.canvas, {
    onMovementChange() {}, onLockChange() {}, onLockError() {},
  }, undefined, false);
  const count = (host, key) => host.listeners.get(key)?.length ?? 0;
  try {
    assert.equal(count(browser.window, 'keydown'), 0);
    assert.equal(count(browser.document, 'pointerlockchange'), 1);
    for (const enabled of [true, true, false, false, true]) {
      controls.setDesktopInputEnabled(enabled);
      assert.equal(count(browser.window, 'keydown'), Number(enabled));
      assert.equal(count(browser.canvas, 'mousemove'), Number(enabled));
      assert.equal(count(browser.document, 'visibilitychange'), Number(enabled));
    }
    controls.dispose();
    controls.setDesktopInputEnabled(true);
    assert.equal(count(browser.window, 'keydown'), 0);
    assert.equal(count(browser.document, 'pointerlockchange'), 0);
  } finally { controls.dispose(); browser.cleanup(); }
});

test('desktop frame gaps preserve visible posture steps without replaying suspended time', () => {
  const f = createPostureViewFixture();
  try {
    const advance = seconds => {
      f.controls.updateDesktopView(desktopPostureFrameSeconds(seconds));
      return f.read();
    };
    f.controls.requestPosture('crouch');
    const start = advance(.0166);
    const delayed = advance(.1666);
    assert.ok(start > 1.63 && delayed < 1.63 && delayed > 1.17);
    assert.equal(f.controls.requestPosture('standing').changed, true);
    assert.equal(f.read(), delayed);
    const heights = [.2, .1, .3, .08].map(advance);
    assert.ok(heights.every((height, i) => height > (heights[i - 1] ?? delayed)));
    assert.equal(heights.at(-1), 1.65);
    f.controls.requestPosture('crouch');
    assert.ok(advance(2) > 1.15, 'a visible stall is not a tab suspension');
    f.browser.document.visibilityState = 'hidden';
    f.browser.document.dispatch('visibilitychange');
    assert.equal(f.read(), 1.15);
    f.browser.document.visibilityState = 'visible';
    f.browser.document.dispatch('visibilitychange');
    f.controls.requestPosture('standing');
    assert.equal(advance(.03), advance(NaN));
    assert.equal(advance(Infinity), advance(-1));
    for (let i = 0; i < 5; ++i) advance(.03);
    assert.equal(f.read(), 1.65);
  } finally { f.cleanup(); }
});

test('posture duration follows elapsed seconds across frame partitions and finishes while movement is paused', () => {
  const at = deltas => {
    const f = createPostureViewFixture();
    try {
      f.controls.requestPosture('crouch');
      // No movement update: an open menu must not leave presentation halfway through a change.
      for (const dt of deltas) f.controls.updateDesktopView(dt);
      return f.read();
    } finally { f.cleanup(); }
  };
  assert.ok(Math.abs(at([.09]) - at(Array(9).fill(.01))) < 1e-12);
  assert.ok(Math.abs(at([.03, .03, .03]) - 1.4) < 1e-12);
  assert.equal(at([.18]), 1.15);
  assert.equal(at(Array(18).fill(.01)), 1.15);
  assert.equal(at([2]), 1.15, 'a long frame settles instead of inheriting the physics time cap');
  assert.equal(at([NaN, Infinity, -.1]), 1.65, 'invalid or negative elapsed time cannot move the view');
});

test('descending visual head waits at a foot-dependent low opening until it fits', () => {
  const f = createPostureViewFixture({
    // The head lies above this region; selecting by head height would incorrectly return Infinity.
    ceilingHeight: (_x, z, foot) => z < -.1 && foot < .05 ? 1.5 : Infinity,
  });
  try {
    f.controls.requestPosture('crouch');
    f.browser.window.dispatch('keydown', { target: f.browser.canvas, code: 'KeyW' });
    f.controls.update(.02);
    assert.equal(f.camera.position.z, 0, 'the crouched body cannot carry the still-high view through the opening');
    f.controls.updateDesktopView(.09);
    f.controls.update(.02);
    assert.equal(f.camera.position.z, 0);
    f.controls.updateDesktopView(.06);
    f.controls.update(.02);
    assert.ok(f.camera.position.z < -.1, 'movement resumes as soon as the visible head fits');
    assert.ok(f.read() <= 1.25, 'presentation preserves the opening clearance');
    assert.equal(f.camera.position.y - f.controls.eyeHeight, 0);
    const blocked = f.controls.requestPosture('standing');
    assert.equal(blocked.changed, false);
    assert.equal(blocked.reason.code, 'POSTURE_HEAD_BLOCKED');
    f.controls.updateDesktopView(.03);
    assert.equal(f.read(), 1.15);
  } finally { f.cleanup(); }
});

test('posture presentation cannot survive water, jumping, flight, relocation, reduced motion or XR entry', () => {
  let water = -Infinity;
  const f = createPostureViewFixture({ waterLevel: () => water });
  const begin = () => {
    water = -Infinity;
    f.controls.relocate({ x: 0, z: 0, yaw: 0, pitch: 0 });
    f.controls.requestPosture('crouch');
    assert.equal(f.read(), 1.65);
  };
  try {
    begin(); water = .5;
    assert.equal(f.read(), f.camera.position.y);
    begin();
    f.browser.window.dispatch('keydown', { target: f.browser.canvas, code: 'Space' });
    f.controls.update(.02);
    assert.equal(f.controls.isGrounded, false);
    assert.equal(f.read(), f.camera.position.y);
    begin(); f.controls.toggleFlight();
    assert.equal(f.read(), f.camera.position.y);
    begin(); f.controls.relocate({ x: 2, z: 3, yaw: 1, pitch: 0, seatedEyeHeight: 1 });
    assert.equal(f.read(), 1);
    assert.equal(f.view.position.x, 2); assert.equal(f.view.position.z, 3);
    begin(); f.controls.updateDesktopView(.02, true);
    assert.equal(f.read(), 1.15);
    begin(); f.controls.setDesktopInputEnabled(false);
    assert.equal(f.read(), 1.15);
    f.controls.setDesktopInputEnabled(true);
    assert.equal(f.read(), 1.15, 'return from XR has no old desktop offset');
    begin();
    f.controls.updateXR(0, { forward: 0, right: 0, vertical: 0, jump: false, dive: false, flight: false },
      { yaw: 0, headOffset: new Vector3() });
    assert.equal(f.read(), 1.15);
    f.controls.requestPosture('standing', { headOffset: new Vector3() });
    assert.equal(f.read(), 1.65, 'XR posture requests retain their immediate rig-height contract');
    begin(); f.controls.dispose();
    assert.equal(f.read(), f.camera.position.y);
  } finally { f.cleanup(); }
});


test('unbounded navigation keeps unsupported flight and falling finite on desktop and XR', () => {
  const browser = createBrowser(), camera = new PerspectiveCamera();
  const controls = createControls(browser, camera, {}, {
    spawn: { x: 0, z: 0, yaw: 0, pitch: 0 }, groundHeight: x => x < 50 ? 0 : undefined,
  });
  const input = { forward: 0, right: 1, vertical: 1, jump: false, dive: false, flight: false };
  try {
    controls.toggleFlight(); camera.position.set(33, 450, 0);
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'Space' });
    for (let i = 0; i < 5; i++) controls.update(.05);
    assert.ok(camera.position.y > 451, 'optional ceiling does not retain the overlook height limit');
    controls.releaseInput();
    for (let i = 0; i < 10; i++) controls.updateXR(.05, input, { yaw: 0, headOffset: new Vector3(.6, .2, 0) });
    assert.ok(camera.position.x > 34, 'body and tracked head cross the old bounds');
    camera.position.set(30000, 600, 0);
    controls.toggleFlight();
    for (let i = 0; i < 20; i++) controls.update(.05);
    assert.ok(camera.position.y < 600 && camera.position.y > 570);
    assert.equal(controls.isGrounded, false);
    assert.ok(camera.position.toArray().every(Number.isFinite));
    controls.toggleFlight();
    const height = camera.position.y;
    for (let i = 0; i < 5; i++) controls.updateXR(.05, { ...input, right: 0 }, { yaw: 0, headOffset: new Vector3() });
    assert.ok(camera.position.y > height, 'flight can resume above unsupported space');
    controls.relocate({ x: 30000, z: 0, yaw: 0, pitch: 0 });
    assert.ok(camera.position.toArray().every(Number.isFinite), 'unsupported poses never place the camera at infinity');
  } finally { controls.dispose(); browser.cleanup(); }
});

test('overlook landing joints permit the recorded gamepad descent at small frame steps', async t => {
  const deck = createOverlookDeck({ value: 0 }, { value: 0 });
  const evidence = [];
  try {
    await t.test('shallow joint clearance keeps both authored landing guards solid', () => {
      const navigation = createOverlookNavigation(() => 340, deck.navigationGeometry,
        { x: 25.85, z: 13.5, floorY: 353.2, yaw: 0, pitch: 0 });
      const foot = 353.1815, previousFoot = 353.2;
      assert.equal(navigation.blocksWalking(25.85, 13, foot, previousFoot, 1.65), false,
        'the previous tile is floor during the measured 18.5mm joint descent');
      assert.equal(navigation.blocksWalking(27.15, 13, foot, previousFoot, 1.65), true,
        'the actual outer landing guard still blocks the unchanged body capsule');
      assert.equal(navigation.blocksWalking(21, 12.1, foot, previousFoot, 1.65), true,
        'the actual front terrace guard remains solid');
    });
    for (const rate of [144, 60]) await t.test(`${rate}Hz`, () => {
      const start = [25.582714080810547, 354.8500061035156, 13.485917091369629];
      const yaw = Math.atan2(-0.727493166923523, 0.6788129210472107);
      const gamepad = { connected: true, mapping: 'standard',
        axes: [-0.7653320401481402, -0.7423857151150691, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
      const browser = createBrowser([gamepad]), camera = new PerspectiveCamera();
      // Real authored floor/rail triangles; low terrain cannot mask the landing.
      const navigation = createOverlookNavigation(() => 340, deck.navigationGeometry,
        { x: start[0], z: start[2], floorY: start[1] - 1.65, yaw, pitch: 0 });
      const row = { rate, start, target: [25.85, -4], tolerance: .27, timeLimitSeconds: 15,
        axes: [...gamepad.axes], supports: 0, blocked: 0, blockers: [], samples: [], minDistance: Infinity };
      let step = 0;
      const observed = { ...navigation,
        supportAt(...args) { row.supports++; return navigation.supportAt(...args); },
        blocksWalking(x, z, foot, previousFoot, bodyHeight) {
          const result = navigation.blocksWalking(x, z, foot, previousFoot, bodyHeight);
          if (result) {
            row.blocked++;
            if (row.blockers.length < 16) row.blockers.push({ step, x, z, foot, previousFoot,
              drop: previousFoot - foot, support: navigation.supportAt(x, z, previousFoot + .025),
              blockedAtPreviousFoot: navigation.blocksWalking(x, z, previousFoot, previousFoot, bodyHeight) });
          }
          return result;
        },
      };
      const controls = createControls(browser, camera, {}, observed);
      camera.position.set(...start);
      try {
        for (; step < rate * 15; step++) {
          controls.update(1 / rate);
          const distance = Math.hypot(camera.position.x - 25.85, camera.position.z + 4);
          row.minDistance = Math.min(row.minDistance, distance);
          if (step % Math.ceil(rate / 4) === 0 && row.samples.length < 64) {
            row.samples.push({ step, position: camera.position.toArray(), distance });
          }
          if (distance < .27) break;
        }
        row.steps = step; row.final = camera.position.toArray();
        row.reached = row.minDistance < .27;
        row.lowerHeight = Math.abs(camera.position.y - (346 + controls.eyeHeight)) < .12;
        evidence.push(row);
        t.diagnostic(JSON.stringify({ rate, reached: row.reached, minDistance: row.minDistance,
          final: row.final, blocked: row.blocked, firstBlocker: row.blockers[0] ?? null }));
        assert.equal(row.reached, true, 'the original fixed stick must reach the unchanged .27m target within 15s');
        assert.equal(row.lowerHeight, true, 'the descent must return to the original lower-deck height');
      } finally { controls.dispose(); browser.cleanup(); }
    });
  } finally {
    if (process.env.COAST_WALK_EVIDENCE) writeFileSync(process.env.COAST_WALK_EVIDENCE, JSON.stringify(evidence));
    deck.dispose();
  }
});

test('overlook controls climb the preserved stair and land on terrain beyond the deck', () => {
  const browser = createBrowser(), camera = new PerspectiveCamera();
  const deck = createOverlookDeck({ value: 0 }, { value: 0 });
  const navigation = createOverlookNavigation(() => 340, deck.navigationGeometry,
    { x: 25.85, z: -3.4, yaw: Math.PI, pitch: 0, floorY: 346 });
  const controls = createControls(browser, camera, {}, navigation);
  try {
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    for (let i = 0; i < 52; i++) controls.update(.05);
    assert.ok(camera.position.z > 12.5, `stairs must remain reachable: z=${camera.position.z}`);
    assert.ok(Math.abs(camera.position.y - 354.85) < .02);
    controls.releaseInput(); camera.rotation.y = 0;
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    for (let i = 0; i < 52; i++) controls.update(.05);
    assert.ok(camera.position.z < -3.2 && Math.abs(camera.position.y - 347.65) < .02, 'stairs remain usable downhill');
    controls.releaseInput(); controls.toggleFlight();
    camera.position.set(29, 350, -20); camera.rotation.y = 0;
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    for (let i = 0; i < 12; i++) controls.update(.05);
    assert.ok(camera.position.z < -30, 'flight crosses the visible parapet above its top');
    controls.releaseInput(); controls.toggleFlight();
    for (let i = 0; i < 35; i++) controls.update(.05);
    assert.ok(Math.abs(camera.position.y - 341.65) < .001, 'land on actual terrain, not the old global deck height');
    const start = camera.position.clone();
    browser.window.dispatch('keydown', { target: browser.canvas, code: 'KeyW' });
    for (let i = 0; i < 8; i++) controls.update(.05);
    assert.ok(camera.position.distanceTo(start) > 2);
    assert.ok(Math.abs(camera.position.y - 341.65) < .001);
    assert.equal(controls.isGrounded, true);
  } finally { controls.dispose(); browser.cleanup(); deck.dispose(); }
});
