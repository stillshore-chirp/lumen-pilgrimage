import { type Fabric, type Frame, Skin, ebony, wood, red, slate, pi } from './fabric';
import { baluster, roof, windowBay } from './carpentry';

// A hall set across the ridge of the main building. A deep eave
// shelters the entire width of the south balcony, not just its doors.
function chamber(f: Frame, w: number, d: number, pitch: number, courses: number, rise: number, crown = 0.045) {
  f.box(0, -0.12, 0, w + 0.51, 0.53, d + 0.46, ebony);
  for (let i = 0; i < courses; i++) {
    const story = f.at(0, i * pitch, 0);
    story.box(0, pitch * 0.5, 0, w, pitch, d, 0x593324, Skin.Timber);
    for (let k = 0; k < 4; k++) {
      const a = k % 2 ? d : w,
        b = k % 2 ? w : d;
      const wall = story.at(0, 0, 0, k * pi * 0.5).at(0, 0, -b * 0.5);
      const bays = Math.ceil(a / 3.15);
      for (let j = 0; j < bays; j++) {
        const x = a * ((j + 0.5) / bays - 0.5);
        windowBay(
          wall.at(x, pitch * 0.51, -0.068),
          a / bays - 0.42,
          pitch * 0.59,
          0.11 + 0.81 * (0.5 + 0.5 * Math.cos(i * 7.2 + f.x + j * 1.66 + k)),
        );
        wall.box(x - (a / bays) * 0.5, pitch * 0.5, -0.11, 0.19, pitch, 0.21, red);
        if (k === 0 || k === 1) {
          const edge = x - (0.5 * a) / bays;
          wall.box(edge, pitch - 0.52, -0.825, 0.136, 0.16, 1.58, wood);
          wall.box(edge, pitch - 0.91, -1.4, 0.041, 0.77, 0.043, ebony);
          wall.box(edge, pitch - 1.17, -1.4, 0.284, 0.58, 0.29, 0xffad6a, Skin.Paper, 0.96);
          wall.glow(edge, pitch - 1.22, -1.6, 2.42, 0.82);
          wall.box(edge, pitch - 0.91, -1.4, 0.322, 0.061, 0.36, ebony);
          wall.box(edge, pitch - 1.49, -1.4, 0.322, 0.081, 0.36, ebony);
        }
      }
      wall.box(0, 0.18, -0.45, a + 2.13, 0.22, 1.62, ebony);
      baluster(wall.at(0, 0.27, -1.14), a + 2.32, 0.73, wood, 0.93);
      wall.box(0, pitch - 0.39, -0.19, a + 1, 0.33, 0.55, wood);
    }
    roof(story.at(0, pitch - 0.14, 0), w + 4.29, d + 3.42, i === courses - 1 ? rise : 1.43, 2, slate, crown);
  }
}
// Watch huts climb the two rock shoulders above the cut. Their front
// galleries turn with the slope, leaving a straight sightline to the fire.
function gateVillage(city: Fabric) {
  const f = city.parcel('Riverside watch houses');
  for (const [x, s, y, levels, turn] of [
    [-10.36, 141.2, 9.91, 1, -0.12],
    [-10.32, 152.81, 13.6, 2, 0.21],
    [-9.62, 162.49, 16.21, 1, 0.14],
    [13.31, 152.66, 12.61, 2, 0.05],
    [13.13, 161.93, 16.42, 3, -0.23],
  ]) {
    const deck = f.at(x, y, s, turn);
    deck.shape('rock', 0, -0.58 * y, 0, 2.32, 0.67 * y, 5.34, 0x5c5142, Skin.Rock, 0.81, s);
    deck.box(0, -y * 0.51, 0, 3.62, y, 5.14, 0x655643, Skin.Stone);
    deck.box(0, -0.23, 0, 4.73, 0.47, 6.11, ebony);
    const sign = -Math.sign(x);
    for (const z of [-2.61, 0, 2.61]) {
      deck.beam([sign * 1.31, -3.43, z * 0.89], [sign * 2.78, -0.12, z], 0.24, 0.28, wood);
      deck.box(sign * 1.71, -0.17, z, 2.62, 0.24, 0.36, wood);
    }
    for (let j = 0; j < levels; j++) {
      const floor = deck.at(0, 3.02 * j, 0);
      floor.box(0, 1.48, 0, 3.83, 3.08, 5.42, 0x4c3426, Skin.Timber);
      for (let k = 0; k < 4; k++) {
        const wall = floor.at(0, 0, 0, (k * pi) / 2).at(0, 0, k % 2 ? -1.93 : -2.72);
        const span = k % 2 ? 5.42 : 3.83;
        for (const e of [-1, 1]) {
          windowBay(
            wall.at(e * span * 0.24, 1.39, -0.05),
            span * 0.39,
            1.49,
            0.62 + 0.49 * Math.sin(e + x * 3 + j * 2 + k),
          );
          wall.box(e * span * 0.46, 1.48, -0.153, 0.148, 3, 0.29, red);
          if (k === 0 || (k === sign + 2 && e < 0)) {
            wall.box(e * span * 0.39, 2.72, -0.39, 0.124, 0.24, 0.84, wood);
            wall.post(e * span * 0.39, 2.27, -0.72, 0.129, 0.76, 0xffab64, Skin.Paper);
            wall.glow(e * span * 0.39, 2.2, -0.81, 2.42, 0.8);
          }
        }
        wall.box(0, 0.37, -0.31, span + 0.64, 0.169, 0.79, ebony);
        wall.box(0, 0.77, -0.47, span + 0.79, 0.109, 0.16, red);
      }
      roof(floor.at(0, 2.97, 0), 6.18, 7.35, j === levels - 1 ? 2.21 : 0.78, 1);
    }
  }
  // A lower stair winds around the masonry below the promenade.
  const climb = f.at(-8.24, 14.34, 167.26);
  for (let i = 0; i < 28; i++) {
    const x = i * 0.33,
      h = i * 0.162;
    climb.box(x, h * 0.5 - 1.27, 0, 0.345, h + 2.57, 2.21, 0x645647, Skin.Stone);
    climb.box(x, h - 0.047, -0.06, 0.36, 0.138, 2.37, 0x92816b, Skin.Stone);
    if (i % 4 === 0) {
      climb.post(x, h + 0.73, -1, 0.091, 1.63, red);
      climb.post(x, h + 1.61, -1, 0.177, 0.54, 0xffae63, Skin.Paper);
      climb.glow(x, h + 1.64, -1.14, 2.43, 0.93);
    }
  }
  climb.box(4.22, -1.51, 2.34, 10.37, 1.41, 6.22, 0x595143, Skin.Rock);
  climb.box(1.53, -4.92, 1.61, 4.14, 8.76, 5.34, 0x565148, Skin.Rock);
  climb.box(10.35, 4.36, 0, 3.08, 0.34, 2.9, ebony);
  for (const x of [9.31, 11.35]) {
    climb.box(x, 1.16, 0, 0.274, 6.36, 0.38, wood);
    climb.beam([x, -2.17, 4.96], [x, 4.27, -1.18], 0.26, 0.35, wood);
    climb.beam([x, -2.17, 4.96], [x, -0.51, 0], 0.28, 0.27, red);
  }
  climb.box(9.17, -1.71, 1.91, 5.09, 1.61, 5.24, 0x514538, Skin.Rock);
  // Corbelled masonry under the jutting landing. Leave the upper
  // braces legible against the dark lining of the vault.
  for (let i = 0; i < 8; i++) {
    const y = -0.76 + i * 0.448;
    climb.box(
      10.29,
      y,
      0.83,
      2.86 + i * 0.065,
      0.45,
      3.04 + 0.09 * Math.cos(i),
      i % 2 ? 0x614f3d : 0x796857,
      Skin.Stone,
    );
  }
  for (const x of [9.51, 11.19]) {
    climb.box(x, 3.83, -0.82, 0.17, 0.84, 0.17, red);
    climb.box(x, 3.25, -0.82, 0.238, 0.416, 0.23, 0xff9e56, Skin.Paper);
    climb.glow(x, 3.26, -1.07, 2.07, 0.83);
  }
  climb.beam([8.81, -1, 4.91], [10.25, 4.07, 0.17], 0.38, 0.48, ebony);
  const altar = climb.at(10.35, 4.52, 0);
  for (const e of [-1, 1])
    for (const d of [-1, 1]) {
      altar.box(e, 1.13, d, 0.167, 2.26, 0.18, red);
      altar.post(e, 1.48, d - 0.19, 0.161, 0.654, 0xffaf6a, Skin.Paper);
      altar.glow(e, 1.48, d - 0.31, 2.94, 0.71);
    }
  altar.box(0, 2.24, 0, 2.65, 0.22, 2.66, wood);
  roof(altar.at(0, 2.3, 0), 4.61, 4.13, 1.55, 1);
}

