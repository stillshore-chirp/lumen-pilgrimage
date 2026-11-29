import assert from 'node:assert/strict';
import { selectXRTarget } from './exploration-ui-helpers.mjs';

/** A normal menu posture for legacy integration cases, separate from unsafe-pose tests.
 * The panel adds 0.30 m up and 0.08 m forward to this grip, putting its centre
 * level with the head, 0.63 m forward and 0.24 m to the menu side (0.674 m away).
 * This is inside the actual anchor's initial 0.55-0.80 m placement band. */
export function normalMenuGrip(head, menuHand) {
  assert.ok(menuHand === 'left' || menuHand === 'right');
  assert.ok(['x', 'y', 'z', 'yaw'].every(key => Number.isFinite(head[key])));
  const lateral = menuHand === 'left' ? -.24 : .24;
  const forward = -.55, c = Math.cos(head.yaw), s = Math.sin(head.yaw);
  return { x: head.x + c * lateral + s * forward, y: head.y - .30,
    z: head.z - s * lateral + c * forward };
}

/** Explicit integration-case setup only. Never changes fixture defaults, roles,
 * button assignments, axes or squeeze state. Restore before further grip physics. */
export async function prepareSimulatedXRMenu(page) {
  await page.waitForFunction(() => Boolean(window.xrFixture?.ui?.handheld));
  const snapshot = await page.evaluate(() => {
    const fixture = window.xrFixture, ui = fixture.ui;
    const side = ui.handheld.menuHand;
    const source = fixture.session.inputSources.find(input => input.handedness === side);
    const grip = source?.gripSpace;
    return { side, pointHand: ui.handheld.pointHand, head: { ...fixture.head },
      requests: fixture.requests, ends: fixture.ends, open: ui.open, viewId: ui.viewId,
      grip: grip ? { position: { ...grip.transform.position }, orientation: { ...grip.transform.orientation },
        tracked: grip.tracked, emulatedPosition: grip.emulatedPosition } : null };
  });
  assert.ok(snapshot.grip && snapshot.grip.tracked !== false && !snapshot.grip.emulatedPosition,
    'This integration case supplies a precise tracked menu grip');
  const position = normalMenuGrip(snapshot.head, snapshot.side);
  await page.evaluate(({ side, position }) => window.xrFixture.mutate({ side, gripSpace: { position }, frames: 3 }),
    { side: snapshot.side, position });
  if (!snapshot.open) {
    // Use the existing ray launcher. No profile-specific face button is assumed.
    await page.waitForFunction(() => !window.xrFixture.ui.handheld.rearming);
    await selectXRTarget(page, 'ui.open', { side: snapshot.pointHand });
  }
  await page.waitForFunction(() => {
    const ui = window.xrFixture.ui;
    return ui.open && ui.panelVisible && ui.opacity === 1 && ui.hitReady && !ui.handheld.rearming
      && ui.fullOpacityEyeEpochs?.[0] === ui.fullOpacityEpoch
      && ui.fullOpacityEyeEpochs?.[1] === ui.fullOpacityEpoch
      && ui.uploadedVersion >= ui.textureVersion;
  });
  if (snapshot.open) assert.equal(await page.evaluate(() => window.xrFixture.ui.viewId), snapshot.viewId,
    'Preparing the hand pose preserves the existing logical view');
  let restored = false;
  return { async restore() {
    if (restored) return;
    restored = true;
    await page.evaluate(async snapshot => {
      const fixture = window.xrFixture;
      if (fixture.requests !== snapshot.requests || fixture.ends !== snapshot.ends) return;
      if (fixture.ui.open) throw new Error('Close the menu before restoring its raw grip pose');
      await fixture.mutate({ side: snapshot.side, gripSpace: snapshot.grip, frames: 3 });
    }, snapshot);
  } };
}
