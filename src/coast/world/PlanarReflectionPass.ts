import { Matrix4, Plane, PerspectiveCamera, Quaternion, Vector3, Vector4, WebGLRenderTarget, HalfFloatType, UnsignedByteType, LinearFilter, LinearMipmapLinearFilter,
  type Object3D, type Scene, type Texture, type WebGLRenderer } from 'three';

const activePasses = new WeakSet<WebGLRenderer>();
const BIAS = new Matrix4().set(.5, 0, 0, .5, 0, .5, 0, .5, 0, 0, .5, .5, 0, 0, 0, 1);

const rendererFrames = new WeakMap<WebGLRenderer, number>();
/** Called once by the owning main animation callback, never by nested reflection/depth renders. */
export function beginRendererCaptureFrame(renderer: WebGLRenderer): number {
  const frame = (rendererFrames.get(renderer) ?? 0) + 1;
  rendererFrames.set(renderer, frame); return frame;
}
export function getRendererCaptureFrame(renderer: WebGLRenderer): number | undefined { return rendererFrames.get(renderer); }

export interface RendererCaptureState {
  readonly target: WebGLRenderTarget | null;
  readonly cube: number;
  readonly mip: number;
  readonly viewport: Vector4;
  readonly scissor: Vector4;
  readonly currentViewport: Vector4;
  readonly actualViewport: Vector4;
  readonly actualScissor: Vector4;
  readonly actualScissorTest: boolean;
  readonly scissorTest: boolean;
  readonly depthMask: boolean;
  readonly xrEnabled: boolean;
  readonly shadowAutoUpdate: boolean;
}
export function saveRendererCaptureState(renderer: WebGLRenderer): RendererCaptureState {
  const gl = renderer.getContext();
  const target = renderer.getRenderTarget(), cube = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
  const viewport = renderer.getViewport(new Vector4()), scissor = renderer.getScissor(new Vector4());
  const currentViewport = renderer.getCurrentViewport(new Vector4());
  const actualViewport = new Vector4().fromArray(gl.getParameter(gl.VIEWPORT));
  const actualScissor = new Vector4().fromArray(gl.getParameter(gl.SCISSOR_BOX));
  const actualScissorTest = gl.getParameter(gl.SCISSOR_TEST) as boolean;
  const scissorTest = renderer.getScissorTest(), depthMask = gl.getParameter(gl.DEPTH_WRITEMASK) as boolean;
  const xrEnabled = renderer.xr.enabled, shadowAutoUpdate = renderer.shadowMap.autoUpdate;
  return { target, cube, mip, viewport, scissor, currentViewport, actualViewport, actualScissor,
    actualScissorTest, scissorTest, depthMask, xrEnabled, shadowAutoUpdate };
}
export function restoreRendererCaptureState(renderer: WebGLRenderer, state: RendererCaptureState): void {
  const { target, cube, mip, viewport, scissor, currentViewport, actualViewport, actualScissor,
    actualScissorTest, scissorTest, depthMask, xrEnabled, shadowAutoUpdate } = state;
  renderer.xr.enabled = xrEnabled; renderer.shadowMap.autoUpdate = shadowAutoUpdate;
  renderer.setViewport(viewport); renderer.setScissor(scissor); renderer.setScissorTest(scissorTest);
  if (target) {
    // setRenderTarget restores Three's current viewport separately from its public viewport.
    // Preserve the target's own full-layer settings while restoring the active eye's cached state.
    const targetViewport = target.viewport.clone(), targetScissor = target.scissor.clone(), targetTest = target.scissorTest;
    try {
      target.viewport.copy(currentViewport); target.scissor.copy(actualScissor); target.scissorTest = actualScissorTest;
      renderer.setRenderTarget(target, cube, mip);
    } finally {
      target.viewport.copy(targetViewport); target.scissor.copy(targetScissor); target.scissorTest = targetTest;
    }
  } else renderer.setRenderTarget(null, cube, mip);
  renderer.state.viewport(actualViewport); renderer.state.scissor(actualScissor); renderer.state.setScissorTest(actualScissorTest);
  renderer.state.buffers.depth.setMask(depthMask);
}

/** Same planar mirror and oblique near-plane construction as Three 0.184.0 Reflector.
 * The texture matrix retains the source eye's asymmetric projection before clipping. */
