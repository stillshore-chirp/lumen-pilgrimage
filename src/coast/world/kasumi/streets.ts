import { BRONZE_STANDARD, GARDENS, BANK_LAMPS, TOWN as t, bank, bridge, street } from './kasumiLayout';
import { Frame, Skin, brass, ebony, pi, red, slate, wood, type Point, type Fabric } from './fabric';
import { baluster, lantern, paperLamp, roof } from './carpentry';

const granite = 0x8f8a7b,
  basalt = 0x5e6460;
function rail(f: Frame, a: Point, b: Point, color: number, spacing: number) {
  const run = Math.hypot(a[0] - b[0], a[2] - b[2]);
  const n = Math.ceil(run / spacing);
  const at = (u: number, h: number): Point => [
    a[0] + u * (b[0] - a[0]),
    a[1] + u * (b[1] - a[1]) + h,
    a[2] + u * (b[2] - a[2]),
  ];
  for (const h of [1, 0.36]) f.beam(at(0, h), at(1, h), 0.12, 0.12, color);
  for (let j = 0; j <= n; j++) {
    const [x, y, s] = at(j / n, 0);
    f.box(x, y + 0.53, s, 0.134, 1.1, 0.134, color);
    f.box(x, y + 1.12, s, 0.165, 0.088, 0.165, brass, Skin.Brass);
  }
}
function shores(city: Fabric) {
  const f = city.parcel('Stone revetments and landings');
  const marks = [
    -160,
    -18,
    t.landing.s - t.landing.half,
    t.landing.s + t.landing.half,
    20,
    76,
    t.arch.s - t.arch.half,
    t.arch.s + t.arch.half,
    ...t.stairs.flatMap((a) => [a, a + t.run]),
    t.portal,
    t.north,
  ].sort((a, b) => a - b);
  for (const e of [-1, 1]) {
    const end = e * t.halfWidth;
    for (let i = 1; i < marks.length; i++) {
      const a = marks[i - 1],
        b = marks[i],
        crossed = a >= t.portal;
      const x0 = crossed ? 0 : bank(e, a),
        x1 = crossed ? 0 : bank(e, b);
      const y = street(a),
        top = street(b);
      if (y === top) {
        f.face([x0, y, a], [end, y, a], [end, y, b], [x1, y, b], 0x989181, Skin.Ground);
        if (!crossed) {
          const edge = (inset: number, s: number): Point => [bank(e, s) + e * inset, y + 0.018, s];
          f.face(edge(0, a), edge(2.7, a), edge(2.7, b), edge(0, b), wood, Skin.Timber);
          for (const shift of [0, 2.68]) {
            f.beam(edge(shift, a), edge(shift, b), 0.14, 0.14, 0x715440);
          }
        }
      } else {
        const step = t.run / t.steps;
        for (let j = 0; j < t.steps; j++) {
          const s = a + (j + 0.5) * step,
            H = y + ((j + 0.5) * t.rise) / t.steps;
          f.box(
            (x0 + end) / 2,
            H - 0.19,
            s,
            Math.abs(end - x0),
            0.38,
            step,
            granite,
            Skin.Stone,
            0.94 + 0.07 * (j % 2),
          );
          f.box((x0 + end) / 2, H - 0.025, s - step * 0.5, Math.abs(end - x0), 0.055, 0.045, 0xb2a58c, Skin.Stone);
        }
      }
      if (!crossed) {
        f.face([x0, -1, a], [x1, -1, b], [x1, top, b], [x0, y, a], basalt, Skin.Stone);
        const gap =
          (b <= t.landing.s + t.landing.half && a >= t.landing.s - t.landing.half) ||
          (a >= t.arch.s - t.arch.half && b <= t.arch.s + t.arch.half);
        if (!gap) {
          const offset = e === 1 && a === t.landing.s + t.landing.half ? 0.183 : 0;
          rail(f, [x0 + offset, y, a], [x1 + offset, top, b], 0x4b342a, 1.86);
          if (offset) {
            for (const s of [a, b]) rail(f, [x0, y, s], [x0 + offset, y, s], ebony, 1);
          }
          for (let s = a + 1; s < b; s += 2.4) {
            const x = bank(e, s),
              Y = street(s);
            f.box(x, Y - 0.25, s, 0.34, 0.5, 0.34, wood);
            f.post(x - e * 0.095, (Y - 1) * 0.5, s, 0.16, Y + 0.47, ebony);
            f.post(x - e * 0.095, Y - 0.42, s, 0.19, 0.18, 0x696047, Skin.Brass);
          }
        }
      }
      // The retaining wall and continuous covered coping follow the stepped grade.
      const blocks = Math.ceil((b - a) / 2.6);
      for (let j = 0; j < blocks; j++) {
        const len = (b - a) / blocks,
          s = a + len * (j + 0.5),
          H = street(s);
        f.box(end + e * 2, H * 0.5 - 1, s, 4, H + 2, len + 0.01, basalt, Skin.Stone);
        f.box(end + e * 0.11, H + 1.18, s, 0.42, 3.4, len + 0.02, 0xa58f72, Skin.Stone);
        f.box(end, H + 2.97, s, 0.55, 0.24, len + 0.1, slate);
        f.box(end - e * 0.11, H + 1.38, s - len / 2, 0.23, 3.35, 0.24, wood);
      }
    }
    const x0 = bank(e, t.south),
      width = Math.abs(end - x0);
    f.box((end + x0) * 0.5, t.quay + 1.2, t.south, width, 2.5, 0.34, granite, Skin.Stone);
    f.box((end + x0) * 0.5, t.quay + 2.52, t.south, width + 0.2, 0.24, 0.57, slate);
  }
  f.box(0, street(t.north) + 2, t.north, t.halfWidth * 2, 4, 0.34, 0x804e39, Skin.Timber);
  f.box(0, street(t.north) + 4, t.north, t.halfWidth * 2, 0.3, 0.88, slate);
  rail(f, [t.arch.west, street(t.portal), t.portal], [t.arch.east, street(t.portal), t.portal], red, 2.1);
}

