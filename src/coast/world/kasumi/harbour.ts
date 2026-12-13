import { moorings } from './moorings';
import { lightBlend } from './canal';
import { BufferGeometry, Float32BufferAttribute, Points, ShaderMaterial } from 'three';
import { type Fabric, type Frame, type Point, Skin, pi, ebony, wood, brass, red, slate } from './fabric';
import { HOUSES, bank, street, interiorAt } from './kasumiLayout';
import { lantern, paperLamp, roof } from './carpentry';

function skiff(f: Frame, rich: boolean) {
  // Built around the local centre of buoyancy. Rocking includes the cabin,
  // oars, canopy, rail and attached lanterns.
  for (let k = 0; k < 12; k++) {
    const u = k / 6 - 1,
      v = (k + 1) / 6 - 1;
    for (const e of [-1, 1]) {
      const p = (q: number, t: number): Point => [
        e * (1.08 - 0.86 * q ** 4) * (0.68 + 0.32 * t),
        t * 0.84 - 0.28 + q ** 4 * 0.38,
        3.52 * q,
      ];
      f.face(p(u, 0), p(v, 0), p(v, 1), p(u, 1), 0x47352c, Skin.Wood);
      f.beam(p(u, 1), p(v, 1), 0.09, 0.1, 0xaa7134);
      f.beam(p(u, 0.69), p(v, 0.69), 0.05, 0.07, red);
      f.face([0, 0.45, u * 3.52], p(u, 0.85), p(v, 0.85), [0, 0.45, v * 3.52], wood, Skin.Wood);
    }
  }
  for (const sign of [-1, 1]) {
    f.box(0, 0.65, 3.51 * sign, 0.46, 0.57, 0.082, ebony);
    for (const z of [-1.7, 0, 1.7]) {
      f.post(sign * 0.83, 1.22, z, 0.053, 1.59, wood);
    }
    f.box(0, 0.74, 1.7 * sign, 1.68, 0.47, 0.135, wood);
    f.box(sign * 0.83, 0.717, 0, 0.094, 0.47, 3.44, wood, Skin.Timber);
    f.box(sign * 0.83, 1.61, 0, 0.1, 0.085, 3.44, red);
    f.box(0, 1.98, 1.7 * sign, 1.89, 0.14, 0.15, ebony);
    f.beam([sign * 0.64, 0.92, 1.23], [sign * 1.51, 0.2, 3.13], 0.048, 0.055, 0xa86738, Skin.Wood, 'spindle');
    f.beam([sign * 1.51, 0.2, 3.13], [sign * 1.78, -0.08, 3.77], 0.112, 0.073, cedar);
  }
  for (const side of [-1, 1]) {
    for (let j = -4; j <= 4; j++) {
      const v = 0.37 * j;
      f.box(0.83 * side, 0.801, v, 0.125, 0.39, 0.051, 0xbb844a);
      f.box(0.88 * side, 1.9, v, 0.58, 0.066, 0.075, 0x9f6330);
      if (j % 2 === 0) f.box(0.86 * side, 1.29, v, 0.073, 0.63, 0.035, ebony);
    }
    f.box(0.856 * side, 1.789, 0, 0.047, 0.31, 3.33, rich ? 0x9a5537 : 0x535f55, Skin.Cloth);
    f.box(0.83 * side, 1.231, 0, 0.041, 0.63, 0.654, 0xffac5c, Skin.Shoji, 1.13);
    f.box(0.853 * side, 1.53, 0, 0.043, 0.087, 0.794, brass, Skin.Brass);
    f.box(0.812 * side, 1.123, 1.37, 0.05, 0.36, 0.47, 0xffaa5a, Skin.Shoji, 0.87);
    f.post(0.81 * side, 1.62, -1.73, 0.043, 0.737, ebony);
  }
  if (rich) roof(f.at(0, 2, 0, pi / 2), 4.35, 2.44, 0.51, 1, 0x46403a);
  else {
    for (let i = -12; i <= 12; i++) {
      const v = i * 0.174;
      for (const side of [-1, 1]) {
        f.beam([0, 2.38, v], [side * 1.29, 1.984, v], 0.14, 0.181, 0x344446, Skin.Wood);
        if (i % 3 === 0) f.box(side * 1.19, 1.93, v, 0.132, 0.194, 0.121, red);
      }
    }
    f.box(0, 2.46, 0, 0.19, 0.121, 4.41, ebony);
  }
  for (const side of [-1, 1]) {
    f.box(0, 1.72, 1.84 * side, 1.74, 0.11, 0.147, brass, Skin.Brass);
    f.box(0, 0.829, 2.61 * side, 1.34, 0.105, 0.94, wood);
    for (let i = -3; i <= 3; i++) {
      f.box(0.191 * i, 0.68, 2.61 * side, 0.042, 0.31, 0.978, ebony);
    }
    f.box(side * 0.72, 1.03, 2.48, 0.049, 0.57, 0.057, wood);
    if (side > 0) f.box(0, 1.28, 2.48, 1.52, 0.073, 0.068, wood);
    f.box(side * 0.655, 1.394, 2.48, 0.065, 0.17, 0.072, ebony);
    f.box(side * 0.655, 1.55, 2.48, 0.158, 0.21, 0.141, 0xff9b52, Skin.Paper);
  }
  f.box(0, 1.97, 0, 1.94, 0.11, 3.54, wood);
  f.box(0, 0.821, 0, 1.72, 0.21, 3.36, 0x997142);
  f.box(0, 1.21, 0, 1.61, 0.52, 0.968, 0xb16a32, Skin.Timber);
  for (const side of [-1, 1]) {
    if (rich) paperLamp(f.at(0.73 * side, 1.46, -1.73), 0.168);
    lantern(f.at(side * 0.67, 0.971, -1.94), 0.118, 0);
  }
  lantern(f.at(0, 1.694, 0), 0.174);
}
const cedar = 0x96603a;
function jetty(f: Frame, width: number, depth: number, cherry: boolean) {
  f.box(0, 0.69, depth * 0.5, width, 0.22, depth, 0x76503b, Skin.Timber);
  for (let i = 0; i <= Math.ceil(width / 2.7); i++) {
    const x = width * (i / Math.ceil(width / 2.7) - 0.5);
    f.post(x, 0.54, depth - 0.18, 0.145, 1.49, ebony);
    f.post(x, 1.23, depth - 0.18, 0.16, 0.085, brass, Skin.Brass);
    if (depth > 2.1 && i % 2 === 0) lantern(f.at(x, 1.48, depth - 0.18), 0.148, 0);
  }
  if (cherry) return;
  for (let j = 0; j < 9; j++) {
    const step = Math.min(0.31, depth / 9);
    const top = 0.8 + (1.5 * j) / 8;
    f.box(-width * 0.14, (top + 0.64) / 2, (8.5 - j) * step, width * 0.31, top - 0.64, step + 0.02, wood);
  }
  if (depth < 2.1) return;
  for (let j = 0; j < 4; j++) {
    const x = width * 0.27 + (j % 2) * 0.72,
      z = depth < 2 ? 0.41 + Math.floor(j / 2) * 0.72 : 0.65 + Math.floor(j / 2) * 0.77;
    f.box(x, 1.18, z, 0.683, 0.72, 0.69, cedar, Skin.Timber);
    f.box(x, 1.4, z, 0.711, 0.05, 0.72, ebony);
  }
}

