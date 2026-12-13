import { Data3DTexture, LinearFilter, LinearMipmapNearestFilter, RGFormat, RepeatWrapping } from 'three';
import { coastRandom } from '../../terrain';

export type VolumeUniforms = {
  day: { value: number };
  clockTime: { value: number };
  quality: { value: number };
  densityVolume: { value: Data3DTexture };
};

// Generate a tileable 3D density field once, with cubic interpolation between
// adjacent lattice sites. The GPU only needs trilinear reads while walking.
export function stormDensity() {
  const size = 96;
  const field = new Float32Array(size ** 3);
  const random = coastRandom(891);
  let amplitude = 0.55;
  for (const period of [4, 8, 16, 32]) {
    const values = Float32Array.from({ length: period ** 3 }, () => random() - 0.5);
    const knots = Array.from({ length: size }, (_, i) => {
      const x = (i * period) / size;
      const k = Math.floor(x);
      const u = x - k;
      return { lo: k, hi: (k + 1) % period, t: u * u * (3 - 2 * u) };
    });
    const row = new Float64Array(period);
    let index = 0;
    for (const z of knots) {
      for (const y of knots) {
        const a = (z.lo * period + y.lo) * period;
        const b = (z.lo * period + y.hi) * period;
        const c = (z.hi * period + y.lo) * period;
        const d = (z.hi * period + y.hi) * period;
        const wa = (1 - z.t) * (1 - y.t), wb = (1 - z.t) * y.t;
        const wc = z.t * (1 - y.t), wd = z.t * y.t;
        for (let x = 0; x < period; x++) {
          row[x] = wa * values[a + x] + wb * values[b + x] + wc * values[c + x] + wd * values[d + x];
        }
        for (const x of knots) field[index++] += amplitude * ((1 - x.t) * row[x.lo] + x.t * row[x.hi]);
      }
    }
    amplitude *= 0.54;
  }
  // Pack the distance to nearby eddy centres beside the broad lobes. Scatter
  // their influence into a toroidal grid rather than searching every voxel.
  const bytes = new Uint8Array(2 * field.length);
  for (let i = 0; i < field.length; i++) bytes[2 * i] = Math.max(0, Math.min(255, 128 + field[i] * 310));
  const span = 8;
  for (let z = 0; z < size; z += span) {
    for (let y = 0; y < size; y += span) {
      for (let x = 0; x < size; x += span) {
        const cx = x + random() * span, cy = y + random() * span, cz = z + random() * span;
        for (let k = Math.ceil(cz - span); k < cz + span; k++) {
          const slab = ((k + size) % size) * size;
          for (let j = Math.ceil(cy - span); j < cy + span; j++) {
            const row = (slab + ((j + size) % size)) * size;
            const rad = span * span - (k - cz) ** 2 - (j - cy) ** 2;
            if (rad <= 0) continue;
            for (let i = Math.ceil(cx - span); i < cx + span; i++) {
              const at = 2 * (row + ((i + size) % size)) + 1;
              const weight = (rad - (i - cx) ** 2) * (255 / (span * span));
              if (weight > bytes[at]) bytes[at] = weight;
            }
          }
        }
      }
    }
  }
  const density = new Data3DTexture(bytes, size, size, size);
  density.format = RGFormat;
  density.wrapR = density.wrapT = density.wrapS = RepeatWrapping;
  density.generateMipmaps = true;
  density.magFilter = LinearFilter;
  density.minFilter = LinearMipmapNearestFilter;
  density.needsUpdate = true;
  return density;
}
