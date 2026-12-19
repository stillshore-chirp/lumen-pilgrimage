import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from './isolated-chromium.mjs';
import { createServer, preview } from 'vite';
import { installSimulatedXR } from './simulated-xr.mjs';
import { openView, uiControl, setQuality, closeWorkspace, openXRHome, selectXRTarget } from './exploration-ui-helpers.mjs';

const evidenceDirectory = process.env.XR_MIRROR_EVIDENCE ?? fileURLToPath(new URL('../artifacts/xr-interaction/pcvr-mirror/', import.meta.url));
let browser, development, production, origin, productionOrigin;
before(async () => {
  await mkdir(evidenceDirectory, { recursive: true });
  development = await createServer({ configFile: false, logLevel: 'silent', appType: 'custom',
    cacheDir: join(evidenceDirectory, '.vite'),
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { host: '127.0.0.1', port: 0 }, plugins: [{ name: 'mirror-direct-test',
      resolveId(id) { if (id === '/__mirror-module.js') return '\0mirror-direct-test'; },
      load(id) { if (id === '\0mirror-direct-test') return "export * from 'three'; export { ImmersiveMirror, fitImmersiveMirror } from '/src/xr/ImmersiveMirror.ts';"; },
    }] });
  development.middlewares.use('/__mirror.html', (_request, response) => {
    response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Mirror isolated GPU test</title><link rel="icon" href="data:,">');
  });
  await development.listen(); origin = `http://127.0.0.1:${development.httpServer.address().port}`;
  production = await preview({ logLevel: 'silent', preview: { host: '127.0.0.1', port: 0 } });
  productionOrigin = `http://127.0.0.1:${production.httpServer.address().port}`;
  browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chromium', args: [
    ...(process.env.XR_BROWSER_GPU === 'native' ? ['--enable-gpu'] : ['--enable-unsafe-swiftshader']),
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  ] });
});
after(async () => { try { await browser?.close(); } finally { await development?.close(); await production?.close(); } });