function bridges(city: Fabric) {
  const f = city.parcel('Crown, spandrel and timber frames');
  const { s, half, west, east } = t.arch;
  const length = east - west,
    n = 56;
  for (let i = 0; i < n; i++) {
    const x = west + (i * length) / n,
      X = west + ((i + 1) * length) / n,
      y = bridge(x),
      Y = bridge(X);
    f.face(
      [x, y, s - half],
      [X, Y, s - half],
      [X, Y, s + half],
      [x, y, s + half],
      i % 2 ? 0x8b5f44 : 0x77503b,
      Skin.Wood,
    );
    for (const side of [-1, 1]) {
      const z = s + side * (half - 0.08);
      const span = (height: number, w: number, d: number, color: number, extra = 0) => {
        const sag = (p: number) => extra * ((2 * p - east - west) / length) ** 2;
        f.beam([x, y + height - sag(x), z], [X, Y + height - sag(X), z], w, d, color);
      };
      span(-0.24, 0.51, 0.35, wood);
      span(-0.84, 0.28, 0.42, ebony, 1.03);
      span(-1.15, 0.32, 0.37, 0x6d4833, 1.15);
      span(0.98, 0.162, 0.186, 0xdd4d2b);
      span(0.06, 0.16, 0.18, 0xae3820);
      span(-1.37, 0.091, 0.42, 0xaf7041, 1.1);
      span(0.44, 0.126, 0.11, 0xbc4028);
      span(-0.45, 0.152, 0.433, 0x512e21, 0.37);
      if (i % 2 === 0) {
        f.box(x, y + 0.5, z, 0.12, 1, 0.12, red);
        const h = 0.93 + ((2 * x - east - west) / length) ** 2;
        f.box(x, y - h * 0.54, z, 0.19, h, 0.3, ebony);
        if (i % 4 === 0) {
          f.box(x, y - 0.24, s, 0.24, 0.26, 5.63, ebony);
          f.box(x, y + 1.01, z, 0.21, 0.19, 0.22, brass, Skin.Brass);
          f.post(x, y - 0.47, z + side * 0.22, 0.113, 0.213, 0xffa857, Skin.Paper);
          const pendant = f.glow(x, y - 0.48, z + side * 0.29, 1.49, 1.21);
          if (pendant !== undefined) city.bridgePendants.set(pendant, side);
        }
      }
    }
    if (i % 2 === 0) f.box(x, y - 0.26, s, 0.22, 0.39, half * 2, wood);
  }
  for (const e of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = (e > 0 ? east : west) - e * i * 0.5;
      f.box(x, 1.04 - i * 0.25, s, 1.1, 2.43 - i * 0.35, 5.82, basalt, Skin.Stone);
    }
    for (const i of [-1, 1]) {
      const x = 1.5 + e * 5.25,
        z = s + i * (half + 0.23);
      // A cantilevered shoe carries each lantern outside the handrail.
      f.box(x, bridge(x) - 0.034, s + i * half, 0.48, 0.21, 0.86, ebony);
      f.beam([x, bridge(x) - 0.68, s + i * (half - 0.1)], [x, bridge(x) - 0.1, z], 0.106, 0.123, red);
      f.post(x, bridge(x) + 1.58, z, 0.095, 3.25, ebony);
      const standard = bridge(x) + 1.04;
      lantern(f.at(x, standard + 2.29, z), 0.206);
      f.post(x, standard + 2.67, z, 0.4, 0.156, slate);
      const top = f.at(x, standard, z);
      top.post(0, 2.84, 0, 0.084, 0.29, brass, Skin.Brass);
      top.box(0, 1.82, 0, 1.59, 0.087, 0.122, ebony);
      for (const dir of [-1, 1]) {
        top.beam([0, 1.45, 0], [0.64 * dir, 1.82, 0], 0.068, 0.075, brass, Skin.Brass);
        lantern(top.at(dir * 0.64, 2.08, 0), 0.16);
        top.shape('taper', dir * 0.64, 2.41, 0, 0.286, 0.181, 0.286, slate);
      }
    }
  }
  const landing = t.landing,
    westEnd = bank(-1, 0),
    eastEnd = bank(1, 0),
    mid = (eastEnd + westEnd) / 2;
  f.box(mid, t.quay - 0.26, landing.s, eastEnd - westEnd, 0.52, landing.half * 2, 0x896049, Skin.Timber);
  for (const side of [-1, 1]) {
    const z = landing.s + side * (landing.half - 0.08);
    baluster(f.at(mid, t.quay, z), eastEnd - westEnd, 0.97, wood);
    for (const x of [-14, -9, -4, 2]) {
      f.post(x, 0.69, z, 0.24, 2.9, wood);
      f.box(x, 1.7, z, 0.83, 0.35, 0.69, ebony);
    }
  }
}

