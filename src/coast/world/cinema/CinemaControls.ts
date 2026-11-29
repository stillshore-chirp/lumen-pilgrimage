import type { UIAvailability, UIOperationDescriptor } from '../../ui/ExplorationCommands';
import type { CinemaLightingMode } from './cinemaLighting';

export const cinemaLightingModes = [
  ['arrival', '入退場'], ['screening', '上映'], ['service', '清掃'], ['emergency', '非常点検'],
] as const;
export type CinemaOperation = 'sample-toggle' | 'files-open' | 'main-toggle' | 'seek' | 'files-close';
export interface CinemaOperationContext {
  readonly mode: CinemaLightingMode;
  readonly samplePlaying: boolean;
  readonly mainPlaying: boolean;
  readonly loading: boolean;
  readonly materialAvailable: boolean;
  readonly duration: number;
  readonly sharedProjection: boolean;
  readonly hasError: boolean;
}
export interface CinemaScreeningState {
  readonly loading: boolean;
  readonly available: boolean;
  readonly playing: boolean;
  readonly duration: number;
  readonly position: number;
  readonly format: string;
  readonly blocked: boolean;
  /** Retiring panel only. This may include private file names; never spread into public command state. */
  readonly error: string;
}
export interface CinemaScreeningPublicState extends Omit<CinemaScreeningState, 'error'> {
  readonly status: { readonly code: string; readonly message: string };
}
export interface CinemaControls {
  readonly mode: CinemaLightingMode;
  readonly screenLightStrength: number;
  readonly samplePlaying: boolean;
  readonly canStartSample: boolean;
  readonly localScreening: CinemaScreeningState;
  readScreening(): CinemaScreeningPublicState;
  readErrorDetailForUI(): string;
  availability(operation: CinemaOperation): UIAvailability;
  subscribe(changed: () => void): () => void;
  setMode(mode: CinemaLightingMode): void;
  setScreenLightStrength(value: number): void;
  toggleSample(): void;
  openScreening(files: readonly File[]): Promise<void>;
  toggleScreening(): Promise<void>;
  seekScreening(seconds: number): void;
  closeScreening(): void;
}

function unavailable(code: string, message: string, recoveryCommandId?: string): UIAvailability {
  return { enabled: false, reason: { code, message, ...(recoveryCommandId ? { recoveryCommandId } : {}) } };
}

/** Used by the domain invocation guards and every UI projection. */
export function cinemaOperationAvailability(state: CinemaOperationContext, operation: CinemaOperation): UIAvailability {
  if (operation === 'files-close') return state.materialAvailable || state.loading || state.hasError
    ? { enabled: true } : unavailable('cinema.no-material-to-close', '閉じる上映素材はありません。', 'cinema.files.open');
  if (operation === 'sample-toggle' && state.samplePlaying) return { enabled: true };
  if (state.loading) return unavailable('cinema.material-loading', '上映素材を読み込んでいます。完了を待つか、素材を閉じてください。', 'cinema.files.close');
  if (operation === 'files-open') return { enabled: true };
  if (operation === 'main-toggle' && state.mainPlaying) return { enabled: true };
  if (state.mode === 'emergency') return unavailable('cinema.emergency-inspection', '非常点検中は上映できません。上映モードを切り替えてください。', 'cinema.mode');
  if (state.mode === 'service') return unavailable('cinema.service-mode', '清掃中は映写と上映音を停止しています。上映モードへ切り替えてください。', 'cinema.mode');
  if (state.sharedProjection) return unavailable('cinema.shared-projection', '共有画面を投影中です。投影を止めてから本編や試映を再生してください。', 'monitor.display.visibility');
  if (operation === 'sample-toggle') return state.mainPlaying
    ? unavailable('cinema.main-playing', '本編を再生中です。本編を一時停止してから試映してください。', 'cinema.playback') : { enabled: true };
  if (!state.materialAvailable) return unavailable('cinema.material-not-loaded', '上映素材がありません。JSON・映像・音声を開いてください。', 'cinema.files.open');
  if (operation === 'seek' && (!Number.isFinite(state.duration) || state.duration <= 0)) {
    return unavailable('cinema.duration-unavailable', '上映時間を取得できていません。素材と読み込み状態を確認してください。', 'cinema.files.open');
  }
  return { enabled: true };
}

const operationDefinitions = [
  { id: 'cinema.sample', kind: 'action', operation: 'sample-toggle' },
  { id: 'cinema.files.open', kind: 'action', operation: 'files-open' },
  { id: 'cinema.playback', kind: 'action', operation: 'main-toggle' },
  { id: 'cinema.seek', kind: 'range', operation: 'seek' },
  { id: 'cinema.files.close', kind: 'action', operation: 'files-close' },
] as const;
export function describeCinemaOperations(): readonly UIOperationDescriptor[] {
  const common = { adapter: 'CinemaControls', source: 'src/coast/world/cinema/CinemaControls.ts#describeCinemaOperations' };
  return [{
    ...common, id: 'cinema.mode', kind: 'choice', surface: 'command', invokes: true,
    options: cinemaLightingModes.map(([value, label]) => ({ value, label })),
    featureBindings: cinemaLightingModes.map(([mode]) => ({ featureId: `cinema.mode.${mode}`, option: mode })),
  }, {
    ...common, id: 'cinema.screen-light.strength', kind: 'range', surface: 'command', invokes: true, featureBindings: [],
  }, {
    ...common, id: 'cinema.screen-light.reset', kind: 'action', surface: 'command', invokes: true, featureBindings: [],
  }, ...operationDefinitions.map(({ id, kind }) => ({
    ...common, id, kind, surface: 'command' as const, invokes: true, featureBindings: [{ featureId: id }],
  }))];
}
