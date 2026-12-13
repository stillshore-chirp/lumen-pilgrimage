import { BELL, GALLERY, CHIME, CHIME_POSITION, HOUSES, TOWN as t, street, type House } from './kasumiLayout';
import { type Fabric, type Point, Frame, Skin, pi, wood, ebony, brass, red, slate } from './fabric';
import { baluster, paperLamp, roof, windowBay } from './carpentry';
import { pavilions } from './pavilions';
import { servicePorch } from './keepsakes';
import { furnish } from './workshops';

const paints = {
  tea: 0x376050,
  silk: 0x753455,
  inn: 0x3c4d6a,
  boat: 0x2d5866,
  shrine: 0xab351b,
  bell: 0x7d341e,
  paper: 0xa44527,
  books: 0x394954,
  bath: 0x31576e,
  wares: 0x566d6c,
};

function lowerBay(f: Frame, detail: Frame, w: number, opening: boolean, c: number) {
  if (opening) {
    // High transom and a knee wall with a clear vista between the two.
    f.box(0, 0.43, 0, w, 0.86, 0.22, wood, Skin.Timber);
    f.box(0, 0.91, 0, w + 0.03, 0.12, 0.36, 0x986140);
    f.box(0, 2.98, 0, w, 0.92, 0.18, wood);
    windowBay(f.at(0, 2.85, 0), w - 0.15, 0.51, c, detail.at(0, 2.85, 0));
    for (let i = 1; i <= 4; i++) {
      const x = (i - 2.5) * w * 0.205;
      f.box(x, 1.75, 0, 0.069, 1.6, 0.08, ebony);
    }
  } else {
    f.box(0, 1.75, 0, w, 3.5, 0.15, 0x8d664a, Skin.Timber);
    for (const sign of [-1, 1]) {
      windowBay(f.at(0, 1.76, sign * 0.115), w - 0.2, 1.86, c, detail.at(0, 1.76, sign * 0.115));
    }
  }
  for (const sign of [-1, 1]) f.box(w * 0.5 * sign, 1.8, 0, 0.19, 3.6, 0.27, ebony);
  f.box(0, 0.16, 0, w, 0.31, 0.26, ebony);
  f.box(0, 3.31, 0, w, 0.225, 0.31, wood);
}

