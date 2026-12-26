import { CubeUVReflectionMapping, InstancedMesh, Light, Object3D, WebGLRenderTarget, type Camera, type Material, type Scene,
  type Texture, type WebGLRenderer } from 'three';
import { restoreRendererCaptureState, saveRendererCaptureState } from './world/PlanarReflectionPass';

type Program = NonNullable<WebGLRenderer['info']['programs']>[number];
type State = 'pending' | 'ready' | 'failed' | 'cancelled' | 'disposed';
type Failure = 'context-lost' | 'parallel-unavailable-in-xr' | 'environment-conversion' | 'foreign-root-lights' | 'timeout'
  | 'compile-or-reflection' | 'shader-diagnostic' | undefined;
export interface SceneShaderPreparationOptions {
  readonly signal?: AbortSignal;
  readonly budgetMs?: number;
  readonly idleTimeoutMs?: number;
  readonly includeOrdinaryReflection?: boolean;
  /** Only for a fixed scene whose repeated instances cannot detach during preparation. */
  readonly staticInstances?: boolean;
  /** Default 64; finite inputs are floored and clamped to 1..1024. */
  readonly maxBatchObjects?: number;
  /** Borrowed light-free roots that normal handoff attaches later. No ownership transfer.
   * Reset after late children/material changes; the supplied root list itself is snapshotted. */
  readonly extraRoots?: readonly Object3D[];
}

/** r184 compile only needs traversal of its input. Replay real drawables without
 * reparenting, cloning, revisiting children, or adding their lights a second time.
 * The third compile argument remains the original Scene for all lighting/fog/environment state.
 */
class CompileBatch extends Object3D {
  objects: readonly Object3D[] = [];
  override traverse(callback: (object: Object3D) => void): void { for (const object of this.objects) callback(object); }
  override traverseVisible(_callback: (object: Object3D) => void): void { /* Lights belong to the target Scene. */ }
}

/** Program preparation only: no rendering, texture upload, shadow/depth or private AO passes.
 * Call advance from the owning animation callback, after the old scene's main/mirror draw.
 * Resolve destination quality/time before construction; reset after changing that generation.
 * r184 compile submission is synchronous and can exceed this helper's soft scheduling budget.
 */
export class SceneShaderPreparation {
  private readonly gl: WebGLRenderingContext | WebGL2RenderingContext;
  private readonly lights: Light[] = [];
  private readonly materials = new Set<Material>();
  private readonly drawables: Object3D[] = [];
  private readonly batch = new CompileBatch();
  private readonly queued = new Set<Program>();
  private readonly reflected = new Set<Program>();
  private readonly waiters = new Set<(state: State) => void>();
  private queue: Program[] = [];
  private parallel: KHR_parallel_shader_compile | null = null;
  private signature: string | undefined;
  private phase: 'main' | 'ordinary' | 'reflect' = 'main';
  private preparationState: State = 'pending';
  private failureCode: Failure;
  private deadline = 0;
  private expiryUnchecked: Set<Program> | undefined;
  private target?: WebGLRenderTarget;
  private readonly budget: number;
  private readonly timeout: number;
  private readonly batchSize: number;
  private readonly extraRoots: readonly Object3D[];
  private cursor = 0;
  private submissionCount = 0;
  private maxBatchObjectCount = 0;
  private mainSubmitted = false;
  private ordinarySubmitted = false;
  private submissionMaxMs = 0;
  private reflectionMaxMs = 0;
  private readonly abort = (): void => { this.retire('cancelled'); };
  private readonly contextLost = (): void => { this.fail('context-lost'); };

  constructor(private readonly renderer: WebGLRenderer, private readonly scene: Scene,
    private readonly options: SceneShaderPreparationOptions = {}) {
    this.gl = renderer.getContext();
    this.budget = Math.max(.1, Math.min(8, options.budgetMs ?? 2));
    this.timeout = Math.max(1, options.idleTimeoutMs ?? 5_000);
    this.batchSize = Number.isFinite(options.maxBatchObjects)
      ? Math.max(1, Math.min(1024, Math.floor(options.maxBatchObjects!))) : 64;
    this.extraRoots = [...new Set(options.extraRoots ?? [])];
    options.signal?.addEventListener('abort', this.abort, { once: true });
    renderer.xr.addEventListener('sessionend', this.abort);
    renderer.domElement.addEventListener('webglcontextlost', this.contextLost);
    this.reset();
  }

