import { lantern } from './carpentry';
import { Frame, Skin, brass, ebony, type Point, red, wood, pi } from './fabric';

const clay = 0xb8754a,
  straw = 0xcea763,
  ivory = 0xeddfb5;

// A suspended iron pot on an adjustable hook. The chain, bail and trivet
// remain in one room-local frame as the shop turns towards either bank.
export function hearth(f: Frame) {
  f.box(0, 0.174, 0, 2.23, 0.28, 1.96, 0x554037);
  f.box(0, 0.32, 0, 1.92, 0.038, 1.68, 0x918575, Skin.Stone);
  for (const s of [-1, 1]) {
    f.box(s * 1.037, 0.36, 0, 0.197, 0.18, 2.04, wood);
    f.box(0, 0.36, s * 0.916, 1.9, 0.18, 0.202, wood);
    f.box(0, 0.12, s * 1.61, 1.18, 0.154, 0.72, 0x47454b, Skin.Cloth);
    f.box(0, 0.201, s * 1.61, 1, 0.03, 0.6, 0x465466, Skin.Brocade);
  }
  for (let i = 0; i < 7; i++) {
    const a = (i * pi * 2) / 7;
    const log = f.at(
      0.26 * Math.cos(a),
      0.405 + 0.021 * (i % 3),
      0.254 * Math.sin(a),
      a + 0.39 * Math.cos(i * 2.13),
    );
    log.box(0, 0, 0, 0.63, 0.151, 0.148, 0x291b1a);
    for (let j = 0; j < 4; j++) {
      const color = j % 2 ? 0x963612 : 0x80210c;
      log.shape(
        'rock',
        -0.181 + 0.106 * j,
        0.081,
        0.031 * Math.sin(i + j),
        0.038 + 0.032 * Math.cos(i + j),
        0.031,
        0.05,
        color,
        Skin.Fire,
      );
    }
  }
  f.glow(0, 0.55, 0, 1.57, -0.74);
  const iron = 0x353533;
  f.shape('round', 0, 0.957, 0, 0.483, 0.398, 0.483, iron, Skin.Ceramic);
  f.post(0, 1.194, 0, 0.436, 0.093, iron, Skin.Brass);
  f.post(0, 1.269, 0, 0.352, 0.078, brass, Skin.Brass);
  f.post(0, 1.345, 0, 0.064, 0.094, wood);
  const point = (i: number): Point => [
    0.482 * Math.cos((pi * i) / 14),
    1.052 + 0.624 * Math.sin((pi * i) / 14),
    0,
  ];
  for (let i = 0; i < 14; i++) f.beam(point(i), point(i + 1), 0.035, 0.035, iron, Skin.Brass, 'spindle');
  f.post(0, 2.575, 0, 0.028, 1.96, iron, Skin.Brass);
  f.post(0, 2.87, 0, 0.072, 1.36, 0x93804b);
  f.beam([-0.33, 2.11, 0], [0.34, 2.25, 0], 0.11, 0.13, 0x8a4627);
  for (const side of [-1, 1]) {
    f.post(0.239 * side, 2.2 + side * 0.044, 0, 0.039, 0.206, brass, Skin.Brass);
  }
}

export function writingDesk(f: Frame) {
  // Full sheets and one half-rolled manuscript between wooden rollers.
  f.box(-0.29, 0.014, 0, 0.91, 0.024, 1.82, ivory, Skin.Cloth);
  for (const s of [-1, 1]) {
    f.beam([-0.84, 0.069, s * 0.884], [0.26, 0.069, s * 0.884], 0.049, 0.049, brass, Skin.Brass, 'spindle');
    f.beam([-0.757, 0.083, s * 0.884], [0.17, 0.083, s * 0.884], 0.081, 0.081, ivory, Skin.Cloth, 'spindle');
  }
  for (let i = 0; i < 6; i++) {
    const x = 0.053 - i * 0.123;
    for (let k = 0; k < 13 - (i % 3); k++) {
      const z = 0.68 - 0.107 * k;
      f.box(
        x + 0.011 * Math.sin(i - k * 1.33),
        0.027,
        z + 0.011 * Math.sin(k),
        0.023 + 0.011 * Math.sin(k * 4 + i),
        0.004,
        0.054 + 0.024 * Math.cos(k + i * 6),
        ebony,
        Skin.Ink,
      );
      f.beam(
        [x - 0.028, 0.028, z - 0.01],
        [x + 0.027, 0.028, z + 0.02 * Math.cos(i * k + 0.32)],
        0.009,
        0.005,
        ebony,
        Skin.Ink,
      );
    }
  }
  f.box(-0.628, 0.028, -0.66, 0.113, 0.005, 0.121, red);
  f.box(0.5, 0.058, -0.44, 0.33, 0.115, 0.566, 0x414142, Skin.Stone);
  f.post(0.5, 0.118, -0.31, 0.121, 0.016, 0x15151c, Skin.Ceramic);
  for (let k = 0; k < 3; k++) {
    const c = f.at(-0.09 + 0.089 * k, 0.051, -1.28);
    c.beam([0, 0, 0], [0, 0, -0.39], 0.021, 0.021, k === 0 ? wood : brass, Skin.Wood, 'spindle');
    c.beam([0, 0, -0.366], [0, 0, -0.476], 0.036, 0.036, ebony, Skin.Ink, 'taper');
  }
  f.box(0, 0.029, -1.51, 0.56, 0.056, 0.067, red);
  lantern(f.at(0.48, 0.361, 1.24), 0.204);
  f.box(0.48, 0.039, 1.24, 0.56, 0.078, 0.56, wood);
}

