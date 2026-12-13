import {
  CanvasTexture,
  DoubleSide,
  BufferGeometry,
  Float32BufferAttribute,
  Mesh,
  ShaderMaterial,
  Vector3,
  Uint16BufferAttribute,
  Uint8BufferAttribute,
} from 'three';
import { coastRandom } from '../../terrain';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import { BANK_TREES, GARDENS, TOWN, bank, street } from './kasumiLayout';
import { type Fabric, type Frame, type Point, Skin, ebony, pi } from './fabric';
import { atmosphere, daylight } from './pigments';

// Four clusters per species. Alpha cutouts carry the little lobes and petals,
// while the distribution, angle and light of every spray are in three dimensions.
function sprays() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 768;
  const g = canvas.getContext('2d')!,
    rand = coastRandom(9817);
  for (let species = 0; species < 3; species++)
    for (let cell = 0; cell < 4; cell++) {
      g.save();
      g.translate(cell * 256 + 128, species * 256 + 128);
      const count = species === 1 ? 241 : species === 0 ? 113 : 145;
      for (let i = 0; i < count; i++) {
        const a = i * 2.39996 + rand() * 0.34,
          R = 105 * Math.pow(rand(), species === 1 ? 0.66 : 0.52);
        const x = R * Math.cos(a),
          y = R * Math.sin(a) * (0.69 + 0.31 * rand());
        const k = Math.round(100 + rand() * 152);
        g.save();
        g.translate(x, y);
        g.rotate(a + rand() * 1.4);
        g.fillStyle = 'rgb(' + k + ',' + k + ',' + k + ')';
        const r = species === 1 ? 3.8 + rand() * 6.8 : 5.4 + rand() * 9.2;
        g.beginPath();
        if (species === 1) {
          for (let j = 0; j < 5; j++) {
            g.rotate(pi * 0.4);
            g.moveTo(0, 0);
            g.bezierCurveTo(-r * 0.88, -r * 0.83, -r * 0.21, -r * 1.15, 0, -r * 0.84);
            g.bezierCurveTo(r * 0.2, -r * 1.15, r * 0.88, -r * 0.83, 0, 0);
          }
        } else if (species === 0) {
          for (let j = 0; j < 7; j++) {
            const u = (j - 3) * 0.707,
              b = r * (1.5 - 0.25 * Math.abs(j - 3));
            g.lineTo(Math.cos(u - 0.23) * b * 0.41, Math.sin(u - 0.23) * b * 0.41);
            g.lineTo(Math.cos(u) * b, Math.sin(u) * b);
            g.lineTo(Math.cos(u + 0.23) * b * 0.41, Math.sin(u + 0.23) * b * 0.41);
          }
        } else g.ellipse(0, 0, r * 1.62, r * 0.48, 0, 0, 2 * pi);
        g.closePath();
        g.fill();
        g.restore();
      }
      g.restore();
    }
  const map = new CanvasTexture(canvas);
  map.flipY = false;
  map.anisotropy = 2;
  return map;
}