  get state(): State { return this.preparationState; }
  get pending(): boolean { return this.state === 'pending'; }
  get pendingCount(): number {
    if (!this.pending) return 0;
    const remaining = this.phase === 'reflect' ? 0 : Math.max(1, Math.ceil((this.drawables.length - this.cursor) / this.batchSize));
    const ordinary = this.phase === 'main' && this.options.includeOrdinaryReflection !== false
      ? Math.max(1, Math.ceil(this.drawables.length / this.batchSize)) : 0;
    return this.queue.length + remaining + ordinary;
  }
  get failure(): Failure { return this.failureCode; }
  /** No timer or animation loop. The owning loop must call advance; abort settles immediately. */
  whenSettled(): Promise<State> {
    return this.pending ? new Promise(resolve => { this.waiters.add(resolve); }) : Promise.resolve(this.state);
  }
  get coverage() {
    return { main: this.mainSubmitted, ordinaryReflection: this.ordinarySubmitted,
      parallel: this.parallel !== null, programCount: this.reflected.size, extraRootCount: this.extraRoots.length,
      // These paths require their real owners/cameras/materials; compile(scene) does not visit them.
      shadowDepth: false, privatePasses: false, renderCallbacks: false, background: false, textureUpload: false } as const;
  }
  get timings() { return { submissionMaxMs: this.submissionMaxMs, reflectionMaxMs: this.reflectionMaxMs,
    submissionCount: this.submissionCount, maxBatchObjectCount: this.maxBatchObjectCount,
    batchObjectLimit: this.batchSize, drawableCount: this.drawables.length }; }

  reset(): void {
    if (this.state === 'disposed') return;
    this.retire(this.options.signal?.aborted ? 'cancelled' : 'pending');
    this.failureCode = undefined; this.signature = undefined;
    this.mainSubmitted = false; this.ordinarySubmitted = false;
    this.submissionMaxMs = 0; this.reflectionMaxMs = 0;
    this.submissionCount = 0; this.maxBatchObjectCount = 0;
    this.phase = 'main'; this.cursor = 0;
    if (this.state === 'cancelled') return;
    if (!this.inventory()) { this.fail('foreign-root-lights'); return; }
    try {
      if (this.gl.isContextLost()) { this.fail('context-lost'); return; }
      this.parallel = this.gl.getExtension('KHR_parallel_shader_compile');
    } catch { this.fail('compile-or-reflection'); }
  }