function shop(f: Frame, near: Frame, h: House, id: number) {
  const { span: w, depth: d } = h;
  const shade = paints[h.kind],
    sacred = h.kind === 'shrine',
    beam = sacred ? red : wood;
  const rng = f.fabric.random;
  f.box(0, 0.002, d / 2, w, 0.045, d, 0x946646, Skin.Timber);
  f.box(0, t.ceiling + 0.18, d / 2, w + 0.5, 0.36, d + 0.48, 0x5a3e2c, Skin.Timber);
  for (const e of [-1, 1]) {
    const edge = f.at((w * e) / 2, 0, d * 0.5, e * pi * 0.5),
      fine = near.at((w * e) / 2, 0, d * 0.5, e * pi * 0.5);
    for (let k = -1; k <= 1; k++)
      lowerBay(
        edge.at((k * d) / 3, 0, 0),
        fine.at((k * d) / 3, 0, 0),
        d / 3,
        k === 0 && !sacred,
        0.21 + rng() * 0.35,
      );
    const L = w / 2 - t.door,
      count = Math.ceil(L / 3.4),
      span = L / count;
    for (let j = 0; j < count; j++) {
      const x = e * (t.door + span * (j + 0.5));
      lowerBay(f.at(x, 0, 0), near.at(x, 0, 0), span, j === 0 || sacred, 0.45 + 0.42 * rng());
      lowerBay(f.at(x, 0, d), near.at(x, 0, d), span, h.through && j === count - 1, 0.18 + 0.31 * rng());
    }
    // Keep the whole fitting above a jump. It never changes the walkable space.
    f.box(e * 2.1, 3.57, -0.27, 0.086, 0.091, 0.68, ebony);
    paperLamp(f.at(e * 2.1, 3.325, -0.417), 0.145);
    for (const v of [0, d]) {
      f.box(e * t.door, 1.74, v, 0.24, 3.49, 0.29, beam);
      f.box(e * t.door, 0.15, v, 0.32, 0.3, 0.37, 0x777069, Skin.Stone);
      near.box(e * t.door, 2.59, v, 0.27, 0.061, 0.31, brass, Skin.Brass);
    }
    const panel = near.at(e * (t.door + 0.4), 2.25, -0.22);
    panel.box(0, 0.79, 0, 0.78, 0.058, 0.21, ebony);
    panel.box(0, 0, 0, 0.68, 1.58, 0.048, shade, Skin.Brocade);
    for (const sign of [-1, 1]) panel.box(0, sign * 0.726, -0.03, 0.68, 0.04, 0.025, 0xe4be7d, Skin.Cloth);
    for (let i = 0; i < 6; i++)
      panel
        .at(0, 0, 0)
        .beam(
          [0, 0, -0.037],
          [0.22 * Math.cos((i * pi) / 3), 0.22 * Math.sin((i * pi) / 3), -0.037],
          0.052,
          0.025,
          0xe5cfad,
          Skin.Cloth,
        );
  }
  if (h === CHIME) {
    // The sound source is on the eave, clear of the opening and its sign.
    const bell = near.at(h.s - CHIME_POSITION.s, 0, CHIME_POSITION.x - h.x);
    const y = CHIME_POSITION.height;
    bell.box(0, y + 0.197, 0.3, 0.061, 0.058, 0.83, ebony);
    bell.post(0, y + 0.05, 0, 0.009, 0.33, brass, Skin.Brass);
    bell.shape('round', 0, y, 0, 0.098, 0.092, 0.098, 0x739795, Skin.Ceramic);
    bell.post(0, y - 0.048, 0, 0.096, 0.026, brass, Skin.Brass);
    bell.post(0, y - 0.098, 0, 0.021, 0.074, brass, Skin.Brass);
    bell.box(0, y - 0.194, 0, 0.051, 0.132, 0.011, 0xdbcec4, Skin.Cloth);
  }
  if (!h.through) f.box(0, 1.7, d, 2 * t.door, 3.5, 0.18, 0x7e5037, Skin.Timber);
  for (const v of [0, d]) {
    f.box(0, 3.09, v, 2 * t.door, 0.88, 0.27, beam);
    f.box(0, t.lintel + 0.1, v, 3.47, 0.2, 0.44, ebony);
    f.box(0, 3.43, v, w + 0.83, 0.29, 0.55, beam);
  }
  for (let i = 0; i < Math.ceil(d / 0.64); i++) {
    const v = ((i + 0.5) * d) / Math.ceil(d / 0.64);
    near.box(0, 3.455, v, w + 0.86, 0.18, 0.149, ebony);
  }
  for (const sign of [-1, 1]) {
    for (let k = 0; k < 5; k++) {
      const a = k * 0.124;
      near.box(sign * (w * 0.5 - a), 3.05 + a, 0, 0.21, 0.122, 0.41 + a, beam);
    }
  }
  const pitch = h.kind === 'inn' ? 4.4 : 3.98;
  // Set back the mountain side of the library to open the view below the link.
  const archive = h.kind === 'books' && h.side < 0;
  const upperDepth = archive ? d - 5 : d;
  for (let level = 1; level < h.levels; level++) {
    const Y = pitch * level;
    const a = w - level * 0.4,
      b = upperDepth - level * 0.46;
    const mid = f.at(0, Y, upperDepth / 2);
    // Inns have a taller storey. Close the interstitial space between
    // the ground-floor ceiling and the sill below the first balcony.
    if (level === 1 && h.kind === 'inn') mid.box(0, -0.276, 0, w, 0.586, d, wood, Skin.Timber);
    mid.box(0, pitch * 0.48, 0, a, pitch, b, 0x77533c, Skin.Timber);
    for (let k = 0; k < 4; k++) {
      const length = k % 2 ? b : a,
        depth = k % 2 ? a : b;
      const upper = mid.at(0, 0, 0, (k * pi) / 2).at(0, 0, -depth * 0.5);
      const n = Math.max(2, Math.round(length / 3.6));
      for (let j = 0; j < n; j++) {
        const x = length * ((j + 0.5) / n - 0.5);
        windowBay(upper.at(x, pitch * 0.48, -0.073), length / n - 0.53, pitch * 0.47, 0.18 + rng() * 0.65);
        upper.box(x + length / (2 * n), pitch / 2, -0.06, 0.21, pitch, 0.29, ebony);
        if (k === 0 && (j + id) % 2 === 0) {
          upper.box(x, 3.53, -0.34, 0.07, 0.11, 0.82, ebony);
          upper.post(x, 3.454, -0.65, 0.035, 0.112, ebony);
          upper.post(x, 3.09, -0.65, 0.149, 0.67, 0xffac5a, Skin.Paper);
          upper.glow(x, 3, -0.65, 2.47, 0.91);
        }
      }
      upper.box(0, 0.41, -0.2, length, 0.18, 0.81, wood);
      upper.box(0, pitch - 0.35, -0.08, length + 0.35, 0.24, 0.41, beam);
      if (k === 1 || k === 3) {
        upper.box(0, 0.66, -0.31, length, 0.14, 0.54, red);
        for (const sign of [-1, 1]) {
          const u = sign * (length * 0.5 - 0.58);
          upper.box(u, 3.4, -0.52, 0.162, 0.14, 1.14, wood);
          upper.post(u, 2.941, -0.83, 0.16, 0.819, 0xffbb6a, Skin.Paper);
          upper.glow(u, 2.904, -0.87, 2.27, 0.75);
        }
      }
      if (k === 0) baluster(upper.at(0, 0.45, -0.55), length, 0.68, beam, 1.16);
    }
    const skirt = level === 1 ? d : upperDepth;
    roof(f.at(0, Y - 0.16, skirt * 0.5), a + 3, skirt - level * 0.46 + 3, 1.16, 1, 0x2f3b3e);
  }
  const top = h.levels * pitch;
  roof(
    f.at(0, top - 0.08, upperDepth / 2),
    archive ? w - 1.08 : w + 2.94,
    upperDepth + (archive ? 0.46 : 2.88),
    archive ? 0.75 : sacred ? 5.68 : h.side < 0 && h.s === 80 ? 1.75 : h.levels > 2 ? 4 : 3.27,
    2,
  );
  f.box(0, top - 0.34, upperDepth * 0.5, w + 0.62, 0.41, upperDepth + 0.56, ebony);
  for (const e of [-1, 1]) {
    for (let j = 0; j <= Math.floor(w / 1.55); j++) {
      const u = (j / Math.floor(w / 1.55) - 0.5) * w;
      const v = e < 0 ? 0 : d;
      near.beam([u, 2.98, v], [u, 3.62, v + e * 0.94], 0.127, 0.142, beam);
      near.box(u, 3.6, v + e * 0.94, 0.185, 0.15, 0.173, brass, Skin.Brass);
    }
  }
  if (sacred) {
    for (const sign of [-1, 1]) {
      f.box(sign * 1.5, 3.75, -1.2, 0.24, 0.51, 2.96, red);
      f.beam([sign * 3.5, 3.92, -2.1], [0, 6.54, -2.1], 0.45, 0.51, red);
      f.beam([sign * 3.5, 4.23, -2.12], [0, 6.85, -2.12], 0.24, 0.57, brass, Skin.Brass);
    }
    roof(f.at(0, 3.77, -1), 8.8, 4.9, 2.65, 2);
  }
}

