import type { WebGLRenderer } from 'three';

type Rectangle = readonly [x: number, y: number, width: number, height: number];
// RGBA8 storage includes padding up to the eye's viewport origin, at most 64 MiB.
const MAX_MIRROR_PIXELS = 16_777_216;

/** Fit in CSS pixels, then convert to drawing pixels: XR can resize the buffer without resizing its CSS box. */
export function fitImmersiveMirror(eyeWidth: number, eyeHeight: number, bufferWidth: number, bufferHeight: number,
  displayWidth: number, displayHeight: number): Rectangle | null {
  if (![eyeWidth, eyeHeight, bufferWidth, bufferHeight, displayWidth, displayHeight]
    .every(value => Number.isFinite(value) && value > 0)) return null;
  const scale = Math.min(displayWidth / eyeWidth, displayHeight / eyeHeight);
  const width = Math.max(1, Math.round(eyeWidth * scale / displayWidth * bufferWidth));
  const height = Math.max(1, Math.round(eyeHeight * scale / displayHeight * bufferHeight));
  return [Math.floor((bufferWidth - width) / 2), Math.floor((bufferHeight - height) / 2), width, height];
}

interface MirrorResources {
  readonly program: WebGLProgram;
  readonly eyeRectangle: WebGLUniformLocation | null;
  readonly displayRectangle: WebGLUniformLocation | null;
  readonly vertexArray: WebGLVertexArrayObject;
  readonly image: WebGLTexture;
  readonly imageFramebuffer: WebGLFramebuffer;
  readonly sourceFramebuffer: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;
}

const vertexShader = `#version 300 es
  void main() {
    vec2 corner = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    gl_Position = vec4(corner, 0.0, 1.0);
  }`;
const fragmentShader = `#version 300 es
  precision highp float;
  uniform sampler2D eyeImage;
  uniform highp ivec4 eyeRectangle;
  uniform highp ivec4 displayRectangle;
  out vec4 encodedColor;
  void main() {
    // Samples across a clipped triangle's internal edge must choose the same
    // texel, even when the destination pixel lies exactly on a texel boundary.
    vec2 center = floor(gl_FragCoord.xy) - vec2(displayRectangle.xy) + 0.5;
    vec2 source = center * vec2(eyeRectangle.zw) / vec2(displayRectangle.zw);
    highp ivec2 pixel = clamp(ivec2(source), ivec2(0), eyeRectangle.zw - 1);
    encodedColor = texelFetch(eyeImage, eyeRectangle.xy + pixel, 0);
  }`;

/** Copies completed application eye pixels, before the XR compositor's reprojection/lens processing.
 * Call only after the main render, synchronously inside that session's XR animation callback.
 * Raw GL changes are completely restored so Three's state cache and public renderer state stay valid.
 */
export class ImmersiveMirror {
  private readonly gl: WebGL2RenderingContext;
  private resources: MirrorResources | null = null;
  private session: XRSession | null = null;
  private unavailable = false;
  private disposed = false;

  constructor(private readonly renderer: WebGLRenderer) {
    // Three r184 creates only WebGL2 contexts; its published type retains the older union.
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    renderer.domElement.addEventListener('webglcontextlost', this.reset);
    renderer.domElement.addEventListener('webglcontextrestored', this.reset);
    renderer.xr.addEventListener('sessionend', this.reset);
  }

  get state(): 'idle' | 'active' | 'unavailable' {
    return this.unavailable ? 'unavailable' : this.resources ? 'active' : 'idle';
  }

  copy(frame: XRFrame): boolean {
    const { renderer, gl } = this;
    if (this.disposed || !renderer.xr.enabled || !renderer.xr.isPresenting || gl.isContextLost()
      || frame.session !== renderer.xr.getSession()) return false;
    if (this.session !== frame.session) { this.reset(); this.session = frame.session; }
    if (this.unavailable) return false;
    try { return this.copyFrame(frame); }
    catch { this.fail(); return false; }
  }

