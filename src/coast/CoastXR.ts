import { Euler, Group, Matrix4, PerspectiveCamera, Ray, Vector3, type Scene, type WebGLRenderer, type WebXRManager } from 'three';
import { ImmersiveControls } from '../xr/ImmersiveControls';
import { ImmersiveVignette } from '../xr/ImmersiveVignette';
import { ImmersiveMenu, type ImmersiveMenuItem } from '../xr/ImmersiveMenu';
import { ImmersiveSession } from '../xr/ImmersiveSession';
import { ImmersivePointers } from '../xr/ImmersivePointers';
import { ImmersiveMenuAnchor } from '../xr/ImmersiveMenuAnchor';
import { ImmersivePreferences, type XRInteractionRuntime, type XRMenuHand, type XRMenuMotion } from '../xr/ImmersivePreferences';
import { immersiveGuide, menuButton } from '../xr/ImmersiveRoles';
import { ImmersiveControllerModels, readControllerModelProbeRequest, readControllerResourceProbeRequest } from '../xr/ImmersiveControllerModels';
import type { ImmersiveUIHost } from '../xr/ImmersiveProjection';
import type { UIAvailability } from './ui/ExplorationCommands';
import type { ExplorationPosture, PostureResult } from './CoastControls';
import type { CoastControls } from './CoastControls';
import type { DesktopGrabTarget, GrabOcclusion } from './DesktopGrab';
import { WorldXRGrab } from './WorldXRGrab';

interface Binding {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly controls: CoastControls;
  readonly openMenu: () => void;
  readonly onMenuOpen: () => void;
  readonly interaction: (viewer: PerspectiveCamera) => string | null;
  readonly interact: (viewer: PerspectiveCamera) => void;
  readonly blocking: () => boolean;
  readonly status: () => string;
  readonly worldRevision: () => number;
  readonly sceneInputObservation?: () => { readonly monitorHeld: boolean; readonly monitorVisible: boolean;
    readonly monitorMatrix: readonly number[] | null; readonly worldHeld: boolean;
    readonly worldTargets: readonly { readonly matrix: readonly number[]; readonly visible: boolean }[] };
  readonly ui?: ImmersiveUIHost;
  readonly grabTargets?: readonly DesktopGrabTarget[];
  readonly grabOccluded?: GrabOcclusion;
}

const UP = new Vector3(0, 1, 0);

export class CoastXR {
  readonly rig = new Group();
  readonly camera = new PerspectiveCamera();
  readonly session: ImmersiveSession;
  private readonly pose = new PerspectiveCamera();
  private readonly poseMatrix = new Matrix4();
  private readonly localPosition = new Vector3();
  private readonly rotation = new Euler(0, 0, 0, 'YXZ');
  private readonly horizontal = new Vector3();
  private readonly headOffset = new Vector3();
  private readonly navigationView = { yaw: 0, headOffset: this.headOffset };
  private readonly bodyOrigin = new Vector3();
  private readonly input = new ImmersiveControls();
  private readonly preferences = new ImmersivePreferences();
  private lastInteractionPreferences = this.preferences.read();
  private lastReducedMotion = this.preferences.reducedMotion;
  private readonly vignette = new ImmersiveVignette();
  private readonly movementStart = new Vector3();
  private movementSampleReady = false;
  private readonly menuAnchor = new ImmersiveMenuAnchor();
  private readonly gripWorld = new Matrix4();
  private readonly xr: WebXRManager;
  private readonly stopPreferences: () => void;
  private readonly models: ImmersiveControllerModels;
  private readonly worldGrab = new WorldXRGrab(this.rig);
  private readonly pointers = new ImmersivePointers(this.rig, source => this.scenePresses.delete(source));
  private readonly inputRay = new Ray();
  private resetPose?: { position: Vector3; yaw: number };
  private readonly postureView = { headOffset: new Vector3() };
  private readonly scenePresses = new Set<XRInputSource>();
  private menu?: ImmersiveMenu;
  private binding?: Binding;
  private active: XRSession | null = null;
  private reference: XRReferenceSpace | null = null;
  private anchorPending = true;
  private tracked = false;
  private previouslyTracked = false;
  private eyeHeight = 0;
  private seatOffset = 0;
  private hintsUntil = 0;
  private frameId = 0;
  private sessionEpoch = 0;
  private poseEpoch = 0;
  private lastInputEpoch = -1;

