import { type Fabric, type Frame, Skin, pi, wood, ebony, red, brass, slate } from './fabric';
import { baluster, lantern, paperLamp, roof, windowBay } from './carpentry';

// Landing pavilions stand below the protected promenade. The deck bears
// directly on paired piles. The long side with the open hatch faces the canal.
function landing(f: Frame, width: number, deck: number, shop: boolean) {
  const h = shop ? 2.67 : 3.24;
  const span = width * 0.5 - 0.16;
  const count = shop ? 4 : 3;
  f.box(0, -0.135, 0, width, 0.26, 3.54, wood, Skin.Timber);
  for (const e of [-1, 1]) {
    f.box(0, -0.32, 1.42 * e, width + 0.32, 0.23, 0.27, ebony);
    f.box(0, h - 0.14, 1.23 * e, width + 0.43, 0.22, 0.28, wood);
    f.box(0, h - 0.34, 1.29 * e, width + 0.45, 0.065, 0.16, red);
    for (let j = 0; j <= count; j++) {
      const u = span * ((j * 2) / count - 1);
      f.box(u, -0.5 * deck - 0.36, 1.38 * e, 0.206, deck + 1.24, 0.21, ebony);
      f.box(u, h * 0.5, 1.21 * e, 0.119, h, 0.135, 0x6c3523);
      f.box(u, h - 0.22, 1.43 * e, 0.146, 0.148, 1.09, wood);
      f.beam([u, h - 0.71, 1.19 * e], [u, h - 0.21, 1.81 * e], 0.085, 0.115, ebony);
      f.box(u, 0.167, 1.21 * e, 0.15, 0.064, 0.158, brass, Skin.Brass);
      if (j === count) continue;
      const x = u + span / count;
      if (e === 1 || (!shop && j === 1)) {
        f.box(x, 1.23, e * 1.19, width / count, 0.63, 0.12, 0x743929);
        windowBay(
          f.at(x, h * 0.54, e * 1.23, e === 1 ? pi : 0),
          width / count - 0.205,
          h * 0.58,
          0.67 + 0.39 * Math.sin(j * 7 + f.s),
        );
        f.box(x, 0.47, e * 1.179, width / count, 0.95, 0.092, wood, Skin.Timber);
      }
      if (e === -1) {
        f.box(x, h - 0.12, -1.5, 0.077, 0.095, 1.09, ebony);
        f.box(x, h - 0.36, -1.83, 0.022, 0.53, 0.018, ebony);
        paperLamp(f.at(x, h - 0.68, -1.83), 0.164 + 0.016 * (j % 2), j % 2 === 0);
        if (j % 2 === 0) {
          f.box(x, 0.63, -0.97, width / count - 0.22, 0.08, 0.71, wood);
          for (const k of [-1, 1]) {
            f.box(x + k * 0.42, 0.3, -0.94, 0.072, 0.61, 0.46, ebony);
            f.post(x + k * 0.34, 0.765, -1.08, 0.136, 0.18, 0xa9ac94, Skin.Ceramic);
          }
        }
      }
    }
    const end = f.at(e * span, 0, 0, (e * pi) / 2);
    windowBay(end.at(0, 1.51, 0), 2.31, 1.57, 0.53);
    end.box(0, 0.35, 0, 2.42, 0.71, 0.13, wood, Skin.Timber);
    end.box(0, h - 0.19, 0, 3.52, 0.28, 0.24, wood);
  }
  roof(f.at(0, h, 0), width + 1.42, 4.35, shop ? 0.78 : 1.31, 1, slate, shop ? 0.31 : 0.095);
  baluster(f.at(0, 0, -1.65), width - 0.16, 0.55, wood, 1.23);
}
export function moorings(city: Fabric) {
  const bank = city.parcel('Ferry steps and landings');
  landing(bank.at(-12.84, 1.29, 38.72, pi / 2), 8.21, 1.29, true);
  landing(bank.at(-11.68, 1.31, 83.42, pi / 2), 6.59, 1.31, false);
  landing(bank.at(13.69, 1.53, 92.85, -pi / 2), 5.93, 1.53, false);
  landing(bank.at(-11.13, 1.13, 119.38, pi / 2), 7.13, 1.13, true);
  // Wet coping and the sloping side strings, beside the covered berth.
  const steps = bank.at(-12.99, 0, 31.17);
  for (let i = 0; i < 9; i++) {
    const v = i * 0.311;
    const top = 0.16 + 0.136 * i;
    steps.box(0, top * 0.5, v, 2.21, top, 0.321, 0x754c35, Skin.Timber);
    steps.box(0, top - 0.041, v - 0.139, 2.29, 0.069, 0.08, 0xb57849);
  }
  steps.box(0, 1.135, 3.03, 2.47, 0.277, 1.02, ebony);
  for (const e of [-1, 1]) {
    const x = 1.086 * e;
    steps.beam([x, 0.12, -0.27], [x, 1.29, 2.66], 0.146, 0.18, wood);
    steps.post(x, 0.71, 2.99, 0.132, 2.27, ebony);
    steps.post(x, 1.83, 2.99, 0.16, 0.095, brass, Skin.Brass);
    lantern(steps.at(x, 2.041, 2.99), 0.139, 0);
  }
  // Rings of rope, square timber fenders and the edge planks under the lamps.
  const quay = bank.at(2.44, 0.8, 13, -pi / 2);
  for (let j = 0; j < 33; j++) {
    const x = (j - 16) * 0.241;
    quay.box(x, 0.012, 0.54, 0.232, 0.048, 1.44, j % 4 === 0 ? 0x694433 : 0x775645, Skin.Wood);
  }
  for (const h of [0.196, 0.502]) quay.box(0, h, -0.118, 7.91, 0.066, 0.077, 0x392422);
  for (let j = 0; j < 9; j++) {
    const x = (j - 4) * 0.957;
    quay.box(x, 0.31, -0.119, 0.081, 0.634, 0.082, ebony);
    quay.box(x, 0.637, -0.119, 0.098, 0.067, 0.102, brass, Skin.Brass);
    if (j % 3 !== 0) continue;
    quay.post(x, 0.34, 0.017, 0.113, 0.74, wood);
    for (let i = 0; i < 5; i++) quay.post(x, 0.24 + i * 0.058, 0.017, 0.137, 0.047, 0xb79662, Skin.Cloth);
  }
  quay.box(0, -0.138, 0.31, 8.21, 0.29, 1.12, wood);
  for (let j = 0; j < 6; j++) {
    quay.box((j - 2.5) * 1.47, -0.61, 0.019, 0.18, 1.41, 0.19, ebony);
    quay.beam([(j - 2.5) * 1.47, -0.83, 0.91], [(j - 2.5) * 1.47, -0.22, -0.21], 0.137, 0.173, wood);
  }
}
