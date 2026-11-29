import { BoxGeometry, Group, Material, Matrix4, Mesh, MeshBasicMaterial, MeshStandardMaterial, Object3D, Quaternion, Texture, Vector3,
  type BufferGeometry, type WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CONTROLLER_ASSET_MANIFEST_URL, resolveControllerAsset, validateControllerAssetManifest, validateControllerProfile,
  type ControllerAssetManifest, type ControllerProfileAsset, type ControllerVisualResponse } from './ImmersiveControllerAssets';
import { controllerEnvironmentIntensity, ImmersiveModelLighting, type ControllerLightingIO } from './ImmersiveModelLighting';

interface Animation {
  readonly plan: ControllerVisualResponse;
  readonly value: Object3D;
  readonly min?: Object3D;
  readonly max?: Object3D;
}
interface ModelRecord {
  readonly source: XRInputSource;
  readonly group: Group;
  readonly generation: number;
  readonly abort: AbortController;
  readonly gripMatrix: Matrix4;
  readonly actualEyeDraws: number[];
  readonly drawnAtFrame: number[];
  state: 'loading' | 'ready' | 'failed' | 'unsupported';
  descriptor?: ControllerProfileAsset;
  scene?: Group;
  animations: Animation[];
}
export interface ControllerModelIO {
  readonly fetch: typeof fetch;
  readonly parse: (data: ArrayBuffer, path: string) => Promise<Group>;
}
export interface ControllerModelProbeRequest {
  readonly request: number;
  readonly side: 'left' | 'right';
  readonly response: string;
}
/** The probe accepts manifest response IDs, never arbitrary scene-node names. */
export function readControllerModelProbeRequest(value: unknown): ControllerModelProbeRequest | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>;
  const keys = Object.keys(item);
  if (keys.length !== 3 || keys.some(key => key !== 'request' && key !== 'side' && key !== 'response')
    || !Number.isSafeInteger(item.request) || typeof item.request !== 'number' || item.request < 0
    || (item.side !== 'left' && item.side !== 'right') || typeof item.response !== 'string' || !item.response.length || item.response.length > 64) return null;
  return { request: item.request, side: item.side, response: item.response };
}
export function readControllerResourceProbeRequest(value: unknown): { readonly request: number; readonly kind: 'resources' } | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const item = value as Record<string, unknown>, keys = Object.keys(item);
  if (keys.length !== 2 || keys.some(key => key !== 'request' && key !== 'kind') || item.kind !== 'resources'
    || typeof item.request !== 'number' || !Number.isSafeInteger(item.request) || item.request < 0) return null;
  return { request: item.request, kind: 'resources' };
}
const clamp = (value: number, low: number, high: number) => Number.isFinite(value) ? Math.max(low, Math.min(high, value)) : 0;
// Display-only bodies must not block world picking rays that originate at the controllers.
const displayOnlyRaycast: Mesh['raycast'] = () => undefined;

/** Mirrors the profile response semantics; thumbstick XY is bounded to its physical circle. */
export function controllerResponseValue(plan: ControllerVisualResponse, pad: Gamepad | undefined): number | boolean {
  const indices = plan.gamepadIndices;
  const button = indices.button === undefined ? undefined : pad?.buttons[indices.button];
  const value = clamp(button?.value ?? 0, 0, 1);
  let x = clamp(indices.xAxis === undefined ? 0 : pad?.axes[indices.xAxis] ?? 0, -1, 1);
  let y = clamp(indices.yAxis === undefined ? 0 : pad?.axes[indices.yAxis] ?? 0, -1, 1);
  // Same component thresholds as the pinned motion-controller profile runtime.
  const state = button?.pressed || value === 1 ? 'pressed' : button?.touched || value > .05 || Math.abs(x) > .1 || Math.abs(y) > .1 ? 'touched' : 'default';
  const active = plan.states.includes(state);
  if (plan.componentProperty === 'state') return plan.valueNodeProperty === 'visibility' ? active : Number(active);
  if (plan.componentProperty === 'button') return active ? value : 0;
  const length = Math.hypot(x, y); if (length > 1) { x /= length; y /= length; }
  return active ? ((plan.componentProperty === 'xAxis' ? x : y) + 1) / 2 : .5;
}

/** No retained GPU model cache. Every loaded scene is owned by exactly one source generation. */
export class ImmersiveControllerModels {
  private readonly records = new Map<XRInputSource, ModelRecord>();
  private readonly lighting: ImmersiveModelLighting;
  private readonly loader = new GLTFLoader();
  private readonly io: ControllerModelIO;
  private manifest?: Promise<ControllerAssetManifest>;
  private readonly profiles = new Map<string, Promise<void>>();
  private readonly metadataAbort = new AbortController();
  private generation = 0;
  private frameId = 0;
  private disposed = false;
  private readonly position = new Vector3();
  private readonly orientation = new Quaternion();