function belfry(f: Frame) {
  const vermilion = 0xa44b28;
  for (let j = 0; j < 3; j++) {
    const start = 10 + j * 10,
      half = 3.2 - j * 0.41;
    for (const k of [-1, 1])
      for (const l of [-1, 1]) {
        const x = k * half,
          z = l * half;
        // Seat each upper column on the frame below the tiles.
        f.post(x, start + 3.76, z, 0.34, 12.88, vermilion);
        f.post(x, start + 8.78, z, 0.52, 0.4, brass, Skin.Brass);
        f.box(x, start + 9, z, 2.4, 0.5, 1.11, red);
        f.box(x, start + 9.52, z, 1.4, 0.48, 3.16, wood);
      }
    for (let k = 0; k < 4; k++) {
      const side = f.at(0, start, 0, (k * pi) / 2).at(0, 0, -half);
      // Brackets carry the corner cantilevers; a lattice screens each bell.
      for (let u = -4; u <= 4; u++) {
        const X = ((half + 0.41) * u) / 4;
        side.box(X, 8.89, -0.45, 0.176, 0.29, 1.49, wood);
        side.box(X, 9.23, -0.98, 0.46, 0.418, 0.33, vermilion);
        side.box(X, 9.57, -1.199, 0.21, 0.33, 1.49, wood);
        if (Math.abs(u) <= 3) side.box(X, 5.53, -0.09, 0.113, 4.13, 0.126, 0x8f391e);
      }
      for (const v of [3.8, 4.2, 6.64, 7.26]) side.box(0, v, -0.07, 2 * half, 0.117, 0.137, 0xb35629);
      side.box(0, 2.23, -0.29, 2 * half + 2, 0.34, 1.5, 0x934124);
      side.box(0, 7.71, 0, half * 2 + 1, 0.43, 0.62, wood);
      side.box(0, 2.55, 0, half * 2, 0.31, 0.48, vermilion);
      side.box(0, 8.65, 0, half * 2 + 2.7, 0.62, 0.78, red);
      baluster(side.at(0, 2.635, -0.87), half * 2 + 1.7, 1.22, red, 0.81);
      for (const e of [-1, 1]) {
        side.beam([e * half, 7.3, 0], [e * (half - 1.6), 8.7, 0], 0.32, 0.41, vermilion);
        side.post(half * e * 0.81, 6.88, 0, 0.18, 1.28, 0xff984a, Skin.Paper, 0.54);
        side.post(half * e * 0.81, 7.52, 0, 0.041, 0.4, ebony);
        side.glow(half * e * 0.81, 6.88, 0, 3.79, 0.37);
        side.box(e * half * 0.65, 4.98, -0.17, 0.17, 4.86, 0.17, vermilion);
        side.box(e * half * 0.56, 6.81, -0.29, half * 0.85, 0.12, 0.42, red);
        side.box(e * half * 0.74, 3.11, -0.68, 0.16, 0.97, 0.22, brass, Skin.Brass);
        side.box(e * half * 0.74, 3.48, -0.78, 0.187, 0.36, 0.29, 0xff984b, Skin.Paper, 0.81);
        side.glow(e * half * 0.74, 3.46, -0.96, 3.6, 0.87);
        side.beam([e * half, 2.33, -0.39], [e * half, 1.31, 0.31], 0.247, 0.22, red);
      }
    }
    f.box(0, start + 2.41, 0, half * 2 + 2, 0.45, half * 2 + 2, wood);
    roof(
      f.at(0, start + 9.78, 0),
      half * 2 + (j === 2 ? 6.87 : 1.1),
      half * 2 + (j === 2 ? 6.87 : 1.1),
      j === 2 ? 4.85 : 0.86,
      2,
    );
    f.shape('taper', 0, start + 5.49, 0, 1.21, 3.28, 1.21, 0x71502c, Skin.Brass);
    f.post(0, start + 3.93, 0, 1.29, 0.25, brass, Skin.Brass);
    f.box(0, start + 7.78, 0, half * 2 + 0.38, 0.5, 0.71, wood);
    f.box(0, start + 7.83, 0, 0.49, 0.46, half * 2 + 0.48, red);
    f.post(0, start + 7.4, 0, 0.16, 1.2, brass, Skin.Brass);
  }
  f.post(0, 45.74, 0, 0.115, 6.93, brass, Skin.Brass);
  for (let j = 0; j < 9; j++) f.post(0, 44.28 + j * 0.39, 0, 0.66 - j * 0.046, 0.16, brass, Skin.Brass);
}

