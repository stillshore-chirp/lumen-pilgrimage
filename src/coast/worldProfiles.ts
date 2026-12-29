import type { ExplorationSound } from './explorationSound';
import type { CoastTimeOfDay } from './world/coastAtmosphere';
import { RESIDENCE_LABEL } from './world/residence/residenceFloor';
import { CINEMA_LABEL } from './world/cinema/cinemaLayout';
import { ATRIUM_LABEL } from './world/atrium/atriumLayout';
import { LAKE_LABEL, LAKE_VIEW_FOV, LAKE_VIEW_VERTICAL_OFFSET } from './world/lake/lakeLayout';
import { SIDEREAL_LABEL, SIDEREAL_FOV } from './world/sidereal/siderealLayout';
import { KASUMI_LABEL, KASUMI_FOV } from './world/kasumi/kasumiLayout';

interface WorldProfile {
  readonly label: string;
  readonly time: CoastTimeOfDay;
  readonly camera: { fov: number; near: number; far: number; offset?: number };
  readonly aliases?: Readonly<Record<string, string>>;
  readonly seated?: boolean;
  readonly equipment?: boolean;
  readonly additionalTravel?: boolean;
  readonly sounds: readonly ExplorationSound[];
  readonly soundLabels?: Partial<Record<ExplorationSound, string>>;
  readonly score: string | null;
}

// Startup and menu data only. Scene factories and terrain stay outside the initial route.
const profiles = {
  coast: {
    label: '入り江と山道', time: 'day', camera: { fov: 60, near: .12, far: 2500 },
    sounds: ['water', 'birds', 'insects'], score: 'horizon',
  },
  overlook: {
    label: '丘陵展望台', time: 'day', camera: { fov: 54, near: .20, far: 43500 },
    sounds: ['birds', 'insects', 'traffic'], score: 'lanterns',
  },
  residence: {
    label: RESIDENCE_LABEL, time: 'night', camera: { fov: 60, near: .08, far: 43500 }, equipment: true,
    sounds: ['traffic', 'wind', 'doors', 'appliances'], score: 'loft',
  },
  cinema: {
    label: CINEMA_LABEL, time: 'day', camera: { fov: 60, near: .08, far: 110 }, seated: true,
    sounds: ['preview', 'wind'], soundLabels: { wind: '換気音' }, score: 'overture',
  },
  atrium: {
    label: ATRIUM_LABEL, time: 'day', camera: { fov: 42, near: .08, far: 92 }, seated: true,
    sounds: ['crowd', 'appliances'], soundLabels: { crowd: '店舗の設備音', appliances: '共用部の換気音' }, score: 'arcade',
  },
  lake: {
    label: LAKE_LABEL, time: 'day', camera: { fov: LAKE_VIEW_FOV, near: .10, far: 2400, offset: LAKE_VIEW_VERTICAL_OFFSET },
    aliases: { 'west-veranda': 'west-window', 'east-veranda': 'east-window' },
    sounds: ['water', 'birds'], score: null,
  },
  sidereal: {
    label: SIDEREAL_LABEL, time: 'day', camera: { fov: SIDEREAL_FOV, near: .08, far: 3000 }, additionalTravel: true,
    sounds: ['wind', 'water'], soundLabels: { wind: '渦の響き', water: '流体のうねり' }, score: 'orbit',
  },
  kasumi: {
    label: KASUMI_LABEL, time: 'day', camera: { fov: KASUMI_FOV, near: .08, far: 1800 }, additionalTravel: true,
    sounds: ['water', 'wind'], soundLabels: { water: '水路の流れ', wind: '樹々と鐘の音' }, score: 'bridges',
  },
} as const satisfies Record<string, WorldProfile>;

export type ExplorationWorldId = keyof typeof profiles;
export const worldIds: readonly ExplorationWorldId[] = Object.keys(profiles) as ExplorationWorldId[];

export function isWorldId(id: string | null): id is ExplorationWorldId {
  return id !== null && Object.hasOwn(profiles, id);
}

export function worldProfile(id: ExplorationWorldId): WorldProfile {
  return profiles[id];
}