  constructor(private readonly renderer: WebGLRenderer) {
    const xr = this.xr = renderer.xr;
    this.rig.name = 'vr-exploration-rig';
    this.rig.add(this.camera, this.vignette.object);
    this.models = new ImmersiveControllerModels(this.rig, renderer);
    renderer.domElement.addEventListener('lumen-xr-model-probe-request', this.onModelProbeRequest);
    // One shared UI-proxy environment is prepared outside the XR frame loop.
    void this.models.prepare();
    this.session = new ImmersiveSession(xr, () => this.models.prepare());
    this.input.setMenuHand(this.preferences.read().menuHand);
    this.stopPreferences = this.preferences.observe(() => this.onPreferencesChanged());
    this.session.observe((_, session) => this.bindSession(session));
    void this.session.checkSupport();
  }

  get hasTracking(): boolean { return this.tracked; }

  get menuOpen(): boolean { return this.menu?.open ?? false; }

  get isGrabbingWorldObject(): boolean { return this.worldGrab.isGrabbing; }
  get sceneInputReady(): boolean {
    return Boolean(this.active && this.tracked && this.reference && this.active.visibilityState === 'visible'
      && this.input.ready && !this.menuOpen);
  }
  readInteractionPreferences() { return this.preferences.read(); }
  setMenuHand(hand: XRMenuHand): void { this.preferences.setMenuHand(hand); }
  setMenuMotion(mode: XRMenuMotion): void { this.preferences.setMenuMotion(mode); }
  setVignette(enabled: boolean): void { this.preferences.setVignette(enabled); }
  readInteractionRuntime(): XRInteractionRuntime {
    let availability: UIAvailability = { enabled: true };
    if (!this.active) availability = { enabled: false, reason: { code: 'xr.session-not-presenting', message: 'VRを開始すると、接続した入力に合わせた操作方法を確認できます。' } };
    else if (!this.tracked || !this.input.uiSource) availability = { enabled: false, reason: { code: 'xr.input-tracking', message: '選択に使う入力の位置を確認しています。' } };
    else if (!this.input.ready) availability = { enabled: false, reason: { code: 'xr.input-neutral', message: 'トリガー、グリップ、ボタンとスティックを一度離してください。' } };
    else if (this.menuOpen && this.menuAnchor.reason) availability = { enabled: false, reason: { code: this.menuAnchor.reasonCode, message: this.menuAnchor.reason } };
    const source = this.input.uiSource;
    const menuSource = this.input.menuSource, pointSource = this.input.pointSource;
    return { menuHand: this.input.menuHand, pointHand: this.input.pointHand, inputMode: this.input.mode,
      effectivePointHand: source?.handedness === 'left' || source?.handedness === 'right' ? source.handedness : undefined,
      anchor: this.menuAnchor.anchor, rearming: Boolean(this.active && !this.input.ready), availability,
      guide: immersiveGuide({ menuHand: this.input.menuHand, menuSource: menuSource && this.input.sourceTracked(menuSource) ? menuSource : undefined,
        pointSource: pointSource && this.input.sourceTracked(pointSource) ? pointSource : undefined,
        effectivePointHand: source?.handedness === 'left' || source?.handedness === 'right' ? source.handedness : undefined,
        temporaryPointer: this.input.temporaryPointer, inputMode: this.input.mode, modelNotice: this.models.representationNotice }) };
  }

  bind(binding: Binding): void {
    this.binding = binding;
    this.worldGrab.bind(binding.grabTargets, binding.grabOccluded);
    binding.scene.add(this.rig);
    if (this.menu) {
      binding.scene.add(...this.menu.elements);
      this.menu.bindHost(binding.ui, this.active ?? undefined, () => void this.session.stop());
    }
    this.camera.copy(binding.camera, false);
    binding.controls.setDesktopInputEnabled(!this.active);
    this.relocate();
  }

