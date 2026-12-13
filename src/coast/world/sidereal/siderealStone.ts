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
  gold: 0xb98554,
  bronze: 0x8a6e56,
  lapis: 0x324748,
  window: 0xe1ecf4,
  lamp: 0xffdda0,
};
export type Finish = keyof typeof profiles;
type Shape =
  | 'block'
  | 'round'
  | 'drum'
  | 'fluted'
  | 'leaf'
  | 'bead'
  | 'hoop'
  | 'spindle'
  | 'acanthus'
  | 'feather'
  | 'scroll';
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
        curl + envelope * (rib + 0.25 * x * x)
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

// The lower drum has twenty-four concave channels and narrow fillets.
// Round them into the neck below the first horizontal moulding.
function flutedDrum() {
  const vertices: number[] = [],
    indices: number[] = [];
  const count = 24 * 8;
  const levels = [0, 0.013, 0.035, 0.18, 0.332, 0.35, 0.36, 0.53, 0.77, 1];
  for (const [j, t] of levels.entries()) {
    const taper = 1 - 0.08 * t + 0.012 * Math.sin(t * Math.PI);
    for (let i = 0; i < count; i++) {
      const a = (i * Math.PI * 2) / count;
      const hollow = Math.max(0, (Math.sin(a * 12) ** 2 - 0.1) / 0.9);
      const cut = Math.max(0, Math.min(1, t * 40, (0.36 - t) * 45));
      const radius = taper - 0.047 * hollow ** 0.65 * cut;
      vertices.push(radius * Math.cos(a), t - 0.5, radius * Math.sin(a));
      if (!j) continue;
      const cur = j * count + i,
        next = j * count + ((i + 1) % count);
      indices.push(cur - count, cur, next, cur - count, next, next - count);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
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
    case 'fluted':
      return flutedDrum();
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
        8
      );
  }
}

