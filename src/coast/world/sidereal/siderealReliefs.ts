import type { Finish, Masonry } from './siderealStone';

// Paired guardians on the inward faces of the two piers.
// Local u runs along each bay and depth is measured towards the centre of the nave.
export function guardian(m: Masonry, s: number) {
  const yaw = (-s * Math.PI) / 2;
  const z = -57;
  function shape(
    kind: Parameters<Masonry['part']>[0],
    f: Finish,
    u: number,
    y: number,
    relief: number,
    w: number,
    h: number,
    d: number,
    angle = 0
  ) {
    m.part(kind, f, s * (30 - relief), y, z + u * s, w, h, d, angle, yaw);
  }
  function boss(f: Finish, u: number, y: number, depth: number, w: number, h: number, d: number, a = 0) {
    shape('bead', f, u, y, depth, w, h, d, a);
  }
  shape('block', 'shadow', 0, 5.83, 0.13, 4.48, 6.18, 0.15);
  shape('block', 'dark', 0, 5.75, 0.209, 4.03, 5.79, 0.07);
  for (const side of [-1, 1]) {
    for (const [du, w, t, f] of [
      [2.12, 0.24, 0.37, 'stone'],
      [2.42, 0.18, 0.46, 'pale'],
      [2.64, 0.19, 0.31, 'warm'],
    ] as const) {
      shape('block', f, du * side, 4.77, t, w, 4.56, 0.34);
    }
    for (let j = 0; j < 6; j++) {
      shape('block', 'pale', 2.36 * side, 2.72 + 0.157 * j, 0.47, 0.71 - j * 0.053, 0.146, 0.68);
    }
  }
  for (let j = 0; j < 34; j++) {
    const a = ((j + 0.5) * Math.PI) / 34;
    for (const [r, t, w, f] of [
      [2.12, 0.37, 0.24, 'stone'],
      [2.42, 0.46, 0.18, 'pale'],
      [2.64, 0.31, 0.19, 'warm'],
    ] as const) {
      shape('block', f, r * Math.cos(a), 7.05 + r * Math.sin(a), t, w, 0.266, 0.34, a);
    }
    shape('leaf', 'gold', 2.28 * Math.cos(a), 7.05 + 2.28 * Math.sin(a), 0.59, 0.086, 0.062, 0.065, a);
  }

  // Curled body, ruff, folded wings, talons and the arcing neck of a celestial bird.
  boss('warm', 0, 4.77, 0.51, 1.48, 1.14, 0.49, -0.36);
  boss('pale', -0.34, 5.22, 0.72, 0.83, 1.34, 0.46, -0.56);
  boss('stone', -0.97, 6.25, 0.79, 0.46, 1.05, 0.37, 0.31);
  boss('pale', -1.05, 7.07, 0.82, 0.53, 0.38, 0.4, 0.18);
  boss('shadow', -1.23, 7.12, 1.167, 0.105, 0.094, 0.074);
  boss('gold', -1.23, 7.14, 1.23, 0.046, 0.048, 0.02);
  boss('warm', -1.56, 6.99, 0.85, 0.43, 0.15, 0.185, 0.24);
  for (let i = 0; i < 7; i++) {
    const t = i / 6;
    shape('feather', 'pale', -0.95 + t * 0.18, 7.22, 0.79, 0.108, 0.53 + 0.55 * t, 0.24, -0.78 - 0.48 * t);
    shape(
      'acanthus',
      i % 2 ? 'pale' : 'stone',
      -0.71 + t * 0.31,
      6.56 - 0.65 * t,
      1.02,
      0.14,
      0.78,
      0.15,
      Math.PI - 0.45 - t * 0.48
    );
  }
  for (let layer = 0; layer < 3; layer++) {
    for (let i = 0; i < 10; i++) {
      const t = i / 9;
      shape(
        'feather',
        layer === 1 ? 'stone' : 'pale',
        0.12 + 0.27 * layer,
        5.38 - 0.32 * layer,
        0.64 + layer * 0.14 + i * 0.014,
        0.199 + 0.06 * t,
        3.16 - 1.16 * t - 0.57 * layer,
        0.28,
        -0.16 - 1.08 * t
      );
    }
  }
  for (let i = 0; i < 12; i++) {
    const t = i / 11;
    shape(
      'feather',
      i % 2 ? 'stone' : 'pale',
      0.18,
      4.84,
      0.67 + 0.04 * i,
      0.183,
      2.16 - t * 0.54,
      0.19,
      2.19 + t * 1.72
    );
  }
  // Shingled breast feathers follow the convex body. Each root remains
  // inside the stone breast, while the tips overlap the row beneath.
  for (let row = 0; row < 7; row++) {
    const v = 0.65 - row * 0.19;
    for (let j = -3; j <= 3; j++) {
      const u = (j + 0.5 * (row % 2)) * 0.204;
      const relief = 0.72 + 0.46 * Math.sqrt(Math.max(0, 1 - v * v - u * u));
      shape(
        'feather',
        (j + row) % 3 ? 'stone' : 'pale',
        -0.34 + u + v * 0.67,
        5.39 + v * 1.08 - u * 0.32,
        relief,
        0.137,
        0.52 - 0.084 * v,
        0.228,
        2.83 + 0.52 * u
      );
    }
  }
  for (let j = 0; j < 8; j++) {
    shape('feather', 'warm', -1.33 + j * 0.075, 7.1, 1.08, 0.065, 0.51, 0.17, -1.18 + j * 0.23);
  }
  for (const u of [-0.72, 0.63]) {
    boss('stone', u, 3.83, 0.94, 0.21, 0.74, 0.23, -0.26);
    for (let i = 0; i < 3; i++) boss('pale', u - 0.21 + i * 0.14, 3.28, 1.06, 0.086, 0.088, 0.27);
  }
  for (const side of [-1, 1]) {
    shape('scroll', 'pale', side * 1.55, 3.42, 0.73, 0.63, 0.57, 0.82, -0.33 * side);
    shape('scroll', 'stone', side * 1.89, 11.53, 0.61, 1.04, 0.81, 1.26, side * 0.87);
  }
  for (let i = 0; i < 22; i++) {
    const a = (i * Math.PI) / 11;
    shape('acanthus', 'pale', 0.36 * Math.cos(a), 11.54 + 0.24 * Math.sin(a), 0.67, 0.186, 1.1, 0.32, a - Math.PI / 2);
  }
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 6; i++) {
      const t = i / 5;
      shape(
        'acanthus',
        'stone',
        sign * (0.26 + t * 0.81),
        11.24 + 0.63 * t,
        0.83,
        0.26,
        1.35 - 0.51 * t,
        0.53,
        sign * (1.9 + t * 0.81)
      );
      shape('scroll', 'warm', sign * 2.48, 8.64 + t * 0.78, 0.62, 0.22, 0.29, 0.36, sign * 0.81);
    }
  }
  boss('warm', 0, 11.5, 0.855, 0.65, 0.65, 0.43);
  shape('hoop', 'bronze', 0, 11.5, 1.21, 0.57, 0.57, 1.8);
  for (let i = 0; i < 15; i++) {
    const a = (Math.PI * 2 * i) / 15;
    shape('leaf', 'pale', 0.27 * Math.sin(a), 11.5 + 0.27 * Math.cos(a), 1.25, 0.09, 0.28, 0.14, -a);
  }
  shape('block', 'pale', 0, 3.04, 0.73, 3.86, 0.26, 1.36);
  shape('block', 'warm', 0, 2.81, 0.61, 3.23, 0.23, 1.17);
}