  advance(camera: Camera): void {
    if (this.state === 'failed' || this.state === 'cancelled' || this.state === 'disposed') return;
    if (this.gl.isContextLost()) { this.fail('context-lost'); return; }
    // Without KHR a status/reflection query may block. Never start that work inside XR.
    if (this.renderer.xr.isPresenting && !this.parallel) { this.fail('parallel-unavailable-in-xr'); return; }
    const signature = this.key(camera);
    if (this.signature !== signature) {
      if (this.signature !== undefined) this.reset();
      if (!this.pending) return;
      this.signature = signature;
    }
    if (!this.pending) return;
    try {
      if (!this.environmentsSupported()) { this.fail('environment-conversion'); return; }
      if (this.phase !== 'reflect') {
        const ordinary = this.phase === 'ordinary';
        this.submit(camera, ordinary);
        if (!this.pending) return;
        if (this.gl.isContextLost()) { this.fail('context-lost'); return; }
        if (this.cursor >= this.drawables.length) {
          this.mainSubmitted ||= !ordinary; this.ordinarySubmitted ||= ordinary;
          this.phase = !ordinary && this.options.includeOrdinaryReflection !== false ? 'ordinary' : 'reflect';
          this.cursor = 0;
        }
        // A submission is an indivisible r184 operation; yield even if it happened to be cheap.
        return;
      }
      this.collectPrograms();
      const active = new Set(this.renderer.info.programs ?? []);
      const start = performance.now(), attempts = this.queue.length;
      for (let i = 0; i < attempts; i++) {
        const program = this.queue.shift()!;
        // The old scene may release a material between callbacks; never query a deleted shared handle.
        if (!active.has(program)) { this.expiryUnchecked?.delete(program); continue; }
        if (this.parallel && !this.gl.getProgramParameter(program.program as WebGLProgram,
          this.parallel.COMPLETION_STATUS_KHR)) {
          // Main/ordinary submissions and delayed callbacks are not evidence of
          // a GPU wait. Start the unchanged idle budget only after an actual false.
          const now = performance.now();
          if (this.deadline === 0) this.deadline = now + this.timeout;
          if (now >= this.deadline && this.expiryUnchecked === undefined) {
            this.expiryUnchecked = new Set(this.queue); this.expiryUnchecked.add(program);
          }
          this.expiryUnchecked?.delete(program);
          this.queue.push(program);
          if (performance.now() - start >= this.budget) break;
          continue;
        }
        // r184 getUniforms performs onFirstUse: diagnostics + uniform/attribute reflection.
        // Keep diagnostics enabled and retain its normal renderer callback/logging behavior.
        const before = performance.now();
        program.getUniforms();
        this.reflectionMaxMs = Math.max(this.reflectionMaxMs, performance.now() - before);
        if (!this.pending) return;
        if (this.gl.isContextLost()) { this.fail('context-lost'); return; }
        const diagnostic = (program as Program & { diagnostics?: { runnable: boolean } }).diagnostics;
        if (diagnostic?.runnable === false) { this.fail('shader-diagnostic'); return; }
        this.reflected.add(program); this.deadline = 0; this.expiryUnchecked = undefined;
        break; // At most one potentially expensive first-use reflection per callback.
      }
      if (this.queue.length === 0) {
        this.deadline = 0; this.expiryUnchecked = undefined; this.disposeTarget(); this.setState('ready');
      } else if (this.deadline !== 0 && performance.now() >= this.deadline && this.expiryUnchecked?.size === 0) {
        // Query readiness first: a ready program after a long callback gap is
        // progress. A soft-budget break must give later candidates an opportunity
        // in subsequent callbacks before declaring that no program can progress.
        this.fail('timeout');
      }
    } catch { this.fail('compile-or-reflection'); }
  }

