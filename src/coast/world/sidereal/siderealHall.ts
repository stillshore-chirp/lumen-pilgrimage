import type { Scene, Texture } from 'three';
import { CLERESTORY, HALL as h } from './siderealLayout';
import { column, lamp, rail, vault } from './siderealOrders';
import { archivolt, guardian } from './siderealReliefs';
import { masonry, type Masonry } from './siderealStone';

// A separate assembly so clearance can be tested on the carved vertices.
export function pierColumns(m: Masonry, side: number) {
  const { box } = m;
  const { centre, spacing, radius, span } = h.reveal;
  for (const y of [12.91, 32.39]) {
    box('stone', side * 29.62, y, centre, 2.96, 0.36, span - 0.1);
    box('pale', side * 29.62, y + (y < 20 ? 0.21 : -0.21), centre, 3.08, 0.1, span);
  }
  for (const at of [centre - spacing, centre, centre + spacing]) {
    column(m, side * 29.62, 13.16, at, radius, 19.06, true);
  }
}

export function portal(m: Masonry, side: number) {
  const { box, part } = m;
  const width = h.wall - h.arch,
    depth = h.pierBack - h.pierFace;
  const x = side * (h.arch + width / 2),
    z = h.pierFace + depth / 2;
  box('warm', x, 18, z, width, 36, depth);
  // Rusticated plinth with broken joints and continuous mouldings.
  for (let row = 0; row < 22; row++) {
    for (let i = 0; i < 6; i++) {
      const w = width / 6;
      box('stone', x + (i - 2.5) * w, 0.286 + row * 0.574, z, w - 0.025, 0.548, depth + 0.16);
    }
    box('stone', side * 30, 0.286 + row * 0.574, z, 0.22, 0.548, depth + 0.18);
  }
  // Stop the projecting blocks inside the recessed bay. At either end
  // a walker can approach the original corner much more closely.
  for (let row = 0; row < 16; row++) {
    for (let j = -3; j <= 3; j++) {
      const centre = j * 0.94 + ((row % 2) - 0.5) * 0.38;
      if (row > 3 && Math.abs(centre) < 2.57) continue;
      const start = Math.max(-2.95, centre - 0.4515);
      const end = Math.min(2.95, centre + 0.4515);
      box(row % 3 === 2 ? 'pale' : 'stone', side * 29.83, 0.29 + row * 0.574, z + (start + end) / 2, 0.25, 0.545, end - start);
    }
  }
  for (const [y, t, b, f] of [
    [0.32, 0.64, 0.42, 'warm'],
    [2.55, 0.28, 0.36, 'pale'],
    [9.8, 0.22, 0.27, 'bronze'],
    [10.1, 0.41, 0.62, 'stone'],
    [10.47, 0.23, 0.87, 'pale'],
    [10.66, 0.14, 0.72, 'gold'],
    [12.42, 0.33, 0.47, 'warm'],
    [12.76, 0.39, 0.61, 'pale'],
    [13.06, 0.21, 0.71, 'stone'],
    [32.46, 0.62, 0.52, 'dark'],
    [32.93, 0.39, 0.87, 'pale'],
    [33.35, 0.48, 0.58, 'gold'],
    [34.18, 1.3, 0.52, 'stone'],
    [34.95, 0.26, 0.87, 'pale'],
    [35.36, 0.56, 1.12, 'warm'],
    [35.85, 0.43, 1.27, 'pale'],
  ] as const) {
    if (y < 3) {
      // Carry the bottom mouldings around the exposed relief only. A jump
      // brings the eye level with the second one at the open corner.
      box(f, x, y, z, width + 0.28, t, depth + 0.28);
      box(f, side * h.arch, y, z, b * 2, t + 0.004, 5.9);
    } else {
      box(f, x, y, z, width + b * 2, t, depth + b * 2);
    }
  }
  // The raking light at the spring picks out the two rows of undercut ornament.
  for (let i = 0; i < 31; i++) {
    const at = z - 3.9 + i * 0.26;
    box('warm', side * 29.45, 32.69, at, 0.45, 0.26, 0.157);
    box('pale', side * 29.31, 34.72, at, 0.49, 0.28, 0.186);
    part('leaf', 'gold', side * 29.39, 34.12, at, 0.23, 0.31, 0.17, 0.18, (-side * Math.PI) / 2, 0.55);
    box('stone', side * 29.34, 10.28, at, 0.28, 0.22, 0.164);
  }
  for (let i = 0; i < 6; i++) {
    const at = z - 3.36 + i * 1.344;
    part('scroll', 'bronze', side * 29.35, 34.06, at, 0.54, 0.48, 0.74, i % 2 ? -0.45 : 0.45, (-side * Math.PI) / 2);
    part('leaf', 'pale', side * 29.15, 34.02, at, 0.11, 0.14, 0.14);
  }
  pierColumns(m, side);
  for (const at of [32.94, 36.74, 40.54, 44.34]) {
    column(m, side * at, 13.16, h.pierBack + 0.77, 1.1, 19.06, true);
    column(m, side * at, 13.16, h.pierFace - 0.77, 1.1, 19.06, true);
  }
  for (const s of [-1, 1]) {
    const face = z + s * (depth / 2 + 0.17),
      centre = 33.24 * side;
    box('shadow', centre, 5.43, face, 4.48, 6.21, 0.18);
    for (const offset of [-1, 1]) {
      const u = centre + offset * 2.32;
      box('stone', u, 4.63, face + s * 0.14, 0.49, 4.67, 0.57);
      box('pale', u, 4.66, face + s * 0.44, 0.21, 4.76, 0.11);
    }
    for (let i = 0; i < 22; i++) {
      const a = ((i + 0.5) * Math.PI) / 22;
      box('pale', centre + 2.31 * Math.cos(a), 6.88 + 2.31 * Math.sin(a), face + s * 0.24, 0.54, 0.382, 0.6, a);
    }
    // Feathered sun relief in the recessed bay.
    for (let i = 0; i < 18; i++) {
      const a = (i * Math.PI) / 9;
      part(
        'leaf',
        'pale',
        centre + 1.26 * Math.cos(a),
        6.12 + 1.62 * Math.sin(a),
        face + s * 0.38,
        0.88,
        0.23,
        0.36,
        a
      );
    }
    part('hoop', 'gold', centre, 6.12, face + s * 0.52, 1.05, 1.05, 2.5);
    part('bead', 'stone', centre, 6.12, face + s * 0.52, 0.85, 0.85, 0.53);
    for (let i = 0; i < 12; i++) {
      const u = x - 7.37 + i * 1.34;
      part('scroll', 'warm', u, 34.13, face + s * 0.49, 0.6, 0.57, 0.91, 0.55, s > 0 ? 0 : Math.PI);
      part('bead', 'gold', u, 34.13, face + s * 0.69, 0.09, 0.1, 0.08);
    }
    for (let i = 0; i < 60; i++) {
      const u = x - 7.87 + i * 0.267;
      box('stone', u, 32.67, face + s * 0.52, 0.175, 0.35, 0.33);
      box('pale', u, 34.78, face + s * 0.54, 0.176, 0.33, 0.39);
      box('warm', u, 10.3, face + s * 0.58, 0.147, 0.25, 0.3);
    }
    for (let i = 0; i < 17; i++) {
      box('gold', x - 7.3 + 0.916 * i, 33.36, face + s * 0.55, 0.25, 0.33, 0.38);
      box('warm', x - 7.3 + 0.916 * i, 10.96, face + s * 0.05, 0.54, 0.5, 0.34, Math.PI / 4);
    }
  }
}

