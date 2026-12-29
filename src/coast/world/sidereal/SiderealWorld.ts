import {
  AmbientLight,
  DirectionalLight,
  HemisphereLight,
  RepeatWrapping,
  Scene,
  SRGBColorSpace,
  TextureLoader,
} from 'three';
import type { ExplorationScene } from '../../ExplorationScene';
import { disposeSceneDrawables } from '../../disposeSceneDrawables';
import type { WorldLightingMode } from '../../WorldLightingControl';
import { SiderealAudio } from './siderealAudio';
import { createSiderealFlow } from './siderealFlow';
import { buildSiderealFloor } from './siderealFloor';
import { buildSiderealHall } from './siderealHall';
import { siderealNavigation } from './siderealLayout';

export async function loadSiderealScene(): Promise<ExplorationScene> {
  const scene = new Scene();
  const ambient = new AmbientLight(0xc9d9e5);
  const sky = new HemisphereLight(0xffefd8, 0x968f8b);
  const key = new DirectionalLight(0xffe4bd);
  // Daylight scattered back from the open end grazes the unlit capitals.
  const bounce = new DirectionalLight(0xffead0);
  bounce.position.set(-15, 6, -52);
  key.position.set(76, 43, -68);
  key.target.position.set(-8, 10, -32);
  Object.assign(key.shadow.camera, { left: -77, right: 77, top: 70, bottom: -70, near: 1, far: 220 });
  key.shadow.camera.updateProjectionMatrix();
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.00017;
  key.shadow.normalBias = 0.043;
  key.shadow.autoUpdate = false;
  key.castShadow = true;
  scene.add(ambient, sky, bounce, key, key.target);
  const flow = createSiderealFlow(scene);
  const marble = await new TextureLoader().loadAsync('/atrium-materials/marble-color.webp').catch((error) => {
    disposeSceneDrawables(scene);
    throw error;
  });
  marble.wrapS = marble.wrapT = RepeatWrapping;
  marble.colorSpace = SRGBColorSpace;
  marble.anisotropy = 4;
  const illuminate = buildSiderealHall(scene, marble);
  const floor = buildSiderealFloor(scene, marble);
  let day = true,
    mode: WorldLightingMode = 'auto',
    disposed = false;
  function lighting() {
    const lit = mode !== 'off';
    sky.intensity = day ? 0.52 : 0.26;
    bounce.intensity = day ? 0.37 : 0.036;
    sky.color.setHex(day ? 0xd7e6f9 : 0x86b0db);
    ambient.intensity = (day ? 0.16 : 0.025) + (lit ? 0.054 : 0);
    key.intensity = day ? 3.75 : 0.51;
    key.color.setHex(day ? 0xffebd2 : 0x81a2d8);
    key.shadow.needsUpdate = true;
    flow.setDay(day);
    floor.lighting(day, lit);
    illuminate(day, lit);
  }
  lighting();
  return {
    id: 'sidereal',
    navigation: siderealNavigation,
    audio: new SiderealAudio(),
    world: {
      scene,
      get artificialLightingMode() {
        return mode;
      },
      setArtificialLightingMode(value) {
        mode = value;
        lighting();
      },
      setTimeOfDay(time) {
        day = time === 'day';
        lighting();
      },
      setQuality(value) {
        const high = value === 'high';
        floor.setHigh(high);
        flow.setHigh(high);
        const size = high ? 4096 : 2048;
        if (key.shadow.mapSize.x !== size) {
          key.shadow.map?.dispose();
          key.shadow.map = null;
          key.shadow.mapSize.set(size, size);
          key.shadow.needsUpdate = true;
        }
      },
      update(seconds) {
        floor.update(seconds);
        flow.update(seconds);
        return [];
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        floor.dispose();
        disposeSceneDrawables(scene);
      },
    },
  };
}
