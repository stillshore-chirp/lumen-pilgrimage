import * as THREE from 'three';
import type { WorldLightingMode } from '../../WorldLightingControl';
import { createOverlookDeckContacts, PARAPET_CAP } from './overlookDeckDetail';
import { OverlookModel, overlookFinishes, seededDetail, type OverlookFinishes } from './overlookModel';
import { addOverlookPavilion } from './overlookPavilion';
import { PAVILION_THRESHOLD, PAVILION_BODY, pavilionWing, pavilionEntrancePier } from './overlookPavilionPlan';
import { DECK_FRONT, DECK_LEVEL, DECK_SIDE } from './overlookTerrain';
import { OverlookContactGeometry } from './overlookContactGeometry';
import { addOverlookUpperDeck, OVERLOOK_UPPER_DECK_HEIGHT } from './overlookUpperDeck';

const benchLocations = [[-0.3, -21.8], [-22.5, -10.2], [22.5, -10.2], [-29.2, 4.7], [29.2, 4.7]] as const;
const viewerLocations = [[-19.3, -21.17, 0.14], [18.7, -21.17, -0.56]] as const;
const wallLamps = [
  ...[-31, -23, -15, -5, 3, 11, 21, 31].map(x => ({ x, z: DECK_FRONT, yaw: 0 })),
  { x: -DECK_SIDE, z: -19.4, yaw: Math.PI / 2 },
  { x: DECK_SIDE, z: -19.4, yaw: -Math.PI / 2 },
];

export const OVERLOOK_DECK_OBSTACLES = viewerLocations.map(([x, z]) => ({
  minX: x - 0.46, maxX: x + 0.46, minZ: z - 0.46, maxZ: z + 0.46,
}));

type SlabField = { minX: number; maxX: number; minZ: number; maxZ: number; seamX: number; seamZ: number; color: number };

const mainDeckPaving: SlabField = {
  minX: -32.95, maxX: 32.95, minZ: -22.56, maxZ: 8.38, seamX: 1.74, seamZ: 1.18, color: 0xc7b9a0,
};

export function isMainDeckPaving(x: number, z: number): boolean {
  const { minX, maxX, minZ, maxZ } = mainDeckPaving;
  return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
}

const slabFields: SlabField[] = [
  { minX: -34.52, maxX: 34.52, minZ: -23.53, maxZ: -22.74, seamX: 1.38, seamZ: 0.79, color: 0xbab3a1 },
  { minX: -34.52, maxX: 34.52, minZ: -22.74, maxZ: -22.56, seamX: 1.38, seamZ: 0.18, color: 0x888b8a },
  { minX: -34.52, maxX: -32.95, minZ: -22.56, maxZ: 31.03, seamX: 1.57, seamZ: 1.23, color: 0xbab3a1 },
  { minX: 32.95, maxX: 34.52, minZ: -22.56, maxZ: 31.03, seamX: 1.57, seamZ: 1.23, color: 0xbab3a1 },
  mainDeckPaving,
  { minX: -32.95, maxX: -24.00, minZ: 8.38, maxZ: 31.03, seamX: 1.74, seamZ: 1.18, color: 0xc7b9a0 },
  { minX: 24.00, maxX: 32.95, minZ: 8.38, maxZ: 31.03, seamX: 1.74, seamZ: 1.18, color: 0xc7b9a0 },
];

// Local metres relative to the unchanged walking plane. Stone thickness is nominal
// 50 mm; the small face variation is taken up above a common, fully supported base.
const pavingSection = {
  halfJoint: 0.005, bevel: 0.002, bottom: -0.05, bedBottom: -0.0785, groutTop: -0.003,
} as const;

type PavingRectangle = { readonly minX: number; readonly maxX: number; readonly minZ: number; readonly maxZ: number };

