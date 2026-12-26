import { Vector3, type PerspectiveCamera } from 'three';
import type { UIAvailability, UICatalogEntry } from './ui/ExplorationCommands';
import { COAST_BOUNDS, coastWaterLevel, groundHeight, smoothstep, SPAWN } from './terrain';

export type CoastMovement = 'walk' | 'crouch' | 'wade' | 'swim' | 'dive' | 'flight';

type DivePhase = 'entering' | 'submerged' | 'surfacing';

interface PlanarInput {
  readonly forward: number;
  readonly right: number;
  readonly vertical: number;
}

export type ExplorationPosture = 'standing' | 'crouch';
export interface PostureView { readonly headOffset: Readonly<{ x: number; y: number; z: number }> }
export type PostureResult =
  | { readonly changed: boolean; readonly posture: ExplorationPosture; readonly eyeHeightDelta: number }
  | { readonly changed: false; readonly reason: Extract<UIAvailability, { enabled: false }>['reason'] };

interface XRView {
  readonly yaw: number;
  readonly headOffset: Vector3;
}

export interface CoastXRMovement extends PlanarInput {
  readonly jump: boolean;
  readonly dive: boolean;
  readonly flight: boolean;
}

export interface CoastControlCallbacks {
  onMovementChange: (movement: CoastMovement) => void;
  /** externalUnlock describes an unrequested transition, not its browser/OS cause. */
  onLockChange: (locked: boolean, externalUnlock?: boolean) => void;
  onLockError: () => void;
  // Returning true consumes F before the flight toggle.
  onGrabKey?: () => boolean;
  diveObstacleHeight?: (x: number, z: number) => number | undefined;
}

export interface CoastPose {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly seatedEyeHeight?: number;
  readonly floorY?: number;
}

export interface CoastNavigation {
  readonly bounds?: typeof COAST_BOUNDS;
  readonly spawn: CoastPose;
  readonly groundHeight: (x: number, z: number) => number | undefined;
  readonly supportAt?: (x: number, z: number, footLimit: number) => number | undefined;
  readonly waterLevel?: (x: number, z: number) => number;
  readonly blocksWalking?: (x: number, z: number, foot: number, previousFoot?: number, bodyHeight?: number) => boolean;
  // eyeY is the camera/head centre; clearance is its radius in world metres.
  readonly blocksFlight?: (x: number, z: number, eyeY: number, clearance: number) => boolean;
  readonly blocksHead?: (x: number, y: number, z: number, clearance: number) => boolean;
  readonly allowFlight?: boolean;
  /** A scene may restrict both transitions to a landing surface. */
  readonly flightUnavailable?: (x: number, z: number) => string | undefined;
  readonly flightCeiling?: number;
  // foot is the candidate body's lower world Y, in metres, not the support below an airborne body.
  readonly ceilingHeight?: (x: number, z: number, foot: number) => number;
  readonly walkSpeed?: number;
}

export const EYE_HEIGHT = 1.65;
const CROUCH_EYE_HEIGHT = 1.15;
const WADE_DEPTH = 0.08;
const DIVE_FLOOR_CLEARANCE = 0.68;
const DIVE_SURFACE_CLEARANCE = 0.16;
const FLIGHT_SPEED = 20.5;
const LOOK_SPEED = 2.3;
const MOUSE_SENSITIVITY = 0.0022;
const PITCH_LIMIT = Math.PI / 2 - 0.035;
const GRAVITY = 22;
const FOOT_CLEARANCE = 0.025;
const MAX_FALL_SPEED = 18;
const MAX_DELTA = 0.05;
const WALK_SAMPLE_DISTANCE = 0.15;
const FLIGHT_SAMPLE_DISTANCE = 0.46;
const CAMERA_SURFACE_CLEARANCE = 0.25;
const MAX_WALK_SLOPE = 0.95;
const WALK_SLOPE_EPSILON = 0.000001;
const BOUNDS_PADDING = 0.35;
const MAX_FLIGHT_HEIGHT = 255;
const GAMEPAD_DEADZONE = 0.16;
const XR_WALK_SPEED = 2.7;
const XR_FLIGHT_SPEED = 6;
// A short desktop presentation transition, independent of body posture and XR tracking.
const POSTURE_VIEW_SECONDS = 0.18;

/** Keep a transient rendering stall from consuming the whole camera movement.
 * Actual document suspension is handled separately by handleFocusChange. */
export function desktopPostureFrameSeconds(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0) return 0;
  return Math.min(seconds, POSTURE_VIEW_SECONDS / 4);
}

// Input identity lives beside the bindings and movement rules consumed below.
// Catalog generation reads these definitions, never a controller or scene state.
const coastInputDefinitions = {
  walk: { id: 'exploration.walk', forward: 'KeyW', backward: 'KeyS', left: 'KeyA', right: 'KeyD',
    forwardAxis: 1, rightAxis: 0, speed: 6.4 },
  sprint: { id: 'exploration.sprint', left: 'ShiftLeft', right: 'ShiftRight', multiplier: 1.7 },
  jump: { id: 'exploration.jump', key: 'Space', button: 0, speed: 7.8 },
  swim: { id: 'exploration.swim', speed: 4.1, depth: 1.02 },
  dive: { id: 'exploration.dive', key: 'KeyC', button: 1, speed: 3.6, verticalSpeed: 3.0,
    entryDepth: 0.72, startDepth: 1.55, exitDepth: 1.15 },
  flight: { id: 'exploration.flight.scene', featureId: 'exploration.flight', option: 'scene', key: 'KeyF', button: 3 },
} as const;
const { walk: walkInput, sprint: sprintInput, jump: jumpInput, swim: swimInput, dive: diveInput,
  flight: flightInput } = coastInputDefinitions;