function clerestory(m: Masonry, s: number, z: number, plane = h.wall - 0.08) {
  const { box } = m;
  const x = s * plane;
  const { sill, spring: top, radius: r } = CLERESTORY;
  const galleryWindow = plane > 0 && plane < h.wall - 1;
  // Narrow lead cames expose more of the glass at a grazing angle.
  const leadDepth = galleryWindow ? 0.073 : 0.23;
  box('shadow', x, 22, z, 0.23, 13.6, 9.27);
  for (let i = -5; i <= 5; i++) {
    const shift = i * CLERESTORY.pane,
      y = top + Math.sqrt(r * r - shift * shift);
    box('window', x - s * 0.17, (y + sill) / 2, z + shift, 0.21, y - sill, 0.644);
    box('bronze', x - s * 0.32, (y + sill) / 2, z + shift + CLERESTORY.lead, leadDepth, y - sill, galleryWindow ? 0.049 : 0.079);
    if (i === -3 || i === 2) box('stone', x - s * 0.43, (y + sill) / 2, z + shift + CLERESTORY.lead, galleryWindow ? 0.36 : 0.62, y - sill, 0.32);
  }
  for (let i = 0; i < 25; i++) {
    const a = ((i + 0.5) * Math.PI) / 25;
    // A deep panelled archivolt is visible edge-on from the nave.
    const segment = (radius: number, back: number, w: number, h: number, d: number, f: 'warm' | 'pale' | 'dark') =>
      box(f, x - s * back, top + radius * Math.sin(a), z + radius * Math.cos(a), w, h, d, a, -Math.PI / 2);
    segment(4.39, 1.76, 0.71, 0.59, 2.24, 'warm');
    segment(4.03, 1.84, 0.16, 0.48, 1.73, 'pale');
    segment(3.95, 1.84, 0.07, 0.34, 1.49, 'dark');
    segment(3.91, 1.84, 0.05, 0.28, 1.32, 'warm');
    segment(4.46, 2.94, 1.29, 0.67, 0.28, 'pale');
    for (const [rad, w, b, f] of [
      [4.31, 0.82, 1.18, 'warm'],
      [4.04, 0.25, 1.32, 'pale'],
      [4.86, 0.26, 1.48, 'gold'],
    ] as const) {
      box(
        f,
        x - s * 0.35,
        top + rad * Math.sin(a),
        z + rad * Math.cos(a),
        w,
        (rad + w / 2) * 0.127,
        b,
        a,
        -Math.PI / 2
      );
    }
  }
  for (let i = 0; i < 16; i++) {
    const y = sill + i * CLERESTORY.course;
    const width = y < top ? 8.24 : 2 * Math.sqrt(Math.max(0, r * r - (y - top) ** 2));
    box('bronze', x - s * 0.31, y, z, galleryWindow ? 0.092 : 0.17, i === 10 ? 0.42 : 0.062, width);
  }
  for (const dir of [-1, 1]) {
    box('warm', x - s * 1.72, 21.95, z + dir * 4.44, 2.66, 11.7, 0.91);
    box('pale', x - s * 1.73, 27.61, z + dir * 4.44, 3.22, 0.45, 1.27);
    box('stone', x - s * 0.45, 21.95, z + dir * 4.53, 1.2, 11.7, 1.12);
    box('gold', x - s * 1.04, 21.95, z + dir * 4.08, 0.13, 11.7, 0.2);
    if (galleryWindow) {
      const at = z + dir * 4.44;
      for (let i = -3; i <= 3; i++) box('pale', x - 3.06, 19.88, at + i * 0.115, 0.075, 7.56, 0.066);
      m.part('hoop', 'warm', x - 3.065, 24.72, at, 0.31, 0.31, 0.61, 0, Math.PI / 2);
      box('pale', x - 3.06, 23.73, at, 0.12, 0.12, 0.91);
      box('stone', x - 2.91, 27.23, at, 0.56, 0.24, 1.19);
    }
  }
  box('pale', x - s * 0.44, sill - 0.25, z, 1.51, 0.51, 10);
  box('warm', x - s * 0.52, top, z, 1.59, 0.47, 10);
}

