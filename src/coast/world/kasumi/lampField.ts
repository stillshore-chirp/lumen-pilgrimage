import { Data3DTexture, LinearFilter } from 'three';
import { HOUSES, interiorAt, street } from './kasumiLayout';

// Pre-integrate radiance and its first directional moment in town space.
// One trilinear lookup per surface, regardless of the number of lanterns.
// x = east, s = upstream (-world Z), h = height. Keep all axes <= 256.
const width = 128,
  depth = 256,
  height = 36;
const columns = width * depth;
const west = -48,
  south = -16,
  pitch = 0.75;

export function bakeLamps(lights: readonly number[]) {
  const data = new Uint8Array(4 * columns * height);
  const tex = new Data3DTexture(data, width, depth, height);
  tex.magFilter = tex.minFilter = LinearFilter;
  tex.needsUpdate = true;

  const sum = new Float32Array(data.length);
  const rooms = new Uint8Array(columns);
  for (let j = 0; j < depth; j++) {
    for (let i = 0; i < width; i++) {
      const house = interiorAt(west + (i + 0.5) * pitch, south + j + 0.5);
      if (house) rooms[j * width + i] = 1 + HOUSES.indexOf(house);
    }
  }
  for (let k = 0; k < lights.length; k += 5) {
    const x = lights[k],
      y = lights[k + 1],
      s = -lights[k + 2],
      radius = lights[k + 3],
      power = lights[k + 4];
    const reach = Math.min(7.5, 3.2 + radius);
    if (
      power <= 0 ||
      y > height + reach ||
      x < west - reach ||
      x > west + width * pitch + reach ||
      s < south - reach ||
      s > south + depth + reach
    )
      continue;
    const house = interiorAt(x, s);
    const room = house && y < street(s) + 3.6 ? HOUSES.indexOf(house) + 1 : 0;
    const start = Math.max(0, Math.floor((x - reach - west) / pitch));
    const end = Math.min(width, Math.ceil((x + reach - west) / pitch));
    for (let j = Math.max(0, Math.floor(s - reach - south)); j < Math.min(depth, s + reach - south); j++) {
      const station = south + j + 0.5,
        dz = station - s,
        ceiling = street(station) + 3.6;
      for (let i = start; i < end; i++) {
        const dx = x - (west + (i + 0.5) * pitch),
          r2 = dx * dx + dz * dz,
          col = j * width + i;
        if (r2 >= reach * reach) continue;
        for (let h = Math.max(0, Math.floor(y - reach)); h < Math.min(height, y + reach); h++) {
          const dy = y - h - 0.5,
            d2 = r2 + dy * dy;
          const fade = 1 - d2 / (reach * reach);
          if (fade <= 0) continue;
          const other = h + 0.5 < ceiling ? rooms[col] : 0;
          // Paper partitions transmit a fraction of the exterior light.
          const energy = (power * fade * fade * (room === other ? 1 : 0.13)) / (1.12 + d2);
          const dir = energy / Math.sqrt(0.12 + d2);
          const b = (h * columns + col) * 4;
          sum[b] += dx * dir;
          sum[b + 1] += dy * dir;
          sum[b + 2] += dz * dir;
          sum[b + 3] += energy;
        }
      }
    }
  }
  // Transparent black denotes empty space. Use the same scale on all four
  // channels so filtering across empty cells does not change direction.
  for (let b = 0; b < data.length; b += 4) {
    const e = sum[b + 3];
    if (e === 0) continue;
    const k = 255 / (0.52 + e);
    for (let a = 0; a < 3; a++) data[b + a] = Math.round(0.5 * (e + sum[b + a]) * k);
    data[b + 3] = Math.round(e * k);
  }
  return tex;
}

export const lampSampling = `
uniform highp sampler3D lanterns;
vec4 incident(vec3 p){
 vec3 at=vec3((p.x+${(-west).toFixed(1)})/${(width * pitch).toFixed(1)},(${-south}.0-p.z)/${depth}.0,p.y/${height}.0);
 vec3 edge=min(at,1.-at);
 float weight=smoothstep(0.,.012,min(edge.x,min(edge.y,edge.z)));
 vec4 l=texture(lanterns,at);
 return vec4(2.*l.rgb-l.aaa,l.a)*weight*lit;
}
`;
