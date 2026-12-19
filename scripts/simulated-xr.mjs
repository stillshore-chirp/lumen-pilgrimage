export function installSimulatedXR(options = 'base') {
  const { layerType = 'base', supported = true, profile = 'meta-quest-touch-plus', eyeWidth = 320, eyeHeight = 480,
    reuseAnimationFrame = false, sources = [{ side: 'left' }, { side: 'right' }], observeUI = true } = typeof options === 'string'
    ? { layerType: options } : options;
  if (!Number.isSafeInteger(eyeWidth) || !Number.isSafeInteger(eyeHeight) || eyeWidth <= 0 || eyeHeight <= 0) {
    throw new TypeError('Synthetic eye dimensions must be positive integers');
  }
  const fixture = {
    supported, checks: 0, requests: 0, ends: 0, xrDraws: 0, desktopDraws: 0, strayDraws: 0, frames: 0, activations: [],
    head: { x: 0, y: 1.65, z: 0, yaw: 0, pitch: 0, roll: 0, tracked: true }, eyePoses: {},
  };
  window.xrFixture = fixture;
  const inputObservers = new Set(), sourceOrdinals = new WeakMap();
  let inputSequence = 0, sourceOrdinal = 0;
  // Synthetic-only event boundary. No real device identity, text or pose is recorded.
  fixture.observeInput = observer => {
    inputObservers.add(observer);
    return () => inputObservers.delete(observer);
  };
  function observeInput(source, kind, detail = {}) {
    if (!inputObservers.size || !source) return;
    if (!sourceOrdinals.has(source)) sourceOrdinals.set(source, ++sourceOrdinal);
    const record = Object.freeze({ sequence: ++inputSequence, at: performance.now(), kind,
      side: source.handedness, sourceOrdinal: sourceOrdinals.get(source), sessionEpoch: fixture.requests, ...detail });
    for (const observer of inputObservers) observer(record);
  }
  let xrContext;
  let xrColorTexture;
  let observationSession;
  let observationLayerValid = false;
  let resolvedDrawTargets = new WeakMap();
  let frameObservations = new Map();
  const observedContexts = new WeakSet();
  const contextStates = new WeakMap();
  function contextState(context) {
    let state = contextStates.get(context);
    if (!state) contextStates.set(context, state = { draw: null, read: null, viewX: 0, colors: new WeakMap() });
    return state;
  }
  function resetLayerObservation() {
    observationLayerValid = false; xrColorTexture = undefined;
    resolvedDrawTargets = new WeakMap(); frameObservations.clear(); fixture.eyePoses = {};
  }
  function bindObservationContext(session, context) {
    resetLayerObservation(); observationSession = session; xrContext = context;
    if (context.canvas && !observedContexts.has(context)) {
      observedContexts.add(context);
      context.canvas.addEventListener('webglcontextlost', () => {
        contextStates.delete(context);
        if (xrContext === context) resetLayerObservation();
      });
    }
  }
  function isXRDrawTarget(context, framebuffer) {
    if (!observationLayerValid || context !== xrContext || context.isContextLost?.()) return false;
    if (layerType !== 'projection') return framebuffer === null;
    return Boolean(framebuffer && xrColorTexture && (resolvedDrawTargets.get(framebuffer) === xrColorTexture
      || contextState(context).colors.get(framebuffer) === xrColorTexture));
  }
  function pendingObservation(context) {
    if (context !== xrContext || !observationLayerValid || context.isContextLost?.()) return undefined;
    const framebuffer = contextState(context).draw;
    let value = frameObservations.get(framebuffer);
    if (!value) frameObservations.set(framebuffer, value = { context, draws: 0, poses: {} });
    return value;
  }
  function commitFrameObservations() {
    // Resolve provenance is available at frame end, including the first MSAA layer frame.
    for (const [framebuffer, value] of frameObservations) if (isXRDrawTarget(value.context, framebuffer)) {
      fixture.xrDraws += value.draws; Object.assign(fixture.eyePoses, value.poses);
    }
    frameObservations.clear();
  }
  let stereoCapture;
  const safeCaptureViews = new Set(['home', 'preferences.display', 'preferences.controls',
    'preferences.xr', 'environment.overview', 'environment.sound', 'environment.lighting', 'equipment.rooms', 'equipment.devices',
    'device:lighting-LD:remote', 'device:lighting-LD:local']);
  // Explicit test-only readback, never part of the input/latency path. Sensitive
  // views are not eligible even when a caller mistakenly requests a capture.
  fixture.requestStereoCapture = () => {
    const ui = fixture.ui;
    if (!ui?.open || !safeCaptureViews.has(ui.viewId)) return Promise.reject(new Error('XR capture view is not eligible'));
    if (stereoCapture) return Promise.reject(new Error('XR capture is already pending'));
    return new Promise((resolve, reject) => {
      stereoCapture = { resolve, reject, viewId: ui.viewId, viewRevision: ui.viewRevision,
        worldRevision: ui.worldRevision, textureVersion: ui.textureVersion,
        presentationEpoch: ui.handheld?.presentationEpoch, inputEpoch: ui.handheld?.inputEpoch, eyes: [] };
    });
  };
  function captureDraw(observation) {
    const request = stereoCapture;
    if (!request || !xrContext) return;
    if (!observation.open || observation.viewId !== request.viewId || observation.viewRevision !== request.viewRevision
      || observation.worldRevision !== request.worldRevision || !safeCaptureViews.has(observation.viewId)) {
      stereoCapture = undefined; request.reject(new Error('XR capture view changed')); return;
    }
    if (request.presentationEpoch !== undefined && (observation.handheld?.presentationEpoch !== request.presentationEpoch
      || observation.handheld?.inputEpoch !== request.inputEpoch)) {
      stereoCapture = undefined; request.reject(new Error('XR capture presentation changed')); return;
    }
    if (observation.textureVersion < request.textureVersion || observation.uploadedVersion < request.textureVersion) return;
    const context = xrContext;
    const viewport = Array.from(context.getParameter(context.VIEWPORT));
    const eye = viewport[0] === 0 ? 0 : viewport[0] === eyeWidth ? 1 : -1;
    if (request.frame !== fixture.frames + 1) { request.eyes = []; request.frame = fixture.frames + 1; }
    if (eye < 0 || request.eyes[eye] || !observation.mainEyeDraws?.[eye]) return;
    request.eyes[eye] = { viewport, eye, frame: request.frame, drawCount: observation.mainEyeDraws[eye],
      textureVersion: observation.textureVersion, uploadedVersion: observation.uploadedVersion };
    if (observation.handheld) {
      const h = observation.handheld;
      request.eyes[eye].presentation = { frameId: h.frameId, inputEpoch: h.inputEpoch, presentationEpoch: h.presentationEpoch,
        fullOpacityEpoch: h.fullOpacityEpoch, fullOpacityEyeEpochs: h.fullOpacityEyeEpochs?.slice(),
        opacity: h.opacity, hitReady: h.hitReady, panelMatrix: observation.panel.matrix.slice() };
    }
  }
  function captureFrameEnd() {
    const request = stereoCapture;
    if (!request?.eyes[0] || !request.eyes[1] || request.frame !== fixture.frames) return;
    stereoCapture = undefined;
    const context = xrContext;
    const previousReadFramebuffer = context.getParameter(context.READ_FRAMEBUFFER_BINDING);
    const previousReadBuffer = context.getParameter(context.READ_BUFFER);
    const captureFramebuffer = layerType === 'projection' ? context.createFramebuffer() : null;
    try {
      // The actual XR projection target is multisampled. Mesh callbacks precede
      // its resolve, so read the supplied layer texture only after render returns.
      // A separate READ target never changes the renderer's DRAW state.
      context.bindFramebuffer(context.READ_FRAMEBUFFER, captureFramebuffer);
      if (captureFramebuffer) context.framebufferTexture2D(context.READ_FRAMEBUFFER, context.COLOR_ATTACHMENT0,
        context.TEXTURE_2D, xrColorTexture, 0);
      context.readBuffer(captureFramebuffer ? context.COLOR_ATTACHMENT0 : context.BACK);
      const framebufferStatus = context.checkFramebufferStatus(context.READ_FRAMEBUFFER);
      for (const record of request.eyes) {
        const [x, y, width, height] = record.viewport;
        const pixels = new Uint8Array(width * height * 4);
        const errorBeforeRead = context.getError();
        context.readPixels(x, y, width, height, context.RGBA, context.UNSIGNED_BYTE, pixels);
        const errorAfterRead = context.getError();
        let minChannel = 255, maxChannel = 0;
        for (let offset = 0; offset < pixels.length; offset += 4) for (let channel = 0; channel < 3; ++channel) {
          minChannel = Math.min(minChannel, pixels[offset + channel]); maxChannel = Math.max(maxChannel, pixels[offset + channel]);
        }
        Object.assign(record, { pixels, width, height, minChannel, maxChannel, framebufferStatus, errorBeforeRead,
          errorAfterRead, resolvedLayerTexture: Boolean(captureFramebuffer) });
        const pose = fixture.eyePoses[x];
        if (pose) record.pose = { x: pose.x, y: pose.y, z: pose.z, yaw: pose.yaw, up: pose.up?.slice() };
      }
    } catch {
      request.reject(new Error('XR framebuffer readback failed')); return;
    } finally {
      context.bindFramebuffer(context.READ_FRAMEBUFFER, previousReadFramebuffer);
      context.readBuffer(previousReadBuffer);
      if (captureFramebuffer) context.deleteFramebuffer(captureFramebuffer);
    }
    // Encoding happens after the rendering callback; only the requested readback
    // itself is synchronous. No pixel data is copied to general diagnostics.
    Promise.resolve().then(() => request.resolve({ viewId: request.viewId, viewRevision: request.viewRevision,
      worldRevision: request.worldRevision, textureVersion: request.textureVersion,
      frame: request.frame,
      rawHead: { x: fixture.head.x, y: fixture.head.y, z: fixture.head.z, yaw: fixture.head.yaw,
        pitch: fixture.head.pitch, roll: fixture.head.roll, tracked: fixture.head.tracked },
      eyes: request.eyes.map(({ pixels: raw, ...record }) => {
        const canvas = document.createElement('canvas'); canvas.width = record.width; canvas.height = record.height;
        const context2d = canvas.getContext('2d'); const data = context2d.createImageData(record.width, record.height);
        for (let row = 0; row < record.height; ++row) data.data.set(raw.subarray(row * record.width * 4,
          (row + 1) * record.width * 4), (record.height - 1 - row) * record.width * 4);
        context2d.putImageData(data, 0, 0);
        return { ...record, png: canvas.toDataURL('image/png') };
      }) }));
  }
  const htmlNamespace = 'http://www.w3.org/1999/xhtml';
  const observeCanvas = element => {
    if (observeUI && element.namespaceURI === htmlNamespace && element.localName === 'canvas') {
      element.setAttribute('data-xr-observe', '');
      element.addEventListener('lumen-xr-menu-observation', event => {
        const observation = event.detail;
        fixture.ui = observation;
        if (observation.phase === 'draw') { fixture.uiMainDraw = observation; captureDraw(observation); }
      });
    }
    return element;
  };
  const createElement = document.createElement;
  document.createElement = function () { return observeCanvas(createElement.apply(this, arguments)); };
  const createElementNS = document.createElementNS;
  document.createElementNS = function () { return observeCanvas(createElementNS.apply(this, arguments)); };
  const raf = window.requestAnimationFrame.bind(window);
  const cancelRaf = window.cancelAnimationFrame.bind(window);
  let presenting = false;
  let inXRFrame = false;

  const gl = WebGL2RenderingContext.prototype;
  // Desktop rendering can resume on either backend. An indexed WebGPU
  // submission is never part of the WebGL XR layer, even inside its callback.
  const gpu = window.GPURenderPassEncoder?.prototype;
  if (gpu) {
    const drawIndexed = gpu.drawIndexed;
    gpu.drawIndexed = function (...args) {
      const result = drawIndexed.apply(this, args);
      if (presenting) ++fixture.strayDraws;
      else ++fixture.desktopDraws;
      return result;
    };
  }
  const drawElements = gl.drawElements;
  gl.drawElements = function (...args) {
    if (inXRFrame) { const value = pendingObservation(this); if (value) value.draws++; }
    // Outside the XR callback, retain the original scheduling guard: every indexed draw counts.
    else if (presenting) ++fixture.strayDraws;
    else ++fixture.desktopDraws;
    return drawElements.apply(this, args);
  };
  const bindFramebuffer = gl.bindFramebuffer;
  gl.bindFramebuffer = function (target, framebuffer) {
    const state = contextState(this);
    if (target === this.FRAMEBUFFER || target === this.DRAW_FRAMEBUFFER) state.draw = framebuffer;
    if (target === this.FRAMEBUFFER || target === this.READ_FRAMEBUFFER) state.read = framebuffer;
    return bindFramebuffer.call(this, target, framebuffer);
  };
  for (const method of ['framebufferTexture2D', 'framebufferTextureLayer', 'framebufferRenderbuffer']) {
    const original = gl[method];
    if (typeof original !== 'function') continue;
    gl[method] = function (target, attachment, ...args) {
      const state = contextState(this), framebuffer = target === this.READ_FRAMEBUFFER ? state.read : state.draw;
      if (framebuffer && attachment === this.COLOR_ATTACHMENT0) {
        const object = method === 'framebufferTextureLayer' ? args[0] : args[1];
        if (state.colors.get(framebuffer) !== object) {
          state.colors.set(framebuffer, object); resolvedDrawTargets.delete(framebuffer); frameObservations.delete(framebuffer);
        }
      }
      return original.call(this, target, attachment, ...args);
    };
  }
  if (typeof gl.blitFramebuffer === 'function') {
    const blitFramebuffer = gl.blitFramebuffer;
    gl.blitFramebuffer = function (...args) {
      const state = contextState(this);
      if (inXRFrame && this === xrContext && observationLayerValid && layerType === 'projection'
        && (args[8] & this.COLOR_BUFFER_BIT) !== 0 && state.read && state.draw && xrColorTexture && state.colors.get(state.draw) === xrColorTexture) {
        resolvedDrawTargets.set(state.read, xrColorTexture);
      }
      return blitFramebuffer.apply(this, args);
    };
  }
  if (typeof gl.getExtension === 'function') {
    const getExtension = gl.getExtension, observedExtensions = new WeakSet();
    gl.getExtension = function (name) {
      const extension = getExtension.call(this, name);
      if (name === 'WEBGL_multisampled_render_to_texture' && extension && !observedExtensions.has(extension)) {
        observedExtensions.add(extension);
        const context = this, attach = extension.framebufferTexture2DMultisampleEXT;
        extension.framebufferTexture2DMultisampleEXT = function (target, attachment, textureTarget, texture, ...rest) {
          const state = contextState(context), framebuffer = target === context.READ_FRAMEBUFFER ? state.read : state.draw;
          if (framebuffer && attachment === context.COLOR_ATTACHMENT0 && state.colors.get(framebuffer) !== texture) {
            state.colors.set(framebuffer, texture); resolvedDrawTargets.delete(framebuffer); frameObservations.delete(framebuffer);
          }
          return attach.call(this, target, attachment, textureTarget, texture, ...rest);
        };
      }
      return extension;
    };
  }
  gl.makeXRCompatible = async () => {};
  const viewport = gl.viewport;
  gl.viewport = function (x, ...rest) {
    contextState(this).viewX = x;
    return viewport.call(this, x, ...rest);
  };
  const locateUniform = gl.getUniformLocation;
  const setMatrix = gl.uniformMatrix4fv;
  const viewMatrices = new WeakSet();
  gl.getUniformLocation = function (program, name) {
    const location = locateUniform.call(this, program, name);
    if (name === 'viewMatrix' && location) viewMatrices.add(location);
    return location;
  };
  gl.uniformMatrix4fv = function (location, transpose, matrix, ...rest) {
    if (observeUI && inXRFrame && viewMatrices.has(location) && matrix.length === 16) {
      const pending = pendingObservation(this);
      if (pending) pending.poses[contextState(this).viewX] = {
        x: -(matrix[0] * matrix[12] + matrix[1] * matrix[13] + matrix[2] * matrix[14]),
        y: -(matrix[4] * matrix[12] + matrix[5] * matrix[13] + matrix[6] * matrix[14]),
        z: -(matrix[8] * matrix[12] + matrix[9] * matrix[13] + matrix[10] * matrix[14]),
        yaw: Math.atan2(matrix[2], matrix[0]),
        up: [matrix[1], matrix[5], matrix[9]],
      };
    }
    return setMatrix.call(this, location, transpose, matrix, ...rest);
  };
  const fillText = CanvasRenderingContext2D.prototype.fillText;
  CanvasRenderingContext2D.prototype.fillText = function (text, x, y, ...rest) {
    if (!observeUI) return fillText.call(this, text, x, y, ...rest);
    if (this.canvas.width === 960 && this.canvas.height === 680) {
      if (y === 58 && x === 34) fixture.menuTitle = text;
      if (text.startsWith('›  ')) fixture.selection = text.slice(3);
    }
    if (this.canvas.width === 960 && this.canvas.height === 104) fixture.hint = text;
    if (this.canvas.width === 1280 && this.canvas.height === 144) {
      fixture.hint = y === 43 ? text : `${fixture.hint ?? ''}${text}`;
    }
    return fillText.call(this, text, x, y, ...rest);
  };
  const framebufferWidth = eyeWidth * 2;
  const framebufferHeight = eyeHeight;
  const eyeViewport = ({ eye }) => ({ x: eye === 'left' ? 0 : eyeWidth, y: 0, width: eyeWidth, height: eyeHeight });
  const Binding = layerType === 'projection' ? class {
    constructor(_session, context) {
      this.context = context; this.session = _session;
      bindObservationContext(_session, context);
    }
    createProjectionLayer({ scaleFactor, colorFormat, depthFormat }) {
      const context = this.context;
      const texture = format => {
        const result = context.createTexture();
        context.bindTexture(context.TEXTURE_2D, result);
        context.texStorage2D(context.TEXTURE_2D, 1, format, framebufferWidth, framebufferHeight);
        context.bindTexture(context.TEXTURE_2D, null);
        return result;
      };
      this.colorTexture = texture(colorFormat);
      xrColorTexture = this.colorTexture; observationLayerValid = true;
      this.depthStencilTexture = texture(depthFormat);
      fixture.scaleFactor = scaleFactor;
      return { textureWidth: framebufferWidth, textureHeight: framebufferHeight, ignoreDepthValues: true, fixedFoveation: 1 };
    }
    getViewSubImage(_layer, view) {
      if (xrColorTexture !== this.colorTexture) {
        resetLayerObservation(); xrColorTexture = this.colorTexture; observationLayerValid = true;
      }
      return { colorTexture: this.colorTexture, depthStencilTexture: this.depthStencilTexture, viewport: eyeViewport(view) };
    }
  } : undefined;
  Object.defineProperty(window, 'XRWebGLBinding', { value: Binding, configurable: true });
  window.XRWebGLLayer = class {
    framebuffer = null;
    framebufferWidth = framebufferWidth;
    framebufferHeight = framebufferHeight;
    fixedFoveation = 1;
    constructor(_session, _context, options) {
      bindObservationContext(_session, _context); observationLayerValid = true;
      fixture.scaleFactor = options.framebufferScaleFactor;
    }
    getViewport(view) { return eyeViewport(view); }
  };

  const projectionMatrix = new Float32Array([
    1.3, 0, 0, 0, 0, 1.73, 0, 0, 0, 0, -1.001, -1, 0, 0, -.2, 0,
  ]);

  function rigidTransform(matrix) {
    // Preserve the supplied matrix. Standard components are derived from its
    // Float32 values so consumers see the same pose through either interface.
    const trace = matrix[0] + matrix[5] + matrix[10];
    let x, y, z, w;
    if (trace > 0) {
      const s = Math.sqrt(trace + 1) * 2;
      w = s / 4; x = (matrix[6] - matrix[9]) / s; y = (matrix[8] - matrix[2]) / s; z = (matrix[1] - matrix[4]) / s;
    } else if (matrix[0] > matrix[5] && matrix[0] > matrix[10]) {
      const s = Math.sqrt(1 + matrix[0] - matrix[5] - matrix[10]) * 2;
      w = (matrix[6] - matrix[9]) / s; x = s / 4; y = (matrix[4] + matrix[1]) / s; z = (matrix[8] + matrix[2]) / s;
    } else if (matrix[5] > matrix[10]) {
      const s = Math.sqrt(1 + matrix[5] - matrix[0] - matrix[10]) * 2;
      w = (matrix[8] - matrix[2]) / s; x = (matrix[4] + matrix[1]) / s; y = s / 4; z = (matrix[9] + matrix[6]) / s;
    } else {
      const s = Math.sqrt(1 + matrix[10] - matrix[0] - matrix[5]) * 2;
      w = (matrix[1] - matrix[4]) / s; x = (matrix[8] + matrix[2]) / s; y = (matrix[9] + matrix[6]) / s; z = s / 4;
    }
    const length = Math.hypot(x, y, z, w);
    return { matrix, position: { x: matrix[12], y: matrix[13], z: matrix[14], w: 1 },
      orientation: { x: x / length, y: y / length, z: z / length, w: w / length } };
  }

  function viewPose() {
    const { x, y, z, yaw, pitch, roll } = fixture.head;
    const center = new DOMMatrix().translate(x, y, z)
      .rotate(0, yaw * 180 / Math.PI, 0).rotate(pitch * 180 / Math.PI, 0, 0).rotate(0, 0, roll * 180 / Math.PI);
    const transform = rigidTransform(center.toFloat32Array());
    const views = ['left', 'right'].map((eye, index) => ({
      eye, projectionMatrix,
      transform: rigidTransform(center.translate(index === 0 ? -.032 : .032, 0, 0).toFloat32Array()),
    }));
    return { transform, views };
  }

  function controllerSpace(handedness) {
    const position = handedness === 'none' ? { x: 0, y: 1.65, z: 0 } : { x: handedness === 'left' ? -.24 : .24, y: 1.3, z: -.23 };
    const orientation = { x: 0, y: 0, z: 0, w: 1 };
    const transform = {
      position, orientation,
      get matrix() {
        const matrix = new DOMMatrix().translate(position.x, position.y, position.z);
        const { x, y, z, w } = orientation;
        const axisLength = Math.hypot(x, y, z);
        if (axisLength) matrix.rotateAxisAngleSelf(x, y, z, 2 * Math.atan2(axisLength, w) * 180 / Math.PI);
        return matrix.toFloat32Array();
      },
    };
    return { transform, emulatedPosition: false, tracked: true };
  }

  function controller(descriptor) {
    const { side: handedness, kind = 'controller', profile: sourceProfile = profile,
      grip = kind === 'controller', buttonCount = 7 } = typeof descriptor === 'string' ? { side: descriptor } : descriptor;
    if (!['left', 'right', 'none'].includes(handedness) || !['controller', 'hand', 'gaze'].includes(kind)
      || !Number.isSafeInteger(buttonCount) || buttonCount < 0) throw new TypeError('Invalid synthetic XR source');
    const source = {
      handedness, targetRayMode: kind === 'gaze' ? 'gaze' : 'tracked-pointer', profiles: [sourceProfile],
      gamepad: kind === 'controller' ? {
        mapping: 'xr-standard', axes: [0, 0, 0, 0],
        buttons: Array.from({ length: buttonCount }, () => ({ pressed: false, value: 0 })),
      } : undefined,
      gripSpace: grip ? controllerSpace(handedness) : undefined, targetRaySpace: controllerSpace(handedness),
    };
    if (kind === 'hand') source.hand = new Map(['wrist', 'index-finger-tip', 'thumb-tip'].map(jointName => {
      const joint = controllerSpace(handedness); joint.jointName = jointName;
      if (jointName !== 'wrist') { joint.transform.position.y += .1; joint.transform.position.x += jointName === 'thumb-tip' ? -.03 : .03; }
      return [jointName, joint];
    }));
    return source;
  }

  class Session extends EventTarget {
    ended = false;
    animationFrame;
    inputSources = sources.map(controller);
    visibilityState = 'visible';
    async requestReferenceSpace() {
      const reference = new EventTarget();
      (fixture.references ??= []).push(reference);
      return reference;
    }
    updateRenderState({ baseLayer, layers }) {
      fixture.layer = baseLayer ?? layers?.[0] ?? fixture.layer;
    }
    makeFrame() {
      return { session: this, getViewerPose: () => fixture.head.tracked ? viewPose() : null,
        getPose: space => space?.tracked === false ? null : space ?? null,
        getJointPose: space => !space || space.tracked === false ? null : { transform: space.transform, radius: .008 } };
    }
    dispatchInput(type, inputSource) {
      observeInput(inputSource, type);
      const frame = this.makeFrame();
      if (type.startsWith('squeeze')) {
        frame.getViewerPose = () => { throw new DOMException('', 'InvalidStateError'); };
      }
      this.dispatchEvent(Object.assign(new Event(type), { inputSource, frame }));
    }
    requestAnimationFrame(callback) {
      return raf(time => {
        if (this.ended || fixture.session !== this) return;
        frameObservations.clear();
        presenting = inXRFrame = true;
        try {
          const frame = reuseAnimationFrame ? (this.animationFrame ??= this.makeFrame()) : this.makeFrame();
          callback(time, frame);
          commitFrameObservations();
          ++fixture.frames;
          captureFrameEnd();
        } finally {
          inXRFrame = false; frameObservations.clear();
        }
      });
    }
    cancelAnimationFrame(id) { cancelRaf(id); }
    async end() {
      if (this.ended) return;
      this.ended = true;
      if (observationSession === this) {
        resetLayerObservation();
        if (stereoCapture) { stereoCapture.reject(new Error('XR session ended before capture')); stereoCapture = undefined; }
      }
      ++fixture.ends;
      if (fixture.session === this) presenting = false;
      this.dispatchEvent(new Event('end'));
    }
  }

  fixture.mutate = async change => {
    const { session } = fixture;
    const source = session?.inputSources.find(({ handedness }) => handedness === change.side);
    if (change.axes) source.gamepad.axes.splice(2, 2, ...change.axes);
    if (change.button !== undefined) source.gamepad.buttons[change.button] = {
      pressed: change.pressed, value: Number(change.pressed),
    };
    if (change.button !== undefined) observeInput(source, 'button', { button: change.button, pressed: Boolean(change.pressed) });
    if (change.axes) observeInput(source, 'axes');
    for (const name of ['gripSpace', 'targetRaySpace']) {
      const pose = change[name];
      if (!pose) continue;
      const space = source[name];
      if (!space) throw new Error('Synthetic source does not have the requested pose space');
      if (pose.tracked !== undefined) space.tracked = pose.tracked;
      if (pose.emulatedPosition !== undefined) space.emulatedPosition = pose.emulatedPosition;
      Object.assign(space.transform.position, pose.position);
      Object.assign(space.transform.orientation, pose.orientation);
      observeInput(source, 'pose', { space: name });
    }
    if (change.skipRendering !== undefined) source.skipRendering = change.skipRendering;
    if (change.select) {
      const selection = typeof change.select === 'object' ? change.select : { phase: 'click' };
      const selectedSource = session.inputSources.find(input => input.handedness === (selection.side ?? change.side ?? 'right'));
      if (selectedSource) {
        if (selection.phase === 'click' || selection.phase === 'start') session.dispatchInput('selectstart', selectedSource);
        if (selection.phase === 'click' || selection.phase === 'commit') session.dispatchInput('select', selectedSource);
        if (selection.phase === 'click' || selection.phase === 'end' || selection.phase === 'cancel') session.dispatchInput('selectend', selectedSource);
      }
    }
    if (change.remove || change.add) {
      const removed = session.inputSources.filter(input => change.remove?.includes(input.handedness));
      session.inputSources = session.inputSources.filter(input => !removed.includes(input));
      const added = (change.add ?? []).filter(value => !session.inputSources.some(input => input.handedness === (typeof value === 'string' ? value : value.side)))
        .map(controller);
      session.inputSources.push(...added);
      session.dispatchEvent(Object.assign(new Event('inputsourceschange'), { removed, added }));
    }
    if (change.resetReference) {
      for (const reference of fixture.references ?? []) reference.dispatchEvent(new Event('reset'));
    }
    if (change.squeeze !== undefined) {
      source.gamepad.buttons[1] = { pressed: change.squeeze, value: Number(change.squeeze) };
      if (!change.squeeze) session.dispatchInput('squeeze', source);
      session.dispatchInput(change.squeeze ? 'squeezestart' : 'squeezeend', source);
    }
    if (change.head) Object.assign(fixture.head, change.head);
    if (change.visibility) {
      session.visibilityState = change.visibility;
      session.dispatchEvent(new Event('visibilitychange'));
    }
    const before = fixture.frames;
    if (!change.select) {
      while (fixture.frames < before + (change.frames ?? 2)) await new Promise(raf);
    }
  };

  fixture.aimAtTarget = ({ id, side = 'right', fraction = .5, fractionY = .5 }) => {
    const ui = fixture.ui;
    const source = fixture.session?.inputSources.find(input => input.handedness === side);
    if (!ui || !source) throw new Error('XR UI is not ready');
    const target = id === 'ui.open' ? null : ui.targets.find(item => item.id === id);
    if (id !== 'ui.open' && !target) throw new Error('XR target is not in the current viewport');
    const matrix = id === 'ui.open' ? ui.launcher.matrix : ui.panel.matrix;
    const width = id === 'ui.open' ? ui.launcher.width : ui.panel.width;
    const height = id === 'ui.open' ? ui.launcher.height : ui.panel.height;
    const local = target ? [(target.rect.x + target.rect.width * fraction) / 1280 * width - width / 2,
      height / 2 - (target.rect.y + target.rect.height * fractionY) / 960 * height, 0] : [0, 0, 0];
    const world = [0, 1, 2].map(row => matrix[row] * local[0] + matrix[row + 4] * local[1] + matrix[row + 8] * local[2] + matrix[row + 12]);
    const eyes = Object.values(fixture.eyePoses);
    if (eyes.length < 2) throw new Error('Stereo pose is not ready');
    const centre = [0, 1, 2].map((_, axis) => eyes.reduce((sum, eye) => sum + eye[['x', 'y', 'z'][axis]], 0) / eyes.length);
    const yaw = eyes[0].yaw - fixture.head.yaw;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const head = fixture.head;
    const origin = [centre[0] - (c * head.x + s * head.z), centre[1] - head.y, centre[2] - (-s * head.x + c * head.z)];
    const d = world.map((value, axis) => value - origin[axis]);
    const trackingTarget = [c * d[0] - s * d[2], d[1], s * d[0] + c * d[2]];
    const position = { x: side === 'left' ? -.22 : .22, y: 1.35, z: -.12 };
    const direction = trackingTarget.map((value, axis) => value - position[['x', 'y', 'z'][axis]]);
    const length = Math.hypot(...direction); const normal = direction.map(value => value / length);
    // Quaternion rotating local -Z onto the target ray.
    const qw = 1 - normal[2], qx = normal[1], qy = -normal[0];
    const qLength = Math.hypot(qx, qy, qw);
    const orientation = qLength > 1e-6 ? { x: qx / qLength, y: qy / qLength, z: 0, w: qw / qLength } : { x: 0, y: 1, z: 0, w: 0 };
    Object.assign(source.targetRaySpace.transform.position, position);
    Object.assign(source.targetRaySpace.transform.orientation, orientation);
  };

  const xr = new EventTarget();
  xr.isSessionSupported = async () => {
    ++fixture.checks;
    return fixture.supported;
  };
  xr.requestSession = async (mode, features) => {
    ++fixture.requests;
    fixture.features = { mode, ...features };
    fixture.activations.push(navigator.userActivation.isActive);
    if (fixture.denyNext) {
      fixture.denyNext = false;
      throw new DOMException('', 'NotAllowedError');
    }
    return fixture.session = new Session();
  };
  Object.defineProperty(navigator, 'xr', { value: xr });
}
