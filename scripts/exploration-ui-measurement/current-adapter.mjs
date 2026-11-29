import {
  closeWorkspace, openPurpose, openView, prepareNativeSelectKey, setQuality, uiControl, workspace,
} from '../exploration-ui-helpers.mjs';

const dialog = '#exploration-ui-dialog';
const visibleView = `${dialog}[open] [data-ui-view]`;
const control = id => `[data-ui-control="${id}"]`;
const qualityIds = ['quality-high', 'quality-light'];

async function prepareNativeChoice(page, view, target, value) {
  const previous = await page.locator(target).elementHandle();
  if (!previous) throw new Error('The setup select is missing.');
  try {
    // A fresh native element removes typeahead state left by setup or a prior sample.
    await closeWorkspace(page);
    await openView(page, view);
    const recreated = await page.locator(target).evaluate((node, old) => node !== old && !old.isConnected, previous);
    if (!recreated) throw new Error('The setup did not recreate the native select.');
  } finally { await previous.dispose(); }
  // Shared preparation creates the CDP session and focuses before observer arming.
  const input = await prepareNativeSelectKey(page, page.locator(target), value);
  const character = input.key;
  let released = false;
  const release = async () => { if (!released) { released = true; await input.dispose(); } };
  return {
    character, release,
    invoke: async () => {
      try {
        await input.invoke();
      } finally { await release(); }
    },
    mapping: { method: 'CDP.Input.dispatchKeyEvent', key: character, optionValue: value,
      setup: 'close/reopen task and assert native select replacement', physicalKeyboard: 'not-measured' },
  };
}

