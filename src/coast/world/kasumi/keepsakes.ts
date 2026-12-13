import { coastRandom } from '../../terrain';
import { brass, ebony, type Frame, pi, red, Skin, wood } from './fabric';

// The last room shows the same gate, hillside and moon as the approach.
// Only the lit windows are luminous. The inlay remains readable with lamps off.
export function mountainInlay(f: Frame) {
  f.shape('round', 0, 0, 0, 0.51, 0.51, 0.042, 0x254759, Skin.Ceramic);
  f.shape('round', -0.144, 0.209, -0.045, 0.153, 0.153, 0.017, 0xffd189, Skin.Paper);
  const rnd = coastRandom(447);
  for (let j = -6; j <= 6; j++) {
    const u = j * 0.068,
      foot = -Math.sqrt(0.47 * 0.47 - u * u);
    const y = 0.05 + 0.033 * Math.cos(j * 2) + rnd() * 0.045 - Math.abs(j) * 0.044;
    f.box(u, (foot + y) / 2, -0.059, 0.069, y - foot, 0.038, 0x426054, Skin.Ceramic, 0.56 + rnd() * 0.45);
    for (let k = 0; k < 3; k++)
      f.box(u + rnd() * 0.045 - 0.022, y - rnd() * (y - foot), -0.083, 0.013, 0.009, 0.016, 0xffbe60, Skin.Paper);
  }
  const tower = f.at(0.114, -0.061, -0.123);
  for (let i = 0; i < 3; i++) {
    const r = 0.124 - i * 0.018,
      y = i * 0.109;
    tower.box(0, y, 0, r, 0.102, 0.08, red);
    for (const s of [-1, 0, 1]) {
      tower.box(s * r * 0.29, y, -0.042, r * 0.16, 0.052, 0.012, 0xffbf63, Skin.Paper);
    }
    tower.box(0, y + 0.054, 0, r * 1.89, 0.023, 0.128, ebony);
    for (const s of [-1, 1]) {
      tower.beam([0, y + 0.12, 0], [s * r, y + 0.05, 0], 0.034, 0.129, brass, Skin.Brass);
      tower.beam([s * r, y + 0.05, 0], [s * r * 1.31, y + 0.075, 0], 0.021, 0.123, brass, Skin.Brass);
    }
  }
  tower.post(0, 0.368, 0, 0.009, 0.118, brass, Skin.Brass);
  for (const side of [-1, 1]) {
    f.beam([side * 0.145, -0.36, -0.21], [side * 0.129, -0.037, -0.21], 0.036, 0.044, red);
    f.beam([0, -0.067, -0.21], [side * 0.265, -0.046, -0.21], 0.03, 0.073, brass, Skin.Brass);
  }
  f.box(0, -0.143, -0.21, 0.412, 0.025, 0.053, red);
  f.box(0, -0.38, -0.209, 0.439, 0.042, 0.085, ebony);
  for (let i = 0; i < 8; i++) {
    f.box(0, -0.409 - i * 0.042, -0.209 - i * 0.054, 0.314 + i * 0.049, 0.048, 0.066, 0x746861, Skin.Stone);
  }
  f.glow(-0.14, 0.21, -0.081, 0.67, 0.52, 1.15);
}

export function petitions(f: Frame, side: number) {
  const rnd = coastRandom(side + 4226);
  for (const e of [-1, 1]) {
    f.box(e * 1.16, 1.09, 0, 0.093, 2.18, 0.092, red);
    f.box(e * 1.16, 0.086, 0, 0.225, 0.165, 0.58, wood);
    f.post(e * 1.16, 2.18, 0, 0.079, 0.1, brass, Skin.Brass);
  }
  for (let i = 0; i < 3; i++) {
    const y = 1.067 + 0.47 * i;
    f.box(0, y, 0, 2.46, 0.058, 0.071, ebony);
    for (let j = -3; j <= 3; j++) {
      if (rnd() < 0.13) continue;
      const card = f.at(j * 0.316 + rnd() * 0.03, y, -0.063, (rnd() - 0.5) * 0.42);
      const drop = 0.21 + rnd() * 0.076;
      card.box(0, -drop, 0, 0.284, 0.17, 0.026, 0xe2b67a, Skin.Wood, 0.8 + rnd() * 0.45);
      card.post(0, -drop + 0.035, -0.019, 0.013, 0.02, red);
      for (const e of [-1, 1]) {
        card.beam([e * 0.032, 0.013, 0.05], [0, -drop + 0.035, -0.02], 0.012, 0.012, red);
        card.beam([e * 0.149, -drop + 0.073, 0], [0, -drop + 0.119, 0], 0.026, 0.03, brass, Skin.Brass);
      }
      for (let k = -2; k <= 2; k++)
        card.box(0.045 * k, -drop - 0.022, -0.015, 0.012, 0.029 + rnd() * 0.059, 0.005, ebony);
    }
  }
}