  relocate(): void {
    this.resetVignette();
    this.worldGrab.release();
    this.anchorPending = true;
    this.resetPose = undefined;
    this.tracked = false;
    this.previouslyTracked = false;
    this.input.reset(); this.models.hide(); this.poseEpoch++;
    this.closeMenu();
  }

  openMenu(title: string, items: readonly ImmersiveMenuItem[]): void {
    if (!this.tracked || !this.binding) return;
    this.worldGrab.release();
    const menu = this.ensureMenu();
    if (!menu.open) this.binding.onMenuOpen();
    this.input.pauseMovement();
    menu.bindHost(this.binding.ui, this.active ?? undefined, () => void this.session.stop());
    menu.show(this.pose, title, items);
    this.beginMenuPresentation();
  }

  openWorkspace(): void {
    if (!this.tracked || !this.binding?.ui) return;
    this.worldGrab.release(); this.binding.onMenuOpen(); this.input.pauseMovement();
    this.binding.ui.openHome();
    this.ensureMenu().showView(this.pose);
    this.beginMenuPresentation();
  }

  readPostureAvailability(next: ExplorationPosture): UIAvailability {
    if (!this.active || !this.reference || !this.tracked || this.active.visibilityState !== 'visible') {
      return { enabled: false, reason: { code: 'XR_TRACKING_UNAVAILABLE', message: '頭の位置を追跡できる状態で、もう一度操作してください。' } };
    }
    this.postureView.headOffset.subVectors(this.pose.position, this.binding!.camera.position);
    return this.binding!.controls.readPostureAvailability(next, this.postureView);
  }

  requestPosture(next: ExplorationPosture): PostureResult {
    const availability = this.readPostureAvailability(next);
    if (!availability.enabled) return { changed: false, reason: availability.reason };
    const result = this.binding!.controls.requestPosture(next, this.postureView);
    if (!('reason' in result) && result.changed) {
      this.resetVignette();
      this.syncRig(this.binding!); this.updateViewer();
      this.worldGrab.release(); this.binding!.onMenuOpen(); this.input.pauseMovement();
      this.input.rearm(); this.menu?.cancelPresses();
      if (this.menuOpen) this.menuAnchor.begin(this.pose, performance.now());
    }
    return result;
  }

  uiDiagnostics() {
    return this.menu?.diagnostics();
  }
  private handheldDiagnostics() {
    return { menuHand: this.input.menuHand, pointHand: this.input.pointHand,
      anchorMode: this.menuAnchor.anchor, inputMode: this.input.mode, rearming: !this.input.ready,
      frozen: this.menuAnchor.frozen, panelVisible: this.menu?.visible ?? false, opacity: this.menu?.opacity ?? 0,
      anchorSpeedMetersPerSecond: Number.isFinite(this.menuAnchor.speedMetersPerSecond) ? this.menuAnchor.speedMetersPerSecond : undefined,
      clearance: { valid: this.menuAnchor.clearance.result.valid, signedPlaneDistanceMeters: this.menuAnchor.clearance.result.signedPlaneMeters,
        nearestDistanceMeters: this.menuAnchor.clearance.result.nearestMeters },
      hitReady: this.menu?.hitReady ?? false, ...this.frameState(), sourceEpoch: this.input.sourceEpoch, poseEpoch: this.poseEpoch,
      rigMatrix: [...this.rig.matrixWorld.elements], ...this.pointers.diagnostics(this.active?.inputSources),
      feedback: this.menu?.feedbackKind ?? 'idle', targetId: this.menu?.targetId,
      models: this.models.diagnostics(), resources: this.models.resourceDiagnostics(),
      sceneInputReady: this.sceneInputReady };
  }
  private frameState() {
    return { frameId: this.frameId, inputEpoch: this.input.epoch, presentationEpoch: this.menuAnchor.epoch,
      sessionEpoch: this.sessionEpoch, worldRevision: this.binding?.worldRevision() ?? 0 };
  }
  private observing(): boolean { return this.renderer.domElement?.hasAttribute('data-xr-observe') === true; }
  private readonly onModelProbeRequest = (event: Event): void => {
    const canvas = this.renderer.domElement;
    if (!this.observing() || !canvas.hasAttribute('data-xr-model-probe') || !(event instanceof CustomEvent)) return;
    const resources = readControllerResourceProbeRequest(event.detail);
    if (resources) {
      canvas.dispatchEvent(new CustomEvent('lumen-xr-model-probe-result', { detail: {
        request: resources.request, kind: resources.kind, resources: this.models.probeResources(),
      } }));
      return;
    }
    if (!this.active) return;
    const request = readControllerModelProbeRequest(event.detail);
    if (!request) return;
    canvas.dispatchEvent(new CustomEvent('lumen-xr-model-probe-result', { detail: { request: request.request,
      side: request.side, ...this.frameState(), observation: this.models.probe(request.side, request.response) } }));
  };
  /** Only the final main world render calls this; reflection/preparation renders do not. */
  observeMainRender(renderer: WebGLRenderer, phase: 'before' | 'after'): void {
    if (renderer !== this.renderer || !this.active || !this.observing()) return;
    renderer.domElement.dispatchEvent(new CustomEvent('lumen-xr-frame-observation', { detail: {
      phase, ...this.frameState(), open: this.menuOpen, panelVisible: this.menu?.visible ?? false,
      opacity: this.menu?.opacity ?? 0, hitReady: this.menu?.hitReady ?? false,
      sceneInputReady: this.sceneInputReady,
      ...(phase === 'after' ? { sceneInput: this.binding?.sceneInputObservation?.() } : {}),
    } }));
  }

