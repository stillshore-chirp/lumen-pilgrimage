import { Euler, Matrix4, Quaternion, Triangle, Vector3, type PerspectiveCamera } from 'three';
import { IMMERSIVE_INPUT } from './ImmersiveRoles';

export const IMMERSIVE_MENU_GEOMETRY = {
  handWidth: .60, aspect: .75, gripUp: .30, gripForward: .08,
  viewerWidth: 1.5, viewerDistance: 1.5, viewerDrop: -.12,
  deadbandMeters: .003, orientationDeadbandRadians: .25 * Math.PI / 180,
  followSeconds: .060, hoverFreezeMs: 80, hoverMaxMetersPerSecond: .15,
  leaveMs: 120, frozenHandLimitMeters: .08, frozenHeadLimitMeters: .10,
  minClearanceMeters: .45, safeDwellMs: 100, appearanceMs: 120,
  behindViewerDwellMs: 600,
} as const;
const UP = new Vector3(0, 1, 0), ONE = new Vector3(1, 1, 1);
export interface PanelClearance { valid: boolean; signedPlaneMeters: number; nearestMeters: number }

/** Measures the displayed quad, including its edges, after every presentation transform. */
export class ImmersivePanelClearance {
  readonly result: PanelClearance = { valid: false, signedPlaneMeters: 0, nearestMeters: 0 };
  private readonly corners = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
  private readonly triangle = new Triangle();
  private readonly normal = new Vector3();
  private readonly relative = new Vector3();
  private readonly nearest = new Vector3();
  measure(head: Vector3, matrix: Matrix4, width: number, height: number): PanelClearance {
    const result = this.result;
    result.valid = width > 0 && height > 0 && matrix.elements.every(Number.isFinite)
      && Number.isFinite(head.x + head.y + head.z);
    if (!result.valid) return result;
    const [a, b, c, d] = this.corners;
    a.set(-width / 2, -height / 2, 0).applyMatrix4(matrix);
    b.set(width / 2, -height / 2, 0).applyMatrix4(matrix);
    c.set(width / 2, height / 2, 0).applyMatrix4(matrix);
    d.set(-width / 2, height / 2, 0).applyMatrix4(matrix);
    this.triangle.set(a, b, c).getNormal(this.normal);
    result.valid = this.normal.lengthSq() > .99;
    result.signedPlaneMeters = this.relative.subVectors(head, a).dot(this.normal);
    this.triangle.closestPointToPoint(head, this.nearest);
    const first = this.nearest.distanceToSquared(head);
    this.triangle.set(a, c, d).closestPointToPoint(head, this.nearest);
    result.nearestMeters = Math.sqrt(Math.min(first, this.nearest.distanceToSquared(head)));
    return result;
  }
  safe(): boolean {
    return this.result.valid && this.result.signedPlaneMeters >= IMMERSIVE_MENU_GEOMETRY.minClearanceMeters
      && this.result.nearestMeters >= IMMERSIVE_MENU_GEOMETRY.minClearanceMeters;
  }
}

export interface ImmersiveAnchorInput {
  readonly viewer: PerspectiveCamera;
  readonly gripWorld?: Matrix4;
  readonly gripSource?: XRInputSource;
  readonly forceViewer: boolean;
  readonly neutral: boolean;
  readonly hasCapture: boolean;
  readonly reducedMotion: boolean;
  readonly now: number;
}

/** Only the panel is filtered. Raw viewer, grip and target-ray poses are never changed. */
export class ImmersiveMenuAnchor {
  readonly matrix = new Matrix4();
  readonly clearance = new ImmersivePanelClearance();
  width = IMMERSIVE_MENU_GEOMETRY.viewerWidth as number;
  visible = false;
  opacity = 0;
  frozen = false;
  reason = '';
  reasonCode = '';
  epoch = 0;
  speedMetersPerSecond = Infinity;
  private logicalOpen = false;
  private mode?: 'hand' | 'viewer-fallback';
  private readonly position = new Vector3();
  private readonly quaternion = new Quaternion();
  private readonly targetQuaternion = new Quaternion();
  private readonly rotation = new Euler(0, 0, 0, 'YXZ');
  private readonly forward = new Vector3(0, 0, -1);
  private readonly viewerPosition = new Vector3();
  private readonly desired = new Vector3();
  private readonly relative = new Vector3();
  private readonly previousDesired = new Vector3();
  private readonly frozenDesired = new Vector3();
  private readonly frozenHead = new Vector3();
  private readonly lookDirection = new Vector3();
  private readonly toPanel = new Vector3();
  private worldStable = true;
  private behindViewerSince?: number;
  private previousTime?: number;
  private appearanceAt = 0;
  private safeSince?: number;
  private needsPlacement = true;
  private firstPlacement = true;
  private cancelled = false;
  private gripMissingAt?: number;
  private gripStableAt?: number;
  private gripIdentity?: XRInputSource;
  private previousGripValid = false;
  private positionFallback = false;
  private hoverSince?: number;
  private leftSince?: number;

