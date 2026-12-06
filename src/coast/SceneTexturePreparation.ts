import { ByteType, FloatType, HalfFloatType, IntType, RedFormat, RedIntegerFormat, RGFormat, RGIntegerFormat,
  RGBAFormat, RGBAIntegerFormat, RGBIntegerFormat, ShortType, UnsignedByteType, UnsignedIntType,
  UnsignedInt5999Type, UnsignedShortType, UnsignedShort4444Type, UnsignedShort5551Type,
  type Texture, type WebGLRenderer } from 'three';

type State = 'pending' | 'ready' | 'partial' | 'failed' | 'cancelled' | 'disposed';
type Failure = 'context-lost' | 'upload-or-state' | undefined;
export interface SceneTexturePreparationOptions { readonly signal?: AbortSignal; readonly byteBudget?: number; }
type Flags = Texture & { isVideoTexture?: boolean; isExternalTexture?: boolean; isXRTexture?: boolean;
  isCubeTexture?: boolean; isDataArrayTexture?: boolean; isData3DTexture?: boolean; isCompressedTexture?: boolean;
  isCompressedArrayTexture?: boolean; isCanvasTexture?: boolean; isDepthTexture?: boolean; isFramebufferTexture?: boolean;
  isDataTexture?: boolean };
type ImageData = { width: number; height: number; data?: ArrayBufferView };
type Entry = { texture: Texture; source: Texture['source']; version: number; sourceVersion: number; image: unknown; bytes: number };
type UploadState = WebGLRenderer['state'] & { pixelStorei(name: number, value: number | boolean): void };
const DEFAULT_BYTE_BUDGET = 256 * 1024 * 1024;

function supported(texture: Flags): boolean {
  return !texture.isVideoTexture && !texture.isRenderTargetTexture && !texture.isExternalTexture && !texture.isXRTexture
    && !texture.isCubeTexture && !texture.isDataArrayTexture && !texture.isData3DTexture && !texture.isCompressedTexture
    && !texture.isCompressedArrayTexture && !texture.isCanvasTexture && !texture.isDepthTexture && !texture.isFramebufferTexture
    && texture.onUpdate === null && texture.userData.dynamic !== true;
}
function dimensions(image: ImageData): boolean {
  return Number.isSafeInteger(image?.width) && image.width > 0 && Number.isSafeInteger(image?.height) && image.height > 0;
}
function ready(texture: Flags): boolean {
  if (texture.source.dataReady === false || texture.version <= 0) return false;
  const image = texture.image as ImageData;
  if (!dimensions(image)) return false;
  if (texture.isDataTexture) return ArrayBuffer.isView(image.data) && image.data.byteLength > 0
    && texture.mipmaps.every(mip => dimensions(mip as ImageData)
      && ArrayBuffer.isView((mip as ImageData).data) && (mip as ImageData).data!.byteLength > 0);
  if (typeof HTMLImageElement !== 'undefined' && image instanceof HTMLImageElement) return image.complete && image.naturalWidth > 0;
  return typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap;
}
function estimatedBytes(texture: Texture): number | undefined {
  const channels = texture.format === RedFormat || texture.format === RedIntegerFormat ? 1
    : texture.format === RGFormat || texture.format === RGIntegerFormat ? 2
    : texture.format === RGBIntegerFormat ? 3 : texture.format === RGBAFormat || texture.format === RGBAIntegerFormat ? 4 : undefined;
  const component = texture.type === UnsignedByteType || texture.type === ByteType ? 1
    : texture.type === UnsignedShortType || texture.type === ShortType || texture.type === HalfFloatType ? 2
    : texture.type === UnsignedIntType || texture.type === IntType || texture.type === FloatType ? 4 : undefined;
  const packed = texture.type === UnsignedShort4444Type || texture.type === UnsignedShort5551Type ? 2
    : texture.type === UnsignedInt5999Type ? 4 : undefined;
  if (channels === undefined || component === undefined && packed === undefined) return undefined;
  const pixelBytes = packed ?? channels * component!;
  const image = texture.image as ImageData;
  let pixels = 0;
  if (texture.mipmaps.length > 0) {
    for (const mip of texture.mipmaps) pixels += (mip as ImageData).width * (mip as ImageData).height;
  } else {
    let width = image.width, height = image.height;
    while (true) {
      pixels += width * height;
      if (!texture.generateMipmaps || width === 1 && height === 1) break;
      width = Math.max(1, Math.floor(width / 2)); height = Math.max(1, Math.floor(height / 2));
    }
  }
  const bytes = pixels * pixelBytes;
  return Number.isSafeInteger(bytes) ? bytes : undefined;
}
function current(entry: Entry): boolean {
  return entry.texture.source === entry.source && entry.texture.version === entry.version
    && entry.source.version === entry.sourceVersion && entry.texture.image === entry.image;
}

