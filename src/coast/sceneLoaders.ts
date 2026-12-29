import { CoastAudio } from './CoastAudio';
import { CoastWorld } from './CoastWorld';
import type { ExplorationScene, SceneFor } from './ExplorationScene';
import type { ExplorationWorldId } from './worldProfiles';

// Each key requires its own discriminated scene. Keep the import specifiers literal for bundling.
const loaders: { [Id in ExplorationWorldId]: (signal?: AbortSignal) => Promise<SceneFor<Id>> } = {
  coast: async signal => ({ id: 'coast', world: await CoastWorld.create({ signal }), audio: new CoastAudio() }),
  residence: async () => (await import('./world/residence/ResidenceWorld')).loadResidenceScene(),
  cinema: async () => (await import('./world/cinema/CinemaWorld')).loadCinemaScene(),
  atrium: async () => (await import('./world/atrium/AtriumWorld')).loadAtriumScene(),
  kasumi: async () => (await import('./world/kasumi/KasumiWorld')).loadKasumiScene(),
  sidereal: async () => (await import('./world/sidereal/SiderealWorld')).loadSiderealScene(),
  lake: async () => (await import('./world/lake/LakeWorld')).loadLakeScene(),
  overlook: async () => (await import('./world/overlook/OverlookWorld')).loadOverlookScene(),
};

export function loadExplorationScene(id: ExplorationWorldId, signal?: AbortSignal): Promise<ExplorationScene> {
  return loaders[id](signal);
}