export function updatePlanarReflectionCamera(source: PerspectiveCamera, surface: Matrix4,
  mirror: PerspectiveCamera, textureMatrix: Matrix4, clipBias = .0007): boolean {
  if (!source.matrixWorld.elements.every(Number.isFinite) || !source.projectionMatrix.elements.every(Number.isFinite)
    || !surface.elements.every(Number.isFinite)) return false;
  const point = new Vector3().setFromMatrixPosition(surface);
  const normal = new Vector3(0, 0, 1).transformDirection(surface);
  const eye = new Vector3().setFromMatrixPosition(source.matrixWorld);
  const signedDistance = normal.dot(eye.clone().sub(point));
  if (!(signedDistance > .00001)) return false;
  mirror.position.copy(eye).addScaledVector(normal, -2 * signedDistance);
  const direction = new Vector3(0, 0, -1).transformDirection(source.matrixWorld).reflect(normal);
  mirror.up.set(0, 1, 0).transformDirection(source.matrixWorld).reflect(normal);
  mirror.lookAt(mirror.position.clone().add(direction));
  mirror.near = source.near; mirror.far = source.far; mirror.layers.mask = source.layers.mask;
  mirror.updateMatrixWorld(true);
  mirror.projectionMatrix.copy(source.projectionMatrix);
  textureMatrix.copy(BIAS).multiply(mirror.projectionMatrix).multiply(mirror.matrixWorldInverse).multiply(surface);
  const plane = new Plane().setFromNormalAndCoplanarPoint(normal, point).applyMatrix4(mirror.matrixWorldInverse);
  const clip = new Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
  const projection = mirror.projectionMatrix.elements;
  const q = new Vector4((Math.sign(clip.x) + projection[8]) / projection[0],
    (Math.sign(clip.y) + projection[9]) / projection[5], -1, (1 + projection[10]) / projection[14]);
  const divisor = clip.dot(q);
  if (!Number.isFinite(divisor) || Math.abs(divisor) < 1e-8) return false;
  clip.multiplyScalar(2 / divisor);
  projection[2] = clip.x; projection[6] = clip.y; projection[10] = clip.z + 1 - clipBias; projection[14] = clip.w;
  mirror.projectionMatrixInverse.copy(mirror.projectionMatrix).invert();
  return mirror.projectionMatrix.elements.every(Number.isFinite);
}

interface Capture {
  readonly target: WebGLRenderTarget;
  readonly camera: PerspectiveCamera;
  readonly textureMatrix: Matrix4;
  readonly sourceWorld: Matrix4;
  readonly sourceProjection: Matrix4;
  readonly surfaceWorld: Matrix4;
  revision?: number;
  frame?: number;
  valid: boolean;
  temporal: boolean;
  session?: XRSession | null;
  used: number;
}
export interface PlanarReflectionTargetOptions { readonly mipmaps?: boolean; }
export interface PlanarReflectionCaptureOptions {
  readonly hidden?: readonly Object3D[];
  /** Entry state captured locally for this eye/callback. Each pass must restore it
   * before reuse; the caller must not retain it across eyes, frames or state changes. */
  readonly restorationState?: RendererCaptureState;
  /** The caller is inside the main draw, after scene matrices have already been updated. */
  readonly worldMatricesCurrent?: boolean;
  /** Opt-in temporal reuse for Light. Revision is a content generation, not a frame/time counter. */
  readonly cache?: { readonly width: number; readonly height: number; readonly refresh: boolean };
}

export interface PlanarReflectionRefreshPolicy {
  readonly positionThresholdSquared: number;
  readonly rotationDotThreshold?: number;
  readonly movementIntervalSeconds?: number;
  readonly maximumAgeSeconds?: number;
}

