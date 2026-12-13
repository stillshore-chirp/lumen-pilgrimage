import { coastRandom } from '../../terrain';
import { foldingScreen, hearth, potteryWheel, writingDesk } from './craft';
import { lantern, paperLamp } from './carpentry';
import { Frame, Skin, brass, ebony, pi, red, wood } from './fabric';
import { confection, mountainInlay, petitions } from './keepsakes';
import type { House } from './kasumiLayout';

const celadon = 0x8eb5ab,
  porcelain = 0xe8dec9,
  indigo = 0x294963,
  cedar = 0x9f6234;
const glazes = [porcelain, indigo, celadon, 0x844a35, 0xceaa7a, 0x355f5c];
function vessel(f: Frame, r: number, c: number, tall = false) {
  f.post(0, r * 0.16, 0, r * 0.54, r * 0.32, c, Skin.Ceramic);
  if (tall) {
    f.shape('round', 0, r * 1.26, 0, r, r * 1.23, r, c, Skin.Ceramic);
    f.post(0, r * 2.45, 0, r * 0.37, r * 0.84, c, Skin.Ceramic);
    f.post(0, r * 2.88, 0, r * 0.45, r * 0.15, c, Skin.Ceramic);
    f.post(0, r * 2.96, 0, r * 0.31, r * 0.04, ebony);
  } else {
    f.post(0, r * 0.63, 0, r, r * 0.89, c, Skin.Ceramic);
    f.post(0, r * 1.08, 0, r * 0.87, r * 0.04, 0x433024);
    f.post(0, r * 0.79, 0, r * 1.01, r * 0.115, brass, Skin.Brass);
  }
}
function table(f: Frame, w: number, d: number, h: number, c = cedar) {
  f.box(0, h - 0.063, 0, w, 0.126, d, c);
  f.box(0, h - 0.187, 0, w * 0.94, 0.126, d * 0.94, ebony);
  for (const x of [-1, 1])
    for (const s of [-1, 1]) f.box(x * (w / 2 - 0.14), h / 2, s * (d / 2 - 0.14), 0.13, h, 0.13, wood);
}
function tea(f: Frame, variant: number) {
  table(f, 1.38, 2, 0.56, variant % 2 ? 0x64362a : 0x894626);
  for (const sign of [-1, 1]) {
    const c = variant % 2 ? red : indigo;
    f.box(sign * 1.09, 0.12, 0, 0.72, 0.18, 0.77, c, Skin.Cloth);
    f.box(sign * 1.09, 0.205, 0, 0.61, 0.03, 0.67, c, Skin.Brocade, 1.3);
    f.box(sign * 0.44, 0.588, 0.14, 0.39, 0.034, 0.57, 0x4b281c);
    vessel(f.at(sign * 0.43, 0.607, 0.12), 0.089, celadon);
    confection(f.at(sign * 0.409, 0.56, -0.48, sign * 0.121), sign);
  }
  f.shape('round', 0, 0.738, 0.12, 0.22, 0.18, 0.22, ebony, Skin.Ceramic);
  f.beam([0.096, 0.745, 0.13], [0.31, 0.927, 0.145], 0.053, 0.053, ebony, Skin.Ceramic, 'taper');
  for (let i = 0; i < 11; i++) {
    const a = (i * pi) / 11,
      b = a + pi / 11;
    f.beam(
      [0, 0.776 + 0.344 * Math.sin(a), 0.12 + 0.177 * Math.cos(a)],
      [0, 0.776 + 0.344 * Math.sin(b), 0.12 + 0.177 * Math.cos(b)],
      0.021,
      0.023,
      0xb9814d,
      Skin.Wood,
      'spindle',
    );
  }
  f.post(0, 0.91, 0.12, 0.106, 0.054, brass, Skin.Brass);
  f.post(0, 0.976, 0.12, 0.046, 0.076, ebony);
  vessel(f.at(-0.05, 0.565, 0.77), 0.104, indigo, true);
  for (let i = -1; i <= 1; i++) {
    f.beam([-0.05, 0.84, 0.77], [0.13 * i, 1.21 + 0.1 * i, 0.84], 0.01, 0.01, 0x496335);
    f.shape('rock', 0.13 * i, 1.21 + 0.1 * i, 0.84, 0.08, 0.079, 0.09, 0xffcfbd, Skin.Cloth);
  }
}

