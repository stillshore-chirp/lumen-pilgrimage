import { coastRandom } from '../../terrain';
import { Skin, ebony, wood, pi, type Frame, type Point } from './fabric';

// Short eaves and slotted galleries for the terraces outside the walking boundary.
// Each hip is made of just two sweeps to keep the skyline light in stereo.
function lookout(f: Frame, width: number, depth: number, levels: number, rand: () => number) {
  const pitch = 2.93;
  for (let i = 0; i < levels; i++) {
    const a = width * 0.5 - 0.29 * i,
      b = depth * 0.5 - 0.24 * i;
    const storey = f.at(0, i * pitch, 0);
    storey.box(0, 1.37, 0, 2 * a, 3.06, 2 * b, 0x3d3029, Skin.Timber, 0.63 + rand() * 0.42);
    for (let k = 0; k < 4; k++) {
      const w = k % 2 ? b : a,
        z = k % 2 ? a : b;
      const wall = storey.at(0, 0, 0, (k * pi) / 2);
      const s = -z - 0.03;
      if (k < 2 || k === 3) {
        const slits = Math.floor(w * 1.3);
        for (let j = 0; j < slits; j++) {
          const x = w * (((j + 0.5) * 2) / slits - 1),
            light = rand();
          if (light < 0.19) continue;
          wall.panel(
            x,
            1.41,
            s - 0.051,
            (w * 1.39) / slits,
            0.87,
            0xffaf62,
            light > 0.57 ? Skin.Paper : Skin.Shoji,
            0.17 + light * 0.75,
          );
          if (k === 0 && light > 0.65) wall.glow(x, 1.35, s - 0.12, 2.7, 0.78 + rand() * 0.48);
        }
        wall.box(0, 0.78, s, w * 2 + 0.1, 0.19, 0.56, 0x8f4423);
      }
      const corner = (u: number, v: number): Point => [
        u * (w + 1.34) * (1 - v),
        2.68 + (1 - v) * 0.49 * u * u + v * v * (i === levels - 1 ? 2.44 : 1.31),
        -(z + 1.37) * (1 - v),
      ];
      for (const u of [-1, 0]) {
        const A = corner(u, 0),
          B = corner(u + 1, 0);
        wall.face(A, B, corner(u + 1, 1), corner(u, 1), 0x252d2b, Skin.Tile, 0.9, w, 3);
        wall.beam(A, B, 0.27, 0.24, ebony);
      }
    }
  }
}
export function escarpment(f: Frame) {
  const rand = coastRandom(486113);
  // Eroded fans at the bottom of the cliff, seen through the sanctuary gate.
  const foothill = coastRandom(3917);
  for (let j = -12; j <= 12; j++) {
    const x = j * 7.08,
      z = 266 + 5 * Math.sin(j * 0.76);
    const peak = 31 + 27 * Math.exp(-((x - 15) ** 2) / 1150) + Math.sin(1.91 * j) * 6;
    const front = f.at(x, 0, z);
    for (let i = 0; i < 8; i++) {
      const deep = i * 6.22;
      const h = 16 + ((peak - 16) * i) / 7;
      front.shape(
        'rock',
        2 * foothill() - 1,
        h * 0.44,
        deep,
        7.8 + foothill() * 4,
        h * 0.6,
        11.76,
        0xa18b6d,
        Skin.Rock,
        1.5 + foothill() * 0.74,
        foothill(),
      );
    }
    if (j % 3 !== 0) {
      const landing = front.at(-2, 19 + peak * 0.19, 8.95);
      landing.box(0, -4, 1.8, 7.62, 8.7, 11.57, 0x8b7556, Skin.Rock);
      lookout(landing.at(0, 0.1, 0, foothill() - 0.5), 6.5, 6.97, 1 + Math.abs(j % 2), foothill);
    }
  }
  // Each buttress has a continuous core, offset bedding planes, narrow
  // vertical joints, and a sheltered lip underneath the mountain road.
  for (let i = -21; i <= 21; i++) {
    const x = -39 + 3.83 * i;
    const s = 307 + Math.abs(i) * 1.51 + 4 * Math.sin(i * 0.51) + rand() * 2.71;
    const crown = 101 - 0.05 * i * i + 2.04 * Math.sin(i * 1.28) + rand() * 2.35;
    const block = f.at(x, 0, s, rand() * 0.18 - 0.09);
    const shade = 0.37 + rand() * 0.92;
    const basalt = rand() > 0.5 ? 0x73675a : 0x6c645c;
    block.box(0, crown * 0.46, 28, 5.3, crown * 1.07, 56, basalt, Skin.Rock, shade);
    for (let side = -1; side <= 1; side++) {
      const offset = side * 1.47,
        reach = 1 + rand() * 2.8;
      const crack = block.at(offset, 0, -reach * 0.52, rand() * 0.24 - 0.12);
      const top = crown - 2 - rand() * 4.32;
      crack.box(0, top * 0.44, 1.1, 1.38 + rand() * 0.63, top * 1.13, reach + 2.5, basalt, Skin.Rock, shade);
      let a = 53 + rand() * 6;
      for (let j = 0; j < 11 && a < top; j++) {
        const b = Math.min(top + 1.6, a + 2.36 + rand() * 6.07);
        crack.box(
          0,
          (a + b) / 2,
          -reach * 0.42,
          1.22 + rand() * 0.76,
          b - a - 0.06,
          0.4 + rand() * 1.41,
          basalt,
          Skin.Rock,
          shade * (0.7 + rand() * 0.46),
        );
        a = b;
      }
    }
    for (let j = 0; j < 4; j++) {
      const y = crown - j * 1.53;
      block.shape(
        'rock',
        rand() * 1.7 - 1,
        y,
        0,
        2.91,
        1.21 + rand(),
        3.92 + rand(),
        j === 0 ? 0x393e29 : basalt,
        Skin.Rock,
        shade,
        rand(),
      );
    }
    for (let n = 0; n < 3; n++) {
      const h = crown - 7.6 * (n + 1) - 3.4 * Math.sin(i * 0.74 + n);
      const shelf = block.at(0.8 * Math.sin(i * n), h, -3.33);
      shelf.shape('rock', 0, -0.79, 1.32, 3.6, 1.84, 3.11, basalt, Skin.Rock, shade * 0.94, i * 0.71);
      shelf.box(-0.64, 0.07, 0, 4.1, 0.78, 1.97, basalt, Skin.Rock, shade * 0.86);
      if (n === 0 || Math.cos(i * 7.1 + n) > 0.45) {
        for (let bush = 0; bush < 4; bush++)
          shelf.shape(
            'rock',
            1 - bush * 0.71,
            0.72 - 0.34 * Math.cos(i + bush),
            -0.3,
            1.19,
            0.81,
            0.96,
            0x32452e,
            Skin.Leaf,
            0.79,
            bush,
          );
      }
    }
    if (i % 2 === 0) {
      const level = crown - 1 + rand() * 2.4;
      block.box(0, level - 1.1, 4.91, 7.19, 2.79, 8.03, 0x5e5041, Skin.Stone);
      const floors = i === -8 || i === 10 ? 4 : 1 + Math.floor(rand() * 1.78);
      lookout(block.at(0, level, 5.27, rand() * 0.62 - 0.31), 5.2 + rand() * 1.4, 6.17, floors, rand);
      const y = level + 3.18 * floors;
      block.post(0, y, 5.27, 0.14, 5.16, wood);
      if (floors > 2) block.shape('taper', 0, y + 3.31, 5.27, 0.39, 1.78, 0.39, 0xb59063, Skin.Brass);
    } else {
      const tree = block.at(0.39, crown, -0.38);
      tree.post(0, 1.23, 0, 0.31, 4.58, wood);
      for (let k = 0; k < 6; k++)
        tree.shape(
          'rock',
          Math.sin(k * 2) * 1.45,
          2.17 + rand() * 2.05,
          Math.cos(k * 2) * 1.37,
          1.56 + rand() * 1.5,
          0.76 + rand() * 0.93,
          2.34,
          rand() > 0.18 ? 0x28382a : 0x913221,
          Skin.Leaf,
          0.69 + rand() * 0.35,
          k,
        );
    }
    if (i % 4 !== 2) {
      block.box(0, crown + 0.37, 0.14, 4.06, 0.17, 0.57, wood);
      for (const dx of [-1.49, 1.49]) {
        block.box(dx, crown + 0.86, 0.14, 0.15, 3.23, 0.18, 0x873128);
        block.box(dx, crown + 2.41, 0.14, 0.42, 0.71, 0.42, 0xffae5c, Skin.Paper);
        block.glow(dx, crown + 2.41, -0.16, 4.36, 0.72 + rand() * 0.48);
      }
    }
    if (i % 9 === -3 || i === 4 || i === 13) {
      const drop = rand() * 9;
      // Keep the eastern wall in shadow, with a single shrine above the pass.
      if (i === 4) continue;
      const shrine = block.at(0, crown - 11.8 - drop, -4.41);
      shrine.box(0, 3.03, 1.39, 6.63, 0.5, 5.47, 0x293337, Skin.Tile);
      for (let k = -2; k <= 2; k++) {
        const x = k * 1.03;
        shrine.box(x, 1.61, -0.58, 0.68, 1.12, 0.17, 0xf2a053, Skin.Shoji);
        shrine.box(x, 1.61, -0.7, 0.054, 1.21, 0.1, ebony);
      }
      shrine.box(0, -0.27, 2.2, 6.2, 0.76, 6.47, 0x514937, Skin.Rock);
      shrine.box(0, 1.46, 1.9, 5.64, 3.11, 4.79, 0x2b2420);
      for (const sign of [-1, 1]) {
        shrine.beam([sign * 2.44, -0.36, -0.39], [sign * 2.44, -5.38, 4.51], 0.46, 0.71, 0x443224);
        shrine.box(sign * 1.83, 1.27, -0.64, 0.51, 2.11, 0.33, 0xff964a, Skin.Paper);
        shrine.glow(sign * 1.83, 1.21, -0.81, 3.21, sign > 0 ? 0.91 : 0.51);
      }
    }
  }
  // Two stepped shoulders frame the opening of the ring. Open terraces
  // sit on continuous stone, with illuminated stair landings on the scarp.
  for (const [x, s, top] of [
    [-49.2, 322, 119],
    [-34.26, 333, 123],
    [-61, 335, 114],
    [-23, 321, 114],
  ]) {
    const spine = f.at(x, 0, s);
    spine.box(0, top - 13, 4, 7.75, 26, 14, 0x635c4e, Skin.Rock);
    spine.shape('rock', 0, top - 3.61, 0, 9, 4.76, 7.19, 0x453f35, Skin.Rock, 0.78, x);
    lookout(spine.at(0, top - 0.7, 0, 0.28), 6.12, 7.88, 2, rand);
    for (let k = 0; k < 12; k++) {
      const u = k * 0.61 - 3.35,
        h = top - k * 0.41;
      spine.box(u, h - 3.44, -3.13, 0.74, 6.74, 3.7, 0x514839, Skin.Rock);
      if (k % 3 === 0) {
        spine.box(u, h + 0.54, -4.51, 0.29, 1.24, 0.33, wood);
        spine.box(u, h + 1.35, -4.51, 0.41, 0.73, 0.52, 0xffb268, Skin.Paper);
        spine.glow(u, h + 1.44, -4.8, 4.13, 0.92);
      }
    }
  }
  // Minor watch posts break up the outer rim to the west of the main pass.
  const guard = coastRandom(37854);
  for (let j = 0; j < 5; j++) {
    const x = -133 + j * 8.76,
      s = 228 + Math.sin(j * 2.18) * 13;
    const h = 53 + 16 * Math.sin(1.97 * j) + 6 * Math.cos(0.74 * j);
    const pier = f.at(x, 0, s, 0.18 + guard() * 0.24);
    pier.shape('taper', 0, h * 0.41, 0, 9.1, h * 1.18, 9.1, 0x56574d, Skin.Rock);
    for (const side of [-1, 1]) pier.post(side * 5, h * 0.43, -3, 2.62, h * 0.89, 0x6d6559, Skin.Rock);
    lookout(pier.at(0, h - 0.3, 0), 9.3, 7.71, 3 + (j % 4), guard);
  }
  // A staggered line of narrower dwellings climbs towards the ring.
  for (let j = -9; j <= 9; j++) {
    const x = -39 + j * 6.8;
    const s = 326 + 1.64 * Math.abs(j);
    const y = 118 - Math.abs(j) * 2.31 + Math.sin(1.13 * j) * 3.56;
    const step = f.at(x, y, s, rand() * 0.6 - 0.3);
    step.shape('rock', 0, -11, 4, 7.72, 12.61, 14.3, 0x665b49, Skin.Rock, 0.84, j);
    step.box(0, -1.65, 0, 6.22, 3.5, 8, 0x6a5c45, Skin.Rock);
    lookout(step, 4.16 + rand() * 1.6, 5.29, 1 + Math.floor(rand() * 2), rand);
  }
}
