import {
  DataArrayTexture,
  DirectionalLight,
  SpotLight,
  Scene,
  DataUtils,
  Data3DTexture,
  DepthTexture,
  FloatType,
  HalfFloatType,
  LinearFilter,
  MirroredRepeatWrapping,
  NearestFilter,
  RedFormat,
  RepeatWrapping,
  RGFormat,
  SRGBColorSpace,
  Texture,
  VideoTexture,
  type BufferAttribute,
  type BufferGeometry,
  type InterleavedBufferAttribute,
  type WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';

type Attribute = BufferAttribute | InterleavedBufferAttribute;
type Pixels = { width: number; height: number; depth?: number; data?: ArrayBufferView };
export interface ImageBinding {
  image: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
  version: number;
  id: number;
}
const address = (wrap: number) =>
  wrap === RepeatWrapping ? 'repeat' : wrap === MirroredRepeatWrapping ? 'mirror-repeat' : 'clamp-to-edge';

function formatOf(t: Texture): GPUTextureFormat {
  if (t instanceof DepthTexture) return 'depth32float';
  const channels = t.format === RedFormat ? 'r' : t.format === RGFormat ? 'rg' : 'rgba';
  if (t.type === HalfFloatType || t.type === FloatType) return (channels + '16float') as GPUTextureFormat;
  return (channels +
    '8unorm' +
    (t.colorSpace === SRGBColorSpace && !(t instanceof VideoTexture) ? '-srgb' : '')) as GPUTextureFormat;
}

export class Resources {
  lights = new WeakMap<Scene, Record<string, Texture[]>>();
  shadows(scene: Scene) {
    let lights = this.lights.get(scene);
    if (!lights) {
      lights = { directionalShadowMap: [], spotShadowMap: [] };
      this.lights.set(scene, lights);
      scene.traverseVisible((light) => {
        if (
          (light instanceof DirectionalLight || light instanceof SpotLight) &&
          light.castShadow &&
          light.shadow.map?.depthTexture
        )
          lights![light instanceof DirectionalLight ? 'directionalShadowMap' : 'spotShadowMap'].push(
            light.shadow.map.depthTexture,
          );
      });
    }
    return lights;
  }
  private morphs = new WeakMap<BufferGeometry, DataArrayTexture>();
  morph(geometry: BufferGeometry) {
    const prior = this.morphs.get(geometry);
    if (prior) return prior;
    const { position, normal } = geometry.morphAttributes;
    if (!position || !normal) throw Error('morph');
    const count = position[0].count,
      width = Math.min(4096, count * 2),
      height = Math.ceil((count * 2) / width);
    const data = new Float32Array(width * height * 4 * position.length);
    for (let i = 0; i < position.length; i++)
      for (let j = 0; j < count; j++) {
        const offset = i * width * height * 4 + j * 8;
        for (let k = 0; k < 3; k++) {
          data[offset + k] = position[i].getComponent(j, k);
          data[offset + k + 4] = normal[i].getComponent(j, k);
        }
      }
    const t = new DataArrayTexture(data, width, height, position.length);
    t.type = FloatType;
    this.morphs.set(geometry, t);
    const drop = () => {
      t.dispose();
      this.morphs.delete(geometry);
      geometry.removeEventListener('dispose', drop);
    };
    geometry.addEventListener('dispose', drop);
    return t;
  }
  readonly white = new Texture();
  private readonly transmissionCopies = new WeakMap<ImageBinding, ImageBinding>();
  private readonly images = new Map<Texture, ImageBinding>();
  private readonly buffers = new WeakMap<
    BufferGeometry,
    WeakMap<Attribute, { version: number; buffer: GPUBuffer }>
  >();
  private readonly geometries = new WeakMap<BufferGeometry, Set<GPUBuffer>>();
  private readonly mipmaps = new Map<GPUTextureFormat, GPURenderPipeline>();
  private serial = 0;
  private readonly smooth: GPUSampler;
  constructor(
    readonly device: GPUDevice,
    readonly renderer: WebGLRenderer,
  ) {
    this.smooth = device.createSampler({ minFilter: 'linear', magFilter: 'linear' });
  }
  private readonly drop = (event: { target: Texture }) => {
    const t = event.target;
    const binding = this.images.get(t);
    if (binding) {
      this.transmissionCopies.get(binding)?.image.destroy();
      binding.image.destroy();
    }
    this.images.delete(t);
    t.removeEventListener('dispose', this.drop);
  };
  dispose() {
    for (const t of this.images.keys()) this.drop({ target: t });
  }
  buffer(geometry: BufferGeometry, attribute: Attribute, index = false) {
    const version = 'data' in attribute ? attribute.data.version : attribute.version;
    let entries = this.buffers.get(geometry);
    if (!entries) {
      entries = new WeakMap();
      this.buffers.set(geometry, entries);
    }
    const existing = entries.get(attribute);
    if (existing?.version === version) return existing.buffer;
    let data: Float32Array | Uint16Array | Uint32Array;
    if (index) data = attribute.array instanceof Uint32Array ? attribute.array : new Uint16Array(attribute.array);
    else if (attribute.array instanceof Float32Array && !('data' in attribute)) data = attribute.array;
    else {
      data = new Float32Array(attribute.count * attribute.itemSize);
      for (let i = 0; i < attribute.count; i++)
        for (let j = 0; j < attribute.itemSize; j++) data[i * attribute.itemSize + j] = attribute.getComponent(i, j);
    }
    const size = Math.max(4, Math.ceil(data.byteLength / 4) * 4);
    const buffer =
      existing?.buffer ??
      this.device.createBuffer({
        size,
        usage: (index ? GPUBufferUsage.INDEX : GPUBufferUsage.VERTEX) | GPUBufferUsage.COPY_DST,
      });
    if (!existing) {
      let owned = this.geometries.get(geometry);
      if (!owned) {
        owned = new Set();
        this.geometries.set(geometry, owned);
        const cleanup = () => {
          for (const resource of owned!) resource.destroy();
          this.geometries.delete(geometry);
          this.buffers.delete(geometry);
          geometry.removeEventListener('dispose', cleanup);
        };
        geometry.addEventListener('dispose', cleanup);
      }
      owned.add(buffer);
    }
    if (size === data.byteLength) this.device.queue.writeBuffer(buffer, 0, data as GPUAllowSharedBufferSource);
    else {
      const padded = new Uint8Array(size);
      padded.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      this.device.queue.writeBuffer(buffer, 0, padded);
    }
    entries.set(attribute, { version, buffer });
    return buffer;
  }
  // The back of a transmissive mesh reads the resolved opaque layer while
  // contributing to the same target. WebGPU requires distinct subresources.
  copyOpaque(encoder: GPUCommandEncoder, texture: Texture): ImageBinding {
    const source = this.image(texture, true);
    const { width, height, format, mipLevelCount } = source.image;
    let copy = this.transmissionCopies.get(source);
    if (!copy) {
      const image = this.device.createTexture({
        size: [width, height], format, mipLevelCount,
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      copy = { ...source, image, view: image.createView(), id: ++this.serial };
      this.transmissionCopies.set(source, copy);
    }
    for (let mipLevel = 0; mipLevel < mipLevelCount; mipLevel++) {
      encoder.copyTextureToTexture(
        { texture: source.image, mipLevel }, { texture: copy.image, mipLevel },
        [Math.max(1, width >> mipLevel), Math.max(1, height >> mipLevel)],
      );
    }
    return copy;
  }

  image(t: Texture, attachment = false): ImageBinding {
    const old = this.images.get(t);
    if (old && old.version === t.version) return old;
    const pixels = t.image as Pixels | null;
    const video = pixels instanceof HTMLVideoElement ? pixels : null;
    const width = video?.videoWidth || pixels?.width || 1,
      height = video?.videoHeight || pixels?.height || 1,
      volume = t instanceof Data3DTexture;
    const format = formatOf(t);
    const levels =
      t.generateMipmaps && t.minFilter !== LinearFilter && t.minFilter !== NearestFilter
        ? Math.floor(Math.log2(Math.max(width, height))) + 1
        : 1;
    let item = old;
    if (item && (item.image.width !== width || item.image.height !== height || item.image.format !== format)) {
      this.drop({ target: t });
      item = undefined;
    }
    if (!item) {
      const image = this.device.createTexture({
        size: [width, height, pixels?.depth || 1],
        dimension: volume ? '3d' : '2d',
        format,
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.COPY_SRC |
          (volume ? 0 : GPUTextureUsage.RENDER_ATTACHMENT),
        mipLevelCount: levels,
      });
      const sampler = this.device.createSampler({
        addressModeU: address(t.wrapS),
        addressModeV: address(t.wrapT),
        addressModeW: volume ? address(t.wrapR) : 'clamp-to-edge',
        minFilter:
          (t instanceof DepthTexture && !t.compareFunction) || t.minFilter === NearestFilter ? 'nearest' : 'linear',
        magFilter:
          (t instanceof DepthTexture && !t.compareFunction) || t.magFilter === NearestFilter ? 'nearest' : 'linear',
        mipmapFilter: levels > 1 && !volume ? 'linear' : 'nearest',
        compare: t instanceof DepthTexture && t.compareFunction ? 'less-equal' : undefined,
      });
      item = { image, view: image.createView(), sampler, version: t.version, id: ++this.serial };
      this.images.set(t, item);
      t.addEventListener('dispose', this.drop);
    }
    item.version = t.version;
    if (pixels && !attachment && (!video || video.readyState >= 2)) {
      let data = pixels.data;
      // Materials can borrow a prefiltered environment prepared before the WebGPU handoff.
      if (t.isRenderTargetTexture && t.renderTarget && !(t instanceof DepthTexture)) {
        const raw =
          t.type === HalfFloatType ? new Uint16Array(width * height * 4) : new Uint8Array(width * height * 4);
        this.renderer.readRenderTargetPixels(t.renderTarget as WebGLRenderTarget, 0, 0, width, height, raw);
        data = raw;
      }
      if (data) {
        if (data instanceof Float32Array) {
          const half = new Uint16Array(data.length);
          for (let i = 0; i < data.length; i++) half[i] = DataUtils.toHalfFloat(data[i]);
          data = half;
        }
        this.device.queue.writeTexture(
          { texture: item.image },
          data as GPUAllowSharedBufferSource,
          { bytesPerRow: data.byteLength / height / (pixels.depth || 1), rowsPerImage: height },
          [width, height, pixels.depth || 1],
        );
      } else if (!t.isRenderTargetTexture && !(t instanceof DepthTexture)) {
        this.device.queue.copyExternalImageToTexture(
          { source: pixels as HTMLImageElement, flipY: t.flipY },
          { texture: item.image, premultipliedAlpha: t.premultiplyAlpha },
          [width, height],
        );
      }
      if (volume && levels > 1 && data instanceof Uint8Array) {
        // Average 2x2x2 cells of the periodic sidereal density field.
        let previous: Uint8Array = data;
        let n = width;
        const channels = data.length / n ** 3;
        for (let level = 1; level < levels; level++) {
          const next = n >> 1;
          const bytes = new Uint8Array(next ** 3 * channels);
          let at = 0;
          for (let z = 0; z < next; z++)
            for (let y = 0; y < next; y++)
              for (let x = 0; x < next; x++)
                for (let c = 0; c < channels; c++) {
                  const base = 2 * (x + n * (y + n * z)) * channels + c;
                  let sum = 0;
                  for (let i = 0; i < 8; i++)
                    sum += previous[base + channels * ((i & 1) + n * (((i >> 1) & 1) + n * (i >> 2)))];
                  bytes[at++] = Math.round(sum / 8);
                }
          this.device.queue.writeTexture(
            { texture: item.image, mipLevel: level },
            bytes,
            { bytesPerRow: next * channels, rowsPerImage: next },
            [next, next, next],
          );
          previous = bytes;
          n = next;
        }
      } else if (levels > 1) {
        const encoder = this.device.createCommandEncoder();
        this.generate(encoder, item.image);
        this.device.queue.submit([encoder.finish()]);
      }
    }
    return item;
  }
  private flip?: GPURenderPipeline;
  copy(encoder: GPUCommandEncoder, source: GPUTexture, target: GPUTexture) {
    if (!this.flip) {
      const module = this.device.createShaderModule({
        code: `@group(0) @binding(0) var frame:texture_2d<f32>;
   @vertex fn v(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
     return vec4f(f32(i&1u)*4.-1.,f32(i>>1u)*4.-1.,0.,1.);
   }
   @fragment fn f(@builtin(position) p:vec4f)->@location(0) vec4f{
     return textureLoad(frame,vec2u(u32(p.x),textureDimensions(frame).y-1u-u32(p.y)),0);
   }`,
      });
      this.flip = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module },
        fragment: { module, targets: [{ format: target.format }] },
      });
    }
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: target.createView(), loadOp: 'clear', storeOp: 'store' }],
    });
    pass.setPipeline(this.flip);
    pass.setBindGroup(
      0,
      this.device.createBindGroup({
        layout: this.flip.getBindGroupLayout(0),
        entries: [{ binding: 0, resource: source.createView() }],
      }),
    );
    pass.draw(3);
    pass.end();
  }
  generate(encoder: GPUCommandEncoder, image: GPUTexture) {
    if (image.mipLevelCount <= 1) return;
    let pipeline = this.mipmaps.get(image.format);
    if (!pipeline) {
      const module = this.device.createShaderModule({
        code: `
    @group(0) @binding(0) var img:texture_2d<f32>;
    @group(0) @binding(1) var smp:sampler;
    @vertex fn vert(@builtin(vertex_index) i:u32)->@builtin(position) vec4f{
     return vec4f(f32(i&1u)*4.-1.,f32(i>>1u)*4.-1.,0.,1.);
    }
    @fragment fn frag(@builtin(position) p:vec4f)->@location(0) vec4f{
     return textureSample(img,smp,p.xy / vec2f(max(textureDimensions(img)/2u,vec2u(1))));
    }`,
      });
      pipeline = this.device.createRenderPipeline({
        layout: 'auto',
        vertex: { module },
        fragment: { module, targets: [{ format: image.format }] },
      });
      this.mipmaps.set(image.format, pipeline);
    }
    for (let i = 1; i < image.mipLevelCount; i++) {
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          { view: image.createView({ baseMipLevel: i, mipLevelCount: 1 }), loadOp: 'clear', storeOp: 'store' },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(
        0,
        this.device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: image.createView({ baseMipLevel: i - 1, mipLevelCount: 1 }) },
            { binding: 1, resource: this.smooth },
          ],
        }),
      );
      pass.draw(3);
      pass.end();
    }
  }
}
