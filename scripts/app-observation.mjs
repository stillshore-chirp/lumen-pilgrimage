import { createHash } from 'node:crypto';

export const appBundle = '**/assets/CoastApp-*.js';
export const prepareRender = 'this.world.prepareRender?.(';
// Both the original switch and typed loader table. Preserve the actual class and AbortSignal.
const coastFactory = /((?:case\s*['"]coast['"]\s*:\s*return\s*|coast:\s*async\s+[\w$]+\s*=>\s*\(\s*)\{\s*id:\s*['"]coast['"]\s*,\s*world:\s*)await\s+([A-Za-z_$][\w$]*\.create\(\{\s*signal(?:\s*:\s*[A-Za-z_$][\w$]*)?\s*\}\))/g;
const sha256 = text => createHash('sha256').update(text).digest('hex');

export function instrumentApp(source, hook, cooperative = false) {
  const renderCount = source.split(prepareRender).length - 1;
  const factoryCount = cooperative ? [...source.matchAll(coastFactory)].length : undefined;
  const record = { originalSha256: sha256(source), renderCount, factoryCount };
  if (renderCount !== 1 || (cooperative && factoryCount !== 1)) return { record };
  const rendered = source.replace(prepareRender, () => hook + prepareRender);
  const body = cooperative ? rendered.replace(coastFactory, (_, prefix, expression) =>
    prefix + 'await window.cooperativeAV.observeBuild(()=>' + expression + ')') : rendered;
  return { body, record: { ...record, observationSha256: sha256(body) } };
}

// Return the unmodified response on marker drift. Keep the diagnostic separate from
// readiness, pixel or audio assertions, including when the app chunk was renamed.
export async function observeApp(t, page, hook, { cooperative = false, record, onMismatch } = {}) {
  let requests = 0;
  const failures = [];
  t.after(() => {
    if (!requests) throw new Error('APP_OBSERVATION_BUNDLE_NOT_SEEN');
    if (failures.length) throw new Error('APP_OBSERVATION_MARKER_MISMATCH ' + failures.join(', '));
  });
  await page.route(appBundle, async route => {
    requests++;
    const response = await route.fetch();
    const result = instrumentApp(await response.text(), hook, cooperative);
    await route.fulfill(result.body === undefined ? { response } : { response, body: result.body });
    if (!result.body) {
      failures.push('render=' + result.record.renderCount + (cooperative ? ' factory=' + result.record.factoryCount : ''));
      onMismatch?.();
    }
    record?.({ ...result.record, path: new URL(route.request().url()).pathname });
  });
}