export function pavilions(city: Fabric) {
  gateVillage(city);
  // Wide west-facing canopy over the open washing gallery. All overhangs
  // clear the street by at least the height of a full storey.
  const wing = city.parcel('Bathhouse drying galleries').at(16.54, 6.7, 46.68, 0.073);
  for (const z of [-3.1, 0, 3.1]) {
    wing.box(0.12, -0.31, z, 7.71, 0.42, 0.31, ebony);
    wing.beam([2.2, -0.95, z], [-3.18, -0.25, z], 0.24, 0.32, wood);
  }
  wing.box(0, 1.61, 0, 5.72, 3.33, 6.61, 0x79533c, Skin.Timber);
  for (let k = 0; k < 4; k++) {
    const wall = wing.at(0, 0, 0, k * pi * 0.5).at(0, 0, k % 2 ? -2.89 : -3.33);
    const width = k % 2 ? 6.63 : 5.74;
    for (let j = 0; j < 3; j++)
      windowBay(wall.at((width * (j - 1)) / 3, 1.95, -0.063), width / 3 - 0.14, 1.89, j === 2 ? 0.65 : 0.126);
    wall.box(0, -0.04, -0.36, width + 2.35, 0.276, 1.83, wood);
    baluster(wall.at(0, 0.093, -1.06), width + 2.34, 0.69, ebony, 0.89);
    for (let i = -3; i <= 3; i++) {
      const x = (i * width) / 6;
      wall.box(x, 1.67, -0.62, 0.092, 3.31, 0.113, wood);
      wall.box(x, 3.11, -0.62, 0.121, 0.128, 1.59, ebony);
      if (i % 2 === 0) {
        wall.box(x, 2.83, -1.16, 0.033, 0.51, 0.033, wood);
        wall.box(x, 2.54, -1.16, 0.162, 0.396, 0.172, 0xffa556, Skin.Paper);
        wall.glow(x, 2.51, -1.24, 1.88, 0.78);
      }
    }
  }
  roof(wing.at(0, 3.26, 0), 9.27, 10.52, 1.66, 2, slate, 0.192);
  const east = city.parcel('Inn river salon').at(22.79, 0, 106.82);
  for (const s of [-4.1, -1.3, 1.3, 4.1]) {
    east.beam([1.64, 8.46, s], [-3.91, 13.7, s], 0.34, 0.39, wood);
    east.box(-0.28, 13.7, s, 8.47, 0.56, 0.43, ebony);
  }
  chamber(east.at(0, 13.91, 0), 8.55, 7.4, 4.32, 2, 3.75, 0.335);
  // The small teahouse is in front of the book store, with a separate
  // silhouette below the passage, between the cherry and the bridge.
  const west = city.parcel('Teahouse oriel').at(-20.87, 0, 78.92);
  for (const s of [-2.57, 0, 2.57]) {
    west.beam([-2.01, 5.81, s], [2.68, 8.89, s], 0.32, 0.44, ebony);
    west.box(0.04, 8.9, s, 6.78, 0.48, 0.37, wood);
  }
  chamber(west.at(0, 9.11, 0), 4.93, 5.59, 2.49, 1, 1.38);
  const crowns = city.parcel('Western ridge halls');
  const lodge = crowns.at(-45.4, 0, 119.15, 0.12);
  lodge.box(0, 12.54, 0, 10.43, 25.08, 9.13, 0x514134, Skin.Rock);
  chamber(lodge.at(0, 25.12, 0), 12.24, 9.14, 4.35, 2, 5.31, 0.21);
  const treasury = crowns.at(-46.78, 0, 94);
  chamber(treasury.at(0, 31.27, 0), 11.94, 12.04, 4.1, 1, 4.64);
}
