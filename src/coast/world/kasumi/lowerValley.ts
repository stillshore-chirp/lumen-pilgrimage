import { type Fabric, Frame, type Point, Skin, wood, ebony, brass, red, slate, pi } from './fabric';
import { distantHouse, lantern, roof } from './carpentry';
import { bank, TOWN } from './kasumiLayout';

// Downstream of the walking boundary the canal turns behind a rocky spur.
// Looking back from the market, water and lights remain visible under the toll house.
function customsArch(f: Frame) {
  const span = 11.3,
    rise = 6.29;
  const point = (i: number, d: number, dr = 0): Point => {
    const a = (pi * i) / 30;
    return [(span + dr) * Math.cos(a), 0.82 + (rise + dr) * Math.sin(a), d];
  };
  for (let i = 0; i < 30; i++) {
    const tint = [0x837668, 0x726758, 0x87826e, 0x65645c][i % 4];
    const a = point(i, -2.41),
      b = point(i + 1, -2.41);
    f.face(a, b, point(i + 1, 2.41), point(i, 2.41), 0x524d46, Skin.Rock);
    for (const e of [-1, 1]) {
      const z = e * 2.41;
      const A = point(i, z),
        B = point(i + 1, z);
      f.face(A, B, [B[0], 8.28, z], [A[0], 8.28, z], 0x817667, Skin.Stone);
      f.face(
        point(i, z * 1.017),
        point(i + 1, z * 1.017),
        point(i + 1, z * 1.017, 0.9),
        point(i, z * 1.017, 0.9),
        tint,
        Skin.Rock,
      );
    }
  }
  f.box(0, 8.35, 0, 40, 0.55, 5.68, 0x706450, Skin.Stone);
  for (const e of [-1, 1]) {
    // End walls wrap around the outside of the opening.
    f.box(e * 15.65, 3.33, 0, 8.72, 9.9, 5.1, 0x72695b, Skin.Stone);
    f.box(e * 10.79, 0.05, 0, 1.94, 1.64, 5.04, 0x494238, Skin.Stone);
    f.box(0, 9.17, e * 2.13, 36, 0.15, 0.2, red);
    f.box(0, 11.84, e * 1.85, 36, 0.37, 0.35, wood);
    for (let i = -5; i <= 5; i++) {
      f.post(i * 3.31, 10.22, e * 1.87, 0.18, 3.29, red);
      f.box(i * 3.31, 11.65, e * 1.97, 0.96, 0.24, 1.17, ebony);
      if (i < 5) {
        const x = (i + 0.5) * 3.31;
        f.post(x, 11.44, e * 1.86, 0.034, 0.81, brass, Skin.Brass);
        lantern(f.at(x, 10.82, e * 1.86), 0.303, 0);
      }
    }
  }
  roof(f.at(0, 12, 0), 38, 7.16, 2.7, 1);
  for (const side of [-1, 1]) {
    const end = f.at(side * 16.71, 8.58, 0);
    distantHouse(end, 6.55, 7.18, 2, 3.83, true);
    roof(end.at(0, 7.89, 0), 9.33, 9.91, 2.91, 2);
  }
}

function pine(f: Frame, h: number) {
  f.shape('taper', 0, h * 0.34, 0, h * 0.047, h * 0.89, h * 0.047, 0x36291d);
  for (let i = 0; i < 5; i++) {
    const k = i * 2.41,
      v = (1 - i * 0.14) * h * 0.159;
    const x = Math.cos(k) * v,
      z = Math.sin(k) * v,
      y = (0.48 + 0.096 * i) * h;
    f.beam([0, y - h * 0.124, 0], [x, y, z], 0.18, 0.18, wood, Skin.Wood, 'branch');
    f.shape('rock', x, y, z, v * 1.56, h * 0.122, v * 1.41, 0x304433, Skin.Leaf, 0.83 + i * 0.044, k);
  }
}

