import { InstancedMesh, Matrix4, Mesh, Ray, Triangle, Vector3, type BufferGeometry, type Object3D } from 'three';

const CELL = 8;
const EPSILON = 1e-5;
const FACE_VALUES = 16;
const CHUNK_FACES = 4096;

/** CPU queries use the authored triangles, including hidden faces of closed road slabs. */
export class OverlookContactGeometry {
  private readonly buckets = new Map<string, number[]>();
  private readonly chunks: Float64Array[] = [];
  private faceCount = 0;
  private readonly triangle = new Triangle();
  private readonly point = new Vector3();
  private readonly closest = new Vector3();
  private readonly topPoint = new Vector3();
  private readonly alongRay = new Vector3();
  private readonly ray = new Ray(new Vector3(), new Vector3(0, 1, 0));

  addGeometry(geometry: BufferGeometry, transform = new Matrix4()): void {
    const positions = geometry.getAttribute('position'), index = geometry.index;
    if (!positions) return;
    const triangle = new Triangle();
    for (let i = 0; i < (index?.count ?? positions.count); i += 3) {
      for (const [j, point] of [triangle.a, triangle.b, triangle.c].entries()) {
        point.fromBufferAttribute(positions, index ? index.getX(i + j) : i + j).applyMatrix4(transform);
      }
      if (triangle.getArea() < 1e-10) continue;
      const { a, b, c } = triangle;
      const minX = Math.min(a.x, b.x, c.x), maxX = Math.max(a.x, b.x, c.x);
      const minY = Math.min(a.y, b.y, c.y), maxY = Math.max(a.y, b.y, c.y);
      const minZ = Math.min(a.z, b.z, c.z), maxZ = Math.max(a.z, b.z, c.z);
      const id = this.faceCount++, chunkIndex = Math.floor(id / CHUNK_FACES), offset = id % CHUNK_FACES * FACE_VALUES;
      if (!this.chunks[chunkIndex]) this.chunks[chunkIndex] = new Float64Array(CHUNK_FACES * FACE_VALUES);
      this.chunks[chunkIndex].set([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z,
        minX, maxX, minY, maxY, minZ, maxZ, Number(triangle.getNormal(this.closest).y > 0.05)], offset);
      for (let x = Math.floor(minX / CELL); x <= Math.floor(maxX / CELL); ++x) {
        for (let z = Math.floor(minZ / CELL); z <= Math.floor(maxZ / CELL); ++z) {
          const key = `${x}:${z}`, bucket = this.buckets.get(key) ?? [];
          bucket.push(id); this.buckets.set(key, bucket);
        }
      }
    }
  }

  addObject(root: Object3D): void {
    root.updateWorldMatrix(true, true);
    root.traverse(object => {
      if (!(object instanceof Mesh)) return;
      if (object instanceof InstancedMesh) {
        const matrix = new Matrix4();
        for (let i = 0; i < object.count; ++i) {
          object.getMatrixAt(i, matrix); matrix.premultiply(object.matrixWorld);
          this.addGeometry(object.geometry, matrix);
        }
      } else this.addGeometry(object.geometry, object.matrixWorld);
    });
  }

  supportAt(x: number, z: number, limit: number): number | undefined {
    let height: number | undefined;
    for (const id of this.buckets.get(`${Math.floor(x / CELL)}:${Math.floor(z / CELL)}`) ?? []) {
      const data = this.chunks[Math.floor(id / CHUNK_FACES)], o = id % CHUNK_FACES * FACE_VALUES;
      if (!data[o + 15] || data[o + 11] > limit + EPSILON || x < data[o + 9] - EPSILON || x > data[o + 10] + EPSILON
        || z < data[o + 13] - EPSILON || z > data[o + 14] + EPSILON) continue;
      const ax = data[o], ay = data[o + 1], az = data[o + 2], bx = data[o + 3], by = data[o + 4], bz = data[o + 5];
      const cx = data[o + 6], cy = data[o + 7], cz = data[o + 8];
      const denominator = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
      if (Math.abs(denominator) < 1e-12) continue;
      const u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) / denominator;
      const v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) / denominator;
      if (u < -EPSILON || v < -EPSILON || u + v > 1 + EPSILON) continue;
      const y = u * ay + v * by + (1 - u - v) * cy;
      if (y <= limit + EPSILON && (height === undefined || y > height)) height = y;
    }
    return height;
  }

  blocksSphere(x: number, y: number, z: number, radius: number): boolean {
    return this.blocksCapsule(x, y, y, z, radius, -Infinity);
  }

  blocksBody(x: number, z: number, foot: number, eyeHeight = 1.65, ignoreBelow = foot + 0.01): boolean {
    return this.blocksCapsule(x, foot + 0.25, foot + Math.max(0.25, eyeHeight), z, 0.25, ignoreBelow);
  }

  private blocksCapsule(x: number, bottom: number, top: number, z: number, radius: number, ignoreBelow: number): boolean {
    this.point.set(x, bottom, z); this.topPoint.set(x, top, z);
    this.ray.origin.copy(this.point);
    const squared = (radius - EPSILON) ** 2;
    for (let cx = Math.floor((x - radius) / CELL); cx <= Math.floor((x + radius) / CELL); ++cx) {
      for (let cz = Math.floor((z - radius) / CELL); cz <= Math.floor((z + radius) / CELL); ++cz) {
        for (const id of this.buckets.get(`${cx}:${cz}`) ?? []) {
          const data = this.chunks[Math.floor(id / CHUNK_FACES)], o = id % CHUNK_FACES * FACE_VALUES;
          if (data[o + 12] <= ignoreBelow || data[o + 12] < bottom - radius || data[o + 11] > top + radius
            || data[o + 10] < x - radius || data[o + 9] > x + radius
            || data[o + 14] < z - radius || data[o + 13] > z + radius) continue;
          const triangle = this.triangle;
          triangle.a.fromArray(data, o); triangle.b.fromArray(data, o + 3); triangle.c.fromArray(data, o + 6);
          triangle.closestPointToPoint(this.point, this.closest);
          if (this.point.distanceToSquared(this.closest) < squared) return true;
          if (top === bottom) continue;
          triangle.closestPointToPoint(this.topPoint, this.closest);
          if (this.topPoint.distanceToSquared(this.closest) < squared) return true;
          const hit = this.ray.intersectTriangle(triangle.a, triangle.b, triangle.c, false, this.closest);
          if (hit && hit.y <= top) return true;
          // Endpoints, face crossing, and segment-to-edge distances cover the
          // complete capsule, including thin rails between head/body samples.
          for (const [a, b] of [[triangle.a, triangle.b], [triangle.b, triangle.c], [triangle.c, triangle.a]]) {
            if (this.ray.distanceSqToSegment(a, b, this.alongRay) < squared && this.alongRay.y <= top) return true;
          }
        }
      }
    }
    return false;
  }
}
