import { TOWN } from './kasumiLayout';
import { Frame, Skin, pi, wood, ebony, red, slate, brass, type Point } from './fabric';

// Four connected sweeps. The corners rise towards the eave ends and
// converge on the ends of a short horizontal ridge.
export function roof(base: Frame, w: number, d: number, rise: number, detail = 1, tint = slate, crown = 0.045) {
  const ridge = Math.max(w * crown, (w - d * 0.84) * 0.42),
    lip = Math.min(0.21, w * 0.037);
  const curl = Math.min(0.81, rise * 0.31);
  const strips = detail === 0 ? 2 : 5,
    segments = detail === 0 ? 4 : 10;
  function point(side: number, u: number, v: number): Point {
    const a = w * 0.5 * (1 - v) + ridge * v,
      b = d * 0.5 * (1 - v);
    const y = rise * (0.4 * v + 0.6 * v * v) + curl * (1 - v) ** 1.6 * Math.abs(u) ** 3;
    return side === 0
      ? [a * u, y, -b]
      : side === 1
        ? [a, y, b * u]
        : side === 2
          ? [-a * u, y, b]
          : [-a, y, -b * u];
  }
  for (let k = 0; k < 4; k++) {
    const width = k % 2 === 0 ? w : d;
    for (let i = 0; i < segments; i++) {
      const u = (i * 2) / segments - 1,
        v = ((i + 1) * 2) / segments - 1;
      for (let j = 0; j < strips; j++) {
        const lo = j / strips,
          hi = (j + 1) / strips;
        const A = point(k, u, lo),
          B = point(k, v, lo),
          C = point(k, v, hi),
          D = point(k, u, hi);
        base.face(A, B, C, D, tint, Skin.Tile, 1.15, width / segments, (d * 0.57) / strips);
        if (detail > 1 && w < 2.1) {
          const radius = 0.018;
          base.beam(A, D, radius, radius, 0x475556, Skin.Wood, 'rib');
          if (!j) {
            base.shape('rock', A[0], A[1] - 0.006, A[2], 0.029, 0.026, 0.029, 0x485655, Skin.Ceramic);
            base.shape('rock', A[0] * 1.022, A[1] - 0.007, A[2] * 1.022, 0.013, 0.012, 0.013, brass, Skin.Brass);
          }
        }
        if (i === 0 && detail > 0) base.beam(A, D, lip * 1.45, lip * 1.45, 0x46504d, Skin.Wood);
        if (j === 0) {
          const low = (p: Point): Point => [p[0], p[1] - lip, p[2]];
          base.face(low(A), low(B), B, A, 0x263033, Skin.Wood);
          if (detail > 0) base.beam(low(A), low(B), lip * 0.47, lip * 0.47, 0x966038);
          // Support the curved skirt on the soffit even at the middle
          // detail level. Clamp along the ridge on long, shallow roofs.
          if (detail > 1 || (detail === 1 && i % 2 === 1)) {
            const r = point(k, u, 0.23);
            const seat: Point = [Math.max(-w * 0.413, Math.min(w * 0.413, r[0])), -lip * 0.91, r[2]];
            base.beam(low(A), seat, lip * 0.63, lip * 0.63, wood);
          }
          if (detail > 1) {
            base.box(A[0], A[1] - lip * 0.72, A[2], lip * 0.62, lip * 0.36, lip * 0.63, brass, Skin.Brass);
          }
        }
      }
    }
    if (detail > 0) {
      const [x, y, s] = point(k, 1, 0);
      base.beam([x * 0.93, y - 0.08, s * 0.93], [x * 1.035, y + lip * 1.38, s * 1.035], lip, lip, 0x465556);
      base.shape('rock', x, y + lip * 0.77, s, lip, lip * 1.35, lip, brass, Skin.Brass);
    }
  }
  base.box(0, rise, 0, 2 * ridge + lip * 3, lip * 1.8, lip * 2.45, 0x364349);
  if (detail > 0) {
    for (const sign of [-1, 1])
      base.box(sign * (ridge + lip), rise + lip * 0.77, 0, lip, lip * 2, lip * 2, 0x454744);
    base.box(0, -lip * 0.91, 0, w * 0.85, 0.12, d * 0.85, 0x352220);
  }
}