// Moulded ribs divide the soffit into seven deep transverse bays. The high windows
// share their piers, leaving the arched glass clear above the closer column screen.
function sideVault(m: Masonry, s: number) {
  const { box, part } = m;
  for (let i = 0; i < CLERESTORY.count; i++) {
    const z = CLERESTORY.first + i * CLERESTORY.pitch;
    // A deep east bay returns from the outer wall to the tall opening.
    const recess = s > 0 && i < 2;
    clerestory(m, s, z, recess ? CLERESTORY.recess : h.wall - 0.08);
    if (recess) {
      for (const sign of [-1, 1]) box('warm', 44.14, 24.5, z + sign * 4.47, 3.72, 20, 1.01);
      box('stone', 44.14, 33.39, z, 3.72, 2.74, 9.02);
    }
    for (let j = 0; j < 3; j++) {
      for (let k = 0; k < 3; k++) {
        const u = s * (33.15 + j * 4.86),
          v = z + (k - 1) * 3.88;
        box('stone', u, 34.78, v, 4.64, 0.31, 3.68);
        box('bronze', u, 34.61, v, 4.28, 0.13, 3.3);
        box('dark', u, 34.51, v, 4.07, 0.13, 3.1);
        for (const sign of [-1, 1]) {
          box('warm', u + sign * 1.77, 34.37, v, 0.19, 0.27, 2.85);
          box('pale', u + sign * 1.61, 34.41, v, 0.087, 0.14, 2.54);
          box('warm', u, 34.37, v + sign * 1.36, 3.56, 0.27, 0.16);
          box('pale', u, 34.41, v + sign * 1.22, 3.23, 0.14, 0.087);
        }
        for (let l = 0; l < 8; l++) {
          const a = (l * Math.PI) / 4;
          part('leaf', 'warm', u + 0.48 * Math.cos(a), 34.46, v + 0.48 * Math.sin(a), 0.48, 0.21, 0.24, 0, -a);
        }
        part('bead', 'gold', u, 34.32, v, 0.36, 0.29, 0.36);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    const z = -52 + i * 12;
    if (i === 0) {
      // At the first rib the rear order of the portal already provides
      // a shaft. Carry its abacus (32.22) up to the beam soffit (33.645).
      const bearing = s > 0 ? 40.54 : -44.34;
      const at = h.pierBack + 0.77;
      box('pale', bearing, 32.385, at, 2.96, 0.33, 2.52);
      box('warm', bearing, 33.015, at, 2.41, 0.93, 2.3);
      box('stone', bearing, 33.5625, at, 2.62, 0.165, 2.44);
    } else {
      column(m, s > 0 && i === 1 ? 41.1 : s * 44.66, 14.5, z, 0.88, 20.45, true);
    }
    box('stone', s * 38, 34.56, z, 16, 1.02, 1.2);
    box('pale', s * 38, 33.93, z, 16, 0.24, 1.43);
    box('warm', s * 38, 33.73, z, 16, 0.17, 1.16);
    for (let j = 0; j < 27; j++) box('gold', s * (30.42 + j * 0.56), 33.56, z, 0.29, 0.23, 0.7);
  }
  for (let i = 0; i < 87; i++) {
    const z = h.pierBack + i + 0.5;
    box('warm', s * 30.1, 34.06, z, 0.57, 1.12, 0.85);
    box('bronze', s * 29.81, 34.06, z, 0.11, 0.72, 0.63);
    part('leaf', 'gold', s * 29.72, 34.06, z, 0.18, 0.31, 0.19, 0.36);
    box('pale', s * 33.49, 13.27, z, 0.31, 0.36, 0.47);
    part('leaf', 'warm', s * 33.26, 14.14, z, 0.2, 0.25, 0.32, 0.49);
    box('bronze', s * 33.18, 14.44, z, 0.21, 0.088, 1.02);
    for (let tooth = 0; tooth < 4; tooth++) {
      box('stone', s * 33.23, 13.52, z - 0.375 + tooth * 0.25, 0.44, 0.22, 0.145);
    }
    for (const direction of [-1, 1]) {
      part(
        'leaf',
        'bronze',
        s * 33.27,
        14.14,
        z + direction * 0.28,
        0.16,
        0.12,
        0.24,
        -0.72 * direction,
        (-s * Math.PI) / 2
      );
    }
  }
}

// The raised loggia stands on the upper gallery slab. Its front is set
// behind the parapet. The shallow tympanum shields the middle of the bay.
function loggia(m: Masonry, s: number, z: number) {
  const { box, part } = m;
  const short = s > 0 && z < 0;
  // The low east arch springs just above the parapet to uncover the clerestory.
  const drop = short ? 4.68 : 0;
  const height = 8.46 - drop;
  const spring = 19.73 - drop;
  const face = s * 34.84;
  const yaw = -Math.PI / 2;
  for (const sign of [-1, 1]) {
    const jamb = z + sign * 3.84;
    box('warm', s * 36.48, 14.5 + height / 2, jamb, 4.5, height, 1.93);
    column(m, face, 14.5, jamb, short ? 0.49 : 0.74, height, true);
    box('pale', face, 22.98 - drop, jamb, 2.61, 0.23, 2.51);
    part('scroll', 'bronze', s * 33.81, 22.15 - drop, jamb, 0.73, 0.85, 0.87, 0.29, s * yaw);
    if (short) {
      box('stone', 33.87, 22.87 - drop, jamb, 0.98, 0.31, 1.76);
      part('scroll', 'warm', 33.61, 22.22 - drop, jamb, 0.66, 0.78, 0.93, -0.42, yaw);
      for (let i = -2; i <= 2; i++) {
        part('leaf', 'pale', 33.41, 22.42 - drop, jamb + i * 0.23, 0.21, 0.63, 0.175, i * 0.24, yaw);
      }
    }
  }
  for (let i = -18; i <= 18; i++) {
    const a = (Math.PI * (i + 18.5)) / 37;
    const u = Math.cos(a),
      v = Math.sin(a);
    const base = spring + Math.sqrt(Math.max(0, 2.78 ** 2 - (i * 0.157) ** 2));
    box('warm', s * 36.35, (base + 23.08 - drop) / 2, z + i * 0.157, 4.13, 23.12 - drop - base, 0.163);
    for (const [r, w, depth, x, f] of [
      [2.95, 0.63, 1.32, 34.68, 'warm'],
      [2.71, 0.15, 1.67, 34.62, 'pale'],
      [3.24, 0.13, 1.87, 34.61, 'bronze'],
    ] as const) {
      box(f, x * s, spring + r * v, z + r * u, w, 0.295, depth, a, yaw);
    }
    if (short) {
      // Lining turns into the reveals at both spring points.
      box('dark', 36.21, spring + 2.69 * v, z + 2.69 * u, 0.114, 0.232, 3.52, a, yaw);
      if (i % 2 === 0) {
        for (const depth of [35.17, 36.41, 37.65]) {
          box('warm', depth, spring + 2.62 * v, z + 2.62 * u, 0.053, 0.198, 0.92, a, yaw);
        }
      }
    }
    box('stone', face, 23.56 - drop + (0.98 - Math.abs(i) / 18) * 0.98, z + i * 0.289, 2.61, 2.04 - Math.abs(i) * 0.105, 0.3);
    box('pale', s * 33.33, 23.36 - drop, z + i * 0.306, 0.36, 0.31, 0.18);
  }
  for (const [y, h, w, f] of [
    [23.13 - drop, 0.28, 3, 'stone'],
    [23.48 - drop, 0.16, 3.26, 'warm'],
    [23.62 - drop, 0.13, 3.53, 'pale'],
  ] as const)
    box(f, face, y, z, w, h, 11.64);
  for (const sign of [-1, 1]) {
    for (const [y, h, w, f] of [
      [24.52 - drop, 0.46, 3, 'warm'],
      [24.79 - drop, 0.13, 3.36, 'bronze'],
      [24.97 - drop, 0.24, 3.71, 'pale'],
    ] as const)
      box(f, face, y, z + 2.93 * sign, 6.37, h, w, -0.349 * sign, yaw);
    part('scroll', 'pale', s * 33.43, 24.18 - drop, z + sign * 0.94, 0.76, 0.46, 0.92, -0.23 * sign, s * yaw);
  }
  if (short) {
    for (const side of [-1, 1]) {
      const jamb = z + side * 2.82;
      box('warm', 36.18, (14.5 + spring) / 2, jamb, 3.63, spring - 14.5, 0.36);
      box('pale', 36.18, 19.62 - drop, jamb, 3.87, 0.22, 0.59);
      box('bronze', 36.18, 19.39 - drop, jamb, 3.72, 0.14, 0.51);
      for (let i = 0; i < 17; i++) {
        box('warm', 33.19, 25.3 - drop - 0.12 * i, z + side * (0.24 + i * 0.33), 0.39, 0.21, 0.155, -0.349 * side, yaw);
      }
    }
  }
  part('hoop', 'gold', 33.4 * s, 24.41 - drop, z, 0.59, 0.59, 2.4, 0, s * yaw);
  part('bead', 'bronze', s * 33.43, 24.41 - drop, z, 0.26, 0.48, 0.48);
}

// The eastern gallery has a second, open arcade behind the balustrade.
// Each arch spans one pair of posts, with a level bed for the cornice.
function eastArcade(m: Masonry, z: number) {
  const { box, part, ring } = m;
  const spacing = 2.68;
  const x = 34.61;
  const spring = 16.81;
  const radius = 1.072;
  const soffit = 18.22;
  const span = 4 * spacing + 0.85;
  // The deep window return ends on the outside of the rear supports.
  box('stone', 37.84, 18.39, z, 8.03, 0.34, span);
  box('warm', x, 18.65, z, 1.35, 0.2, span + 0.1);
  box('pale', x, 18.84, z, 1.76, 0.18, span + 0.28);
  box('bronze', x, 18.96, z, 1.68, 0.065, span + 0.2);
  for (const side of [-1, 1]) {
    const at = z + side * 4.5;
    box('warm', 41.15, 16.36, at, 1.38, 3.72, 1.13);
    box('pale', 41.01, 18.08, at, 1.68, 0.28, 1.39);
  }
  for (let j = -2; j <= 2; j++) {
    const at = z + spacing * j;
    box('stone', x, 14.9, at, 0.85, 0.8, 0.79);
    part('drum', 'warm', x, 15.93, at, 0.207, 1.26, 0.207);
    ring('pale', x, 15.34, at, 0.292, 0.11);
    ring('gold', x, 16.5, at, 0.227, 0.077);
    ring('warm', x, 16.61, at, 0.29, 0.16);
    box('pale', x, 16.75, at, 0.937, 0.12, 0.666);
    box('warm', x, (spring + soffit) / 2, at, 0.76, soffit - spring, spacing - 2 * radius);
    if (j === 2) continue;
    const mid = at + spacing / 2;
    for (let i = 0; i < 15; i++) {
      const a = ((i + 0.5) * Math.PI) / 15;
      const u = Math.cos(a),
        v = Math.sin(a);
      const rise = spring + radius * v;
      // Voussoirs meet at the midpoint of each radial joint.
      box('warm', x, rise, mid + radius * u, 0.192, 0.244, 0.982, a, -Math.PI / 2);
      box('bronze', 34.102, rise, mid + radius * u, 0.059, 0.199, 0.042, a, -Math.PI / 2);
      const offset = ((i - 7) * 2 * radius) / 15;
      const top = spring + Math.sqrt(radius * radius - offset * offset);
      box('stone', x, (top + soffit) / 2, mid + offset, 0.731, soffit - top, (2 * radius) / 15);
    }
    box('pale', 34.48, 18.04, mid, 0.959, 0.372, 0.26);
    part('leaf', 'gold', 33.971, 18.04, mid, 0.123, 0.17, 0.16, 0.38, -Math.PI / 2);
    // Recessed panels run back from the arch to the bearing wall.
    box('shadow', 37.98, 18.192, mid, 5.62, 0.065, 2.43);
    for (const sign of [-1, 1]) box('bronze', 37.98, 18.154, mid + sign * 1.13, 5.62, 0.044, 0.071);
    for (let k = -3; k <= 3; k++) {
      box('stone', 33.952, 18.67, mid + 0.312 * k, 0.19, 0.16, 0.144);
    }
  }
}

// Shallow inlaid screens terminate the long sight lines between the columns.
// Leave clearance to the back of the pier even at the nearest walking limit.
function eastScreens(m: Masonry) {
  const { box, part } = m;
  const z = h.pierBack;
  for (const x of [38.3, 41.3, 44.3]) {
    box('shadow', x, 8.66, z + 0.096, 2.88, 7.54, 0.052);
    box('bronze', x, 8.63, z + 0.132, 2.75, 7.26, 0.046);
    box('lapis', x, 8.63, z + 0.161, 2.56, 7.1, 0.03);
    for (const side of [-1, 1]) {
      box('gold', x + side * 1.136, 8.59, z + 0.182, 0.041, 6.7, 0.026);
      for (let i = -2; i <= 2; i++) {
        const y = 8.59 + i * 1.3;
        box('bronze', x + side * 0.554, y, z + 0.184, 0.055, 1.74, 0.024, side * 0.76);
      }
    }
    for (const y of [6, 8.59, 11.18]) {
      part('hoop', 'gold', x, y, z + 0.182, 0.513, 0.513, 0.48);
      part('bead', 'bronze', x, y, z + 0.18, 0.36, 0.36, 0.022);
    }
  }
}

export function gallery(m: Masonry, s: number) {
  if (s > 0) eastScreens(m);
  const { box } = m;
  const w = h.wall - h.gallery,
    run = h.rear - h.pierBack,
    mid = (h.pierBack + h.rear) / 2;
  box('warm', s * (h.gallery + w / 2), h.rise / 2, mid, w, h.rise, run);
  box('stone', s * (h.wall + 1), 5, mid, 2, 62, run);
  box('warm', s * 38, 35.7, mid, 16.5, 1.6, run);
  sideVault(m, s);
  for (const z of [s > 0 ? -30.32 : -26.36, 6]) loggia(m, s, z);
  for (const z of h.sidePillars) {
    column(m, s * h.pillarX, h.rise, z, 0.53, 8.33, true);
    box('warm', s * h.pillarX, 13.17, z, 2.01, 0.24, 1.98);
    box('pale', s * h.pillarX, 13.05, z, 1.85, 0.1, 1.82);
  }
  for (const [y, thick, span, f] of [
    [0.27, 0.54, 0.9, 'stone'],
    [3.77, 0.44, 0.65, 'warm'],
    [4.57, 0.46, 0.71, 'pale'],
    [13.35, 0.51, 3.2, 'stone'],
    [13.74, 0.27, 3.58, 'gold'],
    [14.17, 0.66, 3.32, 'warm'],
    [14.56, 0.22, 3.8, 'pale'],
    [33.65, 0.57, 1.57, 'dark'],
    [34.18, 0.43, 1.96, 'pale'],
    [34.63, 0.56, 2.37, 'gold'],
  ] as const) {
    const u = y < 5 ? h.gallery + 0.31 : y > 30 ? 31 : 35;
    box(f, u * s, y, mid, span, thick, run);
  }
  box('dark', s * 40, 13.88, mid, 12, 1.24, run);
  for (let i = 0; i < 14; i++) {
    const z = -49.8 + i * 6;
    box('shadow', s * 45.97, 9.12, z, 0.23, 7.92, 5.16);
    box('bronze', s * 45.81, 9.12, z, 0.18, 7.55, 4.81);
    box('lapis', s * 45.69, 9.12, z, 0.12, 7.22, 4.51);
    for (const dz of [-1, 1]) {
      box('gold', s * 45.61, 9.12, z + dz * 1.83, 0.11, 6.92, 0.065);
      box('pale', s * 45.98, 9.12, z + dz * 2.67, 0.62, 8.5, 0.41);
    }
    for (let j = 0; j < 3; j++) {
      const height = 6.87 + j * 2.21;
      m.part('hoop', 'gold', s * 45.57, height, z, 0.92, 0.92, 1.56, 0, Math.PI / 2);
      box('bronze', s * 45.56, height, z, 1.32, 1.32, 0.11, Math.PI / 4, Math.PI / 2);
      m.part('bead', 'gold', s * 45.52, height, z, 0.11, 0.32, 0.32);
    }
    for (let k = 0; k < 4; k++) {
      const x = s * (35.75 + k * 2.77);
      box('bronze', x, 13.22, z, 2.56, 0.17, 5.76);
      box('warm', x, 13.1, z, 2.31, 0.12, 5.46);
      box('shadow', x, 13.02, z, 2.04, 0.06, 5.21);
      box('gold', x, 12.96, z, 0.18, 0.09, 0.18);
    }
  }
  rail(m, s * 33.66, 14.65, h.pierBack, s * 33.66, 14.65, h.rear);
  // Recessed arcade above the parapet. Each hood projects from the slab
  // and returns into a jamb at the edge of the tall window.
  for (const z of [-46, -10, 26]) {
    if (s > 0 && z === -46) {
      eastArcade(m, z);
      continue;
    }
    box('stone', s * 39.86, 16.94, z, 11.83, 0.32, 11.94);
    for (const dir of [-1, 1]) {
      box('warm', s * 44.9, 15.64, z + 4.52 * dir, 2.21, 2.28, 1.28);
      box('bronze', s * 44.9, 16.68, z + 4.52 * dir, 2.33, 0.2, 1.48);
    }
    box('warm', s * 34.08, 17.21, z, 1.15, 0.25, 12);
    box('pale', s * 34.08, 17.38, z, 1.39, 0.12, 12);
    for (let j = -2; j <= 2; j++) {
      const u = z + j * 2.86;
      const x = s * 34.27;
      box('pale', x, 14.78, u, 0.72, 0.56, 0.64);
      m.part('drum', 'stone', x, 15.79, u, 0.244, 1.55, 0.244);
      m.ring('bronze', x, 16.39, u, 0.286, 0.077);
      m.ring('warm', x, 16.53, u, 0.344, 0.23);
      box('pale', x, 16.7, u, 0.92, 0.16, 0.89);
      if (j < 2) box('bronze', s * 33.49, 17.21, u + 1.43, 0.15, 0.17, 1.11);
      m.part('leaf', 'gold', s * 33.54, 17.21, u, 0.11, 0.19, 0.26, 0.54, (-s * Math.PI) / 2);
    }
  }
  for (let i = 0; i < 29; i++) {
    const z = h.pierBack + 1.5 + i * 3;
    box('stone', s * 33, 2.19, z, 0.12, 2.82, 2.956);
    box('dark', s * 32.93, 2.18, z, 0.09, 2.49, 2.63);
    box('warm', s * 32.88, 2.18, z, 0.1, 2.36, 2.49);
    box('stone', s * 32.81, 2.18, z, 0.09, 2.06, 2.19);
    box('warm', s * 33, 1.95, z, 0.18, 0.064, 2.96);
    box('gold', s * 33.32, 14.16, z, 0.13, 0.4, 0.4, Math.PI / 4, Math.PI / 2);
    if (s > 0 && z < -22) {
      // Shells and inverted leaves catch the narrow strip of reflected light.
      box('dark', 33.265, 14.1, z, 0.105, 0.484, 1.13);
      m.part('hoop', 'bronze', 33.176, 14.1, z, 0.224, 0.224, 1.84, 0, Math.PI / 2);
      for (let leaf = -2; leaf <= 2; leaf++) {
        m.part('leaf', 'pale', 33.19, 14.04, z + 0.155 * leaf, 0.115, 0.236, 0.09, -0.48 * leaf, -Math.PI / 2);
      }
      box('gold', 33.144, 14.02, z, 0.095, 0.122, 0.122, Math.PI / 4, Math.PI / 2);
    }
    box('bronze', s * 31.22, 34.08, z, 0.42, 0.92, 0.76);
  }
  let start: number = h.pierBack;
  for (const centre of h.stairs) {
    const edge = centre - h.stairHalfWidth;
    rail(m, s * h.gallery, h.rise, start, s * h.gallery, h.rise, edge);
    const tread = (h.gallery - h.stairFoot) / h.steps;
    for (let i = 0; i < h.steps; i++) {
      const y = (h.rise * (i + 1)) / h.steps;
      const x = s * (h.stairFoot + (i + 0.5) * tread);
      box('stone', x, y / 2, centre, tread + 0.002, y, h.stairHalfWidth * 2);
      box('pale', x - s * tread * 0.43, y - 0.028, centre, 0.088, 0.055, h.stairHalfWidth * 2);
    }
    for (const dir of [-1, 1]) {
      const z = centre + dir * h.stairHalfWidth;
      rail(m, s * h.stairFoot, 0, z, s * h.gallery, h.rise, z);
      const slope = s * Math.atan2(h.rise, h.gallery - h.stairFoot);
      const span = Math.hypot(h.rise, h.gallery - h.stairFoot);
      box('warm', s * 28, 2.24, z, span, 0.26, 0.34, slope);
      box('pale', s * 28, 2.09, z, span, 0.063, 0.36, slope);
      // Rustication stays within the stringer, clear of the walkable stair width.
      for (let course = 0; course < 8; course++) {
        for (let i = course; i < 8; i++) {
          const x = s * (h.stairFoot + 1.92 + i * 1.05);
          box('warm', x, 0.26 + course * 0.49, z + dir * 0.04, 1.025, 0.47, 0.13);
          box('stone', x, 0.26 + course * 0.49, z + dir * 0.109, 0.92, 0.381, 0.052);
        }
      }
      lamp(m, s * h.gallery, h.rise + 1.16, z);
    }
    start = centre + h.stairHalfWidth;
  }
  rail(m, s * h.gallery, h.rise, start, s * h.gallery, h.rise, h.cross);
  for (const z of h.sideLamps) lamp(m, s * h.gallery, h.rise + 1.12, z);
}

// Keep the seven external arched openings on the same centres as their interior reveals.
// Rib courses turn up onto the roof where the gallery wall meets the barrel vault.
function exterior(m: Masonry, s: number) {
  const { box, part } = m;
  for (let i = 0; i < 7; i++) {
    const z = -46 + i * 12;
    clerestory(m, -s, z, -48.04);
    for (let k = -1; k <= 1; k++) {
      const at = z + k * 3.31;
      box('shadow', s * 48.04, 7.8, at, 0.16, 10.09, 3.16);
      box('bronze', s * 48.15, 7.8, at, 0.16, 9.68, 2.9);
      box('dark', s * 48.26, 7.8, at, 0.18, 9.2, 2.65);
      for (let j = 0; j < 3; j++) {
        box('warm', s * 48.39, 4.85 + 2.96 * j, at, 1.68, 1.68, 0.24, Math.PI / 4, Math.PI / 2);
        part('bead', 'gold', s * 48.5, 4.85 + 2.96 * j, at, 0.24, 0.48, 0.48);
      }
    }
  }
  for (let i = 0; i < 8; i++) {
    const z = -52 + i * 12;
    box('stone', s * 48.75, 4.9, z, 2.44, 62.2, 2.02);
    box('warm', s * 49.86, 6.2, z, 0.56, 57, 1.46);
    for (let j = 0; j < 6; j++)
      box('stone', s * (50.04 + 0.26 * j), 7 - j * 4.2, z, 0.78 + j * 0.51, 4.3, 1.74 + j * 0.18);
    for (const y of [1.2, 9.1, 14.8, 32.6, 35.9]) {
      box('pale', s * 49.26, y, z, 2.76, 0.48, 2.95);
      box('bronze', s * 49.26, y + 0.32, z, 2.48, 0.18, 2.71);
    }
    box('stone', s * 48.32, 36.5, z, 3.03, 1.36, 3.47);
    part('bead', 'bronze', s * 48.32, 37.74, z, 1.04, 1.68, 1.04);
    part('bead', 'gold', s * 48.32, 39.31, z, 0.32, 0.64, 0.32);
    for (let j = 0; j < 37; j++) {
      const a = ((j + 0.5) * Math.PI) / 74;
      for (const [r, width, depth, finish] of [
        [32.99, 0.66, 1.9, 'warm'],
        [33.4, 0.23, 1.71, 'pale'],
        [33.68, 0.4, 0.72, 'bronze'],
      ] as const) {
        box(finish, s * r * Math.cos(a), h.spring + r * Math.sin(a), z, width, 1.48, depth, s > 0 ? a : Math.PI - a);
      }
    }
  }
  for (const [y, thick, span, f] of [
    [1.2, 1.4, 2.08, 'stone'],
    [2.2, 0.65, 1.62, 'warm'],
    [13.68, 0.54, 1.89, 'bronze'],
    [14.19, 0.55, 2.57, 'pale'],
    [14.76, 0.61, 2.06, 'warm'],
    [33.85, 1.14, 2.57, 'warm'],
    [34.61, 0.4, 2.86, 'gold'],
    [35.1, 0.54, 3.71, 'stone'],
    [35.74, 0.8, 4.02, 'pale'],
  ] as const) {
    box(f, s * 48, y, -9, span, thick, 90);
  }
  for (let i = 0; i < 120; i++) box('stone', s * 49.37, 33.92, -53.5 + 0.74 * i, 0.6, 0.82, 0.52);
  rail(m, s * 47.3, 36.09, h.pierBack, s * 47.3, 36.09, h.rear);
}

function rear(m: Masonry) {
  const { box, part } = m;
  box('dark', 0, h.rise / 2, (h.cross + h.rear) / 2, 66, h.rise, h.rear - h.cross);
  for (let i = -11; i <= 11; i++) {
    box('stone', i * 2.84, 2.3, h.cross, 2.8, 4.58, 0.14);
    box('bronze', i * 2.84, 2.36, h.cross - 0.1, 1.65, 1.62, 0.12, Math.PI * 0.25);
  }
  box('pale', 0, 4.55, h.cross, 66, 0.5, 0.52);
  rail(m, -h.gallery, h.rise, h.cross, h.gallery, h.rise, h.cross);
  for (let i = -5; i <= 5; i++) lamp(m, 6 * i, h.rise + 1.14, h.cross);
  box('stone', 0, 5, h.rear + 1, 96, 62, 2);
  for (let i = -30; i <= 30; i++) {
    const height = Math.sqrt(Math.max(0, 31 * 31 - i * i));
    box('warm', i, h.spring + height / 2, h.rear + 1, 1.01, height, 2);
  }
  // Concentric calendar and inclined meridian above the closed bronze doors.
  for (const s of [-1, 1]) {
    box('bronze', s * 3.6, 11.25, 33.84, 7.14, 13, 0.3);
    for (let j = 0; j < 3; j++) {
      box('shadow', s * 3.6, 7.33 + 4 * j, 33.61, 5.72, 3.31, 0.22);
      box('gold', s * 3.6, 7.33 + 4 * j, 33.47, 4.94, 2.67, 0.11);
      box('bronze', s * 3.6, 7.33 + 4 * j, 33.4, 4.71, 2.44, 0.095);
    }
    for (const x of h.rearColumns) column(m, s * x, h.rise, 32.05, 1.02, 30.2, true);
  }
  box('pale', 0, 17.76, 33.18, 17, 0.84, 1.65);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = s * (12.69 + i * 7.1);
      box('dark', x, 18.27, 33.94, 5.94, 24, 0.25);
      box('warm', x, 18.27, 33.75, 5.58, 23.65, 0.24);
      box('bronze', x, 13.66, 33.56, 4.54, 13.84, 0.22);
      box('lapis', x, 13.66, 33.42, 4.25, 13.5, 0.11);
      for (let j = -2; j <= 2; j++) {
        box('gold', x + j * 0.77, 13.66, h.rearTrim + 0.08, 0.1, 10.74 - j * j, 0.16);
        part('bead', 'pale', x + j * 0.77, 19.14 - 0.5 * j * j, 33.25, 0.22, 0.42, 0.18);
      }
    }
    for (let j = 0; j < 32; j++) {
      const a = ((j + 0.5) * Math.PI) / 64;
      box('stone', s * 8.1 * Math.cos(a), 17.97 + 5.41 * Math.sin(a), 33, 0.85, 0.54, 1.13, s > 0 ? a : Math.PI - a);
      box('gold', s * 7.6 * Math.cos(a), 17.97 + 5.14 * Math.sin(a), 32.38, 0.27, 0.52, 0.16, s > 0 ? a : Math.PI - a);
    }
  }
  for (const y of [21.48, 33.84, 35.32]) box('pale', 0, y, 33.45, 92, 0.45, 1.11);
  part('round', 'lapis', 0, 39, 33.2, 19, 0.68, 19, 0, 0, Math.PI / 2);
  for (const radius of [5.4, 10.7, 15.2, 18.25]) part('hoop', 'gold', 0, 39, 32.71, radius, radius, 4.18);
  for (let i = 0; i < 96; i++) {
    const a = (i * Math.PI) / 48;
    box('gold', 16.35 * Math.cos(a), 39 + 16.35 * Math.sin(a), 32.65, i % 4 === 0 ? 2.21 : 0.85, 0.18, 0.36, a);
  }
  part('hoop', 'gold', 0, 39, 32.12, 13.64, 5.9, 5.88, -0.76);
  part('bead', 'gold', 0, 39, 32.21, 3.35, 3.35, 2.99);
  for (let j = 0; j < 8; j++) {
    const a = j * 2.399;
    part('bead', 'pale', 10.7 * Math.cos(a), 39 + 10.7 * Math.sin(a), 32.43, 0.66, 0.66, 0.66);
  }
}

