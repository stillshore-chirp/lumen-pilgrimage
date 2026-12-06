import type { CoastXRMovement } from '../coast/CoastControls';
import type { XRInteractionRuntime, XRMenuHand } from './ImmersivePreferences';
import { hasTouchLayout, IMMERSIVE_INPUT as I, menuButton, neutralButtonIndices, oppositeHand } from './ImmersiveRoles';

export interface ImmersiveSourceState {
  readonly source: XRInputSource;
  rayTracked: boolean;
  gripTracked: boolean;
  preciseGrip: boolean;
}
export interface ImmersiveInput extends CoastXRMovement {
  menu: boolean;
  menuScroll: number;
  snap: number;
}
export const IDLE_XR_INPUT: ImmersiveInput = {
  menu: false, flight: false, jump: false, dive: false,
  forward: 0, right: 0, vertical: 0, menuScroll: 0, snap: 0,
};
interface Buttons { menu: boolean; flight: boolean; jump: boolean; dive: boolean }
const released = (): Buttons => ({ menu: false, flight: false, jump: false, dive: false });
function controller(source: XRInputSource): boolean {
  return !source.hand && source.targetRayMode === 'tracked-pointer' && source.handedness !== 'none';
}
function pressed(source: XRInputSource | undefined, index: number | undefined): boolean {
  const button = index === undefined ? undefined : source?.gamepad?.buttons[index];
  return Boolean(button && (button.pressed || button.value >= .5));
}
function axis(source: XRInputSource | undefined, index: number): number {
  const value = source?.gamepad?.mapping === 'xr-standard' ? source.gamepad.axes[index] ?? 0 : 0;
  return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
}

/** Identity, role admission and neutral barrier. Models/DOM are never input sources. */
export class ImmersiveControls {
  private readonly records = new Map<XRInputSource, ImmersiveSourceState>();
  private readonly nativeSelect = new Set<XRInputSource>();
  private readonly nativeSqueeze = new Set<XRInputSource>();
  private relevant = new Set<XRInputSource>();
  private rays = new Set<XRInputSource>();
  private currentMenuHand: XRMenuHand = 'left';
  private menuController?: XRInputSource;
  private pointController?: XRInputSource;
  private uiPointer?: XRInputSource;
  private fallback = false;
  private missingAt?: number;
  private preferredAt?: number;
  private preferredIdentity?: XRInputSource;
  private neutralFrames = 0;
  private armed = false;
  private inputEpoch = 0;
  private identityEpoch = 0;
  private neutralValue = false;
  private buttons = released();
  private stickReady = false;
  private moveReady = false;
  private verticalReady = false;
  private focusSource?: XRInputSource;
  private currentMode: XRInteractionRuntime['inputMode'] = 'unavailable';

  get epoch(): number { return this.inputEpoch; }
  get sourceEpoch(): number { return this.identityEpoch; }
  get neutralNow(): boolean { return this.neutralValue; }
  get ready(): boolean { return this.armed; }
  get menuHand(): XRMenuHand { return this.currentMenuHand; }
  get pointHand(): XRMenuHand { return oppositeHand(this.currentMenuHand); }
  get menuSource(): XRInputSource | undefined { return this.menuController; }
  get pointSource(): XRInputSource | undefined { return this.pointController; }
  get uiSource(): XRInputSource | undefined { return this.uiPointer; }
  get mode(): XRInteractionRuntime['inputMode'] { return this.currentMode; }
  get temporaryPointer(): boolean { return this.fallback; }
  get preciseMenuGrip(): XRInputSource | undefined {
    return this.menuController && this.records.get(this.menuController)?.preciseGrip ? this.menuController : undefined;
  }
  get sources(): Iterable<ImmersiveSourceState> { return this.records.values(); }