export function buildHarbour(city: Fabric) {
  const rand = city.random;
  const boats = [
    [-9.73, 25.25, 1.27],
    [2.91, 22.4, -0.36],
    [-6.91, 63, 0.82],
    [10.17, 86, -0.41],
    [-7.6, 105, 0.89],
    [6.2, 140, 0.28],
    [10.6, 121, -0.54],
    [5.27, 128, 0.11],
    [1.21, 145, -0.19],
    [-8, -31, 0.33],
    [1, -68, 0.84],
  ].map(([x, s, angle], i) => {
    const f = city.parcel('Canal boat ' + i);
    const group = f.cell.group;
    f.cell.worldLights = false;
    group.userData.moving = true;
    skiff(f, i % 3 !== 1);
    group.scale.setScalar(i === 1 ? 0.571 : i === 0 ? 0.61 : i > 3 ? 0.62 : 0.775);
    group.position.set(x, 0, -s);
    group.rotation.y = angle;
    // Only world-anchored lights use the baked street field.

    city.halos.push(x, 1.44 * group.scale.x, -s, 2.48, 0.86);
    return { group, x, s, angle };
  });
  moorings(city);
  const f = city.parcel('Lower berths and piling');
  // Small covered berth at the cherry landing. The boats sit clear of its piles.
  const shed = f.at(-14.49, 0.8, 23.94, -pi / 2);
  for (const e of [-1, 1]) {
    for (const u of [-2.12, 0, 2.12]) {
      shed.post(u, 1.27, 0.42 * e, 0.079, 2.73, wood);
      shed.post(u, 0.19, 0.42 * e, 0.102, 0.38, brass, Skin.Brass);
      if (e === 1) {
        shed.beam([u, 1.92, 0.42], [u, 2.62, 1.11], 0.074, 0.09, wood);
        shed.box(u, 2.62, 0.71, 0.12, 0.13, 1.02, ebony);
        shed.post(u, 2.34, 1.08, 0.019, 0.57, ebony);
        paperLamp(shed.at(u, 1.97, 1.08), 0.186);
      }
    }
    shed.box(0, 2.59, 0.42 * e, 5.1, 0.21, 0.223, wood);
    shed.box(0, 0.64, 0.42 * e, 4.4, 0.09, 0.12, wood);
  }
  roof(shed.at(0, 2.78, 0), 5.85, 2.69, 0.96, 2);
  {
    const post = shed.at(0, 0, 0.69);
    for (let j = -4; j <= 4; j++) post.box(j * 0.52, 0.34, 0, 0.044, 0.69, 0.06, ebony);
    post.box(0, 0.35, 0, 4.23, 0.067, 0.075, wood);
    post.box(0, 0.705, 0, 4.3, 0.08, 0.08, wood);
  }
  // Posts and stringers below the cherry landing, beyond the circulation deck.
  for (let j = 0; j < 8; j++) {
    const h = 0.725 + (1.5 * j) / 7;
    f.box(-14.1 - j * 0.216, (h + 0.7) * 0.5, 32.37, 0.29, h - 0.55, 2.733, 0xa07a5a);
    for (const s of [31.09, 33.66]) f.box(-14.1 - j * 0.216, h - 0.075, s, 0.31, 0.27, 0.125, ebony);
  }
  for (let i = 0; i < 17; i++) {
    const s = 22.04 + 0.44 * i;
    const x = -13.94 - 0.47 * Math.sin(i * 2.66);
    f.shape(
      'rock',
      x,
      0.195,
      s,
      0.499 + 0.29 * Math.cos(i),
      0.36 + 0.28 * Math.sin(i),
      0.55,
      0x565548,
      Skin.Rock,
      0.92,
      i,
    );
    const tuft = f.at(x, 0.28 + 0.24 * Math.sin(i), s);
    tuft.shape('rock', -0.06, 0.04, 0, 0.41, 0.208, 0.394, 0x343b28, Skin.Rock, 0.82, i);
    for (let k = 0; k < 17; k++) {
      const a = k * 2.41 + i,
        u = 0.31 * Math.sin(a),
        v = 0.31 * Math.cos(a);
      const h = 0.15 + 0.157 * Math.cos(i + k * 1.73);
      const tip: Point = [u * 1.4, h + 0.09, v * 1.4];
      const middle: Point = [u, h + 0.137, v];
      const leaf = k % 2 ? 0x384234 : 0x617242;
      tuft.face(
        [u * 0.2, 0, v * 0.2],
        [u + 0.033, h + 0.112, v + 0.023],
        middle,
        [u - 0.033, h + 0.112, v - 0.023],
        leaf,
        Skin.Leaf,
      );
      tuft.face(
        [u - 0.033, h + 0.112, v - 0.023],
        middle,
        [u + 0.033, h + 0.112, v + 0.023],
        tip,
        leaf,
        Skin.Leaf,
      );
    }
  }
  // Cut stone water steps at the upper end of the cherry berth.
  // The top landing meets the quay behind its continuous safety rail.
  const steps = f.at(-12.29, 0, 51.28);
  steps.box(-0.6, 1.01, 4.13, 5.49, 2.58, 1.62, 0x665952, Skin.Stone);
  for (let j = 0; j < 12; j++) {
    const y = 0.265 + j * 0.185;
    steps.box(0, y * 0.5, j * 0.29, 4.17, y, 0.302, 0x8b8076, Skin.Stone);
    steps.box(0, y - 0.065, j * 0.29 - 0.14, 4.24, 0.13, 0.084, 0xbca485, Skin.Stone);
  }
  for (const e of [-1, 1]) {
    steps.beam([e * 2.16, 0.27, -0.18], [e * 2.16, 2.39, 3.5], 0.221, 0.29, 0x665952, Skin.Stone);
    steps.post(e * 2.13, 1.635, 3.93, 0.172, 3.13, ebony);
    lantern(steps.at(e * 2.13, 3.46, 3.93), 0.218);
    steps.shape('taper', e * 2.13, 3.88, 3.93, 0.48, 0.251, 0.48, slate, Skin.Tile);
    steps.post(e * 2.13, 4.1, 3.93, 0.09, 0.24, brass, Skin.Brass);
  }
  const pier = f.at(-14.95, 0.8, 29, -pi / 2);
  for (let i = -2; i <= 2; i++) {
    const v = i * 1.06;
    pier.post(v, 0.43, 0.67, 0.063, 0.92, ebony);
    pier.post(v, 0.935, 0.67, 0.089, 0.11, brass, Skin.Brass);
    if (i % 2 === 0) lantern(pier.at(v, 1.18, 0.67), 0.141);
    if (i < 2) {
      pier.box(v + 0.53, 0.53, 0.67, 1.07, 0.077, 0.087, wood);
      pier.box(v + 0.53, 0.25, 0.67, 1.07, 0.049, 0.047, red);
    }
  }
  for (const [side, s, w, d] of [
    [-1, 28.22, 13.38, 2.05],
    [1, 13, 8, 1.27],
    [-1, 65, 13, 4],
    [1, 43, 9.4, 3.8],
    [1, 85, 11, 3.44],
    [1, 119, 10, 2.15],
    [-1, -30, 22, 4],
  ]) {
    jetty(f.at(bank(side, s), 0, s, (side * pi) / 2), w, d, side < 0 && s === 28.22);
  }
  for (const side of [-1, 1]) {
    const x = bank(side, side === 1 ? 12 : 29);
    const stations = side === 1 ? [9.11, 12.16, 15.9] : [23.24, 26.32, 32.97, 34.78];
    for (const s of stations) {
      const fixture = f.at(x - side * 0.96, 0.8, s);
      const stone = 0x807663;
      fixture.post(0, 0.09, 0, 0.308, 0.18, stone, Skin.Stone);
      fixture.post(0, 0.445, 0, 0.148, 0.59, stone, Skin.Stone);
      for (const h of [0.235, 0.675, 0.755])
        fixture.post(0, h, 0, h > 0.7 ? 0.306 : 0.19, 0.095, stone, Skin.Stone);
      lantern(fixture.at(0, 1.03, 0), 0.194);
      fixture.shape('taper', 0, 1.38, 0, 0.429, 0.19, 0.429, slate, Skin.Tile);
      fixture.shape('taper', 0, 1.54, 0, 0.228, 0.18, 0.228, slate, Skin.Tile);
      fixture.shape('round', 0, 1.67, 0, 0.086, 0.122, 0.086, brass, Skin.Brass);
    }
  }
  for (const side of [-1, 1]) {
    for (const [s, len, rise] of [
      [-42, 15, 4],
      [side < 0 ? 21 : 36, 6.12, 1.41],
      [side < 0 ? 44 : 52, 10, 2.3],
      [side < 0 ? 80 : 68, 9, 1.91],
      [115, 7, 2],
      [144, 22, 6.8],
    ]) {
      const rock = city.parcel('Breakwater ' + s);
      for (let j = 0; j < 87; j++) {
        const u = s + len * (rand() - 0.5),
          k = rand(),
          w = (0.29 + rand() * 1.25) * (1.5 - k);
        const x = bank(side, u) - side * k * 4.1,
          H = rise * (1 - k) ** 2 * rand();
        // The port blade swings back along this stretch of the west
        // breakwater. Reserve its sweep including the yawed long rock axis.
        const reach = s === 21 ? Math.min(x, -12.72 - 1.66 * w) : x;
        rock.shape(
          'rock',
          reach,
          H * 0.46 - 0.1,
          u,
          w,
          H * 0.55 + w * 0.36,
          w * (0.66 + rand()),
          rand() > 0.5 ? 0x46554a : 0x736956,
          Skin.Rock,
          0.66 + rand() * 0.42,
          rand() * pi,
        );
      }
    }
    for (let j = 0; j < 24; j++) {
      const u = 114 + j * 2.48;
      const y = street(u),
        x = bank(side, u);
      f.shape(
        'rock',
        x - side * (0.1 + rand()),
        y * 0.34,
        u,
        2.7,
        y * 0.53,
        3 + rand() * 3,
        0x55534a,
        Skin.Rock,
        0.83 + rand() * 0.37,
        rand() * 0.64,
      );
    }
  }
  return (seconds: number) => {
    for (const [i, { group, x, s, angle }] of boats.entries()) {
      const phase = seconds * 1.53 + i * 4.12;
      group.position.set(
        x + 0.09 * Math.sin(phase * 0.63),
        0.06 * Math.sin(phase * 1.43),
        -s + 0.15 * Math.cos(phase * 0.39),
      );
      group.rotation.set(
        0.019 * Math.sin(phase),
        angle + 0.019 * Math.cos(phase * 0.56),
        0.034 * Math.cos(phase * 1.14),
      );
    }
  };
}