  get anchor(): 'hand' | 'viewer-fallback' | 'hidden' { return this.visible ? this.mode ?? 'hidden' : 'hidden'; }
  get activeMode(): 'hand' | 'viewer-fallback' | undefined { return this.mode; }
  get height(): number { return this.width * IMMERSIVE_MENU_GEOMETRY.aspect; }
  /** Reading/scrolling uses a world-fixed surface. Hand following is explicit for
   * genuinely handheld content; neither mode filters the tracked head or input ray. */
  begin(viewer: PerspectiveCamera, now: number, placement: 'world' | 'hand' = 'world'): void {
    this.logicalOpen = true; this.mode = undefined; this.visible = false; this.opacity = 0;
    this.firstPlacement = this.needsPlacement = true; this.previousTime = undefined;
    this.gripMissingAt = this.gripStableAt = undefined; this.gripIdentity = undefined;
    this.worldStable = placement === 'world'; this.behindViewerSince = undefined;
    this.previousGripValid = false; this.positionFallback = this.worldStable;
    this.safeSince = undefined; this.hoverSince = this.leftSince = undefined;
    this.frozen = false; this.reason = this.reasonCode = ''; this.appearanceAt = now;
    this.openingView(viewer); this.epoch++;
  }
  end(): void {
    this.logicalOpen = this.visible = this.frozen = false; this.opacity = 0;
    this.mode = undefined; this.previousTime = undefined; this.reason = this.reasonCode = '';
    this.hoverSince = this.leftSince = undefined; this.epoch++;
    this.behindViewerSince = undefined;
  }
  consumeCancellation(): boolean { const value = this.cancelled; this.cancelled = false; return value; }
  private openingView(viewer: PerspectiveCamera): void {
    this.rotation.setFromQuaternion(viewer.quaternion, 'YXZ'); this.rotation.x = this.rotation.z = 0;
    this.forward.set(0, 0, -1).applyEuler(this.rotation);
    this.viewerPosition.copy(viewer.position).addScaledVector(this.forward, IMMERSIVE_MENU_GEOMETRY.viewerDistance);
    this.viewerPosition.y += IMMERSIVE_MENU_GEOMETRY.viewerDrop;
  }
  private changeMode(mode: 'hand' | 'viewer-fallback', viewer: PerspectiveCamera, now: number): void {
    this.mode = mode; this.width = mode === 'hand' ? IMMERSIVE_MENU_GEOMETRY.handWidth : IMMERSIVE_MENU_GEOMETRY.viewerWidth;
    this.openingView(viewer); this.needsPlacement = true; this.frozen = false; this.safeSince = undefined;
    this.previousTime = undefined; this.appearanceAt = now; this.visible = false; this.opacity = 0;
    this.hoverSince = this.leftSince = undefined; this.epoch++; this.cancelled = true;
  }
  private suspend(code: string, message: string): void {
    if (this.visible || this.frozen || this.reasonCode !== code) { this.epoch++; this.cancelled = true; }
    this.visible = this.frozen = false; this.opacity = 0; this.needsPlacement = true;
    this.firstPlacement = false; this.safeSince = undefined; this.previousTime = undefined;
    this.reasonCode = code; this.reason = message; this.hoverSince = this.leftSince = undefined;
  }
  private handSafe(head: Vector3, initial = this.needsPlacement): boolean {
    const band = initial ? { min: .55, max: .80, forward: .30, elevation: Math.PI / 6 }
      : { min: .50, max: .85, forward: .25, elevation: 35 * Math.PI / 180 };
    this.relative.subVectors(this.desired, head);
    const distance = this.relative.length();
    return distance >= band.min && distance <= band.max && this.relative.dot(this.forward) >= band.forward
      && Math.abs(Math.atan2(this.relative.y, Math.hypot(this.relative.x, this.relative.z))) <= band.elevation;
  }
  /** Reposition only the panel, retaining the current view and appearance progress. */
  private placeAhead(viewer: PerspectiveCamera, now: number): void {
    const appearanceAt = this.appearanceAt;
    this.positionFallback = true;
    this.changeMode('viewer-fallback', viewer, now);
    this.position.copy(this.viewerPosition); this.desired.copy(this.viewerPosition);
    this.previousDesired.copy(this.desired); this.previousTime = now;
    this.needsPlacement = this.firstPlacement = false; this.appearanceAt = appearanceAt;
    this.reason = this.reasonCode = ''; this.targetOrientation(viewer, true);
    this.behindViewerSince = undefined;
  }