/** Static scene-input metadata; these operations are not workspace commands. */
export function describeCoastInputOperations(): UICatalogEntry[] {
  return Object.entries(coastInputDefinitions).map(([name, definition]) => ({
    id: definition.id, kind: 'scene-input', surface: 'scene-input',
    featureBindings: ['featureId' in definition
      ? { featureId: definition.featureId, option: definition.option } : { featureId: definition.id }],
    adapter: 'CoastControls', source: `src/coast/CoastControls.ts#coastInputDefinitions.${name}`,
    invokes: true, routes: [],
  }));
}

const coastNavigation: CoastNavigation = {
  bounds: COAST_BOUNDS, spawn: SPAWN, groundHeight, waterLevel: coastWaterLevel,
  flightCeiling: MAX_FLIGHT_HEIGHT,
};

export function groundEyeHeight(movement: CoastMovement): number {
  return movement === 'crouch' ? CROUCH_EYE_HEIGHT : EYE_HEIGHT;
}

export class CoastControls {
  private readonly camera: PerspectiveCamera;
  private readonly canvas: HTMLCanvasElement;
  private readonly callbacks: CoastControlCallbacks;
  private readonly navigation: CoastNavigation;
  private readonly keys = new Set<string>();
  private readonly forward = new Vector3();
  private readonly right = new Vector3();
  private readonly movement = new Vector3();
  private readonly viewDirection = new Vector3();
  private readonly up = new Vector3(0, 1, 0);
  private flying = false;
  private divePhase: DivePhase | null = null;
  private posture: 'walk' | 'crouch' = 'walk';
  private crouchEyeHeight = CROUCH_EYE_HEIGHT;
  private movementMode: CoastMovement = 'walk';
  private verticalVelocity = 0;
  private jumpQueued = false;
  private diveQueued = false;
  private crouchQueued = false;
  private previousGamepadFlight = false;
  private previousGamepadJump = false;
  private previousGamepadDive = false;
  private pointerLockRequestPending = false;
  private pointerLocked = false;
  private releasingPointerLock = false;
  private pointerLockFocusLost = false;
  private desktopInputEnabled: boolean;
  private postureViewOffset = 0;
  private postureViewFrom = 0;
  private postureViewTime = 0;
  private disposed = false;

  constructor(camera: PerspectiveCamera, canvas: HTMLCanvasElement, callbacks: CoastControlCallbacks,
    navigation: CoastNavigation = coastNavigation, desktopInputEnabled = true) {
    this.camera = camera;
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.navigation = navigation;

    this.camera.rotation.order = 'YXZ';
    this.placeCamera(navigation.spawn);
    this.updateMovementMode();

    this.desktopInputEnabled = desktopInputEnabled;
    if (desktopInputEnabled) this.attachDesktopListeners();
    // A pending lock/unlock may still complete after switching to XR.
    document.addEventListener('pointerlockchange', this.handlePointerLockChange);
    document.addEventListener('pointerlockerror', this.handlePointerLockError);
    this.pointerLocked = document.pointerLockElement === this.canvas;
    this.callbacks.onLockChange(this.pointerLocked);
  }

  private attachDesktopListeners(): void {
    window.addEventListener('keydown', this.handleKeyDown);
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    window.addEventListener('focus', this.handleFocusChange);
    document.addEventListener('visibilitychange', this.handleFocusChange);
    this.canvas.addEventListener('mousemove', this.handleMouseMove);
    this.canvas.addEventListener('blur', this.handleCanvasBlur);
  }

  private detachDesktopListeners(): void {
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    window.removeEventListener('focus', this.handleFocusChange);
    document.removeEventListener('visibilitychange', this.handleFocusChange);
    this.canvas.removeEventListener('mousemove', this.handleMouseMove);
    this.canvas.removeEventListener('blur', this.handleCanvasBlur);
  }

  get currentMovement(): CoastMovement {
    return this.movementMode;
  }

  get eyeHeight(): number {
    return this.posture === 'crouch' ? this.crouchEyeHeight : EYE_HEIGHT;
  }

  get viewPosture(): ExplorationPosture { return this.posture === 'walk' ? 'standing' : 'crouch'; }

  readPostureAvailability(next: ExplorationPosture, view?: PostureView): UIAvailability {
    const blocked = (code: string, message: string): UIAvailability => ({ enabled: false, reason: { code, message } });
    if (this.disposed) return blocked('POSTURE_UNAVAILABLE', '探索を再開してから視点を変更してください。');
    if (this.flying || this.divePhase !== null || !this.isGrounded) {
      return blocked('POSTURE_GROUND_REQUIRED', '地面に着いてから視点の高さを変更できます。');
    }
    const { x, y, z } = this.camera.position;
    const foot = y - this.eyeHeight;
    if (this.waterDepth(x, z) > WADE_DEPTH) {
      return blocked('POSTURE_WATER_ACTIVE', '水から上がると視点の高さを変更できます。');
    }
    const eyeHeight = next === 'standing' ? EYE_HEIGHT : this.crouchEyeHeight;
    const nextY = foot + eyeHeight;
    if (nextY > this.ceilingY(x, z, foot)) return blocked('POSTURE_HEAD_BLOCKED', '頭上に障害物があります。広い場所へ移動してください。');
    const offset = view?.headOffset;
    if (offset && ![offset.x, offset.y, offset.z].every(Number.isFinite)) {
      return blocked('XR_TRACKING_UNAVAILABLE', '頭の位置を追跡できる状態で、もう一度操作してください。');
    }
    // Keep support fixed, and inspect the actual head's full vertical path.
    // Checking only the body or the final head would allow a table/soffit to be crossed.
    if (offset) {
      const steps = Math.max(1, Math.ceil(Math.abs(nextY - y) / WALK_SAMPLE_DISTANCE));
      for (let step = 0; step <= steps; ++step) {
        const headY = y + (nextY - y) * step / steps + offset.y;
        if (this.headBlocked(x + offset.x, headY, z + offset.z)) {
          return blocked('POSTURE_HEAD_BLOCKED', '頭の位置か移動先に障害物があります。離れてから操作してください。');
        }
      }
    }
    return { enabled: true };
  }