  private copyFrame(frame: XRFrame): boolean {
    const { renderer, gl } = this;
    const reference = renderer.xr.getReferenceSpace();
    if (!reference) return false;
    // Resolve the left view from this frame; never retain runtime-owned view textures across callbacks.
    const left = frame.getViewerPose(reference)?.views.find(view => view.eye === 'left');
    if (!left) return false;
    const layer = renderer.xr.getBaseLayer();
    const subImage = 'framebuffer' in layer ? null : renderer.xr.getBinding().getViewSubImage(layer, left);
    const viewport = 'framebuffer' in layer ? layer.getViewport(left) : subImage?.viewport;
    if (!viewport) return false;
    const { x, y, width, height } = viewport;
    const canvas = renderer.domElement;
    const destination = fitImmersiveMirror(width, height, gl.drawingBufferWidth, gl.drawingBufferHeight,
      canvas.clientWidth, canvas.clientHeight);
    if (!destination) return false;
    const storageWidth = x + width, storageHeight = y + height;
    if (![x, y, width, height].every(Number.isSafeInteger) || x < 0 || y < 0
      || ![storageWidth, storageHeight].every(Number.isSafeInteger)
      || storageWidth * storageHeight > MAX_MIRROR_PIXELS || (!('framebuffer' in layer) && layer.textureArrayLength > 1)) {
      this.fail(); return false;
    }

    const readFramebuffer = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const drawFramebuffer = gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const viewportBefore = gl.getParameter(gl.VIEWPORT) as Int32Array;
    const program = gl.getParameter(gl.CURRENT_PROGRAM) as WebGLProgram | null;
    const vertexArray = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    const activeTexture = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const colorMask = gl.getParameter(gl.COLOR_WRITEMASK) as boolean[];
    const clearColor = gl.getParameter(gl.COLOR_CLEAR_VALUE) as Float32Array;
    const capabilities = [gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE,
      gl.RASTERIZER_DISCARD, gl.DITHER, gl.SAMPLE_ALPHA_TO_COVERAGE, gl.SAMPLE_COVERAGE];
    const enabled = capabilities.map(capability => gl.isEnabled(capability));
    gl.activeTexture(gl.TEXTURE0);
    const texture = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null;
    const sampler = gl.getParameter(gl.SAMPLER_BINDING) as WebGLSampler | null;
    let source: WebGLFramebuffer | null = null;
    let sourceReadBuffer: number | undefined;
    let defaultDrawBuffer: number | undefined;
    try {
      this.ensureResources(storageWidth, storageHeight);
      const resources = this.resources!;
      if ('framebuffer' in layer) {
        source = layer.framebuffer;
        if (source !== null && !gl.isFramebuffer(source)) throw new Error('Mirror source framebuffer is invalid');
      }
      else {
        // Three r184 has already resolved its MSAA target. Its bound DRAW FBO may now be invalidated;
        // use the public, current-frame projection texture instead of private renderer properties.
        source = resources.sourceFramebuffer;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, subImage!.colorTexture, 0);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source);
      // Legal inside XR RAF, including opaque base FBOs. Completeness checks do not inspect attachments
      // or consume GL errors from the main render. A failed source must not display a stale image as success.
      if (gl.checkFramebufferStatus(gl.READ_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Mirror source framebuffer is incomplete');
      sourceReadBuffer = gl.getParameter(gl.READ_BUFFER) as number;
      gl.readBuffer(source === null ? gl.BACK : gl.COLOR_ATTACHMENT0);
      for (const capability of capabilities) gl.disable(capability);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resources.imageFramebuffer);
      // GLES 3.0.6 §4.3.3 also requires identical coordinate bounds for an MSAA resolve.
      // Keep the origin padding and crop in the shader instead of translating during the blit.
      gl.blitFramebuffer(x, y, storageWidth, storageHeight, x, y, storageWidth, storageHeight, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
      defaultDrawBuffer = gl.getParameter(gl.DRAW_BUFFER0) as number;
      gl.drawBuffers([gl.BACK]);
      gl.colorMask(true, true, true, true);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.viewport(...destination);
      gl.useProgram(resources.program);
      gl.uniform4i(resources.eyeRectangle, x, y, width, height);
      gl.uniform4i(resources.displayRectangle, ...destination);
      gl.bindVertexArray(resources.vertexArray);
      gl.bindTexture(gl.TEXTURE_2D, resources.image);
      gl.bindSampler(0, null);
      // RGBA8 stores the already encoded values; this shader has no transfer/tone-mapping operations.
      // A draw, rather than a second blit, also supports an antialiased default framebuffer.
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return true;
    } catch {
      // Only this optional copy is isolated. Main world rendering runs outside this boundary.
      this.fail();
      return false;
    } finally {
      if (defaultDrawBuffer !== undefined) { gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null); gl.drawBuffers([defaultDrawBuffer]); }
      if (sourceReadBuffer !== undefined) { gl.bindFramebuffer(gl.READ_FRAMEBUFFER, source); gl.readBuffer(sourceReadBuffer); }
      if (subImage && this.resources) {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.resources.sourceFramebuffer);
        gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, null, 0);
      }
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, readFramebuffer);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, drawFramebuffer);
      gl.viewport(viewportBefore[0], viewportBefore[1], viewportBefore[2], viewportBefore[3]);
      gl.useProgram(program);
      gl.bindVertexArray(vertexArray);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.bindSampler(0, sampler);
      gl.activeTexture(activeTexture);
      gl.colorMask(colorMask[0], colorMask[1], colorMask[2], colorMask[3]);
      gl.clearColor(clearColor[0], clearColor[1], clearColor[2], clearColor[3]);
      capabilities.forEach((capability, index) => enabled[index] ? gl.enable(capability) : gl.disable(capability));
    }
  }

  private ensureResources(width: number, height: number): void {
    if (this.resources?.width === width && this.resources.height === height) return;
    this.release();
    const gl = this.gl;
    const maximum = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    if (width > maximum || height > maximum) throw new Error('Mirror image exceeds device limits');
    const program = gl.createProgram(), vertexArray = gl.createVertexArray(), image = gl.createTexture();
    const imageFramebuffer = gl.createFramebuffer(), sourceFramebuffer = gl.createFramebuffer();
    const shaders: WebGLShader[] = [];
    try {
      if (!program || !vertexArray || !image || !imageFramebuffer || !sourceFramebuffer) throw new Error('Mirror allocation failed');
      for (const [type, source] of [[gl.VERTEX_SHADER, vertexShader], [gl.FRAGMENT_SHADER, fragmentShader]] as const) {
        const shader = gl.createShader(type);
        if (!shader) throw new Error('Mirror shader allocation failed');
        shaders.push(shader); gl.shaderSource(shader, source); gl.compileShader(shader);
        if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error('Mirror shader compilation failed');
        gl.attachShader(program, shader);
      }
      gl.linkProgram(program);
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('Mirror program linking failed');
      gl.useProgram(program); gl.uniform1i(gl.getUniformLocation(program, 'eyeImage'), 0);
      gl.bindTexture(gl.TEXTURE_2D, image);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, imageFramebuffer);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, image, 0);
      if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('Mirror framebuffer unavailable');
      this.resources = { program, eyeRectangle: gl.getUniformLocation(program, 'eyeRectangle'), vertexArray,
        displayRectangle: gl.getUniformLocation(program, 'displayRectangle'),
        image, imageFramebuffer, sourceFramebuffer, width, height };
    } catch (error) {
      gl.deleteProgram(program); gl.deleteVertexArray(vertexArray); gl.deleteTexture(image);
      gl.deleteFramebuffer(imageFramebuffer); gl.deleteFramebuffer(sourceFramebuffer);
      throw error;
    } finally {
      for (const shader of shaders) gl.deleteShader(shader);
    }
  }

  private fail(): void {
    this.unavailable = true;
    console.warn('PC VR mirror is unavailable for this session; VR rendering continues.');
  }

  private release(): void {
    const resources = this.resources;
    this.resources = null;
    if (!resources) return;
    const gl = this.gl;
    gl.deleteProgram(resources.program); gl.deleteVertexArray(resources.vertexArray); gl.deleteTexture(resources.image);
    gl.deleteFramebuffer(resources.imageFramebuffer); gl.deleteFramebuffer(resources.sourceFramebuffer);
  }

  private readonly reset = (): void => {
    this.release(); this.session = null; this.unavailable = false;
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.reset();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.reset);
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.reset);
    this.renderer.xr.removeEventListener('sessionend', this.reset);
  }
}