export function confection(f: Frame, side: number) {
  f.post(0, 0.014, 0, 0.183, 0.028, 0x355967, Skin.Ceramic);
  f.post(0, 0.027, 0, 0.17, 0.011, 0xe6dcc4, Skin.Ceramic);
  f.shape('round', -0.026, 0.037, 0, 0.143, 0.009, 0.083, 0x486437, Skin.Leaf);
  for (let k = 0; k < 5; k++) {
    const a = (k * 2 * pi) / 5;
    f.shape(
      'round',
      0.04 * Math.cos(a),
      0.07,
      0.04 * Math.sin(a),
      0.048,
      0.043,
      0.043,
      side < 0 ? 0xf8b49e : 0xd3e59b,
      Skin.Cloth,
    );
  }
  f.shape('round', 0, 0.103, 0, 0.03, 0.017, 0.03, 0xf9c14b, Skin.Cloth);
  f.beam([-0.157, 0.04, -0.112], [0.137, 0.046, -0.107], 0.014, 0.018, 0x7c4b25);
}

// Kept in the local joinery batch. Nothing here participates in navigation.
export function servicePorch(f: Frame, id: number, tint: number) {
  const rnd = coastRandom(846 + id);
  const e = id % 2 ? 1 : -1;
  const yard = f.at(e * 3.16, 0, 0.55);
  yard.box(0, 0.15, 0, 2.17, 0.13, 0.893, wood);
  for (const s of [-1, 1]) {
    yard.box(s * 0.89, 0.065, 0, 0.157, 0.14, 0.83, ebony);
    yard.box(s * 0.94, 3.274, 0, 0.114, 0.14, 1.26, wood);
    yard.beam([s * 0.94, 2.862, -0.5], [s * 0.94, 3.274, 0.42], 0.093, 0.095, wood);
    yard.post(s * 0.91, 3.155, 0.22, 0.018, 0.126, ebony);
    yard.post(s * 0.91, 3.101, 0.22, 0.086, 0.113, brass, Skin.Brass);
  }
  yard.box(0, 3.389, 0, 2.44, 0.114, 1.38, ebony);
  for (let j = -8; j <= 8; j++)
    yard.beam([j * 0.136, 3.492, -0.61], [j * 0.136, 3.421, 0.72], 0.059, 0.062, 0x425358, Skin.Tile, 'branch');
  for (let k = -1; k <= 1; k++) {
    const vase = yard.at(k * 0.627, 0.215, rnd() * 0.19 - 0.088);
    const r = 0.177 + rnd() * 0.127;
    if ((id + k) % 3 === 0) {
      vase.box(0, r, 0, 0.557, r * 2, 0.493, 0xae7146, Skin.Timber);
      for (const s of [-1, 1]) vase.box(0, r + s * r * 0.78, 0, 0.585, 0.061, 0.527, wood);
      vase.box(0, r * 2 + 0.026, 0, 0.61, 0.055, 0.52, tint, Skin.Brocade);
    } else {
      vase.post(0, 0.182, 0, r, 0.364, 0x405651, Skin.Ceramic);
      vase.post(0, 0.34, 0, r * 1.08, 0.067, 0x8b7751, Skin.Ceramic);
      for (let j = 0; j < 11; j++) {
        const a = j * 2.4,
          h = 0.29 + rnd() * 0.54;
        const stem = vase.at(0.08 * Math.sin(a), 0, 0.08 * Math.cos(a), a);
        stem.beam(
          [0, 0.334, 0],
          [0.22, 0.34 + h, 0],
          0.027,
          0.08,
          0x78924c,
          Skin.Leaf,
          'branch',
          0.73 + rnd() * 0.64,
        );
        if (j % 3 === 0)
          stem.shape('rock', 0.222, 0.34 + h, 0, 0.086, 0.064, 0.097, id % 3 ? 0xd15a38 : 0xf1d397, Skin.Cloth);
      }
    }
  }
}
