import { Frame, type Fabric, type Point, Skin, pi, ebony, red, brass, wood, slate } from './fabric';
import { TOWN as t, GALLERY, COURTS, gatePillars, street } from './kasumiLayout';
import { escarpment } from './escarpment';
import { lowerValley } from './lowerValley';
import { distantHouse, lantern, roof } from './carpentry';

function gateway(f: Frame) {
  const { x, s, top, half } = t.gate;
  const h = street(s),
    aged = 0x713929;
  for (const X of gatePillars) {
    const dir = Math.sign(x - X);
    f.post(X, h + 0.41, s, 1.89, 0.82, 0x67645c, Skin.Stone);
    f.shape('taper', X, h + 1.06, s, 1.75, 0.56, 1.75, 0x999387, Skin.Stone);
    f.beam([X, h + 1.27, s], [X + dir * 1.1, h + top - 2, s], 1.29, 1.29, aged, Skin.Wood, 'spindle');
    for (const level of [1.38, 1.61, 5, top - 4, top - 3.5]) {
      f.post(
        X + (dir * 1.1 * (level - 1)) / (top - 3),
        h + level,
        s,
        1.36,
        0.24,
        level === 5 ? brass : ebony,
        Skin.Brass,
      );
    }
    // Paired gilded fittings light the posts on both approaches.
    for (const side of [-1, 1]) {
      const lamp = f.at(X + dir * 0.17, h + 5, s + side * 1.74);
      lamp.box(0, 0, -side * 0.32, 0.158, 0.14, 0.93, brass, Skin.Brass);
      lamp.post(0, -0.175, 0, 0.04, 0.34, ebony);
      lantern(lamp.at(0, -0.674, 0), 0.226);
      lamp.shape('taper', 0, -0.313, 0, 0.39, 0.116, 0.39, ebony, Skin.Brass);
    }
    f.box(X + dir, h + top - 3.33, s, 3.33, 0.72, 3.11, 0x472920);
    f.box(X + dir, h + top - 2.91, s, 3.57, 0.21, 3.34, brass, Skin.Brass);
    f.box(X - dir * 0.62, h + 18.92, s, 1.9, 0.59, 1.82, 0x8f4d2b);
  }
  f.box(x, h + 18, s, 35, 2.08, 1.63, aged);
  f.box(x, h + 18.94, s, 35.2, 0.16, 1.78, 0xb56b39);
  f.box(x, h + 22.74, s, 2.01, 8.82, 1.74, aged);
  const badge = f.at(x, h + 22, s - 1.04);
  badge.box(0, 0, 0, 4.35, 6.13, 0.38, brass, Skin.Brass);
  badge.box(0, 0, -0.21, 3.86, 5.62, 0.24, 0x203132);
  for (let i = 0; i < 24; i++) {
    const a = (i * pi) / 12,
      b = a + pi / 12;
    badge.beam(
      [1.27 * Math.cos(a), 1.27 * Math.sin(a), -0.4],
      [1.27 * Math.cos(b), 1.27 * Math.sin(b), -0.4],
      0.138,
      0.13,
      brass,
      Skin.Brass,
    );
  }
  for (const e of [-1, 1]) badge.box(0, e * 1.95, -0.4, 2.3, 0.136, 0.17, brass, Skin.Brass);
  for (const e of [-1, 1]) {
    for (let k = 0; k < 9; k++) {
      const a = (k * pi * 2) / 9;
      const inset = badge.at(Math.sin(a) * 0.75 + e * 0.137, Math.cos(a) * 0.75, -0.425);
      inset.shape('rock', 0, 0, 0, 0.136, 0.174, 0.068, 0xbe8a38, Skin.Brass, 0.91, a);
    }
    for (let i = -2; i <= 2; i++) badge.post(1.79 * e, i, -0.36, 0.078, 0.33, brass, Skin.Brass);
    for (const y of [1.93, 2.31, 11.52, 15.77]) {
      f.post(x + e * (half - 0.043 * (y - 1)), h + y, s, 1.326, 0.165, 0x824625, Skin.Brass);
    }
  }
  const sag = (u: number) => top - 1.65 + 2.75 * Math.abs(u) ** 3;
  for (let j = 0; j < 44; j++) {
    const a = j / 22 - 1,
      b = (j + 1) / 22 - 1;
    for (const [level, height, w, d, c] of [
      [-1.29, 1.37, 20.6, 3.15, aged],
      [-0.44, 0.31, 21.26, 3.4, brass],
      [0.57, 1.98, 22.44, 3.86, 0x2b3433],
      [1.51, 0.29, 22.75, 4.25, slate],
      [1.69, 0.085, 22.78, 4.31, brass],
    ]) {
      f.beam([x + w * a, h + sag(a) + level, s], [x + w * b, h + sag(b) + level, s], height, d, c);
    }
  }
  // Braided strands, tassels and folded paper share the centreline of the rope.
  const rope = (u: number, angle: number): Point => [
    x + (half - 0.4) * u,
    h + 12.2 + 5.4 * u * u + 0.36 * Math.sin(angle),
    s - 0.51 + 0.36 * Math.cos(angle),
  ];
  for (let j = 0; j < 128; j++) {
    for (let k = 0; k < 3; k++) {
      const a = j * 0.49 + (k * pi * 2) / 3;
      f.beam(rope(j / 64 - 1, a), rope((j + 1) / 64 - 1, a + 0.49), 0.355, 0.355, 0xaa7842, Skin.Wood, 'spindle');
    }
    if (j % 16 === 0 && j > 0) {
      const u = j / 64 - 1;
      const [a, b] = rope(u, 0);
      const z = s - 0.51;
      f.post(a, b - 0.43, z, 0.178, 1.08, 0x925b34);
      for (let n = 0; n < 11; n++) {
        const r = (n * pi * 2) / 11;
        f.beam(
          [a + 0.15 * Math.cos(r), b - 0.46, z + 0.15 * Math.sin(r)],
          [a + 0.52 * Math.cos(r), b - 3.18 + 0.17 * Math.cos(4 * r), z + 0.52 * Math.sin(r)],
          0.048,
          0.051,
          0xb58a51,
          Skin.Wood,
          'branch',
        );
      }
      f.shape('taper', a, b - 1.93, z, 0.36, 2.51, 0.36, 0xb48548);
      const [px, py] = rope(u + 1.04 / (half - 0.4), 0);
      f.box(px, py - 0.29, z, 0.296, 0.98, 0.086, 0xffebc9, Skin.Cloth);
      for (let i = 0; i < 4; i++)
        f.box(px + (i % 2) * 0.21, py - 0.91 - 0.405 * i, z, 0.57, 0.48, 0.049, 0xf4e0ba, Skin.Cloth);
    }
  }
}