function tunnel(f: Frame) {
  const y = street(t.portal),
    mid = 4,
    width = 8;
  f.box(-9.05, 6.2, t.portal + 3, 10.1, 16.12, 6, basalt, Skin.Stone);
  f.box(14.52, 6.2, t.portal + 3, 5.1, 16.12, 6, basalt, Skin.Stone);
  for (let i = 0; i < 36; i++) {
    const a = (Math.PI * i) / 36,
      b = a + Math.PI / 36;
    const p = (q: number, r: number, z: number = t.portal): Point => [
      mid + r * Math.cos(q),
      3 + r * Math.sin(q),
      z,
    ];
    const A = p(a, width),
      B = p(b, width);
    f.face(A, B, [B[0], y, t.portal], [A[0], y, t.portal], basalt, Skin.Stone);
    f.face(A, B, p(b, width, 195), p(a, width, 195), 0x8d6b52, Skin.Stone);
    f.face(
      p(a, width, t.portal - 0.1),
      p(b, width, t.portal - 0.1),
      p(b, width + 1, t.portal - 0.1),
      p(a, width + 1, t.portal - 0.1),
      granite,
      Skin.Stone,
      0.77 + 0.21 * (i % 2),
    );
  }
  for (const e of [-1, 1]) f.box(mid + e * width, 0.8, 183, 0.4, 4.5, 22, granite, Skin.Stone);
  f.box(4, 5, 194, 18, 14, 1, 0x694331, Skin.Stone);
  // The lining narrows behind the fire. Its uneven mouth only reveals
  // the inner gallery between the bridge arch and the moored boats.
  for (let i = 0; i < 32; i++) {
    const a = (i * pi) / 16;
    const outer = 7.1 + Math.cos(a * 4.0) * 0.78;
    const level = 3.21 + Math.sin(a) * 7.33;
    const x = 4 + Math.cos(a) * outer;
    f.shape('rock', x, level, 180 + Math.cos(a * 7.3) * 1.67, 1.94, 2.63, 3.27, 0x665c54, Skin.Rock, 0.89, i);
    if (i % 3 === 0) f.shape('rock', x, level - 0.64, 176, 2.06, 2.43, 3.29, 0x736250, Skin.Rock, 0.71, i + 0.23);
  }
  for (const side of [-1, 1]) {
    f.box(4 + side * 3.41, 0.29, 185, 2.59, 0.72, 9.34, basalt, Skin.Stone);
    for (let j = 0; j < 4; j++) {
      const x = 4 + side * 2.56,
        s = 181.23 + j * 2.5;
      f.post(x, 1.1, s, 0.12, 1.18, ebony);
      f.box(x, 1.83, s, 0.34, 0.56, 0.41, 0xff9c50, Skin.Paper);
    }
  }
  for (const side of [-1, 1]) {
    for (let i = 0; i < 21; i++) {
      const u = i / 20;
      const x = side < 0 ? -11 + 7 * u : 14 - 3.4 * u;
      const h = 13.51 - u * 5 + 1.34 * Math.cos(i * 2);
      const z = t.portal - 3 - (1 - u) * 11 + 1.65 * Math.cos(i);
      f.shape('rock', x, h * 0.42, z, 2.61, h * 0.57, 4.16, 0x5a544b, Skin.Rock, 1, i);
    }
  }
  f.post(4, 0.33, 184, 2.52, 0.75, 0x534130, Skin.Stone);
  f.post(4, 0.87, 184, 1.49, 0.32, brass, Skin.Brass);
  // Niches and lamps on the cuts above the vaulted waterway.
  for (let j = -10; j <= 10; j++) {
    const x = 1.5 + j * 1.44;
    const ledge = f.at(x, y - 0.42, t.portal - 0.43);
    if (j % 3 !== 0) ledge.shape('rock', 0, -0.61, 0, 1.82, 0.93, 1.3, 0x555a43, Skin.Rock, 0.71, j);
    if (j % 3 === 0 || j === 8 || j === -7) {
      ledge.box(0, 0.45, 0, 0.26, 2.19, 0.28, wood);
      ledge.box(0, 1.42, 0, 0.62, 0.142, 0.52, red);
      ledge.post(0, 1.94, 0, 0.204, 0.86, 0xffb272, Skin.Paper);
      ledge.shape('taper', 0, 2.47, 0, 0.52, 0.24, 0.52, slate);
      ledge.glow(0, 1.91, -0.12, 3.35, 0.98);
    }
  }
  for (const e of [-1, 1]) f.box(1.5, 13.86 + e * 0.24, t.portal, 31, 0.22, 0.46, granite, Skin.Stone);
}

