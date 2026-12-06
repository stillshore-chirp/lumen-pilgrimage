import assert from 'node:assert/strict';
import { menuButton } from '../src/xr/ImmersiveRoles.ts';

const purposes = {
  travel: { label: '移動先', views: ['travel'] },
  watch: { label: '画面共有', views: ['watch.source', 'watch.session'] },
  environment: { label: '音・環境', views: ['environment.overview'] },
  equipment: { label: '設備', views: ['equipment.rooms', 'equipment.devices'] },
  preferences: { label: '表示・操作', views: ['preferences.display'] },
};

export function workspace(page) {
  return page.locator('#exploration-ui-dialog');
}

export function uiControl(scope, id) {
  assert.match(id, /^[A-Za-z0-9:._/-]+$/, 'Control IDs use the canonical attribute alphabet');
  return scope.locator(`[data-ui-control="${id}"]`);
}

/** Prepare one browser-native typeahead action before the measured interval.
 * Recreate the select after setup when a prior typeahead sequence may remain.
 * The caller owns semantic/applied-state waits and always disposes the session. */
export async function prepareNativeSelectKey(page, select, targetValue) {
  assert.equal(typeof targetValue, 'string', 'A native choice has a string option value');
  assert.equal(await select.isVisible(), true, 'The native choice is visible');
  assert.equal(await select.isEnabled(), true, 'The native choice is enabled');
  const model = await select.evaluate(node => ({ tag: node.tagName, value: node.value,
    options: [...node.options].map(option => ({ value: option.value, label: option.label,
      disabled: option.disabled || Boolean(option.closest('optgroup:disabled')) })) }));
  assert.equal(model.tag, 'SELECT', 'Typeahead operates on a native select');
  const targets = model.options.filter(option => option.value === targetValue);
  assert.equal(targets.length, 1, 'The target identifies exactly one native option');
  assert.equal(targets[0].disabled, false, 'The target native option is enabled');
  assert.notEqual(model.value, targetValue, 'A native choice operation changes its starting value');
  const prefix = label => Array.from(label.trimStart().normalize('NFC'))[0]?.toLocaleLowerCase('ja');
  const key = Array.from(targets[0].label.trimStart().normalize('NFC'))[0];
  assert.ok(key && !/\s/.test(key), 'The native option has a typeahead character');
  assert.equal(model.options.filter(option => !option.disabled && prefix(option.label) === prefix(key)).length, 1,
    'The native typeahead character uniquely identifies its option');
  await select.focus();
  const session = await page.context().newCDPSession(page);
  let disposed = false;
  return {
    key,
    async invoke() {
      if (disposed) throw new Error('The prepared native select action was disposed');
      await session.send('Input.dispatchKeyEvent', { type: 'keyDown', key, text: key, unmodifiedText: key });
      await session.send('Input.dispatchKeyEvent', { type: 'keyUp', key });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await session.detach();
    },
  };
}

export async function selectNativeChoiceByKeyboard(page, select, targetValue) {
  const operation = await prepareNativeSelectKey(page, select, targetValue);
  try { await operation.invoke(); }
  finally { await operation.dispose(); }
}

export async function currentView(page) {
  const shell = workspace(page);
  await shell.waitFor({ state: 'visible' });
  return shell.locator('[data-ui-view]').getAttribute('data-ui-view');
}

export async function requireView(page, viewIds) {
  const allowed = Array.isArray(viewIds) ? viewIds : [viewIds];
  const shell = workspace(page);
  await shell.waitFor({ state: 'visible' });
  await page.waitForFunction(ids => {
    const shell = document.querySelector('#exploration-ui-dialog');
    return shell?.open && ids.includes(shell.querySelector('[data-ui-view]')?.dataset.uiView);
  }, allowed);
  assert.equal(await page.locator('dialog:visible').count(), 1, 'A single native dialog owns the task');
  const title = await shell.getByRole('heading').first().textContent();
  assert.ok(title?.trim(), 'Every task view has a visible heading');
  await page.getByRole('dialog', { name: title.trim(), exact: true }).waitFor();
  return shell;
}

export async function openWorkspace(page) {
  const shell = workspace(page);
  if (!(await shell.isVisible())) await page.locator('[data-ui-entry]').click();
  await shell.waitFor({ state: 'visible' });
  return shell;
}

