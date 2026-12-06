import { fileURLToPath, pathToFileURL } from 'node:url';

const DEFAULT_URL = 'http://127.0.0.1:4173/?vr=pc';
const COMPATIBILITY_FEATURES = ['WebXRLayers', 'WebXRLayersCommon', 'WebXRGPUBinding'];
const messages = {
  INVALID_ARGUMENT: '使える引数は --serve、--native-layers、--url=http://ループバックURL です。',
  INVALID_URL: '認証情報を含まないループバックHTTPのURLを指定してください。',
  SERVER_URL_MISMATCH: '--serve の接続先は http://127.0.0.1:4173/ 内にしてください。',
  WINDOWS_REQUIRED: 'この専用起動はWindowsのインストール済みChromeを使用します。',
  PREVIEW_START_FAILED: '127.0.0.1:4173で起動できません。使用中のサーバーは変更していません。',
  SERVER_UNAVAILABLE: 'プレビューへ接続できません。npm run pcvr:compat でサーバーから起動できます。',
  CHROME_START_FAILED: '専用Chromeを開けません。WindowsにGoogle Chromeがインストールされているか確認してください。',
  XR_API_UNAVAILABLE: 'このChromeでは必要なWebXR APIを利用できません。',
  COMPATIBILITY_UNAVAILABLE: 'Chromeの互換設定を適用できません。Chromeの機能設定が変更された可能性があります。',
  PAGE_LOAD_FAILED: 'ゲームを読み込めませんでした。プレビューの起動を確認してください。',
  STARTUP_CANCELLED: 'PCVRの起動を終了しました。',
};
export class PCVRLaunchError extends Error {
  constructor(code) { super(messages[code]); this.code = code; }
}
export function parsePCVROptions(args, platform = process.platform) {
  if (platform !== 'win32') throw new PCVRLaunchError('WINDOWS_REQUIRED');
  let serve = false, nativeLayers = false, address = DEFAULT_URL;
  const seen = new Set();
  for (const argument of args) {
    const key = argument.startsWith('--url=') ? '--url' : argument;
    if (seen.has(key)) throw new PCVRLaunchError('INVALID_ARGUMENT');
    seen.add(key);
    if (argument === '--serve') serve = true;
    else if (argument === '--native-layers') nativeLayers = true;
    else if (argument.startsWith('--url=')) address = argument.slice(6);
    else throw new PCVRLaunchError('INVALID_ARGUMENT');
  }
  let url;
  try { url = new URL(address); } catch { throw new PCVRLaunchError('INVALID_URL'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.username || url.password || /[\r\n\\]/.test(address)) throw new PCVRLaunchError('INVALID_URL');
  if (serve && url.origin !== 'http://127.0.0.1:4173') throw new PCVRLaunchError('SERVER_URL_MISMATCH');
  url.searchParams.set('vr', 'pc');
  return { serve, nativeLayers, url: url.href };
}
export function pcvrChromeOptions(nativeLayers) {
  return { channel: 'chrome', headless: false, chromiumSandbox: true, timeout: 20000,
    args: ['--enable-gpu', ...(nativeLayers ? [] : [`--disable-blink-features=${COMPATIBILITY_FEATURES.join(',')}`])] };
}
async function defaultIO() {
  const [{ chromium }, { preview }] = await Promise.all([import('playwright'), import('vite')]);
  return { launch: options => chromium.launch(options), preview, events: process,
    checkServer: async url => {
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
      return response.ok;
    }, notify: message => console.log(message) };
}

/** Owns only resources created here. Supplied preview servers and other Chrome processes are never closed. */
export async function launchPCVR(options, io) {
  io ??= await defaultIO();
  let server, browser, page, ready = false, cancelled = false, closing;
  let resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  // Assign the shared promise before close() can synchronously emit disconnected/close events.
  const close = () => closing ??= Promise.resolve().then(async () => {
    io.events.removeListener('SIGINT', interrupt); io.events.removeListener('SIGTERM', interrupt);
    browser?.off('disconnected', interrupt); page?.off('close', interrupt);
    try { await browser?.close(); }
    catch { io.notify('専用Chromeの終了を確認できませんでした。'); }
    finally {
      try { await server?.close(); }
      catch { io.notify('専用プレビューの終了を確認できませんでした。'); }
      resolveClosed();
    }
  });
  const interrupt = () => { cancelled = true; if (ready) void close(); };
  const checkCancelled = () => {
    if (cancelled || browser && !browser.isConnected() || page?.isClosed()) throw new PCVRLaunchError('STARTUP_CANCELLED');
  };
  io.events.once('SIGINT', interrupt); io.events.once('SIGTERM', interrupt);
  try {
    if (options.serve) {
      try {
        server = await io.preview({ root: fileURLToPath(new URL('../', import.meta.url)), logLevel: 'silent',
          preview: { host: '127.0.0.1', port: 4173, strictPort: true, open: false } });
      } catch { throw new PCVRLaunchError('PREVIEW_START_FAILED'); }
    }
    checkCancelled();
    try { if (!(await io.checkServer(options.url))) throw new Error(); }
    catch { throw new PCVRLaunchError('SERVER_UNAVAILABLE'); }
    checkCancelled();
    try { browser = await io.launch(pcvrChromeOptions(options.nativeLayers)); }
    catch { throw new PCVRLaunchError('CHROME_START_FAILED'); }
    // A terminal event during startup marks cancellation; cleanup waits until all pending acquisitions settle.
    browser.on('disconnected', interrupt);
    checkCancelled();
    const context = await browser.newContext({ viewport: null });
    checkCancelled();
    page = await context.newPage();
    page.on('close', interrupt);
    checkCancelled();
    // Check API exposure before loading any game UI. No XR session/support request or WebGL context is created.
    const preflight = new URL('/__lumen_pcvr_launcher_check__', options.url).href;
    await page.route(preflight, route => route.fulfill({ contentType: 'text/html',
      body: '<!doctype html><meta charset="utf-8"><title>PCVRの起動確認</title><link rel="icon" href="data:,">' }));
    await page.goto(preflight, { waitUntil: 'domcontentloaded', timeout: 15000 });
    checkCancelled();
    const api = await page.evaluate(() => ({ secure: isSecureContext, xr: Boolean(navigator.xr),
      baseLayer: typeof XRWebGLLayer !== 'undefined',
      projection: typeof XRWebGLBinding !== 'undefined' && 'createProjectionLayer' in XRWebGLBinding.prototype }));
    if (!api.secure || !api.xr || !api.baseLayer) throw new PCVRLaunchError('XR_API_UNAVAILABLE');
    if (!options.nativeLayers && api.projection) throw new PCVRLaunchError('COMPATIBILITY_UNAVAILABLE');
    await page.unroute(preflight);
    checkCancelled();
    await page.goto(options.url, { waitUntil: 'domcontentloaded', timeout: 20000 });
    checkCancelled();
    ready = true;
    io.notify(options.nativeLayers ? '専用ChromeでPCVRを開きました（通常のlayer設定）。' : '専用ChromeでPCVRを開きました（互換設定）。');
    return { close, closed };
  } catch (error) {
    const failure = cancelled ? new PCVRLaunchError('STARTUP_CANCELLED')
      : error instanceof PCVRLaunchError ? error : new PCVRLaunchError('PAGE_LOAD_FAILED');
    await close();
    throw failure;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const handle = await launchPCVR(parsePCVROptions(process.argv.slice(2))); await handle.closed; }
  catch (error) {
    const failure = error instanceof PCVRLaunchError ? error : new PCVRLaunchError('CHROME_START_FAILED');
    console.error(`[${failure.code}] ${failure.message}`); process.exitCode = 1;
  }
}
