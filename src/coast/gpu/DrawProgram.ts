import {
  Mesh,
  Float32BufferAttribute,
  Scene,
  AdditiveBlending,
  CustomBlending,
  OneFactor,
  ZeroFactor,
  SrcAlphaFactor,
  OneMinusSrcAlphaFactor,
  BackSide,
  DoubleSide,
  InstancedMesh,
  NoBlending,
  NormalBlending,
  OrthographicCamera,
  Sprite,
  Texture,
  Vector3,
  type BufferAttribute,
  type BufferGeometry,
  type Camera,
  type InterleavedBufferAttribute,
  type Material,
  type Object3D,
  type WebGLRenderer,
} from 'three';
import type { CompiledVariant } from './ShaderVariant';
import type { ImageBinding, Resources } from './Resources';

export interface Draw {
  scene: Scene;
  camera: Camera;
  geometry: BufferGeometry;
  material: Material;
  object: Object3D;
}
export interface Surface {
  width: number;
  height: number;
  format: GPUTextureFormat;
  offscreen: boolean;
  samples: number;
}
export interface ProgramInfo {
  currentProgram: { program: WebGLProgram; vertexShader: WebGLShader; fragmentShader: WebGLShader; id: number };
  uniforms: Record<string, { value: unknown }>;
}

const position = new Vector3();
function uniform(name: string, d: Draw, renderer: WebGLRenderer, properties: ProgramInfo): unknown {
  const { camera, object } = d;
  switch (name) {
    case 'morphTargetInfluences':
      return object instanceof Mesh ? object.morphTargetInfluences : undefined;
    case 'morphTargetBaseInfluence':
      return 1;
    case 'morphTargetsTextureSize':
      return [Math.min(4096, d.geometry.attributes.position.count * 2), 1];
    case 'projectionMatrix':
      return camera.projectionMatrix;
    case 'modelMatrix':
      return object.matrixWorld;
    case 'normalMatrix':
      return object.normalMatrix;
    case 'modelViewMatrix':
      return object.modelViewMatrix;
    case 'viewMatrix':
      return camera.matrixWorldInverse;
    case 'cameraPosition':
      return position.setFromMatrixPosition(camera.matrixWorld);
    case 'toneMappingExposure':
      return renderer.toneMappingExposure;
    case 'isOrthographic':
      return camera instanceof OrthographicCamera;
    case 'receiveShadow':
      return object.receiveShadow;
    case 'center':
      if (object instanceof Sprite) return object.center;
  }
  return properties.uniforms[name]?.value;
}

function assign(data: Float32Array, base: number, value: unknown) {
  if (typeof value === 'number' || typeof value === 'boolean') {
    data[base] = Number(value);
    return;
  }
  if (!value || typeof value !== 'object') return;
  if ('elements' in value && Array.isArray(value.elements) && value.elements.length === 9) {
    const m = value.elements;
    for (let i = 0; i < 9; i++) data[base + i + Math.floor(i / 3)] = m[i];
  } else if ('toArray' in value && typeof value.toArray === 'function') {
    value.toArray(data, base);
  } else if (Array.isArray(value) || value instanceof Float32Array) {
    for (let i = 0; i < Math.min(4, value.length); i++) data[base + i] = value[i];
  }
}

function fill(name: string, slot: number) {
  const [, root, sub, key] = name.match(/^(\w+)(?:\[(\d+)\])?(?:\.(\w+))?$/)!;
  return (data: Float32Array, base: number, d: Draw, r: WebGLRenderer, p: ProgramInfo) => {
    let value = uniform(root, d, r, p);
    if (sub !== undefined && value && typeof value === 'object') {
      value = (value as Record<string, unknown>)[sub];
      if (key && value && typeof value === 'object') value = (value as Record<string, unknown>)[key];
    }
    assign(data, base + slot * 4, value);
  };
}

function blendFactor(factor: number): GPUBlendFactor {
  switch (factor) {
    case ZeroFactor:
      return 'zero';
    case OneFactor:
      return 'one';
    case SrcAlphaFactor:
      return 'src-alpha';
    case OneMinusSrcAlphaFactor:
      return 'one-minus-src-alpha';
    default:
      throw new Error('Unsupported custom blend factor');
  }
}

function blend(m: Material): GPUBlendState | undefined {
  if (m.blending === NoBlending || (m.blending === NormalBlending && !m.transparent)) return;
  if (m.blending === CustomBlending) {
    // Kasumi stores focal depth in alpha. Light and ripple draws modify RGB only.
    return {
      color: { srcFactor: blendFactor(m.blendSrc), dstFactor: blendFactor(m.blendDst) },
      alpha: {
        srcFactor: blendFactor(m.blendSrcAlpha ?? m.blendSrc),
        dstFactor: blendFactor(m.blendDstAlpha ?? m.blendDst),
      },
    };
  }
  const additive = m.blending === AdditiveBlending;
  return {
    color: {
      srcFactor: m.premultipliedAlpha ? 'one' : 'src-alpha',
      dstFactor: additive ? 'one' : 'one-minus-src-alpha',
    },
    alpha: { srcFactor: 'one', dstFactor: additive ? 'one' : 'one-minus-src-alpha' },
  };
}
const comparisons: GPUCompareFunction[] = [
  'never',
  'always',
  'less',
  'less-equal',
  'equal',
  'greater-equal',
  'greater',
  'not-equal',
];

