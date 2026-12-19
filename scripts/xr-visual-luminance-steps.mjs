import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ShaderChunk } from 'three';
import { chromium } from './isolated-chromium.mjs';
import { createServer } from 'vite';

// Controlled framebuffer CLI: XR_LUMINANCE_GPU=software|hardware node scripts/xr-visual-luminance-steps.mjs
// No path in this module requests an XR session.
// Native integration with an owner-controlled diagnostic Playwright page:
//   await installLuminanceStepsOnPage(page); // BEFORE the next explicitly authorized navigation/entry
// The diagnostic route injects registerApp(this) at the existing prepareRender hook.
// Once that page already has an explicitly authorized native immersive session:
//   await page.evaluate(() => window.xrLuminanceSteps.captureRegisteredNative());
// For an ALREADY instrumented, active diagnostic page, no reload is needed:
//   await page.evaluate(installLuminanceSteps, luminanceStepConfiguration());
//   await page.evaluate(() => window.xrLuminanceSteps.registerApp(window.xrVisual.app));
//   const evidence = await page.evaluate(() => window.xrLuminanceSteps.captureRegisteredNative());
// An uninstrumented live page without an exposed App reference is NOT attachable
// through this helper. Do not reload/end/restart a native session to obtain it.

export const STEP_CODES = Object.freeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16,
  17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]);
export function linearStepInputs() {
  return STEP_CODES.map(code => code <= 10 ? code / 3294.6 : ((code / 255 + .055) / 1.055) ** 2.4);
}
export function classifyLuminanceRenderer(renderer) {
  if (typeof renderer !== 'string') return 'unknown';
  // Software identifiers take precedence even when a vendor also appears.
  if (/swift\s*shader|llvmpipe|softpipe|software|\bwarp\b|microsoft\s+basic|\b(?:swrast|openswr)\b|gdi\s+generic/i.test(renderer)) return 'software';
  if (/\b(?:nvidia|amd|ati|intel|apple|adreno|mali|powervr)\b/i.test(renderer)) return 'hardware';
  return 'unknown';
}
export function luminanceStepConfiguration() {
  const hash = value => createHash('sha256').update(value).digest('hex');
  return { expectedCodes: [...STEP_CODES], linearInputs: linearStepInputs(),
    threeColorTransferSource: ShaderChunk.colorspace_pars_fragment,
    diagnosticSourceSha256: hash(installLuminanceSteps.toString()),
    threeColorTransferSha256: hash(ShaderChunk.colorspace_pars_fragment) };
}
export function instrumentLuminanceAppBundle(source) {
  const hook = 'this.world.prepareRender?.(';
  assert.equal(source.split(hook).length, 2, 'diagnostic hook must match exactly once');
  return source.replace(hook, 'window.xrLuminanceSteps?.registerApp(this),' + hook);
}

/** Browser-serializable, opt-in diagnostic. Raw GL write, same-bound row resolve,
 * and PC comparison reuse the current-frame algorithm from xr-visual-frame-probe.
 * Only strips are retained. No opaque attachment query or retained XR texture. */