test('actual mirror copies raw left-eye base/projection pixels and restores antialiased WebGL state', { timeout: 90_000 }, async t => {
  const context = await browser.newContext(); t.after(() => context.close());
  const page = await context.newPage(), errors = [];
  const failedResponses = [];
  page.on('response', response => { if (response.status() >= 400) { const task = response.text().then(body => { failedResponses.push({ status: response.status(), path: new URL(response.url()).pathname, category: /EPERM|EACCES/.test(body) ? 'FILESYSTEM_PERMISSION' : /outside of Vite serving allow list/.test(body) ? 'VITE_FILESYSTEM_ALLOWLIST' : /resolve|not found|ENOENT/.test(body) ? 'MODULE_RESOLUTION' : 'LOCAL_RESPONSE_FAILED' }); }); task.catch(() => {}); } });
  page.on('pageerror', () => errors.push('PAGE_ERROR'));
  page.on('console', message => { if (message.type() === 'error') errors.push('CONSOLE_ERROR'); });
  await page.goto(`${origin}/__mirror.html`);
  const result = await page.evaluate(async () => {
    const T = await import('/__mirror-module.js');
    const renderer = new T.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(1); renderer.setSize(960, 480); document.body.append(renderer.domElement);
    renderer.domElement.style.width = '960px'; renderer.domElement.style.height = '640px';
    const gl = renderer.getContext(), width = 256, height = 192, fullWidth = width * 2;
    const records = [], images = {}, resources = { textures: [], framebuffers: [], renderbuffers: [], samplers: [], arrays: [] };
    const makeTexture = seed => {
      const texture = gl.createTexture(), pixels = new Uint8Array(fullWidth * height * 4);
      for (let y = 0; y < height; y++) for (let x = 0; x < fullWidth; x++) {
        const at = (y * fullWidth + x) * 4;
        pixels[at] = (x * 3 + seed * 31) % 256; pixels[at + 1] = (y * 5 + seed * 43) % 256;
        pixels[at + 2] = (x < width ? x + y + seed * 17 : 255 - y + seed * 59) % 256;
        pixels[at + 3] = 64 + (x * 7 + y * 11 + seed * 13) % 192;
      }
      gl.bindTexture(gl.TEXTURE_2D, texture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, fullWidth, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      const framebuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      resources.textures.push(texture); resources.framebuffers.push(framebuffer); return { texture, framebuffer, pixels };
    };
    const sources = [makeTexture(1), makeTexture(2)], sentinel = makeTexture(3);
    const multisample = makeTexture(4), resolveFramebuffer = multisample.framebuffer;
    multisample.offset = [23, 31]; multisample.bufferWidth = fullWidth + 23; multisample.bufferHeight = height + 31;
    gl.bindTexture(gl.TEXTURE_2D, multisample.texture); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, multisample.bufferWidth, multisample.bufferHeight, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    multisample.framebuffer = gl.createFramebuffer(); resources.framebuffers.push(multisample.framebuffer);
    const colorBuffer = gl.createRenderbuffer(); resources.renderbuffers.push(colorBuffer);
    gl.bindFramebuffer(gl.FRAMEBUFFER, multisample.framebuffer); gl.bindRenderbuffer(gl.RENDERBUFFER, colorBuffer);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, multisample.bufferWidth, multisample.bufferHeight); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, colorBuffer);
    multisample.samples = gl.getRenderbufferParameter(gl.RENDERBUFFER, gl.RENDERBUFFER_SAMPLES); multisample.resolveFramebuffer = resolveFramebuffer;
    gl.enable(gl.SCISSOR_TEST); gl.colorMask(true, true, true, true);
    for (let row = 0; row < 2; row++) for (let column = 0; column < 4; column++) {
      const color = [31 + column * 47, 61 + row * 113, 181 - column * 29, 83 + column * 31 + row * 17];
      gl.scissor(column * 128 + multisample.offset[0], row * 96 + multisample.offset[1], 128, 96); gl.clearColor(...color.map(v => v / 255)); gl.clear(gl.COLOR_BUFFER_BIT);
      for (let y = row * 96; y < (row + 1) * 96; y++) for (let x = column * 128; x < (column + 1) * 128; x++) multisample.pixels.set(color, (y * fullWidth + x) * 4);
    }
    gl.disable(gl.SCISSOR_TEST); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.drawBuffers([gl.NONE]);
    const sampler = gl.createSampler(), array = gl.createVertexArray(); resources.samplers.push(sampler); resources.arrays.push(array);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, sentinel.texture); gl.bindSampler(0, sampler); gl.activeTexture(gl.TEXTURE3);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, sentinel.framebuffer); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, sentinel.framebuffer); gl.bindVertexArray(array);
    gl.viewport(11, 13, 17, 19); gl.scissor(3, 4, 5, 6); gl.colorMask(false, true, false, false); gl.depthMask(false); gl.clearColor(.13, .27, .39, .51);
    const caps = [gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.RASTERIZER_DISCARD, gl.DITHER, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE];
    caps.forEach(cap => gl.enable(cap));
    const objectIds = new WeakMap(); let ordinal = 0;
    const objectId = value => { if (!value) return null; if (!objectIds.has(value)) objectIds.set(value, ++ordinal); return objectIds.get(value); };
    function state() {
      const current = gl.getParameter(gl.ACTIVE_TEXTURE); gl.activeTexture(gl.TEXTURE0);
      const value = { read: objectId(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)), draw: objectId(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)),
        readBuffer: gl.getParameter(gl.READ_BUFFER), drawBuffer: gl.getParameter(gl.DRAW_BUFFER0), viewport: Array.from(gl.getParameter(gl.VIEWPORT)),
        scissor: Array.from(gl.getParameter(gl.SCISSOR_BOX)), colorMask: gl.getParameter(gl.COLOR_WRITEMASK), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK),
        clear: Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE)), program: objectId(gl.getParameter(gl.CURRENT_PROGRAM)), array: objectId(gl.getParameter(gl.VERTEX_ARRAY_BINDING)),
        activeTexture: current, texture0: objectId(gl.getParameter(gl.TEXTURE_BINDING_2D)), sampler0: objectId(gl.getParameter(gl.SAMPLER_BINDING)), enabled: caps.map(cap => gl.isEnabled(cap)),
        publicTarget: renderer.getRenderTarget(), xrEnabled: renderer.xr.enabled, outputColorSpace: renderer.outputColorSpace, toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure };
      gl.activeTexture(current); return value;
    }
    function read(framebuffer, x, y, w, h) {
      const prior = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), buffer = gl.getParameter(gl.READ_BUFFER), pixels = new Uint8Array(w * h * 4);
      if (framebuffer === multisample.framebuffer) {
        const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), scissor = gl.isEnabled(gl.SCISSOR_TEST);
        gl.disable(gl.SCISSOR_TEST); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, multisample.framebuffer); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, multisample.resolveFramebuffer);
        // Independent oracle resolves the complete MSAA image at IDENTICAL bounds.
        gl.blitFramebuffer(0, 0, multisample.bufferWidth, multisample.bufferHeight, 0, 0, multisample.bufferWidth, multisample.bufferHeight, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prior); if (scissor) gl.enable(gl.SCISSOR_TEST);
        framebuffer = multisample.resolveFramebuffer;
        x += multisample.offset[0]; y += multisample.offset[1];
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, framebuffer); gl.readBuffer(framebuffer ? gl.COLOR_ATTACHMENT0 : gl.BACK); gl.readPixels(x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prior); gl.readBuffer(buffer); return pixels;
    }
    function encode(pixels, w, h) {
      const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h; const ctx = canvas.getContext('2d'), image = ctx.createImageData(w, h);
      for (let row = 0; row < h; row++) image.data.set(pixels.subarray(row * w * 4, (row + 1) * w * 4), (h - row - 1) * w * 4); ctx.putImageData(image, 0, 0); return canvas.toDataURL('image/png');
    }
    const session = new EventTarget(), reference = {}, left = { eye: 'left', projectionMatrix: [1, 0, 0, 0, 0, 1, 0, 0, .08, 0, -1, -1, 0, 0, -.2, 0] }, right = { eye: 'right', projectionMatrix: [1.1, 0, 0, 0, 0, 1, 0, 0, -.06, 0, -1, -1, 0, 0, -.2, 0] };
    const frame = { session, getViewerPose: () => ({ views: [right, left] }) };
    let source = sources[0], layer, subImageCalls = 0, selectedEyes = [], renderCalls = 0;
    renderer.render = () => { renderCalls++; throw new Error('Unexpected scene render'); };
    renderer.xr.enabled = true; renderer.xr.isPresenting = true; renderer.xr.getSession = () => session; renderer.xr.getReferenceSpace = () => reference;
    renderer.xr.getBaseLayer = () => layer;
    renderer.xr.getBinding = () => ({ getViewSubImage: (_layer, view) => { subImageCalls++; selectedEyes.push(view.eye); return { colorTexture: source.texture, imageIndex: 0,
      viewport: { x: view.eye === 'left' ? 0 : width, y: 0, width, height } }; } });
    const mirror = new T.ImmersiveMirror(renderer);
    function check(label) {
      const before = state(), sourceBefore = read(source.framebuffer, 0, 0, fullWidth, height), sourceLeft = read(source.framebuffer, 0, 0, width, height);
      const copied = mirror.copy(frame), after = state(), sourceAfter = read(source.framebuffer, 0, 0, fullWidth, height), screen = read(null, 0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      const rect = T.fitImmersiveMirror(width, height, gl.drawingBufferWidth, gl.drawingBufferHeight, renderer.domElement.clientWidth, renderer.domElement.clientHeight);
      const [dx, dy, dw, dh] = rect; let mismatch = 0, barMismatch = 0, alphaMismatch = 0, maximum = 0, interpolationBoundaryPixels = 0;
      for (let y = 0; y < gl.drawingBufferHeight; y++) for (let x = 0; x < gl.drawingBufferWidth; x++) {
        const at = (y * gl.drawingBufferWidth + x) * 4;
        if (x < dx || x >= dx + dw || y < dy || y >= dy + dh) { if (screen[at] || screen[at + 1] || screen[at + 2] || screen[at + 3] !== 255) barMismatch++; continue; }
        const fx = (x - dx + .5) * width / dw, fy = (y - dy + .5) * height / dh;
        const candidates = (value, limit) => { const n = Math.min(limit - 1, Math.floor(value)); return Math.abs(value - Math.round(value)) < 1e-6 && n > 0 ? [n, n - 1] : [n]; };
        const xs = candidates(fx, width), ys = candidates(fy, height);
        // A raster interpolant exactly on a texel edge may round to either adjoining
        // texel. Every output must still equal one complete, unmodified source RGBA.
        if (xs.length > 1 || ys.length > 1) interpolationBoundaryPixels++;
        let best = null, bestTotal = Infinity;
        for (const sx of xs) for (const sy of ys) { const from = (sy * fullWidth + sx) * 4, delta = [0, 1, 2, 3].map(c => Math.abs(screen[at + c] - source.pixels[from + c])), total = delta.reduce((a, b) => a + b, 0); if (total < bestTotal) { best = delta; bestTotal = total; } }
        for (let c = 0; c < 4; c++) { const difference = best[c]; maximum = Math.max(maximum, difference); if (difference) { mismatch++; if (c === 3) alphaMismatch++; } }
      }
      records.push({ label, copied, state: mirror.state, sourceSamples: source.samples ?? 0, sourceComparedThroughIndependentResolve: source.samples === 4, stateRestored: JSON.stringify(before) === JSON.stringify(after), sourceUnchanged: sourceBefore.every((v, i) => v === sourceAfter[i]), mismatch, alphaMismatch, maximum, interpolationBoundaryPixels, barMismatch, rect,
        displayedAspect: (dw / gl.drawingBufferWidth * renderer.domElement.clientWidth) / (dh / gl.drawingBufferHeight * renderer.domElement.clientHeight), eyeAspect: width / height, error: gl.getError() });
      images[`${label}-source-left`] = encode(sourceLeft, width, height); images[`${label}-canvas`] = encode(screen, gl.drawingBufferWidth, gl.drawingBufferHeight);
    }
    layer = { framebuffer: source.framebuffer, getViewport: view => ({ x: view.eye === 'left' ? 0 : width, y: 0, width, height }) }; check('base');
    source = multisample; layer = { framebuffer: source.framebuffer, getViewport: view => ({ x: (view.eye === 'left' ? 0 : width) + source.offset[0], y: source.offset[1], width, height }) }; check('base-msaa4'); source = sources[0];
    layer = { textureArrayLength: 1 }; check('projection-first'); source = sources[1]; check('projection-rotated');
    const activeBeforeEnd = mirror.state; renderer.xr.dispatchEvent({ type: 'sessionend' }); const afterEnd = mirror.state; check('session-restart');
    const resourcesBeforeDispose = mirror.resources; mirror.dispose(); const disposed = { state: mirror.state, repeatedDisposeSafe: true, cannotCopy: mirror.copy(frame) === false,
      textureDeleted: !gl.isTexture(resourcesBeforeDispose.image), framebufferDeleted: !gl.isFramebuffer(resourcesBeforeDispose.imageFramebuffer), programDeleted: !gl.isProgram(resourcesBeforeDispose.program) }; mirror.dispose();
    for (const texture of resources.textures) gl.deleteTexture(texture); for (const framebuffer of resources.framebuffers) gl.deleteFramebuffer(framebuffer);
    for (const renderbuffer of resources.renderbuffers) gl.deleteRenderbuffer(renderbuffer);
    for (const sampler of resources.samplers) gl.deleteSampler(sampler); for (const array of resources.arrays) gl.deleteVertexArray(array);
    const info = { records, images, renderCalls, subImageCalls, selectedEyes, activeBeforeEnd, afterEnd, disposed, antialias: gl.getContextAttributes().antialias, css: [renderer.domElement.clientWidth, renderer.domElement.clientHeight], buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], native: false };
    renderer.dispose(); return info;
  }).catch(async () => { await writeFile(join(evidenceDirectory, 'direct-failure.json'), JSON.stringify({ errors, failedResponses }, null, 2)); throw new Error('MIRROR_DIRECT_EVALUATION_FAILED'); });
  const images = result.images; delete result.images;
  for (const [name, image] of Object.entries(images)) await writeFile(join(evidenceDirectory, `${name}.png`), Buffer.from(image.split(',')[1], 'base64'));
  const inputs = ['src/xr/ImmersiveMirror.ts', 'scripts/xr-mirror.browser.test.mjs'];
  result.sourceHashes = Object.fromEntries(await Promise.all(inputs.map(async path => [path, createHash('sha256').update(await readFile(new URL(`../${path}`, import.meta.url))).digest('hex')])));
  await writeFile(join(evidenceDirectory, 'direct-output.json'), JSON.stringify({ ...result, errors }, null, 2));
  assert.deepEqual(errors, []); assert.equal(result.antialias, true); assert.equal(result.renderCalls, 0); assert.ok(result.selectedEyes.every(eye => eye === 'left'));
  for (const row of result.records) { assert.equal(row.copied, true, row.label); assert.equal(row.stateRestored, true, row.label); assert.equal(row.sourceUnchanged, true, row.label); assert.equal(row.mismatch, 0, row.label); assert.equal(row.barMismatch, 0, row.label); assert.equal(row.error, 0, row.label); assert.ok(Math.abs(row.displayedAspect - row.eyeAspect) < .002, row.label); }
  assert.equal(result.activeBeforeEnd, 'active'); assert.equal(result.afterEnd, 'idle'); assert.equal(result.disposed.state, 'idle'); assert.equal(result.disposed.cannotCopy, true); assert.equal(result.disposed.textureDeleted, true); assert.equal(result.disposed.framebufferDeleted, true); assert.equal(result.disposed.programDeleted, true);
  assert.equal(result.records.find(row => row.label === 'base-msaa4').sourceSamples, 4);
});

