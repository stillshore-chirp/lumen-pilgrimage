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
      }
      wall.box(0, 0.18, -0.45, a + 2.13, 0.22, 1.62, ebony);
      baluster(wall.at(0, 0.27, -1.14), a + 2.32, 0.73, wood, 0.93);
      wall.box(0, pitch - 0.39, -0.19, a + 1, 0.33, 0.55, wood);
    }
    roof(story.at(0, pitch - 0.14, 0), w + 4.29, d + 3.42, i === courses - 1 ? rise : 1.43, 2, slate, crown);
  }
}
export function pavilions(city: Fabric) {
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