function shelves(f: Frame, books: boolean, silk: boolean, seed: number) {
  for (let i = 0; i < 5; i++) f.box(0, 0.23 + i * 0.55, 0, 3.74, 0.084, 0.62, wood);
  for (const side of [-1, 0, 1]) f.box(side * 1.82, 1.27, 0, 0.108, 2.54, 0.63, ebony);
  const r = coastRandom(seed);
  for (let i = 0; i < 4; i++)
    for (let j = 0; j < 8; j++) {
      const x = (j - 3.5) * 0.443,
        y = 0.272 + i * 0.55,
        c = glazes[Math.floor(r() * 6)];
      if (books) {
        for (let k = 0; k < 2; k++) {
          const h = 0.24 + r() * 0.217;
          f.box(x + (k - 0.5) * 0.179, y + h / 2, 0, 0.157, h, 0.38, c, Skin.Cloth);
          f.box(x + (k - 0.5) * 0.179, y + h * 0.6, -0.194, 0.071, h * 0.42, 0.01, porcelain);
        }
      } else if (silk) {
        f.beam([x, y + 0.174, -0.36], [x, y + 0.174, 0.31], 0.175, 0.175, c, Skin.Cloth, 'spindle');
        f.beam([x, y + 0.174, -0.39], [x, y + 0.174, -0.35], 0.062, 0.062, cedar, Skin.Wood, 'spindle');
      } else if (r() > 0.1) vessel(f.at(x, y, 0), 0.121 + r() * 0.049, c, i % 2 === 0);
    }
}
function dyes(f: Frame) {
  for (let i = 0; i < 4; i++) {
    const edge = f.at((i - 1.5) * 0.74, 0, 0);
    const c = [0x9a342b, 0xba8137, 0x354772, 0x33534b][i];
    edge.box(0, 1.86, 0.24, 0.695, 2.24, 0.06, c, Skin.Brocade);
    edge.box(0, 0.73, -0.36, 0.69, 0.065, 1.31, c, Skin.Brocade);
    for (let j = 0; j < 7; j++) {
      const height = 1 + j * 0.265;
      edge.box(0, height, 0.2, 0.046, 0.046, 0.027, brass, Skin.Brass);
      for (let k = 0; k < 4; k++) {
        const a = k * pi * 0.5;
        edge.beam(
          [0.098 * Math.cos(a), height + 0.108 * Math.sin(a), 0.192],
          [0.098 * Math.cos(a + pi / 2), height + 0.108 * Math.sin(a + pi / 2), 0.192],
          0.018,
          0.018,
          porcelain,
        );
      }
    }
  }
  for (const sign of [-1, 1]) {
    f.post(sign * 1.55, 1.53, 0.24, 0.053, 3.06, ebony);
    f.post(sign * 1.55, 3.084, 0.24, 0.075, 0.063, brass, Skin.Brass);
  }
  f.box(0, 3, 0.24, 3.42, 0.11, 0.11, wood);
  table(f.at(0, 0, -0.32), 3.21, 1.48, 0.691);
}
function boatyard(f: Frame) {
  for (const sign of [-1, 1]) {
    f.beam([sign * 0.69, 0.18, -2], [sign * 0.69, 2.7, 0.19], 0.094, 0.094, cedar, Skin.Wood, 'spindle');
    f.beam([sign * 0.69, 0.18, -2], [sign * 0.69, 0.88, -1.4], 0.24, 0.105, wood);
  }
  f.box(0, 2.44, 0.2, 2.38, 0.14, 0.17, ebony);
  for (const e of [-1, 1]) f.box(e * 1.03, 1.27, 0.2, 0.14, 2.55, 0.14, wood);
  for (let i = 0; i < 4; i++) {
    const h = f.at((i % 2) * 1.57 - 0.77, 0, Math.floor(i / 2) * 1.26 + 0.74);
    h.post(0, 0.62, 0, 0.53, 1.24, 0x8a552d, Skin.Timber);
    for (let j = 0; j < 3; j++) h.post(0, 0.12 + 0.49 * j, 0, 0.548, 0.071, ebony);
    h.post(0, 1.24, 0, 0.42, 0.04, brass);
  }
}
function spring(f: Frame) {
  f.box(0, 0.274, 0, 2.73, 0.55, 4.85, 0x584c3b, Skin.Stone);
  f.box(0, 0.563, 0, 2.53, 0.036, 4.71, 0x469b95, Skin.Glass);
  for (const e of [-1, 1]) {
    f.box(e * 1.38, 0.54, 0, 0.22, 0.28, 5.14, cedar);
    f.box(0, 0.54, e * 2.43, 2.65, 0.28, 0.25, cedar);
    f.post(1.12 * e, 0.92, 1.99, 0.113, 1.72, 0x8f8836);
    f.beam([1.12 * e, 1.63, 1.99], [0.54 * e, 1.38, 1.38], 0.124, 0.124, 0x8f8836, Skin.Wood, 'spindle');
    f.post(0.54 * e, 0.974, 1.38, 0.033, 0.81, 0x89cdc3, Skin.Glass);
    f.box(0.78 * e, 0.239, -3.2, 0.64, 0.402, 0.44, cedar);
    f.box(0.78 * e, 0.462, -3.2, 0.677, 0.056, 0.511, wood);
    f.post(0.78 * e, 0.687, -3.2, 0.191, 0.403, 0xbb7836);
    f.post(0.78 * e, 0.9, -3.2, 0.154, 0.03, 0x573c1c);
    f.post(0.78 * e, 0.67, -3.2, 0.194, 0.071, brass, Skin.Brass);
  }
}
function altar(f: Frame, w: number) {
  const n = Math.floor(w / 3);
  for (let j = -n; j <= n; j++)
    f.box(j * 1.3, 1.66, 1.65, 1.21, 3.31, 0.11, j % 2 ? 0x955c28 : 0x835325, Skin.Brass);
  table(f.at(0, 0, 0.52), w * 0.8, 1.35, 1.15, red);
  f.box(0, 1.81, 1, 1.92, 1.47, 0.22, ebony);
  for (let i = 0; i < 32; i++) {
    const a = (i * pi) / 16,
      b = a + pi / 16;
    f.beam(
      [0.53 * Math.cos(a), 1.86 + 0.53 * Math.sin(a), 0.84],
      [0.53 * Math.cos(b), 1.86 + 0.53 * Math.sin(b), 0.84],
      0.094,
      0.102,
      brass,
      Skin.Brass,
    );
  }
  mountainInlay(f.at(0, 1.86, 0.841));
  f.box(0, 0.38, -1.372, 2.25, 0.75, 0.94, wood);
  f.box(0, 0.761, -1.372, 2.15, 0.021, 0.93, ebony);
  for (let j = 0; j < 7; j++) f.box(0, 0.809, -1 - j * 0.124, 2.17, 0.089, 0.071, cedar);
  for (const sign of [-1, 1]) {
    f.box(sign * 1.08, 0.821, -1.372, 0.11, 0.21, 0.99, red);
    f.box(0, 0.82, -1.372 + sign * 0.457, 2.28, 0.18, 0.087, red);
    f.box(0, 0.39 + sign * 0.29, -1.85, 2.33, 0.087, 0.048, brass, Skin.Brass);
    f.box(sign * 0.92, 0.387, -1.85, 0.082, 0.71, 0.047, brass, Skin.Brass);
  }
  for (const side of [-1, 1]) {
    for (let i = 1; i <= 5; i++) {
      const x = side * (0.45 + i * 0.42);
      vessel(f.at(x, 1.16, 0.22), 0.136, porcelain, i % 2 === 0);
    }
    lantern(f.at(side * 3, 1.66, 0.67), 0.297);
    f.box(side * 3, 1.19, 0.67, 0.37, 0.16, 0.37, wood);
  }
}
function sleeping(f: Frame) {
  f.box(0, 0.16, 0, 2.05, 0.31, 3.27, 0xc09e6b, Skin.Mat);
  f.box(0, 0.33, 0, 1.73, 0.16, 2.99, porcelain, Skin.Cloth);
  f.box(0, 0.44, -0.38, 1.81, 0.21, 2.04, indigo, Skin.Brocade);
  f.box(0, 0.56, -0.01, 1.8, 0.04, 0.16, 0xb3874b, Skin.Cloth);
  f.box(0, 0.5, 1, 1.16, 0.21, 0.53, 0xe6cdac, Skin.Cloth);
}

