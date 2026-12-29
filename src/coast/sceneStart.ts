import { PerspectiveCamera, type WebGLRenderer } from 'three';
import type { ExplorationScene } from './ExplorationScene';
import { defaultDestination, findDestination } from './coastDestinations';
import { readInitialExplorationState } from './explorationRoute';
import { worldProfile } from './worldProfiles';
import { createCinemaSeatTransition } from './world/cinema/cinemaSeatTransition';
import { ResidenceShaderPreparation } from './world/residence/residenceShaderPreparation';

const fovKey = 'lumen-pilgrimage:fov';

export function setSceneFov(camera: PerspectiveCamera, defaultFov: number, value: number | null): void {
  const fov = value ?? defaultFov;
  if (!Number.isFinite(fov) || fov < 40 || fov > 95) return;
  camera.fov = fov;
  camera.updateProjectionMatrix();
  try {
    if (value === null) localStorage.removeItem(fovKey);
    else localStorage.setItem(fovKey, String(fov));
  } catch { /* Current page keeps the FOV. */ }
}

/** Allocate scene-bound resources only. The application owns their disposal;
 * the shared renderer, input and XR session stay with the displayed app until commit. */
export function startSceneView(loaded: ExplorationScene, search: string, renderer: WebGLRenderer) {
  const { id, world } = loaded;
  const { time, placeId } = readInitialExplorationState(id, search);
  const description = worldProfile(id);
  const destination = findDestination(id, placeId) ?? defaultDestination(id);
  const { fov, near, far, offset } = description.camera;
  const camera = new PerspectiveCamera(fov, 1, near, far);
  if (offset !== undefined) camera.setViewOffset(1, 1, 0, offset, 1, 1);
  try {
    const stored = Number(localStorage.getItem(fovKey));
    if (Number.isInteger(stored) && stored >= 40 && stored <= 95) camera.fov = stored;
  } catch { /* FOV remains adjustable for this page. */ }
  camera.updateProjectionMatrix();
  return {
    description, destination, time, camera, defaultFov: fov,
    residenceShaders: id === 'residence' && renderer.xr.enabled
      ? new ResidenceShaderPreparation(renderer, world.scene) : undefined,
    seatTransition: id === 'cinema' ? createCinemaSeatTransition(world.scene) : undefined,
  };
}