export function buildMachiya(city: Fabric) {
  HOUSES.forEach((h, i) => {
    const y = street(h.s),
      angle = (-h.side * pi) / 2;
    const center: [number, number, number] = [
      h.x + (h.side * h.depth) / 2,
      y + 2,
      h.s + (h.side ? 0 : h.depth / 2),
    ];
    const shell = city.parcel('Street ' + Math.floor(h.s / 45)).at(h.x, y, h.s, angle);
    const fine = city.parcel(h.name + ' joinery', 43, center).at(h.x, y, h.s, angle);
    shop(shell, fine, h, i);
    if (h.side) servicePorch(fine.at(0, 0, h.depth), i, paints[h.kind]);
    furnish(city.parcel(h.name, 53, center).at(h.x, y, h.s, angle), h, i);
  });
  // The riverside reading room rests on the tie beams of the archive.
  pavilions(city);
  const reading = city.parcel('Covered link').at(-19.12, 0.96, 102);
  for (const z of [-4, 0, 4]) {
    reading.box(-2.3, 9.93, z, 9.84, 0.62, 0.49, wood);
    reading.beam([-3.47, 5.23, z], [2.12, 9.81, z], 0.44, 0.49, ebony);
  }
  reading.box(0, 15.79, 0, 6.28, 11.76, 9.3, wood);
  for (const y of [11.96, 15.65, 19.5]) {
    windowBay(reading.at(0, y, -4.71), 6.13, 2.55, 0.63);
    for (const z of [-3, 0, 3]) windowBay(reading.at(3.19, y, z, -pi / 2), 2.69, 2.28, 0.69);
  }
  // The binding room and the reading gallery share an outside stair.
  for (let level = 0; level < 2; level++) {
    const dir = level === 0 ? 1 : -1;
    const base = reading.at(0, 10.23 + level * 3.78, -7.19);
    for (let i = 0; i < 19; i++) {
      const u = (i - 9) * 0.307 * dir;
      const y = ((i + 1) * 3.78) / 19;
      base.box(u, y - 0.074, 0, 0.317, 0.143, 1.36, wood);
      if (i % 3 === 0) base.box(u, y + 0.41, -0.621, 0.079, 0.93, 0.083, red);
    }
    for (const z of [-0.61, 0.61]) base.beam([-dir * 2.92, -0.114, z], [dir * 2.92, 3.67, z], 0.162, 0.211, ebony);
    base.beam([-dir * 2.92, 0.993, -0.61], [dir * 2.92, 4.773, -0.61], 0.091, 0.126, red);
    for (const k of [-1, 1]) {
      if (level === 1 && k < 0) continue;
      const deck = base.at(k * dir * 3.17, k < 0 ? 0 : 3.78, 0);
      deck.box(0, -0.074, 0.66, 0.72, 0.177, 2.78, wood);
      deck.beam([0, -0.087, -0.56], [0, -1.21, 1.27], 0.128, 0.146, ebony);
    }
  }
  // Deep eaves, a triangular bargeboard and an open verandah over the bindery.
  for (const y of [10.23, 14.01, 17.79]) {
    const sill = reading.at(0, y, -5.23);
    sill.box(0, 0, 0.13, 7.9, 0.33, 1.53, ebony);
    sill.box(0, 3.78, 0, 7.13, 0.22, 1.93, wood);
    baluster(sill.at(0, 0.136, -0.54), 7.38, 0.82, red, 0.63);
    for (let j = -3; j <= 3; j++) {
      const x = j * 1.19;
      sill.box(x, 1.99, 0, 0.153, 4.14, 0.195, wood);
      sill.box(x, 3.57, 0, 0.41, 0.265, 0.78, red);
      sill.box(x, 3.76, 0, 0.64, 0.15, 1.04, brass, Skin.Brass);
      sill.beam([x, -1, 1.22], [x, -0.07, -0.34], 0.156, 0.213, wood);
      if (j % 2 === 0) {
        sill.post(x, 3.12, -0.23, 0.148, 0.688, 0xffb666, Skin.Paper);
        sill.post(x, 3.445, -0.23, 0.02, 0.37, ebony);
        sill.glow(x, 3.12, -0.44, 2.83, 0.81);
      }
    }
    for (const dir of [-1, 1]) {
      const flank = reading.at(dir * 3.29, y, 0, -dir * pi * 0.5);
      flank.box(0, 0, 0, 10.74, 0.29, 1.68, wood);
      baluster(flank.at(0, 0.12, 0.68), 10.54, 0.86, red, 0.72);
      for (let i = -2; i <= 2; i++) {
        const u = i * 2.2;
        flank.box(u, 1.97, 0.35, 0.19, 4, 0.22, wood);
        flank.beam([u, -1, -0.75], [u, 0, 0.53], 0.22, 0.21, wood);
      }
    }
    if (y < 17) roof(reading.at(0, y + 3.78, 0), 9.28, 12.68, 1.07, 1);
  }
  roof(reading.at(-0.37, 21.63, 0), 12.09, 13.06, 4.15, 2);
  const pediment = reading.at(-0.37, 21.89, -5.28);
  for (const side of [-1, 1]) {
    pediment.face([0, 0, 0], [side * 3.75, 0, 0], [0, 3.26, 0], [0, 3.26, 0], wood, Skin.Timber);
    for (const y of [-0.14, 0.11, 0.38]) {
      let start: Point = [0, 3.31 + y, -0.16];
      for (let j = 1; j <= 7; j++) {
        const v = j / 7;
        const end: Point = [side * 4.35 * v, y + 3.31 * (1 - v) ** 1.45, -0.16];
        pediment.beam(start, end, 0.23, 0.31, y < 0 ? ebony : slate);
        start = end;
      }
    }
    for (let j = 1; j <= 5; j++) {
      const h = 3.21 - 0.531 * j;
      pediment.box(j * side * 0.622, h * 0.5, -0.11, 0.145, h, 0.176, ebony);
    }
  }
  for (const sign of [-1, 1]) {
    pediment.face(
      [0, 3.31, 0],
      [sign * 3.89, 0, 0],
      [sign * 3.89, 0, 2.8],
      [0, 3.31, 5.83],
      slate,
      Skin.Tile,
      1,
      4,
      3.3,
    );
    pediment.beam([sign * 3.77, 0, 0], [sign * 3.77, 0, 2.82], 0.223, 0.21, wood);
  }
  pediment.beam([0, 3.31, 0], [0, 3.31, 6.07], 0.31, 0.37, slate);
  roof(reading.at(-0.37, 21.46, -5.24), 11.16, 3.51, 1.31, 2, slate, 0.27);
  pediment.post(0, 1.62, -0.13, 0.173, 3.61, red);
  pediment.box(0, 0.02, 0, 8.49, 0.29, 0.98, ebony);
  const { west, east, deck, s } = GALLERY;
  const span = east - west;
  const walk = city.parcel('Covered link').at((east + west) / 2, deck, s);
  walk.box(0, -0.19, 0, span, 0.38, 2.44, ebony);
  const porch = walk.at(span / 2 - 1.9, 0, 1.47);
  porch.box(0, -0.24, 0, 5.2, 0.48, 1.95, wood);
  for (const x of [-3.1, -1.6, -0.6]) {
    const at = span / 2 + x;
    walk.beam([at, -3, 2.8], [at, -0.32, -1], 0.34, 0.34, ebony);
    walk.box(at, -0.47, 0.95, 0.32, 0.39, 4.57, red);
  }
  for (const side of [-1, 1]) {
    for (const end of [-1, 1]) {
      walk.box(end * (span / 2 - 0.48), -0.29, side * 0.79, 2.7, 0.54, 0.42, red);
      walk.beam(
        [end * (span / 2 - 0.24), -0.41, side * 0.79],
        [end * (span / 2 - 1.89), -0.98, side * 0.79],
        0.25,
        0.29,
        wood,
      );
    }
    walk.box(0, -0.91, side * 0.79, span - 3, 0.32, 0.32, ebony);
    for (let j = -4; j <= 4; j++) walk.box(j * 2.11, -0.59, side * 0.79, 0.2, 0.53, 0.24, wood);
    baluster(walk.at(0, 0, side * 1.09), span, 0.95, red, 1.41);
    for (let i = -4; i <= 4; i++) {
      const x = (i * (span - 0.84)) / 8;
      walk.post(x, 1.26, side * 1.09, 0.101, 2.52, wood);
      walk.box(x, 2.31, side * 1.13, 0.13, 0.12, 0.42, wood);
      walk.post(x, 2.01, side * 1.22, 0.159, 0.44, 0xff9a59, Skin.Paper);
      walk.glow(x, 2.01, side * 1.32, 1.9, 0.73);
    }
  }
  for (const side of [-1, 1]) walk.box(0, 2.48, side * 1.09, span, 0.18, 0.22, ebony);
  belfry(city.parcel('Pagoda').at(BELL.x + BELL.depth * 0.5, street(BELL.s), BELL.s));
}