function gardens(city: Fabric) {
  const f = city.parcel('Rain gardens and processional lanterns');
  for (const { x, s, a, b, steps } of GARDENS) {
    const n = steps ? 12 : 1;
    for (let j = 0; j < n; j++) {
      const z = s - b + ((j + 0.5) * 2 * b) / n,
        y = street(z);
      f.box(x, y + (steps ? 0.38 : 0.15), z, 2 * a, steps ? 1.65 : 0.74, (2 * b) / n + 0.01, basalt, Skin.Stone);
      f.box(x, y + (steps ? 1.204 : 0.529), z, 2 * a + 0.124, 0.19, (2 * b) / n + 0.016, granite, Skin.Stone);
    }
    for (const dir of [-1, 1]) {
      const z = s + dir * (b - 0.63);
      for (const side of [-1, 1]) {
        const u = x + side * (a - 0.58),
          y = street(z) + (steps ? 1.23 : 0.56);
        f.post(u, y + 0.57, z, 0.147, 1.42, 0x574c42, Skin.Stone);
        lantern(f.at(u, y + 1.49, z), 0.222);
        f.shape('taper', u, y + 1.98, z, 0.55, 0.35, 0.55, slate);
      }
    }
  }
  // Freight bay and drying yard on the east side of the lowest terrace.
  const quay = f.at(28, t.quay + 0.61, -2);
  for (let j = -2; j <= 2; j++)
    for (const side of [-1, 1]) {
      const z = j * 4.24,
        x = side * 2.91;
      quay.post(x, 1.52, z, 0.13, 3.04, wood);
      quay.box(x, 2.82, z, 0.32, 0.18, 4.34, wood);
      quay.box(x, 3.09, z, 0.17, 0.27, 4.35, ebony);
      if (j < 2) {
        const canvas = quay.at(x, 1.68, z + 2.12, pi * 0.5);
        for (const dir of [-1, 1]) {
          canvas.box(dir * 0.76, 0, 0, 1.39, 2.27, 0.06, dir < 0 ? 0x37405a : 0x8d4833, Skin.Cloth);
          canvas.box(dir * 0.76, -0.94, 0, 1.41, 0.077, 0.077, 0xd3a45d, Skin.Cloth);
        }
      }
    }
  for (const sign of [-1, 1]) {
    const lane = city.parcel('Rear alley ' + sign);
    for (let j = 0; j < 29; j++) {
      const s = -14 + j * 8.92,
        y = street(s);
      const g = lane.at(sign * (t.halfWidth - 0.09), y, s, (sign * pi) / 2);
      g.box(0, 1.99, 0, 0.23, 3.98, 0.25, wood);
      g.box(0, 3.89, 0.24, 0.23, 0.16, 0.96, wood);
      g.post(0, 3.56, 0.59, 0.19, 0.61, 0xffac55, Skin.Paper);
      g.glow(0, 3.51, 0.59, 2.48, 0.62, 4.8);
    }
  }
}