function terrace(m: Masonry, s: number) {
  const { box, part } = m;
  const length = h.front - h.terrace,
    mid = (h.terrace + h.front) / 2;
  const x = (s * (h.inner + h.outer)) / 2;
  box('warm', x, -2, mid, h.outer - h.inner, 4, length);
  for (const offset of [h.inner, h.outer]) {
    rail(m, s * offset, 0, h.front, s * offset, 0, h.terrace);
    box('dark', s * offset, -1.12, mid, 0.53, 1.5, length);
    box('pale', s * offset, -0.23, mid, 0.59, 0.42, length);
  }
  for (const u of [19, 27]) {
    box('stone', s * u, -5.4, -67, 1, 3, 18);
    for (let i = 0; i < 7; i++) box('warm', s * u, -7.1 - i, -66 + i * 0.72, 1.2, 1.18, 11 - i * 1.52);
  }
  rail(m, s * h.inner, 0, h.terrace, s * h.outer, 0, h.terrace);
  for (const z of [-65, h.flightFront]) {
    const u = s * (h.flightWidth + 4);
    part('bead', 'gold', u, 4, z, 0.68, 3.15, 0.68);
    part('hoop', 'gold', u, 4, z, 1.83, 1.83, 2.5);
    part('bead', 'lamp', u, 4, z, 0.89, 0.89, 0.89);
    m.ring('bronze', u, 4, z, 0.084, 10);
  }
}