  private ensureMenu(): ImmersiveMenu {
    if (!this.menu) {
      this.menu = new ImmersiveMenu(); this.menu.managePresentation(); this.menu.bindRuntimeReader(() => this.handheldDiagnostics());
      this.binding!.scene.add(...this.menu.elements);
    }
    this.menu.bindHost(this.binding?.ui, this.active ?? undefined, () => void this.session.stop());
    return this.menu;
  }

  closeMenu(): void {
    this.resetVignette();
    this.menu?.close();
    this.binding?.ui?.close();
    this.scenePresses.clear();
    this.menuAnchor.end(); this.input.rearm();
  }
  private beginMenuPresentation(): void {
    this.resetVignette();
    this.input.rearm(); this.scenePresses.clear(); this.pointers.clear();
    this.menuAnchor.begin(this.pose, performance.now());
  }
  private onPreferencesChanged(): void {
    const preferences = this.preferences.read(), reducedMotion = this.preferences.reducedMotion;
    const inputChanged = preferences.menuHand !== this.lastInteractionPreferences.menuHand
      || preferences.menuMotion !== this.lastInteractionPreferences.menuMotion || reducedMotion !== this.lastReducedMotion;
    this.lastInteractionPreferences = preferences; this.lastReducedMotion = reducedMotion;
    if (!preferences.vignette) this.vignette.reset();
    // A visual comfort toggle does not change input roles or invalidate held objects.
    if (!inputChanged) return;
    this.input.setMenuHand(preferences.menuHand); this.input.rearm();
    this.worldGrab.release(); this.scenePresses.clear(); this.pointers.clear(); this.menu?.cancelPresses();
    this.binding?.onMenuOpen();
    if (this.menuOpen) this.menuAnchor.begin(this.pose, performance.now());
  }
  private inputMethodHint(): string {
    if (this.input.temporaryPointer) {
      const side = this.input.uiSource?.handedness;
      return `${side === 'left' ? '左手' : side === 'right' ? '右手' : '利用できる入力'}で一時的に選択します。保存した移動とボタンの役割は変更しません。`;
    }
    if (this.input.mode === 'gaze') return '視線のポインターと決定操作で選択します。';
    if (this.input.mode === 'hand') return '手のポインターと決定操作で選択します。物理ボタンは割り当てません。';
    if (this.menuAnchor.activeMode === 'viewer-fallback') return '正面にメニューを表示しています。';
    return '';
  }

  releaseUnavailableWorldGrab(): void {
    this.worldGrab.releaseUnavailable();
  }

