import { Cache, ImageBitmapLoader, Mesh, Scene, type Object3D, type BufferGeometry, type MeshStandardMaterial } from 'three';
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
type SceneryOwner = { readonly roots: Set<Object3D>; readonly bitmaps: Set<ImageBitmap>; readonly closed: WeakSet<ImageBitmap>; retired: boolean };
const sceneryOwners = new WeakMap<CoastScenery, SceneryOwner>();

function closePackBitmaps(owner: SceneryOwner): void {
  for (const image of owner.bitmaps) {
    if (!owner.closed.has(image)) { owner.closed.add(image); image.close(); }
  }
  owner.bitmaps.clear();
}

function releaseScenes(owner: SceneryOwner, instances?: Object3D): void {
  owner.retired = true;
  const scene = new Scene(); scene.add(...owner.roots); if (instances) scene.add(instances);
  disposeSceneDrawables(scene);
  for (const root of owner.roots) root.clear();
  owner.roots.clear();
  instances?.clear();
  // Texture.dispose releases GPU allocations, not the decoded ImageBitmap.
  // Close only after every template and its borrowed instance is retired.
  closePackBitmaps(owner);
}

/** Templates and their borrowed instance geometry/maps have one per-load owner. */
export function disposeCoastScenery(scenery: CoastScenery, instances?: Object3D): void {
  const owner = sceneryOwners.get(scenery);
  if (!owner) return;
  sceneryOwners.delete(scenery); releaseScenes(owner, instances);
}

/** Templates share their pack's maps and use meters, centered X/Z and a base pivot at Y=0. */
export async function loadCoastScenery(options: { signal?: AbortSignal } = {}): Promise<CoastScenery> {
  const { signal } = options; signal?.throwIfAborted();
  const basePath = `${import.meta.env.BASE_URL}coast-materials/scenery/`;
  const owner: SceneryOwner = { roots: new Set(), bitmaps: new Set(), closed: new WeakSet(), retired: false };
  const results = new Set<(readonly [CoastSceneryName, Mesh<BufferGeometry, MeshStandardMaterial>])[]>();
  let failed = false;
  const loader = new GLTFLoader();
  loader.register(parser => {
    // Observe this parser's decoder, not global loaders or material.image. That
    // also owns decoded images when a later dependency rejects the same GLTF.
    const images = parser.textureLoader;
    if (images instanceof ImageBitmapLoader) {
      const load = images.load.bind(images);
      images.load = (url, onLoad, onProgress, onError) => {
        // The app keeps Cache disabled and uses a fresh loader per world. If a
        // caller enables global image sharing, its cache owns that image lifetime.
        const exclusive = !Cache.enabled;
        return load(url, image => {
          if (exclusive && !Cache.enabled && typeof ImageBitmap !== 'undefined'
            && image instanceof ImageBitmap && !owner.closed.has(image)) owner.bitmaps.add(image);
          try { onLoad?.(image); } finally { if (owner.retired) closePackBitmaps(owner); }
        }, onProgress, onError);
      };
    }
    return { name: 'CoastSceneryBitmapOwnership' };
  });
  const discard = () => {
    failed = true; releaseScenes(owner);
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
      const { scene, scenes } = await loader.loadAsync(`${basePath}${file}`);
      for (const root of new Set([scene, ...(scenes ?? [])])) owner.roots.add(root);
      if (failed) { releaseScenes(owner); throw new Error('Scenery load no longer owns its candidate.'); }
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
    sceneryOwners.set(scenery, owner); results.clear();
    return scenery;
  } catch (error) { discard(); throw error; }
  finally { if (signal) signal.removeEventListener('abort', onAbort); }
}