/** Tracks the last actual capture, never a cache hit, independently for each consumer eye. */
export class PlanarReflectionRefreshState {
  private updatedAt = -Infinity;
  private readonly position = new Vector3();
  private readonly rotation = new Quaternion();
  private readonly currentPosition = new Vector3();
  private readonly currentRotation = new Quaternion();
  needsUpdate(source: PerspectiveCamera, seconds: number, policy: PlanarReflectionRefreshPolicy): boolean {
    if (!Number.isFinite(this.updatedAt) || seconds < this.updatedAt) return true;
    this.currentPosition.setFromMatrixPosition(source.matrixWorld);
    this.currentRotation.setFromRotationMatrix(source.matrixWorld);
    const moved = this.position.distanceToSquared(this.currentPosition) >= policy.positionThresholdSquared
      || (policy.rotationDotThreshold !== undefined && Math.abs(this.rotation.dot(this.currentRotation)) <= policy.rotationDotThreshold);
    const age = seconds - this.updatedAt;
    return (policy.maximumAgeSeconds !== undefined && age >= policy.maximumAgeSeconds)
      || (moved && age >= (policy.movementIntervalSeconds ?? 0));
  }
  didUpdate(source: PerspectiveCamera, seconds: number): void {
    this.position.setFromMatrixPosition(source.matrixWorld);
    this.rotation.setFromRotationMatrix(source.matrixWorld);
    this.updatedAt = seconds;
  }
}
export interface PlanarReflectionImage {
  readonly texture: Texture;
  readonly matrix: Matrix4;
  readonly updated: boolean;
}

/** A capture belongs to one eye, never to the rig's union camera. No eye image is reused for another eye.
 * Owned GL/XR/visibility state is cleaned up on failure, then the failure is rethrown.
 * Three's internal render stacks cannot be recovered here; a failed render must end the current render lifecycle. */