export function potteryWheel(f: Frame) {
  f.box(0, 0.159, 0, 1.83, 0.241, 1.77, 0x794428, Skin.Timber);
  for (const s of [-1, 1]) f.box(0.7 * s, 0.38, 0, 0.15, 0.56, 1.57, wood);
  f.post(0, 0.366, 0, 0.624, 0.099, 0x6c3d2c);
  f.post(0, 0.568, 0, 0.14, 0.52, ebony);
  f.post(0, 0.803, 0, 0.548, 0.162, straw, Skin.Timber);
  for (const y of [0.73, 0.84]) f.post(0, y, 0, 0.556, 0.025, brass, Skin.Brass);
  // Circular throwing marks and an open mouth on the unfinished clay.
  for (let k = 0; k < 14; k++) {
    const r = 0.225 + 0.116 * Math.sin(k * 0.33) + 0.049 * Math.cos(k * 0.92);
    f.post(0, 0.903 + k * 0.043, 0, r, 0.054, clay, Skin.Ceramic, 0.91 + 0.071 * (k % 2));
  }
  f.post(0, 1.492, 0, 0.151, 0.049, clay, Skin.Ceramic);
  f.post(0, 1.52, 0, 0.129, 0.013, 0x391f19);
  f.box(0, 0.257, -1.47, 0.86, 0.412, 0.547, wood);
  f.box(0, 0.487, -1.47, 0.917, 0.095, 0.611, straw, Skin.Mat);
  for (let k = -1; k <= 1; k++) {
    f.post(k * 0.48, 0.207, 1.39, 0.19, 0.321, clay, Skin.Ceramic);
    f.post(k * 0.48, 0.424, 1.39, 0.157, 0.146, clay, Skin.Ceramic);
  }
}

// Four hinged screens form a relief of the ridge, moon and stone ring.
export function foldingScreen(f: Frame, width: number, seed: number) {
  const span = width / 4,
    angle = 0.243;
  for (let j = 0; j < 4; j++) {
    const rack = f.at((j - 1.5) * span, 0, 0, (j % 2 ? 1 : -1) * angle);
    const w = span / Math.cos(angle);
    rack.box(0, 1.15, 0, w, 2.21, 0.075, seed % 2 ? 0xad6a32 : 0x4b555b, Skin.Cloth);
    for (const e of [-1, 1]) {
      rack.box(w * 0.486 * e, 1.15, 0, 0.047, 2.22, 0.099, ebony);
      rack.box(0, 1.15 + 1.09 * e, 0, w, 0.051, 0.096, ebony);
      rack.box(0, 1.15 + 0.97 * e, -0.041, w, 0.018, 0.015, brass, Skin.Brass);
      rack.box(-w * 0.494, 1.14 + e * 0.74, -0.056, 0.093, 0.149, 0.032, brass, Skin.Brass);
    }
    if (j === 2) {
      const rim = (k: number): Point => [
        0.283 * Math.cos((k * pi) / 12),
        1.573 + 0.283 * Math.sin((k * pi) / 12),
        -0.075,
      ];
      for (let k = 0; k < 24; k++) rack.beam(rim(k), rim(k + 1), 0.038, 0.041, ivory, Skin.Brass);
    }
    const h = (k: number) => 0.924 + 0.211 * Math.cos(k * 0.621 + seed) + 0.133 * Math.cos(k * 1.057);
    for (let i = 0; i < 8; i++) {
      const x0 = (i / 8 - 0.5) * w,
        x1 = x0 + w / 8;
      const k = j * 8 + i;
      rack.face(
        [x0, 0.27, -0.049],
        [x1, 0.27, -0.049],
        [x1, h(k + 1), -0.049],
        [x0, h(k), -0.049],
        0x314034,
        Skin.Cloth,
      );
      rack.box((x0 + x1) / 2, 0.41 + 0.066 * Math.cos(i * 4 + j), -0.061, w / 8, 0.032, 0.016, straw);
    }
  }
}