  update(frame: XRFrame | undefined, dt: number): PerspectiveCamera {
    const binding = this.binding!;
    if (!this.active) { this.resetVignette(); return binding.camera; }
    this.frameId++;
    const reference = this.xr.getReferenceSpace();
    if (reference !== this.reference) {
      this.resetVignette();
      if (this.reference && this.previouslyTracked) this.onReferenceReset();
      this.menu?.cancelPresses(); this.scenePresses.clear(); this.pointers.clear(); this.input.reset(); this.poseEpoch++;
      this.worldGrab.release();
      this.reference?.removeEventListener('reset', this.onReferenceReset);
      this.reference = reference;
      this.reference?.addEventListener('reset', this.onReferenceReset);
    }
    const tracking = frame?.session === this.active && reference && frame.getViewerPose(reference);
    if (!tracking || !frame || !reference) {
      this.clearInput();
      return this.previouslyTracked ? this.pose : binding.camera;
    }

    this.poseMatrix.fromArray(tracking.transform.matrix);
    this.localPosition.setFromMatrixPosition(this.poseMatrix);
    if (this.anchorPending) this.anchor(binding);
    this.updateViewer();
    this.tracked = this.previouslyTracked = true;
    if (this.active.visibilityState !== 'visible') {
      this.clearInput();
      return this.pose;
    }

    const input = this.input.sample(frame, reference, this.menuOpen);
    if (this.lastInputEpoch !== this.input.epoch) {
      this.lastInputEpoch = this.input.epoch; this.menu?.cancelPresses(); this.scenePresses.clear(); this.pointers.clear();
      this.worldGrab.release(); binding.onMenuOpen();
    }
    let moving = false;
    if (binding.blocking()) this.input.pauseMovement();
    else if (input.menu) {
      if (this.menuOpen) this.closeMenu();
      else if (binding.ui) this.openWorkspace();
      else binding.openMenu();
    } else if (this.menuOpen) {
      this.menu?.scroll(input.menuScroll * 720 * (Number.isFinite(dt) ? Math.max(0, Math.min(.05, dt)) : 0));
    }
    else {
      if (input.snap) this.snap(input.snap);
      this.rotation.setFromQuaternion(this.pose.quaternion, 'YXZ');
      this.navigationView.yaw = this.rotation.y;
      this.headOffset.subVectors(this.pose.position, binding.camera.position);
      // Measure only artificial body movement; tracked head motion and snap turns are excluded.
      this.movementStart.copy(binding.camera.position);
      binding.controls.updateXR(dt, input, this.navigationView);
      const displacement = this.movementStart.distanceTo(binding.camera.position);
      const validDelta = Number.isFinite(dt) && dt > 0;
      moving = this.movementSampleReady && validDelta && displacement > 0.000001 && displacement / dt > 0.05;
      // The first valid update may settle the body onto its initial support surface.
      if (validDelta) this.movementSampleReady = true;
    }

    this.syncRig(binding); this.updateViewer();
    this.models.update(frame, reference, this.frameId,
      [this.input.menuSource, this.input.pointSource].filter((source): source is XRInputSource => source !== undefined));
    const menu = this.ensureMenu();
    if (binding.ui?.readView() && !menu.open && !binding.blocking()) { menu.showView(this.pose); this.beginMenuPresentation(); }
    menu.refresh();
    if (!menu.open && this.menuAnchor.activeMode) { this.menuAnchor.end(); this.input.rearm(); binding.onMenuOpen(); }
    if (menu.open) {
      const source = this.input.preciseMenuGrip;
      const grip = source?.gripSpace ? frame.getPose(source.gripSpace, reference) : undefined;
      if (grip && !grip.emulatedPosition) this.gripWorld.fromArray(grip.transform.matrix).premultiply(this.rig.matrixWorld);
      this.menuAnchor.update({ viewer: this.pose, gripWorld: grip && !grip.emulatedPosition ? this.gripWorld : undefined,
        gripSource: source, forceViewer: this.input.temporaryPointer || this.input.mode === 'hand' || this.input.mode === 'gaze',
        neutral: this.input.neutralNow, hasCapture: menu.hasCapture, reducedMotion: this.preferences.reducedMotion, now: performance.now() });
      if (this.menuAnchor.consumeCancellation()) {
        menu.cancelPresses(); this.scenePresses.clear(); this.input.rearm(); binding.onMenuOpen();
      }
      menu.applyPresentation({ matrix: this.menuAnchor.matrix, width: this.menuAnchor.width,
        visible: this.menuAnchor.visible, opacity: this.menuAnchor.opacity, epoch: this.menuAnchor.epoch,
        inputEpoch: this.input.epoch, inputReady: this.input.ready });
    }
    const runtime = this.readInteractionRuntime();
    const methodHint = this.inputMethodHint();
    const methodNeedsDraw = this.input.temporaryPointer || this.input.mode === 'hand' || this.input.mode === 'gaze'
      || (this.menuOpen && this.menuAnchor.activeMode === 'viewer-fallback');
    menu.setMethodStatus(!runtime.availability.enabled ? runtime.availability.reason.message : methodHint || this.models.status,
      methodNeedsDraw);
    menu.setFrameState(this.frameState()); menu.refresh();
    this.pointers.update(frame, reference, menu, this.input.uiSource, this.input.ready);
    this.menuAnchor.observeInteraction(menu.hovered, menu.hasCapture, this.pose.position, performance.now());
    const canGrab = this.sceneInputReady && !binding.blocking();
    const grabHint = canGrab ? this.worldGrab.update(frame, reference) : this.worldGrab.release();
    if (!this.menuOpen || !menu.visible) {
      const source = this.input.menuSource;
      const showLauncher = !source || !this.input.sourceTracked(source) || menuButton(source) === undefined;
      const interaction = canGrab && !grabHint && binding.interaction(this.pose);
      const hint = this.menuOpen && !menu.visible ? this.menuAnchor.reason : methodHint || binding.status() || grabHint
        || (interaction ? `${this.input.pointHand === 'right' ? '右' : '左'}トリガー  ${interaction}` : '')
        || (showLauncher && performance.now() < this.hintsUntil ? '操作メニューから移動と入力の方法を確認できます。' : '');
      this.menu?.showHint(this.pose, hint, showLauncher);
    }
    // UI callbacks above can open a menu after controls have already moved this frame.
    if (!this.sceneInputReady || binding.blocking()) this.resetVignette();
    else this.vignette.update(dt, this.preferences.read().vignette, moving, this.pose);
    return this.pose;
  }

