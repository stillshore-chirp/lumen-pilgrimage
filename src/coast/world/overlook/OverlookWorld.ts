import * as THREE from 'three';
import type { ExplorationScene } from '../../ExplorationScene';
import { EXPLORATION_WORLDS } from '../../coastDestinations';
import type { CoastQuality } from '../../sceneQuality';
import { createCoastAtmosphere, type CoastTimeOfDay } from '../coastAtmosphere';
import { createCoastLighting } from '../coastLighting';
import { createCoastSky } from '../coastSky';
import { createOverlookAirTraffic } from './overlookAirTraffic';
import { OverlookAudio } from './overlookAudio';
import { createOverlookCity, createOverlookCityGround } from './overlookCity';
import { createOverlookDeck } from './overlookDeck';
import { createOverlookHillside } from './overlookHillside';
import { createOverlookCorridorPlan, createOverlookRoadDatum } from './overlookCorridorPlan';
import { createOverlookEarthworks } from './overlookEarthworks';
import { createOverlookRoadStructures } from './overlookRoadStructures';
import { createOverlookNavigation } from './overlookNavigation';
import { createOverlookSurface, gradeBeforeLocalWorks, loadOverlookSurvey, OVERLOOK_SURFACE_BOUNDS } from './overlookTerrain';
import { createOverlookTraffic } from './overlookTraffic';
import { createOverlookViewGrade } from './overlookViewTerrain';

const DAY_SUN = new THREE.Vector3(-0.66, 0.51, -0.55).normalize();
export async function loadOverlookScene(): Promise<ExplorationScene> {
  const survey = await loadOverlookSurvey();
  const atmosphere = createCoastAtmosphere(DAY_SUN, {
    nightHorizon: 0x1b2330,
    nightZenith: 0x141824,
    nightGlow: { color: 0x100e0d, direction: new THREE.Vector3(0.16, 0, -0.987) },
    starVisibility: 0.085,
    aerialDistanceScale: 0.22,
    moonDirection: new THREE.Vector3(-0.77, 0.48, -0.42),
  });
  const sky = createCoastSky(atmosphere, 0.10);
  sky.clouds.scale.setScalar(2.70);
  sky.clouds.position.y = 425;

  const streets = createOverlookCityGround();
  const high = { value: 0 };
  const roadDatum = createOverlookRoadDatum(survey);
  // This reference is CPU-only and is never added to the scene. Its covered
  // intervals keep a low soil connection while the foreground is opened.
  const coverReference = (() => {
    const referenceGround = createOverlookSurface(
      (x, z) => gradeBeforeLocalWorks(x, z, survey(x, z)), streets, atmosphere.night);
    try {
      return createOverlookCorridorPlan(roadDatum, (x, z) => {
        const y = referenceGround.sampleHeight(x, z);
        if (y === undefined) throw new Error('The reference road is outside the rendered terrain.');
        return y;
      }, OVERLOOK_SURFACE_BOUNDS);
    } finally { referenceGround.dispose(); }
  })();
  const heightAt = createOverlookViewGrade(survey, coverReference);
  const ground = createOverlookSurface(heightAt, streets, atmosphere.night, high);
  const originalSurfaceHeight = (x: number, z: number): number => {
    const y = ground.sampleHeight(x, z);
    if (y === undefined) throw new Error('The overlook placement is outside the rendered terrain.');
    return y;
  };
  const corridors = createOverlookCorridorPlan(roadDatum, originalSurfaceHeight, OVERLOOK_SURFACE_BOUNDS);
  const earthworks = createOverlookEarthworks(ground.group, ground.sampleHeight, corridors, ground.material);
  const surfaceHeight = (x: number, z: number): number => {
    const y = earthworks.sampleHeight(x, z);
    if (y === undefined) throw new Error('The overlook support is outside the rendered field.');
    return y;
  };
  const traffic = createOverlookTraffic(surfaceHeight, corridors);
  const roadStructures = createOverlookRoadStructures(corridors);
  const airTraffic = createOverlookAirTraffic();
  const terrainBounds = OVERLOOK_SURFACE_BOUNDS;
  const city = createOverlookCity(surfaceHeight, {
    sunDirection: DAY_SUN, dayHaze: 0xaebbc1, nightHaze: 0x272c35,
    blocksFootprint: (x, z, padding) => x - padding < terrainBounds.minX || x + padding > terrainBounds.maxX
      || z - padding < terrainBounds.minZ || z + padding > terrainBounds.maxZ || corridors.isRoadway(x, z, padding),
  });
  const deck = createOverlookDeck(high, atmosphere.night);
  deck.navigationGeometry.addObject(roadStructures.group);
  for (const object of traffic.navigationObjects) deck.navigationGeometry.addObject(object);
  // Terrain height sampling already owns horizontal cut surfaces. Add the real
  // retaining walls and portal closures, rather than an artificial road boundary.
  for (const object of earthworks.group.children) {
    if (object.name.includes('retaining walls') || object.name.includes('soil sections')) deck.navigationGeometry.addObject(object);
  }
  const navigation = createOverlookNavigation(earthworks.sampleHeight, deck.navigationGeometry, EXPLORATION_WORLDS[1].places[0]);
  const scene = new THREE.Scene();
  scene.add(sky.dome, sky.clouds, ground.group, earthworks.group, roadStructures.group, deck.group, city.group, traffic.group, airTraffic.group,
    createOverlookHillside(heightAt, earthworks.sampleHeight));
  const lighting = createCoastLighting(scene, atmosphere, heightAt, {
    nightIntensityScale: 0.28, receiverPlaneShadowMaterials: deck.receiverPlaneShadowMaterials,
    receiverPlaneShadowDomains: deck.receiverPlaneShadowDomains,
  });
  await Promise.all([streets.ready, city.ready]);

  return {
    id: 'overlook',
    audio: new OverlookAudio(traffic.soundCorridors, earthworks.sampleHeight, earthworks.sampleHeight, navigation.supportAt),
    navigation,
    world: {
      scene,
      get artificialLightingMode() { return deck.artificialLightingMode; },
      setArtificialLightingMode: deck.setArtificialLightingMode,
      setQuality(quality: CoastQuality) {
        high.value = Number(quality === 'high');
        deck.setQuality(high.value === 1);
        lighting.setQuality(quality);
        city.setQuality(quality);
        traffic.setQuality(quality);
      },
      setTimeOfDay(time: CoastTimeOfDay) {
        atmosphere.setTimeOfDay(time);
        sky.setTimeOfDay(time);
        lighting.setTimeOfDay(time);
        city.setTimeOfDay(time);
        deck.applyLamps();
        traffic.setTimeOfDay(time);
        airTraffic.setTimeOfDay(time);
      },
      update(elapsed: number, camera: THREE.PerspectiveCamera) {
        lighting.update(elapsed, camera);
        traffic.update(elapsed);
        airTraffic.update(elapsed);
        return [];
      },
      dispose() {
        sky.dispose();
        lighting.dispose();
        deck.dispose();
        earthworks.dispose();
        roadStructures.dispose();
        ground.dispose();
        traffic.dispose();
        airTraffic.dispose();
        atmosphere.sky.value.dispose();
        streets.texture.dispose();
      },
    },
  };
}