export function buildStreets(city: Fabric) {
  shores(city);
  bridges(city);
  gardens(city);
  tunnel(city.parcel('Vault over the head of the canal'));
  for (const [j, { x, s, side, roof: stout, near }] of BANK_LAMPS.entries()) {
    const f = city.parcel('Quayside ' + Math.floor(s / 60)).at(x, street(s), s);
    const high = j % 4 === 0 && s !== 37 && s !== 83;
    const y = stout ? (near ? 1.12 : 1.016) : high ? 4.54 : 1.53;
    // Carry each base on a bracket built into the quay, past the handrail.
    f.box(0.29 * side, -0.12, 0, 1.39, 0.25, 0.85, basalt, Skin.Stone);
    f.beam([0, -0.19, 0], [side * 0.75, -1.04, 0], 0.41, 0.47, granite, Skin.Stone);
    f.post(0, 0.16, 0, 0.37, 0.32, basalt, Skin.Stone);
    f.post(0, 0.37, 0, 0.28, 0.17, granite, Skin.Stone);
    f.post(0, y * 0.5, 0, high ? 0.092 : 0.142, y, high ? ebony : basalt, high ? Skin.Brass : Skin.Stone);
    f.post(0, y - 0.41, 0, 0.32, 0.16, brass, Skin.Brass);
    lantern(f.at(0, y, 0), stout ? 0.287 : 0.215);
    if (stout) {
      roof(f.at(0, y + 0.46, 0), near ? 1.62 : 1.42, near ? 1.44 : 1.25, near ? 0.65 : 0.45, 2);
      for (const e of [-1, 1]) {
        const hook = f.at(e * 0.495, y - 0.08, e * 0.44);
        hook.post(0, 0.39, 0, 0.014, 0.29, ebony);
        paperLamp(hook, near ? 0.221 : 0.191);
      }
    } else {
      f.shape('taper', 0, y + 0.42, 0, 0.456, 0.234, 0.456, slate);
      f.post(0, y + 0.635, 0, 0.058, 0.22, brass, Skin.Brass);
    }
    if (high && !stout) {
      f.box(0, y - 0.5, 0, 1.3, 0.085, 0.09, brass, Skin.Brass);
      for (const sign of [-1, 1]) {
        f.post(0.5 * sign, y - 0.446, 0, 0.133, 0.054, brass, Skin.Brass);
        lantern(f.at(0.5 * sign, y - 0.22, 0), 0.14, 0);
      }
    }
    if (near) {
      // Natural revetment under the projecting lantern plinths.
      for (let j = 0; j < 11; j++) {
        const z = 6.73 + j * 0.29;
        const scale = 0.38 + 0.18 * Math.cos(j * 4.11);
        const w = city.parcel('Quayside 0').at(3.45 + 0.11 * Math.sin(j), 0, z);
        w.shape('rock', 0, 0.91, 0, scale, 1.32, scale * 1.5, 0x776e59, Skin.Rock, 0.9 + 0.098 * Math.cos(j), j);
        w.shape(
          'rock',
          -0.034,
          1.92,
          0,
          scale * 0.82,
          0.47 + 0.24 * Math.sin(j * 2),
          scale,
          0x676556,
          Skin.Rock,
          0.96,
          j,
        );
      }
      // A higher shrine lantern between the low mooring lamps and the standard.
      const ledge = city.parcel('Quayside 0').at(3.265, t.quay, 8.85);
      ledge.box(0.29, -0.11, 0, 1.47, 0.27, 0.93, basalt, Skin.Stone);
      ledge.post(0, 0.37, 0, 0.19, 0.75, granite, Skin.Stone);
      for (const h of [0.144, 0.286, 0.538, 0.66])
        ledge.post(0, h, 0, h === 0.66 ? 0.393 : 0.31, 0.15, basalt, Skin.Stone);
      lantern(ledge.at(0, 1.06, 0), 0.243);
      roof(ledge.at(0, 1.47, 0), 1.4, 1.33, 0.49, 2);
      for (const side of [-1, 1]) {
        const hook = ledge.at(0.469 * side, 1.04, -0.37);
        hook.post(0, 0.337, 0, 0.017, 0.2, ebony);
        paperLamp(hook, 0.17);
      }
    }
    if (side > 0 && s === 14) {
      const foot = city.parcel('Quayside 0').at(BRONZE_STANDARD.x, street(BRONZE_STANDARD.s), BRONZE_STANDARD.s);
      // Bronze standards with a rain hood stand above the smaller shore lights.
      foot.box(0.28, -0.11, 0, 1.2, 0.29, 0.74, basalt, Skin.Stone);
      foot.post(0, 0.32, 0, 0.194, 0.71, basalt, Skin.Stone);
      const f = foot.at(0, BRONZE_STANDARD.collar, 0);
      f.post(0, 2.23, 0, 0.063, 2.58, ebony, Skin.Brass);
      f.post(0, 3.61, 0, 0.108, 0.209, brass, Skin.Brass);
      for (const h of [1.07, 1.15, 1.32, 2.26, 2.34, 2.67, 3.18, 3.29, 3.52])
        f.post(0, h, 0, 0.095, 0.055, brass, Skin.Brass);
      f.box(0, 3.29, 0, 1.4, 0.052, 0.072, 0x735033, Skin.Brass);
      for (let i = 0; i < 8; i++) {
        const arm = f.at(0, 0, 0, (i * pi) / 4);
        arm.box(0.066, 2.22, 0, 0.019, 1.68, 0.017, 0xb98240, Skin.Brass);
        arm.beam([0.082, 3.59, 0], [0.407, 4.188, 0], 0.019, 0.028, brass, Skin.Brass);
      }
      for (const e of [-1, 1]) {
        f.beam([0, 2.92, 0], [e * 0.57, 3.29, 0], 0.035, 0.038, wood, Skin.Brass);
        f.post(e * 0.57, 3.324, 0, 0.13, 0.056, brass, Skin.Brass);
        lantern(f.at(e * 0.57, 3.512, 0), 0.108);
        f.shape('taper', e * 0.57, 3.71, 0, 0.184, 0.093, 0.184, ebony, Skin.Brass);
        f.post(e * 0.57, 3.83, 0, 0.032, 0.159, brass, Skin.Brass);
      }
      lantern(f.at(0, 3.92, 0), 0.155);
      f.shape('taper', 0, 4.22, 0, 0.429, 0.15, 0.429, 0x322e2a, Skin.Brass);
      f.shape('round', 0, 4.31, 0, 0.338, 0.106, 0.338, 0x654834, Skin.Brass);
      f.post(0, 4.45, 0, 0.041, 0.143, brass, Skin.Brass);
      f.post(0, 4.154, 0, 0.438, 0.02, 0xcf8248, Skin.Brass);
      f.post(0, 4.128, 0, 0.406, 0.034, 0x231d1c, Skin.Brass);
      f.post(0, 4.108, 0, 0.351, 0.023, 0xef9852, Skin.Brass);
      f.post(0, 4.078, 0, 0.264, 0.048, ebony, Skin.Brass);
      for (let i = 0; i < 5; i++) {
        const y = 2.75 + i * 0.118;
        f.post(0, y, 0, 0.128 - i * 0.009, 0.057, 0x95613b, Skin.Brass);
      }
      for (const side of [-1, 1]) {
        const arm = f.at(0.57 * side, 3.29, 0);
        arm.post(0, 0.386, 0, 0.191, 0.022, 0xcb7c37, Skin.Brass);
        for (const a of [-1, 1])
          for (const b of [-1, 1]) {
            arm.beam(
              [a * 0.099, 0.072, b * 0.099],
              [a * 0.132, 0.391, b * 0.132],
              0.014,
              0.015,
              brass,
              Skin.Brass,
            );
          }
        arm.shape('round', 0, 0.556, 0, 0.038, 0.057, 0.038, brass, Skin.Brass);
      }
    }
    if ((s === 37 && side > 0) || s === 83) {
      const drop = s === 37 ? 1.88 : 0;
      const g = f.at(0, -drop, 0, s === 37 ? 0 : (side * pi) / 2);
      g.post(0, 3.45 + drop * 0.5, 0, 0.085, 6.9 - drop, ebony, Skin.Brass);
      g.post(0, 7.23, 0, 0.78, 0.13, ebony, Skin.Brass);
      g.shape('taper', 0, 7.37, 0, 0.751, 0.17, 0.751, brass, Skin.Brass);
      g.post(0, 7.55, 0, 0.088, 0.22, brass, Skin.Brass);
      g.box(0, 6.36, 0, 2.44, 0.113, 0.19, brass, Skin.Brass);
      for (const e of [-1, 0, 1]) {
        if (e) {
          g.post(e * 1.02, 6.44, 0, 0.192, 0.117, ebony, Skin.Brass);
          g.beam([0, 5.66, 0], [e * 1.02, 6.33, 0], 0.073, 0.073, brass, Skin.Brass);
          g.shape('taper', e * 1.02, 7.2, 0, 0.362, 0.137, 0.362, ebony, Skin.Brass);
          g.post(e * 1.02, 7.31, 0, 0.064, 0.19, brass, Skin.Brass);
        }
        lantern(g.at(e * 1.02, e ? 6.8 : 6.88, 0), 0.233);
      }
    }
  }
}
