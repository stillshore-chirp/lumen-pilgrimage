import { DataTexture, EventDispatcher, Texture, UnsignedByteType } from 'three';

export class StaticImage {
  constructor(width = 4, height = 4) { Object.assign(this, { width, height, naturalWidth: width, complete: true }); }
}
export class StaticBitmap {
  constructor(width = 4, height = 4) { Object.assign(this, { width, height }); }
}
export function dataTexture(width = 2, height = 2, type = UnsignedByteType, ArrayType = Uint8Array) {
  const texture = new DataTexture(new ArrayType(width * height * 4), width, height, undefined, type);
  texture.needsUpdate = true; return texture;
}
export function imageTexture(width = 4, height = 4) {
  const texture = new Texture(new StaticImage(width, height)); texture.needsUpdate = true; return texture;
}

/** State/cache-faithful calls, not real WebGL or timing evidence. */
export function texturePreparationFixture(t) {
  const previousImage = Object.getOwnPropertyDescriptor(globalThis, 'HTMLImageElement');
  const previousBitmap = Object.getOwnPropertyDescriptor(globalThis, 'ImageBitmap');
  Object.defineProperty(globalThis, 'HTMLImageElement', { configurable: true, value: StaticImage });
  Object.defineProperty(globalThis, 'ImageBitmap', { configurable: true, value: StaticBitmap });
  t.after(() => {
    if (previousImage) Object.defineProperty(globalThis, 'HTMLImageElement', previousImage); else delete globalThis.HTMLImageElement;
    if (previousBitmap) Object.defineProperty(globalThis, 'ImageBitmap', previousBitmap); else delete globalThis.ImageBitmap;
  });
  const probe = { now: 0, calls: [], entryUnpack: [], lost: false, uploadMs: 0, throws: false, hook: null, restoredCallsAfterLoss: 0 };
  t.mock.method(performance, 'now', () => probe.now);
  const gl = { TEXTURE0: 33984, TEXTURE_2D: 3553, ACTIVE_TEXTURE: 34016, TEXTURE_BINDING_2D: 32873,
    UNPACK_FLIP_Y_WEBGL: 37440, UNPACK_PREMULTIPLY_ALPHA_WEBGL: 37441, UNPACK_COLORSPACE_CONVERSION_WEBGL: 37443,
    UNPACK_ALIGNMENT: 3317, UNPACK_ROW_LENGTH: 3314, UNPACK_IMAGE_HEIGHT: 32878,
    UNPACK_SKIP_PIXELS: 3316, UNPACK_SKIP_ROWS: 3315, UNPACK_SKIP_IMAGES: 32877,
    isContextLost: () => probe.lost,
    getParameter(parameter) {
      return parameter === this.ACTIVE_TEXTURE ? active : parameter === this.TEXTURE_BINDING_2D ? bindings.get(active) ?? null : unpack.get(parameter);
    } };
  let active = gl.TEXTURE0 + 3;
  const original = { fixture: 'original-slot-zero' }, fallback = { fixture: 'empty-texture' };
  const bindings = new Map([[gl.TEXTURE0, original], [active, { fixture: 'original-active-slot' }]]);
  const cached = new Map([[gl.TEXTURE0, original], [active, bindings.get(active)]]);
  const unpack = new Map([[gl.UNPACK_FLIP_Y_WEBGL, false], [gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true],
    [gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, 0], [gl.UNPACK_ALIGNMENT, 8], [gl.UNPACK_ROW_LENGTH, 7],
    [gl.UNPACK_IMAGE_HEIGHT, 9], [gl.UNPACK_SKIP_PIXELS, 2], [gl.UNPACK_SKIP_ROWS, 3], [gl.UNPACK_SKIP_IMAGES, 1]]);
  const cachedUnpack = new Map(unpack);
  const state = {
    activeTexture(slot) { if (probe.lost) probe.restoredCallsAfterLoss++; active = slot; },
    bindTexture(_target, texture, slot = active) {
      if (probe.lost) probe.restoredCallsAfterLoss++;
      if (cached.get(slot) !== texture) { active = slot; bindings.set(slot, texture || fallback); cached.set(slot, texture); }
    },
    unbindTexture() { bindings.set(active, null); cached.set(active, undefined); },
    pixelStorei(parameter, value) {
      if (probe.lost) probe.restoredCallsAfterLoss++;
      if (cachedUnpack.get(parameter) !== value) { unpack.set(parameter, value); cachedUnpack.set(parameter, value); }
    },
  };
  const renderer = { state, xr: new EventDispatcher(), domElement: new EventTarget(), getContext: () => gl,
    initTexture(texture) {
      probe.entryUnpack.push(new Map(unpack));
      probe.calls.push(texture); state.bindTexture(gl.TEXTURE_2D, { fixture: 'uploaded' }, gl.TEXTURE0);
      for (const [parameter, value] of unpack) state.pixelStorei(parameter, typeof value === 'boolean' ? !value : value + 1);
      probe.now += probe.uploadMs; probe.hook?.();
      if (probe.throws) throw new Error('SYNTHETIC_TEXTURE_UPLOAD_FAILURE');
      if (!probe.lost) state.unbindTexture();
    } };
  return { renderer, gl, probe,
    nullBinding() { active = gl.TEXTURE0; state.unbindTexture(); active = gl.TEXTURE0 + 3; },
    snapshot: () => ({ active, bindings: [...bindings], unpack: [...unpack] }),
    cacheConsistent: () => [...bindings].every(([slot, value]) => value === null ? cached.get(slot) === undefined : cached.get(slot) === value)
      && [...unpack].every(([parameter, value]) => cachedUnpack.get(parameter) === value) };
}