  dispose(): void {
    this.renderer.domElement.removeEventListener('lumen-xr-model-probe-request', this.onModelProbeRequest);
    this.bindSession(null);
    this.session.dispose();
    this.stopPreferences(); this.preferences.dispose();
    this.menu?.dispose();
    this.pointers.dispose();
    this.models.dispose();
    this.vignette.dispose();
    this.rig.removeFromParent();
  }

  private bindSession(session: XRSession | null): void {
    if (session === this.active) return;
    this.active?.removeEventListener('select', this.onSelect);
    this.active?.removeEventListener('selectstart', this.onSelectStart);
    this.active?.removeEventListener('selectend', this.onSelectEnd);
    this.active?.removeEventListener('visibilitychange', this.onVisibility);
    this.active?.removeEventListener('squeezestart', this.onSqueezeStart);
    this.active?.removeEventListener('squeezeend', this.onSqueezeEnd);
    this.active?.removeEventListener('inputsourceschange', this.onSourcesChange);
    this.worldGrab.reset(); this.pointers.reset(); this.models.reset(); this.scenePresses.clear();
    this.reference?.removeEventListener('reset', this.onReferenceReset);
    this.reference = null;
    if (this.active && this.previouslyTracked) {
      this.rotation.setFromQuaternion(this.pose.quaternion, 'YXZ');
      this.binding?.controls.alignDesktopView(this.rotation.y, this.rotation.x);
    }
    this.active = session;
    if (!session) this.menu?.hideSurfaces();
    this.sessionEpoch++; this.poseEpoch++;
    this.menu?.bindHost(this.binding?.ui, session ?? undefined, () => void this.session.stop());
    this.active?.addEventListener('select', this.onSelect);
    this.active?.addEventListener('selectstart', this.onSelectStart);
    this.active?.addEventListener('selectend', this.onSelectEnd);
    this.active?.addEventListener('visibilitychange', this.onVisibility);
    this.active?.addEventListener('squeezestart', this.onSqueezeStart);
    this.active?.addEventListener('squeezeend', this.onSqueezeEnd);
    this.active?.addEventListener('inputsourceschange', this.onSourcesChange);
    this.binding?.controls.setDesktopInputEnabled(!session);
    this.relocate();
    this.input.reset();
    this.hintsUntil = session ? performance.now() + 7200 : 0;
  }