export function installLuminanceSteps(config) {
  if (window.xrLuminanceSteps) throw Error('LUMINANCE_ALREADY_INSTALLED');
  let registered, active;
  const ids = new WeakMap(); let serial = 0;
  const id = object => { if (!object) return null; if (!ids.has(object)) ids.set(object, ++serial); return ids.get(object); };
  const caps = gl => [gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE,
    gl.RASTERIZER_DISCARD, gl.DITHER, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE];
  const packEnums = gl => [gl.PACK_ALIGNMENT, gl.PACK_ROW_LENGTH, gl.PACK_SKIP_PIXELS, gl.PACK_SKIP_ROWS];
  function state(gl) {
    return { read: gl.getParameter(gl.READ_FRAMEBUFFER_BINDING), draw: gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING),
      readBuffer: gl.getParameter(gl.READ_BUFFER), viewport: [...gl.getParameter(gl.VIEWPORT)],
      scissor: [...gl.getParameter(gl.SCISSOR_BOX)], capabilities: caps(gl).map(value => gl.isEnabled(value)),
      pack: gl.getParameter(gl.PIXEL_PACK_BUFFER_BINDING), pixelStore: packEnums(gl).map(value => gl.getParameter(value)),
      activeTexture: gl.getParameter(gl.ACTIVE_TEXTURE), texture: gl.getParameter(gl.TEXTURE_BINDING_2D),
      program: gl.getParameter(gl.CURRENT_PROGRAM), vao: gl.getParameter(gl.VERTEX_ARRAY_BINDING),
      colorMask: [...gl.getParameter(gl.COLOR_WRITEMASK)] };
  }
  const digestState = value => JSON.stringify({ ...value, read: id(value.read), draw: id(value.draw), pack: id(value.pack),
    texture: id(value.texture), program: id(value.program), vao: id(value.vao) });
  function restore(gl, before) {
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, before.read); gl.readBuffer(before.readBuffer);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, before.draw);
    gl.viewport(...before.viewport); gl.scissor(...before.scissor);
    caps(gl).forEach((value, i) => { if (before.capabilities[i]) gl.enable(value); else gl.disable(value); });
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, before.pack);
    packEnums(gl).forEach((value, i) => gl.pixelStorei(value, before.pixelStore[i]));
    gl.activeTexture(before.activeTexture); gl.bindTexture(gl.TEXTURE_2D, before.texture);
    gl.useProgram(before.program); gl.bindVertexArray(before.vao); gl.colorMask(...before.colorMask);
  }
  function readablePack(gl) {
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    packEnums(gl).forEach((value, i) => gl.pixelStorei(value, i === 0 ? 4 : 0));
  }
  function alphaMinimum(bytes) {
    let minimum = 255; for (let at = 3; at < bytes.length; at += 4) minimum = Math.min(minimum, bytes[at]); return minimum;
  }
  function sourceFor(renderer, frame, view) {
    const gl = renderer.getContext(), layer = renderer.xr.getBaseLayer();
    if ('framebuffer' in layer) return { framebuffer: layer.framebuffer, viewport: layer.getViewport(view), release() {} };
    if (layer.textureArrayLength > 1) throw Error('TEXTURE_ARRAY_UNSUPPORTED');
    const sub = renderer.xr.getBinding().getViewSubImage(layer, view), framebuffer = gl.createFramebuffer();
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
    gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, sub.colorTexture, 0);
    return { framebuffer, viewport: sub.viewport, release() {
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      gl.deleteFramebuffer(framebuffer);
    } };
  }
  function readEye(renderer, frame, view) {
    const gl = renderer.getContext(), before = state(gl), signature = digestState(before);
    let source, sourceReadBuffer;
    const destination = gl.createFramebuffer(), image = gl.createTexture();
    try {
      source = sourceFor(renderer, frame, view);
      const { x, y, width, height } = source.viewport, row = y + Math.floor(height / 2);
      if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0 || width < 66 || height < 2
        || (x + width) * (row + 1) > 16_777_216) throw Error('BOUNDED_VIEWPORT_REQUIRED');
      const bytes = new Uint8Array(width * 4);
      gl.bindTexture(gl.TEXTURE_2D, image); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, x + width, row + 1);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, destination);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source.framebuffer);
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('SOURCE_INCOMPLETE');
      sourceReadBuffer = gl.getParameter(gl.READ_BUFFER); gl.readBuffer(source.framebuffer ? gl.COLOR_ATTACHMENT0 : gl.BACK);
      gl.disable(gl.SCISSOR_TEST);
      // MSAA resolve must preserve EXACT source/destination coordinate bounds.
      gl.blitFramebuffer(x, row, x + width, row + 1, x, row, x + width, row + 1, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, destination); gl.readBuffer(gl.COLOR_ATTACHMENT0); readablePack(gl);
      gl.readPixels(x, row, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
      return { eye: view.eye, viewport: [x, y, width, height], bytes, row, width };
    } finally {
      if (sourceReadBuffer !== undefined) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source.framebuffer); gl.readBuffer(sourceReadBuffer); }
      source?.release(); restore(gl, before); gl.deleteFramebuffer(destination); gl.deleteTexture(image);
      if (digestState(state(gl)) !== signature) throw Error('EYE_READ_STATE_CHANGED');
    }
  }
  function makeProgram(gl) {
    const vertex = '#version 300 es\nprecision highp float;out vec2 uv;void main(){vec2 p=vec2(gl_VertexID==1?3.0:-1.0,gl_VertexID==2?3.0:-1.0);uv=p*.5+.5;gl_Position=vec4(p,0,1);}';
    const fragment = `#version 300 es\nprecision highp float;in vec2 uv;out vec4 color;
      uniform float inputs[33];uniform int phase;uniform int reverseEye;uniform int outputSRGB;
      ${config.threeColorTransferSource}
      void main(){int band=clamp(int(floor(uv.x*33.0)),0,32);if(reverseEye==1)band=32-band;
      if(phase==0){color=vec4(vec3(float(band)/255.0),1.0);}else{
      vec4 linearColor=vec4(vec3(inputs[band]),1.0);color=outputSRGB==1?sRGBTransferOETF(linearColor):LinearTransferOETF(linearColor);}}`;
    const shaders = [], program = gl.createProgram();
    try {
      for (const [type, text] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type); shaders.push(shader); gl.shaderSource(shader, text); gl.compileShader(shader); gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('STEP_SHADER_LINK_FAILED');
      return { program, vao: gl.createVertexArray(), inputs: gl.getUniformLocation(program, 'inputs[0]'),
        phase: gl.getUniformLocation(program, 'phase'), reverse: gl.getUniformLocation(program, 'reverseEye'), output: gl.getUniformLocation(program, 'outputSRGB') };
    } catch { gl.deleteProgram(program); throw Error('STEP_SHADER_SETUP_FAILED'); }
    finally { for (const shader of shaders) gl.deleteShader(shader); }
  }
  function samples(bytes, width, reversed, expected) {
    return config.expectedCodes.map((_, band) => {
      const pixel = Math.min(width - 1, Math.floor((band + .5) * width / 33)), at = pixel * 4;
      return { band, pixel, expected: expected[reversed ? 32 - band : band], rgba: Array.from(bytes.subarray(at, at + 4)) };
    });
  }
  function begin(renderer, mirror, session, native, declaration) {
    if (active) throw Error('LUMINANCE_CAPTURE_BUSY');
    if (!renderer?.xr.isPresenting || session !== renderer.xr.getSession() || typeof mirror?.copy !== 'function') throw Error('ACTIVE_SESSION_REFERENCE_REQUIRED');
    if (native && (window.xrFixture || typeof XRSession === 'undefined' || !(session instanceof XRSession))) throw Error('REAL_NATIVE_SESSION_REQUIRED');
    const gl = renderer.getContext(); if (gl.isContextLost()) throw Error('CONTEXT_LOST');
    const initialLayer = renderer.xr.getBaseLayer(); if (!initialLayer) throw Error('ACTIVE_LAYER_REQUIRED');
    const layerKind = 'framebuffer' in initialLayer ? 'base' : 'projection';
    const resources = makeProgram(gl), original = mirror.copy, records = [];
    let done = false, resolveResult, timer, captureStage = 'awaiting-matching-XR-callback';
    const promise = new Promise(resolve => { resolveResult = resolve; });
    const finish = failure => {
      if (done) return; done = true;
      clearTimeout(timer);
      if (mirror.copy === wrapper) mirror.copy = original;
      session.removeEventListener?.('end', ended); renderer.domElement.removeEventListener('webglcontextlost', lost);
      gl.deleteVertexArray(resources.vao); gl.deleteProgram(resources.program); active = undefined;
      resolveResult({ schema: 'xr-luminance-steps/1', native, failure, captureStage, declaration, records, layerKind,
        sources: { diagnostic: config.diagnosticSourceSha256, threeColorTransfer: config.threeColorTransferSha256 },
        boundary: 'Application eye-buffer values before compositor/reprojection; no headset photometry or native FPS claim',
        readback: 'RGBA8 same-bound resolve; source attachment encoding is not inferred from matching resolved bytes',
        nativeAttachment: native ? { format: null, colorEncoding: null, reason: layerKind === 'base'
          ? 'WEBXR_OPAQUE_ATTACHMENT_INSPECTION_FORBIDDEN' : 'PROJECTION_ALLOCATION_FORMAT_NOT_OBSERVED_NO_ATTACHMENT_QUERY' } : null });
    };
    const ended = () => finish('SESSION_ENDED'), lost = () => finish('CONTEXT_LOST');
    function wrapper(frame) {
      if (done) return original.call(this, frame);
      const before = state(gl), beforeSignature = digestState(before);
      let result, failure;
      try {
        if (frame.session !== session || gl.isContextLost()) throw Error('SESSION_OR_CONTEXT_CHANGED');
        const pose = frame.getViewerPose(renderer.xr.getReferenceSpace());
        if (!pose || pose.views.length !== 2 || !pose.views.some(view => view.eye === 'left') || !pose.views.some(view => view.eye === 'right')) throw Error('STEREO_POSE_REQUIRED');
        const target = renderer.getRenderTarget?.(), outputSpace = target?.isXRRenderTarget ? target.texture.colorSpace : renderer.outputColorSpace;
        if (!['srgb', 'srgb-linear'].includes(outputSpace)) throw Error('UNSUPPORTED_DECLARED_OUTPUT_SPACE');
        const phase = records.length, errorBefore = gl.getError();
        const expected = phase === 0 || outputSpace === 'srgb' ? config.expectedCodes : config.linearInputs.map(value => Math.round(value * 255));
        captureStage = 'writing-own-steps';
        for (const view of pose.views) {
          let source;
          try {
            source = sourceFor(renderer, frame, view);
            const { x, y, width, height } = source.viewport;
            if (width < 66 || height < 2) throw Error('VIEWPORT_TOO_SMALL');
            gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, source.framebuffer);
            if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('DRAW_SOURCE_INCOMPLETE');
            for (const capability of caps(gl)) gl.disable(capability);
            gl.colorMask(true, true, true, true); gl.viewport(x, y, width, height);
            gl.useProgram(resources.program); gl.bindVertexArray(resources.vao);
            gl.uniform1fv(resources.inputs, config.linearInputs); gl.uniform1i(resources.phase, phase);
            gl.uniform1i(resources.reverse, Number(view.eye === 'right')); gl.uniform1i(resources.output, Number(outputSpace === 'srgb'));
            gl.drawArrays(gl.TRIANGLES, 0, 3);
          } finally { source?.release(); }
        }
        restore(gl, before);
        captureStage = 'reading-resolved-eye-strips';
        const eyes = pose.views.map(view => readEye(renderer, frame, view));
        captureStage = 'production-PC-copy';
        const mirrorBefore = digestState(state(gl)), copied = original.call(this, frame), mirrorStatePreserved = mirrorBefore === digestState(state(gl));
        const left = eyes.find(eye => eye.eye === 'left'), canvas = renderer.domElement;
        const scale = Math.min(canvas.clientWidth / left.width, canvas.clientHeight / left.viewport[3]);
        const width = Math.max(1, Math.round(left.width * scale / canvas.clientWidth * gl.drawingBufferWidth));
        const height = Math.max(1, Math.round(left.viewport[3] * scale / canvas.clientHeight * gl.drawingBufferHeight));
        const x = Math.floor((gl.drawingBufferWidth - width) / 2), y = Math.floor((gl.drawingBufferHeight - height) / 2) + Math.floor(height / 2);
        const pc = new Uint8Array(width * 4), pcBefore = state(gl);
        captureStage = 'reading-PC-strip';
        try { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); gl.readBuffer(gl.BACK); readablePack(gl);
          gl.readPixels(x, y, width, 1, gl.RGBA, gl.UNSIGNED_BYTE, pc); }
        finally { restore(gl, pcBefore); }
        const eyeSamples = eyes.map(eye => ({ eye: eye.eye, viewport: eye.viewport, stripAlphaMin: alphaMinimum(eye.bytes),
          samples: samples(eye.bytes, eye.width, eye.eye === 'right', expected) }));
        const pcSamples = samples(pc, width, false, expected);
        const all = [...eyeSamples.flatMap(eye => eye.samples), ...pcSamples];
        const maximumExpectedRGBError = Math.max(...all.flatMap(sample => sample.rgba.slice(0, 3).map(value => Math.abs(value - sample.expected))));
        const leftSamples = eyeSamples.find(eye => eye.eye === 'left').samples;
        const maximumCopyRGBAError = Math.max(...pcSamples.flatMap((sample, i) => sample.rgba.map((value, c) => Math.abs(value - leftSamples[i].rgba[c]))));
        result = { phase: phase === 0 ? 'encoded-byte-control' : 'three-linear-output-transfer', outputSpace,
          rendererOutputSpace: renderer.outputColorSpace, targetColorSpace: target?.texture.colorSpace ?? null,
          targetIsXR: target?.isXRRenderTarget ?? false, contextAttributes: gl.getContextAttributes(),
          drawingBufferColorSpace: gl.drawingBufferColorSpace ?? null,
          eyes: eyeSamples, pc: { destination: [x, y, width, 1], stripAlphaMin: alphaMinimum(pc), samples: pcSamples },
          copied, mirrorStatePreserved, maximumExpectedRGBError, maximumCopyRGBAError,
          opaque: eyeSamples.every(eye => eye.stripAlphaMin === 255) && alphaMinimum(pc) === 255, errorBefore, errorAfter: gl.getError() };
      } catch { failure = 'LUMINANCE_FRAME_CAPTURE_FAILED'; }
      finally { restore(gl, before); }
      if (result) {
        result.statePreserved = beforeSignature === digestState(state(gl)); records.push(result);
        if (!result.copied || !result.mirrorStatePreserved || !result.statePreserved || !result.opaque
          || result.errorBefore || result.errorAfter || result.maximumExpectedRGBError || result.maximumCopyRGBAError) failure = 'LUMINANCE_PIXEL_OR_STATE_INVARIANT_FAILED';
      }
      if (failure || records.length === 2) finish(failure ?? null);
      return result?.copied ?? false;
    }
    mirror.copy = wrapper;
    session.addEventListener?.('end', ended); renderer.domElement.addEventListener('webglcontextlost', lost);
    timer = setTimeout(() => finish('MATCHING_XR_CALLBACK_TIMEOUT'), 5_000);
    active = { cancel: () => finish('CAPTURE_CANCELLED') }; return promise;
  }
  window.xrLuminanceSteps = {
    registerApp(app) {
      if (!app?.renderer || !app?.immersiveMirror) return false;
      registered = { renderer: app.renderer, mirror: app.immersiveMirror }; return true;
    },
    captureRegisteredNative() {
      if (!registered) throw Error('REGISTERED_DIAGNOSTIC_APP_REQUIRED');
      return begin(registered.renderer, registered.mirror, registered.renderer.xr.getSession(), true,
        { source: 'registered App and current native session; no session request', outputSpace: registered.renderer.outputColorSpace,
          layerFormat: null, reason: 'BASE_OPAQUE_FORMAT_UNQUERYABLE_PROJECTION_ALLOCATION_NOT_INTERCEPTED' });
    },
    captureControlled(renderer, mirror, session, declaration) { return begin(renderer, mirror, session, false, declaration); },
    cancel() { active?.cancel(); },
    get registered() { return Boolean(registered); },
  };
}