function stoneRing(f: Frame) {
  const { x, y, s, r } = t.ring,
    rand = f.fabric.random;
  const unit = f.at(x, y, s);
  const N = 88;
  for (let i = 0; i < N; i++) {
    const gap = 0.0015,
      a = (i * 2 * pi) / N + gap,
      b = ((i + 1) * 2 * pi) / N - gap;
    const flank = -14 - rand() * 2.1,
      col = rand() > 0.5 ? 0x736044 : 0x62513a;
    const inner = r * 0.598 + rand() * 1.4 + 3.7 * Math.max(0, Math.sin(a)),
      outer = r + rand() * 2 + 1.19 * Math.cos(7 * a);
    const p = (q: number, R: number, d: number): Point => [Math.cos(q) * R, Math.sin(q) * R, d];
    for (const angle of [a, b]) {
      unit.face(
        p(angle, inner, flank),
        p(angle, outer, flank),
        p(angle, outer, 16),
        p(angle, inner, 16),
        col,
        Skin.Rock,
        0.76,
      );
    }
    for (const R of [inner, outer])
      unit.face(p(a, R, flank), p(b, R, flank), p(b, R, 16), p(a, R, 16), col, Skin.Rock, 0.8);
    for (const z of [flank, 16])
      unit.face(p(a, inner, z), p(b, inner, z), p(b, outer, z), p(a, outer, z), col, Skin.Rock, 1.22);
    for (const R of [inner + 1, inner + 5, inner + 7, outer - 4, outer - 0.45]) {
      unit.beam(p(a, R, flank), p(b, R, flank), 1.52, 2.39, 0x95856f, Skin.Rock);
    }
    if (i % 2 === 0) {
      const mid = (a + b) / 2;
      unit.beam(p(mid, inner + 8, flank - 1), p(mid, outer - 6, flank - 1), 1.18, 2.32, 0x5d503c, Skin.Rock);
      for (const R of [inner + 2, outer - 4]) {
        unit.beam(p(a, R, flank - 1.2), p(b, R, flank - 1.2), 2.64, 1.27, 0x6d6353, Skin.Rock);
      }
    }
    // Radial stone voussoirs with broken reliefs and weathered spandrels.
    for (let j = 0; j < 3; j++) {
      const angle = (a + b) * 0.5,
        r0 = inner + 3 + j * 5.68;
      const scale = 0.68 + 0.21 * Math.sin(i * 17.12 + j * 4.63);
      if (r0 + 2.7 < outer - 1) {
        unit.face(
          p(a, r0, flank - 1.1),
          p(b, r0, flank - 1.1),
          p(b, r0 + 4.92, flank - 1.1),
          p(a, r0 + 4.92, flank - 1.1),
          j === 1 ? 0x827562 : 0x716559,
          Skin.Rock,
          scale + 0.41,
        );
        unit.beam(
          p(angle, r0, flank - 0.27),
          p(angle, r0 + 4.64, flank - 1.19),
          0.46,
          0.71,
          0x524c44,
          Skin.Rock,
          'block',
          scale,
        );
        if (Math.cos(41 * i + j) < -0.35)
          unit.shape(
            'rock',
            Math.cos(a) * r0,
            Math.sin(a) * r0,
            flank - 1.14,
            1.37,
            2.61,
            2.23,
            0x374336,
            Skin.Leaf,
            0.71,
            a,
          );
      }
    }
    if (i % 5 === 0) {
      unit.beam(
        p((a + b) / 2, inner - 1, flank),
        p((a + b) / 2, outer + 2, flank),
        3.1,
        4.33,
        0x73644e,
        Skin.Rock,
      );
    }
  }
}

