import { webGPUFrames } from './backend';
import {
  DirectionalLight,
  SpotLight,
  type Scene,
  type Texture,
  Points,
  Vector4,
  type WebGLRenderer,
  type WebGLRenderTarget,
} from 'three';
import { DrawProgram, type Draw, type ProgramInfo, type Surface } from './DrawProgram';
import { Resources, type ImageBinding } from './Resources';
import type { CompiledVariant, Variant } from './ShaderVariant';

interface Destination extends Surface {
  color: GPUTexture;
  depth: GPUTexture;
  resolve?: GPUTexture;
  target: WebGLRenderTarget | null;
}
interface Frame {
  encoder: GPUCommandEncoder;
  output: GPUTexture;
  pass?: GPURenderPassEncoder;
  surface?: Destination;
  opaque?: ImageBinding;
}
const capacity = 16 * 1024 * 1024;

// Use the r184 material/light resolver and render order for both paths. Only
// the renderer's own context is intercepted, and only during a synchronous
// desktop scene traversal. XR and fallback see the unmodified context.
export class ScenePass {
  private readonly worker = new Worker(new URL('./translate.worker.ts', import.meta.url), { type: 'module' });
  private readonly programs = new Map<number, DrawProgram>();
  private readonly pending = new Map<number, boolean>();
  private readonly resources: Resources;
  private readonly arena: GPUBuffer;
  private readonly data = new Float32Array(capacity / 4);
  private readonly targets = new WeakMap<WebGLRenderTarget, Destination>();
  private screen?: Destination;
  private frame?: Frame;
  private offset = 0;
  private current?: Draw;
  private readonly rect = new Vector4();
  private readonly clearColor: number[] = [0, 0, 0, 1];
  private readonly gl: WebGL2RenderingContext;
  private readonly direct: WebGLRenderer['renderBufferDirect'];
  private readonly clear: WebGLRenderer['clear'];
  private readonly meters = new Set<() => void>();
  copyScreen(texture: Texture) {
    const frame = this.frame!;
    this.closePass(frame);
    this.resources.copy(frame.encoder, frame.output, this.resources.image(texture, true).image);
  }
  async readMeter(target: WebGLRenderTarget, x: number) {
    const frame = this.frame!;
    this.closePass(frame);
    const buffer = this.device.createBuffer({ size: 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    try {
      frame.encoder.copyTextureToBuffer(
        { texture: this.resources.image(target.texture, true).image, origin: [x, 0] },
        { buffer },
        [1, 1],
      );
      await new Promise<void>((resolve) => this.meters.add(resolve));
      await buffer.mapAsync(GPUMapMode.READ);
      return new Uint8Array(buffer.getMappedRange().slice(0));
    } finally {
      buffer.destroy();
    }
  }
  private active = false;
  private lastScene?: Scene;
  private refreshShadows(scene: Scene) {
    scene.traverse((o) => {
      if (o instanceof DirectionalLight || o instanceof SpotLight) o.shadow.needsUpdate = true;
    });
    this.renderer.shadowMap.needsUpdate = true;
  }
  private prunePrograms() {
    const live = new Set(this.renderer.info.programs?.map((p) => p.id));
    for (const id of this.programs.keys()) if (!live.has(id)) this.programs.delete(id);
  }

  private disposed = false;
  draws = 0;
  constructor(
    private readonly renderer: WebGLRenderer,
    private readonly device: GPUDevice,
    fail: (reason: string) => void,
  ) {
    this.resources = new Resources(device, renderer);
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.arena = device.createBuffer({ size: capacity, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.worker.onerror = () => fail('worker');
    this.worker.onmessage = ({ data }: { data: { id: number; result: CompiledVariant | null } }) => {
      if (this.disposed) return;
      const { id, result } = data;
      if (!result) {
        fail('translation ' + id);
        return;
      }
      try {
        this.programs.set(id, new DrawProgram(this.resources, result, this.pending.get(id) === true));
      } catch {
        fail('program');
        return;
      }
      this.pending.delete(id);
    };
    this.direct = renderer.renderBufferDirect;
    this.clear = renderer.clear;
  }
  private prepare(draw: Draw, info: ProgramInfo) {
    const { id, vertexShader, fragmentShader, program } = info.currentProgram,
      gl = this.gl;
    if (this.pending.has(id) || this.programs.has(id)) return;
    const shader: Variant = {
      v: gl.getShaderSource(vertexShader)!,
      f: gl.getShaderSource(fragmentShader)!,
      attributes: Array.from(
        { length: gl.getProgramParameter(program, gl.ACTIVE_ATTRIBUTES) },
        (_, i) => gl.getActiveAttrib(program, i)!.name,
      ),
      points: draw.object instanceof Points,
    };
    this.pending.set(id, shader.points);
    this.worker.postMessage({ id, shader });
  }
  private surface(frame: Frame, target: WebGLRenderTarget | null): Destination {
    const width = target?.width ?? frame.output.width,
      height = target?.height ?? frame.output.height;
    const prior = target ? this.targets.get(target) : this.screen;
    if (
      prior &&
      prior.width === width &&
      prior.height === height &&
      (!target || prior.color === this.resources.image(target.texture, true).image)
    )
      return prior;
    if (!target && prior) {
      this.releaseScreen();
    }
    const samples = target ? 1 : 4;
    const create = (format: GPUTextureFormat) =>
      this.device.createTexture({
        format,
        size: [width, height],
        sampleCount: samples,
        usage: GPUTextureUsage.RENDER_ATTACHMENT,
      });
    const color = target ? this.resources.image(target.texture, true).image : create(frame.output.format);
    const depth = target?.depthTexture
      ? this.resources.image(target.depthTexture, true).image
      : create('depth32float');
    const dest = {
      width,
      height,
      format: color.format,
      offscreen: !!target,
      samples,
      color,
      depth,
      target,
      resolve: target ? undefined : frame.output,
    };
    if (target) {
      this.targets.set(target, dest);
      const dispose = () => {
        if (!target.depthTexture) depth.destroy();
        this.targets.delete(target);
        target.removeEventListener('dispose', dispose);
      };
      target.addEventListener('dispose', dispose);
    } else this.screen = dest;
    return dest;
  }
  private closePass(frame: Frame) {
    frame.pass?.end();
    if (frame.surface?.offscreen) this.resources.generate(frame.encoder, frame.surface.color);
    frame.pass = undefined;
    frame.surface = undefined;
    frame.opaque = undefined;
  }
  private beginPass(frame: Frame, color = false, depth = false) {
    const target = this.renderer.getRenderTarget();
    if (frame.pass && frame.surface?.target === target && !color && !depth) return frame.pass;
    this.closePass(frame);
    const t = this.surface(frame, target);
    frame.surface = t;
    const pass = frame.encoder.beginRenderPass({
      colorAttachments: [
        {
          view: t.color.createView({ mipLevelCount: 1 }),
          resolveTarget: t.resolve?.createView(),
          loadOp: color ? 'clear' : 'load',
          storeOp: 'store',
          clearValue: this.clearColor,
        },
      ],
      depthStencilAttachment: {
        view: t.depth.createView(),
        depthLoadOp: depth ? 'clear' : 'load',
        depthClearValue: 1,
        depthStoreOp: 'store',
      },
    });
    this.renderer.getCurrentViewport(this.rect);
    const { x, y, z, w } = this.rect;
    if (z > 0 && w > 0 && x >= 0 && y >= 0 && x + z <= t.width && y + w <= t.height)
      pass.setViewport(x, target ? y : t.height - y - w, z, w, 0, 1);
    frame.pass = pass;
    return pass;
  }
  private readonly renderDirect: WebGLRenderer['renderBufferDirect'] = (
    camera,
    scene,
    geometry,
    material,
    object,
    group,
  ) => {
    const old = this.current;
    this.current = { scene, camera, geometry, material, object };
    try {
      this.direct.call(this.renderer, camera, scene, geometry, material, object, group);
      if (!this.frame) {
        const p = this.renderer.properties.get(material) as ProgramInfo;
        if (p.currentProgram) this.prepare(this.current, p);
      }
    } finally {
      this.current = old;
    }
  };
  private draw(mode: number, start: number, count: number, instances: number) {
    const frame = this.frame,
      draw = this.current;
    if (!draw || !frame) return;
    const props = this.renderer.properties.get(draw.material) as ProgramInfo;
    const program = this.programs.get(props.currentProgram.id);
    if (!program) {
      this.prepare(draw, props);
      return;
    }
    if (this.offset + program.stride > capacity) throw Error('uniform capacity');
    const target = this.renderer.getRenderTarget();
    let opaque: ImageBinding | undefined;
    if (target && props.uniforms.transmissionSamplerMap?.value === target.texture) {
      opaque = frame.surface?.target === target ? frame.opaque : undefined;
      if (!opaque) {
        this.closePass(frame);
        opaque = this.resources.copyOpaque(frame.encoder, target.texture);
      }
    }
    const pass = this.beginPass(frame);
    if (opaque) frame.opaque = opaque;
    program.draw(
      pass,
      frame.surface!,
      draw,
      props,
      mode,
      start,
      count,
      instances,
      this.arena,
      this.data,
      this.offset,
      opaque,
    );
    this.draws++;
    this.offset += program.stride;
  }
  render(scene: Scene, output: GPUTexture, render: () => void) {
    if (this.disposed) {
      render();
      return false;
    }
    const r = this.renderer,
      gl = this.gl;
    const { drawArrays, drawElements, drawArraysInstanced, drawElementsInstanced, clearColor } = gl;
    const changed = scene !== this.lastScene;
    if (changed) {
      this.prunePrograms();
      this.lastScene = scene;
    }
    const useGPU = !changed && this.programs.size > 0 && this.pending.size === 0;
    this.offset = 0;
    this.draws = 0;
    this.resources.lights = new WeakMap();
    try {
      r.renderBufferDirect = this.renderDirect;
      if (useGPU) {
        this.frame = { encoder: this.device.createCommandEncoder(), output };
        webGPUFrames.set(r, this);
        gl.drawArrays = (mode, start, count) => this.draw(mode, start, count, 1);
        gl.drawArraysInstanced = (mode, start, count, n) => this.draw(mode, start, count, n);
        gl.drawElements = (mode, count, type, offset) =>
          this.draw(mode, offset / (type === gl.UNSIGNED_INT ? 4 : 2), count, 1);
        gl.drawElementsInstanced = (mode, count, type, offset, n) =>
          this.draw(mode, offset / (type === gl.UNSIGNED_INT ? 4 : 2), count, n);
        gl.clearColor = (red, green, blue, a) => {
          this.clearColor[0] = red;
          this.clearColor[1] = green;
          this.clearColor[2] = blue;
          this.clearColor[3] = a;
          clearColor.call(gl, red, green, blue, a);
        };
        r.clear = (color = true, depth = true) => {
          if (this.frame) this.beginPass(this.frame, color, depth);
        };
      }
      if (this.active !== useGPU) {
        this.refreshShadows(scene);
        this.active = useGPU;
      }
      render();
      if (!this.frame) return false;
      this.closePass(this.frame);
      this.device.queue.writeBuffer(this.arena, 0, this.data, 0, this.offset / 4);
      this.device.queue.submit([this.frame.encoder.finish()]);
      if (this.draws > 0 && this.pending.size === 0) return true;
    } finally {
      r.renderBufferDirect = this.direct;
      if (this.frame) {
        for (const resolve of this.meters) resolve();
        this.meters.clear();
        webGPUFrames.delete(r);
        this.frame = undefined;
        Object.assign(gl, { drawArrays, drawElements, drawArraysInstanced, drawElementsInstanced, clearColor });
        r.clear = this.clear;
      }
    }
    // A newly visible variant was discovered during traversal. Redraw through GL
    // in the same animation callback instead of publishing a partial GPU frame.
    this.active = false;
    this.refreshShadows(scene);
    render();
    return false;
  }
  releaseScreen() {
    if (this.active && this.lastScene) this.refreshShadows(this.lastScene);
    this.screen?.color.destroy();
    this.screen?.depth.destroy();
    this.screen = undefined;
    this.active = false;
  }
  dispose() {
    this.disposed = true;
    this.worker.terminate();
    this.resources.dispose();
    this.releaseScreen();
    this.arena.destroy();
    this.programs.clear();
  }
}