/** Upload only caller-selected static 2D texture references. No render, clone, timer or ownership transfer.
 * advance runs after the old main/mirror callback and attempts at most one indivisible initTexture.
 * The byte cap estimates selected allocations including mip/type, not actual driver VRAM usage.
 * Unready/unsupported data and changed generations settle partial without waiting for image events.
 */
export class SceneTexturePreparation {
  private readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
  private readonly byteBudget: number;
  private preparationState: State = 'pending';
  private failureCode: Failure;
  private entries: Entry[] = [];
  private queue: Entry[] = [];
  private readonly invalid = new Set<Entry>();
  private readonly waiters = new Set<(state: State) => void>();
  private readonly counts = { candidates: 0, unique: 0, excluded: 0, deferred: 0, budgetSkipped: 0, prepared: 0, estimatedBytes: 0 };
  private readonly elapsed = { uploadMaxMs: 0, uploadTotalMs: 0, attempts: 0 };
  private readonly abort = (): void => { this.retire('cancelled'); };
  private readonly lost = (): void => { this.failureCode = 'context-lost'; this.retire('failed'); };

  constructor(private readonly renderer: WebGLRenderer, candidates: readonly Texture[],
    private readonly options: SceneTexturePreparationOptions = {}) {
    this.gl = renderer.getContext();
    this.byteBudget = Number.isFinite(options.byteBudget) ? Math.max(0, options.byteBudget!) : DEFAULT_BYTE_BUDGET;
    this.counts.candidates = candidates.length;
    const unique = new Set(candidates); this.counts.unique = unique.size;
    for (const texture of unique) {
      if (!supported(texture as Flags)) { this.counts.excluded++; continue; }
      if (!ready(texture as Flags)) { this.counts.deferred++; continue; }
      const bytes = estimatedBytes(texture);
      if (bytes === undefined) { this.counts.deferred++; continue; }
      if (this.counts.estimatedBytes + bytes > this.byteBudget) { this.counts.deferred++; this.counts.budgetSkipped++; continue; }
      this.counts.estimatedBytes += bytes;
      this.entries.push({ texture, source: texture.source, version: texture.version,
        sourceVersion: texture.source.version, image: texture.image, bytes });
    }
    this.queue = [...this.entries];
    options.signal?.addEventListener('abort', this.abort, { once: true });
    renderer.xr.addEventListener('sessionend', this.abort);
    renderer.domElement.addEventListener('webglcontextlost', this.lost);
    if (options.signal?.aborted) this.abort();
    else if (this.gl.isContextLost()) this.lost();
    else if (!this.queue.length) this.complete();
  }

  get state(): State { this.refreshVersions(); return this.preparationState; }
  get pending(): boolean { return this.state === 'pending'; }
  get failure(): Failure { return this.failureCode; }
  get coverage() {
    this.refreshVersions();
    return { ...this.counts, invalidated: this.invalid.size, byteBudget: this.byteBudget,
      completeStatic2D: this.preparationState === 'ready', actualVRAMMeasured: false,
      dynamic: false, renderTarget: false, cubeArray3DCompressed: false, canvas: false } as const;
  }
  get timings() { return { ...this.elapsed }; }
  whenSettled(): Promise<State> {
    return this.pending ? new Promise(resolve => this.waiters.add(resolve)) : Promise.resolve(this.state);
  }

