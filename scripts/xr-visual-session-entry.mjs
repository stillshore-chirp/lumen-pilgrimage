import assert from 'node:assert/strict';

export function observeVisualConsole(page) {
  const counts = {};
  page.on('console', message => {
    if (!['error', 'warning'].includes(message.type())) return;
    // Inspect locally; never retain or serialize raw shader/console text.
    const raw = message.text();
    const category = /WebGLProgram|shader|COMPILE_STATUS|VALIDATE_STATUS/i.test(raw) ? 'SHADER_PROGRAM_DIAGNOSTIC'
      : /WebGL|INVALID_OPERATION|INVALID_ENUM|INVALID_VALUE/.test(raw) ? 'WEBGL_VALIDATION_DIAGNOSTIC' : 'OTHER_CONSOLE_DIAGNOSTIC';
    counts[category] = (counts[category] ?? 0) + 1;
  });
  return counts;
}

/** Output diagnostics use the actual app entry callback, independent of menu
 * taxonomy. One shader-preparation reset is allowed, matching the product's
 * explicit retry action. Never retry a session which was already requested. */
export async function enterVisualSyntheticXR(page, key) {
  assert.ok(['xrVisual', 'xrMotion', 'cinemaSharedLight'].includes(key));
  const snapshots = [];
  const snapshot = async phase => {
    const value = await page.evaluate(({ key, phase }) => {
      const p = window[key], app = p?.app, renderer = app?.renderer, prep = app?.residenceShaders;
      return { phase, hookReady: Boolean(p?.ready), quality: app?.quality ?? null,
        status: app?.xrStatus?.state ?? null, preparation: prep?.state ?? null,
        preparationQueue: prep?.queue?.length ?? null,
        preparationDeadlineRemainingMs: prep ? Math.round(prep.deadline - performance.now()) : null,
        callbackSettled: p?.visualEntrySettled ?? null, callbackRejected: p?.visualEntryRejected ?? false,
        requests: window.xrFixture?.requests ?? null, ends: window.xrFixture?.ends ?? null, frames: window.xrFixture?.frames ?? null,
        presenting: renderer?.xr.isPresenting ?? false, contextLost: renderer?.getContext().isContextLost() ?? null,
        programs: renderer?.info.programs.length ?? null,
        drawingBuffer: renderer ? [renderer.domElement.width, renderer.domElement.height] : null };
    }, { key, phase }).catch(() => ({ phase, unavailable: true }));
    snapshots.push(value); return value;
  };
  let category = 'ENTRY_PREPARATION_NOT_READY';
  try {
    await snapshot('before-readiness');
    await page.evaluate(key => {
      const p = window[key]; p.app.uiHost.close();
      const button = document.createElement('button'); button.id = 'xr-visual-entry';
      button.style.cssText = 'position:fixed;left:12px;top:12px;z-index:2147483647';
      button.textContent = 'Start synthetic XR diagnostic';
      button.onclick = () => {
        p.visualEntrySettled = false; p.visualEntryRejected = false;
        void p.app.toggleXR().catch(() => { p.visualEntryRejected = true; })
          .finally(() => { p.visualEntrySettled = true; });
      };
      document.body.append(button);
    }, key);
    for (let attempt = 0; attempt < 2; attempt++) {
      category = 'ENTRY_PREPARATION_NOT_READY';
      await page.waitForFunction(key => window[key]?.app.readXRState().availability.enabled, key, { timeout: 20_000 });
      const before = await snapshot(`ready-${attempt}`);
      category = 'ENTRY_CALLBACK_NOT_SETTLED';
      await page.locator('#xr-visual-entry').click({ timeout: 5_000 });
      await page.waitForFunction(key => window[key]?.visualEntrySettled, key, { timeout: 15_000 });
      const after = await snapshot(`callback-${attempt}`);
      if (after.presenting) break;
      if (after.requests !== before.requests) { category = 'ENTRY_SESSION_REJECTED'; throw Error(category); }
      category = 'ENTRY_PREPARATION_RETRY_EXHAUSTED';
      if (attempt === 1 || after.callbackRejected) throw Error(category);
    }
    category = 'ENTRY_FIRST_FRAMES_MISSING';
    await page.waitForFunction(key => window[key].app.renderer.xr.isPresenting && window.xrFixture.frames >= 3,
      key, { timeout: 5_000 });
    await snapshot('presenting');
    await page.evaluate(key => {
      const p = window[key]; p.app.uiHost.close(); p.app.xr.closeMenu(); document.getElementById('xr-visual-entry')?.remove();
    }, key);
    return snapshots;
  } catch {
    await snapshot('entry-failure');
    const error = new Error(category); error.code = category; error.entryDiagnostics = snapshots; throw error;
  }
}