export function buildSiderealHall(scene: Scene, texture: Texture) {
  const m = masonry(scene, texture);
  // The mirror is a separate surface over the solid foundation.
  m.box('warm', 0, -16.11, (h.front + h.rear) / 2, h.wall * 2, 32, h.rear - h.front);
  vault(m, h.spring, h.arch, h.pierFace, h.rear);
  archivolt(m, h.spring, -55.1);
  for (const s of [-1, 1]) {
    portal(m, s);
    guardian(m, s);
    gallery(m, s);
    exterior(m, s);
    terrace(m, s);
    rail(m, s * h.outer, 0, h.front, s * h.arch, 0, h.front);
    m.box('dark', s * 38, -15, -60, 16, 30, 2);
  }
  rear(m);
  rail(m, -h.inner, 0, h.front, h.inner, 0, h.front);
  // A thin suspended instrument between the observer and the accretion disk.
  m.ring('dark', -17, 69, -360, 0.108, 22);
  for (const sign of [-1, 1]) {
    m.ring('lapis', -17 + sign * 0.51, 73, -360, 0.094, 13.9);
    m.box('bronze', -17 + sign * 1.56, 60, -360, 0.47, 4.46, 0.51, sign * 0.57);
    m.box('lapis', -17 + sign * 2.12, 61.36, -360, 1.71, 0.73, 1.03);
  }
  for (let i = 0; i < 4; i++) {
    m.ring('bronze', -17, 61 + i * 2.1, -360, 1.03 - i * 0.2, 1.58);
  }
  m.part('hoop', 'warm', -17, 62, -360, 2.67, 1.05, 3.8);
  return m.finish();
}