  dispose(): void {
    if (this.state === 'disposed') return;
    this.options.signal?.removeEventListener('abort', this.abort);
    this.renderer.xr.removeEventListener('sessionend', this.abort);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.contextLost);
    this.retire('disposed');
  }

  private inventory(): boolean {
    this.lights.length = 0; this.materials.clear(); this.drawables.length = 0;
    const visited = new Set<Object3D>();
    const instances = new Map<Material, Map<number, number>>();
    const visit = (object: Object3D, fixed = false): void => {
      if (visited.has(object)) return;
      visited.add(object);
      if (object instanceof Light) this.lights.push(object);
      const drawable = object as Object3D & { material?: Material | Material[]; isMesh?: boolean;
        isPoints?: boolean; isLine?: boolean; isSprite?: boolean };
      if (!drawable.isMesh && !drawable.isPoints && !drawable.isLine && !drawable.isSprite) return;
      const material = drawable.material;
      // r184 WebGLPrograms derives instancing variants from color and morph
      // presence. Identical geometry and material preserve the other inputs.
      if (fixed && object instanceof InstancedMesh && material && !Array.isArray(material)) {
        let geometries = instances.get(material);
        if (!geometries) { geometries = new Map(); instances.set(material, geometries); }
        const variant = 1 << ((object.instanceColor ? 1 : 0) + (object.morphTexture ? 2 : 0));
        const compiled = geometries.get(object.geometry.id) ?? 0;
        if (compiled & variant) return;
        geometries.set(object.geometry.id, compiled | variant);
      }
      if (material) this.drawables.push(object);
      if (Array.isArray(material)) material.forEach(value => this.materials.add(value));
      else if (material) this.materials.add(material);
    };
    this.scene.traverse(object => visit(object, this.options.staticInstances));
    // Borrowed rig and monitor nodes can detach independently. Keep each of them.
    let lightFree = true;
    for (const root of this.extraRoots) root.traverse(object => {
      if (visited.has(object)) return;
      if (object instanceof Light) { lightFree = false; return; }
      visit(object);
    });
    return lightFree;
  }

  private environmentsSupported(): boolean {
    const supported = (texture: Texture | null | undefined): boolean => !texture || texture.mapping === CubeUVReflectionMapping;
    if (!supported(this.scene.environment)) return false;
    for (const material of this.materials) {
      if (!supported((material as Material & { envMap?: Texture | null }).envMap)) return false;
    }
    return true;
  }

  private key(camera: Camera): string {
    const renderer = this.renderer, target = renderer.getRenderTarget();
    const xr = (target as (WebGLRenderTarget & { isXRRenderTarget?: boolean }) | null)?.isXRRenderTarget === true;
    const lights = this.lights.map(light => {
      for (let ancestor = light.parent; ancestor; ancestor = ancestor.parent) if (!ancestor.visible) return '0';
      return light.visible && light.layers.test(camera.layers) ? `${light.type}/${Number(light.castShadow)}` : '0';
    }).join(',');
    // Global outputSpace is also part of r184's cache key, even for ordinary RTs.
    return [target ? (xr ? 'xr' : 'ordinary') : 'default', target?.texture.colorSpace ?? '',
      renderer.outputColorSpace, renderer.toneMapping, renderer.shadowMap.enabled, renderer.shadowMap.type,
      camera.layers.mask, lights].join(':');
  }

  private submit(camera: Camera, ordinary: boolean): void {
    const next = Math.min(this.drawables.length, this.cursor + this.batchSize);
    this.batch.objects = this.drawables.slice(this.cursor, next).filter(object => {
      for (let ancestor: Object3D | null = object; ancestor; ancestor = ancestor.parent)
        if (ancestor === this.scene || this.extraRoots.includes(ancestor)) return true;
      return false;
    });
    const renderer = this.renderer, state = saveRendererCaptureState(renderer);
    const shadow = { enabled: renderer.shadowMap.enabled, type: renderer.shadowMap.type,
      needsUpdate: renderer.shadowMap.needsUpdate };
    const globals = { tone: renderer.toneMapping, exposure: renderer.toneMappingExposure,
      output: renderer.outputColorSpace, autoClear: renderer.autoClear };
    const sides = new Map<Material, Material['side']>();
    for (const object of this.batch.objects) {
      const material = (object as Object3D & { material: Material | Material[] }).material;
      for (const value of Array.isArray(material) ? material : [material]) sides.set(value, value.side);
    }
    const before = performance.now();
    try {
      if (ordinary) {
        this.target ??= new WebGLRenderTarget(1, 1, { depthBuffer: false, stencilBuffer: false });
        renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
        // Do not change global tone/output: r184 derives NoToneMapping/workingSpace from this ordinary RT.
        renderer.setRenderTarget(this.target);
      }
      renderer.compile(this.batch, camera, this.scene);
      this.cursor = next; this.submissionCount++;
      this.maxBatchObjectCount = Math.max(this.maxBatchObjectCount, this.batch.objects.length);
      // compileAsync watches only material.currentProgram; info.programs includes both DoubleSide variants.
      this.collectPrograms();
    } finally {
      this.submissionMaxMs = Math.max(this.submissionMaxMs, performance.now() - before);
      for (const [material, side] of sides) material.side = side;
      renderer.toneMapping = globals.tone; renderer.toneMappingExposure = globals.exposure;
      renderer.outputColorSpace = globals.output; renderer.autoClear = globals.autoClear;
      renderer.shadowMap.enabled = shadow.enabled; renderer.shadowMap.type = shadow.type;
      renderer.shadowMap.needsUpdate = shadow.needsUpdate;
      restoreRendererCaptureState(renderer, state);
      this.batch.objects = [];
    }
  }

  private collectPrograms(): void {
    if (!this.pending) return;
    for (const program of this.renderer.info.programs ?? []) {
      if (!this.queued.has(program)) { this.queued.add(program); this.queue.push(program); this.expiryUnchecked?.add(program); }
    }
  }
  private disposeTarget(): void { this.target?.dispose(); this.target = undefined; }
  private retire(state: State): void {
    this.deadline = 0; this.expiryUnchecked = undefined; this.queue = []; this.batch.objects = []; this.queued.clear(); this.reflected.clear(); this.disposeTarget(); this.setState(state);
  }
  private setState(state: State): void {
    this.preparationState = state;
    if (state !== 'pending') {
      for (const resolve of this.waiters) resolve(state);
      this.waiters.clear();
    }
  }
  private fail(reason: Exclude<Failure, undefined>): void { this.retire('failed'); this.failureCode = reason; }
}