export async function installLuminanceStepsOnPage(page) {
  const configuration = luminanceStepConfiguration(), bundles = [];
  await page.addInitScript(installLuminanceSteps, configuration);
  await page.route('**/assets/CoastApp-*.js', async route => {
    const response = await route.fetch(), source = await response.text();
    const body = instrumentLuminanceAppBundle(source), hash = value => createHash('sha256').update(value).digest('hex');
    bundles.push({ path: new URL(route.request().url()).pathname, original: hash(source), instrumented: hash(body) });
    await route.fulfill({ response, body });
  });
  // Combine this mutable bundle list with the returned capture evidence when saving.
  return { diagnosticSourceSha256: configuration.diagnosticSourceSha256,
    threeColorTransferSha256: configuration.threeColorTransferSha256, bundles };
}

async function runControlled() {
  const gpu = process.env.XR_LUMINANCE_GPU ?? 'software'; assert.ok(['software', 'hardware'].includes(gpu));
  const output = resolve(process.env.XR_LUMINANCE_OUTPUT ?? 'node_modules/.cache/lumen-local-setup/vr-usability/xr-luminance-steps');
  await mkdir(output, { recursive: true });
  let server, browser; const errors = [], result = { schema: 'xr-luminance-controlled/1', gpu, native: false, errors };
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  try {
    result.sources = Object.fromEntries(await Promise.all(['scripts/xr-visual-luminance-steps.mjs', 'scripts/xr-visual-frame-probe.mjs',
      'src/xr/ImmersiveMirror.ts', 'node_modules/three/src/renderers/shaders/ShaderChunk/colorspace_pars_fragment.glsl.js'].map(async path => [path, hash(await readFile(path))])));
    server = await createServer({ configFile: false, root: resolve('.'), logLevel: 'silent', appType: 'custom',
      cacheDir: join(output, '.vite'), optimizeDeps: { noDiscovery: true, include: [] }, server: { host: '127.0.0.1', port: 0 },
      plugins: [{ name: 'luminance-mirror-fixture', resolveId(id) { if (id === '/__luminance.js') return '\0luminance-mirror-fixture'; },
        load(id) { if (id === '\0luminance-mirror-fixture') return "export { ImmersiveMirror } from '/src/xr/ImmersiveMirror.ts';"; } }] });
    server.middlewares.use('/__luminance.html', (_request, response) => { response.setHeader('Content-Type', 'text/html'); response.end('<!doctype html><title>Controlled luminance steps</title><link rel="icon" href="data:,">'); });
    await server.listen();
    browser = await chromium.launch({ channel: process.env.COAST_CHROME_CHANNEL || 'chrome', chromiumSandbox: true,
      args: [...(gpu === 'hardware' ? ['--enable-gpu'] : ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']),
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] });
    result.browser = browser.version();
    const page = await browser.newPage({ viewport: { width: 512, height: 192 } });
    page.on('pageerror', () => errors.push('PAGE_ERROR')); page.on('console', message => { if (message.type() === 'error') errors.push('CONSOLE_ERROR'); });
    await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__luminance.html`);
    await page.evaluate(installLuminanceSteps, luminanceStepConfiguration());
    const controlled = await page.evaluate(async () => {
      const { ImmersiveMirror } = await import('/__luminance.js'), canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 192; canvas.style.width = '512px'; canvas.style.height = '192px'; document.body.append(canvas);
      const gl = canvas.getContext('webgl2', { antialias: true, alpha: true }), width = 256, height = 192;
      if (!gl) throw Error('WEBGL2_REQUIRED');
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      const rendererName = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null;
      const cases = [];
      for (const mode of ['base-rgba8', 'base-msaa4', 'projection-rgba8']) {
        const offset = mode === 'base-msaa4' ? [23, 31] : [0, 0], sw = 512 + offset[0], sh = height + offset[1];
        const texture = gl.createTexture(), framebuffer = gl.createFramebuffer(); let renderbuffer;
        gl.bindTexture(gl.TEXTURE_2D, texture); gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, sw, sh);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        if (mode === 'base-msaa4') {
          renderbuffer = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, renderbuffer);
          gl.renderbufferStorageMultisample(gl.RENDERBUFFER, 4, gl.RGBA8, sw, sh);
          gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, renderbuffer);
        } else gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw Error('CONTROLLED_FBO_INCOMPLETE');
        const session = new EventTarget(), views = [{ eye: 'left' }, { eye: 'right' }];
        const viewport = view => ({ x: offset[0] + (view.eye === 'right' ? width : 0), y: offset[1], width, height });
        const layer = mode === 'projection-rgba8' ? { textureArrayLength: 1 } : { framebuffer, getViewport: viewport };
        const renderer = { domElement: canvas, outputColorSpace: 'srgb', getContext: () => gl,
          getRenderTarget: () => ({ isXRRenderTarget: true, texture: { colorSpace: 'srgb' } }),
          xr: { enabled: true, isPresenting: true, getSession: () => session, getReferenceSpace: () => ({}),
            getBaseLayer: () => layer, getBinding: () => ({ getViewSubImage: (_layer, view) => ({ viewport: viewport(view), colorTexture: texture }) }),
            addEventListener() {}, removeEventListener() {} } };
        const frame = { session, getViewerPose: () => ({ views }) }, mirror = new ImmersiveMirror(renderer);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(13, 17, 99, 77); gl.scissor(5, 7, 33, 21); gl.enable(gl.SCISSOR_TEST);
        gl.colorMask(false, true, false, true); gl.pixelStorei(gl.PACK_ROW_LENGTH, 11); gl.pixelStorei(gl.PACK_SKIP_ROWS, 1);
        const promise = window.xrLuminanceSteps.captureControlled(renderer, mirror, session,
          { mode, format: 'RGBA8', formatEvidence: 'owned texStorage2D/renderbufferStorageMultisample allocation', colorEncoding: 'LINEAR', samples: mode === 'base-msaa4' ? 4 : 0 });
        mirror.copy(frame); mirror.copy(frame); cases.push(await promise);
        mirror.dispose(); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, null); gl.deleteFramebuffer(framebuffer); gl.deleteTexture(texture); if (renderbuffer) gl.deleteRenderbuffer(renderbuffer);
      }
      return { cases, rendererName };
    });
    result.cases = controlled.cases;
    // The raw adapter name remains local; persist only the fixed classification enum.
    result.rendererClass = classifyLuminanceRenderer(controlled.rendererName);
    result.validation = { threeCases: result.cases.length === 3, twoPhases: result.cases.every(item => item.records.length === 2),
      pixelsAndState: result.cases.every(item => item.failure === null), noPageOrConsoleErrors: errors.length === 0,
      requestedGPUObserved: result.rendererClass === gpu };
    if (!Object.values(result.validation).every(Boolean)) result.failure = 'CONTROLLED_STEP_INVARIANT_FAILED';
  } catch { result.failure = 'CONTROLLED_STEP_EXECUTION_FAILED'; }
  finally { await browser?.close(); await server?.close(); }
  await writeFile(join(output, 'manifest.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ output, failure: result.failure ?? null, validation: result.validation, errors }));
  if (result.failure) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await runControlled();