  private inputAllowed(event: XRInputSourceEvent): boolean {
    if (!this.active || !this.reference || !this.binding || !this.tracked
      || this.binding.blocking() || this.worldGrab.isGrabbing || this.active.visibilityState !== 'visible'
      || event.frame.session !== this.active || !this.input.ready || event.inputSource !== this.input.uiSource) return false;
    let connected = false;
    for (const source of this.active.inputSources) if (source === event.inputSource) connected = true;
    if (!connected) return false;
    if (this.pointers.rayFor(event.inputSource, event.frame, this.reference, this.inputRay)) return true;
    this.menu?.removeSource(event.inputSource); this.scenePresses.delete(event.inputSource); this.input.rearm();
    return false;
  }

  private readonly onSelectStart = (event: XRInputSourceEvent): void => {
    if (event.frame.session !== this.active) return;
    this.input.selectStart(event.inputSource);
    if (!this.inputAllowed(event)) return;
    const menu = this.ensureMenu();
    if (this.menuOpen || menu.testRay(this.inputRay)) {
      menu.start(event.inputSource, this.inputRay);
      if (menu.hasCapture) this.menuAnchor.freezeForPress(this.pose.position);
    } else if (this.sceneInputReady && event.inputSource === this.input.pointSource
      && !event.inputSource.hand && event.inputSource.targetRayMode === 'tracked-pointer') this.scenePresses.add(event.inputSource);
  };

  private readonly onSelect = (event: XRInputSourceEvent): void => {
    if (!this.inputAllowed(event)) return;
    const menu = this.ensureMenu();
    if (this.menuOpen || menu.testRay(this.inputRay)) {
      if (menu.select(event.inputSource, this.inputRay)) {
        if (this.binding!.ui) this.openWorkspace(); else this.binding!.openMenu();
      }
      if (!menu.open && this.menuAnchor.activeMode) {
        this.menuAnchor.end(); this.input.rearm(); this.binding!.onMenuOpen(); this.pointers.clear();
      }
    } else if (this.sceneInputReady && event.inputSource === this.input.pointSource
      && this.scenePresses.delete(event.inputSource)) this.binding!.interact(this.pose);
  };

  private readonly onSelectEnd = (event: XRInputSourceEvent): void => {
    if (event.frame.session !== this.active) return;
    this.input.selectEnd(event.inputSource);
    this.menu?.end(event.inputSource); this.scenePresses.delete(event.inputSource);
  };

  private referenceForGrab(): XRReferenceSpace | null {
    if (!this.sceneInputReady || !this.binding || this.binding.blocking()
      || this.active?.visibilityState !== 'visible' || this.xr.getReferenceSpace() !== this.reference) return null;
    return this.reference;
  }

  private readonly onSqueezeStart = (event: XRInputSourceEvent): void => {
    if (event.frame.session === this.active) {
      this.input.squeezeStart(event.inputSource);
      if (this.input.sourceTracked(event.inputSource)) this.worldGrab.start(event, this.referenceForGrab());
    }
  };

  private readonly onSqueezeEnd = (event: XRInputSourceEvent): void => {
    if (event.frame.session === this.active) { this.input.squeezeEnd(event.inputSource); this.worldGrab.end(event, this.referenceForGrab()); }
  };

