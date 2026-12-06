import { BufferGeometry, InstancedMesh, Mesh, SkinnedMesh, Vector3 } from 'three';
import type { Group, Material } from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const ORIGINAL_SECTOR = [8, 4.55, 12] as const;

/** Startup-only aggregate counts. Shared buffers count once; logical topology
 * counts every mesh/instance, so grouping cannot conceal omitted geometry. */
function inventory(root: Group) {
  let meshes = 0, instancedMeshes = 0, logicalVertices = 0, logicalIndices = 0, geometryBufferBytes = 0;
  const geometries = new Set<BufferGeometry>(), materials = new Set<Material>(), buffers = new Set<ArrayBufferLike>();
  root.traverse(object => {
    if (!(object instanceof Mesh)) return;
    meshes++;
    const count = object instanceof InstancedMesh ? object.count : 1;
    if (object instanceof InstancedMesh) instancedMeshes++;
    logicalVertices += (object.geometry.getAttribute('position')?.count ?? 0) * count;
    logicalIndices += (object.geometry.index?.count ?? 0) * count;
    for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    geometries.add(object.geometry);
  });
  for (const geometry of geometries) for (const attribute of [...Object.values(geometry.attributes), geometry.index]) {
    if (!attribute) continue;
    const buffer = attribute.array.buffer;
    if (!buffers.has(buffer)) { buffers.add(buffer); geometryBufferBytes += buffer.byteLength; }
  }
  return { meshes, instancedMeshes, materials: materials.size, geometries: geometries.size,
    logicalVertices, logicalIndices, geometryBufferBytes };
}

function grouping(counts: Iterable<number>) {
  let groups = 0, mergeableGroups = 0, meshes = 0, drawReduction = 0;
  for (const count of counts) {
    groups++; meshes += count;
    if (count >= 3) { mergeableGroups++; drawReduction += count - 1; }
  }
  return { groups, mergeableGroups, meshes, drawReduction };
}

// Pool compatible opaque draws by the same finish. The whole material group
// retains its exact triangles; transparent/owned paths keep their original draws.
export function batchAtriumOpaqueMeshes(root: Group): void {
  const before = inventory(root);
  const buckets = new Map<string, { material: Material; meshes: Mesh[] }>();
  const originalCounts = new Map<string, number>();
  const originalKeys = new WeakMap<Mesh, string>();
  const pooledCounts: number[] = [];
  const center = new Vector3();
  const detached = new Set<BufferGeometry>();
  root.updateWorldMatrix(true, true);
  root.traverse(object => {
    if (!(object instanceof Mesh) || object instanceof InstancedMesh || object instanceof SkinnedMesh || Array.isArray(object.material) || !object.visible
      || object.material.transparent || object.material.opacity < 1
      || ('transmission' in object.material && typeof object.material.transmission === 'number' && object.material.transmission > 0)
      || object.geometry.drawRange.start !== 0 || object.geometry.drawRange.count !== Infinity
      || object.morphTargetInfluences || object.userData.atriumAnimated || !object.frustumCulled
      || object.customDepthMaterial || object.customDistanceMaterial
      || object.onBeforeRender !== Mesh.prototype.onBeforeRender || object.onAfterRender !== Mesh.prototype.onAfterRender
      || object.onBeforeShadow !== Mesh.prototype.onBeforeShadow || object.onAfterShadow !== Mesh.prototype.onAfterShadow
      || object.matrixWorld.determinant() <= 0) return;
    const sourceGeometry: BufferGeometry = object.geometry;
    const attributes = Object.entries(sourceGeometry.attributes).map(([name, attribute]) =>
      `${name}:${attribute.itemSize}:${attribute.array.constructor.name}:${attribute.normalized}`).sort().join('/');
    object.geometry.computeBoundingSphere();
    if (!object.geometry.boundingSphere) return;
    center.copy(object.geometry.boundingSphere.center).applyMatrix4(object.matrixWorld);
    const sector = (size: readonly number[]) => size.map((step, axis) => Math.floor(center.getComponent(axis) / step)).join(',');
    const signature = `${object.material.id}|${attributes}|${Number(Boolean(object.geometry.index))}`
      + `|${Number(object.castShadow)}${Number(object.receiveShadow)}|${object.renderOrder}|${object.layers.mask}`;
    const key = signature;
    const originalKey = `${signature}|${sector(ORIGINAL_SECTOR)}`;
    originalCounts.set(originalKey, (originalCounts.get(originalKey) ?? 0) + 1);
    originalKeys.set(object, originalKey);
    let batch = buckets.get(key);
    if (!batch) {
      batch = { material: object.material, meshes: [] };
      buckets.set(key, batch);
    }
    batch.meshes.push(object);
  });
  const rootInverse = root.matrixWorld.clone().invert();
  for (const { material, meshes: sources } of buckets.values()) {
    // Preserve the old GPU model-transform path of singleton/pair sectors.
    // Only geometry already CPU-baked by the original builder is regrouped.
    const meshes = sources.filter(mesh => (originalCounts.get(originalKeys.get(mesh)!) ?? 0) >= 3);
    if (meshes.length) pooledCounts.push(meshes.length);
    if (meshes.length < 3) continue;
    const parts = meshes.map(mesh => mesh.geometry.clone().applyMatrix4(rootInverse.clone().multiply(mesh.matrixWorld)));
    const geometry = mergeGeometries(parts);
    for (const part of parts) part.dispose();
    if (!geometry) continue;
    const first = meshes[0];
    const batch = new Mesh(geometry, material);
    batch.name = material.name || 'atrium architectural batch';
    batch.castShadow = first.castShadow;
    batch.receiveShadow = first.receiveShadow;
    batch.renderOrder = first.renderOrder;
    batch.layers.mask = first.layers.mask;
    root.add(batch);
    for (const mesh of meshes) {
      detached.add(mesh.geometry);
      mesh.removeFromParent();
    }
  }
  root.traverse(object => {
    if (object instanceof Mesh) detached.delete(object.geometry);
  });
  for (const geometry of detached) geometry.dispose();
  root.userData.atriumBatchInventory = { originalSector: ORIGINAL_SECTOR, sector: null,
    before, after: inventory(root), originalGrouping: grouping(originalCounts.values()),
    grouping: grouping(pooledCounts) };
}