export function lowerValley(city: Fabric) {
  const arch = city.parcel('Gallery over the lower channel').at(-6, 0, -83, pi);
  customsArch(arch);
  const piers = city.parcel('Warehouse quays');
  for (const e of [-1, 1]) {
    const x = bank(e, -40);
    for (let j = 0; j < 9; j++) {
      const s = -24 - j * 14.16;
      if (j === 4) continue;
      const quay = piers.at(x + e * (10.73 + 1.45 * Math.cos(j * 2)), TOWN.quay, s, (-e * pi) / 2);
      const n = 1 + ((j * 5 + (e > 0 ? 2 : 0)) % 3);
      distantHouse(quay, 11.83, 10.8, n, 3.84, j < 2 || j === 6);
      quay.box(0, 2.8, -5.67, 12.4, 0.23, 1.9, ebony);
      roof(quay.at(0, 2.95, -5.67), 13, 2.61, 0.74, 0);
      for (const side of [-1, 1]) {
        quay.post(side * 5.29, 1.51, -6, 0.153, 3.08, wood);
        quay.post(side * 4.47, 2.25, -6.27, 0.246, 0.95, 0xff9d59, Skin.Paper);
        quay.glow(side * 4.47, 2.25, -6.55, 3.71, 0.93);
      }
      if (j % 2 === 0) pine(piers.at(x + e * 2.9, TOWN.quay, s + 1.32), 5.6 + (j % 3) * 1.34);
      const lamp = piers.at(x + e * 0.29, TOWN.quay, s - 3.6);
      lamp.post(0, 1.05, 0, 0.137, 2.14, ebony);
      lantern(lamp.at(0, 2.33, 0), 0.29, 0);
      lamp.shape('taper', 0, 2.86, 0, 0.57, 0.256, 0.57, slate);
    }
  }
  const valley = city.parcel('Lower gorge');
  valley.box(-6, -1.14, -165, 104, 5, 4, 0x4f473a, Skin.Rock);
  const rand = city.random;
  // Overlapping layers of split rock and planted outcrops hide the end of the sheet.
  for (let i = -9; i <= 9; i++) {
    const x = -6 + i * 9.1,
      s = -163 + 12 * Math.cos(i * 0.37) + 3.83 * Math.sin(i);
    const H = 9 + Math.abs(i) * 3.3 + 6 * Math.sin(i * 1.7);
    const face = valley.at(x, 0, s);
    face.shape('rock', 0, -4, -6, 18, H + 8, 24, 0x584e3f, Skin.Rock);
    face.shape('taper', 0, H * 0.4, 0, 8, H * 1.18, 9, 0x837362, Skin.Rock);
    for (let j = 0; j < 5; j++) {
      const top = H * (0.51 + rand() * 0.37);
      const ledge = face.at((rand() - 0.5) * 11, 0, 5 + rand() * 5);
      ledge.shape('rock', 0, top * 0.38, 0, 2.64 + rand() * 2, top * 0.79, 5, 0x696358, Skin.Rock, 0.6 + 0.45 * rand());
      if (j % 2 === 0) pine(ledge.at(0, top * 0.76, 0), 4.1 + rand() * 6.9);
    }
    if (i % 3 === 0) distantHouse(face.at(0, H - 0.23, 0, pi), 8.2, 7.84, 2, 3.79);
  }
  for (const e of [-1, 1]) {
    const cliff = city.parcel('Valley terraces ' + e);
    for (let i = 0; i < 19; i++) {
      const x = e * (36 + rand() * 44),
        s = -74 - i * 6.4;
      const h = 13 + rand() * 24;
      cliff.shape('taper', x, h * 0.37, s, 11, h * 1.25, 12, 0x6c5c49, Skin.Rock);
      if (i % 3 === 1) distantHouse(cliff.at(x, h - 0.43, s, pi + e * 0.41), 10.5, 9.17, 3, 4.02);
      else pine(cliff.at(x, h - 0.53, s), 5 + rand() * 9);
    }
  }
}
