import type { UIAvailability } from '../coast/ui/ExplorationCommands';
import type { MonitorAudioMode } from './monitorAudio';
import type { MonitorDragMode } from './monitorDesktop';
import type { MonitorConnectionState, MonitorOutput } from './monitorSession';
import type { MonitorVideoMeasurement } from './monitorVideoMetrics';

export type MonitorDisplayTarget = 'floating' | 'world-screen';
export type MonitorAudioReason = 'not-connected' | 'source-missing' | 'sender-muted' | 'unavailable'
  | 'starting' | 'off' | 'context-suspended' | 'receiver-missing' | 'track-muted' | 'track-disabled'
  | 'graph-unavailable' | 'volume-zero' | 'master-zero' | 'cinema-paused' | 'cinema-hidden' | 'video-blocked' | 'ready';
export type MonitorPlacementAdjustment =
  | { readonly kind: 'translate'; readonly axis: 'right' | 'up' | 'forward'; readonly meters: number }
  | { readonly kind: 'rotate'; readonly axis: 'yaw' | 'pitch' | 'roll'; readonly radians: number }
  | { readonly kind: 'scale'; readonly factor: number };

export interface MonitorChoice<T extends string> {
  readonly id: T;
  readonly label: string;
  readonly availability: UIAvailability;
}

export interface MonitorMeasurementState {
  readonly pending: boolean;
  readonly text: string;
  readonly result?: Readonly<MonitorVideoMeasurement>;
  readonly availability: UIAvailability;
}

// Ephemeral UI sink only. Codes and confirmation numbers never enter command
// snapshots, catalog metadata, diagnostics, route frames, logs or persistence.
export interface MonitorPairingDisplay {
  readonly code?: string;
  readonly verification?: string;
}

export interface MonitorSnapshot {
  readonly connection: {
    readonly phase: MonitorConnectionState['phase'];
    readonly detail: string;
    readonly active: boolean;
    readonly localPairingPending: boolean;
    readonly localPairingDetail: string;
  };
  readonly display: {
    readonly target: MonitorDisplayTarget;
    readonly targets: readonly MonitorChoice<MonitorDisplayTarget>[];
    readonly visible: boolean;
    readonly visibilityLabel: string;
    readonly floating: boolean;
    readonly resetAvailability: UIAvailability;
    readonly editAvailability: UIAvailability;
    readonly placementMode: MonitorDragMode | null;
    readonly placement: { readonly positionMeters: readonly [number, number, number]; readonly uniformScale: number };
  };
  readonly audio: {
    readonly available: boolean;
    readonly senderOutput: MonitorOutput;
    readonly requestedOn: boolean;
    readonly playback: 'off' | 'starting' | 'on' | 'retry' | 'unavailable';
    readonly reason: MonitorAudioReason;
    readonly statusLabel: string;
    readonly recoveryCommandId?: string;
    readonly detail: string;
    readonly toggleAvailability: UIAvailability;
    readonly volume: number;
    readonly mode: MonitorAudioMode;
    readonly modes: readonly MonitorChoice<MonitorAudioMode>[];
  };
  readonly video: { readonly needsPlayGesture: boolean; readonly measurement: MonitorMeasurementState };
}

export interface MonitorSenderSnapshot {
  readonly phase: 'unsupported' | 'ready' | 'choosing' | MonitorConnectionState['phase'];
  readonly detail: string;
  readonly active: boolean;
  readonly choosing: boolean;
  readonly deciding: boolean;
  readonly audio: {
    readonly requestedOutput: MonitorOutput;
    readonly effectiveOutput: MonitorOutput;
    readonly available: boolean;
    readonly pending: boolean;
    readonly needsReselection: boolean;
    readonly detail: string;
    readonly outputAvailability: UIAvailability;
  };
  readonly captureAvailability: UIAvailability;
  readonly restartAvailability: UIAvailability;
  readonly measurement: MonitorMeasurementState;
}

export const monitorAvailable: UIAvailability = Object.freeze({ enabled: true });
export function monitorUnavailable(code: string, message: string, recoveryCommandId?: string): UIAvailability {
  return { enabled: false, reason: { code, message, ...(recoveryCommandId ? { recoveryCommandId } : {}) } };
}
