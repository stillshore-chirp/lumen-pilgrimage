// Adapted from Three.js r184, Copyright 2010-2026 three.js authors (MIT).
// Full distributed notice: public/licenses/three-0.184.0-LICENSE.txt.
import { BufferAttribute, Vector3, type BufferGeometry } from 'three';
import type { BuildSteps } from '../cooperativeBuild';

/** Three r184 BufferGeometry.computeVertexNormals/normalizeNormals arithmetic,
 * including triangle order and each Float32 attribute read/write. See the bundled
 * Three MIT notice. Geometry is borrowed: cancellation leaves partial normals;
 * the construction owner must discard/dispose that unfinished geometry. */
export function* computeVertexNormalsSteps(geometry: BufferGeometry, batchSize = 128): BuildSteps<void> {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1) throw new RangeError('Normal batch size must be a positive integer');
  const index = geometry.index, positions = geometry.getAttribute('position');
  if (positions === undefined) return;
  let normals = geometry.getAttribute('normal');
  if (normals === undefined) {
    normals = new BufferAttribute(new Float32Array(positions.count * 3), 3);
    geometry.setAttribute('normal', normals);
    yield;
  } else {
    for (let i = 0; i < normals.count; ++i) {
      normals.setXYZ(i, 0, 0, 0);
      if ((i + 1) % batchSize === 0) yield;
    }
    if (normals.count % batchSize !== 0) yield;
  }
  const pA = new Vector3(), pB = new Vector3(), pC = new Vector3();
  const nA = new Vector3(), nB = new Vector3(), nC = new Vector3();
  const cb = new Vector3(), ab = new Vector3();
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      const vA = index.getX(i), vB = index.getX(i + 1), vC = index.getX(i + 2);
      pA.fromBufferAttribute(positions, vA); pB.fromBufferAttribute(positions, vB); pC.fromBufferAttribute(positions, vC);
      cb.subVectors(pC, pB); ab.subVectors(pA, pB); cb.cross(ab);
      // Read all three accumulators before any write, exactly as Three does.
      nA.fromBufferAttribute(normals, vA); nB.fromBufferAttribute(normals, vB); nC.fromBufferAttribute(normals, vC);
      nA.add(cb); nB.add(cb); nC.add(cb);
      normals.setXYZ(vA, nA.x, nA.y, nA.z);
      normals.setXYZ(vB, nB.x, nB.y, nB.z);
      normals.setXYZ(vC, nC.x, nC.y, nC.z);
      if ((i / 3 + 1) % batchSize === 0) yield;
    }
    if (Math.ceil(index.count / 3) % batchSize !== 0) yield;
  } else {
    for (let i = 0; i < positions.count; i += 3) {
      pA.fromBufferAttribute(positions, i); pB.fromBufferAttribute(positions, i + 1); pC.fromBufferAttribute(positions, i + 2);
      cb.subVectors(pC, pB); ab.subVectors(pA, pB); cb.cross(ab);
      normals.setXYZ(i, cb.x, cb.y, cb.z);
      normals.setXYZ(i + 1, cb.x, cb.y, cb.z);
      normals.setXYZ(i + 2, cb.x, cb.y, cb.z);
      if ((i / 3 + 1) % batchSize === 0) yield;
    }
    if (Math.ceil(positions.count / 3) % batchSize !== 0) yield;
  }
  const vector = new Vector3();
  for (let i = 0; i < normals.count; ++i) {
    vector.fromBufferAttribute(normals, i); vector.normalize();
    normals.setXYZ(i, vector.x, vector.y, vector.z);
    if ((i + 1) % batchSize === 0) yield;
  }
  if (normals.count % batchSize !== 0) yield;
  normals.needsUpdate = true;
}