export async function openHome(page) {
  const shell = await openWorkspace(page);
  for (let depth = 0; depth <= 8; depth += 1) {
    if (await currentView(page) === 'home') return requireView(page, 'home');
    const back = shell.locator('[data-ui-back]');
    assert.equal(await back.isVisible(), true,
      'A local device task must be closed explicitly before remote navigation');
    assert.equal(await back.isEnabled(), true, 'The task has an available Back action');
    await back.click();
  }
  assert.fail('The bounded route stack did not reach Home');
}

/** Use the visible Home action so requestPointerLock retains the trusted click. */
export async function resumeExploration(page) {
  await openHome(page);
  await page.locator('[data-ui-look]').click();
}

/** A test-owned external unlock now opens Home; close it through the normal UI. */
export async function finishPointerLook(page) {
  await page.evaluate(() => document.exitPointerLock());
  await page.waitForFunction(() => document.pointerLockElement === null
    && document.querySelector('#exploration-ui-dialog')?.open === true);
  await closeWorkspace(page);
}

export async function openPurpose(page, purpose) {
  const target = purposes[purpose];
  assert.ok(target, 'The purpose belongs to the shared exploration UI');
  const home = await openHome(page);
  const entry = uiControl(home, `nav.${purpose}`);
  assert.equal(await entry.getAttribute('aria-label') ?? await entry.textContent(), target.label);
  await entry.click();
  return requireView(page, target.views);
}

export async function openTask(page, { purpose, steps = [], view }) {
  let shell = await openPurpose(page, purpose);
  for (const step of steps) {
    const target = typeof step === 'string'
      ? shell.getByRole('button', { name: step, exact: true })
      : uiControl(shell, step.id);
    await target.click();
  }
  if (view) shell = await requireView(page, view);
  return shell;
}

async function openSharingControls(shell) {
  const preparation = uiControl(shell, 'monitor.prepare');
  if (await preparation.count() === 0) return;
  // This is the new visible workflow action, not a resource-ready shortcut or retry.
  await preparation.and(shell.getByRole('button', { name: '共有操作を開く', exact: true })).click();
  await preparation.waitFor({ state: 'detached' });
}

export async function openView(page, view) {
  const shell = workspace(page);
  const [purpose, pageId] = view.split('.');
  const sharing = purpose === 'watch' && ['source', 'session', 'display', 'sound'].includes(pageId);
  if (await shell.isVisible() && await currentView(page) === view) {
    if (sharing) await openSharingControls(shell);
    return requireView(page, view);
  }
  await openPurpose(page, purpose);
  if (sharing) await openSharingControls(shell);
  if (await currentView(page) !== view) {
    assert.ok(pageId, 'A child view has an explicit shared navigation command');
    await uiControl(shell, `nav.${purpose}.${pageId}`).click();
  }
  return requireView(page, view);
}

export async function backWorkspace(page, expectedView) {
  await workspace(page).locator('[data-ui-back]').click();
  return requireView(page, expectedView);
}

export async function closeWorkspace(page) {
  const shell = workspace(page);
  if (await shell.isVisible()) await shell.locator('[data-ui-close]').click();
  await shell.waitFor({ state: 'hidden' });
  // Focus restoration is an assertion at call sites, not something this helper repairs.
}

async function coastPreparationTimeout(page) {
  // Measured High preparation commits after 26.1s while frames continue. These
  // fixed arrival budgets do not change action or continuous-render deadlines.
  return await page.evaluate(() => document.querySelector('.coast-ui')?.getAttribute('data-ui-applied-quality') === 'high') ? 35_000 : 25_000;
}

async function coastArrivalFailureStatus(page, arrivalBudgetMs = 25_000) {
  let timer;
  const unavailable = { currentWorld: 'unknown', travel: 'unavailable' };
  try {
    const observation = page.evaluate(() => {
      const world = new URL(location.href).searchParams.get('world') ?? 'coast';
      const status = document.querySelector('.exploration-travel-status');
      const text = status?.textContent ?? '';
      return { currentWorld: ['coast', 'overlook', 'residence', 'cinema', 'atrium', 'lake'].includes(world) ? world : 'unknown',
        travel: !status ? 'unavailable' : status.hidden ? 'hidden' : text.includes('\u8aad\u307f\u8fbc\u3081\u307e\u305b\u3093\u3067\u3057\u305f') ? 'failed'
          : text.includes('\u8aad\u307f\u8fbc\u3093\u3067\u3044\u307e\u3059') ? 'loading' : 'other' };
    }).catch(() => unavailable);
    return { ...await Promise.race([observation, new Promise(resolve => { timer = setTimeout(() => resolve(unavailable), 2000); })]), arrivalBudgetMs };
  } finally { clearTimeout(timer); }
}