  constructor(private readonly rig: Group, private readonly renderer: WebGLRenderer, io?: ControllerModelIO, lightingIO?: ControllerLightingIO) {
    this.lighting = new ImmersiveModelLighting(renderer, texture => {
      for (const record of this.records.values()) if (record.scene && record.descriptor) {
        this.applyEnvironment(record.scene, record.descriptor.profileId, texture);
      }
    }, lightingIO);
    this.io = io ?? { fetch: (input, init) => fetch(input, init), parse: async (data, path) => (await this.loader.parseAsync(data, path)).scene };
  }
  prepare(): Promise<void> { return this.lighting.prepare(); }
  private applyEnvironment(scene: Group, profile: string, texture: Texture): void {
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return;
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (material instanceof MeshStandardMaterial) {
          material.envMap = texture; material.envMapIntensity = controllerEnvironmentIntensity(profile); material.needsUpdate = true;
        }
      }
    });
  }
  private readManifest(): Promise<ControllerAssetManifest> {
    return this.manifest ??= this.io.fetch(CONTROLLER_ASSET_MANIFEST_URL, { signal: this.metadataAbort.signal })
      .then(response => { if (!response.ok) throw new Error('Controller descriptor unavailable'); return response.json() as Promise<unknown>; })
      .then(validateControllerAssetManifest).catch(() => { this.manifest = undefined; throw new Error('Controller descriptor unavailable'); });
  }
  private validateProfile(descriptor: ControllerProfileAsset): Promise<void> {
    let pending = this.profiles.get(descriptor.profileId);
    if (!pending) {
      pending = this.io.fetch(`/xr-controllers/${descriptor.profilePath}`, { signal: this.metadataAbort.signal })
        .then(response => { if (!response.ok) throw new Error('Controller profile unavailable'); return response.json() as Promise<unknown>; })
        .then(value => validateControllerProfile(value, descriptor));
      this.profiles.set(descriptor.profileId, pending);
      void pending.catch(() => { if (this.profiles.get(descriptor.profileId) === pending) this.profiles.delete(descriptor.profileId); });
    }
    return pending;
  }
  private current(record: ModelRecord): boolean { return !this.disposed && this.records.get(record.source) === record && !record.abort.signal.aborted; }
  private async load(record: ModelRecord): Promise<void> {
    let scene: Group | undefined;
    try {
      const manifest = await this.readManifest();
      if (!this.current(record)) return;
      const descriptor = resolveControllerAsset(manifest, record.source);
      if (!descriptor) { record.state = 'unsupported'; return; }
      record.descriptor = descriptor;
      await this.validateProfile(descriptor);
      if (!this.current(record)) return;
      const side = record.source.handedness;
      if (side !== 'left' && side !== 'right') return;
      const layout = descriptor.layouts[side];
      const url = `/xr-controllers/${layout.assetPath}`;
      const response = await this.io.fetch(url, { signal: record.abort.signal });
      if (!response.ok) throw new Error('Controller asset unavailable');
      const data = await response.arrayBuffer();
      if (!this.current(record)) return;
      if (data.byteLength !== layout.rawBytes) throw new Error('Controller asset size mismatch');
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
      const hash = [...digest].map(value => value.toString(16).padStart(2, '0')).join('');
      if (hash !== layout.sha256) throw new Error('Controller asset digest mismatch');
      if (!this.current(record)) return;
      scene = await this.io.parse(data, url.slice(0, url.lastIndexOf('/') + 1));
      if (!this.current(record)) { this.disposeScene(scene); return; }
      const animations = layout.animationPlan.map(plan => {
        const value = scene!.getObjectByName(plan.valueNodeName);
        const min = plan.minNodeName ? scene!.getObjectByName(plan.minNodeName) : undefined;
        const max = plan.maxNodeName ? scene!.getObjectByName(plan.maxNodeName) : undefined;
        if (!value || (plan.valueNodeProperty === 'transform' && (!min || !max))) throw new Error('Controller animation nodes unavailable');
        return { plan, value, min, max };
      });
      if (this.lighting.texture) this.applyEnvironment(scene, descriptor.profileId, this.lighting.texture);
      // Geometry/textures remain source-owned; sharing between material slots is disposed once.
      scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        object.raycast = displayOnlyRaycast;
        object.onAfterRender = (renderer, _scene, camera) => {
          if (!this.current(record) || !renderer.xr.isPresenting || !record.group.visible) return;
          const target = renderer.getRenderTarget();
          if (target && (!('isXRRenderTarget' in target) || target.isXRRenderTarget !== true)) return;
          const eyes = renderer.xr.getCamera().cameras;
          const eye = eyes.indexOf(camera as typeof eyes[number]);
          if (eye < 0) return;
          record.actualEyeDraws[eye] = (record.actualEyeDraws[eye] ?? 0) + 1; record.drawnAtFrame[eye] = this.frameId;
        };
      });
      record.scene = scene; record.animations = animations; record.group.add(scene); record.state = 'ready';
    } catch {
      if (scene && scene !== record.scene) this.disposeScene(scene);
      if (this.current(record)) {
        record.state = 'failed';
        // A visibly simple wire proxy preserves a pose cue without claiming a device likeness.
        const proxy = new Mesh(new BoxGeometry(.025, .09, .035), new MeshBasicMaterial({ color: 0xbdd5d0, wireframe: true }));
        proxy.raycast = displayOnlyRaycast;
        const scene = new Group(); scene.add(proxy); record.scene = scene; record.group.add(scene);
      }
    }
  }
  update(frame: XRFrame, reference: XRReferenceSpace, frameId: number, admittedSources: readonly XRInputSource[]): void {
    this.frameId = frameId;
    const present = new Set<XRInputSource>(), sides = new Set<XRHandedness>();
    const connected = new Set(frame.session.inputSources);
    for (const source of admittedSources) {
      // none, gaze and hand tracking have no controller asset; reject before any URL fetch.
      if (!connected.has(source) || source.hand || source.targetRayMode !== 'tracked-pointer' || !source.gripSpace
        || (source.handedness !== 'left' && source.handedness !== 'right')) continue;
      if (sides.has(source.handedness)) continue;
      sides.add(source.handedness);
      present.add(source);
      let record = this.records.get(source);
      if (!record) {
        const group = new Group(); group.name = 'xr-controller-model'; group.matrixAutoUpdate = false; group.visible = false;
        this.rig.add(group);
        record = { source, group, generation: ++this.generation, abort: new AbortController(), gripMatrix: new Matrix4(),
          actualEyeDraws: [], drawnAtFrame: [], state: 'loading', animations: [] };
        this.records.set(source, record); void this.load(record);
      }
      const pose = frame.getPose(source.gripSpace, reference);
      const skip = 'skipRendering' in source && source.skipRendering === true;
      record.group.visible = Boolean(pose && !pose.emulatedPosition && !skip && record.scene);
      if (!pose || pose.emulatedPosition) continue;
      record.group.matrix.fromArray(pose.transform.matrix); record.group.matrixWorldNeedsUpdate = true;
      record.group.updateWorldMatrix(true, true); record.gripMatrix.copy(record.group.matrixWorld);
      for (const { plan, value, min, max } of record.animations) {
        const response = controllerResponseValue(plan, source.gamepad?.mapping === 'xr-standard' ? source.gamepad : undefined);
        if (plan.valueNodeProperty === 'visibility') value.visible = Boolean(response);
        else if (typeof response === 'number' && min && max) {
          this.position.lerpVectors(min.position, max.position, response); this.orientation.slerpQuaternions(min.quaternion, max.quaternion, response);
          value.position.copy(this.position); value.quaternion.copy(this.orientation);
        }
      }
    }
    for (const [source, record] of this.records) if (!present.has(source)) this.remove(record);
  }
  removeSources(sources: readonly XRInputSource[]): void { for (const source of sources) { const record = this.records.get(source); if (record) this.remove(record); } }
  hide(): void { for (const record of this.records.values()) record.group.visible = false; }
  reset(): void { for (const record of this.records.values()) this.remove(record); }
  private remove(record: ModelRecord): void {
    this.records.delete(record.source); record.abort.abort(); record.group.removeFromParent();
    if (record.scene) this.disposeScene(record.scene); record.animations = [];
  }
  private disposeScene(scene: Group): void {
    const geometry = new Set<BufferGeometry>(), materials = new Set<Material>(), textures = new Set<Texture>();
    scene.traverse(object => {
      if (!(object instanceof Mesh)) return;
      object.onAfterRender = () => undefined; geometry.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        materials.add(material);
        for (const value of Object.values(material)) if (value instanceof Texture && value !== this.lighting.texture) textures.add(value);
      }
    });
    for (const item of geometry) item.dispose(); for (const item of materials) item.dispose();
    for (const texture of textures) { texture.dispose();
      const data: unknown = texture.source.data;
      if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) data.close();
    }
    scene.removeFromParent();
  }
  diagnostics() {
    return [...this.records.values()].map(record => ({ side: record.source.handedness, assetState: record.state,
      profile: record.descriptor?.profileId, representation: record.state === 'failed' ? 'primitive-proxy' : record.descriptor?.representation,
      gripMatrix: [...record.gripMatrix.elements], modelMatrix: [...record.group.matrixWorld.elements], visible: record.group.visible,
      actualEyeDraws: [...record.actualEyeDraws], drawnAtFrame: [...record.drawnAtFrame], assetGeneration: record.generation,
      envMapIntensity: record.descriptor ? controllerEnvironmentIntensity(record.descriptor.profileId) : undefined }));
  }
  /** Request-only inspection of loaded GLTF nodes; no per-frame animation snapshots are retained. */
  probe(side: 'left' | 'right', response: string) {
    const record = [...this.records.values()].find(item => item.source.handedness === side);
    if (!record || !this.current(record) || record.state !== 'ready' || !record.scene || !record.descriptor) return null;
    const plan = record.descriptor.layouts[side].animationPlan.find(item => item.response === response);
    if (!plan) return null;
    const scene = record.scene;
    const snapshot = (name: string | undefined) => {
      const node = name ? scene.getObjectByName(name) : undefined;
      return node ? { position: node.position.toArray(), quaternion: node.quaternion.toArray(), visible: node.visible,
        parentMatrixWorld: node.parent ? [...node.parent.matrixWorld.elements] : null } : null;
    };
    return { side, profile: record.descriptor.profileId, generation: record.generation, state: record.state,
      response: plan.response, valueNodeProperty: plan.valueNodeProperty, sceneRootId: scene.id,
      groupVisible: record.group.visible, actualEyeDraws: [...record.actualEyeDraws], drawnAtFrame: [...record.drawnAtFrame],
      modelMatrix: [...record.group.matrixWorld.elements], sceneRootMatrix: [...scene.matrix.elements],
      value: snapshot(plan.valueNodeName), min: snapshot(plan.minNodeName), max: snapshot(plan.maxNodeName) };
  }
  get status(): string {
    if ([...this.records.values()].some(record => record.state === 'failed')) return 'コントローラーの形状を読み込めませんでした。簡易表示とポインターで操作できます。';
    if ([...this.records.values()].some(record => record.state === 'loading')) return 'コントローラーの形状を準備しています。ポインターは操作できます。';
    if (this.records.size && this.lighting.read().state === 'failed') return 'コントローラー用の照明を準備できませんでした。ポインターは操作できます。';
    return this.representationNotice;
  }
  get representationNotice(): string {
    if ([...this.records.values()].some(record => record.state === 'failed')) return 'コントローラーは読み込みに失敗したため、簡易形状で表示しています。';
    if ([...this.records.values()].some(record => record.state === 'ready' && record.descriptor?.representation === 'generic-proxy'))
      return 'コントローラーは機器固有ではない共通の形状で表示しています。ボタンと移動は接続した機器の対応する操作を使います。';
    return '';
  }
  resourceDiagnostics() {
    const geometries = new Set<BufferGeometry>(), materials = new Set<Material>(), textures = new Set<Texture>();
    let activeRoots = 0;
    for (const record of this.records.values()) if (record.scene) {
      activeRoots++;
      record.scene.traverse(object => {
        if (!(object instanceof Mesh)) return;
        geometries.add(object.geometry);
        for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
          materials.add(material);
          for (const value of Object.values(material)) if (value instanceof Texture && value !== this.lighting.texture) textures.add(value);
        }
      });
    }
    return { liveSources: this.records.size, retainedModelCache: 0, retainedProfileDescriptors: this.profiles.size,
      owned: { activeRoots, geometries: geometries.size, materials: materials.size, textures: textures.size },
      renderer: this.renderer.info ? { memory: { ...this.renderer.info.memory }, renderCalls: this.renderer.info.render.calls } : undefined,
      lighting: this.lighting.read() };
  }
  /** Count-only whitelist for opted-in requests, including after session teardown. */
  probeResources() {
    const snapshot = this.resourceDiagnostics();
    const { liveSources, retainedModelCache, owned } = snapshot, sharedIblTargets = snapshot.lighting.retainedTargets;
    if (![liveSources, retainedModelCache, owned.activeRoots, owned.geometries, owned.materials, owned.textures, sharedIblTargets]
      .every(value => Number.isSafeInteger(value) && value >= 0)) return null;
    return { liveSources, retainedModelCache, owned: { activeRoots: owned.activeRoots, geometries: owned.geometries,
      materials: owned.materials, textures: owned.textures }, sharedIblTargets };
  }
  dispose(): void { this.disposed = true; this.metadataAbort.abort(); this.reset(); this.profiles.clear(); this.manifest = undefined; this.lighting.dispose(); }
}