  setMenuHand(hand: XRMenuHand): void {
    if (hand === this.currentMenuHand) return;
    this.currentMenuHand = hand;
    this.menuController = this.pointController = this.uiPointer = this.focusSource = undefined;
    this.preferredIdentity = undefined; this.missingAt = this.preferredAt = undefined;
    this.fallback = false; this.rearm();
  }
  reset(): void {
    if (this.records.size) this.identityEpoch++;
    this.records.clear(); this.relevant.clear(); this.rays.clear();
    this.nativeSelect.clear(); this.nativeSqueeze.clear();
    this.menuController = this.pointController = this.uiPointer = this.focusSource = undefined;
    this.preferredIdentity = undefined; this.missingAt = this.preferredAt = undefined;
    this.fallback = false; this.currentMode = 'unavailable'; this.rearm();
  }
  rearm(): void {
    this.inputEpoch++; this.armed = false; this.neutralFrames = 0;
    this.neutralValue = false;
    this.buttons = released(); this.stickReady = this.moveReady = this.verticalReady = false;
  }
  pauseMovement(): void { this.moveReady = this.verticalReady = false; }
  selectStart(source: XRInputSource): void { this.nativeSelect.add(source); }
  selectEnd(source: XRInputSource): void { this.nativeSelect.delete(source); }
  squeezeStart(source: XRInputSource): void { this.nativeSqueeze.add(source); }
  squeezeEnd(source: XRInputSource): void { this.nativeSqueeze.delete(source); }
  removeSource(source: XRInputSource): void {
    if (this.records.delete(source)) this.identityEpoch++;
    this.nativeSelect.delete(source); this.nativeSqueeze.delete(source);
    const relevant = this.relevant.delete(source), ray = this.rays.delete(source);
    if (relevant || ray) this.rearm();
    if (this.uiPointer === source) this.uiPointer = undefined;
  }
  sourceTracked(source: XRInputSource): boolean {
    const record = this.records.get(source); return Boolean(record?.rayTracked || record?.gripTracked);
  }
  sourceRayTracked(source: XRInputSource): boolean { return this.records.get(source)?.rayTracked === true; }

  private neutral(sources: ReadonlySet<XRInputSource>): boolean {
    for (const source of sources) {
      if (this.nativeSelect.has(source) || this.nativeSqueeze.has(source)) return false;
      const pad = source.gamepad;
      for (const index of neutralButtonIndices(source)) {
        const button = pad?.buttons[index]; if (button && (button.pressed || !Number.isFinite(button.value) || button.value > I.neutralButton)) return false;
      }
      if (Math.hypot(axis(source, 2), axis(source, 3)) > I.deadzone) return false;
    }
    return true;
  }
  private admitPointer(preferred: XRInputSource | undefined, alternate: XRInputSource | undefined, now: number, neutral: boolean): void {
    if (!preferred) { this.missingAt ??= now; this.preferredAt = undefined; this.preferredIdentity = undefined; }
    else {
      this.missingAt = undefined;
      if (this.preferredIdentity !== preferred) { this.preferredIdentity = preferred; this.preferredAt = now; }
      this.preferredAt ??= now;
    }
    if (!this.fallback && !preferred && now - (this.missingAt ?? now) >= I.fallbackDelayMs) this.fallback = true;
    if (this.fallback && preferred && now - (this.preferredAt ?? now) >= I.preferredRecoveryMs && neutral) this.fallback = false;
    this.uiPointer = this.fallback ? alternate ?? preferred : preferred;
  }