  requestPosture(next: ExplorationPosture, view?: PostureView): PostureResult {
    const availability = this.readPostureAvailability(next, view);
    if (!availability.enabled) return { changed: false, reason: availability.reason };
    const previous = this.eyeHeight;
    const posture = next === 'standing' ? 'walk' : 'crouch';
    if (this.posture === posture) return { changed: false, posture: next, eyeHeightDelta: 0 };
    const previousViewOffset = this.postureViewOffset;
    const previousY = this.camera.position.y;
    this.setPosture(posture);
    if (this.desktopInputEnabled && !view) {
      // Preserve the currently displayed height, including when a request reverses mid-transition.
      this.postureViewOffset = previousViewOffset - (this.camera.position.y - previousY);
      this.postureViewFrom = this.postureViewOffset;
      this.postureViewTime = 0;
    }
    this.updateMovementMode();
    return { changed: true, posture: this.viewPosture, eyeHeightDelta: this.eyeHeight - previous };
  }

  get isGrounded(): boolean {
    const { x, y, z } = this.camera.position;
    return !this.flying && this.divePhase === null && this.verticalVelocity <= 0
      && y - this.eyeHeight <= this.supportHeight(x, z, y - this.eyeHeight + FOOT_CLEARANCE) + FOOT_CLEARANCE;
  }

  get canUseSceneShortcuts(): boolean {
    const active = document.activeElement;
    return this.canUseSceneInput() && !this.isInteractiveTarget(active) && this.hasSceneFocus(active);
  }

  relocate(pose: CoastPose): void {
    if (this.disposed) return;
    this.clearInput();
    this.syncGamepadButtons();
    this.flying = false;
    this.divePhase = null;
    this.verticalVelocity = 0;
    this.placeCamera(pose);
    this.updateMovementMode();
  }

  private placeCamera(pose: CoastPose): void {
    this.cancelPostureView();
    const x = this.clampX(pose.x);
    const z = this.clampZ(pose.z);
    this.posture = pose.seatedEyeHeight === undefined ? 'walk' : 'crouch';
    this.crouchEyeHeight = pose.seatedEyeHeight ?? CROUCH_EYE_HEIGHT;
    const support = this.supportHeight(x, z, (pose.floorY ?? 0) + FOOT_CLEARANCE);
    // Unsupported poses retain a finite altitude; gravity and flight still work there.
    const floor = Number.isFinite(support) ? support : pose.floorY ?? this.camera.position.y - this.eyeHeight;
    this.camera.position.set(x, floor + this.eyeHeight, z);
    this.camera.rotation.set(this.clampPitch(pose.pitch), pose.yaw, 0);
  }

  releaseInput(): void {
    this.clearInput();
    this.syncGamepadButtons();
    // An unlock notification is queued; mark intent before its delivery, including
    // the interval after the browser has cleared pointerLockElement.
    if (this.pointerLocked) this.releasingPointerLock = true;
    if (document.pointerLockElement === this.canvas) document.exitPointerLock();
  }

  get flightUnavailable(): string | undefined {
    if (this.navigation.allowFlight === false) return 'このワールドでは自由飛行を使えません。';
    const { x, z } = this.camera.position;
    return this.navigation.flightUnavailable?.(x, z);
  }

  toggleFlight(): void {
    if (this.disposed || this.flightUnavailable) return;

    this.cancelPostureView();
    this.flying = !this.flying;
    this.setPosture('walk');
    this.verticalVelocity = 0;
    this.jumpQueued = false;
    this.diveQueued = false;
    this.crouchQueued = false;

    if (this.divePhase !== null) {
      const { x, z } = this.camera.position;
      this.camera.position.y = Math.max(this.camera.position.y, this.flightFloorHeight(x, z));
      this.divePhase = null;
    } else if (!this.flying) {
      const floor = this.supportHeight(this.camera.position.x, this.camera.position.z, this.camera.position.y - CAMERA_SURFACE_CLEARANCE) + EYE_HEIGHT;
      this.camera.position.y = Math.max(this.camera.position.y, floor);
    }
    this.updateMovementMode();
  }

  setDesktopInputEnabled(enabled: boolean): void {
    this.cancelPostureView();
    if (this.disposed) return;
    if (this.desktopInputEnabled !== enabled) {
      if (enabled) this.attachDesktopListeners();
      else this.detachDesktopListeners();
      this.desktopInputEnabled = enabled;
    }
    this.releaseInput();
  }

  /** Advance by the presentation interval, even while menus pause movement. */
  updateDesktopView(dt: number, reducedMotion = false): void {
    if (reducedMotion || !this.canAnimatePostureView()) {
      this.cancelPostureView();
      return;
    }
    if (this.postureViewOffset === 0) return;
    const elapsed = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    this.postureViewTime = Math.min(POSTURE_VIEW_SECONDS, this.postureViewTime + elapsed);
    const t = this.postureViewTime / POSTURE_VIEW_SECONDS;
    this.postureViewOffset = this.postureViewFrom * (1 - t * t * (3 - 2 * t));
    if (t === 1) this.cancelPostureView();
  }

  /** One desktop camera for rendering, interaction rays and the listener; never mutate the body camera. */
  copyDesktopView(target: PerspectiveCamera): void {
    if (!this.canAnimatePostureView() || !this.desktopHeadFits(
      this.camera.position.x, this.camera.position.z, this.camera.position.y - this.eyeHeight,
    )) this.cancelPostureView();
    target.copy(this.camera, false);
    target.position.y += this.postureViewOffset;
    target.updateMatrixWorld(true);
  }