  update(input: ImmersiveAnchorInput): void {
    if (!this.logicalOpen) return;
    const { viewer, now, gripWorld, gripSource } = input;
    const gripValid = Boolean(gripWorld && gripSource && gripWorld.elements.every(Number.isFinite));
    if (gripValid) {
      this.desired.setFromMatrixPosition(gripWorld!).addScaledVector(UP, IMMERSIVE_MENU_GEOMETRY.gripUp)
        .addScaledVector(this.forward, IMMERSIVE_MENU_GEOMETRY.gripForward);
      this.gripMissingAt = undefined;
      if (!this.previousGripValid || this.gripIdentity !== gripSource) this.gripStableAt = now;
      this.gripIdentity = gripSource;
    } else { this.gripMissingAt ??= now; this.gripStableAt = undefined; }
    if (this.mode === undefined) this.changeMode(!this.worldStable && gripValid && !input.forceViewer ? 'hand' : 'viewer-fallback', viewer, now);
    else if (this.mode === 'hand' && (input.forceViewer || (!gripValid && now - (this.gripMissingAt ?? now) >= IMMERSIVE_INPUT.fallbackDelayMs))) this.changeMode('viewer-fallback', viewer, now);
    else if (this.mode === 'viewer-fallback' && !this.positionFallback && gripValid && this.handSafe(viewer.position, true)
      && !input.forceViewer && input.neutral && !input.hasCapture
      && now - (this.gripStableAt ?? now) >= IMMERSIVE_INPUT.preferredRecoveryMs) this.changeMode('hand', viewer, now);
    this.previousGripValid = gripValid;
    if (this.mode === 'hand' && !gripValid) {
      this.suspend('xr.menu-hand-tracking', 'メニューを持つ手の位置を確認しています。'); return;
    }
    if (this.mode === 'hand') {
      this.desired.setFromMatrixPosition(gripWorld!).addScaledVector(UP, IMMERSIVE_MENU_GEOMETRY.gripUp)
        .addScaledVector(this.forward, IMMERSIVE_MENU_GEOMETRY.gripForward);
      if (!this.handSafe(viewer.position)) {
        this.placeAhead(viewer, now);
      }
    } else this.desired.copy(this.viewerPosition);
    // A fixed reading surface does not chase normal head turns. Recover only
    // after it stays behind horizontal gaze, and never move it during a drag.
    if (this.worldStable && !input.hasCapture && !this.frozen) {
      this.lookDirection.set(0, 0, -1).applyQuaternion(viewer.quaternion); this.lookDirection.y = 0;
      this.toPanel.subVectors(this.viewerPosition, viewer.position); this.toPanel.y = 0;
      if (this.lookDirection.lengthSq() > .01 && this.lookDirection.dot(this.toPanel) < 0) {
        this.behindViewerSince ??= now;
        if (now - this.behindViewerSince >= IMMERSIVE_MENU_GEOMETRY.behindViewerDwellMs) this.placeAhead(viewer, now);
      } else this.behindViewerSince = undefined;
    } else this.behindViewerSince = undefined;
    const elapsedSeconds = this.previousTime === undefined ? 0 : Math.max(0, (now - this.previousTime) / 1000);
    this.speedMetersPerSecond = this.mode === 'viewer-fallback' ? 0 : elapsedSeconds > 0
      ? this.desired.distanceTo(this.previousDesired) / elapsedSeconds : Infinity;
    this.previousTime = now; this.previousDesired.copy(this.desired);
    if (this.needsPlacement) {
      this.safeSince ??= now;
      if (!this.firstPlacement && now - this.safeSince < IMMERSIVE_MENU_GEOMETRY.safeDwellMs) {
        this.reasonCode = 'xr.menu-hand-stabilizing'; this.reason = '手の位置が安定するまでお待ちください。'; return;
      }
      this.position.copy(this.desired); this.appearanceAt = now;
      this.opacity = 0; this.visible = true; this.needsPlacement = this.firstPlacement = false;
      this.reason = this.reasonCode = ''; this.epoch++;
      this.targetOrientation(viewer, true);
    }
    if (this.frozen && (this.desired.distanceTo(this.frozenDesired) > IMMERSIVE_MENU_GEOMETRY.frozenHandLimitMeters
      || viewer.position.distanceTo(this.frozenHead) > IMMERSIVE_MENU_GEOMETRY.frozenHeadLimitMeters)) {
      this.frozen = false; this.cancelled = true; this.epoch++;
    }
    if (!this.frozen) {
      const alpha = 1 - Math.exp(-elapsedSeconds / IMMERSIVE_MENU_GEOMETRY.followSeconds);
      if (this.mode === 'hand' && this.position.distanceTo(this.desired) > IMMERSIVE_MENU_GEOMETRY.deadbandMeters) this.position.lerp(this.desired, alpha);
      this.targetOrientation(viewer, false, alpha);
    }
    this.matrix.compose(this.position, this.quaternion, ONE);
    this.clearance.measure(viewer.position, this.matrix, this.width, this.height);
    if (!this.clearance.safe()) {
      // Do not render a filtered or frozen panel through the viewer's face.
      this.placeAhead(viewer, now);
      this.matrix.compose(this.position, this.quaternion, ONE);
      this.clearance.measure(viewer.position, this.matrix, this.width, this.height);
      if (!this.clearance.safe()) {
        this.suspend('xr.menu-viewer-tracking', '視点の位置を確認しています。'); return;
      }
    }
    this.visible = true;
    this.opacity = input.reducedMotion ? 1 : Math.max(0, Math.min(1, (now - this.appearanceAt) / IMMERSIVE_MENU_GEOMETRY.appearanceMs));
  }
  private targetOrientation(viewer: PerspectiveCamera, immediate: boolean, alpha = 1): void {
    if (this.mode === 'viewer-fallback') this.targetQuaternion.setFromEuler(this.rotation);
    else {
      this.relative.subVectors(viewer.position, this.position);
      const yaw = Math.atan2(this.relative.x, this.relative.z);
      const pitch = Math.max(-Math.PI / 6, Math.min(Math.PI / 6, Math.atan2(this.relative.y, Math.hypot(this.relative.x, this.relative.z))));
      this.targetQuaternion.setFromEuler(this.rotation.set(-pitch, yaw, 0, 'YXZ'));
    }
    if (immediate) this.quaternion.copy(this.targetQuaternion);
    else if (this.quaternion.angleTo(this.targetQuaternion) > IMMERSIVE_MENU_GEOMETRY.orientationDeadbandRadians) this.quaternion.slerp(this.targetQuaternion, alpha);
  }
  freezeForPress(head: Vector3): void {
    if (!this.visible) return;
    this.frozen = true; this.frozenDesired.copy(this.desired); this.frozenHead.copy(head);
  }
  observeInteraction(hovered: boolean, captured: boolean, head: Vector3, now: number): void {
    if (!this.visible) return;
    if (hovered) {
      this.leftSince = undefined; this.hoverSince ??= now;
      if (!this.frozen && now - this.hoverSince >= IMMERSIVE_MENU_GEOMETRY.hoverFreezeMs
        && this.speedMetersPerSecond < IMMERSIVE_MENU_GEOMETRY.hoverMaxMetersPerSecond) this.freezeForPress(head);
    } else {
      this.hoverSince = undefined; this.leftSince ??= now;
      if (!captured && now - this.leftSince >= IMMERSIVE_MENU_GEOMETRY.leaveMs) this.frozen = false;
    }
  }
}