export async function diagnoseCoastArrivalFailure(page, t) {
  t.diagnostic('COAST_RETURN_ARRIVAL_FAILURE=' + JSON.stringify(await coastArrivalFailureStatus(page)));
}

export async function travelTo(page, { world, place, time, destinationLabel, arrivalTimeout }) {
  const previousWorld = new URL(page.url()).searchParams.get('world') ?? 'coast';
  const coastArrival = world === 'coast' && previousWorld !== 'coast';
  const arrivalBudgetMs = arrivalTimeout ?? (coastArrival ? await coastPreparationTimeout(page) : undefined);
  let shell = await openPurpose(page, 'travel');
  await page.waitForFunction(() => document.querySelector('[data-ui-view="travel"]')?.dataset.uiTravelStage === 'worlds');
  await uiControl(shell, `nav.travel.world.${world}`).click();
  shell = await requireView(page, 'travel');
  await page.waitForFunction(() => document.querySelector('[data-ui-view="travel"]')?.dataset.uiTravelStage === 'places');
  const destination = uiControl(shell, `travel.${world}.${place}`);
  if (destinationLabel) {
    const text = await destination.getAttribute('aria-label') ?? await destination.textContent();
    assert.ok(text?.includes(destinationLabel), 'The destination retains its visible place label');
  }
  // Coast preparation has its own arrival deadline; keep click actionability and
  // dispatch on the default deadline without also waiting for navigation here.
  await destination.click(coastArrival ? { noWaitAfter: true } : {});
  await page.waitForURL(address => address.searchParams.get('world') === world
    && address.searchParams.get('place') === place
    && (time === undefined || address.searchParams.get('time') === time),
  { waitUntil: 'commit', timeout: arrivalBudgetMs });
  await workspace(page).waitFor({ state: 'hidden' });
}

export async function setQuality(page, quality) {
  const shell = await openView(page, 'preferences.display');
  await uiControl(shell, 'settings.quality').selectOption(quality);
  await page.waitForFunction(value => document.querySelector('.coast-ui')?.dataset.uiAppliedQuality === value, quality);
  await closeWorkspace(page);
}

export async function setTime(page, time) {
  const shell = await openView(page, 'environment.overview');
  await uiControl(shell, 'settings.time').selectOption(time);
  await page.waitForURL(address => address.searchParams.get('time') === time);
  await closeWorkspace(page);
}

export async function setWorldLighting(page, mode, { close = true } = {}) {
  const shell = await openView(page, 'environment.lighting');
  const control = uiControl(shell, `settings.lighting.${mode}`);
  await control.click();
  const state = shell.locator(`[data-ui-command-status="settings.lighting.${mode}"]`);
  await state.waitFor();
  assert.equal(await state.textContent(), '選択中');
  if (close) await closeWorkspace(page);
  return control;
}

export async function toggleSound(page, kind = 'environment', { close = true, from } = {}) {
  const shell = await openView(page, 'environment.sound');
  const control = uiControl(shell, `settings.sound.${kind}`);
  if (from !== undefined) assert.equal(await control.getAttribute('aria-pressed'), String(from),
    'The sound operation starts from the expected visible state');
  await control.click();
  if (close) await closeWorkspace(page);
  return control;
}

export async function expectSoundState(page, kind, enabled, { close = false } = {}) {
  const shell = await openView(page, 'environment.sound');
  const id = `settings.sound.${kind}`;
  await page.waitForFunction(({ id, enabled }) =>
    document.querySelector(`#exploration-ui-dialog [data-ui-control="${id}"]`)?.getAttribute('aria-pressed') === String(enabled), { id, enabled });
  const control = uiControl(shell, id);
  assert.equal(await control.getAttribute('aria-pressed'), String(enabled));
  assert.equal(await shell.locator(`[data-ui-command-status="${id}"]`).textContent(), enabled ? 'オン' : 'オフ');
  if (close) await closeWorkspace(page);
  return control;
}