// The coffers above the opening have a raised flower and two bands of dentils.
export function archivolt(m: Masonry, spring: number, z: number) {
  for (let i = 0; i < 112; i++) {
    const a = ((i + 0.5) * Math.PI) / 112,
      x = Math.cos(a),
      y = Math.sin(a);
    for (const offset of [-1, 1]) {
      m.box('pale', 29.28 * x, spring + 29.28 * y, z + offset * 0.96, 0.26, 0.58, 0.31, a);
      m.box('bronze', 29.4 * x, spring + 29.4 * y, z + offset * 0.62, 0.23, 0.82, 0.115, a);
    }
    m.box('warm', 29.36 * x, spring + 29.36 * y, z, 0.22, 0.75, 0.98, a);
    if (i % 2 === 0) {
      for (let n = 0; n < 7; n++) {
        const b = (n * Math.PI * 2) / 7;
        const u = 0.25 * Math.cos(b);
        m.part(
          'leaf',
          'gold',
          29.19 * x - y * u,
          spring + 29.19 * y + x * u,
          z + 0.27 * Math.sin(b),
          0.116,
          0.132,
          0.15,
          a
        );
      }
      m.part('bead', 'pale', 29.14 * x, spring + 29.14 * y, z, 0.16, 0.13, 0.15, a);
    }
  }
}
