/// <reference types="@webgpu/types" />

import type { Scene, WebGLRenderer } from 'three';
import { ScenePass } from './gpu/ScenePass';

// The 3D pass is already tone mapped and sRGB encoded. Keep the reconstruction
// in display space and bound the detail boost to the local range to avoid halos.
const reconstruction = /* wgsl */ `
struct Vertex {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}
@vertex fn screen(@builtin(vertex_index) i: u32) -> Vertex {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Vertex(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}

@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var bilinear: sampler;

@fragment fn resolve(input: Vertex) -> @location(0) vec4f {
  let uv = input.uv;
  let c = textureSample(image, bilinear, uv).rgb;
  let n = textureSample(image, bilinear, uv, vec2i(0, -1)).rgb;
  let s = textureSample(image, bilinear, uv, vec2i(0, 1)).rgb;
  let w = textureSample(image, bilinear, uv, vec2i(-1, 0)).rgb;
  let e = textureSample(image, bilinear, uv, vec2i(1, 0)).rgb;
  let lo = min(c, min(min(n, s), min(w, e)));
  let hi = max(c, max(max(n, s), max(w, e)));
  let span = hi - lo;
  let contrast = max(span.r, max(span.g, span.b));
  let gain = 0.32 * (1.0 - smoothstep(0.12, 0.5, contrast));
  let detail = c - 0.25 * (n + s + w + e);
  return vec4f(clamp(c + gain * detail, lo, hi), 1.0);
}
`;

interface Resources {
  device: GPUDevice;
  canvas: HTMLCanvasElement;
  context: GPUCanvasContext;
  pipeline: GPURenderPipeline;
  sampler: GPUSampler;
  format: GPUTextureFormat;
}

/** One output surface per exploration document. Input and XR stay on the original canvas. */
export class DesktopPresentation {
  private resources?: Resources;
  private device?: GPUDevice;
  private frame?: { texture: GPUTexture; bindings: GPUBindGroup };
  private disposed = false;
  private width = 0;
  private height = 0;

  private scene?: ScenePass;
  private get source() {
    return this.renderer.domElement;
  }
  constructor(private readonly renderer: WebGLRenderer) {}
  private fail = () => {
    console.warn('WebGPU rendering unavailable. Continuing with WebGL 2.');
    this.dispose();
  };
  private error = () => this.fail();

  start(): void {
    if (!navigator.gpu) return;
    this.source.addEventListener('webglcontextlost', this.dispose);
    void this.prepare(navigator.gpu).catch(() => this.dispose());
  }

  private async prepare(gpu: GPU): Promise<void> {
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || this.disposed || adapter.info?.isFallbackAdapter) {
      this.dispose();
      return;
    }
    const device = await adapter.requestDevice({
      requiredLimits: {
        maxVertexBuffers: Math.min(12, adapter.limits.maxVertexBuffers),
        maxSampledTexturesPerShaderStage: Math.min(24, adapter.limits.maxSampledTexturesPerShaderStage),
        maxSamplersPerShaderStage: Math.min(24, adapter.limits.maxSamplersPerShaderStage),
      },
    });
    if (this.disposed) {
      device.destroy();
      return;
    }
    this.device = device;
    void device.lost.then(this.dispose);
    device.addEventListener('uncapturederror', this.error);
    const format = gpu.getPreferredCanvasFormat();
    const module = device.createShaderModule({ code: reconstruction });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'screen' },
      fragment: { module, entryPoint: 'resolve', targets: [{ format }] },
    });
    if (this.disposed) return;
    const canvas = document.createElement('canvas');
    canvas.className = 'coast-output';
    canvas.setAttribute('aria-hidden', 'true');
    const context = canvas.getContext('webgpu');
    if (!context) {
      this.dispose();
      return;
    }
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.scene = new ScenePass(this.renderer, device, this.fail);
    this.resources = { device, canvas, context, pipeline, sampler, format };
  }

  resize(width: number, height: number): void {
    this.width = width;
    this.height = height;
  }

  present(scene: Scene, render: () => void): void {
    if (!this.resources || !this.scene) return render();
    const { device, canvas, context, pipeline, sampler, format } = this.resources;
    const source = this.source;
    const width = Math.max(source.width, this.width),
      height = Math.max(source.height, this.height);
    const limit = device.limits.maxTextureDimension2D;
    if (
      Math.min(width, height, source.width, source.height) < 1 ||
      Math.max(width, height, source.width, source.height) > limit
    ) {
      this.suspend();
      return render();
    }
    try {
      if (
        !this.frame ||
        this.frame.texture.width !== source.width ||
        this.frame.texture.height !== source.height ||
        canvas.width !== width ||
        canvas.height !== height
      ) {
        this.suspend();
        canvas.width = width;
        canvas.height = height;
        context.configure({ device, format, alphaMode: 'opaque' });
        const texture = device.createTexture({
          size: [source.width, source.height],
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const bindings = device.createBindGroup({
          layout: pipeline.getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: texture.createView() },
            { binding: 1, resource: sampler },
          ],
        });
        this.frame = { texture, bindings };
      }
      const { texture, bindings } = this.frame;
      if (!this.scene.render(scene, texture, render)) {
        canvas.remove();
        return;
      }
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [
          {
            view: context.getCurrentTexture().createView(),
            loadOp: 'clear',
            storeOp: 'store',
          },
        ],
      });
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindings);
      pass.draw(3);
      pass.end();
      device.queue.submit([encoder.finish()]);
      if (!canvas.isConnected) source.after(canvas);
    } catch {
      this.fail();
      // The scene traversal is restored in a finally block. Retry once through
      // WebGL so a failure in the application itself still propagates.
      render();
    }
  }

  readonly suspend = (): void => {
    if (!this.frame) return;
    this.scene?.releaseScreen();
    this.frame.texture.destroy();
    this.frame = undefined;
    this.resources?.canvas.remove();
    this.resources?.context.unconfigure();
  };

  readonly dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    this.source.removeEventListener('webglcontextlost', this.dispose);
    this.suspend();
    this.scene?.dispose();
    this.scene = undefined;
    this.resources = undefined;
    this.device?.removeEventListener('uncapturederror', this.error);
    this.device?.destroy();
    this.device = undefined;
  };
}
