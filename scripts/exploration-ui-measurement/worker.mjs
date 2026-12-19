import { writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join } from 'node:path';
import { installLatencyObserver } from './observer.mjs';
import { createAdapter } from './current-adapter.mjs';

export async function runMeasurement(request) {
  const { root, output, cases, samples = 20, phase } = request;
  if (!request.runAuthorized || !['baseline', 'candidate'].includes(phase)) throw new Error('Explicit measurement execution is required.');
  const adapter = createAdapter(request.uiAdapter ?? 'current');
  const require = createRequire(join(root, 'package.json'));
  const { chromium } = await import('../isolated-chromium.mjs');
  const { preview } = await import(pathToFileURL(require.resolve('vite')).href);
  const summary = { phase, cases: [], errors: [], limitations: ['lab-not-field-INP', 'render-opportunity-not-photon', '8ms-native-duration-quantization'] };
  let browser, server;
  const bound = (promise, ms) => {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Bounded operation exceeded.')), ms); })]).finally(() => clearTimeout(timer));
  };
  async function save(name, value) { await writeFile(join(output, name), JSON.stringify(value, null, 2) + '\n'); }
  function percentile(values, p) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a,b) => a-b);
    return sorted[Math.ceil(sorted.length * p) - 1];
  }
  function resultFor(id, rows) {
    const normal = rows.filter(r => r.usage === 'warm');
    const native = normal.map(r => r.interactions.length && !r.nativeInputCoverage?.possibleUnreportedInputs ? Math.max(...r.interactions.map(e => e.duration)) : null);
    const valid = native.filter(Number.isFinite);
    const proxy = normal.map(r => r.renderOpportunityDelay).filter(Number.isFinite);
    const p95 = percentile(valid, .95), max = valid.length ? Math.max(...valid) : null;
    const semanticCount = normal.filter(r => r.semanticReached).length;
    const nativeStatus = valid.length !== normal.length ? 'incomplete' : p95 + 4 <= 100 && max + 4 <= 200 ? 'pass'
      : p95 - 4 > 100 || max - 4 > 200 ? 'fail' : 'quantization-borderline';
    return { id, samples: normal.length, nativeMeasured: valid.length, nativeMissing: normal.length-valid.length,
      semanticReached: semanticCount,
      acceptance: normal.some(r => r.invalidReason) ? 'invalid-state'
        : normal.length !== samples ? 'incomplete-sample-count' : semanticCount !== samples ? 'fail-semantic-result' : nativeStatus,
      native: { p50: percentile(valid,.5), p95, max, precisionMs: 8,
        status: nativeStatus },
      renderOpportunityProxy: { p50: percentile(proxy,.5), p95: percentile(proxy,.95), max: proxy.length ? Math.max(...proxy) : null },
      firstUse: rows.filter(r => r.usage === 'first-use'),
    };
  }
  async function sample(page, spec, usage, invoke) {
    await page.evaluate(spec => window.__uiLatency.arm(spec), spec);
    try {
      await invoke();
      const row = await bound(page.evaluate(() => window.__uiLatency.finish()), 10000);
      return { ...row, usage, dimensions: await page.evaluate(() => window.__uiLatency.dimensions()) };
    } finally { await bound(page.evaluate(() => window.__uiLatency.cancel()), 3000).catch(() => {}); }
  }
  function qualityMismatch(dimensions, expected) {
    const ratio = expected === 'light' ? Math.min(dimensions.devicePixelRatio,1)*.8 : Math.min(dimensions.devicePixelRatio,1.75);
    const buffer = dimensions.canvasClient?.map(size => Math.floor(size*ratio));
    return dimensions.actualQuality !== expected || !buffer || buffer.some((size,i) => size !== dimensions.drawingBuffer?.[i]);
  }
  async function runOperation(page, original, usage, workload) {
    const task = await adapter.prepareOperation(page, original, workload);
    const spec = task.spec;
    if (spec.action === 'key') await page.locator(spec.target).focus();
    const beforeState = await page.evaluate(() => window.__uiLatency.dimensions());
    if (qualityMismatch(beforeState, task.startQuality)) throw Object.assign(new Error('Planned state mismatch.'), { measurementKind: 'quality-state-mismatch', measurementState: beforeState });
    const row = await sample(page, spec, usage, task.invoke);
    row.beforeState = beforeState;
    row.expectedStartQuality = task.startQuality;
    row.mapping = task.mapping ?? { adapter: 'baseline', semanticOperation: original.id };
    const expectedInputs = row.inputs.filter(input => input.trusted && ['click','keydown'].includes(input.type)).length;
    row.nativeInputCoverage = { expectedInputs, observedInteractions: row.interactions.length,
      possibleUnreportedInputs: Math.max(0, expectedInputs-row.interactions.length) };
    if (task.complete) {
      const completed = await Promise.resolve().then(task.complete).then(() => true, () => false);
      row.asyncCompletion = await page.evaluate(completed => ({ completed, observedAt: performance.now() }), completed);
      row.dimensions = await page.evaluate(() => window.__uiLatency.dimensions());
      if (!completed) row.invalidReason = 'async-completion-not-observed';
    }
    if (qualityMismatch(row.dimensions, task.resultQuality)) row.invalidReason = 'quality-result-state-mismatch';
    await task.cleanup().catch(() => { row.invalidReason = 'cleanup-failed'; });
    return row;
  }

  try {
    await mkdir(output, { recursive: true });
    server = await bound(preview({ root, logLevel: 'silent', preview: { host: '127.0.0.1', port: 0, strictPort: false } }), 15000);
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ channel: 'chromium', headless: true, timeout: 30000,
      args: ['--enable-unsafe-swiftshader','--disable-background-timer-throttling','--disable-renderer-backgrounding'] });
    summary.browser = browser.version();
    for (const workload of cases) {
      const started = Date.now();
      const item = { id: workload.id, world: workload.world, operations: [], errors: [] };
      summary.cases.push(item);
      let context;
      try {
        context = await browser.newContext({ viewport: workload.viewport, deviceScaleFactor: workload.dpr });
        const page = await context.newPage();
        page.setDefaultTimeout(8000); page.setDefaultNavigationTimeout(60000);
        await page.addInitScript(installLatencyObserver);
        const errorCounts = { page: 0, crash: 0 };
        page.on('pageerror', () => ++errorCounts.page); page.on('crash', () => ++errorCounts.crash);
        if (workload.xr) {
          const { installSimulatedXR } = await import(pathToFileURL(join(root, 'scripts/simulated-xr.mjs')).href);
          await page.addInitScript(installSimulatedXR);
        }
        await page.goto(`${origin}/?world=${workload.world}&time=${workload.time ?? 'day'}`);
        await page.locator('canvas.coast-view').waitFor({ timeout: 60000 });
        await adapter.ready(page);
        item.startup = await page.evaluate(() => ({ interactiveObservedAt: performance.now(),
          paintEntries: performance.getEntriesByType('paint').map(entry => ({ name: entry.name, at: entry.startTime })) }));
        await adapter.applyQuality(page, workload.quality ?? 'light');
        await page.bringToFront();
        item.initialDimensions = await page.evaluate(() => window.__uiLatency.dimensions());
        item.support = await page.evaluate(() => window.__uiLatency.support);
        for (const operation of workload.operations) {
          const rows = [];
          for (let i = 0; i <= samples; ++i) {
            try {
              const row = await runOperation(page, operation, i === 0 ? 'first-use' : 'warm', workload);
              rows.push(row);
              if (row.invalidReason) { item.errors.push({ operation: operation.id, sample: i, kind: row.invalidReason }); break; }
            } catch (error) {
              item.errors.push({ operation: operation.id, sample: i, kind: error?.measurementKind === 'quality-state-mismatch' ? error.measurementKind : 'bounded-operation-failed', state: error?.measurementState ?? null }); break;
            }
          }
          await save(`${workload.id}-${operation.id}.json`, rows);
          item.operations.push(resultFor(operation.id, rows));
          await save('summary.json', summary);
        }
        item.finalDimensions = await page.evaluate(() => window.__uiLatency.dimensions());
        item.errorsObserved = errorCounts;
      } catch { item.errors.push({ kind: 'workload-infrastructure-or-readiness-failed' }); }
      finally { await bound(context?.close() ?? Promise.resolve(), 10000).catch(() => {}); }
      item.elapsedSeconds = (Date.now()-started)/1000;
      await save('summary.json', summary);
    }
  } catch { summary.errors.push({ kind: 'browser-or-server-infrastructure-failed' }); }
  finally {
    await bound(browser?.close() ?? Promise.resolve(), 10000).catch(() => {});
    await bound(server?.close?.() ?? Promise.resolve(), 5000).catch(() => {});
    await save('summary.json', summary).catch(() => {});
  }
  return summary;
}
