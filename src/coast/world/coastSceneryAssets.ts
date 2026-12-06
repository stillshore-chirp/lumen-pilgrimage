import { Mesh, Scene, type Object3D, type BufferGeometry, type MeshStandardMaterial } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { disposeSceneDrawables } from '../disposeSceneDrawables';

const sceneryPacks = [
  { file: 'moss.glb', names: ['moss01', 'moss02', 'moss03', 'moss04', 'moss05', 'moss06'] },
  { file: 'shelf.glb', names: ['rockShelf'] },
  { file: 'boulder.glb', names: ['rockBoulder'] },
  { file: 'ferns.glb', names: ['fernA', 'fernB', 'fernC', 'fernD'] },
] as const;

export type CoastSceneryName = (typeof sceneryPacks)[number]['names'][number];
export type CoastScenery = Record<CoastSceneryName, Mesh<BufferGeometry, MeshStandardMaterial>>;
const sceneryOwners = new WeakMap<CoastScenery, readonly Object3D[]>();

function releaseScenes(roots: readonly Object3D[], instances?: Object3D): void {
  const scene = new Scene(); scene.add(...roots); if (instances) scene.add(instances);
  disposeSceneDrawables(scene);
  for (const root of roots) root.clear();
  instances?.clear();
}

/** Templates and their borrowed instance geometry/maps have one per-load owner. */
export function disposeCoastScenery(scenery: CoastScenery, instances?: Object3D): void {
  const roots = sceneryOwners.get(scenery);
  if (!roots) return;
  sceneryOwners.delete(scenery); releaseScenes(roots, instances);
}

/** Templates share their pack's maps and use meters, centered X/Z and a base pivot at Y=0. */
export async function loadCoastScenery(options: { signal?: AbortSignal } = {}): Promise<CoastScenery> {
  const { signal } = options; signal?.throwIfAborted();
  const loader = new GLTFLoader();
  const basePath = `${import.meta.env.BASE_URL}coast-materials/scenery/`;
  const scenes = new Set<Object3D>(), results = new Set<(readonly [CoastSceneryName, Mesh<BufferGeometry, MeshStandardMaterial>])[]>();
  let failed = false;
  const discard = () => {
    failed = true; const roots = [...scenes]; scenes.clear(); releaseScenes(roots);
    for (const pairs of results) pairs.length = 0;
    results.clear();
  };
  let onAbort = () => {};
  const cancelled = signal ? new Promise<never>((_, reject) => {
    onAbort = () => { discard(); reject(signal.reason); };
    signal.addEventListener('abort', onAbort, { once: true });
  }) : undefined;
  try {
    const pending = Promise.all(sceneryPacks.map(async ({ file, names }) => {
      const { scene } = await loader.loadAsync(`${basePath}${file}`);
      if (failed) { releaseScenes([scene]); throw new Error('Scenery load no longer owns its candidate.'); }
      scenes.add(scene);
      const pairs = names.map((name) => {
        const mesh = scene.getObjectByName(name);
        if (!(mesh instanceof Mesh) || !mesh.material?.isMeshStandardMaterial) {
          throw new Error(`Missing scenery mesh ${name} in ${file}`);
        }
        const material: MeshStandardMaterial = mesh.material;
        for (const texture of [material.map, material.normalMap, material.roughnessMap]) {
          if (texture) texture.anisotropy = 4;
        }
        return [name, mesh] as const;
      });
      results.add(pairs); return pairs;
    }));
    const parts = await (cancelled ? Promise.race([pending, cancelled]) : pending);
    signal?.throwIfAborted();
    const scenery = Object.fromEntries(parts.flat()) as CoastScenery;
    sceneryOwners.set(scenery, [...scenes]); scenes.clear(); results.clear();
    return scenery;
  } catch (error) { discard(); throw error; }
  finally { if (signal) signal.removeEventListener('abort', onAbort); }
}
