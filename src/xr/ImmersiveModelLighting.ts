import { DataTexture, EquirectangularReflectionMapping, FloatType, LinearSRGBColorSpace, PMREMGenerator, RGBAFormat,
  type Texture, type WebGLRenderer, type WebGLRenderTarget } from 'three';

/** Relative linear radiance for UI proxies; neither calibrated lux nor world-light isolation. */
export const CONTROLLER_STUDIO = {
  width: 512, height: 256, base: .12,
  lobes: [
    { direction: [.5, .8, .4], radius: 30, edge: 6, radiance: 6 },
    { direction: [-.6, .3, .8], radius: 60, edge: 10, radiance: 1.6 },
    { direction: [.2, .6, -.8], radius: 22, edge: 6, radiance: 4 },
    { direction: [0, -1, 0], radius: 70, edge: 12, radiance: .3 },
  ],
} as const;
export function controllerEnvironmentIntensity(profile: string): number {
  return profile === 'meta-quest-touch-plus' || profile === 'oculus-touch-v3' ? .65
    : profile === 'generic-trigger' || profile === 'generic-trigger-squeeze-thumbstick' ? 4 : .8;
}
export function createControllerStudioData(): Float32Array {
  const { width, height, lobes, base } = CONTROLLER_STUDIO;
  const normalized = lobes.map(lobe => ({ ...lobe, direction: lobe.direction.map(value => value / Math.hypot(...lobe.direction)),
    inner: Math.cos((lobe.radius - lobe.edge) * Math.PI / 180), outer: Math.cos((lobe.radius + lobe.edge) * Math.PI / 180) }));
  const data = new Float32Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const latitude = ((y + .5) / height - .5) * Math.PI, ring = Math.cos(latitude);
    for (let x = 0; x < width; x++) {
      const longitude = ((x + .5) / width - .5) * Math.PI * 2;
      const direction = [ring * Math.cos(longitude), Math.sin(latitude), ring * Math.sin(longitude)];
      let radiance: number = base;
      for (const lobe of normalized) {
        const dot = direction[0] * lobe.direction[0] + direction[1] * lobe.direction[1] + direction[2] * lobe.direction[2];
        const t = Math.max(0, Math.min(1, (dot - lobe.outer) / (lobe.inner - lobe.outer)));
        radiance += lobe.radiance * t * t * (3 - 2 * t);
      }
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = radiance; data[i + 3] = 1;
    }
  }
  return data;
}

export interface ControllerLightingIO {
  readonly generator: (renderer: WebGLRenderer) => Pick<PMREMGenerator, 'fromEquirectangular' | 'dispose'>;
}

/** Owns one current PMREM; context restoration recreates its GPU content. */
export class ImmersiveModelLighting {
  private target?: WebGLRenderTarget;
  private pending?: Promise<void>;
  private disposed = false;
  private state: 'unprepared' | 'ready' | 'failed' | 'context-lost' = 'unprepared';
  private setupAndSubmissionMs = 0;
  private contextLost = false;
  private contextEpoch = 0;
  private generation = 0;
  private revision = 0;
  constructor(private readonly renderer: WebGLRenderer, private readonly changed?: (texture: Texture) => void,
    private readonly io: ControllerLightingIO = { generator: renderer => new PMREMGenerator(renderer) }) {
    renderer.domElement?.addEventListener('webglcontextlost', this.onContextLost);
    renderer.domElement?.addEventListener('webglcontextrestored', this.onContextRestored);
  }
  get texture(): Texture | undefined { return this.target?.texture; }
  private unavailable(): boolean {
    // The GL flag can change before its queued context-lost event reaches the canvas.
    if (!this.disposed && this.renderer.getContext?.().isContextLost()) this.onContextLost();
    return this.disposed || this.contextLost;
  }
  prepare(): Promise<void> {
    if (this.unavailable()) return Promise.resolve();
    if (this.pending) return this.pending;
    const revision = this.revision;
    this.pending = Promise.resolve().then(() => {
      if (this.unavailable() || revision !== this.revision) return;
      const started = performance.now();
      let source: DataTexture | undefined, generator: ReturnType<ControllerLightingIO['generator']> | undefined;
      let candidate: WebGLRenderTarget | undefined;
      try {
        source = new DataTexture(createControllerStudioData(), CONTROLLER_STUDIO.width, CONTROLLER_STUDIO.height, RGBAFormat, FloatType);
        source.mapping = EquirectangularReflectionMapping; source.colorSpace = LinearSRGBColorSpace; source.needsUpdate = true;
        if (this.unavailable() || revision !== this.revision) return;
        generator = this.io.generator(this.renderer);
        // A fresh generator needs its own ping-pong/LOD initialization, which passing an old target bypasses.
        candidate = generator.fromEquirectangular(source);
        if (this.unavailable() || revision !== this.revision) return;
        const previous = this.target; this.target = candidate; candidate = undefined;
        this.state = 'ready'; this.generation++;
        // Rebind live materials before releasing their old shared environment texture.
        try { this.changed?.(this.target.texture); } finally { previous?.dispose(); }
      } catch { if (!this.disposed && !this.contextLost && revision === this.revision) this.state = 'failed'; }
      finally { candidate?.dispose(); source?.dispose(); generator?.dispose(); this.setupAndSubmissionMs = performance.now() - started; }
    });
    return this.pending;
  }
  private readonly onContextLost = (): void => {
    if (this.disposed || this.contextLost) return;
    this.contextLost = true; this.contextEpoch++; this.revision++;
    this.pending = undefined; this.state = 'context-lost';
  };
  private readonly onContextRestored = (): void => {
    if (this.disposed || !this.contextLost) return;
    this.contextLost = false; this.state = 'unprepared';
    // Runs after Three's restoration listener has rebuilt renderer properties.
    void this.prepare();
  };
  read() { return { state: this.state, setupAndSubmissionMs: this.setupAndSubmissionMs, gpuTimeMeasured: false,
    contextLost: this.contextLost, contextEpoch: this.contextEpoch, generation: this.generation,
    retainedTargets: this.target ? 1 : 0, width: this.target?.width ?? 0, height: this.target?.height ?? 0 }; }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true; this.revision++; this.pending = undefined;
    this.renderer.domElement?.removeEventListener('webglcontextlost', this.onContextLost);
    this.renderer.domElement?.removeEventListener('webglcontextrestored', this.onContextRestored);
    this.target?.dispose(); this.target = undefined;
  }
}