  private canAnimatePostureView(): boolean {
    const { x, z } = this.camera.position;
    return !this.disposed && this.desktopInputEnabled && this.isGrounded
      && this.waterDepth(x, z) <= WADE_DEPTH;
  }

  private cancelPostureView(): void {
    this.postureViewOffset = this.postureViewFrom = this.postureViewTime = 0;
  }

  private desktopHeadFits(x: number, z: number, foot: number): boolean {
    if (this.postureViewOffset === 0) return true;
    return !this.headBlocked(x, foot + this.eyeHeight + this.postureViewOffset, z, foot);
  }

  requestLock(): void {
    if (!this.desktopInputEnabled || this.disposed || this.pointerLockRequestPending || document.pointerLockElement === this.canvas) return;

    this.canvas.focus({ preventScroll: true });
    this.pointerLockRequestPending = true;

    try {
      const request = this.canvas.requestPointerLock();
      if (request && typeof request.then === 'function') {
        void request.catch(() => this.reportPointerLockError());
      }
    } catch {
      this.reportPointerLockError();
    }
  }

  update(dt: number): void {
    if (this.disposed) return;
    if (!this.canUseSceneInput()) {
      this.syncGamepadButtons();
      return;
    }

    const delta = this.frameDelta(dt);
    const input = this.readMovementInput(delta);
    if (delta === 0) return;
    const pace = this.keys.has(sprintInput.left) || this.keys.has(sprintInput.right) ? sprintInput.multiplier : 1;
    this.advance(input, pace, delta);
  }

  updateXR(dt: number, input: CoastXRMovement, view: XRView): void {
    if (this.disposed) return;
    this.cancelPostureView();
    const delta = this.frameDelta(dt);
    if (input.flight) this.toggleFlight();
    if (input.jump && !this.flying) this.jumpQueued = true;
    if (input.dive && !this.flying) this.diveQueued = true;
    if (delta > 0) this.advance(this.normalizePlanarInput(input.forward, input.right, input.vertical), 1, delta, view);
  }

  alignDesktopView(yaw: number, pitch: number): void {
    this.camera.rotation.set(this.clampPitch(pitch), yaw, 0);
  }

  private frameDelta(dt: number): number {
    return Number.isFinite(dt) ? Math.max(0, Math.min(dt, MAX_DELTA)) : 0;
  }

  private advance(input: PlanarInput, pace: number, delta: number, view?: XRView): void {
    const offset = view && view.headOffset.lengthSq() > 0.000001 ? view.headOffset : undefined;
    if (this.flying) {
      this.updateFlight(input, pace, delta, view?.yaw, offset);
      return;
    }

    if (this.divePhase === null && this.diveQueued && input.vertical <= 0) {
      const { x, y, z } = this.camera.position;
      const water = this.waterLevel(x, z);
      const ground = this.groundHeight(x, z);
      if (water - ground >= diveInput.startDepth && y <= water + EYE_HEIGHT - swimInput.depth + FOOT_CLEARANCE
        && this.diveFloorY(x, z, ground) <= water - DIVE_SURFACE_CLEARANCE) {
        this.divePhase = 'entering';
        this.verticalVelocity = 0;
      }
    }
    this.setPlanarMovement(input.forward, input.right, view?.yaw);
    if (this.divePhase !== null) this.updateDive(input.vertical, delta, offset);
    else this.updateGroundMovement(pace, delta, Boolean(view), offset);
    this.diveQueued = false;
    this.crouchQueued = false;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPostureView();
    this.clearInput();

    if (this.desktopInputEnabled) this.detachDesktopListeners();
    document.removeEventListener('pointerlockchange', this.handlePointerLockChange);
    document.removeEventListener('pointerlockerror', this.handlePointerLockError);
    this.pointerLockRequestPending = false;
    if (document.pointerLockElement === this.canvas) {
      document.exitPointerLock();
    }
  }

