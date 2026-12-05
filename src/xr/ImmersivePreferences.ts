import type { UIAvailability } from '../coast/ui/ExplorationCommands';

export type XRMenuHand = 'left' | 'right';
export type XRMenuMotion = 'system' | 'reduced';

export interface XRInteractionPreferences {
  readonly menuHand: XRMenuHand;
  readonly menuMotion: XRMenuMotion;
  readonly vignette: boolean;
}

export interface XRInteractionRuntime {
  readonly menuHand: XRMenuHand;
  readonly pointHand: XRMenuHand;
  readonly inputMode: 'configured-controller' | 'single-controller-fallback' | 'hand' | 'gaze' | 'unavailable';
  readonly effectivePointHand?: XRMenuHand;
  readonly anchor: 'hand' | 'viewer-fallback' | 'hidden';
  readonly rearming: boolean;
  readonly guide: string;
  readonly availability: UIAvailability;
}

export interface XRInteractionSettingsPort {
  readInteractionPreferences(): XRInteractionPreferences;
  readInteractionRuntime(): XRInteractionRuntime;
  setMenuHand(hand: XRMenuHand): void;
  setMenuMotion(motion: XRMenuMotion): void;
  setVignette(enabled: boolean): void;
  readonly sceneInputReady: boolean;
}

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>;
type MotionQuery = Pick<MediaQueryList, 'matches' | 'addEventListener' | 'removeEventListener'>;
export interface ImmersivePreferencesOptions {
  readonly storage?: PreferenceStorage | null;
  readonly mediaQuery?: MotionQuery | null;
}

export const IMMERSIVE_PREFERENCES_STORAGE_KEY = 'lumen-pilgrimage:xr-interaction';
const DEFAULT_PREFERENCES: XRInteractionPreferences = Object.freeze({ menuHand: 'left', menuMotion: 'system', vignette: false });

function browserStorage(): PreferenceStorage | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

function browserMotionQuery(): MotionQuery | undefined {
  try { return typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : undefined; }
  catch { return undefined; }
}

function readStored(storage: PreferenceStorage | undefined): XRInteractionPreferences {
  try {
    const raw = storage?.getItem(IMMERSIVE_PREFERENCES_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return DEFAULT_PREFERENCES;
    const saved = value as Record<string, unknown>;
    if (saved.version !== 1 || (saved.menuHand !== 'left' && saved.menuHand !== 'right')
      || (saved.menuMotion !== 'system' && saved.menuMotion !== 'reduced')) return DEFAULT_PREFERENCES;
    return Object.freeze({ menuHand: saved.menuHand, menuMotion: saved.menuMotion, vignette: saved.vignette === true });
  } catch { return DEFAULT_PREFERENCES; }
}

/** One preference owner, independent of world, session, pose and media lifetime. */
export class ImmersivePreferences {
  private readonly storage: PreferenceStorage | undefined;
  private readonly mediaQuery: MotionQuery | undefined;
  private readonly observers = new Set<() => void>();
  private current: XRInteractionPreferences;
  private lastReducedMotion: boolean;
  private disposed = false;

  constructor(options: ImmersivePreferencesOptions = {}) {
    this.storage = 'storage' in options ? options.storage ?? undefined : browserStorage();
    this.mediaQuery = 'mediaQuery' in options ? options.mediaQuery ?? undefined : browserMotionQuery();
    this.current = readStored(this.storage);
    this.lastReducedMotion = this.reducedMotion;
    this.mediaQuery?.addEventListener('change', this.onMotionChange);
  }

  read(): XRInteractionPreferences { return this.current; }

  get reducedMotion(): boolean {
    if (this.disposed) return this.lastReducedMotion;
    return this.current.menuMotion === 'reduced' || this.mediaQuery?.matches === true;
  }

  setMenuHand(hand: XRMenuHand): void {
    if (hand !== 'left' && hand !== 'right') return;
    this.update({ ...this.current, menuHand: hand });
  }

  setMenuMotion(motion: XRMenuMotion): void {
    if (motion !== 'system' && motion !== 'reduced') return;
    this.update({ ...this.current, menuMotion: motion });
  }

  setVignette(enabled: boolean): void {
    if (typeof enabled !== 'boolean') return;
    this.update({ ...this.current, vignette: enabled });
  }

  /** Changes only; the consumer reads the initial state explicitly. */
  observe(listener: () => void): () => void {
    if (this.disposed) return () => {};
    this.observers.add(listener);
    return () => this.observers.delete(listener);
  }

  dispose(): void {
    if (this.disposed) return;
    this.lastReducedMotion = this.reducedMotion;
    this.disposed = true;
    this.mediaQuery?.removeEventListener('change', this.onMotionChange);
    this.observers.clear();
  }

  private update(next: XRInteractionPreferences): void {
    if (this.disposed || (next.menuHand === this.current.menuHand && next.menuMotion === this.current.menuMotion
      && next.vignette === this.current.vignette)) return;
    this.current = Object.freeze(next);
    this.lastReducedMotion = this.reducedMotion;
    try {
      this.storage?.setItem(IMMERSIVE_PREFERENCES_STORAGE_KEY, JSON.stringify({
        version: 1, menuHand: next.menuHand, menuMotion: next.menuMotion, vignette: next.vignette,
      }));
    } catch { /* The setting remains active for this page. */ }
    for (const observer of this.observers) observer();
  }

  private readonly onMotionChange = (): void => {
    const reduced = this.reducedMotion;
    if (this.disposed || reduced === this.lastReducedMotion) return;
    this.lastReducedMotion = reduced;
    for (const observer of this.observers) observer();
  };
}