  advance(): void {
    if (!this.pending) return;
    if (this.gl.isContextLost()) { this.lost(); return; }
    const entry = this.queue.shift();
    if (!entry) { this.complete(); return; }
    if (!current(entry)) {
      this.invalid.add(entry);
      if (!this.queue.length) this.complete();
      return;
    }
    try {
      this.upload(entry.texture);
      if (this.gl.isContextLost()) { this.lost(); return; }
      if (this.preparationState !== 'pending') return;
      if (!current(entry)) this.invalid.add(entry);
      else this.counts.prepared++;
      if (!this.queue.length) this.complete();
    } catch {
      this.failureCode = this.gl.isContextLost() ? 'context-lost' : 'upload-or-state';
      this.retire('failed');
    }
  }

  dispose(): void {
    if (this.preparationState === 'disposed') return;
    this.options.signal?.removeEventListener('abort', this.abort);
    this.renderer.xr.removeEventListener('sessionend', this.abort);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.lost);
    this.retire('disposed');
  }

  private upload(texture: Texture): void {
    const gl = this.gl, state = this.renderer.state as UploadState;
    const active = gl.getParameter(gl.ACTIVE_TEXTURE) as number;
    const parameters: number[] = [gl.UNPACK_FLIP_Y_WEBGL, gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.UNPACK_ALIGNMENT];
    if ('UNPACK_ROW_LENGTH' in gl) {
      const webgl2 = gl as WebGL2RenderingContext;
      parameters.push(webgl2.UNPACK_ROW_LENGTH, webgl2.UNPACK_IMAGE_HEIGHT, webgl2.UNPACK_SKIP_PIXELS, webgl2.UNPACK_SKIP_ROWS, webgl2.UNPACK_SKIP_IMAGES);
    }
    const unpack = parameters.map(parameter => [parameter, gl.getParameter(parameter)] as const);
    let binding: WebGLTexture | null = null, captured = false;
    try {
      state.activeTexture(gl.TEXTURE0);
      binding = gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null; captured = true;
      // r184 full-image uploads assume contiguous source rows; inherited copy/PBO strides must not affect pixels.
      for (const parameter of parameters.slice(4)) state.pixelStorei(parameter, 0);
      const before = performance.now(); this.elapsed.attempts++;
      try { this.renderer.initTexture(texture); }
      finally {
        const duration = performance.now() - before;
        this.elapsed.uploadMaxMs = Math.max(this.elapsed.uploadMaxMs, duration); this.elapsed.uploadTotalMs += duration;
      }
    } finally {
      // A lost context has no restorable bindings. Never touch deleted handles or invalidate renderer caches.
      if (!gl.isContextLost()) {
        if (captured) {
          state.bindTexture(gl.TEXTURE_2D, binding as WebGLTexture, gl.TEXTURE0);
          if (binding === null) state.unbindTexture();
        }
        for (const [parameter, value] of unpack) state.pixelStorei(parameter, value as number | boolean);
        state.activeTexture(active);
      }
    }
  }
  private refreshVersions(): void {
    if (this.preparationState !== 'pending' && this.preparationState !== 'ready' && this.preparationState !== 'partial') return;
    for (const entry of this.entries) if (!current(entry)) this.invalid.add(entry);
    if (this.preparationState === 'ready' && this.invalid.size) this.setState('partial');
  }
  private complete(): void { this.setState(this.counts.deferred || this.invalid.size ? 'partial' : 'ready'); }
  private retire(state: State): void { this.queue = []; this.entries = []; this.invalid.clear(); this.setState(state); }
  private setState(state: State): void {
    this.preparationState = state;
    if (state !== 'pending') { for (const resolve of this.waiters) resolve(state); this.waiters.clear(); }
  }
}