export function driftingLights(city: Fabric) {
  const g = new BufferGeometry(),
    p: number[] = [],
    ph: number[] = [];
  for (let i = 0; i < 2000; i++) {
    const r = city.random,
      kind = i < 680 ? 0 : 1;
    const x = kind ? (r() - 0.5) * 60 : 4 + (r() - 0.5) * 2.8;
    const s = kind ? r() * 268 - 18 : 184 + (r() - 0.5) * 2.8;
    if (kind && interiorAt(x, s)) continue;
    p.push(x, kind ? street(s) : 1.02, -s);
    ph.push(r(), r(), kind);
  }
  // The third family of particles condenses over the bath inlets and kettle.
  for (const h of HOUSES) {
    if (h.kind !== 'bath' && h.kind !== 'tea') continue;
    for (const sign of h.kind === 'tea' ? [-1] : [-1, 1]) {
      const bath = h.kind === 'bath';
      const origin = h.x + h.side * (h.depth * 0.44 + (bath ? 1.38 : 0));
      const s = h.s - h.side * sign * (h.span / 4 + 0.61);
      for (let k = 0; k < 39; k++) {
        p.push(
          origin + (city.random() - 0.5) * (bath ? 0.65 : 0.19),
          street(s) + (bath ? 0.64 : 1.29),
          -(s + (city.random() - 0.5) * (bath ? 1.52 : 0.19)),
        );
        ph.push(city.random(), city.random(), 2);
      }
    }
  }
  g.setAttribute('position', new Float32BufferAttribute(p, 3));
  g.setAttribute('phase', new Float32BufferAttribute(ph, 3));
  const resolution = { value: 720 };
  const particles = new Points(
    g,
    new ShaderMaterial({
      uniforms: { ...city.paint.uniforms, resolution },
      transparent: true,
      ...lightBlend,
      depthWrite: false,
      vertexShader: `uniform float time,resolution;attribute vec3 phase;varying float life,petal;
 void main(){
 petal=phase.z;
 life=fract(phase.x+time*(petal>1.5?.29:mix(.26,.036,petal))*(.7+.82*phase.y));
 vec3 q=position;
 if(petal<.5){
 q.xz+=(vec2(4.,-184.)-q.xz)*life;
 q.y+=life*(2.4+phase.y*3.69);
 q.x+=sin(phase.y*44.+life*14.)*.124+sin(time*3.+q.y*.65)*life*.67;
 }else if(petal>1.5){
 q.y+=life*(1.18+.49*phase.y);
 q.xz+=life*.22*vec2(cos(time*1.7+life*7.+phase.y),sin(time*1.34+life*5.+phase.y*4.));
 }else{
 q.y+=(1.-life)*10.;
 q.x+=1.9*sin(life*12.+phase.y*29.);
 q.z+=life*7.;
 }
 vec4 m=modelViewMatrix*vec4(q,1.);
 gl_Position=projectionMatrix*m;
 float size=petal>1.5?.32+.86*life:mix(.33*(1.-life)+.036,.046,petal);
 gl_PointSize=clamp(resolution*size/max(-m.z,.01),1.,petal>1.5?235.:83.);
 }`,
      fragmentShader: `uniform float lit,day;varying float life,petal;
 void main(){vec2 q=gl_PointCoord-.5;
 float a=exp(-dot(q,q)*18.)*sin(life*3.14159265);
 if(petal>1.5) gl_FragColor=vec4(.89,.86,.82,a*(.008+.019*lit+.013*day));
 else gl_FragColor=mix(vec4(1.,.29+.43*(1.-life),.13,a*.53),vec4(1.,.72,.63,a*(.12+.51*day+.09*lit)),petal);}
 `,
    }),
  );
  particles.name = 'Petals and rising embers';
  particles.frustumCulled = false;

  particles.onBeforeRender = (renderer) => {
    resolution.value = renderer.getRenderTarget()?.height ?? renderer.domElement.height;
  };
  city.scene.add(particles);
  const f = city.parcel('Brazier');
  f.glow(4, 4.6, 179, 12, -0.17);
  f.glow(4, 3, 182, 23, -0.47);
  f.glow(4, 3, 181, 7, -0.22);
  for (let j = 0; j < 14; j++) {
    const a = (j * 2 * pi) / 14;
    const A: Point = [4 + Math.cos(a), 1, 184 + Math.sin(a)],
      B: Point = [4 + Math.sin(a) * 0.35, 3.31 + city.random() * 1.02, 184 + Math.cos(a) * 0.36];
    f.beam(A, B, 0.131, 0.131, 0xd9651f, Skin.Fire, 'taper');
  }
}
