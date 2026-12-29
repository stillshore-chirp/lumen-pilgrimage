import type { PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three';
import type { MonitorTheater } from '../monitor/monitorObject';
import type { WorldMonitorOutput, WorldMonitorPlaybackFactory } from '../monitor/monitorAudio';
import type { CoastMovement, CoastNavigation } from './CoastControls';
import type { DesktopGrabTarget } from './DesktopGrab';
import type { CoastBirdCue } from './coastBirdCue';
import type { ExplorationWorldId } from './worldProfiles';
import type { ExplorationSoundAudio } from './explorationSound';
import type { LakeKotoControls } from './lakeKotoTransport';
import type { ResidenceControlSection } from './ResidenceControlTypes';
import type { WorldLightingControl } from './WorldLightingControl';
import type { UICatalogEntry } from './ui/ExplorationCommands';
import type { CinemaControls } from './world/cinema/CinemaControls';
import type { CoastTimeOfDay } from './world/coastAtmosphere';
import type { LakeSettings } from './world/lake/lakeSettings';
import type { CoastQuality } from './sceneQuality';

interface ExplorationWorld extends WorldLightingControl {
  readonly scene: Scene;
  readonly theater?: MonitorTheater;
  readonly monitorAudio?: WorldMonitorPlaybackFactory;
  readonly monitorAudioOutputs?: readonly WorldMonitorOutput[];
  readonly grabTargets?: readonly DesktopGrabTarget[];
  setQuality(quality: CoastQuality): void;
  setTimeOfDay(time: CoastTimeOfDay): void;
  update(elapsed: number, camera: PerspectiveCamera): readonly CoastBirdCue[];
  prepareRender?(renderer: WebGLRenderer, camera: PerspectiveCamera): void;
  diveObstacleHeight?(x: number, z: number): number | undefined;
  dispose(): void;
}

interface ExplorationAudio extends ExplorationSoundAudio {
  dispose(): void;
  update(position: Vector3, forward: Vector3, up: Vector3, elapsed: number, movement: CoastMovement,
    birdCues: readonly CoastBirdCue[], grounded: boolean, navigationPosition: Vector3): void;
  setTimeOfDay?(time: CoastTimeOfDay): void;
  prepare?(): Promise<void>;
}

interface ExplorationInteraction {
  label(position: Vector3, facing: Vector3): string | null;
  invoke(): void | { readonly openSection: string };
}

export type ExplorationScene = {
  readonly world: ExplorationWorld;
  readonly audio: ExplorationAudio;
  readonly interaction?: ExplorationInteraction;
  readonly residenceControls?: readonly ResidenceControlSection[];
  readonly cinemaControls?: CinemaControls;
  readonly lakeSettings?: LakeSettings;
  readonly lakeKoto?: LakeKotoControls;
  readonly sceneOperations?: readonly UICatalogEntry[];
} & (
  | { readonly id: 'coast'; readonly navigation?: never }
  | { readonly id: Exclude<ExplorationWorldId, 'coast'>; readonly navigation: CoastNavigation }
);

export type SceneFor<Id extends ExplorationWorldId> = ExplorationScene & { readonly id: Id };
