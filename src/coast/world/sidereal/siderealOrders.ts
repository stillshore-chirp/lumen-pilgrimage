import type { Finish, Masonry } from './siderealStone';

export function column(m: Masonry, x: number, bottom: number, z: number, r: number, height: number, fluted: boolean) {
  const { box, ring, part } = m;
  const cap = bottom + height,
    length = height - 2.7 * r;
  box('stone', x, bottom + 0.15 * r, z, 2.42 * r, 0.3 * r, 2.42 * r);
  ring('warm', x, bottom + 0.39 * r, z, 1.21 * r, 0.2 * r);
  ring('pale', x, bottom + 0.55 * r, z, 1.12 * r, 0.15 * r);
  ring('bronze', x, bottom + 0.66 * r, z, 1.04 * r, 0.09 * r);
  part(fluted ? 'fluted' : 'drum', 'stone', x, bottom + 0.7 * r + length / 2, z, r, length, r);
  if (fluted) {
    for (let i = 1; i < 11; i++)
      ring(
        'warm',
        x,
        bottom + 0.7 * r + (length * i) / 11,
        z,
        r * (1.003 - (0.08 * i) / 11 + 0.012 * Math.sin((Math.PI * i) / 11)),
        0.024
      );
    ring('gold', x, bottom + 0.7 * r + length * 0.36, z, 1.016 * r, 0.074 * r);
    ring('pale', x, bottom + 0.8 * r + length * 0.36, z, 1.04 * r, 0.13 * r);
  }
  ring('bronze', x, cap - 1.99 * r, z, r, 0.16 * r);
  ring('gold', x, cap - 1.84 * r, z, 1.04 * r, 0.14 * r);
  ring('warm', x, cap - 1.02 * r, z, 0.98 * r, 1.61 * r);
  // Two staggered tiers of bent leaves, with folded tips and volutes under the abacus.
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    for (const row of [0, 1]) {
      const phi = a + (row * Math.PI) / 12,
        dx = Math.sin(phi),
        dz = Math.cos(phi);
      part(
        'acanthus',
        row ? 'gold' : 'warm',
        x + 0.928 * r * dx,
        cap - (1.87 - 0.53 * row) * r,
        z + 0.928 * r * dz,
        r * 0.345,
        1.22 * r,
        r * 0.54,
        0,
        phi,
        0.073
      );
      part(
        'leaf',
        'gold',
        x + 1.087 * r * dx,
        cap - (1.42 - 0.5 * row) * r,
        z + 1.087 * r * dz,
        r * 0.054,
        r * 0.43,
        r * 0.1,
        0,
        phi,
        0.34
      );
    }
    if (fluted) {
      // Smaller curled leaves erupt between the two main tiers.
      const angle = a + Math.PI / 12;
      const u = Math.sin(angle),
        v = Math.cos(angle);
      part('acanthus', 'bronze', x + r * u, cap - 1.65 * r, z + r * v, 0.21 * r, 1.49 * r, 0.82 * r, 0.18, angle, 0.25);
      part(
        'leaf',
        'pale',
        x + 1.31 * r * u,
        cap - 0.67 * r,
        z + 1.31 * r * v,
        0.059 * r,
        0.49 * r,
        0.075 * r,
        0.27,
        angle,
        0.48
      );
    }
    if (i % 3 === 0) {
      const phi = a + Math.PI / 4;
      part(
        'scroll',
        'gold',
        x + 1.57 * r * Math.sin(phi),
        cap - 0.56 * r,
        z + 1.57 * r * Math.cos(phi),
        0.43 * r,
        0.43 * r,
        0.88 * r,
        0.26,
        phi
      );
    }
  }
  for (const side of [-1, 1]) {
    for (const facing of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      const theta = facing + side * 0.49;
      part(
        'scroll',
        'gold',
        x + 1.36 * r * Math.sin(theta),
        cap - 0.58 * r,
        z + 1.36 * r * Math.cos(theta),
        0.415 * r,
        0.38 * r,
        0.73 * r,
        0.75 * side,
        facing
      );
    }
  }
  if (fluted) {
    for (const [delta, radius, h] of [
      [2.16, 1.01, 0.057],
      [2.09, 1.07, 0.062],
      [1.79, 1.1, 0.066],
    ]) {
      ring('pale', x, cap - delta * r, z, radius * r, h * r);
    }
  }
  ring('bronze', x, cap - 0.29 * r, z, 1.41 * r, 0.19 * r);
  box('pale', x, cap - 0.115 * r, z, 2.97 * r, 0.23 * r, 2.97 * r);
}

export function lamp(m: Masonry, x: number, y: number, z: number) {
  const { ring, part } = m;
  ring('bronze', x, y + 0.08, z, 0.22, 0.16);
  ring('gold', x, y + 0.44, z, 0.067, 0.73);
  ring('bronze', x, y + 0.73, z, 0.15, 0.12);
  for (let i = 0; i < 4; i++) {
    const a = i * Math.PI * 0.5;
    const u = x + 0.31 * Math.sin(a),
      v = z + 0.31 * Math.cos(a);
    part('round', 'gold', (x + u) / 2, y + 0.86, (z + v) / 2, 0.035, 0.4, 0.035, 0, a, 1.03);
    ring('bronze', u, y + 0.97, v, 0.132, 0.081);
    part('bead', 'lamp', u, y + 1.115, v, 0.106, 0.152, 0.106);
    ring('gold', u, y + 1.27, v, 0.044, 0.055);
  }
  ring('bronze', x, y + 1.08, z, 0.056, 0.7);
  part('bead', 'lamp', x, y + 1.52, z, 0.134, 0.197, 0.134);
  ring('gold', x, y + 1.73, z, 0.064, 0.11);
}

