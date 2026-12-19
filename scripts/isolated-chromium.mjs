import { chromium as playwrightChromium } from 'playwright';

// Vite applies a second, browser-enforced restriction to test responses.
// Regular dev servers and the user-operated PCVR launcher never import this module.
process.env.LUMEN_ISOLATED_AUTOMATION = '1';

// Installed before application code in every test document, including reloads.
// No native request or release is retained. Mouse events remain page-local.
export function simulatePointerLock() {
  let locked = null;
  function change(next) {
    if (locked === next) return;
    locked = next;
    document.dispatchEvent(new Event('pointerlockchange'));
  }
  Object.defineProperty(Element.prototype, 'requestPointerLock', {
    configurable: false, writable: false,
    async value() {
      if (!this.isConnected) throw new DOMException('Detached element', 'InvalidStateError');
      await Promise.resolve();
      change(this);
    },
  });
  Object.defineProperties(Document.prototype, {
    pointerLockElement: { configurable: false, get: () => locked },
    exitPointerLock: { configurable: false, writable: false, value: () => change(null) },
  });
  window.addEventListener('blur', () => queueMicrotask(() => change(null)));
  document.addEventListener('visibilitychange', () => { if (document.hidden) queueMicrotask(() => change(null)); });
}

const protectedContexts = new WeakSet();
async function protectContext(context) {
  if (!protectedContexts.has(context)) {
    await context.addInitScript(simulatePointerLock);
    protectedContexts.add(context);
  }
  return context;
}

// Both creation paths are public Playwright APIs. Do not depend on whether a
// particular Playwright version implements newPage by calling newContext.
function protectBrowser(browser) {
  const createContext = browser.newContext.bind(browser);
  const createPage = browser.newPage.bind(browser);
  browser.newContext = async options => protectContext(await createContext(options));
  browser.newPage = async options => {
    const page = await createPage(options);
    await protectContext(page.context());
    return page;
  };
  return browser;
}

function headless(options = {}) {
  if (options.headless === false || options.devtools || options.ignoreDefaultArgs === true) {
    throw new Error('Browser checks require a headless, muted test instance.');
  }
  const args = [...(options.args ?? []), '--mute-audio'];
  if (process.platform === 'darwin' && options.channel === 'chromium-headless-shell'
    && !args.some(arg => arg.startsWith('--use-angle=') || arg === '--disable-gpu')) {
    args.push('--enable-gpu', '--use-angle=metal');
  }
  return { ...options, headless: true, args };
}

export const chromium = {
  async launch(options) {
    return protectBrowser(await playwrightChromium.launch(headless(options)));
  },
  launchServer(options) {
    return playwrightChromium.launchServer(headless(options));
  },
  async connect(endpoint, options) {
    return protectBrowser(await playwrightChromium.connect(endpoint, options));
  },
  async launchPersistentContext(directory, options) {
    return protectContext(await playwrightChromium.launchPersistentContext(directory, headless(options)));
  },
};