export function paperLamp(f: Frame, r = 0.24, seal = true) {
  const col = 0xffab54;
  f.shape('shade', 0, 0, 0, r, r, r, col, seal ? Skin.Washi : Skin.Paper);
  for (const sign of [-1, 1]) {
    f.post(0, sign * r * 1.29, 0, 0.68 * r, 0.21 * r, ebony);
    f.post(0, sign * r * 1.43, 0, 0.6 * r, 0.12 * r, brass, Skin.Brass);
  }
  f.post(0, 1.78 * r, 0, r * 0.056, 0.76 * r, ebony);
  f.glow(0, 0, 0, r * 9, 0.72, 4.4);
}
export function lantern(f: Frame, r: number, quality = 1) {
  f.box(0, 0, 0, 2 * r, 2.35 * r, 2 * r, 0xffbd67, Skin.Paper);
  for (const e of [-1, 1]) {
    f.box(0, r * 1.24 * e, 0, r * 2.43, r * 0.298, r * 2.43, ebony);
    f.box(0, r * 1.44 * e, 0, r * 2.56, r * 0.12, r * 2.56, brass, Skin.Brass);
    for (const k of [-1, 1]) f.box(r * e, 0, r * k, r * 0.18, r * 2.35, r * 0.18, ebony);
    if (quality) {
      for (const k of [-0.48, 0, 0.48]) {
        f.box(r * k, 0, r * e, r * 0.07, r * 2.34, r * 0.07, wood);
        f.box(r * e, 0, r * k, r * 0.07, r * 2.34, r * 0.07, wood);
      }
      f.box(0, e * r * 0.73, 0, r * 2.1, 0.08 * r, r * 2.1, wood);
    }
  }
  f.glow(0, 0, 0, r * 11, 0.97, 5.5);
}

export function baluster(f: Frame, length: number, h = 1.04, paint = red, step = 1.62) {
  const count = Math.ceil(length / step);
  f.box(0, h, 0, length + 0.15, 0.14, 0.16, paint);
  f.box(0, h * 0.4, 0, length, 0.095, 0.1, paint);
  for (let j = 0; j <= count; j++) {
    const x = (j / count - 0.5) * length;
    f.box(x, h * 0.51, 0, 0.145, h * 1.04, 0.145, paint);
    f.box(x, h + 0.11, 0, 0.18, 0.1, 0.18, ebony);
  }
}

export function windowBay(f: Frame, w: number, h: number, lit: number, detail?: Frame) {
  f.box(0, 0, 0, w, h, 0.096, 0xffaa57, Skin.Shoji, lit);
  for (const e of [-1, 1]) {
    f.box(0, e * h * 0.51, 0, w + 0.12, 0.114, 0.19, ebony);
    f.box(e * w * 0.5, 0, 0, 0.12, h + 0.14, 0.2, wood);
  }
  const count = Math.max(2, Math.round(w / 0.71));
  for (let i = 1; i < count; i++) f.box(w * (i / count - 0.5), 0, 0, 0.072, h, 0.153, ebony);
  f.box(0, h * 0.22, 0, w, 0.065, 0.14, wood);
  if (detail) {
    for (let i = 0; i < count; i++)
      for (const k of [1, 2, 3]) detail.box(w * ((i + k / 4) / count - 0.5), 0, 0, 0.024, h, 0.123, wood);
    for (let i = 1; i < 8; i++) detail.box(0, h * (i / 8 - 0.5), 0, w, 0.028, 0.123, wood);
  }
}