// Supports both horizontal and raking stone balustrades. End coordinates are on the tread line.
export function rail(m: Masonry, x: number, y: number, z: number, x2: number, y2: number, z2: number) {
  const dx = x2 - x,
    dy = y2 - y,
    dz = z2 - z,
    len = Math.hypot(dx, dz);
  const yaw = -Math.atan2(dz, dx),
    tilt = Math.atan2(dy, len);
  const count = Math.max(1, Math.round(len / 0.48));
  for (const [offset, h, w, f] of [
    [0.092, 0.184, 0.34, 'warm'],
    [0.961, 0.125, 0.32, 'stone'],
    [1.063, 0.104, 0.4, 'pale'],
    [1.124, 0.024, 0.31, 'bronze'],
  ] as const) {
    m.box(f, (x + x2) / 2, (y + y2) / 2 + offset, (z + z2) / 2, Math.hypot(len, dy) + 0.045, h, w, tilt, yaw);
  }
  for (let i = 0; i <= count; i++) {
    const t = i / count,
      u = x + t * dx,
      v = z + t * dz,
      foot = y + t * dy;
    if (i % 10 === 0 || i === count) {
      m.box('stone', u, foot + 0.54, v, 0.4, 1.08, 0.4);
      m.box('pale', u, foot + 1.11, v, 0.47, 0.11, 0.47);
    } else {
      m.part('spindle', 'stone', u, foot + 0.16, v, 0.132, 0.76, 0.132);
    }
  }
}

export function vault(m: Masonry, spring: number, radius: number, face: number, rear: number) {
  const { box, part } = m;
  const run = rear - face;
  const length = Math.PI / 80;
  for (let i = 0; i < 80; i++) {
    const a = (i + 0.5) * length;
    box(
      'dark',
      (radius + 1.4) * Math.cos(a),
      spring + (radius + 1.4) * Math.sin(a),
      (face + rear) / 2,
      2.8,
      (radius + 3) * length + 0.05,
      run,
      a
    );
  }
  // Travertine courses run across the vault, recessed fields sit between them.
  const bays = 10,
    span = run / bays;
  for (let i = 0; i < 32; i++) {
    const a = ((i + 0.5) * Math.PI) / 32;
    const course = (f: Finish, r: number, z: number, w: number, d: number, depth: number) =>
      box(f, r * Math.cos(a), spring + r * Math.sin(a), z, depth, w, d, a);
    for (let j = 0; j <= bays; j++) {
      const z = face + j * span;
      course('stone', 29.94, z, 3.02, 0.94, 0.65);
      for (const sign of [-1, 1]) {
        course('pale', 29.64, z + sign * 0.36, 2.96, 0.13, 0.145);
        course('gold', 29.57, z + sign * 0.25, 2.96, 0.045, 0.054);
      }
      if (j === bays) break;
      for (let k = 0; k < 3; k++) {
        const p = z + (span * (k + 0.5)) / 3;
        course('warm', 30.015, p, 2.82, 2.98, 0.4);
        course('pale', 29.82, p, 2.52, 2.69, 0.18);
        course('bronze', 29.746, p, 2.29, 2.45, 0.08);
        course('dark', 29.702, p, 2.16, 2.3, 0.031);
        course('warm', 29.675, p, 1.91, 2.05, 0.058);
        // Recess the boss, and carve the rosette into the bays by the opening.
        course('dark', 29.612, p, 1.26, 1.34, 0.094);
        course('bronze', 29.559, p, 1.04, 1.13, 0.047);
        part('bead', 'warm', 29.51 * Math.cos(a), spring + 29.51 * Math.sin(a), p, 0.102, 0.16, 0.16, a);
        if (j === 0 || j === bays - 1) {
          for (let petal = 0; petal < 8; petal++) {
            const theta = (petal * Math.PI) / 4;
            const offset = 0.276 * Math.cos(theta);
            part(
              'leaf',
              'gold',
              29.47 * Math.cos(a) - offset * Math.sin(a),
              spring + 29.47 * Math.sin(a) + offset * Math.cos(a),
              p + 0.276 * Math.sin(theta),
              0.099,
              0.117,
              0.126,
              a
            );
          }
        }
      }
    }
  }
  for (const z of [face - 0.1, face + 6.8, rear - 0.23]) {
    for (let i = 0; i < 72; i++) {
      const a = ((i + 0.5) * Math.PI) / 72;
      for (const [r, w, d, f] of [
        [33.15, 1.6, 1.8, 'warm'],
        [32.22, 0.36, 2.1, 'pale'],
        [31.9, 0.24, 1.96, 'gold'],
        [30.9, 1.8, 1.65, 'stone'],
        [29.96, 0.34, 2.0, 'pale'],
        [29.72, 0.15, 1.69, 'bronze'],
      ] as const) {
        box(f, r * Math.cos(a), spring + r * Math.sin(a), z, w, ((r + w / 2) * Math.PI) / 72 + 0.012, d, a);
      }
      for (const s of [-1, 1]) {
        box('warm', 30.94 * Math.cos(a), spring + 30.94 * Math.sin(a), z + s * 0.854, 1.14, 1.07, 0.12, a);
        box('bronze', 30.94 * Math.cos(a), spring + 30.94 * Math.sin(a), z + s * 0.942, 0.82, 0.77, 0.13, a);
        part('bead', 'gold', 30.94 * Math.cos(a), spring + 30.94 * Math.sin(a), z + s * 1.04, 0.25, 0.26, 0.18, a);
      }
    }
  }
}