// Adapters remain local and opt-in: existing simulated XR users retain their fixture.
function installMirrorLayerAdapter(kind) {
  if (kind === 'base') {
    const Base = window.XRWebGLLayer;
    window.XRWebGLLayer = class extends Base {
      constructor(session, gl, options) {
        super(session, gl, options);
        const draw = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING), read = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), texture = gl.getParameter(gl.TEXTURE_BINDING_2D), renderbuffer = gl.getParameter(gl.RENDERBUFFER_BINDING);
        try {
          this.framebuffer = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.framebuffer);
          this.color = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.color); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, this.framebufferWidth, this.framebufferHeight);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
          gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.color, 0);
          this.depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.depth); gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, this.framebufferWidth, this.framebufferHeight);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this.depth);
          window.xrFixture.mirrorBranch = { nonNullBase: true, complete: gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE };
        } finally { gl.bindTexture(gl.TEXTURE_2D, texture); gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, draw); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, read); }
      }
    };
  } else {
    const Binding = window.XRWebGLBinding, create = Binding.prototype.createProjectionLayer, get = Binding.prototype.getViewSubImage;
    Binding.prototype.createProjectionLayer = function (init) {
      const layer = create.call(this, init), gl = this.context, previous = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const make = format => { const texture = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, texture); gl.texStorage2D(gl.TEXTURE_2D, 1, format, layer.textureWidth, layer.textureHeight); return texture; };
      try { this.mirrorPairs = [[this.colorTexture, this.depthStencilTexture], [make(init.colorFormat), make(init.depthFormat)]]; }
      finally { gl.bindTexture(gl.TEXTURE_2D, previous); }
      window.xrFixture.mirrorBranch = { rotations: 0, asymmetric: true }; return layer;
    };
    Binding.prototype.getViewSubImage = function (layer, view) {
      const frame = window.xrFixture.frames;
      if (this.mirrorFrame !== frame) { this.mirrorFrame = frame; [this.colorTexture, this.depthStencilTexture] = this.mirrorPairs[frame % 2]; window.xrFixture.mirrorBranch.rotations++; }
      return get.call(this, layer, view);
    };
    const request = navigator.xr.requestSession.bind(navigator.xr);
    navigator.xr.requestSession = async (...args) => {
      const session = await request(...args), make = session.makeFrame;
      session.makeFrame = function () {
        const frame = make.call(this), pose = frame.getViewerPose;
        frame.getViewerPose = function (...args) { const value = pose.apply(this, args); if (!value) return value;
          return { ...value, views: value.views.map((view, index) => { const projectionMatrix = view.projectionMatrix.slice(); projectionMatrix[8] = index === 0 ? .08 : -.06; projectionMatrix[0] *= index === 0 ? 1.02 : .98; return { ...view, projectionMatrix }; }) };
        }; return frame;
      }; return session;
    };
  }
}

