import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchPCVR, parsePCVROptions, PCVRLaunchError } from './pcvr-chrome.mjs';

/** Route the usual entry to Windows compatibility, retaining the standard preview elsewhere. */
export async function startPCVR(args = [], io = {}) {
  const platform = io.platform ?? process.platform;
  if (platform === 'win32') {
    return (io.launchWindows ?? launchPCVR)(parsePCVROptions(['--serve', ...args], platform));
  }
  if (args.length) throw new PCVRLaunchError('INVALID_ARGUMENT');
  const preview = io.preview ?? (await import('vite')).preview;
  const events = io.events ?? process;
  const notify = io.notify ?? (message => console.log(message));
  let server, cancelled = false, closing, resolveClosed;
  const closed = new Promise(resolve => { resolveClosed = resolve; });
  const close = () => closing ??= Promise.resolve().then(async () => {
    events.removeListener('SIGINT', interrupt); events.removeListener('SIGTERM', interrupt);
    try { await server?.close(); }
    catch { notify('プレビューの終了を確認できませんでした。'); }
    finally { resolveClosed(); }
  });
  const interrupt = () => { cancelled = true; if (server) void close(); };
  events.once('SIGINT', interrupt); events.once('SIGTERM', interrupt);
  try {
    server = await preview({ root: fileURLToPath(new URL('../', import.meta.url)), logLevel: 'silent',
      preview: { host: '127.0.0.1', port: 4173, strictPort: true, open: '/?vr=pc' } });
    // Vite opens the configured URL before returning; cancellation can only close the acquired server.
    if (cancelled) throw new PCVRLaunchError('STARTUP_CANCELLED');
    notify('PCVR用のプレビューを既定のブラウザーで開きました。終了はCtrl+Cです。');
    return { close, closed };
  } catch (error) {
    await close();
    throw error instanceof PCVRLaunchError ? error : new PCVRLaunchError('PREVIEW_START_FAILED');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { const handle = await startPCVR(process.argv.slice(2)); await handle.closed; }
  catch (error) {
    const failure = error instanceof PCVRLaunchError ? error : new PCVRLaunchError('PREVIEW_START_FAILED');
    console.error(`[${failure.code}] ${failure.message}`); process.exitCode = 1;
  }
}