// The world-space stone vein continues over multiple mouldings. Edge darkening
// and the shelter of the gallery are diffuse approximations, separate from cast shadows.
function limestone(marble: Texture, lamps: { value: number }, day: { value: number }, brass = false) {
  const material = new MeshStandardMaterial({
    roughness: brass ? 0.42 : 0.74,
    metalness: brass ? 0.37 : 0,
  });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { mineral: { value: marble }, hallLight: lamps, sunlit: day });
    shader.vertexShader =
      'varying vec3 hallPoint;\n' +
      shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nhallPoint=(modelMatrix*instanceMatrix*vec4(position,1.)).xyz;'
      );
    shader.fragmentShader =
      'varying vec3 hallPoint;uniform sampler2D mineral;uniform float hallLight, sunlit;\n' +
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
        float grainShade=.79+.11*grit+.112*smoothstep(.0,.022,joint);
        diffuseColor.rgb*=mix(1.,grainShade,.77);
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
        float covered=smoothstep(-60.,-56.,p.z);
        diffuseColor.rgb*=1.-.86*covered*smoothstep(34.,39.,p.y);
        float reveal=smoothstep(40.,46.,abs(p.x))*smoothstep(14.,18.,p.y)*(1.-smoothstep(30.,34.,p.y));
        diffuseColor.rgb*=1.+reveal*.79+portal*.41;
        // Narrow joints, crystalline flecks and deeper water-stained courses.
        vec2 cut=p.xz+p.y*vec2(.32,-.57);
        vec3 patina=texture2D(mineral,cut*.74).rgb;
        float strata=texture2D(mineral,vec2(dot(p.xz,vec2(.17,-.21)),p.y*1.9)).g;
        float crust=texture2D(mineral,cut*2.1).r;
        diffuseColor.rgb*=clamp(.56+1.58*patina.g+.62*strata,.64,1.37);
        diffuseColor.rgb*=.96+.047*sin(p.y*19.+4.*strata);
        float foot=abs(fract(p.y/1.02+.5)-.5);
        float seams=smoothstep(.0,.021,foot);
        diffuseColor.rgb*=.78+.22*mix(seams,1.,smoothstep(.021,.17,fwidth(p.y)));
      `
        )
        .replace(
          '#include <normal_fragment_maps>',
          `
        #include <normal_fragment_maps>
        vec3 matGrain=vec3(patina.g-strata,patina.r-crust,crust-strata);
        normal=normalize(normal+mat3(viewMatrix)*matGrain*.23);
      `
        )
        .replace(
          '#include <opaque_fragment>',
          `
        // Daylight reflected by the opening and clerestory. Terms are tied
        // to the masonry, not the viewer, and apply to both eyes and the mirror.
        vec3 surfaceNormal=inverseTransformDirection(normal,viewMatrix);
        float roof=smoothstep(33.,36.5,p.y);
        float ceiling=roof*smoothstep(-59.,-55.,p.z);
        float rib=1.-smoothstep(.62,1.74,abs(p.z+55.1));
        float well=smoothstep(12.,17.,p.y)*(1.-smoothstep(30.,34.,p.y));
        float aisle=smoothstep(28.,36.,abs(p.x));
        float right=smoothstep(25.,34.,p.x);
        float columnLight=clamp(.5+.49*dot(surfaceNormal,normalize(vec3(.84,.24,-.57))),0.,1.);
        float bounce=well*(.012+.21*columnLight*columnLight)*right;
        float bay=1.-smoothstep(2.9,6.1,abs(mod(p.z+52.,12.)-6.));
        float clerestory=well*aisle*(.024+.22*bay)*smoothstep(35.,46.,abs(p.x));
        float easternBay=smoothstep(34.,40.9,p.x)*(1.-smoothstep(10.79,13.38,abs(p.z+40.)));
        clerestory+=well*easternBay*(.22+.17*max(0.,-surfaceNormal.x));
        float rim=roof*west*(1.-smoothstep(-59.5,-56.6,p.z));
        float soft=exp(-max(0.,p.y-11.)*.13)*aisle;
        float shade=mix(1.,.18,ceiling);
        shade*=mix(1.,.47,roof*aisle);
        shade*=1.-.39*right*soft;
        shade*=1.-.64*portal*(1.-smoothstep(9.,14.,p.y))*right;
        shade*=1.-.43*portal*(1.-smoothstep(12.,14.,p.y))*(1.-right)*smoothstep(-59.,-54.,p.z);
        outgoingLight*=shade;
        vec3 fill=diffuseColor.rgb*vec3(1.,.755,.54);
        outgoingLight+=sunlit*fill*(.021+.189*ceiling+bounce+clerestory+.034*soft+.64*rib*west+2.33*rim);
        // Contact below the cornice and beside projecting shafts. Use the
        // same centres as the three drums on the inner reveal.
        float sideWall=smoothstep(29.64,30.,abs(p.x))*(1.-smoothstep(30.,30.7,abs(p.x)));
        float pitch=${HALL.reveal.spacing};
        float fluteBay=abs(mod(p.z-(${HALL.reveal.centre})+.5*pitch,pitch)-.5*pitch);
        float drumGap=smoothstep(.71,1.21,fluteBay);
        float recessShadow=portal*well*sideWall*(.84-.21*drumGap);
        float capShadow=exp(-.93*abs(p.y-31.63))*smoothstep(27.,30.,abs(p.x));
        float cornice=exp(-1.2*abs(p.y-13.08))*aisle;
        outgoingLight*=1.-.85*max(max(recessShadow,capShadow),cornice);
        outgoingLight*=1.-.34*right*(1.-smoothstep(4.,16.,p.y));
        // Broken skylight grazing the arches, chipped edges and upper capitals.
        float glint=pow(clamp(dot(surfaceNormal,normalize(vec3(.31,.46,.9))),0.,1.),6.);
        float carved=capShadow+portal*moulding+.77*roof*aisle;
        float exposed=smoothstep(.21,.6,patina.r+.18*strata+.23*crust);
        outgoingLight+=vec3(.19,.109,.031)*sunlit*carved*exposed*glint;
        float rowLight=smoothstep(32.,37.,abs(p.x))*(1.-smoothstep(37.,46.,abs(p.x)));
        float slot=1.-smoothstep(.09,.39,abs(mod(p.z+1.5,3.)-1.5));
        float upward=smoothstep(4.5,7.,p.y)*(1.-smoothstep(12.5,13.,p.y));
        outgoingLight*=1.-.4*rowLight*slot*upward;
        outgoingLight+=sunlit*fill*rowLight*upward*.027*(.2+bay);
        float eastFront=right*rowLight*(1.-smoothstep(7.,15.,abs(p.z+43.)));
        float upperArc=smoothstep(14.6,15.86,p.y)*(1.-smoothstep(18.02,18.86,p.y));
        outgoingLight*=1.-.54*upperArc*eastFront;
        outgoingLight+=sunlit*fill*eastFront*upward*(.013+.066*max(0.,-surfaceNormal.z));
        float arcLight=exp(-1.18*abs(p.y-14.12))*max(0.,-surfaceNormal.x);
        outgoingLight+=sunlit*fill*eastFront*arcLight*.065;
        float galleryDepth=smoothstep(35.6,40.,p.x)*(1.-smoothstep(11.,14.,p.y));
        float backWall=1.-smoothstep(-52.7,-47.,p.z);
        outgoingLight*=1.-.65*galleryDepth*backWall*smoothstep(4.6,5.9,p.y);
        float lintelShade=smoothstep(32.,35.,p.x)*(1.-smoothstep(3.9,6.7,abs(p.z+30.32)));
        outgoingLight*=1.-.52*lintelShade*smoothstep(14.1,15.,p.y)*(1.-smoothstep(18.2,18.9,p.y));
        float dentil=exp(-1.3*abs(p.y-34.19))*aisle;
        outgoingLight*=1.-.35*dentil;
        outgoingLight+=sunlit*(.029+.38*columnLight*columnLight)*capShadow*fill;
        float dist=length(cameraPosition-p);
        float haze=(1.-exp(-.0025*dist))*sunlit;
        outgoingLight=mix(outgoingLight,vec3(.048,.045,.039),haze);
        #include <opaque_fragment>
      `
        )
        .replace(
          '#include <emissivemap_fragment>',
          `
        #include <emissivemap_fragment>
        float pools=1./(1.+lampDistance2(p)*.72);
        totalEmissiveRadiance+=hallLight*vec3(.59,.26,.057)*pools*diffuseColor.rgb;
      `
        );
  };
  return material;
}

export function masonry(scene: Scene, texture: Texture) {
  const batches = new Map<string, Batch>();
  const shapes = new Map<Shape, BufferGeometry>();
  const lamps = { value: 1 };
  const sunlit = { value: 1 };
  const stone = limestone(texture, lamps, sunlit);
  const metal = limestone(texture, lamps, sunlit, true);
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
    rx = 0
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
    // The tallest capitals extend over several bays. Group their fine
    // carvings by depth so those behind a visitor can be culled together.
    const trim = shape === 'acanthus' || shape === 'scroll' || shape === 'fluted' || shape === 'leaf';
    const bay = trim && cell.endsWith('M') ? Math.floor((z + 49) / 18) : '';
    const key = shape + cell + bay + (material === stone ? 'Stone' : material === metal ? 'Metal' : finish);
    let batch = batches.get(key);
    if (!batch) {
      const geometry = shapes.get(shape) ?? geometryOf(shape);
      shapes.set(shape, geometry);
      batch = { geometry, material, transforms: [], colors: [] };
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
    shapes.clear();
    return (day: boolean, lit: boolean) => {
      lamps.value = lit ? 1 : 0;
      sunlit.value = day ? 1 : 0;
      if (lit) flame.color.setRGB(4.5, 2.5, 0.93);
      else flame.color.setRGB(0.1, 0.08, 0.054);
      glass.color.setHex(day ? 0xf1faff : 0x48657a);
    };
  }
  return { box, ring, part, finish };
}

export type Masonry = ReturnType<typeof masonry>;