export class DrawProgram {
  readonly vertex: GPUShaderModule;
  readonly fragment: GPUShaderModule;
  private readonly fields;
  private readonly packed = new WeakMap<BufferGeometry, Float32BufferAttribute>();
  private readonly empty = new Float32BufferAttribute([0, 0, 0, 1], 4);
  private readonly pipelines = new Map<string, GPURenderPipeline>();
  private readonly layout: GPUBindGroupLayout;
  private readonly textures;
  private readonly attributes;
  private readonly values = new Map<string, GPUBindGroup>();
  readonly stride: number;
  constructor(
    private readonly resources: Resources,
    shader: CompiledVariant,
    readonly points: boolean,
  ) {
    const { device } = resources;
    const vertex = shader.v
      .replace(/var tex_shadow: texture_2d<f32>/g, 'var tex_shadow: texture_depth_2d')
      .replace(/textureSampleLevel\(tex_shadow, (.*?), 0f\);/g, 'vec4f(textureSampleLevel(tex_shadow, $1, 0));');
    this.vertex = device.createShaderModule({ code: vertex });
    const fragment = shader.f
      .replace(/var tex_shadow: texture_2d<f32>/g, 'var tex_shadow: texture_depth_2d')
      .replace(/(textureSample\(tex_shadow,.*?\));/g, 'vec4f($1);')
      .replace(/(var tex_sampledDepth: )texture_2d<f32>/g, '$1texture_depth_2d')
      .replace(/(textureLoad\(tex_sampledDepth,.*?\));/g, 'vec4f($1);');
    this.fragment = device.createShaderModule({ code: fragment });
    this.stride = Math.ceil(shader.slots / 16) * 256;
    this.fields = Array.from(shader.init, ([name, slot]) => fill(name, slot));
    this.attributes = Array.from(shader.attrs, ([name, location]) => ({ name, location })).filter(
      (a) => !/^instanceMatrix_[1-3]$/.test(a.name),
    );
    const visibility = GPUShaderStage.FRAGMENT | GPUShaderStage.VERTEX;
    const entries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: this.stride } },
    ];
    this.textures = Array.from(shader.samplers, ([name, binding]) => {
      const shadow = name.includes('ShadowMap');
      const volume =
        shader.v.includes('tex_' + name + ': texture_3d') || fragment.includes('tex_' + name + ': texture_3d');
      entries.push(
        {
          binding,
          visibility,
          texture: {
            viewDimension: volume ? '3d' : name === 'morphTargetsTexture' ? '2d-array' : '2d',
            sampleType: shadow || name === 'shadow' || name === 'sampledDepth' ? 'depth' : 'float',
          },
        },
        {
          binding: binding + 1,
          visibility,
          sampler: {
            type: shadow
              ? 'comparison'
              : name === 'shadow' || name === 'sampledDepth'
                ? 'non-filtering'
                : 'filtering',
          },
        },
      );
      const [root, index] = name.split('_');
      return { binding, root: shadow ? root : name, index: shadow ? Number(index || 0) : undefined };
    });
    this.layout = device.createBindGroupLayout({ entries });
  }
  draw(
    pass: GPURenderPassEncoder,
    target: Surface,
    d: Draw,
    props: ProgramInfo,
    mode: number,
    start: number,
    count: number,
    instances: number,
    arena: GPUBuffer,
    data: Float32Array,
    offset: number,
    opaque?: ImageBinding,
  ) {
    const { object, geometry, material: m } = d,
      { device, renderer } = this.resources;
    const base = offset / 4;
    data[base] = target.offscreen ? 1 : -1;
    data[base + 1] = target.width;
    data[base + 2] = target.height;
    for (const write of this.fields) write(data, base, d, renderer, props);
    const textures = this.textures.map(({ root, index }) => {
      if (root === 'transmissionSamplerMap' && opaque) return opaque;
      const u = props.uniforms[root]?.value;
      const image =
        root === 'morphTargetsTexture'
          ? this.resources.morph(geometry)
          : index !== undefined
            ? this.resources.shadows(d.scene)[root]?.[index]
            : u;
      return this.resources.image(image instanceof Texture ? image : this.resources.white);
    });
    const key = textures.map((t) => t.id).join(',');
    let group = this.values.get(key);
    if (!group) {
      const entries: GPUBindGroupEntry[] = [{ binding: 0, resource: { buffer: arena, size: this.stride } }];
      this.textures.forEach(({ binding }, i) =>
        entries.push(
          { binding, resource: textures[i].view },
          { binding: binding + 1, resource: textures[i].sampler },
        ),
      );
      group = device.createBindGroup({ layout: this.layout, entries });
      if (this.values.size > 512) this.values.clear();
      this.values.set(key, group);
    }
    const buffers: GPUVertexBufferLayout[] = [];
    const attrs: (BufferAttribute | InterleavedBufferAttribute)[] = [];
    let attributesKey = '';
    for (const { name, location } of this.attributes) {
      let a =
        object instanceof InstancedMesh && name === 'instanceMatrix_0'
          ? object.instanceMatrix
          : object instanceof InstancedMesh && name === 'instanceColor'
            ? object.instanceColor
            : geometry.getAttribute(name);
      if (!a) {
        buffers.push({ arrayStride: 0, attributes: [{ shaderLocation: location, offset: 0, format: 'float32x4' }] });
        attrs.push(this.empty);
        attributesKey += 'd';
        continue;
      }
      attrs.push(a);
      const n = a.itemSize,
        instanced =
          this.points ||
          'isInstancedBufferAttribute' in a ||
          ('data' in a && 'isInstancedInterleavedBuffer' in a.data);
      attributesKey += n + (instanced ? 'i' : 'v');
      buffers.push({
        arrayStride: n * 4,
        stepMode: instanced ? 'instance' : 'vertex',
        attributes: Array.from({ length: n === 16 ? 4 : 1 }, (_, i) => ({
          shaderLocation: location + i,
          offset: i * 16,
          format: n === 1 ? 'float32' : (('float32x' + Math.min(n, 4)) as GPUVertexFormat),
        })),
      });
    }
    if (buffers.length > 8) {
      const packed = attrs.slice(7);
      const size = packed.reduce((n, a) => n + a.itemSize, 0);
      let a = this.packed.get(geometry);
      if (!a) {
        const array = new Float32Array(size * packed[0].count);
        let i = 0;
        for (let j = 0; j < packed[0].count; j++)
          for (const input of packed) for (let k = 0; k < input.itemSize; k++) array[i++] = input.getComponent(j, k);
        a = new Float32BufferAttribute(array, size);
        this.packed.set(geometry, a);
      }
      let cursor = 0;
      const layout = buffers.slice(7).flatMap((b) =>
        Array.from(b.attributes).map((attr) => {
          const result = { ...attr, offset: cursor };
          cursor += b.arrayStride;
          return result;
        }),
      );
      buffers.splice(7, packed.length, { arrayStride: size * 4, stepMode: buffers[7].stepMode, attributes: layout });
      attrs.splice(7, packed.length, a);
    }
    const reversed = (m.side === BackSide) !== object.matrixWorld.determinant() < 0;
    const topology: GPUPrimitiveTopology = this.points
      ? 'triangle-strip'
      : mode === 1
        ? 'line-list'
        : mode === 3
          ? 'line-strip'
          : 'triangle-list';
    const pipelineKey = [
      target.format,
      target.offscreen,
      attributesKey,
      reversed,
      m.side,
      m.depthWrite,
      m.depthTest,
      m.depthFunc,
      m.colorWrite,
      m.transparent,
      m.blending,
      m.blendSrc,
      m.blendDst,
      m.blendSrcAlpha,
      m.blendDstAlpha,
      m.premultipliedAlpha,
      m.polygonOffset,
      m.polygonOffsetFactor,
      m.polygonOffsetUnits,
      topology,
    ].join(':');
    let pipeline = this.pipelines.get(pipelineKey);
    if (!pipeline) {
      pipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [this.layout] }),
        vertex: { module: this.vertex, buffers },
        fragment: {
          module: this.fragment,
          targets: [{ format: target.format, blend: blend(m), writeMask: m.colorWrite ? GPUColorWrite.ALL : 0 }],
        },
        primitive: {
          topology,
          frontFace: reversed !== target.offscreen ? 'cw' : 'ccw',
          cullMode: m.side === DoubleSide || this.points ? 'none' : 'back',
        },
        depthStencil: {
          format: 'depth32float',
          depthCompare: m.depthTest ? comparisons[m.depthFunc] : 'always',
          depthWriteEnabled: m.depthWrite && m.depthTest,
          depthBias: m.polygonOffset ? m.polygonOffsetUnits : 0,
          depthBiasSlopeScale: m.polygonOffset ? m.polygonOffsetFactor : 0,
        },
        multisample: { count: target.samples },
      });
      this.pipelines.set(pipelineKey, pipeline);
    }
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, group, [offset]);
    attrs.forEach((a, i) => pass.setVertexBuffer(i, this.resources.buffer(geometry, a)));
    if (this.points) {
      pass.draw(4, count, 0, start);
    } else if (geometry.index) {
      pass.setIndexBuffer(
        this.resources.buffer(geometry, geometry.index, true),
        geometry.index.array instanceof Uint32Array ? 'uint32' : 'uint16',
      );
      pass.drawIndexed(count, instances, start);
    } else pass.draw(count, instances, start);
  }
}