  private readonly onSourcesChange = ({ removed }: XRInputSourcesChangeEvent): void => {
    this.resetVignette();
    this.worldGrab.removeSources(removed);
    this.models.removeSources(removed);
    for (const source of removed) { this.input.removeSource(source); this.menu?.removeSource(source); this.scenePresses.delete(source); }
    this.input.rearm(); this.pointers.clear(); this.binding?.onMenuOpen();
  };

  private readonly onVisibility = (): void => {
    if (this.active?.visibilityState !== 'visible') this.clearInput();
  };

  private readonly onReferenceReset = (): void => {
    this.resetVignette();
    // Recenter the next tracked pose at the same virtual location and heading.
    if (this.previouslyTracked) {
      this.rotation.setFromQuaternion(this.pose.quaternion, 'YXZ');
      this.binding?.controls.alignDesktopView(this.rotation.y, this.rotation.x);
    }
    const position = this.previouslyTracked ? this.pose.position.clone() : undefined;
    const yaw = this.rotation.y;
    this.worldGrab.release(); this.menu?.cancelPresses(); this.scenePresses.clear(); this.pointers.clear();
    this.anchorPending = true; this.tracked = this.previouslyTracked = false;
    this.resetPose = position ? { position, yaw } : undefined;
    this.input.reset(); this.models.hide(); this.poseEpoch++; this.closeMenu();
  };

  private resetVignette(): void {
    this.vignette.reset();
    this.movementSampleReady = false;
  }

  private clearInput(): void {
    this.resetVignette();
    this.worldGrab.release();
    this.menu?.cancelPresses(); this.scenePresses.clear(); this.pointers.clear();
    if (this.tracked) { this.poseEpoch++; this.input.reset(); this.closeMenu(); this.binding?.onMenuOpen(); }
    this.tracked = false;
    this.models.hide();
    this.menu?.hideSurfaces();
  }

  private anchor({ camera, controls }: Binding): void {
    this.anchorPending = false;
    this.rotation.setFromRotationMatrix(this.poseMatrix, 'YXZ');
    this.rig.rotation.set(0, (this.resetPose?.yaw ?? camera.rotation.y) - this.rotation.y, 0);
    this.horizontal.set(this.localPosition.x, 0, this.localPosition.z).applyQuaternion(this.rig.quaternion);
    this.rig.position.copy(camera.position).sub(this.horizontal);
    if (this.resetPose) this.rig.position.copy(this.resetPose.position).sub(
      this.localPosition.clone().applyQuaternion(this.rig.quaternion));
    this.bodyOrigin.copy(camera.position);
    this.eyeHeight = controls.eyeHeight;
    this.seatOffset = this.resetPose ? this.rig.position.y - (camera.position.y - this.eyeHeight)
      : controls.currentMovement === 'crouch' ? this.eyeHeight - this.localPosition.y : 0;
    this.resetPose = undefined;
    this.syncRig({ camera, controls });
  }

  private syncRig({ camera, controls }: Pick<Binding, 'camera' | 'controls'>): void {
    const { position } = camera;
    this.rig.position.x += position.x - this.bodyOrigin.x;
    this.rig.position.z += position.z - this.bodyOrigin.z;
    if (this.eyeHeight !== controls.eyeHeight) {
      this.seatOffset += controls.eyeHeight - this.eyeHeight;
      this.eyeHeight = controls.eyeHeight;
    }
    this.rig.position.y = position.y - this.eyeHeight + this.seatOffset;
    this.bodyOrigin.copy(position);
  }

  private snap(angle: number): void {
    // Rotate about the tracked head so a physical offset from the origin causes no sideways step.
    this.horizontal.copy(this.rig.position).sub(this.pose.position).applyAxisAngle(UP, angle);
    this.rig.position.copy(this.pose.position).add(this.horizontal);
    this.rig.rotation.y += angle;
    this.updateViewer();
  }

  private updateViewer(): void {
    this.rig.updateMatrixWorld();
    this.pose.matrix.multiplyMatrices(this.rig.matrixWorld, this.poseMatrix);
    this.pose.matrix.decompose(this.pose.position, this.pose.quaternion, this.pose.scale);
  }
}