// Non-overlapping cells carry horizontal faces; only occupied/unoccupied boundaries
// carry side faces. This preserves the old non-stone surface without a slab-intersecting block.
function addPavingLayer(model: OverlookModel, material: THREE.Material, regions: readonly PavingRectangle[],
  exclusions: readonly PavingRectangle[], bottom: number, top: number): void {
  const rectangles = [...regions, ...exclusions];
  const xs = [...new Set(rectangles.flatMap(rect => [rect.minX, rect.maxX]))].sort((a, b) => a - b);
  const zs = [...new Set(rectangles.flatMap(rect => [rect.minZ, rect.maxZ]))].sort((a, b) => a - b);
  const inside = (rect: PavingRectangle, x: number, z: number) =>
    x > rect.minX && x < rect.maxX && z > rect.minZ && z < rect.maxZ;
  const occupied = xs.slice(1).map((right, x) => zs.slice(1).map((far, z) => {
    const cx = (xs[x] + right) / 2, cz = (zs[z] + far) / 2;
    return regions.some(rect => inside(rect, cx, cz)) && !exclusions.some(rect => inside(rect, cx, cz));
  }));
  const positions: number[] = [], uvs: number[] = [], indices: number[] = [];
  const quad = (a: readonly number[], b: readonly number[], c: readonly number[], d: readonly number[]) => {
    const first = positions.length / 3;
    positions.push(...a, ...b, ...c, ...d);
    const horizontal = a[1] === b[1] && b[1] === c[1];
    for (const p of [a, b, c, d]) uvs.push((horizontal ? p[0] : p[0] + p[2]) * 0.27,
      (horizontal ? p[2] : p[1]) * 0.27);
    indices.push(first, first + 1, first + 2, first, first + 2, first + 3);
  };
  for (let x = 0; x < xs.length - 1; x += 1) {
    for (let z = 0; z < zs.length - 1; z += 1) {
      if (!occupied[x][z]) continue;
      const l = xs[x], r = xs[x + 1], n = zs[z], f = zs[z + 1];
      quad([l, top, n], [l, top, f], [r, top, f], [r, top, n]);
      quad([l, bottom, n], [r, bottom, n], [r, bottom, f], [l, bottom, f]);
      if (!occupied[x - 1]?.[z]) quad([l, bottom, n], [l, bottom, f], [l, top, f], [l, top, n]);
      if (!occupied[x + 1]?.[z]) quad([r, bottom, f], [r, bottom, n], [r, top, n], [r, top, f]);
      if (!occupied[x][z - 1]) quad([r, bottom, n], [l, bottom, n], [l, top, n], [r, top, n]);
      if (!occupied[x][z + 1]) quad([l, bottom, f], [r, bottom, f], [r, top, f], [l, top, f]);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  model.mesh(geometry, material);
}

function addPaving(model: OverlookModel, finish: OverlookFinishes): void {
  const retainingHeight = 13.80, batter = 2.58;
  const retaining = new THREE.BoxGeometry(71.2, retainingHeight, 55.63);
  const retainingPosition = retaining.getAttribute('position');
  const retainingUv = retaining.getAttribute('uv');
  for (let i = 0; i < retainingPosition.count; i += 1) {
    let x = retainingPosition.getX(i), y = retainingPosition.getY(i), z = retainingPosition.getZ(i);
    if (y < 0) {
      x += Math.sign(x) * batter;
      if (z < 0) z -= batter;
    }
    y -= retainingHeight * 0.5 + 0.29;
    z += 3.29;
    retainingPosition.setXYZ(i, x, y, z);
    retainingUv.setXY(i, (i < 8 ? z : x) * 0.27, (i < 8 || i >= 16 ? y : z) * 0.27);
  }
  retaining.computeVertexNormals();
  model.mesh(retaining, finish.foundation);
  for (const [y, height] of [[-1.58, 0.16], [-3.15, 0.12], [-5.08, 0.13]]) {
    const projection = (-y - 0.29) * batter / retainingHeight;
    model.block(finish.limestone, 0, y, 3.29 - projection * 0.5,
      71.32 + projection * 2, height, 55.75 + projection);
  }
  model.block(finish.shadowStone, 0, -0.83, 3.29, 71.30, 0.195, 55.73);
  model.block(finish.limestone, 0, -0.485, 3.29, 71.55, 0.38, 55.95);
  model.block(finish.cream, 0, -0.186, 3.29, 71.72, 0.215, 56.10);
  addPavingLayer(model, finish.mortar, slabFields, [], pavingSection.bedBottom, pavingSection.bottom);
  const originalMortar = [{ minX: -35.255, maxX: 35.255, minZ: -24.36, maxZ: 30.94 }];
  addPavingLayer(model, finish.mortar, originalMortar, slabFields, pavingSection.bedBottom, -0.0355);

  // Structural candidate only: the six shared-plan ground blocks receive a bearing course.
  // Decorative plinth overhangs are evaluated separately rather than silently expanded.
  const bearingFootprints = [PAVILION_BODY, pavilionWing(-1), pavilionWing(1),
    pavilionEntrancePier(-1), pavilionEntrancePier(1), PAVILION_THRESHOLD].map(([x, , z, width, , depth]) => ({
    minX: x - width / 2, maxX: x + width / 2, minZ: z - depth / 2, maxZ: z + depth / 2,
  }));
  addPavingLayer(model, finish.shadowStone, bearingFootprints, [], -0.07, 0);

  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const triangles: number[] = [];
  const groutPositions: number[] = [];
  const groutUvs: number[] = [];
  const groutTriangles: number[] = [];
  const random = seededDetail(58549);
  const tint = new THREE.Color();
  const stone = new THREE.Color();
  const addSlab = (left: number, right: number, near: number, far: number, color: number) => {
    const x = (left + right) / 2, z = (near + far) / 2;
    const wear = (random() - 0.48) * 0.14 + Math.sin(x * 0.34 + z * 0.13) * Math.sin(z * 0.61) * 0.038;
    tint.setHex(color).multiplyScalar(1 + wear);
    const top = (random() - 0.5) * 0.003;
    const first = positions.length / 3;
    const inset = pavingSection.halfJoint;
    // Retain the original 19 random draws per stone, including the former inset draw.
    const chamfer = 0.002 + random() * 0.002;
    for (const [bevel, y, shade] of [[0, top - pavingSection.bevel, 0.74], [pavingSection.bevel, top, 1]] as const) {
      const minX = left + inset + bevel, maxX = right - inset - bevel;
      const minZ = near + inset + bevel, maxZ = far - inset - bevel;
      for (const [x1, z1] of [
        [minX + chamfer, minZ], [minX, minZ + chamfer], [minX, maxZ - chamfer], [minX + chamfer, maxZ],
        [maxX - chamfer, maxZ], [maxX, maxZ - chamfer], [maxX, minZ + chamfer], [maxX - chamfer, minZ],
      ]) {
        stone.copy(tint).multiplyScalar(shade * (0.985 + random() * 0.03));
        positions.push(x1, y, z1);
        uvs.push(x1 * 0.31, z1 * 0.31);
        colors.push(stone.r, stone.g, stone.b);
      }
    }
    for (let i = 0; i < 8; i += 1) {
      const a = first + i, b = first + ((i + 1) % 8);
      triangles.push(a, b, a + 8, b, b + 8, a + 8);
    }
    // Keep the flagstone face flat while the chamfer catches light at the joint.
    for (let i = 8; i < 16; i += 1) {
      const k = first + i;
      positions.push(positions[k * 3], positions[k * 3 + 1], positions[k * 3 + 2]);
      uvs.push(uvs[k * 2], uvs[k * 2 + 1]);
      colors.push(colors[k * 3], colors[k * 3 + 1], colors[k * 3 + 2]);
    }
    for (let i = 1; i < 7; i += 1) triangles.push(first + 16, first + 16 + i, first + 17 + i);

    // Separate side vertices preserve the flat face and the small bevel normals.
    for (let i = 0; i < 8; i += 1) {
      const a = first + i, b = first + (i + 1) % 8;
      const side = positions.length / 3;
      const length = Math.hypot(positions[b * 3] - positions[a * 3], positions[b * 3 + 2] - positions[a * 3 + 2]);
      for (const [k, y] of [[a, pavingSection.bottom], [b, pavingSection.bottom],
        [a, top - pavingSection.bevel], [b, top - pavingSection.bevel]]) {
        positions.push(positions[k * 3], y, positions[k * 3 + 2]);
        uvs.push((k === a ? 0 : length) * 0.31, y * 0.31);
        colors.push(colors[k * 3], colors[k * 3 + 1], colors[k * 3 + 2]);
      }
      triangles.push(side, side + 1, side + 2, side + 1, side + 3, side + 2);
    }
    const bottom = positions.length / 3;
    for (let i = 0; i < 8; i += 1) {
      const k = first + i;
      positions.push(positions[k * 3], pavingSection.bottom, positions[k * 3 + 2]);
      uvs.push(uvs[k * 2], uvs[k * 2 + 1]);
      colors.push(colors[k * 3], colors[k * 3 + 1], colors[k * 3 + 2]);
    }
    for (let i = 1; i < 7; i += 1) triangles.push(bottom, bottom + i + 1, bottom + i);

    // Only the joints carry grout faces, so no broad grout plane intersects the stones.
    // At the lowest stones grout meets the bevel rather than extending into it.
    const groutBevel = Math.max(0, pavingSection.groutTop - top + pavingSection.bevel);
    const grout = groutPositions.length / 3;
    const outer = [[left, near], [left, near], [left, far], [left, far],
      [right, far], [right, far], [right, near], [right, near]];
    for (let i = 0; i < 8; i += 1) {
      const k = first + i;
      const [ox, oz] = outer[i];
      const ix = positions[k * 3] + (i < 4 ? groutBevel : -groutBevel);
      const iz = positions[k * 3 + 2] + (i === 0 || i === 1 || i === 6 || i === 7 ? groutBevel : -groutBevel);
      groutPositions.push(ox, pavingSection.groutTop, oz, ix, pavingSection.groutTop, iz);
      groutUvs.push(ox * 0.31, oz * 0.31, ix * 0.31, iz * 0.31);
    }
    for (let i = 0; i < 8; i += 1) {
      const a = grout + i * 2, b = grout + ((i + 1) % 8) * 2;
      if (i % 2 === 1) groutTriangles.push(a, b, a + 1);
      groutTriangles.push(b, b + 1, a + 1);
    }
  };
  for (const { minX, maxX, minZ, maxZ, seamX, seamZ, color } of slabFields) {
    const rows = Math.max(1, Math.round((maxZ - minZ) / seamZ));
    const stepZ = (maxZ - minZ) / rows;
    for (let row = 0; row < rows; row += 1) {
      const near = minZ + row * stepZ;
      let left = minX;
      const columns = Math.round((maxX - minX) / seamX);
      const stepX = (maxX - minX) / columns;
      const offset = row % 2 ? stepX * 0.43 : stepX;
      for (let right = minX + offset; right < maxX - 0.11; right += stepX) {
        addSlab(left, right, near, near + stepZ, color);
        left = right;
      }
      addSlab(left, maxX, near, near + stepZ, color);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(triangles);
  geometry.computeVertexNormals();
  model.mesh(geometry, finish.paving, false);

  // Close exposed grout edges, omitting shared field boundaries inside the paving.
  for (const field of slabFields) {
    for (const axis of ['x', 'z'] as const) {
      const other = axis === 'x' ? 'Z' : 'X';
      for (const side of ['min', 'max'] as const) {
        const fixed = field[`${side}${axis.toUpperCase()}` as keyof SlabField];
        const from = field[`min${other}`], to = field[`max${other}`];
        const cuts = [from, to];
        const adjacent = slabFields.filter(candidate => candidate !== field
          && candidate[`${side === 'min' ? 'max' : 'min'}${axis.toUpperCase()}` as keyof SlabField] === fixed);
        for (const neighbour of adjacent) cuts.push(Math.max(from, neighbour[`min${other}`]), Math.min(to, neighbour[`max${other}`]));
        cuts.sort((a, b) => a - b);
        for (let i = 1; i < cuts.length; i += 1) {
          const a = cuts[i - 1], b = cuts[i], middle = (a + b) / 2;
          if (b <= a || a < from || b > to || adjacent.some(neighbour => middle > neighbour[`min${other}`]
            && middle < neighbour[`max${other}`])) continue;
          const first = groutPositions.length / 3;
          for (const [run, y] of [[a, pavingSection.bottom], [b, pavingSection.bottom],
            [a, pavingSection.groutTop], [b, pavingSection.groutTop]]) {
            groutPositions.push(axis === 'x' ? fixed : run, y, axis === 'x' ? run : fixed);
            groutUvs.push(run * 0.31, y * 0.31);
          }
          const reverse = (axis === 'x') === (side === 'max');
          groutTriangles.push(...(reverse ? [first, first + 2, first + 1, first + 1, first + 2, first + 3]
            : [first, first + 1, first + 2, first + 1, first + 3, first + 2]));
        }
      }
    }
  }
  const groutGeometry = new THREE.BufferGeometry();
  groutGeometry.setAttribute('position', new THREE.Float32BufferAttribute(groutPositions, 3));
  groutGeometry.setAttribute('uv', new THREE.Float32BufferAttribute(groutUvs, 2));
  groutGeometry.setIndex(groutTriangles);
  groutGeometry.computeVertexNormals();
  model.mesh(groutGeometry, finish.mortar, false);
}

function addCompass(model: OverlookModel, finish: OverlookFinishes): void {
  const z = -4;
  model.column(finish.shadowStone, 0, 0.010, z, 2.15, 2.15, 0.024, 64);
  for (const [radius, width] of [[2.09, 0.041], [1.88, 0.024], [0.48, 0.042]]) {
    model.mesh(new THREE.RingGeometry(radius - width, radius, 72).rotateX(-Math.PI / 2).translate(0, 0.024, z),
      finish.brass, false);
  }
  for (let i = 0; i < 8; i += 1) {
    const angle = i * Math.PI / 4;
    const radius = i % 2 === 0 ? 1.81 : 1.17;
    const mark = new THREE.Shape();
    mark.moveTo(0, 0.44);
    mark.lineTo(0.21, 0);
    mark.lineTo(0, -radius);
    mark.lineTo(-0.21, 0);
    model.mesh(new THREE.ShapeGeometry(mark).rotateX(-Math.PI / 2).rotateY(angle).translate(0, 0.025, z),
      i % 2 === 0 ? finish.brass : finish.bronze, false);
  }
  model.column(finish.brass, 0, 0.024, z, 0.13, 0.13, 0.018, 20);
}

function addPier(model: OverlookModel, finish: OverlookFinishes, x: number, z: number, lantern = false): void {
  model.block(finish.shadowStone, x, 0.078, z, 0.86, 0.16, 0.86);
  model.block(finish.cream, x, 0.178, z, 0.98, 0.092, 0.98);
  model.block(finish.limestone, x, 0.593, z, 0.72, 0.80, 0.72);
  model.block(finish.cream, x, 0.97, z, 0.85, 0.11, 0.85);
  model.block(finish.cream, x, 1.054, z, 0.95, 0.075, 0.95);
  model.block(finish.limestone, x, 1.101, z, 0.86, 0.046, 0.86);
  if (!lantern) return;
  model.column(finish.bronze, x, 1.17, z, 0.23, 0.28, 0.13, 8, Math.PI / 8);
  model.column(finish.frosted, x, 1.343, z, 0.202, 0.218, 0.246, 8, Math.PI / 8);
  for (let i = 0; i < 8; i += 1) {
    const angle = i * Math.PI * 0.25 + Math.PI / 8;
    model.column(finish.bronze, x + Math.sin(angle) * 0.208, 1.348, z + Math.cos(angle) * 0.208,
      0.018, 0.021, 0.285, 6);
  }
  model.column(finish.bronze, x, 1.489, z, 0.206, 0.25, 0.091, 8, Math.PI / 8);
  model.column(finish.bronze, x, 1.54, z, 0.115, 0.206, 0.071, 8, Math.PI / 8);
  model.column(finish.brass, x, 1.591, z, 0.057, 0.067, 0.037, 8);
}

function addRail(model: OverlookModel, finish: OverlookFinishes,
  fixed: number, piers: readonly number[], axis: 'x' | 'z'): void {
  const style = (material: THREE.Material, run: number, y: number, w: number, h: number, d: number,
    yaw = 0) => model.block(material, axis === 'x' ? run : fixed, y, axis === 'x' ? fixed : run, w, h, d,
      yaw + (axis === 'x' ? 0 : Math.PI / 2));
  const span = piers.at(-1)! - piers[0];
  const middle = (piers[0] + piers.at(-1)!) / 2;
  style(finish.limestone, middle, 0.071, span, 0.195, 0.76);
  style(finish.cream, middle, 0.16, span, 0.111, 0.884);
  for (let i = 1; i < piers.length; i += 1) {
    const from = piers[i - 1], to = piers[i];
    const length = to - from;
    const center = (from + to) / 2;
    style(finish.iron, center, 0.293, length, 0.053, 0.092);
    style(finish.iron, center, 0.945, length, 0.060, 0.112);
    style(finish.bronze, center, 0.987, length, 0.039, 0.148);
    const sections = Math.max(2, Math.round(length / 2.3));
    for (let bay = 0; bay < sections; bay += 1) {
      const width = length / sections;
      const start = from + bay * width;
      const center = start + width / 2;
      style(finish.iron, start + width, 0.618, 0.103, 0.74, 0.103);
      style(finish.iron, center, 0.608, 0.053, 0.659, 0.050);
      for (const offset of [-0.39, -0.24, 0.24, 0.39]) {
        style(finish.iron, center + offset * width, 0.608, 0.042, 0.659, 0.042);
      }
      const a = axis === 'x' ? new THREE.Vector3(center, 0.792, fixed) : new THREE.Vector3(fixed, 0.792, center);
      const b = axis === 'x' ? new THREE.Vector3(center + 0.13, 0.608, fixed) : new THREE.Vector3(fixed, 0.608, center + 0.13);
      const c = axis === 'x' ? new THREE.Vector3(center, 0.424, fixed) : new THREE.Vector3(fixed, 0.424, center);
      const d = axis === 'x' ? new THREE.Vector3(center - 0.13, 0.608, fixed) : new THREE.Vector3(fixed, 0.608, center - 0.13);
      model.rod(finish.iron, a, b, 0.019);
      model.rod(finish.iron, b, c, 0.019);
      model.rod(finish.iron, c, d, 0.019);
      model.rod(finish.iron, d, a, 0.019);
    }
  }
}

function addParapet(model: OverlookModel, finish: OverlookFinishes,
  fixed: number, from: number, to: number, axis: 'x' | 'z'): void {
  const stone = (material: THREE.Material, left: number, right: number, y: number, height: number, depth: number) => {
    const center = (left + right) * 0.5;
    model.block(material, axis === 'x' ? center : fixed, y, axis === 'x' ? fixed : center,
      right - left, height, depth, axis === 'x' ? 0 : Math.PI / 2);
  };
  stone(finish.shadowStone, from, to, 0.39, 0.76, 0.72);
  stone(finish.shadowStone, from, to, 0.047, 0.15, 1.02);
  stone(finish.cream, from, to, 0.139, 0.054, 0.92);
  for (const [offset, y, height] of [[1.08, 0.30, 0.251], [PARAPET_CAP.pitch, 0.54, 0.211]]) {
    let left = from;
    for (let edge = from + offset; edge < to - 0.38; edge += PARAPET_CAP.pitch) {
      stone(finish.limestone, left + 0.008, edge - 0.008, y, height, 0.76);
      left = edge;
    }
    stone(finish.limestone, left + 0.008, to - 0.008, y, height, 0.76);
  }
  stone(finish.shadowStone, from, to, 0.659, 0.027, 0.82);
  stone(finish.cream, from, to, 0.718, 0.105, 0.94);
  stone(finish.limestone, from, to, PARAPET_CAP.y, PARAPET_CAP.height, PARAPET_CAP.width);
}

function addBench(model: OverlookModel, finish: OverlookFinishes, x: number, z: number): void {
  for (const offset of [-1.33, 1.33]) {
    const arm = x + offset;
    model.block(finish.cream, arm, 0.068, z + 0.08, 0.47, 0.146, 1.03);
    model.block(finish.limestone, arm, 0.28, z + 0.14, 0.34, 0.28, 0.69);
    model.block(finish.iron, arm, 0.63, z + 0.44, 0.065, 0.77, 0.088);
    model.rod(finish.iron, new THREE.Vector3(arm, 0.49, z - 0.33), new THREE.Vector3(arm, 0.73, z - 0.32), 0.037);
    model.rod(finish.iron, new THREE.Vector3(arm, 0.72, z - 0.34), new THREE.Vector3(arm, 0.72, z + 0.43), 0.04);
  }
  for (let i = 0; i < 5; i += 1) {
    model.block(finish.wood[i % 3], x, 0.451, z - 0.354 + i * 0.162, 3.59, 0.09, 0.143);
  }
  for (let i = 0; i < 4; i += 1) {
    model.block(finish.wood[(i + 1) % 3], x, 0.60 + i * 0.135, z + 0.395 + i * 0.022, 3.58, 0.106, 0.072);
  }
}

function addViewer(model: OverlookModel, finish: OverlookFinishes, x: number, z: number, yaw: number): void {
  const origin = new THREE.Vector3(x, 1.39, z);
  const place = (geometry: THREE.BufferGeometry, material: THREE.Material) =>
    model.mesh(geometry.rotateY(yaw).translate(origin.x, origin.y, origin.z), material);
  model.column(finish.cream, x, 0.064, z, 0.411, 0.454, 0.128, 12);
  model.column(finish.bronze, x, 0.136, z, 0.252, 0.324, 0.062, 12);
  model.column(finish.iron, x, 0.53, z, 0.092, 0.139, 0.76, 12);
  model.column(finish.bronze, x, 0.933, z, 0.107, 0.11, 0.064, 12);
  model.column(finish.iron, x, 1.115, z, 0.119, 0.081, 0.304, 12);
  const body = new THREE.Shape();
  body.moveTo(-0.305, -0.098);
  body.lineTo(-0.24, -0.164);
  body.lineTo(0.24, -0.164);
  body.lineTo(0.305, -0.098);
  body.lineTo(0.305, 0.102);
  body.lineTo(0.222, 0.171);
  body.lineTo(-0.222, 0.171);
  body.lineTo(-0.305, 0.102);
  const castShell = new THREE.ExtrudeGeometry(body, {
    depth: 0.33, bevelEnabled: true, bevelSegments: 2, bevelSize: 0.031, bevelThickness: 0.032,
  }).translate(0, 0, -0.165);
  place(castShell, finish.pewter);
  for (const offset of [-0.14, 0.14]) {
    place(new THREE.CylinderGeometry(0.101, 0.106, 0.10, 20).rotateX(Math.PI / 2).translate(offset, 0.037, -0.218), finish.iron);
    place(new THREE.CylinderGeometry(0.072, 0.072, 0.018, 20).rotateX(Math.PI / 2).translate(offset, 0.037, -0.271), finish.lens);
    place(new THREE.CylinderGeometry(0.072, 0.083, 0.085, 18).rotateX(Math.PI / 2).translate(offset, 0.018, 0.224), finish.bronze);
    place(new THREE.CylinderGeometry(0.049, 0.049, 0.017, 18).rotateX(Math.PI / 2).translate(offset, 0.018, 0.271), finish.lens);
  }
  place(new THREE.BoxGeometry(0.126, 0.070, 0.015).translate(0, -0.089, 0.2), finish.brass);
  place(new THREE.BoxGeometry(0.056, 0.013, 0.007).translate(0, -0.082, 0.21), finish.iron);
}

function addLampPools(group: THREE.Group, model: OverlookModel, finish: OverlookFinishes,
  upperPools: readonly THREE.BufferGeometry[]) {
  const resolution = 64;
  const pixels = new Uint8Array(resolution ** 2 * 4);
  for (let y = 0; y < resolution; y += 1) {
    for (let x = 0; x < resolution; x += 1) {
      const r = Math.hypot((x + 0.5) / resolution * 2 - 1, (y + 0.5) / resolution * 2 - 1);
      const fade = Math.round(255 * Math.max(0, 1 - r ** 1.65) ** 2.5);
      const i = (x + resolution * y) * 4;
      pixels.set([fade, fade, fade, 255], i);
    }
  }
  const falloff = new THREE.DataTexture(pixels, resolution, resolution);
  falloff.magFilter = falloff.minFilter = THREE.LinearFilter;
  falloff.needsUpdate = true;
  const haze = new THREE.MeshBasicMaterial({
    color: 0xeaa55e, alphaMap: falloff, opacity: 0.20, depthWrite: false,
    transparent: true, blending: THREE.AdditiveBlending,
  });
  const lamps = new THREE.Group();
  lamps.name = 'Amber grazing light and terrace lanterns';
  const pools = new OverlookModel();
  const wallPools = new OverlookModel();
  const wash = haze.clone();
  wash.color.setHex(0xffb960);
  wash.opacity = 0.34;
  for (const { x, z, yaw } of wallLamps) {
    const nx = Math.sin(yaw), nz = Math.cos(yaw);
    model.block(finish.bronze, x + 0.418 * nx, 0.586, z + 0.418 * nz, 0.49, 0.105, 0.145, yaw);
    model.block(finish.frosted, x + 0.442 * nx, 0.533, z + 0.442 * nz, 0.36, 0.027, 0.093, yaw);

    // A half-disc starts under the hood and spreads over the floor on the inner side.
    const floor = new THREE.PlaneGeometry(3.6, 2.35);
    const uv = floor.getAttribute('uv');
    for (let i = 0; i < uv.count; i += 1) uv.setY(i, uv.getY(i) * 0.5);
    wallPools.mesh(floor.rotateX(-Math.PI / 2).rotateY(yaw).translate(x + 1.64 * nx, 0.014, z + 1.64 * nz), wash, false);

    const wall = new THREE.PlaneGeometry(1.95, 0.56);
    const wallUv = wall.getAttribute('uv'), positions = wall.getAttribute('position');
    for (let i = 0; i < wallUv.count; i += 1) {
      if (wallUv.getY(i) === 1) positions.setX(i, positions.getX(i) * 0.17);
      wallUv.setY(i, wallUv.getY(i) * 0.5);
    }
    wallPools.mesh(wall.rotateY(yaw).translate(x + 0.384 * nx, 0.276, z + 0.384 * nz), wash, false);
  }
  for (const [x, z] of [[-33.55, -6], [33.55, -6], [-33.55, 11], [33.55, 11]]) {
    pools.mesh(new THREE.PlaneGeometry(3.8, 3.8).rotateX(-Math.PI / 2).translate(x, 0.017, z), haze, false);
  }
  for (const pool of upperPools) pools.mesh(pool, wash, false);
  pools.finish(lamps);
  const wallLight = new THREE.Group();
  wallLight.name = 'Baked parapet lamp pools';
  wallPools.finish(wallLight);
  lamps.add(wallLight);
  for (const x of [-5.68, 5.68]) {
    const lamp = new THREE.PointLight(0xffbf7d, 50, 9.5, 2);
    lamp.position.set(x, 3.37, 7.97);
    lamps.add(lamp);
  }
  group.add(lamps);
  return { lamps, wallLight };
}

export function createOverlookDeck(high: THREE.IUniform<number>, nightAmount: THREE.IUniform<number>) {
  const group = new THREE.Group();
  group.name = 'Hilltop observatory terrace';
  group.position.y = DECK_LEVEL;
  const navigationGeometry = new OverlookContactGeometry();
  const deckTransform = new THREE.Matrix4().makeTranslation(0, DECK_LEVEL, 0);
  const model = new OverlookModel(geometry => navigationGeometry.addGeometry(geometry, deckTransform));
  const finish = overlookFinishes();
  const contacts = createOverlookDeckContacts();
  addPaving(model, finish);
  addCompass(model, finish);
  const sidePiers = [-15, -6, 2.5, 11, 24];
  addParapet(model, finish, DECK_FRONT, -DECK_SIDE - 0.51, DECK_SIDE + 0.51, 'x');
  contacts.add('main', 0, DECK_FRONT, 2 * DECK_SIDE + 1.02, 1.02, 0.95, 0.92);
  for (const side of [-1, 1]) {
    const x = side * DECK_SIDE;
    addParapet(model, finish, x, DECK_FRONT + 0.39, sidePiers[0], 'z');
    addPier(model, finish, x, DECK_FRONT);
    addRail(model, finish, x, sidePiers, 'z');
    contacts.add('main', x, 0, 0.92, 48, 0.82, 0.83);
    for (const z of sidePiers) addPier(model, finish, x, z, z === -6 || z === 11);
    addRail(model, finish, 24, side < 0 ? [x, -24.25] : [24.25, x], 'x');
    addPier(model, finish, side * 24.25, 24);
  }
  for (const [x, z] of benchLocations) {
    model.withoutBodyContact(() => addBench(model, finish, x, z));
    contacts.add('main', x, z, 3.5, 0.85, 0.62, 0.62);
  }
  for (const [x, z, yaw] of viewerLocations) {
    addViewer(model, finish, x, z, yaw);
    contacts.add('main', x, z, 0.76, 0.76, 0.46, 0.83);
  }
  addOverlookPavilion(model, finish);
  const upperPools = addOverlookUpperDeck(model, finish, contacts.add);
  const { lamps, wallLight } = addLampPools(group, model, finish, upperPools);
  const deckLights = { value: 0 };
  const contactTexture = contacts.apply(finish, wallLamps, OVERLOOK_UPPER_DECK_HEIGHT, high, nightAmount, deckLights);
  model.finish(group);
  // Derive the one finite receiver face from unchanged rendered geometry and the shared footprint.
  // This tags the sampling domain only; no position/index/normal/caster attribute is modified.
  const thresholdFront = PAVILION_THRESHOLD[2] - PAVILION_THRESHOLD[5] / 2;
  const thresholdLeft = PAVILION_THRESHOLD[0] - PAVILION_THRESHOLD[3] / 2;
  const thresholdRight = PAVILION_THRESHOLD[0] + PAVILION_THRESHOLD[3] / 2;
  const receiverBounds = new THREE.Box3();
  group.updateMatrixWorld(true);
  group.traverse(object => {
    if (!(object instanceof THREE.Mesh) || object.material !== finish.shadowStone) return;
    const geometry = object.geometry;
    const position = geometry.getAttribute('position');
    const index = geometry.index;
    for (let i = 0; i < (index ? index.count : position.count); i += 3) {
      const vertices = [0, 1, 2].map(j => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + j) : i + j));
      if (vertices.some(p => Math.abs(p.z - thresholdFront) > 1e-5 || p.x < thresholdLeft - 1e-5
        || p.x > thresholdRight + 1e-5 || p.y > 1e-5)) continue;
      const normal = new THREE.Triangle(...vertices).getNormal(new THREE.Vector3());
      if (normal.z > -0.99999) continue;
      for (const vertex of vertices) receiverBounds.expandByPoint(vertex.applyMatrix4(object.matrixWorld));
    }
  });
  if (receiverBounds.isEmpty()) throw new Error('The threshold receiver face could not be resolved.');
  let lightingMode: WorldLightingMode = 'auto';
  function applyLamps(): void {
    const on = lightingMode === 'auto' ? nightAmount.value === 1 : lightingMode === 'on';
    deckLights.value = Number(on);
    finish.frosted.emissiveIntensity = on ? 0.80 : lightingMode === 'auto' ? 0.04 : 0;
    finish.window.emissiveIntensity = on ? 0.36 : 0;
    lamps.visible = on;
  }
  applyLamps();
  return {
    group, navigationGeometry,
    receiverPlaneShadowMaterials: [finish.shadowStone, finish.cream, finish.mortar] as const,
    receiverPlaneShadowDomains: [{ material: finish.shadowStone, min: receiverBounds.min, max: receiverBounds.max }] as const,
    get artificialLightingMode() { return lightingMode; },
    setArtificialLightingMode(mode: WorldLightingMode) {
      lightingMode = mode;
      applyLamps();
    },
    setQuality(highQuality: boolean) { wallLight.visible = !highQuality; },
    applyLamps,
    dispose() { contactTexture.dispose(); },
  };
}
