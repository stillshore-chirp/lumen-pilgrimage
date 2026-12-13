import { AdditiveBlending, BufferGeometry, Float32BufferAttribute, Points, ShaderMaterial } from 'three';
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
  roof(f.at(0, 2, 0, pi / 2), 4.35, 2.44, rich ? 0.64 : 0.34, 1, rich ? slate : 0x69462b);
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
function jetty(f: Frame, width: number, depth: number) {
  f.box(0, 0.69, depth * 0.5, width, 0.22, depth, 0x76503b, Skin.Timber);
  for (let i = 0; i <= Math.ceil(width / 2.7); i++) {
    const x = width * (i / Math.ceil(width / 2.7) - 0.5);
    f.post(x, 0.54, depth - 0.18, 0.145, 1.49, ebony);
    f.post(x, 1.23, depth - 0.18, 0.16, 0.085, brass, Skin.Brass);
    if (i % 2 === 0) lantern(f.at(x, 1.48, depth - 0.18), 0.148, 0);
  }
  for (let j = 0; j < 9; j++) {
    const step = Math.min(0.31, depth / 9);
    const top = 0.8 + (1.5 * j) / 8;
    f.box(-width * 0.14, (top + 0.64) / 2, (8.5 - j) * step, width * 0.31, top - 0.64, step + 0.02, wood);
  }
  if (depth < 1.55) return;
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
    [-10.23, 29.3, 1.16],
    [4.94, 34.5, -0.29],
    [-6.91, 63, 0.82],
    [10.17, 86, -0.41],
    [-7.6, 105, 0.89],
    [6.2, 140, 0.28],
    [10.6, 121, -0.54],
    [-8, -31, 0.33],
    [1, -68, 0.84],
  ].map(([x, s, angle], i) => {
    const f = city.parcel('Canal boat ' + i);
    const group = f.cell.group;
    f.cell.worldLights = false;
    skiff(f, i % 3 !== 1);
    group.position.set(x, 0, -s);
    group.rotation.y = angle;
    // Only world-anchored lights use the baked street field.

    city.halos.push(x, 1.44, -s, 3.13, 0.68);
    return { group, x, s, angle };
  });
  const f = city.parcel('Lower berths and piling');
  for (const [side, s, w, d] of [
    [-1, 29, 11.8, 1.32],
    [1, 13, 8, 1.27],
    [-1, 65, 13, 4],
    [1, 43, 9.4, 3.8],
    [1, 85, 11, 3.44],
    [1, 119, 10, 2.15],
    [-1, -30, 22, 4],
  ]) {
    jetty(f.at(bank(side, s), 0, s, (side * pi) / 2), w, d);
  }
  for (const side of [-1, 1]) {
    for (const [s, len, rise] of [
      [-42, 15, 4],
      [side < 0 ? 44 : 52, 10, 2.3],
      [side < 0 ? 80 : 68, 9, 1.91],
      [115, 7, 2],
      [144, 22, 6.8],
    ]) {
      const rock = city.parcel('Breakwater ' + s);
      for (let j = 0; j < 87; j++) {
        const u = s + len * (rand() - 0.5),
          k = rand(),
          w = (0.29 + rand() * 1.43) * (1.5 - k);
        const x = bank(side, u) - side * k * 4.1,
          H = rise * (1 - k) ** 2 * rand();
        rock.shape(
          'rock',
          x,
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
      blending: AdditiveBlending,
      depthWrite: false,
      vertexShader: `uniform float time,resolution;attribute vec3 phase;varying float life,petal;
 void main(){
 petal=phase.z;
 life=fract(phase.x+time*(petal>1.5?.29:mix(.26,.036,petal))*(.7+.82*phase.y));
 vec3 q=position;
 if(petal<.5){
 q.xz+=(vec2(4.,-184.)-q.xz)*life;
 q.y+=life*(3.+phase.y*5.);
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
 float size=petal>1.5?.32+.86*life:mix(.46*(1.-life)+.04,.046,petal);
 gl_PointSize=clamp(resolution*size/max(-m.z,.01),1.,petal>1.5?235.:83.);
 }`,
      fragmentShader: `uniform float lit,day;varying float life,petal;
 void main(){vec2 q=gl_PointCoord-.5;
 float a=exp(-dot(q,q)*18.)*sin(life*3.14159265);
 if(petal>1.5) gl_FragColor=vec4(.89,.86,.82,a*(.008+.019*lit+.013*day));
 else gl_FragColor=mix(vec4(1.,.29+.43*(1.-life),.13,a*.77),vec4(1.,.72,.63,a*(.12+.51*day+.09*lit)),petal);}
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
  f.glow(4, 3, 182, 31, -1.31);
  f.glow(4, 3, 181, 13, -0.83);
  for (let j = 0; j < 14; j++) {
    const a = (j * 2 * pi) / 14;
    const A: Point = [4 + Math.cos(a), 1, 184 + Math.sin(a)],
      B: Point = [4 + Math.sin(a) * 0.35, 3.5 + city.random() * 1.5, 184 + Math.cos(a) * 0.36];
    f.beam(A, B, 0.131, 0.131, 0xd9651f, Skin.Fire, 'taper');
  }
}