export async function startXR(page) {
  await requestXR(page);
  await workspace(page).waitFor({ state: 'hidden' });
}

export async function requestXR(page) {
  const shell = await openView(page, 'preferences.xr');
  await uiControl(shell, 'xr.session.entry').click();
}

export async function openRemoteDevice(page, { room, category, section }) {
  let shell = await openPurpose(page, 'equipment');
  await uiControl(shell, 'residence.remote.room').selectOption(room);
  shell = await requireView(page, 'equipment.devices');
  await uiControl(shell, 'residence.remote.category').selectOption(category);
  await uiControl(shell, `nav.device.${section}`).click();
  return requireView(page, `device:${section}:remote`);
}

/** Move the actual scrollbar using a ray and native XR events, including small offsets inside its thumb. */
export async function scrollXRTo(page, offset, { side = 'right' } = {}) {
  await page.waitForFunction(() => window.xrFixture?.ui?.hitReady && !window.xrFixture.ui.handheld.rearming);
  await page.evaluate(async ({ offset, side }) => {
    const fixture = window.xrFixture, ui = fixture.ui, bar = ui.scrollbar;
    const next = Math.max(0, Math.min(ui.maxScroll, offset));
    if (!bar || Math.abs(next - ui.scrollOffset) < .01) return;
    const fractionY = (bar.thumb.height / 2 + next / ui.maxScroll * (bar.track.height - bar.thumb.height)) / bar.track.height;
    fixture.aimAtTarget({ id: 'ui.scroll-thumb', side });
    await fixture.mutate({ select: { side, phase: 'start' } });
    const startY = bar.thumb.y + bar.thumb.height / 2;
    const endY = bar.track.y + fractionY * bar.track.height;
    if (Math.abs(endY - startY) < 7) {
      const excursion = startY + (endY >= startY ? 8 : -8);
      fixture.aimAtTarget({ id: 'ui.scroll-track', side, fractionY: (excursion - bar.track.y) / bar.track.height });
      await fixture.mutate({ side, frames: 2 });
    }
    fixture.aimAtTarget({ id: 'ui.scroll-track', side, fractionY });
    await fixture.mutate({ side, frames: 2 });
    await fixture.mutate({ select: { side, phase: 'commit' } });
    await fixture.mutate({ select: { side, phase: 'end' } });
  }, { offset, side });
  await page.waitForFunction(offset => Math.abs(window.xrFixture.ui.scrollOffset - Math.max(0, Math.min(window.xrFixture.ui.maxScroll, offset))) < 1, offset);
  await page.waitForFunction(() => window.xrFixture.ui.hitReady);
}

