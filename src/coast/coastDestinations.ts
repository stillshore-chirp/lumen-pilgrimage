import type { CoastPose } from './CoastControls';
import { SPAWN } from './terrain';
import { isWorldId, worldIds, worldProfile, type ExplorationWorldId } from './worldProfiles';
import { RESIDENCE_ROOMS } from './world/residence/residencePlan';
import { CINEMA_DESTINATIONS } from './world/cinema/cinemaLayout';
import { ATRIUM_DESTINATIONS } from './world/atrium/atriumLayout';
import { DECK_LEVEL } from './world/overlook/overlookTerrain';
import { OVERLOOK_UPPER_DECK_HEIGHT } from './world/overlook/overlookUpperDeck';
import { LAKE_DESTINATIONS } from './world/lake/lakeLayout';
import { KASUMI_DESTINATIONS } from './world/kasumi/kasumiLayout';
import { SIDEREAL_DESTINATIONS } from './world/sidereal/siderealLayout';

export type { ExplorationWorldId } from './worldProfiles';

export interface CoastDestination extends CoastPose {
  readonly id: string;
  readonly label: string;
}

const roomLabel = (id: '04' | '05') => RESIDENCE_ROOMS.find(room => room.id === id)!.label;

const places = {
  coast: [
    { id: 'inlet', label: '入り江の浜', ...SPAWN },
    { id: 'forest', label: '密林の休憩所', x: -28.05, z: 108.65, yaw: 0.21, pitch: 0.025 },
    { id: 'lake', label: '湖畔', x: 86.8, z: 701.5, yaw: -2.07, pitch: 0.07 },
    { id: 'vermilion', label: '朱の参道', x: 209, z: 904, yaw: -2.55, pitch: 0.15 },
    { id: 'ridge', label: '稜線', x: -109.9, z: 973.7, yaw: -2.61, pitch: 0.025 },
  ],
  overlook: [
    { id: 'main-deck', floorY: DECK_LEVEL, label: '中央展望デッキ', x: -7, z: -20.9, yaw: -0.64, pitch: -0.16 },
    { id: 'west-terrace', floorY: DECK_LEVEL, label: '西テラス', x: -29, z: -21.2, yaw: 0.07, pitch: -0.10 },
    { id: 'east-terrace', floorY: DECK_LEVEL, label: '東テラス', x: 29, z: -21.2, yaw: -0.82, pitch: -0.10 },
    { id: 'upper-deck', floorY: DECK_LEVEL + OVERLOOK_UPPER_DECK_HEIGHT, label: '2階展望デッキ', x: 17.4, z: 13.35, yaw: -0.42, pitch: -0.16 },
  ],
  residence: [
    { id: 'living-window', label: 'リビング南窓', x: 21.89, z: -1.12, yaw: Math.PI - 0.014, pitch: -0.29 },
    { id: 'living-theater', label: 'リビングのホームシアター', x: 19.99, z: -3.06, yaw: 0, pitch: -0.115 },
    { id: 'foyer', label: '住戸の玄関', x: 11.80, z: -14.17, yaw: Math.PI, pitch: -0.01 },
    { id: 'primary-bedroom', label: '主寝室', x: 20.07, z: -13.575, yaw: -Math.PI / 2, pitch: -0.08 },
    { id: 'tea-room', label: roomLabel('04'), x: 6.57, z: -3.92, yaw: 2.50, pitch: -0.18 },
    { id: 'study', label: roomLabel('05'), x: 8.97, z: -3.91, yaw: -2.74, pitch: -0.12 },
  ],
  cinema: CINEMA_DESTINATIONS,
  atrium: ATRIUM_DESTINATIONS,
  lake: LAKE_DESTINATIONS,
  sidereal: SIDEREAL_DESTINATIONS,
  kasumi: KASUMI_DESTINATIONS,
} as const satisfies Record<ExplorationWorldId, readonly CoastDestination[]>;

export const EXPLORATION_WORLDS = worldIds.map(id => ({ id, ...worldProfile(id), places: places[id] }));

export function defaultDestination(id: ExplorationWorldId): CoastDestination {
  return places[id][0];
}

export function findDestination(worldId: string, placeId: string | null): CoastDestination | undefined {
  if (!isWorldId(worldId) || !placeId) return undefined;
  const aliases = worldProfile(worldId).aliases;
  const id = aliases && Object.hasOwn(aliases, placeId) ? aliases[placeId] : placeId;
  return places[worldId].find(place => place.id === id);
}
