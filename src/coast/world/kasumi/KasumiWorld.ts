import { Scene, type PerspectiveCamera } from 'three';
import type { ExplorationScene } from '../../ExplorationScene';
import { KasumiAudio } from './kasumiAudio';
import { kasumiNavigation } from './kasumiLayout';
import { disposeSceneDrawables } from '../../disposeSceneDrawables';
import type { WorldLightingMode } from '../../WorldLightingControl';
import { buildSanctuary } from './sanctuary';
import { buildHarbour, driftingLights } from './harbour';
import { growGardens } from './grove';
import { hangSigns } from './shopSigns';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import { addDiffusion } from './diffusion';
import { sunlight } from './sunlight';
import { Fabric } from './fabric';
import { buildMachiya } from './machiya';
import { buildStreets } from './streets';
import { addCanal, addHalos, addSky } from './canal';

export function loadKasumiScene(): ExplorationScene {
  return { id: 'kasumi', navigation: kasumiNavigation, audio: new KasumiAudio(), world: buildTown() };
}

export function buildTown() {
  const scene = new Scene(),
    city = new Fabric(scene);
  buildStreets(city);
  buildMachiya(city);
  hangSigns(city);
  buildSanctuary(city);
  const density = growGardens(city);
  const float = buildHarbour(city);
  driftingLights(city);
  city.finish();
  addSky(city);
  addHalos(city);
  const glass = addDiffusion(scene);
  const shadows = sunlight(city);
  const canal = addCanal(city),
    u = city.paint.uniforms;
  let mode: WorldLightingMode = 'auto',
    disposed = false,
    high = false;
  let hasAlpha: boolean | undefined;
  scene.onBeforeRender = (renderer) => {
    shadows.capture(renderer);
    const capture = PlanarReflectionPass.active(renderer);
    glass.visible = high && !renderer.xr.isPresenting && !capture && renderer.getRenderTarget() === null;
    if (!capture) {
      if (glass.visible) hasAlpha ??= renderer.getContext().getContextAttributes()?.alpha === true;
      u.lens.value = Number(glass.visible && hasAlpha);
    }
  };
  return {
    scene,
    get artificialLightingMode() {
      return mode;
    },
    setArtificialLightingMode(value: WorldLightingMode) {
      mode = value;
      u.lit.value = mode === 'off' ? 0 : 1;
      canal.invalidate();
    },
    setTimeOfDay(time: string) {
      u.day.value = time === 'day' ? 1 : 0;
      canal.invalidate();
    },
    setQuality(value: string) {
      high = value === 'high';
      canal.quality(high);
    },
    update(seconds: number, camera: PerspectiveCamera) {
      u.time.value = seconds;
      float(seconds);
      canal.update();
      city.cull(camera.position, high);
      density(camera.position, high);
      return [];
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      scene.onBeforeRender = () => {};
      shadows.dispose();
      canal.dispose();
      disposeSceneDrawables(scene);
    },
  };
}