// Secondary streets and the hillside settlement use closed lots outside the walking boundary.
// Fine balconies on an outer wall only face the valley if the plane
// through that wall separates some part of the walking area from the house.
function facesValley(wall: Frame) {
  const x = Math.sign(wall.sin) * TOWN.halfWidth;
  const s = wall.cos > 0 ? TOWN.south : TOWN.north;
  return wall.sin * (x - wall.x) - wall.cos * (s - wall.s) > 0;
}
export function distantHouse(f: Frame, w: number, d: number, storeys: number, height: number, fine = false) {
  const rand = f.fabric.random;
  for (let i = 0; i < storeys; i++) {
    const taper = 1 - i * 0.052;
    const W = w * taper,
      D = d * taper,
      Y = height * i;
    f.box(0, Y + height / 2, 0, W, height + 0.12, D, rand() > 0.5 ? 0x58413a : 0x725442, Skin.Timber);
    const side = rand() > 0.5 ? 1 : -1;
    if (fine) {
      for (const k of [0, 1, 2, 3]) {
        const l = k % 2 ? D : W,
          v = (k % 2 ? W : D) / 2;
        const edge = f.at(0, Y + height * 0.49, 0, (k * pi) / 2).at(0, 0, -v - 0.024);
        const n = Math.max(2, Math.round(l / 2.15));
        for (let j = 0; j < n; j++) {
          edge.panel(
            ((j - (n - 1) / 2) * l) / n,
            0,
            -0.055,
            (l / n) * 0.7,
            height * 0.46,
            0xff974a,
            Skin.Shoji,
            rand() > 0.26 ? 0.38 + rand() * 0.67 : 0.1,
          );
        }
        edge.box(0, -height * 0.16, 0, l, 0.11, 0.18, wood);
        edge.box(0, height * 0.32, 0, l, 0.16, 0.24, red);
      }
    } else {
      const flank = f.at(side * W * 0.505, 0, 0, side * pi * 0.5);
      for (const j of [-1, 0, 1]) {
        const b = 0.054 + 1.11 * rand() ** 1.4;
        f.panel(
          j * W * 0.287,
          Y + height * 0.54,
          -D * 0.505 - 0.076,
          W * 0.18,
          height * 0.32,
          0xff9a48,
          Skin.Shoji,
          b,
        );
        flank.panel(
          side * D * j * 0.28,
          Y + height * 0.54,
          -0.076,
          D * 0.22,
          height * 0.35,
          0xffa752,
          Skin.Shoji,
          b * 0.9,
        );
      }
    }
    if (!fine) {
      const front = f.at(0, Y, -D * 0.5 - 0.16);
      for (const sign of [-1, 1]) {
        front.box(W * 0.47 * sign, height * 0.46, 0, 0.162, height, 0.152, wood);
        if (i === storeys - 1) front.glow(W * 0.277 * sign, height * 0.55, -0.07, 2.19, 0.32);
      }
      front.box(0, height * 0.33, 0, W, 0.19, 0.3, 0x945437);
    }
    if (fine) {
      for (let k = 0; k < 4; k++) {
        const span = k % 2 ? D : W;
        const front = f.at(0, Y, 0, (k * pi) / 2).at(0, 0, -(k % 2 ? W : D) * 0.5 - 0.14);
        if (!facesValley(front)) continue;
        front.box(0, 0.31, 0, span + 0.96, 0.16, 0.92, wood);
        front.box(0, 1.06, -0.42, span + 0.98, 0.11, 0.11, red);
        for (let j = -3; j <= 3; j++) {
          const x = span * j * 0.155;
          front.box(x, height * 0.5, -0.07, 0.136, height, 0.23, ebony);
          front.box(x, 0.69, -0.42, 0.08, 0.77, 0.08, wood);
          front.box(x, height - 0.43, -0.19, 0.28, 0.32, 1.01, 0x855138);
          if ((j + i) % 3 !== 0 || k === 2) continue;
          front.box(x, height - 0.18, -0.46, 0.084, 0.22, 0.95, wood);
          front.box(x, height - 0.69, -0.73, 0.235, 0.76, 0.235, 0xffaf64, Skin.Paper);
          front.glow(x, height - 0.68, -0.74, 2.38, 0.74);
        }
      }
    }
    if (i === storeys - 1 || fine)
      roof(f.at(0, Y + height, 0), W * 1.24, D * 1.25, height * (i === storeys - 1 ? 0.83 : 0.37), 0);
    else f.box(0, Y + height, 0, W * 1.23, 0.36, D * 1.24, slate);
  }
}