export function createAdapter(kind) {
  if (!['baseline', 'current'].includes(kind)) throw new Error('Unknown UI adapter.');
  const current = kind === 'current';
  async function applyQuality(page, quality) {
    const actual = await page.evaluate(() => window.__uiLatency.dimensions().actualQuality);
    if (actual === quality) return;
    if (current) await setQuality(page, quality);
    else await page.locator(`.coast-${quality}`).click({ timeout: 5000 });
  }
  async function prepareOperation(page, original, workload) {
    const startQuality = original.expectedStartQuality ?? (original.id === 'quality-high' ? 'light'
      : original.id === 'quality-light' ? 'high' : workload.quality ?? 'light');
    await applyQuality(page, startQuality);
    const resultQuality = original.id === 'quality-high' ? 'high' : original.id === 'quality-light' ? 'light' : workload.quality ?? 'light';
    if (!current) {
      if (original.setup) for (const selector of original.setup) await page.locator(selector).click({ timeout: 5000 });
      return { spec: original, startQuality, resultQuality,
        invoke: () => original.action === 'key' ? page.locator(original.target).press(original.key ?? 'ArrowRight')
          : page.locator(original.target).click(),
        cleanup: async () => { if (original.cleanup) for (const selector of original.cleanup) await page.locator(selector).click(); },
      };
    }
    let spec, invoke, complete, nativeChoice;
    const state = (target, feedback, attribute, expected) => ({ id: original.id, target, feedback, root: '.coast-ui', kind: 'attr', attribute, expected });
    const route = (view, operation) => {
      spec = state('.coast-ui', visibleView, 'data-ui-view', view);
      invoke = operation;
    };
    const closeTask = async setup => {
      await setup();
      spec = state(`${dialog} [data-ui-close]`, dialog, 'open', null);
    };
    if (original.id === 'travel-open') {
      await closeWorkspace(page);
      route('travel', () => openPurpose(page, 'travel'));
    } else if (original.id === 'travel-close') await closeTask(() => openPurpose(page, 'travel'));
    else if (qualityIds.includes(original.id)) {
      await openView(page, 'preferences.display');
      nativeChoice = await prepareNativeChoice(page, 'preferences.display', control('settings.quality'), resultQuality);
      spec = { ...state(control('settings.quality'), '.coast-ui', 'data-ui-pending-quality', resultQuality), action: 'key', key: nativeChoice.character };
      invoke = nativeChoice.invoke;
      complete = () => page.waitForFunction(quality => {
        const root = document.querySelector('.coast-ui');
        return root?.dataset.uiAppliedQuality === quality && !root.dataset.uiPendingQuality;
      }, resultQuality, { timeout: 10000 });
    } else if (['fov-key','volume-key'].includes(original.id)) {
      const id = original.id === 'fov-key' ? 'settings.fov' : 'settings.sound.master';
      await openView(page, original.id === 'fov-key' ? 'preferences.display' : 'environment.overview');
      spec = { id: original.id, target: control(id), feedback: control(id), root: '.coast-ui', kind: 'property', property: 'value', action: 'key', key: 'ArrowRight' };
    } else if (original.id === 'sound-details-open') {
      await closeWorkspace(page);
      route('environment.sound', () => openView(page, 'environment.sound'));
    } else if (original.id === 'audio-enable') {
      await openView(page, 'environment.sound');
      const toggle = uiControl(workspace(page), 'settings.sound.environment');
      if (await toggle.getAttribute('aria-pressed') === 'true') await toggle.click();
      spec = state(control('settings.sound.environment'), control('settings.sound.environment'), 'aria-pressed', 'true');
      complete = () => page.waitForFunction(() => {
        const resume = document.querySelector('[data-ui-control="settings.sound.resume"]');
        return resume instanceof HTMLButtonElement && resume.disabled;
      }, null, { timeout: 10000 });
    } else if (original.id === 'monitor-open') {
      await closeWorkspace(page);
      route('watch.source', () => openView(page, 'watch.source'));
      complete = () => uiControl(workspace(page), 'monitor.connect.code').waitFor({ state: 'visible', timeout: 10000 });
    } else if (original.id === 'residence-menu-open') {
      await closeWorkspace(page);
      route('equipment.rooms', () => openPurpose(page, 'equipment'));
    } else if (original.id === 'residence-menu-close') await closeTask(() => openPurpose(page, 'equipment'));
    else if (original.id === 'screening-menu-open') {
      await closeWorkspace(page);
      route('watch.screening', () => openView(page, 'watch.screening'));
    } else if (original.id === 'screening-menu-close') await closeTask(() => openView(page, 'watch.screening'));
    else if (original.id.startsWith('cinema-light-')) {
      await openView(page, 'watch.screening');
      const first = original.id === 'cinema-light-1';
      await uiControl(workspace(page), 'cinema.mode').selectOption(first ? 'screening' : 'arrival');
      const expected = first ? 'arrival' : 'screening';
      nativeChoice = await prepareNativeChoice(page, 'watch.screening', control('cinema.mode'), expected);
      spec = { id: original.id, target: control('cinema.mode'), feedback: control('cinema.mode'), root: '.coast-ui', kind: 'property', property: 'value', expected, action: 'key', key: nativeChoice.character };
      invoke = nativeChoice.invoke;
    } else if (original.id === 'lake-menu-open') {
      await closeWorkspace(page);
      route('environment.objects', () => openView(page, 'environment.objects'));
    } else if (original.id === 'lake-menu-close') await closeTask(() => openView(page, 'environment.objects'));
    else if (original.id.startsWith('lake-toggle-')) {
      await openView(page, 'environment.objects');
      const id = original.id === 'lake-toggle-1' ? 'lake.setting.futon' : 'lake.setting.lanterns';
      spec = { id: original.id, target: control(id), feedback: control(id), root: '.coast-ui', kind: 'attr', attribute: 'aria-pressed' };
    } else throw new Error('The semantic operation has no current UI adapter.');
    invoke ??= () => spec.action === 'key' ? page.locator(spec.target).press(spec.key) : page.locator(spec.target).click();
    return { spec, startQuality, resultQuality, invoke, complete,
      cleanup: async () => {
        await nativeChoice?.release();
        if (original.id === 'audio-enable') await uiControl(workspace(page), 'settings.sound.environment').click();
        await closeWorkspace(page);
      },
      mapping: { adapter: 'current', semanticOperation: original.id,
        timedNavigation: spec.target === '.coast-ui' ? 'all native interactions required to reach the task view' : 'local native control',
        ...(original.id === 'monitor-open' ? { sharingPreparation: 'Cold tasks click the visible sharing action inside timed invoke; warm tasks retain the direct route. Initial route feedback and sharing-control completion are separate observations.' } : {}),
        asyncCompletion: Boolean(complete), ...(nativeChoice ? { nativeSelect: nativeChoice.mapping } : {}) },
    };
  }
  return { prepareOperation, applyQuality,
    ready: page => page.locator(current ? '[data-ui-entry]' : '[aria-controls="coast-travel-dialog"]').waitFor({ timeout: 60000 }),
  };
}