  sample(frame: XRFrame, reference: XRReferenceSpace, menuOpen: boolean, now = performance.now()): ImmersiveInput {
    const present = new Set<XRInputSource>();
    for (const source of frame.session.inputSources) {
      present.add(source);
      let record = this.records.get(source);
      if (!record) { record = { source, rayTracked: false, gripTracked: false, preciseGrip: false }; this.records.set(source, record); this.identityEpoch++; }
      record.rayTracked = source.targetRayMode !== 'screen' && Boolean(frame.getPose(source.targetRaySpace, reference));
      const grip = source.gripSpace ? frame.getPose(source.gripSpace, reference) : undefined;
      record.gripTracked = Boolean(grip); record.preciseGrip = Boolean(grip && !grip.emulatedPosition);
    }
    for (const source of this.records.keys()) if (!present.has(source)) this.removeSource(source);
    const pick = (hand: XRMenuHand, previous: XRInputSource | undefined): XRInputSource | undefined => {
      if (previous && present.has(previous) && controller(previous) && previous.handedness === hand) return previous;
      for (const source of present) if (controller(source) && source.handedness === hand) return source;
    };
    this.menuController = pick(this.currentMenuHand, this.menuController);
    this.pointController = pick(this.pointHand, this.pointController);
    const controllersPresent = [...present].some(controller);
    const tracked = (source: XRInputSource | undefined) => source && this.sourceTracked(source);
    const rayTracked = (source: XRInputSource | undefined) => source && this.sourceRayTracked(source);
    const relevant = new Set<XRInputSource>(), rays = new Set<XRInputSource>();
    if (controllersPresent) {
      for (const source of [this.menuController, this.pointController]) {
        if (tracked(source)) relevant.add(source!);
        if (rayTracked(source)) rays.add(source!);
      }
    } else {
      for (const source of present) if (source.targetRayMode === 'tracked-pointer' && source.hand && this.sourceRayTracked(source)) { relevant.add(source); rays.add(source); }
      if (!rays.size && ![...present].some(source => source.targetRayMode === 'tracked-pointer')) {
        for (const source of present) if (source.targetRayMode === 'gaze' && this.sourceRayTracked(source)) { relevant.add(source); rays.add(source); }
      }
    }
    const changed = relevant.size !== this.relevant.size || [...relevant].some(source => !this.relevant.has(source))
      || rays.size !== this.rays.size || [...rays].some(source => !this.rays.has(source));
    if (changed) this.rearm();
    this.relevant = relevant; this.rays = rays;
    const neutral = this.neutral(relevant);
    this.neutralValue = neutral && relevant.size > 0;
    if (!this.armed) {
      this.neutralFrames = relevant.size && neutral ? this.neutralFrames + 1 : 0;
      if (this.neutralFrames >= I.neutralFrames) this.armed = true;
    }
    const previousUi = this.uiPointer, previousFallback = this.fallback;
    if (controllersPresent) {
      const preferred = rayTracked(this.pointController) ? this.pointController : undefined;
      this.admitPointer(preferred, rayTracked(this.menuController) ? this.menuController : undefined, now, neutral);
      this.currentMode = this.fallback ? 'single-controller-fallback' : 'configured-controller';
    } else {
      const hands = [...rays].filter(source => source.hand);
      if (hands.length) {
        this.admitPointer(hands.find(source => source.handedness === this.pointHand), hands[0], now, neutral);
        this.currentMode = 'hand';
      } else {
        this.fallback = false; this.missingAt = this.preferredAt = undefined; this.preferredIdentity = undefined;
        this.uiPointer = [...rays][0]; this.currentMode = this.uiPointer?.targetRayMode === 'gaze' ? 'gaze' : 'unavailable';
      }
    }
    if (previousUi !== this.uiPointer || previousFallback !== this.fallback) this.rearm();

    const menu = this.menuController, point = this.pointController;
    const current = {
      menu: Boolean(menu && tracked(menu) && pressed(menu, menuButton(menu))),
      flight: Boolean(menu && tracked(menu) && hasTouchLayout(menu) && pressed(menu, I.secondaryFace)),
      jump: Boolean(point && tracked(point) && hasTouchLayout(point) && pressed(point, I.primaryFace)),
      dive: Boolean(point && tracked(point) && hasTouchLayout(point) && pressed(point, I.secondaryFace)),
    };
    const result = { ...IDLE_XR_INPUT };
    if (this.armed) {
      result.menu = current.menu && !this.buttons.menu;
      if (!menuOpen && !result.menu) {
        result.flight = current.flight && !this.buttons.flight;
        result.jump = current.jump && !this.buttons.jump; result.dive = current.dive && !this.buttons.dive;
      }
      const moveSource = tracked(menu) ? menu : undefined;
      const x = axis(moveSource, 2), y = axis(moveSource, 3), radius = Math.hypot(x, y);
      if (menuOpen || result.menu) this.moveReady = this.verticalReady = false;
      else {
        if (radius <= I.deadzone) this.moveReady = true;
        const strength = this.moveReady && radius > I.deadzone ? (Math.min(radius, 1) - I.deadzone) / ((1 - I.deadzone) * radius) : 0;
        result.forward = strength ? -y * strength : 0; result.right = strength ? x * strength : 0;
        if (!current.jump && !current.dive) this.verticalReady = true;
        result.vertical = this.verticalReady ? Number(current.jump) - Number(current.dive) : 0;
      }
      const focus = menuOpen ? this.uiPointer : tracked(point) ? point : undefined;
      const focusX = axis(focus, 2), focusY = axis(focus, 3), stick = menuOpen ? focusY : focusX;
      const step = focus === this.focusSource && this.stickReady && Math.abs(stick) >= I.stickAction
        && Math.abs(stick) >= Math.abs(menuOpen ? focusX : focusY) ? Math.sign(stick) : 0;
      if (focus !== this.focusSource || step || result.menu) this.stickReady = false;
      this.focusSource = focus;
      if (Math.max(Math.abs(focusX), Math.abs(focusY)) <= I.stickNeutral) this.stickReady = true;
      result.menuScroll = menuOpen && Math.abs(focusY) > I.deadzone
        ? Math.sign(focusY) * (Math.abs(focusY) - I.deadzone) / (1 - I.deadzone) : 0;
      result.snap = menuOpen || !step ? 0 : -step * I.snapRadians;
    }
    this.buttons = current;
    return result;
  }
}