export async function selectXRTarget(page, id, { side = 'right' } = {}) {
  // Snapshot before admission/actuation: a successful commit changes this URL.
  const previousWorld = new URL(page.url()).searchParams.get('world') ?? 'coast';
  const coastPlace = previousWorld !== 'coast' && id.startsWith('travel.coast.') ? id.slice('travel.coast.'.length) : undefined;
  const arrivalBudgetMs = coastPlace ? await coastPreparationTimeout(page) : undefined;
  const readTarget = id => {
    const target = window.xrFixture.ui.targets.find(target => target.id === id), rect = target?.rect;
    // Aim with at least one Canvas pixel of interior on either side. A floating
    // clip sliver is not a reliable fixture target even though its extent is >0.
    return target && { enabled: target.enabled, usable: [rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)
      && rect.width >= 2 && rect.height >= 2 };
  };
  const readyForSelection = () => {
    const ui = window.xrFixture?.ui;
    return ui && !ui.handheld.rearming && (!ui.open || ui.handheld.hitReady);
  };
  await page.waitForFunction(readyForSelection);
  if (id === 'ui.open') {
    const physical = await page.evaluate(() => {
      const fixture = window.xrFixture, ui = fixture.ui;
      if (ui.launcher.visible !== false) return;
      const side = ui.handheld.menuHand;
      const source = fixture.session.inputSources.find(source => source.handedness === side);
      if (!source) return;
      return { side, profiles: [...source.profiles], gamepad: source.gamepad && {
        mapping: source.gamepad.mapping, buttons: Array.from(source.gamepad.buttons, () => ({})),
      } };
    });
    const button = physical && menuButton(physical);
    if (button !== undefined) {
      await page.evaluate(async ({ side, button }) => {
        const fixture = window.xrFixture;
        await fixture.mutate({ side, button, pressed: true, frames: 1 });
        await fixture.mutate({ side, button, pressed: false, frames: 2 });
      }, { side: physical.side, button });
      await page.waitForFunction(() => window.xrFixture.ui.open);
      await page.waitForFunction(readyForSelection);
      return;
    }
  }
  if (!id.startsWith('ui.') && !(await page.evaluate(readTarget, id))?.usable) {
    await scrollXRTo(page, 0, { side });
  }
  for (let viewportIndex = 0; viewportIndex < 64; viewportIndex += 1) {
    const target = await page.evaluate(readTarget, id);
    if (id === 'ui.open' || target?.usable) {
      assert.ok(id === 'ui.open' || target.enabled, 'The selected XR action is available');
      await page.waitForFunction(readyForSelection);
      const beforeEyes = await page.evaluate(async ({ id, side }) => {
        const fixture = window.xrFixture;
        const ui = fixture.ui;
        if (!ui || ui.handheld.rearming || (ui.open && !ui.handheld.hitReady)) {
          throw new Error('XR selection readiness changed before the input');
        }
        if (id !== 'ui.open') {
          const target = ui.targets.find(target => target.id === id && target.enabled), rect = target?.rect;
          if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) || rect.width < 2 || rect.height < 2) {
            throw new Error('XR selection target changed or has no paintable interior before the input');
          }
        }
        const before = fixture.uiMainDraw?.mainEyeDraws?.slice() ?? [0, 0];
        fixture.aimAtTarget({ id, side });
        await fixture.mutate({ select: true, side });
        return before;
      }, { id, side });
      // Ending a session stops its XR frame clock; do not wait for another XR frame after exit.
      if (id !== 'ui.exit') {
        try {
          await page.waitForFunction(({ before, coastPlace }) => {
            if (coastPlace) {
              const url = new URL(location.href);
              if (url.searchParams.get('world') !== 'coast' || url.searchParams.get('place') !== coastPlace) return false;
            }
            const fixture = window.xrFixture;
            if (!fixture.ui.open) return true;
            const draw = fixture.uiMainDraw;
            return draw && draw.textureVersion >= fixture.ui.textureVersion
              && [0, 1].every(eye => draw.mainEyeDraws?.[eye] > (before[eye] ?? 0));
          }, { before: beforeEyes, coastPlace }, coastPlace ? { timeout: arrivalBudgetMs } : {});
        } catch (cause) {
          if (!coastPlace) throw cause;
          throw new Error('XR_COAST_ARRIVAL_FAILURE=' + JSON.stringify(await coastArrivalFailureStatus(page, arrivalBudgetMs)), { cause });
        }
      }
      return;
    }
    const ui = await page.evaluate(() => ({ offset: window.xrFixture.ui.scrollOffset, max: window.xrFixture.ui.maxScroll, height: window.xrFixture.ui.viewport.height }));
    assert.ok(ui.offset < ui.max, 'The requested XR action belongs to reachable continuous content');
    await scrollXRTo(page, Math.min(ui.max, ui.offset + ui.height / 2), { side });
  }
  assert.fail('The requested XR target was not found in the bounded content scan');
}

export async function openXRHome(page) {
  await page.waitForFunction(() => Boolean(window.xrFixture?.ui));
  if (!(await page.evaluate(() => window.xrFixture.ui.open))) await selectXRTarget(page, 'ui.open');
  await page.waitForFunction(() => window.xrFixture.ui.open);
  for (let depth = 0; depth <= 8; depth += 1) {
    if (await page.evaluate(() => window.xrFixture.ui.viewId === 'home')) return;
    await selectXRTarget(page, 'ui.back');
  }
  assert.fail('The XR route stack did not reach Home');
}

export async function exitXR(page) {
  await page.waitForFunction(() => Boolean(window.xrFixture?.ui));
  const ended = await page.evaluate(() => window.xrFixture.ends);
  if (!(await page.evaluate(() => window.xrFixture.ui.open))) await selectXRTarget(page, 'ui.open');
  await selectXRTarget(page, 'ui.exit');
  await page.waitForFunction(before => window.xrFixture.ends > before, ended);
}