  private readonly handleKeyDown = (event: KeyboardEvent): void => {
    if (!this.canUseSceneKeyboard(event)) return;
    if (event.code === diveInput.key && (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey)) return;

    if (this.isControlKey(event.code)) {
      event.preventDefault();
      // A released/menu-held key must start a fresh press after input resumes.
      if (event.repeat && !this.keys.has(event.code)) return;
      if (event.code === jumpInput.key && !event.repeat && !this.keys.has(jumpInput.key) && !this.flying) {
        this.jumpQueued = true;
      }
      if (event.code === diveInput.key && !event.repeat && !this.keys.has(diveInput.key) && !this.flying) {
        this.diveQueued = true;
        this.crouchQueued = !this.crouchQueued;
      }
      this.keys.add(event.code);
    }

    if (event.code === flightInput.key && !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat && !this.callbacks.onGrabKey?.()) this.toggleFlight();
    }
  };

  private readonly handleKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private readonly handleMouseMove = (event: MouseEvent): void => {
    if (document.pointerLockElement !== this.canvas) return;

    this.camera.rotation.y -= event.movementX * MOUSE_SENSITIVITY;
    this.camera.rotation.x = this.clampPitch(
      this.camera.rotation.x - event.movementY * MOUSE_SENSITIVITY
    );
  };

  private readonly handlePointerLockChange = (): void => {
    const locked = document.pointerLockElement === this.canvas;
    const externalUnlock = this.pointerLocked && !locked && !this.releasingPointerLock && !this.pointerLockFocusLost;
    this.pointerLocked = locked;
    this.releasingPointerLock = false;
    if (locked) this.pointerLockFocusLost = false;
    this.pointerLockRequestPending = false;
    if (!locked) this.clearInput();
    this.callbacks.onLockChange(locked, externalUnlock);
  };

  private readonly handlePointerLockError = (): void => {
    this.reportPointerLockError();
  };

  private readonly handleWindowBlur = (): void => {
    if (this.pointerLocked) this.pointerLockFocusLost = true;
    this.clearInput();
  };

  private readonly handleFocusChange = (): void => {
    if (document.visibilityState === 'hidden') this.cancelPostureView();
    if (this.pointerLocked && (document.visibilityState === 'hidden' || !document.hasFocus())) this.pointerLockFocusLost = true;
    this.clearInput();
    this.syncGamepadButtons();
  };

  private readonly handleCanvasBlur = (): void => {
    if (document.pointerLockElement !== this.canvas) this.clearInput();
  };

  private reportPointerLockError(): void {
    if (!this.pointerLockRequestPending) return;
    this.pointerLockRequestPending = false;
    this.callbacks.onLockError();
  }

  private canUseSceneInput(): boolean {
    return this.desktopInputEnabled && document.visibilityState !== 'hidden' && document.hasFocus();
  }

  private canUseSceneKeyboard(event: KeyboardEvent): boolean {
    if (!this.canUseSceneInput()) return false;
    const { target } = event;
    const active = document.activeElement;
    if (target instanceof Element && target === active
      && target.closest('.coast-ui :is(button[type="button"], summary, input[type="range"])')
      && !target.closest('dialog')) {
      return !event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.altKey
        && (this.isPlanarControlKey(event.code) || (event.code === diveInput.key && this.movementMode === this.posture));
    }
    if (this.isInteractiveTarget(target)) return false;
    return this.hasSceneFocus(active);
  }

  private hasSceneFocus(active: Element | null): boolean {
    return active === this.canvas || active === document.body || document.pointerLockElement === this.canvas;
  }

  private isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return target.closest(
      'button, a, input, textarea, select, [contenteditable="true"], [role="button"], [role="textbox"]'
    ) !== null;
  }

  private isControlKey(code: string): boolean {
    return this.isPlanarControlKey(code) || code === jumpInput.key || code === diveInput.key;
  }

  private isPlanarControlKey(code: string): boolean {
    return code === walkInput.forward || code === walkInput.left || code === walkInput.backward || code === walkInput.right
      || code === sprintInput.left || code === sprintInput.right;
  }

  private clearInput(): void {
    this.keys.clear();
    this.jumpQueued = false;
    this.diveQueued = false;
    this.crouchQueued = false;
  }

  private readMovementInput(dt: number): { forward: number; right: number; vertical: number } {
    let forward = (this.keys.has(walkInput.forward) ? 1 : 0) - (this.keys.has(walkInput.backward) ? 1 : 0);
    let right = (this.keys.has(walkInput.right) ? 1 : 0) - (this.keys.has(walkInput.left) ? 1 : 0);
    let vertical = (this.keys.has(jumpInput.key) ? 1 : 0) - (this.keys.has(diveInput.key) ? 1 : 0);

    const gamepad = this.getStandardGamepad();
    if (!gamepad) {
      this.previousGamepadFlight = false;
      this.previousGamepadJump = false;
      this.previousGamepadDive = false;
      return this.normalizePlanarInput(forward, right, vertical);
    }

    const stickForward = this.applyDeadzone(-this.readAxis(gamepad.axes[walkInput.forwardAxis]));
    const stickRight = this.applyDeadzone(this.readAxis(gamepad.axes[walkInput.rightAxis]));
    forward += stickForward;
    right += stickRight;

    const ascend = this.readButton(gamepad, jumpInput.button);
    const descend = this.readButton(gamepad, diveInput.button);
    vertical += Number(ascend) - Number(descend);

    const toggle = this.readButton(gamepad, flightInput.button);
    if (toggle && !this.previousGamepadFlight) this.toggleFlight();
    if (ascend && !this.previousGamepadJump && !this.flying) this.jumpQueued = true;
    if (descend && !this.previousGamepadDive && !this.flying) this.diveQueued = true;
    this.previousGamepadFlight = toggle;
    this.previousGamepadJump = ascend;
    this.previousGamepadDive = descend;

    const lookX = this.applyDeadzone(this.readAxis(gamepad.axes[2]));
    const lookY = this.applyDeadzone(this.readAxis(gamepad.axes[3]));
    if (lookX !== 0 || lookY !== 0) {
      this.camera.rotation.y -= lookX * LOOK_SPEED * dt;
      this.camera.rotation.x = this.clampPitch(this.camera.rotation.x - lookY * LOOK_SPEED * dt);
    }

    return this.normalizePlanarInput(forward, right, vertical);
  }

  private syncGamepadButtons(): void {
    const gamepad = this.getStandardGamepad();
    this.previousGamepadFlight = gamepad !== null && this.readButton(gamepad, flightInput.button);
    this.previousGamepadJump = gamepad !== null && this.readButton(gamepad, jumpInput.button);
    this.previousGamepadDive = gamepad !== null && this.readButton(gamepad, diveInput.button);
  }

  private normalizePlanarInput(
    forward: number,
    right: number,
    vertical: number
  ): { forward: number; right: number; vertical: number } {
    const horizontalLength = Math.hypot(forward, right);
    if (horizontalLength > 1) {
      forward /= horizontalLength;
      right /= horizontalLength;
    }
    return { forward, right, vertical: Math.max(-1, Math.min(vertical, 1)) };
  }

  private setPlanarMovement(forwardInput: number, rightInput: number, yaw = this.camera.rotation.y): void {
    this.forward.set(-Math.sin(yaw), 0, -Math.cos(yaw));
    this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
    this.movement.copy(this.forward).multiplyScalar(forwardInput)
      .addScaledVector(this.right, rightInput);
  }

  private updateGroundMovement(pace: number, dt: number, immersive: boolean, offset?: Vector3): void {
    const position = this.camera.position;
    const foot = position.y - this.eyeHeight;
    const depth = this.waterDepth(position.x, position.z);
    const onSupport = this.isGrounded;
    if (this.crouchQueued && onSupport && depth <= WADE_DEPTH) {
      this.requestPosture(this.posture === 'walk' ? 'crouch' : 'standing', offset ? { headOffset: offset } : undefined);
    }
    const jumping = this.jumpQueued && onSupport && depth < swimInput.depth;
    if (jumping) this.cancelPostureView();
    this.jumpQueued = false;
    const fallSpeed = jumping ? jumpInput.speed : this.verticalVelocity;
    const nextVelocity = Math.max(-MAX_FALL_SPEED, fallSpeed - GRAVITY * dt);
    const verticalStep = Math.min(nextVelocity * dt, this.ceilingY(position.x, position.z) - position.y);

    let followedFloor = onSupport && !jumping
      ? this.supportHeight(position.x, position.z, foot + FOOT_CLEARANCE) : undefined;
    if (this.movement.lengthSq() > 0) {
      const water = smoothstep(0.12, swimInput.depth, depth);
      const walkSpeed = this.navigation.walkSpeed ?? walkInput.speed;
      const normalSpeed = walkSpeed * pace * (1 - water) + swimInput.speed * water;
      const speed = immersive ? Math.min(normalSpeed, XR_WALK_SPEED) : normalSpeed;
      this.movement.multiplyScalar(speed * dt);
      followedFloor = this.moveAlongSupport(this.movement.x, this.movement.z, foot, verticalStep, followedFloor, offset);
    }

    const support = followedFloor ?? this.supportHeight(position.x, position.z, foot + FOOT_CLEARANCE);
    const floorY = support + this.eyeHeight;
    const ceilingFoot = followedFloor !== undefined ? support : Math.max(support, foot + verticalStep);
    const ceilingY = this.ceilingY(position.x, position.z, ceilingFoot);
    const targetY = followedFloor !== undefined ? floorY : Math.max(floorY, Math.min(ceilingY, position.y + verticalStep));
    // Support changes have already been checked at each horizontal step, including its height.
    position.y = followedFloor !== undefined ? targetY : this.limitHeadY(position, targetY, offset);
    const hitCeiling = nextVelocity > 0 && (position.y >= ceilingY || position.y < targetY);
    this.verticalVelocity = position.y > floorY && !hitCeiling ? nextVelocity : 0;
    if (this.posture === 'crouch'
      && this.waterDepth(position.x, position.z) > WADE_DEPTH) {
      this.setPosture('walk');
    }
    this.updateMovementMode();
  }

  private setPosture(posture: 'walk' | 'crouch'): void {
    this.cancelPostureView();
    if (posture === this.posture) return;
    const foot = this.camera.position.y - this.eyeHeight;
    const { x, z } = this.camera.position;
    const eyeHeight = posture === 'walk' ? EYE_HEIGHT : this.crouchEyeHeight;
    if (foot + eyeHeight > this.ceilingY(x, z, foot)) return;
    this.posture = posture;
    this.camera.position.y = foot + this.eyeHeight;
  }

  private updateDive(verticalInput: number, dt: number, offset?: Vector3): void {
    const position = this.camera.position;
    const { x, z } = position;
    const water = this.waterLevel(x, z);
    const ground = this.groundHeight(x, z);
    const floor = this.diveFloorY(x, z, ground);
    const ceiling = water - DIVE_SURFACE_CLEARANCE;
    const step = diveInput.verticalSpeed * dt;
    if (this.jumpQueued || verticalInput > 0 || water - ground < diveInput.exitDepth || floor > ceiling) {
      this.divePhase = 'surfacing';
    } else if (this.divePhase === 'surfacing' && this.diveQueued && water - ground >= diveInput.startDepth) {
      this.divePhase = 'entering';
    }
    this.jumpQueued = false;

    if (this.divePhase === 'surfacing') {
      const swimY = Math.max(ground, water - swimInput.depth) + EYE_HEIGHT;
      position.y = this.limitHeadY(position, Math.min(swimY, Math.max(floor, position.y + step)), offset);
    } else {
      // Finish the initial dip even for a tap, then keep the chosen depth on release.
      const entryY = Math.max(floor, water - diveInput.entryDepth);
      const holdY = this.divePhase === 'entering' ? entryY : ceiling;
      const target = verticalInput < 0 ? floor : Math.min(holdY, position.y);
      position.y = this.limitHeadY(position, Math.max(floor, target, position.y - step), offset);
      if (position.y <= entryY) this.divePhase = 'submerged';
    }

    this.movement.multiplyScalar(diveInput.speed * dt);
    this.moveAlongDiveFloor(this.movement.x, this.movement.z, offset);
    if (this.divePhase === 'surfacing' && position.y >= this.supportHeight(position.x, position.z) + EYE_HEIGHT) {
      this.divePhase = null;
    }
    this.updateMovementMode();
  }

  private moveAlongDiveFloor(deltaX: number, deltaZ: number, offset?: Vector3): void {
    const position = this.camera.position;
    const steps = Math.ceil(Math.hypot(deltaX, deltaZ) / WALK_SAMPLE_DISTANCE);
    if (steps === 0) return;
    const dx = deltaX / steps;
    const dz = deltaZ / steps;
    const advance = (stepX: number, stepZ: number): boolean => {
      const x = this.clampX(position.x + stepX);
      const z = this.clampZ(position.z + stepZ);
      const distance = Math.hypot(x - position.x, z - position.z);
      if (distance === 0) return false;
      const ground = this.groundHeight(x, z);
      const water = this.waterLevel(x, z);
      if (water - ground <= WADE_DEPTH) return false;
      const floor = this.diveFloorY(x, z, ground);
      if ((this.divePhase !== 'surfacing' && floor > water - DIVE_SURFACE_CLEARANCE)
        || floor > position.y + distance * (MAX_WALK_SLOPE + WALK_SLOPE_EPSILON)) return false;
      const y = Math.max(position.y, floor);
      if (!this.headCanFollow(position.x, position.y, position.z, x, y, z, offset)) return false;
      position.set(x, y, z);
      return true;
    };

    for (let step = 0; step < steps; step += 1) {
      if (advance(dx, dz)) continue;
      const slide = Math.abs(dx) >= Math.abs(dz)
        ? advance(dx, 0) || advance(0, dz)
        : advance(0, dz) || advance(dx, 0);
      if (!slide) break;
    }
  }

  private updateFlight(input: PlanarInput, pace: number, dt: number, headYaw?: number, offset?: Vector3): void {
    if (headYaw === undefined) {
      this.camera.getWorldDirection(this.viewDirection);
      const yaw = this.camera.rotation.y;
      this.right.set(Math.cos(yaw), 0, -Math.sin(yaw));
      this.movement.copy(this.viewDirection).multiplyScalar(input.forward).addScaledVector(this.right, input.right);
    } else {
      this.setPlanarMovement(input.forward, input.right, headYaw);
    }
    this.movement.addScaledVector(this.up, input.vertical);

    if (this.movement.lengthSq() > 1) this.movement.normalize();
    const speed = headYaw === undefined ? FLIGHT_SPEED : XR_FLIGHT_SPEED;
    this.movement.multiplyScalar(speed * pace * dt);
    const { x, y, z } = this.camera.position;
    const targetX = this.clampX(x + this.movement.x);
    const targetZ = this.clampZ(z + this.movement.z);
    const indoor = this.navigation.ceilingHeight !== undefined;
    const ceiling = Math.min(this.navigation.flightCeiling ?? Infinity, this.ceilingY(x, z));
    const floor = indoor ? this.flightFloorHeight(x, z) : -Infinity;
    const targetY = this.limitHeadY(this.camera.position, Math.min(ceiling, Math.max(floor, y + this.movement.y)), offset);
    const sampleDistance = indoor ? WALK_SAMPLE_DISTANCE : FLIGHT_SAMPLE_DISTANCE;
    const steps = Math.max(1, Math.ceil(Math.hypot(targetX - x, targetY - y, targetZ - z) / sampleDistance));
    let previousX = x, previousY = y, previousZ = z;
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      const sampleX = x + (targetX - x) * t, sampleZ = z + (targetZ - z) * t;
      const sampleY = y + (targetY - y) * t;
      const blocked = this.navigation.blocksFlight
        ? this.navigation.blocksFlight(sampleX, sampleZ, sampleY, CAMERA_SURFACE_CLEARANCE)
        : this.navigation.blocksWalking?.(sampleX, sampleZ, sampleY - CAMERA_SURFACE_CLEARANCE);
      if (blocked || sampleY < this.flightFloorHeight(sampleX, sampleZ)
        || sampleY > this.ceilingY(sampleX, sampleZ, sampleY - this.eyeHeight)
        || !this.headCanFollow(previousX, previousY, previousZ, sampleX, sampleY, sampleZ, offset)) {
        break;
      }
      previousX = sampleX;
      previousY = sampleY;
      previousZ = sampleZ;
    }
    this.camera.position.set(previousX, previousY, previousZ);
  }

  private moveAlongSupport(
    deltaX: number, deltaZ: number, foot: number, verticalStep: number, followedFloor: number | undefined, offset?: Vector3
  ): number | undefined {
    const position = this.camera.position;
    const steps = Math.max(1, Math.ceil(Math.hypot(deltaX, deltaZ) / WALK_SAMPLE_DISTANCE));
    const dx = deltaX / steps;
    const dz = deltaZ / steps;
    let support = followedFloor ?? this.supportHeight(position.x, position.z, foot + FOOT_CLEARANCE);
    let followSupport = followedFloor !== undefined;

    const advance = (stepX: number, stepZ: number, footAtStep: number): boolean => {
      const x = this.clampX(position.x + stepX);
      const z = this.clampZ(position.z + stepZ);
      const distance = Math.hypot(x - position.x, z - position.z);
      if (distance === 0) return false;
      const walkableRise = distance * (MAX_WALK_SLOPE + WALK_SLOPE_EPSILON);
      const previousFoot = followSupport ? support : footAtStep;
      const height = this.supportHeight(x, z, followSupport ? support + walkableRise : footAtStep + FOOT_CLEARANCE);
      const rise = height - support;
      // Cross a descending edge at the old foot height, then fall. Testing its
      // lower support first would place the body inside the side of that edge.
      const nextFoot = followSupport ? rise < -walkableRise ? previousFoot : height : footAtStep;
      if (this.navigation.blocksWalking?.(x, z, nextFoot, previousFoot, this.eyeHeight)
        || nextFoot + this.eyeHeight > this.ceilingY(x, z, nextFoot)) return false;
      // The body is already crouched, but the descending desktop view must also fit the opening.
      if (!offset && !this.desktopHeadFits(x, z, nextFoot)) return false;
      if (followSupport ? rise > walkableRise : height > footAtStep + FOOT_CLEARANCE) return false;
      if (!this.headCanFollow(position.x, previousFoot + this.eyeHeight, position.z,
        x, nextFoot + this.eyeHeight, z, offset)) return false;
      if (rise < -walkableRise) followSupport = false;
      position.x = x;
      position.z = z;
      support = height;
      return true;
    };

    for (let step = 1; step <= steps; step += 1) {
      const footAtStep = foot + verticalStep * step / steps;
      if (advance(dx, dz, footAtStep)) continue;
      // At an oblique bank, keep the component that lies along the bank.
      const slide = Math.abs(dx) >= Math.abs(dz)
        ? advance(dx, 0, footAtStep) || advance(0, dz, footAtStep)
        : advance(0, dz, footAtStep) || advance(dx, 0, footAtStep);
      if (!slide) break;
    }
    return followSupport ? support : undefined;
  }

  private headCanFollow(x: number, y: number, z: number,
    nextX: number, nextY: number, nextZ: number, offset?: Vector3): boolean {
    if (!offset || !this.headBlocked(nextX + offset.x, nextY + offset.y, nextZ + offset.z)) return true;
    // During overlap, a retreat on one axis cannot offset advancing into clearance on the other.
    const xAlongHeadOffset = (nextX - x) * offset.x;
    const yAlongHeadOffset = this.flying ? (nextY - y) * offset.y : 0;
    const zAlongHeadOffset = (nextZ - z) * offset.z;
    const retreating = xAlongHeadOffset <= 0 && yAlongHeadOffset <= 0 && zAlongHeadOffset <= 0
      && (xAlongHeadOffset < 0 || yAlongHeadOffset < 0 || zAlongHeadOffset < 0);
    return retreating && this.headBlocked(x + offset.x, y + offset.y, z + offset.z);
  }

  private headBlocked(x: number, y: number, z: number, ceilingFoot = y - CAMERA_SURFACE_CLEARANCE): boolean {
    const foot = y - CAMERA_SURFACE_CLEARANCE;
    const blocked = this.navigation.blocksHead
      ? this.navigation.blocksHead(x, y, z, CAMERA_SURFACE_CLEARANCE)
      : this.flying && this.navigation.blocksFlight
      ? this.navigation.blocksFlight(x, z, y, CAMERA_SURFACE_CLEARANCE)
      : this.navigation.blocksWalking?.(x, z, foot) === true;
    return this.clampX(x) !== x || this.clampZ(z) !== z || foot < this.groundHeight(x, z)
      || y > this.ceilingY(x, z, ceilingFoot) || blocked;
  }

  private limitHeadY(position: Vector3, targetY: number, offset?: Vector3): number {
    if (!offset || targetY === position.y) return targetY;
    const x = position.x + offset.x, z = position.z + offset.z;
    if (targetY > position.y) return Math.min(targetY, Math.max(position.y,
      this.ceilingY(x, z, targetY - this.eyeHeight) - offset.y));
    const floor = this.groundHeight(x, z) + CAMERA_SURFACE_CLEARANCE - offset.y;
    return Math.max(targetY, Math.min(position.y, floor));
  }

  private supportHeight(x: number, z: number, footLimit = this.camera.position.y - this.eyeHeight + FOOT_CLEARANCE): number {
    const ground = this.navigation.supportAt?.(x, z, footLimit) ?? this.groundHeight(x, z);
    return Math.max(ground, this.waterLevel(x, z) - swimInput.depth);
  }

  private flightFloorHeight(x: number, z: number): number {
    const belowHead = this.navigation.supportAt?.(x, z, this.camera.position.y - CAMERA_SURFACE_CLEARANCE);
    return Math.max(belowHead ?? this.groundHeight(x, z), this.waterLevel(x, z)) + CAMERA_SURFACE_CLEARANCE;
  }

  private ceilingY(x: number, z: number, foot = this.camera.position.y - this.eyeHeight): number {
    return (this.navigation.ceilingHeight?.(x, z, foot) ?? Infinity) - CAMERA_SURFACE_CLEARANCE;
  }

  private groundHeight(x: number, z: number): number {
    return this.navigation.groundHeight(x, z) ?? -Infinity;
  }

  private waterDepth(x: number, z: number): number {
    const water = this.waterLevel(x, z);
    return Number.isFinite(water) ? water - this.groundHeight(x, z) : 0;
  }

  private waterLevel(x: number, z: number): number {
    return this.navigation.waterLevel?.(x, z) ?? -Infinity;
  }

  private diveFloorY(x: number, z: number, ground: number): number {
    return Math.max(ground, this.callbacks.diveObstacleHeight?.(x, z) ?? ground) + DIVE_FLOOR_CLEARANCE;
  }

  private updateMovementMode(): void {
    const { x, y, z } = this.camera.position;
    const water = this.waterLevel(x, z);
    const depth = this.waterDepth(x, z);
    let mode: CoastMovement = this.posture;
    if (this.flying) mode = 'flight';
    else if (this.divePhase !== null) mode = 'dive';
    else if (y <= water + EYE_HEIGHT + 0.03) {
      if (depth >= swimInput.depth) mode = 'swim';
      else if (depth > WADE_DEPTH) mode = 'wade';
    }
    if (mode === this.movementMode) return;
    this.movementMode = mode;
    this.callbacks.onMovementChange(mode);
  }

  private getStandardGamepad(): Gamepad | null {
    if (!navigator.getGamepads) return null;
    const pads = navigator.getGamepads();
    for (const gamepad of pads) {
      if (gamepad?.connected && gamepad.mapping === 'standard') return gamepad;
    }
    return null;
  }

  private readAxis(axis: number | undefined): number {
    return Number.isFinite(axis) ? Math.max(-1, Math.min(axis ?? 0, 1)) : 0;
  }

  private applyDeadzone(value: number): number {
    const magnitude = Math.abs(value);
    if (magnitude <= GAMEPAD_DEADZONE) return 0;
    return Math.sign(value) * (magnitude - GAMEPAD_DEADZONE) / (1 - GAMEPAD_DEADZONE);
  }

  private readButton(gamepad: Gamepad, index: number): boolean {
    const button = gamepad.buttons[index];
    return Boolean(button && (button.pressed || button.value >= 0.5));
  }

  private clampX(x: number): number {
    if (!this.navigation.bounds) return x;
    const { minX, maxX } = this.navigation.bounds;
    return Math.max(minX + BOUNDS_PADDING, Math.min(x, maxX - BOUNDS_PADDING));
  }

  private clampZ(z: number): number {
    if (!this.navigation.bounds) return z;
    const { minZ, maxZ } = this.navigation.bounds;
    return Math.max(minZ + BOUNDS_PADDING, Math.min(z, maxZ - BOUNDS_PADDING));
  }

  private clampPitch(pitch: number): number {
    return Math.max(-PITCH_LIMIT, Math.min(pitch, PITCH_LIMIT));
  }
}