function mountains(city: Fabric) {
  const rand = city.random;
  const f = city.parcel('Terraced basalt and the summit');
  escarpment(f);
  // The caldera rises behind the sanctuary and masks the foot of the great ring.
  for (let i = -19; i <= 19; i++) {
    const x = i * 8.4 - 38,
      s = 338 + Math.abs(i) * 1.77 + rand() * 13;
    const h = 42 + 70 * Math.exp(-i * i * 0.008) + rand() * 5;
    f.box(x, h * 0.46, s + 35, 10, h * 1.1, 83, 0x776c5b, Skin.Rock);
    for (let j = 0; j < 4; j++) {
      const top = h - 1 - rand() * 9,
        wide = 3 + rand() * 4.7,
        X = x + (j - 1.5) * 2.7;
      const S = s - 5 - rand() * 6;
      const col = rand() > 0.5 ? 0x6b655c : 0x837765;
      f.post(X, top * 0.37, S, wide, top * 1.29, col, Skin.Rock);
      for (let k = 1; k <= 5; k++) {
        f.post(
          X,
          (top * k) / 5 - 2.2,
          S,
          wide * (1.02 + rand() * 0.19),
          2 + rand() * 4,
          col,
          Skin.Rock,
          0.82 + rand() * 0.34,
        );
      }
      f.shape('rock', X, top, S, wide * 1.27, rand() * 5, wide, 0x4a5141, Skin.Rock);
    }
    for (let k = 0; k < 4; k++) {
      const y = h * (0.26 + 0.19 * k),
        shelf = s - 12 + 2 * Math.sin(k * 8 + i);
      const scale = 3 + 2 * Math.cos(k * 2 + i);
      f.shape(
        'rock',
        x + Math.sin(i + k) * 2,
        y,
        shelf,
        5 + scale,
        scale * 1.47,
        4.42,
        0x574f45,
        Skin.Rock,
        0.67 + 0.28 * k,
        i + k,
      );
    }
    // Warm pockets of light cut into the face of the escarpment.
    if (i % 3 === 1 || i % 5 === -1) {
      const ledge = f.at(x, h * (0.51 + 0.18 * Math.cos(i)), s - 15);
      ledge.box(0, -1.98, 3, 9, 2, 9, 0x5e5541, Skin.Rock);
      ledge.box(0, 0.42, 4, 8.3, 4.6, 8.5, ebony);
      for (let k = -2; k <= 2; k++) {
        ledge.post(k * 1.42, 0.45, -0.43, 0.39, 1.24 + Math.sin(i + k) * 0.61, 0xff9841, Skin.Paper);
        ledge.glow(k * 1.42, 0.45, -0.91, 5, 0.71);
      }
      ledge.shape('rock', 1, -6, 8, 8, 6.8, 10, 0x6c604f, Skin.Rock);
      roof(ledge.at(0, 2.61, 3.8), 10.42, 11.5, 2.1, 0);
    }
    if (i % 2 === 0) {
      const floor = h + Math.max(1, 18 - Math.abs(i) * 1.89 + Math.sin(i * 1.6) * 5);
      f.shape('taper', x, (floor + h) * 0.5 - 1, s + 32, 16, floor - h + 4, 21, 0x716652, Skin.Rock);
      for (let layer = 0; layer < 4; layer++) {
        const X = x + 6 * Math.sin(i + layer),
          z = s + 13 + layer * 2;
        const top = h + (floor - h) * (0.28 + 0.18 * layer);
        f.shape('rock', X, h - 1, z, 12 + layer, top - h + 2, 14, 0x716854, Skin.Rock, 0.87 + layer * 0.083, i);
        f.box(X, top, z - 4, 3, 0.95, 1.2, 0x90432b);
        for (const edge of [-1, 1]) {
          f.box(X + edge * 1.5, top + 0.96, z - 4, 0.13, 1.92, 0.13, wood);
          f.post(X + edge * 1.5, top + 1.98, z - 4, 0.32, 1.15, 0xff934a, Skin.Paper);
          f.glow(X + edge * 1.5, top + 1.92, z - 4, 6, 0.95);
        }
      }
      distantHouse(
        f.at(x, floor, s + 26, rand() * 0.62 - 0.31),
        9 + rand() * 7,
        13,
        1 + Math.floor(rand() * 2),
        3.26,
      );
    }
    distantHouse(f.at(x, h - 1.1, s + 4), 7.9, 8.1, 1 + Math.floor(rand() * 3), 3.07);
    for (let j = 0; j < 8; j++) {
      const a = x + rand() * 11,
        b = h + rand() * 8 - 3,
        c = s - 1 + rand() * 12;
      f.box(a, (h + b) * 0.5 - 1, c, 0.19, Math.abs(b - h) + 2, 0.19, wood);
      f.box(a, b, c, 0.89, 0.83, 1.11, 0xff8946, Skin.Paper, 0.74);
      f.glow(a, b, c, 4.1, 0.74);
    }
  }
  // Finger-like rock spires and lookouts beyond the ring, visible through its centre.
  for (let j = 0; j < 13; j++) {
    const x = -122 + j * 20 + (j === 9 ? -10 : j === 8 ? -3 : j === 10 ? -12 : 0),
      z = 484 + Math.cos(j * 4) * 27;
    const H =
      140 +
      Math.cos(j * 1.63) * 19 +
      Math.sin(j * 7.3) * 12 +
      (j === 4 ? 21 : j === 9 ? 54 : j === 8 ? 4 : j === 10 ? 46 : 0);
    const tower = f.at(x, 0, z);
    tower.shape('taper', 0, H * 0.46, 0, 12, H * 1.08, 13, 0x5b584d, Skin.Rock);
    for (let k = 0; k < 5; k++) {
      const a = k * pi * 0.4,
        h = H * (0.58 + 0.38 * Math.abs(Math.sin(j + k)));
      tower.post(Math.cos(a) * 7, h * 0.49, Math.sin(a) * 7, 3.28, h, 0x776451, Skin.Rock);
    }
    distantHouse(tower.at(0, H - 0.8, 0), 12.7, 11, 2 + (j % 3), 4.18, true);
    if (j === 9 || j === 4) {
      const cap = tower.at(0, H + 8.72, 0);
      cap.box(0, 0.33, 0, 10.31, 3.55, 8.43, 0x45382c, Skin.Timber);
      for (let i = -3; i <= 3; i++) {
        cap.box(i * 1.46, 0.42, -4.27, 0.853, 1.21, 0.12, 0xffab64, Skin.Paper);
        cap.glow(i * 1.46, 0.48, -4.49, 4.22, 0.71);
      }
      roof(cap.at(0, 2.07, 0), 16.92, 14, 4.1, 1);
    }
    for (let k = 0; k < 6; k++) {
      const z = -4.24 - Math.abs(Math.cos(j + k)) * 4.48;
      const dx = 5.21 * (k - 2.5);
      const top = H - (7 + Math.abs(dx) * 1.65 + 12 * Math.sin(j + k));
      tower.post(dx, top / 2, z, 2.83, top, 0x6d6052, Skin.Rock, 0.92 + 0.19 * Math.sin(j + k * 1.56));
      tower.post(dx, top - 0.67, z, 3.39, 1.33, 0x4e463d, Skin.Rock);
      tower.box(dx, top - 0.69, z - 3.38, 0.94, 0.53, 0.11, 0xfea451, Skin.Paper);
      tower.glow(dx, top - 0.69, z - 3.42, 4.73, 0.83);
    }
    for (let level = 0; level < 4; level++) {
      const high = H - 2.8 - level * 14;
      const towerLight = tower.at(3 * Math.sin(j + level), high, -8.5);
      towerLight.box(0, 0, 0, 5.1, 3.6, 3.9, ebony);
      for (const dx of [-1.67, 0, 1.67]) {
        towerLight.box(dx, 0.18, -2, 0.87, 1.4, 0.13, 0xffbe89, Skin.Paper);
        towerLight.glow(dx, 0.15, -2, 4, 0.78);
      }
    }
    if (j % 3 === 0) {
      tower.post(0, H + 6, 0, 0.33, 16, brass, Skin.Brass);
      tower.shape('taper', 0, H + 12, 0, 1.13, 6, 1.13, slate);
    }
  }
  for (let j = 0; j < 88; j++) {
    const a = (2 * pi * j) / 88,
      R = 490 + 85 * rand(),
      h = 62 + rand() * 124 + 24 * Math.sin(a * 7),
      x = R * Math.cos(a),
      s = 100 + R * Math.sin(a);
    const cliff = city.parcel('Horizon ' + Math.floor(j / 11));
    // Leave the throat of the stone ring open to the sky and the isolated spires.
    if (s > 400 && Math.abs(x + 51) < 100) continue;
    const valley = s < 0 ? Math.min(1, 0.26 + Math.abs(x) * 0.0022) : 1;
    const summit = h * valley;
    cliff.shape('rock', x, -27, s, 106, summit * 0.86 + 34, 98, 0x545953, Skin.Rock);
    for (let k = 0; k < 2; k++) {
      const z = s + rand() * 37,
        X = x + rand() * 34;
      const width = 18 + rand() * 19;
      const top = summit * (1 - 0.16 * k);
      const p: Point = [X + width * 0.39 * Math.cos(a * 11), top * 0.921, z + 9 * Math.sin(j * 6.71)];
      cliff.shape('rock', p[0], top * 0.775, p[2], width * 0.76, top * 0.24, 17, 0x58534a, Skin.Rock, 0.89, a);
      const ridge = (l: number, foot: boolean): Point => {
        const theta = (2 * pi * (l % 9)) / 9;
        const r = foot ? 1.44 : 0.63 + 0.28 * Math.cos(theta * 3 + j);
        return [
          X + Math.cos(theta) * r * width,
          foot ? -19 : top * (0.68 + 0.16 * Math.cos(theta * 4 - j)),
          z + Math.sin(theta) * r * 42,
        ];
      };
      for (let l = 0; l < 9; l++) {
        const A = ridge(l, false),
          B = ridge(l + 1, false);
        cliff.face(ridge(l, true), ridge(l + 1, true), B, A, 0x544f44, Skin.Rock);
        cliff.face(A, B, p, p, 0x59564a, Skin.Rock);
      }
    }
    if (s > 250 && j % 2 === 0 && Math.abs(x + 31) > 134) {
      const tower = cliff.at(x - 28, 0, s - 97);
      tower.post(0, h * 0.46, 0, 12, h * 1.08, 0x625c58, Skin.Rock);
      distantHouse(tower.at(0, h, 0), 17, 17, 3, 5.1);
    }
  }
  for (const e of [-1, 1]) {
    for (let j = 0; j < 25; j++) {
      const s = j * 16 - 82,
        floor = street(s);
      const cell = city.parcel('Terraces ' + e + ' ' + Math.floor(j / 6));
      const x = e * (45.9 + rand() * 2);
      const h = 12 + rand() ** 2 * 16;
      cell.box(e * 49, floor - 8, s, 20, 16, 16.4, 0x605a50, Skin.Rock);
      const landing = e < 0 && j === 11;
      const building = cell.at(landing ? -47 : x, floor - 0.21, s, (-e * pi) / 2);
      distantHouse(
        building,
        12.8,
        10.5,
        landing ? 7 : e < 0 && s === 110 ? 4 : e < 0 && s >= 110 && s <= 160 ? 1 : Math.round(h / 5.5),
        4.21,
        j % 3 === 0 || landing || (s === 110 && e < 0),
      );
      if (landing) {
        const { deck, s: station } = GALLERY;
        cell.box(-43.84, deck - 0.28, station, 3.53, 0.57, 3.78, wood);
        cell.box(-42.56, deck + 1.17, station, 0.54, 2.84, 3.41, ebony);
        for (const offset of [-1, 1]) {
          cell.box(-42.25, deck + 1.28, station + 1.46 * offset, 0.43, 3.13, 0.37, red);
          cell.beam(
            [-43.54, deck - 2.61, station + offset],
            [-41.96, deck - 0.33, station + offset],
            0.32,
            0.32,
            wood,
          );
        }
      }
      const rise = 14 + rand() * 19;
      cell.post(e * 74, floor + rise * 0.47, s, 17.55, rise * 1.12, 0x655f54, Skin.Rock);
      cell.shape('rock', e * 60, floor + rise * 0.39, s, 9.1, rise * 0.79, 12.8, 0x5f5c54, Skin.Rock, 1.15, j);
      distantHouse(
        cell.at(e * 70, floor + rise, s, rand()),
        12 + rand() * 7,
        14,
        2 + Math.floor(rand() * 3),
        4.2,
        j >= 10 && j <= 18,
      );
      for (let k = 0; k < 5; k++) {
        const X = e * (110 + rand() * 138),
          S = s + rand() * 28,
          H = (36 + rand() * 57) * (e < 0 && X > -150 && s > 180 ? 0.72 : 1);
        const built = k % 2 === 0;
        if (built) {
          cell.shape('taper', X, H * 0.46, S, 19, H * 1.19, 17, 0x676959, Skin.Rock);
          distantHouse(cell.at(X, H * 1.051, S), 13, 11, 3, 3.9);
        } else cell.shape('rock', X, H * 0.17, S, 24, H, 24, 0x6d6659, Skin.Rock);
        for (let n = 0; n < 5; n++) {
          const phase = 1.7 * j + k + n * 4.87;
          const peak = H * (0.78 + 0.18 * Math.cos(phase));
          const x0 = X - e * (10 + 8 * Math.cos(phase)),
            z0 = S + 12 * Math.sin(phase);
          cell.shape(
            'rock',
            x0,
            peak * 0.36,
            z0,
            11.3,
            peak * 0.77,
            9.37,
            0x6e6559,
            Skin.Rock,
            0.78 + 0.24 * Math.cos(phase),
            phase,
          );
          cell.shape(
            'rock',
            x0 - e * 4,
            peak * 0.76,
            z0,
            7.89,
            peak * 0.168,
            7.2,
            0x49523d,
            Skin.Rock,
            0.92,
            phase,
          );
        }
      }
    }
  }
  for (let i = -8; i <= 8; i++) {
    const x = 10.83 * i - 3;
    const s = 287 + 9 * Math.cos(i);
    const y = 36 + Math.sin(i * 2.17) * 3 + Math.abs(i) * 1.14;
    f.shape('rock', x, y * 0.36, s, 13.29, y * 0.71, 21.13, 0x736551, Skin.Rock, 0.973, i);
    if (i % 3 === 0) continue;
    const lodging = f.at(x, y - 0.49, s, 0.3 * Math.cos(i));
    lodging.box(0, -2.63, 0, 8.46, 6.31, 11, 0x676250, Skin.Stone);
    distantHouse(lodging, 7.84, 8.4, i % 2 === 0 ? 2 : 1, 3.56);
    for (const side of [-1, 1]) {
      lodging.box(side * 2, 1.23, -4.69, 0.19, 3.86, 0.22, wood);
      lodging.box(side * 2, 2.59, -4.93, 0.39, 0.87, 0.39, 0xffae5b, Skin.Paper);
      lodging.glow(side * 2, 2.55, -5.33, 3.83, 0.89);
    }
  }
  for (let i = -8; i <= 8; i++) {
    const x = i * 12;
    const s = 256 + rand() * 4,
      y = 25 + rand() * 11;
    f.box(x, y * 0.5 - 4, s, 13, y + 8, 21, 0x6e6757, Skin.Rock);
    distantHouse(f.at(x, y, s, rand() * 0.45), 11.2, 13, 1 + Math.floor(rand() * 3), 3.6);
  }
}

function upperCourts(f: Frame) {
  for (const { x, s } of COURTS) {
    const g = f.at(x, street(s), s);
    g.box(0, 0.122, 0, 2.06, 0.29, 3.04, 0x636050, Skin.Stone);
    for (const e of [-1, 1]) {
      g.post(0, 0.23, e * 1.15, 0.71, 0.45, 0x88806b, Skin.Stone);
      g.post(0, 1.5, e * 1.15, 0.24, 2.6, wood);
    }
    g.box(0, 2.77, 0, 0.68, 0.41, 3.61, red);
    roof(g.at(0, 3, 0), 2.88, 4.5, 1.1, 1);
    lantern(g.at(0, 2.16, 0), 0.34);
  }
}
export function buildSanctuary(city: Fabric) {
  const f = city.parcel('Shimenawa and the sanctuary');
  gateway(f);
  upperCourts(f);
  stoneRing(city.parcel('Stone ring'));
  mountains(city);
  lowerValley(city);
}