export class PlanarReflectionPass {
  private readonly captures = new Map<PerspectiveCamera, Capture>();
  private readonly validationCamera = new PerspectiveCamera();
  private readonly validationMatrix = new Matrix4();
  private renderer?: WebGLRenderer;
  private disposed = false;
  private sequence = 0;
  private readonly width: number;
  private readonly height: number;
  private readonly clipBias: number;
  private readonly targetOptions: PlanarReflectionTargetOptions;
  constructor(width: number, height: number, clipBias = .0007, targetOptions: PlanarReflectionTargetOptions = {}) {
    this.width = width; this.height = height; this.clipBias = clipBias; this.targetOptions = targetOptions;
  }
  private readonly invalidate = (): void => {
    for (const capture of this.captures.values()) capture.target.dispose();
    this.captures.clear();
  };
  static active(renderer: WebGLRenderer): boolean { return activePasses.has(renderer); }
  capture(renderer: WebGLRenderer, scene: Scene, source: PerspectiveCamera, surface: Object3D,
    revision: number, options: PlanarReflectionCaptureOptions = {}): PlanarReflectionImage | undefined {
    if (this.disposed || activePasses.has(renderer)) return;
    if (this.renderer && this.renderer !== renderer) throw new Error('Reflection pass cannot change renderer ownership');
    if (!this.renderer) {
      this.renderer = renderer;
      renderer.domElement.addEventListener('webglcontextlost', this.invalidate);
      renderer.domElement.addEventListener('webglcontextrestored', this.invalidate);
    }
    const gl = renderer.getContext();
    if (gl.isContextLost()) { this.invalidate(); return; }
    const cache = options.cache;
    const width = cache?.width ?? this.width, height = cache?.height ?? this.height;
    // Temporal images are meaningful only for the actual current eye and a valid reflecting view.
    // Validate into scratch matrices so reuse cannot reproject an old image with a new pose.
    if (!Number.isInteger(width) || width < 1 || !Number.isInteger(height) || height < 1
      || (cache && !(source instanceof PerspectiveCamera))
      || (cache && renderer.xr.isPresenting && !renderer.xr.getCamera().cameras.some(eye => eye === source))
      || (cache && !updatePlanarReflectionCamera(source, surface.matrixWorld, this.validationCamera, this.validationMatrix, this.clipBias))) return;
    let capture = this.captures.get(source);
    if (!capture) {
      // Keep only the two current XR eye images; the existing desktop Reflector owns its separate target.
      if (this.captures.size >= 2) {
        const oldest = [...this.captures.entries()].sort((a, b) => a[1].used - b[1].used)[0];
        oldest[1].target.dispose(); this.captures.delete(oldest[0]);
      }
      capture = { target: new WebGLRenderTarget(width, height, { samples: 0,
        type: renderer.extensions.has('EXT_color_buffer_float') ? HalfFloatType : UnsignedByteType,
        generateMipmaps: this.targetOptions.mipmaps ?? false,
        minFilter: this.targetOptions.mipmaps ? LinearMipmapLinearFilter : LinearFilter }),
      camera: new PerspectiveCamera(), textureMatrix: new Matrix4(), sourceWorld: new Matrix4(),
      sourceProjection: new Matrix4(), surfaceWorld: new Matrix4(), valid: false, temporal: false, used: 0 };
      this.captures.set(source, capture);
    }
    capture.used = ++this.sequence;
    // XRFrame objects may be reused by a runtime. The owning animation callback supplies this epoch.
    // Without that boundary, conservatively recapture rather than infer a frame from wall-clock time.
    const frame = getRendererCaptureFrame(renderer);
    // Three keeps its eye camera objects when a session ends. Their image may not outlive
    // that session even when the next runtime supplies identical optics and tracking.
    const session = cache ? renderer.xr.getSession() : undefined;
    if (capture.temporal !== Boolean(cache) || (cache && capture.session !== session)) capture.valid = false;
    const sizeChanged = capture.target.width !== width || capture.target.height !== height;
    if (sizeChanged) { capture.target.setSize(width, height); capture.valid = false; }
    const compatible = capture.valid && capture.revision === revision
      && capture.sourceProjection.equals(source.projectionMatrix) && capture.surfaceWorld.equals(surface.matrixWorld);
    if (cache && compatible && !cache.refresh) {
      return { texture: capture.target.texture, matrix: capture.textureMatrix, updated: false };
    }
    const cacheable = !renderer.xr.isPresenting || frame !== undefined;
    if (cacheable && capture.valid && capture.frame === frame && capture.revision === revision && capture.sourceWorld.equals(source.matrixWorld)
      && capture.sourceProjection.equals(source.projectionMatrix) && capture.surfaceWorld.equals(surface.matrixWorld)) {
      return { texture: capture.target.texture, matrix: capture.textureMatrix, updated: false };
    }
    capture.valid = false;
    if (!updatePlanarReflectionCamera(source, surface.matrixWorld, capture.camera, capture.textureMatrix, this.clipBias)) return;
    const state = options.restorationState ?? saveRendererCaptureState(renderer);
    const matrixWorldAutoUpdate = scene.matrixWorldAutoUpdate;
    // Head-locked UI is a separate presentation surface, not scenery reflected by a world mirror.
    const overlays: Object3D[] = [];
    // A hidden ancestor already excludes its descendants from the capture; do not scan dormant world LOD trees.
    scene.traverseVisible(object => {
      if (object.renderOrder < 9000 || !('material' in object)) return;
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (materials.some(material => material && material.depthTest === false)) overlays.push(object);
    });
    const objects = [...new Set([surface, ...(options.hidden ?? []), ...overlays])].map(object => ({ object, visible: object.visible }));
    activePasses.add(renderer);
    try {
      for (const entry of objects) entry.object.visible = false;
      renderer.xr.enabled = false; renderer.shadowMap.autoUpdate = false;
      // Actual per-eye object draws happen after the main scene update; repeating that traversal is unnecessary.
      // Keep the mirrored camera's own update enabled, and require an explicit caller guarantee for the scene.
      if (options.worldMatricesCurrent) scene.matrixWorldAutoUpdate = false;
      renderer.setRenderTarget(capture.target); renderer.setViewport(0, 0, width, height);
      renderer.setScissor(0, 0, width, height); renderer.setScissorTest(false);
      renderer.state.buffers.depth.setMask(true);
      if (!renderer.autoClear) renderer.clear();
      renderer.render(scene, capture.camera);
      capture.sourceWorld.copy(source.matrixWorld); capture.sourceProjection.copy(source.projectionMatrix);
      capture.surfaceWorld.copy(surface.matrixWorld); capture.frame = frame; capture.revision = revision; capture.temporal = Boolean(cache); capture.session = session; capture.valid = true;
      return { texture: capture.target.texture, matrix: capture.textureMatrix, updated: true };
    } finally {
      try {
        restoreRendererCaptureState(renderer, state);
      } catch (error) { capture.valid = false; throw error; }
      finally {
        scene.matrixWorldAutoUpdate = matrixWorldAutoUpdate;
        for (const entry of objects) entry.object.visible = entry.visible;
        activePasses.delete(renderer);
      }
    }
  }
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.renderer?.domElement.removeEventListener('webglcontextlost', this.invalidate);
    this.renderer?.domElement.removeEventListener('webglcontextrestored', this.invalidate);
    for (const capture of this.captures.values()) capture.target.dispose();
    this.captures.clear();
  }
}