function installMirrorObservation() {
  const p = window.mirrorObservation = { ready: false, rows: [], images: {}, frame: 0, instances: [], entryAttempts: [] };
  window.mirrorObservationHook = app => {
    if (p.app === app) return; p.ready = true; p.app = app;
    const r = app.renderer, mirror = app.immersiveMirror, gl = r.getContext(), copy = mirror.copy, render = r.render;
    const instance = { world: app.worldId, mirror, disposeCalls: 0, ordinal: p.instances.length }; p.instances.push(instance);
    const dispose = mirror.dispose; mirror.dispose = function () { instance.disposeCalls++; return dispose.call(this); };
    let renderCalls = 0; r.render = function (...args) { renderCalls++; return render.apply(this, args); };
    const ids = new WeakMap(); let ordinal = 0; const id = value => { if (!value) return null; if (!ids.has(value)) ids.set(value, ++ordinal); return ids.get(value); };
    const caps = [gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.RASTERIZER_DISCARD, gl.DITHER, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE];
    function state() { const active = gl.getParameter(gl.ACTIVE_TEXTURE); gl.activeTexture(gl.TEXTURE0);
      const value = { read: id(gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)), draw: id(gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING)), readBuffer: gl.getParameter(gl.READ_BUFFER), drawBuffer: gl.getParameter(gl.DRAW_BUFFER0),
        viewport: Array.from(gl.getParameter(gl.VIEWPORT)), scissor: Array.from(gl.getParameter(gl.SCISSOR_BOX)), program: id(gl.getParameter(gl.CURRENT_PROGRAM)), array: id(gl.getParameter(gl.VERTEX_ARRAY_BINDING)), texture: id(gl.getParameter(gl.TEXTURE_BINDING_2D)), sampler: id(gl.getParameter(gl.SAMPLER_BINDING)), active,
        colorMask: gl.getParameter(gl.COLOR_WRITEMASK), depthMask: gl.getParameter(gl.DEPTH_WRITEMASK), clear: Array.from(gl.getParameter(gl.COLOR_CLEAR_VALUE)), enabled: caps.map(cap => gl.isEnabled(cap)), target: id(r.getRenderTarget()), xrEnabled: r.xr.enabled, outputColorSpace: r.outputColorSpace, toneMapping: r.toneMapping, exposure: r.toneMappingExposure };
      gl.activeTexture(active); return value;
    }
    function read(framebuffer, texture, viewport) {
      const prior = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), buffer = gl.getParameter(gl.READ_BUFFER), own = texture ? gl.createFramebuffer() : null, [x, y, width, height] = viewport, pixels = new Uint8Array(width * height * 4);
      try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, own ?? framebuffer); if (texture) gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0); gl.readBuffer(own || framebuffer ? gl.COLOR_ATTACHMENT0 : gl.BACK);
        if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('INCOMPLETE_SOURCE'); gl.readPixels(x, y, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      } finally { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prior); gl.readBuffer(buffer); if (own) gl.deleteFramebuffer(own); } return pixels;
    }
    function encode(pixels, width, height) { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d'), image = context.createImageData(width, height);
      for (let row = 0; row < height; row++) image.data.set(pixels.subarray(row * width * 4, (row + 1) * width * 4), (height - 1 - row) * width * 4); context.putImageData(image, 0, 0); return canvas.toDataURL('image/png'); }
    mirror.copy = function (frame) {
      p.frame++; if (!p.want) return copy.call(this, frame);
      const label = p.want; p.want = null;
      if (app.xr.menuOpen || document.querySelector('#exploration-ui-dialog')?.open || [...document.querySelectorAll('video')].some(video => video.srcObject || video.currentSrc)) { p.failure = 'PRODUCT_CAPTURE_GUARD'; return copy.call(this, frame); }
      try {
        const layer = r.xr.getBaseLayer(), left = frame.getViewerPose(r.xr.getReferenceSpace()).views.find(view => view.eye === 'left'), sub = 'framebuffer' in layer ? null : r.xr.getBinding().getViewSubImage(layer, left), viewport = sub?.viewport ?? layer.getViewport(left), view = [viewport.x, viewport.y, viewport.width, viewport.height];
        const before = state(), sourceBefore = read(layer.framebuffer ?? null, sub?.colorTexture, view), calls = renderCalls, copied = copy.call(this, frame), after = state(), sourceAfter = read(layer.framebuffer ?? null, sub?.colorTexture, view), screen = read(null, null, [0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight]);
        const [width, height] = view.slice(2), displayWidth = r.domElement.clientWidth, displayHeight = r.domElement.clientHeight, scale = Math.min(displayWidth / width, displayHeight / height), dw = Math.round(width * scale / displayWidth * gl.drawingBufferWidth), dh = Math.round(height * scale / displayHeight * gl.drawingBufferHeight), dx = Math.floor((gl.drawingBufferWidth - dw) / 2), dy = Math.floor((gl.drawingBufferHeight - dh) / 2);
        let sampled = 0, mismatched = 0;
        for (let y = 0; y < dh; y += 7) for (let x = 0; x < dw; x += 7) { const fx = (x + .5) * width / dw, fy = (y + .5) * height / dh; if (Math.abs(fx - Math.round(fx)) < 1e-6 || Math.abs(fy - Math.round(fy)) < 1e-6) continue;
          const sourceAt = (Math.floor(fy) * width + Math.floor(fx)) * 4, screenAt = ((y + dy) * gl.drawingBufferWidth + x + dx) * 4; sampled++; if ([0, 1, 2, 3].some(c => screen[screenAt + c] !== sourceBefore[sourceAt + c])) mismatched++; }
        p.rows.push({ label, copied, frame: p.frame, world: app.worldId, instance: instance.ordinal, native: false, source: sub ? 'current-projection-texture' : 'nonnull-base-framebuffer', sourceTextureOrdinal: id(sub?.colorTexture), sourceUnchanged: sourceBefore.every((v, i) => v === sourceAfter[i]), stateRestored: JSON.stringify(before) === JSON.stringify(after), extraWorldRenders: renderCalls - calls, sampled, mismatched, viewport: view,
          eyes: r.xr.getCamera().cameras.map(eye => ({ viewport: eye.viewport.toArray(), projection: eye.projectionMatrix.toArray() })), display: [displayWidth, displayHeight], buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], destination: [dx, dy, dw, dh], error: gl.getError(), mirrorState: mirror.state });
        p.images[`${label}-source-left`] = encode(sourceBefore, width, height); p.images[`${label}-canvas`] = encode(screen, gl.drawingBufferWidth, gl.drawingBufferHeight);
      } catch { p.failure = 'PRODUCT_MIRROR_OBSERVATION_FAILED'; } return true;
    };
  };
}

