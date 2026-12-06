import './immersive-test-loader.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Matrix4 } from 'three';
const { ImmersiveControls } = await import('../src/xr/ImmersiveControls.ts');
const { describeImmersiveGuide, IMMERSIVE_GUIDE_MEANINGS } = await import('../src/xr/ImmersiveRoles.ts');

function source(side, profile = 'meta-quest-touch-plus') {
  return { handedness: side, targetRayMode: 'tracked-pointer', profiles: [profile], targetRaySpace: {}, gripSpace: {},
    gamepad: { mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 8 }, () => ({ pressed: false, touched: false, value: 0 })) } };
}
function fixture(hand = 'left', sources = [source('left'), source('right')]) {
  const input = new ImmersiveControls(); input.setMenuHand(hand);
  const lost = new Set(), reference = {}, session = { inputSources: sources };
  const frame = { session, getPose(space) { return lost.has(space) ? null : { transform: { matrix: new Matrix4().toArray() }, emulatedPosition: false }; } };
  let time = 0;
  const step = (open = false, delta = 16) => { time += delta; return input.sample(frame, reference, open, time); };
  for (let i = 0; i < 4; i++) step();
  return { input, frame, lost, sources, step };
}
function button(source, index, pressed) { Object.assign(source.gamepad.buttons[index], { pressed, value: Number(pressed) }); }
for (const menuHand of ['left', 'right']) test(`${menuHand} menu role preserves all face/stick actions and masks scene actions while open`, () => {
  const f = fixture(menuHand), menu = f.sources.find(source => source.handedness === menuHand), point = f.sources.find(source => source !== menu);
  assert.equal(f.input.ready, true); assert.equal(f.input.uiSource, point);
  button(menu, 4, true); assert.equal(f.step().menu, true); assert.equal(f.step().menu, false);
  button(menu, 4, false); f.step(); button(menu, 5, true); assert.equal(f.step().flight, true);
  button(menu, 5, false); f.step(); button(point, 4, true);
  const jump = f.step(); assert.equal(jump.jump, true); assert.equal(jump.vertical, 1);
  button(point, 4, false); f.step(); button(point, 5, true);
  const dive = f.step(); assert.equal(dive.dive, true); assert.equal(dive.vertical, -1);
  button(point, 5, false); f.step(); menu.gamepad.axes[3] = -1; assert.equal(f.step().forward, 1);
  assert.equal(f.step(true).forward, 0); assert.equal(f.step(false).forward, 0, 'menu departure requires movement neutral');
  menu.gamepad.axes[3] = 0; f.step(); menu.gamepad.axes[3] = -1; assert.equal(f.step().forward, 1);
  menu.gamepad.axes[3] = 0; point.gamepad.axes[2] = 0; f.step(); point.gamepad.axes[2] = 1;
  assert.equal(f.step().snap, -Math.PI / 6); assert.equal(f.step().snap, 0);
  point.gamepad.axes[2] = 0; f.step(true); point.gamepad.axes[3] = 1;
  assert.equal(f.step(true).menuScroll, 1); assert.equal(f.step(true).menuScroll, 1); assert.equal(f.step(true).snap, 0);
  button(menu, 5, true); button(point, 4, true); const masked = f.step(true);
  assert.equal(masked.flight, false); assert.equal(masked.jump, false); assert.equal(masked.vertical, 0);
});
test('unknown face/system/thumbrest buttons neither bind actions nor prevent neutral', () => {
  const f = fixture('left', [source('left', 'unverified-profile'), source('right', 'unverified-profile')]);
  for (const source of f.sources) for (const index of [4, 5, 6, 7]) button(source, index, true);
  f.input.rearm(); f.step(); const value = f.step();
  assert.equal(f.input.ready, true); assert.equal(value.menu || value.flight || value.jump || value.dive, false);
  button(f.sources[0], 3, true); assert.equal(f.step().menu, true);
});
test('role change waits for every bound held input and fresh native lifecycle', () => {
  const f = fixture(), left = f.sources[0];
  button(left, 1, true); f.input.squeezeStart(left); f.input.setMenuHand('right');
  for (let i = 0; i < 5; i++) f.step(); assert.equal(f.input.ready, false);
  button(left, 1, false); for (let i = 0; i < 3; i++) f.step(); assert.equal(f.input.ready, false);
  f.input.squeezeEnd(left); f.step(); f.step(); assert.equal(f.input.ready, true); assert.equal(f.input.uiSource, left);
});
test('single-controller fallback is UI-only, delayed, neutral, and does not change saved roles', () => {
  const f = fixture(), [left, right] = f.sources;
  button(right, 0, true); f.input.selectStart(right);
  f.lost.add(right.targetRaySpace); f.lost.add(right.gripSpace);
  f.step(false, 100); f.step(false, 199); assert.equal(f.input.uiSource, undefined);
  f.step(false, 101); f.step(); f.step(); assert.equal(f.input.uiSource, left); assert.equal(f.input.ready, true);
  assert.equal(f.input.menuHand, 'left'); assert.equal(f.input.pointSource, right);
  left.gamepad.axes[3] = -1; assert.equal(f.step().forward, 1, 'movement stays on the saved menu side');
  left.gamepad.axes[3] = 0; button(right, 0, false); f.input.selectEnd(right);
  f.lost.clear(); f.step(false, 10); f.step(false, 599); assert.equal(f.input.uiSource, left);
  f.step(false, 1); assert.equal(f.input.uiSource, right); assert.equal(f.input.ready, false);
  f.step(); f.step(); assert.equal(f.input.ready, true);
});
test('lost movement pose stops held movement; missing sources do not pin the neutral barrier', () => {
  const f = fixture(), [left] = f.sources; left.gamepad.axes[3] = -1; assert.equal(f.step().forward, 1);
  f.lost.add(left.targetRaySpace); f.lost.add(left.gripSpace);
  for (let i = 0; i < 4; i++) assert.equal(f.step().forward, 0);
  assert.equal(f.input.ready, true);
});
test('hand and gaze admission retain native release and do not invent face actions', () => {
  for (const kind of ['hand', 'gaze']) {
    const source = { handedness: kind === 'hand' ? 'left' : 'none', targetRayMode: kind === 'hand' ? 'tracked-pointer' : 'gaze',
      targetRaySpace: {}, profiles: [], ...(kind === 'hand' ? { hand: new Map() } : {}) };
    const f = fixture('right', [source]); assert.equal(f.input.uiSource, source); assert.equal(f.input.mode, kind);
    f.input.selectStart(source); f.input.rearm(); f.step(); f.step(); assert.equal(f.input.ready, false);
    f.input.selectEnd(source); f.step(); f.step(); assert.equal(f.input.ready, true);
    assert.equal(f.step().jump, false);
  }
});
test('a lone nonpreferred hand uses the same 300ms UI-only fallback and 600ms preferred recovery', () => {
  const hand = side => ({ handedness: side, targetRayMode: 'tracked-pointer', targetRaySpace: {}, profiles: [], hand: new Map() });
  const left = hand('left'), right = hand('right'), f = fixture('left', [left]);
  assert.equal(f.input.uiSource, undefined); f.step(false, 299); f.step(); f.step();
  assert.equal(f.input.uiSource, left); assert.equal(f.input.temporaryPointer, true); assert.equal(f.input.mode, 'hand');
  f.sources.push(right); f.step(false, 1); f.step(false, 599); assert.equal(f.input.uiSource, left);
  f.step(false, 1); assert.equal(f.input.uiSource, right); assert.equal(f.input.ready, false);
  f.step(); f.step(); assert.equal(f.input.ready, true); assert.equal(f.input.menuHand, 'left');
});
test('the guide has thirteen source-derived meanings in both roles without unknown ABXY guesses', () => {
  for (const hand of ['left', 'right']) for (const known of [false, true]) {
    const meanings = describeImmersiveGuide({ menuHand: hand, menuSource: source(hand, known ? 'meta-quest-touch-plus' : 'unverified-profile'),
      pointSource: source(hand === 'left' ? 'right' : 'left', known ? 'meta-quest-touch-plus' : 'unverified-profile'),
      effectivePointHand: hand === 'left' ? 'right' : 'left', temporaryPointer: false, inputMode: 'configured-controller' });
    assert.deepEqual(Object.keys(meanings), [...IMMERSIVE_GUIDE_MEANINGS]);
    assert.match(meanings['snap-turn'], /本文をスクロール.*中央へ戻すと止まります/);
    assert.match(meanings['snap-turn'], /ポインターと決定操作/);
    assert.doesNotMatch(meanings['snap-turn'], /上下で項目を選び/);
    if (!known) assert.equal(/\b[ABXY]\b/.test(Object.values(meanings).join(' ')), false);
    assert.ok(meanings['saved-role-unchanged'].includes(hand === 'left' ? '移動が左手' : '移動が右手'));
  }
});