export function furnish(f: Frame, h: House, id: number) {
  const { span: w, depth: d, kind } = h;
  const offset = w / 4 + 0.61;
  for (const side of [-1, 1]) {
    const room = f.at(offset * side, 0, d * 0.44);
    const mats = Math.max(1, Math.floor((w / 2 - 1.4) / 1.54));
    for (let i = 0; i < mats; i++)
      for (let j = 0; j < 4; j++) {
        const width = (w * 0.5 - 1.53) / mats,
          depth = (d - 1) / 4;
        const u = side * (1.44 + (i + 0.5) * width);
        f.box(
          u,
          0.039,
          0.5 + depth * (j + 0.5),
          width - 0.041,
          0.031,
          depth - 0.058,
          kind === 'boat' ? wood : 0xb19865,
          Skin.Mat,
        );
        f.box(u, 0.057, 0.51 + depth * j, width, 0.019, 0.065, 0x354333);
      }
    const s = room.at(0, 0, d * 0.56 - 0.67);
    if (kind === 'shrine') {
      petitions(room.at(0, 0, 3.83, -side * 0.26), side);
      const rail = room.at(0, 0, 0.32);
      for (let j = -2; j <= 2; j++) {
        rail.box(0, 0.92, j * 0.91, 3.98, 0.14, 0.62, red);
        for (const k of [-1, 1]) rail.box(k * 1.71, 0.47, j * 0.91, 0.23, 0.91, 0.4, ebony);
      }
    } else {
      const seed = 4821 + id * 13 + side;
      if (side < 0 && ['bath', 'inn', 'tea', 'bell', 'boat'].includes(kind)) {
        foldingScreen(s.at(0, 0, -1), Math.min(4.33, w / 2 - 1.81), seed);
      } else shelves(s, kind === 'books', ['silk', 'paper', 'bath', 'inn'].includes(kind), seed);
      if (kind === 'tea' && side < 0) hearth(room);
      if ((kind === 'tea' || kind === 'inn') && side > 0) tea(room, id);
      if (kind === 'inn' && side === -1) sleeping(room);
      if (kind === 'silk') dyes(room.at(0, 0, 0.79, side * pi * 0.14));
      if (kind === 'bath') spring(room);
      if (kind === 'boat') boatyard(room);
      if (kind === 'paper') {
        table(room, 2.46, 1.58, 0.74);
        for (let j = 0; j < 3; j++) {
          const x = (j - 1) * 0.69;
          paperLamp(room.at(x, 1.085, 0), 0.226);
          room.post(x, 2.92, 0, 0.02, 1.34, ebony);
          paperLamp(room.at(x, 2.13, 0.01), 0.208);
        }
      }
      if (kind === 'bell') {
        room.post(0, 3.09, 0, 0.14, 1, brass, Skin.Brass);
        room.shape('taper', 0, 1.91, 0, 0.86, 1.68, 0.86, 0x807546, Skin.Brass);
        for (let j = 0; j < 5; j++) room.post(0, 1.08 + 0.1 * j, 0, 0.91 - j * 0.022, 0.036, brass, Skin.Brass);
        room.beam([-1.61, 1.48, -1.27], [1.61, 1.48, -1.27], 0.173, 0.173, red, Skin.Wood, 'spindle');
        for (const k of [-1, 1]) room.post(k, 2.51, -1.27, 0.025, 2.12, wood);
      }
      if (kind === 'wares' && side < 0) potteryWheel(room);
      else if (kind === 'books' && side < 0) {
        table(room, 1.78, 3.63, 0.542);
        writingDesk(room.at(0, 0.542, 0));
        room.box(1.37, 0.121, 0, 0.82, 0.178, 1.13, indigo, Skin.Brocade);
      } else if (kind === 'books' || kind === 'wares') {
        table(room, 1.78, 3.63, 0.76);
        for (let j = -2; j <= 2; j++)
          for (let k = 0; k < 3; k++) {
            const x = (k - 1) * 0.52,
              z = j * 0.6,
              color = glazes[(j + k + 8) % 6];
            if (kind === 'books') {
              room.box(x, 0.836, z, 0.38, 0.147, 0.48, color, Skin.Cloth);
              room.box(x, 0.913, z, 0.104, 0.012, 0.32, porcelain);
            } else vessel(room.at(x, 0.76, z), 0.145 + 0.043 * k, color, k % 2 === 0);
          }
      }
    }
    for (const v of [1.78, d - 2]) {
      const light = f.at(side * (w / 2 - 1.09), 2.72, v);
      light.post(0, 0.55, 0, 0.025, 0.71, ebony);
      lantern(light, 0.221);
    }
  }
  if (kind === 'shrine') altar(f.at(0, 0, d - 2.3), w * 0.74);
}
