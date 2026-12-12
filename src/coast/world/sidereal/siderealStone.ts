import {
  BoxGeometry,
  BufferGeometry,
  Color,
  Float32BufferAttribute,
  CylinderGeometry,
  Euler,
  InstancedMesh,
  LatheGeometry,
  Matrix4,
  MeshBasicMaterial,
  MeshStandardMaterial,
  Object3D,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  type Material,
  type Scene,
  type Texture,
} from 'three';

import { HALL } from './siderealLayout';

const sideLights = [
  ...HALL.sideLamps,
  ...HALL.stairs.flatMap((z) => [z - HALL.stairHalfWidth, z + HALL.stairHalfWidth]),
];
export const lampFalloff = /* glsl */ `
  float lampDistance2(vec3 p) {
    float dz=100.;
    ${sideLights.map((z) => 'dz=min(dz,abs(p.z-(' + z + '.)));').join('\n')}
    vec3 side=vec3(abs(p.x)-33.,p.y-7.12,dz);
    float u=clamp(floor(p.x/6.+.5),-5.,5.);
    vec3 rear=p-vec3(6.*u,7.12,24.);
    return min(dot(side,side),dot(rear,rear));
  }
`;

const profiles = {
  stone: 0xc2b5a4,
  pale: 0xe4d8c6,
  warm: 0xa48f7c,
  dark: 0x7a695f,
  shadow: 0x49382d,
  gold: 0xc79854,
  bronze: 0x84603f,
  lapis: 0x324748,
  window: 0xfff7e2,
  lamp: 0xffdda0,
};
export type Finish = keyof typeof profiles;
type Shape = 'block' | 'round' | 'drum' | 'leaf' | 'bead' | 'hoop' | 'spindle' | 'acanthus' | 'feather' | 'scroll';
type Batch = { geometry: BufferGeometry; material: Material; transforms: Matrix4[]; colors: Color[] };