for (const layer of ['base', 'projection']) test(`production PCVR ${layer} mirrors actual eye pixels with lifecycle preservation`, { timeout: layer === 'projection' ? 180_000 : 120_000 }, async t => {
  const context = await browser.newContext(); t.after(() => context.close()); const page = await context.newPage(); page.setDefaultTimeout(60_000);
  t.after(async () => { const snapshot = await page.evaluate(() => ({ world: window.mirrorObservation?.app.worldId, rows: window.mirrorObservation?.rows, failure: window.mirrorObservation?.failure, entryAttempts: window.mirrorObservation?.entryAttempts,
    preparation: window.mirrorObservation?.app.residenceShaders?.state, requests: window.xrFixture?.requests, ends: window.xrFixture?.ends, presenting: window.mirrorObservation?.app.renderer.xr.isPresenting,
    ui: window.xrFixture?.ui ? { open: window.xrFixture.ui.open, view: window.xrFixture.ui.viewId } : null })).catch(() => ({ category: 'PAGE_CLOSED_BEFORE_DIAGNOSTIC' })); await writeFile(join(evidenceDirectory, `production-${layer}-diagnostic.json`), JSON.stringify(snapshot, null, 2)); });
  const errors = [], bundles = []; page.on('pageerror', () => errors.push('PAGE_ERROR')); page.on('console', message => { if (message.type() === 'error') errors.push('CONSOLE_ERROR'); });
  await page.addInitScript(installSimulatedXR, { layerType: layer, eyeWidth: 480, eyeHeight: 480, reuseAnimationFrame: false, sources: layer === 'projection' ? [{ side: 'left' }, { side: 'right' }] : [] });
  await page.addInitScript(installMirrorLayerAdapter, layer); await page.addInitScript(installMirrorObservation);
  await page.route('**/assets/CoastApp-*.js', async route => { const response = await route.fetch(), source = await response.text(), marker = 'this.world.prepareRender?.('; assert.equal(source.split(marker).length, 2);
    bundles.push({ path: new URL(route.request().url()).pathname, originalSha256: createHash('sha256').update(source).digest('hex') }); await route.fulfill({ response, body: source.replace(marker, 'window.mirrorObservationHook?.(this),' + marker) }); });
  await page.goto(`${productionOrigin}/?vr=pc&world=residence&place=living-theater&time=day`, { waitUntil: 'commit' }); await page.waitForFunction(() => window.mirrorObservation?.ready); await setQuality(page, 'light');
  const enter = async phase => {
    const shell = await openView(page, 'preferences.xr'), entry = uiControl(shell, 'xr.session.entry'); await page.waitForFunction(() => { const entry = document.querySelector('[data-ui-control="xr.session.entry"]'); return entry && !entry.disabled; });
    const state = await page.evaluate(() => ({ preparation: window.mirrorObservation.app.residenceShaders?.state, requests: window.xrFixture.requests, ends: window.xrFixture.ends }));
    await page.evaluate(({ phase, state }) => window.mirrorObservation.entryAttempts.push({ phase, ...state }), { phase, state }); await entry.click();
    if (state.preparation === 'failed') { await page.waitForFunction(() => window.mirrorObservation.app.residenceShaders.state === 'ready'); await entry.click(); }
    await page.waitForFunction(() => window.mirrorObservation.app.renderer.xr.isPresenting); await closeWorkspace(page); await page.evaluate(() => window.mirrorObservation.app.xr.closeMenu());
  };
  await enter('initial-entry');
  const capture = async label => { await page.evaluate(label => window.mirrorObservation.want = label, label); await page.waitForFunction(label => window.mirrorObservation.rows.some(row => row.label === label) || window.mirrorObservation.failure, label); assert.equal(await page.evaluate(() => window.mirrorObservation.failure), undefined); };
  await capture('initial'); await page.evaluate(() => window.xrFixture.mutate({ head: { yaw: .15, pitch: -.2, x: .12 }, frames: 2 })); await capture('moved');
  // Adjacent explicit frame requests exercise either member of the runtime texture rotation.
  await capture('next-frame');
  let handoff;
  if (layer === 'projection') {
    for (const [world, place, label] of [['coast', 'inlet', 'world-coast'], ['residence', 'living-theater', 'world-residence-return']]) {
      await openXRHome(page); await selectXRTarget(page, 'nav.travel'); await selectXRTarget(page, `nav.travel.world.${world}`); await selectXRTarget(page, `travel.${world}.${place}`);
      await page.waitForURL(url => url.searchParams.get('world') === world && url.searchParams.get('place') === place); await page.waitForFunction(world => window.mirrorObservation.app.worldId === world, world); await closeWorkspace(page); await page.evaluate(() => window.mirrorObservation.app.xr.closeMenu()); await capture(label);
      const current = await page.evaluate(() => ({ requests: window.xrFixture.requests, ends: window.xrFixture.ends, presenting: window.mirrorObservation.app.renderer.xr.isPresenting, instances: window.mirrorObservation.instances.map(item => ({ world: item.world, disposeCalls: item.disposeCalls, state: item.mirror.state })) }));
      assert.equal(current.requests, 1); assert.equal(current.ends, 0); assert.equal(current.presenting, true); assert.ok(current.instances.slice(0, -1).every(item => item.disposeCalls === 1 && item.state === 'idle')); assert.equal(current.instances.at(-1).state, 'active');
    }
    handoff = await page.evaluate(() => ({ requests: window.xrFixture.requests, ends: window.xrFixture.ends, instances: window.mirrorObservation.instances.map(item => ({ world: item.world, disposeCalls: item.disposeCalls, state: item.mirror.state })) }));
    await page.evaluate(() => window.xrFixture.session.end());
    const ordinary = await page.evaluate(async () => { const p = window.mirrorObservation, before = p.app.renderer.info.render.frame, copies = p.frame; await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame); return { renderingAdvanced: p.app.renderer.info.render.frame > before, copiesUnchanged: p.frame === copies, presenting: p.app.renderer.xr.isPresenting, mirrorState: p.app.immersiveMirror.state }; });
    assert.equal(ordinary.renderingAdvanced, true); assert.equal(ordinary.copiesUnchanged, true); assert.equal(ordinary.presenting, false); assert.equal(ordinary.mirrorState, 'idle'); handoff.ordinary = ordinary;
    await enter('reentry'); await capture('reentry-initial');
    const reentry = await page.evaluate(() => ({ requests: window.xrFixture.requests, ends: window.xrFixture.ends, state: window.mirrorObservation.app.immersiveMirror.state })); assert.equal(reentry.requests, 2); assert.equal(reentry.ends, 1); assert.equal(reentry.state, 'active'); handoff.reentry = reentry;
  }
  const result = await page.evaluate(() => ({ rows: window.mirrorObservation.rows, branch: window.xrFixture.mirrorBranch, entryAttempts: window.mirrorObservation.entryAttempts, fixture: { requests: window.xrFixture.requests, frames: window.xrFixture.frames } })); result.handoff = handoff;
  for (const name of await page.evaluate(() => Object.keys(window.mirrorObservation.images))) { const image = await page.evaluate(name => window.mirrorObservation.images[name], name); await writeFile(join(evidenceDirectory, `product-${layer}-${name}.png`), Buffer.from(image.split(',')[1], 'base64')); }
  await page.evaluate(() => window.xrFixture.session.end()); result.afterEnd = await page.evaluate(() => window.mirrorObservation.app.immersiveMirror.state);
  await writeFile(join(evidenceDirectory, `production-${layer}.json`), JSON.stringify({ ...result, bundles, errors }, null, 2));
  assert.deepEqual(errors, []); assert.equal(result.afterEnd, 'idle'); assert.equal(result.fixture.requests, layer === 'projection' ? 2 : 1);
  for (const row of result.rows) { assert.equal(row.copied, true); assert.equal(row.sourceUnchanged, true); assert.equal(row.stateRestored, true); assert.equal(row.extraWorldRenders, 0); assert.equal(row.mismatched, 0); assert.ok(row.sampled > 1000); assert.equal(row.error, 0); assert.equal(row.mirrorState, 'active'); assert.equal(row.eyes.length, 2); }
  if (layer === 'base') assert.ok(result.branch.nonNullBase && result.branch.complete);
  else { assert.ok(result.branch.rotations > 2); assert.ok(result.rows.every(row => row.eyes[0].projection[8] !== row.eyes[1].projection[8])); }
});