function crowns(city: Fabric, rng: () => number, blossom: CanvasTexture) {
  const material = new ShaderMaterial({
    uniforms: { ...city.paint.uniforms, blossom: { value: blossom } },
    side: DoubleSide,
    // Evaluate the slowly varying irradiance at the spray corners. Petal
    // cutouts and their high frequency highlights still resolve per pixel.
    vertexShader:
      daylight +
      `
 attribute vec3 tint;
 varying vec2 tex;
 varying vec3 base,litPetal;
 varying float haze;
 void main(){
 vec3 p=position;
 float bend=.045*sin(p.z*.76+p.x*.34+time*1.35)+.021*cos(time*2.3+p.y*4.3+p.x);
 p+=vec3(1.,.58,.23)*bend;
 vec3 petal=tint*1.31;
 tex=uv;
 gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
 vec4 fieldAt=townField(p);
 float up=1.-smoothstep(1.3,7.5,p.y-fieldAt.a*25.5);
 float sky=sunlit(p);
 float scatter=clouds(p.xz*vec2(.63,.49)+p.y*.61);
 vec4 l=incident(p);
 float maple=step(petal.g*2.,petal.r);
 petal*=mix(vec3(1.),vec3(.68,.784,.72),maple);
 vec3 diff=petal*mix(vec3(.19,.31,.43),vec3(.81,.936,1.),day)*(.38+.62*sky);
 vec3 pool=lit*(.073+.43*fieldAt.r)*up*up*vec3(1.,.502,.209)*petal;
 vec3 light=petal*vec3(1.,.514,.224)*(.361*l.w+.407*max(0.,-l.y));
 base=(diff*.141+pool*.291)*(.29+1.27*scatter)+light*.16+petal*vec3(.491,.19,.046)*lit*up*scatter;
 litPetal=(.57*diff+.714*pool)*(.29+1.27*scatter)+light*.86;
 haze=veil(distance(cameraPosition,p));
 }`,
    fragmentShader:
      atmosphere +
      `
 uniform sampler2D blossom;
 varying vec3 base,litPetal;
 varying vec2 tex;
 varying float haze;
 void main(){
 vec4 stamp=texture2D(blossom,tex);
 if(stamp.a<.39||length(fwidth(tex))>.147)discard;
 vec3 c=(base+litPetal*stamp.r)*(.73+.27*smoothstep(.35,.85,stamp.a));
 c+=vec3(.048,.055,.047)*day;
 c=mix(c,air(.2),haze);
 gl_FragColor=vec4(lightGrade(c),focalDepth());
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
 }`,
  });
  const pos: number[] = [],
    uv: number[] = [],
    tint: number[] = [],
    indices: number[] = [];
  const a = new Vector3(),
    b = new Vector3();
  function spray(x: number, y: number, s: number, size: number, kind: number, diffuse: number, random = rng) {
    const u = random() * pi * 2,
      v = (random() - 0.5) * 2.58,
      axis = random() * 2 * pi;
    a.set(Math.cos(u), 0, Math.sin(u)).multiplyScalar(size);
    b.set(-Math.sin(u) * Math.sin(v), Math.cos(v), Math.cos(u) * Math.sin(v)).multiplyScalar(size * 0.85);
    const start = pos.length / 3,
      j = Math.floor(random() * 4);
    const tone = diffuse * (0.67 + 0.58 * random()),
      rose = random() * 0.12;
    for (let i = 0; i < 4; i++) {
      const z = axis + i * pi * 0.5,
        A = Math.cos(z),
        B = Math.sin(z);
      pos.push(x + A * a.x + B * b.x, y + A * a.y + B * b.y, -s + A * a.z + B * b.z);
      const c = tone * (0.94 + 0.19 * B);
      if (kind === 1) tint.push(c * 0.96, c * (0.954 - rose * 0.35), c * (0.892 - rose * 0.45));
      else if (kind === 0) tint.push(c * 0.748, c * (0.098 + rose * 0.84), c * 0.048);
      else tint.push(0.225 * c, 0.326 * c, 0.196 * c);
      uv.push((j + (i === 1 || i === 2 ? 1 : 0)) / 4, (kind + (i > 1 ? 1 : 0)) / 3);
    }
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
  const foliage: { geo: BufferGeometry; count: number; visible: number; reflected: number }[] = [];
  function flush(name = 'Maple, cherry and evergreen sprays') {
    if (!pos.length) return;
    const geo = new BufferGeometry();

    // Keep all four vertices of a spray together. A stable permutation lets
    // the draw range thin every part of a distant crown by the same fraction.
    const count = indices.length / 6;
    for (let j = count - 1; j > 0; j--) {
      const k = ((j * 2654435761) >>> 0) % (j + 1);
      for (let a = 0; a < 6; a++) {
        const tmp = indices[j * 6 + a];
        indices[j * 6 + a] = indices[k * 6 + a];
        indices[k * 6 + a] = tmp;
      }
    }
    geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
    geo.setAttribute(
      'uv',
      new Uint16BufferAttribute(
        uv.map((v) => Math.round(v * 65535)),
        2,
        true,
      ),
    );
    geo.setAttribute(
      'tint',
      new Uint8BufferAttribute(
        tint.map((v) => Math.min(255, Math.round(v * 170))),
        3,
        true,
      ),
    );
    geo.setIndex(indices.slice());
    geo.computeBoundingSphere();
    const range = { geo, count, visible: count, reflected: count };
    foliage.push(range);
    const mesh = new Mesh(geo, material);
    // The reflected image is filtered and then perturbed by the canal.
    // Keep a stable subset per crown, restoring the full range for either eye.
    mesh.onBeforeRender = (renderer) => {
      geo.setDrawRange(0, 6 * (PlanarReflectionPass.active(renderer) ? range.reflected : range.visible));
    };
    mesh.name = name;
    city.scene.add(mesh);
    pos.length = uv.length = tint.length = indices.length = 0;
  }
  function density(eye: Vector3, high: boolean) {
    for (const range of foliage) {
      const { geo, count } = range;
      const d = Math.max(0, geo.boundingSphere!.distanceToPoint(eye));
      const keep = Math.min(1, Math.max(high ? 0.36 : 0.2, (high ? 75 : 43) / Math.max(1, d)));
      range.visible = Math.ceil(keep * count);
      range.reflected = Math.ceil(range.visible * (high ? 0.37 : 0.22));
    }
  }
  return { spray, flush, density };
}

// Keep drooping branches above the west landing's 4.74 m ridge and
// through the short transition to the over-water part of the crown.
function clearLanding(s: number, y: number) {
  return Math.max(y, 5.14 - Math.max(0, 32.6 - s) * 0.85);
}

export function growGardens(city: Fabric, blossom = sprays()) {
  const rng = coastRandom(8438),
    { spray, flush, density } = crowns(city, rng, blossom);
  // A spray may trail low over the water. Over the path, keep the
  // first fork and the underside of every limb above jumping eye height.
  function forkAt(x: number, y: number, s: number): Point {
    return [x + (s === 6 && x > 0 ? 0.29 : 0.09), y + 3.42, s + 0.13];
  }
  function tree(f: Frame, x: number, y: number, s: number, r: number, kind: number, lean = 0, overhang = false) {
    const bark = 0x342921,
      depth = r * 0.78;
    const base: Point = [x, y, s],
      fork = forkAt(x, y, s);
    f.beam(base, [x - 0.13, y + 1.37, s + 0.07], 0.35, 0.35, bark, Skin.Timber, 'branch');
    f.beam([x - 0.13, y + 1.19, s + 0.07], fork, 0.266, 0.266, bark, Skin.Timber, 'branch');
    f.post(x, y + 0.12, s, 0.64, 0.29, 0x595644, Skin.Stone);
    // On the stepped parts the ground may rise by a metre beneath one branch.
    const lift = (station: number) => Math.max(0, street(station) - street(s));
    const leader: Point = s === 11 ? [x + 0.71, y + 4.42, s - 0.63] : fork;
    if (s === 11) f.beam(fork, leader, 0.16, 0.164, bark, Skin.Wood, 'branch');
    // The two watch houses have deep eaves. Let the crown fan along
    // the lane above the stairs while keeping the trunk at the rail.
    const train = (u: number) =>
      s === 156 && u < x ? x + (u - x) * 0.155 : s === 151 && u > x ? x + (u - x) * 0.22 : u;
    const count = kind === 2 ? 10 : 19;
    for (let j = 0; j < count; j++) {
      const sector = j % 5,
        angle = sector * 1.25663 + 0.21 * x;
      const a = angle + (rng() - 0.5) * 1.61,
        v = 0.28 + 0.72 * Math.sqrt(rng()),
        R = r * v;
      const crotch: Point = [
        train(x + lean * (s === 11 ? 0.79 : overhang && x > 0 ? 0.91 : 0.25) + r * 0.21 * Math.cos(angle)),
        y + (s === 11 ? 4.41 : 3.69) + Math.sin(angle) * 0.28 + lift(s + depth * 0.26 * Math.sin(angle)),
        s + depth * 0.26 * Math.sin(angle),
      ];
      if (j < 5) f.beam(leader, crotch, 0.172, 0.172, bark, Skin.Wood, 'branch');
      const bx = lean + R * Math.cos(a) * (overhang ? (x > 0 ? 0.64 : 0.86) : 1),
        bs = depth * v * Math.sin(a) + (overhang ? (x > 0 ? -0.38 : 1.59) : s === 39 ? -3.35 : 0);
      const by = (overhang ? 5.11 : s === 39 ? 2.73 : 3.65) + r * (0.89 - v * 0.74) + rng() * 1.31;
      const elbow: Point = [
        train(x + bx * (s === 11 ? 0.83 : 0.59)),
        y + 3.43 + (by - 3.4) * 0.31 + rng() * 0.64 + lift(s + bs * 0.71),
        s + bs * 0.71,
      ];
      const tip: Point = [train(x + bx), y + by + lift(s + bs), s + bs];
      f.beam(crotch, elbow, 0.104, 0.104, bark, Skin.Wood, 'branch');
      f.beam(elbow, tip, 0.069, 0.069, bark, Skin.Wood, 'branch');
      for (let k = 0; k < 5; k++) {
        const x0 = x + bx + (rng() - 0.5) * r * (overhang && x > 0 ? 0.32 : 0.52),
          z0 = s + bs + (rng() - 0.5) * r * 0.46;
        const trailing = s === 39 && x0 > bank(-1, z0) + 0.39;
        const cascade = trailing ? (x0 - x) * 0.23 + 0.47 : overhang && x > 0 && x0 > x ? 1.37 : 0;
        const budY = Math.max(
          y + (trailing ? 2.06 : 3.59 + lift(z0)),
          y + by + (rng() - 0.55) * r * 0.59 - cascade,
        );
        const h = s === 39 ? clearLanding(z0, budY) : budY;
        f.beam(tip, [train(x0), h, z0], 0.027, 0.027, 0x412c21, Skin.Wood, 'branch');
        const m = kind === 2 ? 6 : 17;
        spray(train(x0), h, z0, 0.119 * r, kind, 0.86);
        for (let i = 1; i < m; i++) {
          const dx = (rng() - 0.5) * r * 0.4,
            ds = (rng() - 0.5) * r * 0.38,
            dy = (rng() - 0.53) * r * 0.31;
          const Y = Math.max(
            y + (trailing ? 1.88 : 3.54 + lift(z0 + ds)),
            h + dy + (trailing ? Math.sin(i * 0.43) * 0.32 : 0),
          );
          const exposure = 0.41 + 0.33 * v + (0.21 * (Y - y - 4)) / r + 0.09 * Math.cos(a) + 0.18 * (i / m);
          const scale = (0.056 + 0.087 * rng()) * r;
          const near = overhang || s === 39 || s === 78 || kind === 2;
          const u = train(x0 + dx * (near ? 0.73 : 1));
          const along = z0 + ds * (near ? 0.73 : 1);
          const nearY = h + (Y - h) * 0.73;
          const top = s === 39 ? clearLanding(along, nearY) : near ? nearY : Y;
          if (kind === 2 || (near && Math.abs(top - h) + Math.abs(dx) + Math.abs(ds) > 0.58))
            f.beam(
              [train(x0), h, z0],
              [u, top, along],
              kind === 2 ? 0.024 : 0.012,
              kind === 2 ? 0.022 : 0.01,
              bark,
              Skin.Wood,
              'rib',
            );
          spray(u, top, along, scale, kind, exposure);
        }
      }
    }
  }
  for (const b of BANK_TREES) {
    const f = city.parcel('Riverside branches ' + Math.floor(b.s / 48));
    const y = street(b.s),
      over = b.s === 6;
    const drift = over
      ? b.side < 0
        ? 9.98
        : 2.24
      : b.flower
        ? b.s === 39
          ? -0.99
          : -b.side * 1.53
        : b.side * (b.s === 11 ? 2.24 : b.s === 73 ? 6.29 : b.s === 58 ? 3.38 : b.s === 53 ? 3.62 : 0.17);
    tree(f, b.x, y, b.s, b.s === 73 ? 2.08 : b.s === 58 ? 3.33 : b.size, b.flower, drift, over);
    // The lower twigs trail into the light. Use an independent seed, so a
    // change to the foreground doesn't redistribute the rest of the garden.
    let source = forkAt(b.x, y, b.s);
    if (b.s === 11) {
      const raised: Point = [b.x + 0.96, y + 4.19, b.s + 1.28];
      f.beam(source, raised, 0.125, 0.123, 0x402c21, Skin.Timber, 'branch');
      source = raised;
      const dip = coastRandom(573920);
      for (let k = 0; k < 12; k++) {
        const a = k * 2.4,
          v = 0.14 + 0.24 * dip();
        const end: Point = [b.x + v * Math.cos(a), y + 2.32 + dip() * 0.99, b.s + v * Math.sin(a)];
        f.beam(source, end, 0.031, 0.029, 0x4d2521, Skin.Wood, 'branch');
        for (let j = 0; j < 31; j++) {
          const point: Point = [
            end[0] + 0.31 * (dip() - 0.5),
            end[1] + dip() - 0.6,
            end[2] + 0.34 * (dip() - 0.5),
          ];
          if (j % 5 === 0) f.beam(end, point, 0.009, 0.01, 0x482729, Skin.Wood, 'rib');
          spray(...point, 0.148 + 0.152 * dip(), 0, 0.67 + dip() * 0.74, dip);
        }
      }
      // An old riverside maple reaches up the promenade. Stagger the
      // secondary forks and drape the smaller sprays towards the water.
      const seed = coastRandom(18177);
      const elbow: Point = [7.52, 7.64, 15.63];
      f.beam(raised, elbow, 0.115, 0.134, 0x362622, Skin.Wood, 'branch');
      for (let i = 0; i < 19; i++) {
        const station = 15.67 + seed() * 4.62;
        const tip: Point = [station * (0.438 + seed() * 0.153), 5.96 + seed() * 1.71, station];
        const joint: Point = [(tip[0] + elbow[0]) * 0.5, tip[1] + 0.56, (station + 15.63) * 0.5];
        f.beam(elbow, joint, 0.056, 0.049, 0x452722, Skin.Wood, 'branch');
        f.beam(joint, tip, 0.026, 0.024, 0x452722, Skin.Wood, 'rib');
        for (let j = 0; j < 42; j++) {
          const u = seed() - 0.5,
            v = seed() - 0.5;
          const height = tip[1] + seed() * 0.91 - 0.24 - (u * u + v * v) * 0.52;
          const point: Point = [tip[0] + u * 1.96, height, station + v * 1.87];
          if (j % 6 === 0) f.beam(tip, point, 0.013, 0.011, 0x43211e, Skin.Wood, 'rib');
          spray(...point, 0.32 + seed() * 0.38, 0, 0.96 + seed() * 0.81, seed);
        }
      }
    }
    if (b.s === 78) {
      // Train a low bough over the water, with the paper lights tied on
      // the underside where the blossoms can catch their light.
      const grow = coastRandom(71637);
      const fork: Point = [b.x - 3.11, 8.36, 78.7];
      f.beam(source, fork, 0.17, 0.14, 0x463329, Skin.Timber, 'branch');
      for (let i = 0; i < 21; i++) {
        const x = b.x - 3.65 - grow() * 4.26;
        const h = 6.48 + grow() * 4.97;
        const s = 75.41 + grow() * 7.26;
        const tip: Point = [x, h, s];
        f.beam(fork, tip, 0.058, 0.049, 0x563829, Skin.Wood, 'branch');
        for (let k = 0; k < 23; k++) {
          const a = k * 2.4,
            r = grow() * 1.27;
          const bud: Point = [x + r * Math.sin(a), h + 0.35 * grow() - 0.49 * r, s + Math.cos(a) * r];
          if (k % 3 === 0) f.beam(tip, bud, 0.016, 0.014, 0x58352b, Skin.Wood, 'rib');
          spray(...bud, 0.73 + grow() * 0.59, 1, 0.97 + grow() * 0.44, grow);
        }
      }
      for (let i = 0; i < 5; i++) {
        const x = b.x - 2.72 - i * 1.02,
          h = 5.31 + 0.24 * Math.cos(i * 1.65),
          s = 76.16 + 0.61 * i;
        f.beam(fork, [x, h + 0.96, s], 0.049, 0.041, 0x453127, Skin.Wood, 'branch');
        f.post(x, h + 0.59, s, 0.018, 0.8, ebony);
        f.post(x, h, s, 0.19, 0.53, 0xffb970, Skin.Paper);
        for (const sign of [-1, 1]) f.post(x, h + sign * 0.26, s, 0.187, 0.059, 0x613625);
        f.glow(x, h, s, 2.84, 1.12, 4.27);
      }
    }
    if (b.flower || b.s === 11 || over) {
      const rand = coastRandom(b.s * 471 + b.side);
      const tail = b.s === 39;
      for (let j = 0; j < (tail ? 53 : 26); j++) {
        const start = source;
        const X =
          b.x +
          (over ? drift : b.s === 156 ? 1.58 : 0) +
          (tail
            ? -1.42 + rand() * 6.19
            : b.s === 11
              ? 0.31 + rand() * 2.71
              : (rand() - 0.5) * b.size * (over && b.x > 0 ? 0.72 : 1.25));
        const drop = tail ? 2.01 + rand() * 2.91 : over ? 4.77 + rand() * 2.71 : 3.9 + rand() * 1.84;
        const S =
          b.s + (tail ? -6.04 + rand() * 7.2 : over ? (b.x > 0 ? 0.2 : 1.35) : 0) + (rand() - 0.5) * b.size;
        const lower =
          y + (b.s === 11 ? drop + 0.32 : tail && X < bank(-1, S) + 0.35 ? Math.max(drop, 3.89) : drop);
        const Y = tail ? clearLanding(S, lower) : lower;
        const knot: Point = [
          start[0] * 0.4 + X * 0.6,
          Math.max(y + 3.47, Y) + rand() * 0.61,
          start[2] * 0.47 + S * 0.53,
        ];
        f.beam(start, knot, 0.035, 0.035, 0x49332a, Skin.Wood, 'branch');
        f.beam(knot, [X, Y, S], 0.032, 0.032, 0x49332a, Skin.Wood, 'branch');
        for (let i = 0; i < 15; i++) {
          const a = i * 2.4,
            radius = rand() * 0.7;
          const leaf: Point = [
            X + radius * Math.cos(a),
            Y + rand() * 0.48 - radius * (tail && S > 32.4 ? 0.21 : 0.62),
            S + radius * Math.sin(a),
          ];
          if ((tail || over) && radius > 0.35) f.beam([X, Y, S], leaf, 0.015, 0.012, 0x503627, Skin.Wood, 'rib');
          spray(...leaf, 0.24 + rand() * 0.36, b.flower, 0.72 + rand() * 0.55);
        }
      }
    }
    if (b.s === 11 || b.s === 39 || b.s === 78) {
      const v = b.s === 11 ? 0.69 : b.s === 78 ? -1 : 1;
      const gen = coastRandom(b.s * 19);
      for (let j = 0; j < 23; j++) {
        const start = source;
        const x = b.x + v * (0.97 + gen() * 2.75),
          s = b.s + gen() * 2.8 - 1.2,
          branchY =
            y +
            Math.max(Math.abs(x - bank(b.side, s)) < 0.53 ? 3.74 : 0, (b.s === 11 ? 3.78 : 1.94) + gen() * 2.36);
        const h = b.s === 39 ? clearLanding(s, branchY) : branchY;
        f.beam(start, [x, h, s], 0.044, 0.041, 0x362726, Skin.Wood, 'branch');
        for (let i = 0; i < 15; i++)
          spray(
            x + gen() * 1.16 - 0.58,
            h + gen() * 1.19 - 0.51,
            s + gen() * 1.21 - 0.59,
            0.33 + gen() * 0.28,
            b.flower,
            0.69 + gen() * 0.53,
          );
      }
    }
    for (let i = 0; i < 23; i++) {
      const x = b.x + rng() - 0.5,
        s = b.s + rng() - 0.5;
      spray(x, y + 0.42 + rng() * 0.38, s, 0.61, 2, 0.73);
    }
    flush();
  }
  // Water-gate cherry. Root the crown on the old stone approach and
  // fan the tips outwards, clear of the path on the other side.
  {
    const f = city.parcel('Stone approach cherry');
    const seed = coastRandom(29971);
    const foot: Point = [-5.9, 13.91, 168.57];
    const split: Point = [-6.13, 17.15, 168.21];
    f.beam(foot, split, 0.31, 0.325, 0x503328, Skin.Timber, 'branch');
    for (let i = 0; i < 19; i++) {
      const b: Point = [-6 + seed() * 7.82 - 3.33, 18.52 + seed() * 4.62, 167.25 + seed() * 2.38];
      f.beam(split, b, 0.073, 0.094, 0x543428, Skin.Wood, 'branch');
      for (let j = 0; j < 28; j++) {
        const leaf: Point = [
          b[0] + seed() * 3.31 - 1.62,
          b[1] + seed() * 2.18 - 1.09,
          b[2] + seed() * 2.16 - 1.15,
        ];
        if (j % 4 === 0) f.beam(b, leaf, 0.042, 0.036, 0x503328, Skin.Wood, 'branch');
        spray(...leaf, 0.76 + seed() * 0.67, 1, 0.82 + seed() * 0.48, seed);
      }
    }
    flush();
  }
  // Plant pockets in the rock either side of the water gate. No branches
  // cross the top stair or the normal walking surface behind the parapet.
  const gorge = city.parcel('Water gate planters');
  const buds = coastRandom(63153);
  for (const [x, s, y, kind, size] of [
    [-5.14, 159, 12, 0, 3.37],
    [-4.82, 164, 11.7, 1, 2.71],
    [12.6, 167.97, 12.39, 0, 2.72],
    [13.91, 146.5, 12.6, 2, 3.1],
    [-5.11, 154, 9.1, 2, 3.6],
  ]) {
    gorge.shape('rock', x, y * 0.47, s, 3.1, y * 0.576, 3.19, 0x49483e, Skin.Rock, 0.86, x);
    const side = Math.sign(x);
    const edge = bank(side, s);
    // The roots sit below the promenade. Shorten outward growth and let
    // the whole hanging fixture follow its branch, including on the stairs.
    const reach = Math.min(side < 0 ? 0.61 : size, Math.abs(edge - x) - 0.86);
    const fork: Point = [x + 0.47, y + 2.61, s + 0.7];
    gorge.beam([x, y - 0.63, s], fork, 0.341, 0.391, 0x433222, Skin.Wood, 'branch');
    for (let j = 0; j < 26; j++) {
      const a = j * 2.4;
      const end: Point = [
        x + (side * Math.cos(a) > 0 ? reach : size) * buds() * Math.cos(a),
        y + 3.48 + buds() * size,
        s + Math.sin(a) * size * 0.57,
      ];
      gorge.beam(fork, end, 0.092, 0.089, 0x513c27, Skin.Wood, 'branch');
      for (let k = 0; k < 25; k++) {
        const dx = 3 * buds() - 1.5;
        const room = Math.abs(edge - end[0]);
        const u = end[0] + dx * Math.min(1, room * 0.3);
        const h = end[1] + 2.61 * buds() - 1.3;
        const z = end[2] + buds() * 3 - 1.5;
        const radius = Math.min(0.67 + buds() * 0.89, Math.abs(edge - u), TOWN.portal - z - 0.03);
        spray(u, h, z, radius, kind, 0.64 + buds() * 0.58);
      }
      if (j % 6 === 0) {
        gorge.box(end[0], end[1] - 0.52, end[2], 0.092, 1.22, 0.085, 0x543320);
        gorge.post(end[0], end[1] - 1.31, end[2], 0.23, 0.676, 0xffac59, Skin.Paper);
        gorge.glow(end[0], end[1] - 1.31, end[2], 4.73, 0.86);
      }
    }
    flush('Water gate foliage');
  }
  // Water-side rootstock below the quay. Light from the berth catches
  // the descending shoots but the canopy leaves the street unobstructed.
  {
    const cherry = city.parcel('Cherry on the landing');
    const root: Point = [-14.92, 0.71, 27.59];
    const fork: Point = [-14.1, 3.29, 28.64];
    cherry.beam(root, fork, 0.32, 0.35, 0x574134, Skin.Timber, 'branch');
    cherry.post(-14.92, 0.87, 27.59, 0.48, 0.29, 0x6a645f, Skin.Stone);
    const buds = coastRandom(852713);
    for (let i = 0; i < 13; i++) {
      const x = -13.1 + buds() * 2.64,
        s = 28.5 + 3.72 * buds(),
        y = 3.89 + 2.27 * buds();
      cherry.beam(fork, [x, y, s], 0.092, 0.094, 0x594839, Skin.Wood, 'branch');
      for (let k = 0; k < 7; k++) {
        const station = s + buds() * 2.4 - 1;
        const u = x + buds() * 2.49 - 1.44,
          v = y - 1.28 + buds() * 1.24;
        cherry.beam([x, y, s], [u, v, station], 0.028, 0.028, 0x593625, Skin.Wood, 'branch');
        for (let j = 0; j < 14; j++)
          spray(
            u + buds() - 0.5,
            v + buds() - 0.61,
            station + buds() - 0.5,
            0.27 + 0.39 * buds(),
            1,
            0.73 + 0.32 * buds(),
          );
        if (k === 0 && i % 5 === 1) {
          const h = Math.min(3.14, v - 0.52);
          cherry.post(u, (v + h) / 2, station, 0.015, v - h, 0x5a3123);
          cherry.post(u, h, station, 0.116, 0.359, 0xffbd78, Skin.Paper);
          cherry.glow(u, h, station, 1.68, 0.58, 3.63);
        }
      }
    }
    const shower = coastRandom(5516);
    for (let j = 0; j < 12; j++) {
      const end: Point = [-11.58 + shower() * 2.44, 3.23 + shower() * 1.93, 29.63 + shower() * 3.25];
      const joint: Point = [-12.53, 4.31 + shower() * 0.75, 29.7 + shower()];
      cherry.beam(fork, joint, 0.061, 0.059, 0x4c3721, Skin.Wood, 'branch');
      cherry.beam(joint, end, 0.037, 0.042, 0x4c3721, Skin.Wood, 'branch');
      for (let k = 0; k < 30; k++) {
        const point: Point = [
          end[0] + shower() * 1.34 - 0.67,
          end[1] + shower() - 0.68,
          end[2] + shower() * 1.42 - 0.71,
        ];
        if (k % 5 === 0) cherry.beam(end, point, 0.015, 0.015, 0x53372b, Skin.Wood, 'rib');
        spray(...point, 0.26 + shower() * 0.31, 1, 0.66 + shower() * 0.42, shower);
      }
    }
    for (let i = 0; i < 10; i++) {
      const u = -14.51 + buds() * 0.93,
        y = 4.92 + 0.78 * buds(),
        s = 25.49 + buds() * 2;
      cherry.beam(fork, [u, y, s], 0.061, 0.05, 0x644029, Skin.Wood, 'branch');
      for (let j = 0; j < 30; j++) {
        const angle = 2.4 * j,
          r = 0.25 + buds();
        spray(
          u + Math.cos(angle) * r,
          y + buds() - 0.59,
          s + Math.sin(angle) * r,
          0.32 + 0.22 * buds(),
          1,
          0.76 + 0.23 * buds(),
        );
      }
    }
    // A row of silk lights follows the low shoreward branches, below
    // the blossom canopy. Vary the ties to clear the sloping twigs.
    for (const [x, s, h] of [
      [-13.78, 27.3, 2.44],
      [-13.65, 29.74, 2.19],
      [-13.78, 32.3, 1.94],
      [-12.32, 30.7, 2.17],
      [-11.61, 30.3, 2.07],
      [-10.69, 29.24, 2.23],
    ]) {
      const end: Point = [x, 3.77, s];
      cherry.beam(fork, end, 0.05, 0.062, 0x49332a, Skin.Wood, 'branch');
      cherry.post(x, (3.77 + h) / 2, s, 0.014, 3.77 - h, 0x795441);
      cherry.post(x, h, s, 0.134, 0.411, 0xffbf78, Skin.Paper);
      for (const sign of [-1, 1]) cherry.post(x, h + sign * 0.203, s, 0.139, 0.043, 0x46231c);
      cherry.glow(x, h, s, 1.67, 0.98, 3.48);
    }
    flush();
  }
  // Low sprays carried by two long, arching boughs above the moorings.
  // Seed separately from the plantings along the streets.
  {
    const tips = coastRandom(123740),
      leaves = coastRandom(34051);
    const bough = city.parcel('Riverside branches 0');
    for (const side of [-1, 1]) {
      const right = side > 0;
      const fork = forkAt(bank(side, 6) + side * 0.83, street(6), 6);
      const elbow: Point = [right ? 5.96 : -10.13, 8.16, 7.09];
      const knot: Point = [side * 4.34, 7.04, 7.49];
      bough.beam(fork, elbow, 0.237, 0.249, 0x392321, Skin.Timber, 'branch');
      bough.beam(elbow, knot, 0.125, 0.136, 0x38241e, Skin.Timber, 'branch');
      for (let j = 0; j < 23; j++) {
        const s = 5.62 + leaves() * 2.6;
        const x = right
          ? (j % 3 === 0 ? 0.176 + leaves() * 0.186 : 0.422 + leaves() * 0.32) * s
          : -(0.355 + 0.33 * leaves()) * s;
        const height = right
          ? j % 3 === 0
            ? 6.84 + leaves() * 0.59
            : 6.22 + 1.35 * leaves()
          : 6.71 + leaves() * 1.19;
        const bend: Point = [0.44 * knot[0] + 0.56 * x, Math.max(height + 0.37, 6.99), 0.54 * knot[2] + 0.46 * s];
        bough.beam(knot, bend, 0.045, 0.054, 0x412722, Skin.Wood, 'branch');
        bough.beam(bend, [x, height, s], 0.026, 0.029, 0x503226, Skin.Wood, 'branch');
        for (let k = 0; k < 21; k++) {
          const a = k * 2.41 + j,
            t = 0.52 * leaves();
          const leaf: Point = [
            x + t * Math.sin(a),
            height + 0.26 - t * 0.74 + leaves() * 0.34,
            s + t * Math.cos(a),
          ];
          if (k % 2 === 0) bough.beam([x, height, s], leaf, 0.013, 0.011, 0x552e22, Skin.Wood, 'rib');
          spray(...leaf, 0.33 + leaves() * 0.38, 0, 0.62 + leaves() * 0.51, tips);
        }
      }
    }
    flush();
  }
  for (const [index, plot] of GARDENS.entries()) {
    const f = city.parcel('Garden branches ' + Math.floor(plot.s / 50));
    const s = plot.s,
      x = plot.x;
    const elevated = plot.steps ? 1.25 : 0.58;
    for (const j of [-1, 1]) {
      tree(
        f,
        x,
        street(s + j * plot.b * 0.51) + elevated,
        s + j * plot.b * 0.51,
        (plot.steps ? 3.1 : 2.44) + rng() * 0.91,
        (index + (j > 0 ? 1 : 0)) % 3,
      );
    }
    for (let j = 0; j < 75; j++) {
      const u = s + (rng() - 0.5) * plot.b * 1.88;
      spray(x + (rng() - 0.5) * plot.a * 1.8, street(u) + elevated + rng() * 0.52, u, 0.8 + rng() * 0.44, 2, 0.8);
    }
    flush();
  }
  for (let k = 0; k < 10; k++) {
    const g = city.parcel('Gardens ' + k);
    for (let j = 0; j < 4; j++) {
      const s = -15 + k * 26 + j * 6.54,
        e = j % 2 === 0 ? -1 : 1;
      tree(g, e * 39.67, street(s), s, 2.57 + rng() * 2.51, k % 3 === 0 ? 0 : 2, -e * 1.6);
    }
    flush();
  }
  for (let j = 0; j < 14; j++)
    tree(city.parcel('Rear grove'), -36 + j * 5.3, street(244), 246, 4.15 + rng() * 2.13, j % 3 ? 2 : 0);
  flush();
  const terrace = city.parcel('Pine shelves');
  for (let j = 0; j < 16; j++) {
    const e = j % 2 ? 1 : -1;
    const s = -12 + Math.floor(j / 2) * 24;
    for (let i = 0; i < 22; i++) {
      const u = s + (rng() - 0.5) * 16;
      const x = e * (55 + rng() * 8);
      const top = street(u) + 9 + 6 * Math.abs(Math.cos(i + j));
      terrace.shape('rock', x, 0.5 * top, u, 4.7, 0.58 * top, 5, 0x414d44, Skin.Rock);
      for (let k = 0; k < 8; k++)
        spray(x + rng() * 2, top + rng() * 3.6, u + rng() * 4, 2.6 + rng() * 3.4, 2, 0.89);
    }
  }
  flush();
  // Roof gardens and clumps of forest break up the distant stone courses.
  for (let j = 0; j < 6; j++) {
    for (let i = 0; i < 90; i++) {
      const x = (rng() - 0.5) * 355,
        s = 330 + Math.abs(x + 38) * 0.19;
      const h = 41 + 70 * Math.exp(-((x + 38) ** 2) * 0.000113) + 4 * Math.sin(x * 0.213);
      terrace.shape('rock', x + 3.4, h - 4, s + 5, 6.1, 6.7, 6.5, 0x445349, Skin.Rock);
      for (let k = 0; k < 9; k++) spray(x + rng() * 9, h + 2 * rng(), s + rng() * 9, 3.6 + rng() * 3, 2, 0.67);
    }
    flush();
  }
  return density;
}