// Sections through a folded leaf. The midrib and the overhanging tip both cast shadows.
// Opposite faces meet along the serrated outline, also seen from the gallery below.
function carvedLeaf(wing: boolean) {
  const vertices: number[] = [],
    indices: number[] = [];
  const rows = wing ? 13 : 16;
  for (let j = 0; j <= rows; j++) {
    const t = j / rows,
      envelope = Math.sin(t * Math.PI) ** 0.6;
    const width = (0.012 + envelope) * (wing ? 1.12 - 0.56 * t : 0.85 + 0.14 * Math.cos(j * Math.PI));
    const tip = Math.max(0, t - 0.67) * Math.PI * 1.51;
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4,
        x = Math.sin(a);
      const rib = Math.cos(a) * (0.21 + 0.11 * (1 - Math.abs(x)));
      const curl = wing ? 0.5 * t * t : 0.74 * (1 - Math.cos(tip)) + 0.23 * t;
      const bend = wing ? 0.6 * t * t : 0;
      vertices.push(
        bend + x * width,
        t - (wing ? 0 : 0.32 * (1 - Math.cos(tip)) * 0.55),
        curl + envelope * (rib + 0.25 * x * x),
      );
      if (j === 0) continue;
      const cur = j * 8 + i,
        next = j * 8 + ((i + 1) % 8);
      indices.push(cur - 8, next - 8, cur, next - 8, next, cur);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function volute() {
  const vertices: number[] = [],
    indices: number[] = [];
  for (let j = 0; j <= 38; j++) {
    const t = j / 38,
      radius = 0.93 - 0.84 * t,
      a = t * Math.PI * 3.77;
    for (let k = 0; k < 6; k++) {
      const angle = (k * Math.PI) / 3,
        r = radius + Math.cos(angle) * 0.095;
      vertices.push(r * Math.cos(a), r * Math.sin(a), Math.sin(angle) * 0.21);
      if (!j) continue;
      const i = j * 6 + k,
        next = j * 6 + ((k + 1) % 6);
      indices.push(i - 6, i, next, next, next - 6, i - 6);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  g.setIndex(indices);
  g.computeVertexNormals();
  return g;
}

function geometryOf(shape: Shape): BufferGeometry {
  switch (shape) {
    case 'acanthus':
      return carvedLeaf(false);
    case 'feather':
      return carvedLeaf(true);
    case 'scroll':
      return volute();
    case 'block':
      return new BoxGeometry();
    case 'round':
      return new CylinderGeometry(1, 1, 1, 24);
    case 'drum':
      return new CylinderGeometry(0.92, 1, 1, 40);
    case 'bead':
      return new SphereGeometry(1, 10, 7);
    case 'leaf':
      return new SphereGeometry(1, 6, 4);
    case 'hoop':
      return new TorusGeometry(1, 0.042, 6, 48);
    case 'spindle':
      return new LatheGeometry(
        [
          [0.81, 0],
          [0.81, 0.09],
          [0.51, 0.14],
          [0.93, 0.29],
          [1, 0.38],
          [0.72, 0.52],
          [0.37, 0.72],
          [0.39, 0.79],
          [0.78, 0.9],
          [0.78, 1],
        ].map(([x, y]) => new Vector2(x, y)),
        8,
      );
  }
}

// The world-space stone vein continues over multiple mouldings. Edge darkening
// and the shelter of the gallery are diffuse approximations, separate from cast shadows.
function limestone(marble: Texture, lamps: { value: number }) {
  const material = new MeshStandardMaterial({ roughness: 0.72 });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { mineral: { value: marble }, hallLight: lamps });
    shader.vertexShader =
      'varying vec3 hallPoint;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nhallPoint=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;',
      );
    shader.fragmentShader =
      'varying vec3 hallPoint;uniform sampler2D mineral;uniform float hallLight;\n' +
      lampFalloff +
      shader.fragmentShader
        .replace(
          '#include <color_fragment>',
          `
        #include <color_fragment>
        vec3 p=hallPoint;
        vec2 uv=p.xz*vec2(.063,.08)+p.y*vec2(.043,-.061);
        vec3 vein=texture2D(mineral,uv).rgb;
        float grain=texture2D(mineral,uv*4.7).g;
        float occlusion=.78+.22*smoothstep(.04,.62,abs(p.y));
        float shelter=smoothstep(31.,42.,abs(p.x))*(1.-smoothstep(11.,18.,p.y));
        diffuseColor.rgb*=occlusion*(.68+.54*vein+.24*grain)*(1.-.39*shelter);
        float layer=abs(fract(p.y/1.08)-.48);
        float variation=texture2D(mineral,p.xz*.26+vec2(.13,-.21)*p.y).g;
        diffuseColor.rgb*=.64+.68*variation+.12*smoothstep(.01,.024,layer);
        float joint=abs(fract(p.y*.85+.001)-.5);
        float grit=fract(52.982*fract(dot(floor(p.xz*490.+p.y*126.),vec2(.06711,.00584))));
        float shade=.74+.23*grit+.105*smoothstep(.0,.022,joint);
        diffuseColor.rgb*=mix(1.,shade,.77);
        float west=smoothstep(27.,35.,-p.x);
        float shaft=(1.-smoothstep(.52,1.,abs(sin((p.z-.38*p.y)*1.04))))*.28+.72;
        diffuseColor.rgb*=mix(1.,.78+.30*shaft,west);
        float underEave=1.-smoothstep(.01,2.2,abs(p.y-13.09));
        diffuseColor.rgb*=1.-.34*underEave;
        float moulding=exp(-2.7*abs(p.y-9.83))+exp(-2.4*abs(p.y-12.48))+exp(-1.8*abs(p.y-32.7));
        float portal=smoothstep(50.,53.,-p.z)*smoothstep(27.,29.,abs(p.x));
        diffuseColor.rgb*=1.-.49*portal*moulding;
        float recess=smoothstep(29.42,30.,abs(p.x))*(1.-smoothstep(32.,34.,abs(p.x)));
        diffuseColor.rgb*=1.-.38*recess*smoothstep(13.,14.,p.y)*(1.-smoothstep(30.,33.,p.y))*portal;
        diffuseColor.rgb*=1.-.36*smoothstep(35.,41.,p.y);
        float covered=smoothstep(-55.8,-52.,p.z);
        diffuseColor.rgb*=1.-.72*covered*smoothstep(34.,39.,p.y);
        float reveal=smoothstep(40.,46.,abs(p.x))*smoothstep(14.,18.,p.y)*(1.-smoothstep(30.,34.,p.y));
        diffuseColor.rgb*=1.+reveal*1.06;
      `,
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
        #include <emissivemap_fragment>
        float pools=1./(1.+lampDistance2(p)*.72);
        totalEmissiveRadiance+=hallLight*vec3(.59,.26,.057)*pools*diffuseColor.rgb;
      `,
        );
  };
  return material;
}

export function masonry(scene: Scene, texture: Texture) {
  const batches = new Map<string, Batch>();
  const lamps = { value: 1 };
  const stone = limestone(texture, lamps);
  const metal = new MeshStandardMaterial({ metalness: 0.43, roughness: 0.33 });
  const glass = new MeshBasicMaterial(),
    flame = new MeshBasicMaterial();
  const dummy = new Object3D(),
    rotation = new Euler();
  function part(
    shape: Shape,
    finish: Finish,
    x: number,
    y: number,
    z: number,
    w: number,
    height: number,
    depth: number,
    rz = 0,
    ry = 0,
    rx = 0,
  ) {
    const material =
      finish === 'window'
        ? glass
        : finish === 'lamp'
          ? flame
          : finish === 'bronze' || finish === 'gold'
            ? metal
            : stone;
    // Keep anchors and upper trim in separate spatial groups so turning away really culls them.
    const cell = (Math.abs(x) > 28 ? (x < 0 ? 'W' : 'E') : 'C') + (z < -49 ? 'F' : z > 22 ? 'R' : 'M');
    const key = shape + cell + (material === stone ? 'Stone' : material === metal ? 'Metal' : finish);
    let batch = batches.get(key);
    if (!batch) {
      batch = { geometry: geometryOf(shape), material, transforms: [], colors: [] };
      batches.set(key, batch);
    }
    dummy.position.set(x, y, z);
    dummy.scale.set(w, height, depth);
    dummy.rotation.copy(rotation.set(rx, ry, rz, 'YXZ'));
    dummy.updateMatrix();
    batch.transforms.push(dummy.matrix.clone());
    const tint = material === stone ? 0.965 + 0.055 * Math.sin(21.3 * x + 9.9 * y + 7.5 * z) : 1;
    batch.colors.push(new Color(profiles[finish]).multiplyScalar(tint));
  }
  function box(f: Finish, x: number, y: number, z: number, w: number, h: number, d: number, rz = 0, ry = 0) {
    part('block', f, x, y, z, w, h, d, rz, ry);
  }
  function ring(f: Finish, x: number, y: number, z: number, r: number, height: number) {
    part('round', f, x, y, z, r, height, r);
  }
  function finish() {
    for (const [key, batch] of batches) {
      const mesh = new InstancedMesh(batch.geometry, batch.material, batch.transforms.length);
      mesh.name = 'Observatory ' + key;
      mesh.castShadow = batch.material !== glass && batch.material !== flame && !key.startsWith('leaf');
      mesh.receiveShadow = batch.material === stone || batch.material === metal;
      batch.transforms.forEach((matrix, i) => {
        mesh.setMatrixAt(i, matrix);
        mesh.setColorAt(i, batch.colors[i]);
      });
      scene.add(mesh);
    }
    batches.clear();
    return (day: boolean, lit: boolean) => {
      lamps.value = lit ? 1 : 0;
      if (lit) flame.color.setRGB(4.5, 2.5, 0.93);
      else flame.color.setRGB(0.1, 0.08, 0.054);
      glass.color.setHex(day ? 0xfff9ef : 0x48657a);
    };
  }
  return { box, ring, part, finish };
}

export type Masonry = ReturnType<typeof masonry>;
