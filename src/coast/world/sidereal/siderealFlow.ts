import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  DoubleSide,
  Mesh,
  NormalBlending,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  SphereGeometry,
  SRGBColorSpace,
  TextureLoader,
  type Scene,
} from 'three';
import { coastRandom } from '../../terrain';
import { HALL } from './siderealLayout';

const turbulence = /* glsl */ `
  float hash(vec2 p) {
    vec3 h = fract(p.xyx * vec3(.1031,.1030,.0973));
    h += dot(h, h.yzx + 33.33);
    return fract((h.x + h.y) * h.z);
  }
  float noise2(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f*f*(3.-2.*f);
    return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),
               mix(hash(i+vec2(0,1)),hash(i+1.),f.x),f.y);
  }
  float billows(vec2 p) {
    mat2 m = mat2(1.70,1.13,-1.13,1.70);
    float v = .54*noise2(p); p=m*p;
    v += .26*noise2(p); p=m*p;
    v += .13*noise2(p); p=m*p;
    return v + .07*noise2(p);
  }
  mat2 spin(float angle) {
    float s=sin(angle), c=cos(angle);
    return mat2(c,s,-s,c);
  }
`;

// The backdrop is an angular radiance field. Only the middle of the forward hemisphere
// lies inside the photographic projection. Fade to the same continuous sky around its edges.
const skyFragment = /* glsl */ `
  varying vec3 direction;
  uniform sampler2D plate;
  uniform float clockTime, day;
  ${turbulence}
  void main() {
    vec3 d = normalize(direction);
    float forward=.30746*d.y-.95156*d.z;
    vec2 plane = vec2(d.x, .95156*d.y+.30746*d.z)/max(.01,forward);
    vec2 q = plane + vec2(.0445,.006);
    float r=forward>0. ? length(q) : 2.;
    vec2 cloud = d.xz*3.2 + vec2(d.y, -d.y)*2.7;
    float haze = billows(cloud + vec2(.001*clockTime,0));
    vec3 sky = mix(vec3(.014,.025,.032),vec3(.13,.158,.17),haze*haze);
    float edge = 1.-smoothstep(-.025,.19,d.y);
    float mist=billows(d.xz*8.+d.y*vec2(5.,-7.)+.006*clockTime);
    float banks=smoothstep(.24,.76,mist+1.75*haze-1.7*d.y-.58);
    sky=mix(sky,mix(vec3(.083,.112,.121),vec3(.42,.394,.341),banks),edge);
    vec2 star = (d.xy+vec2(.32,-.47)*d.z)*690.;
    sky += step(.995,hash(floor(star)))*(1.-smoothstep(.04,.48,length(fract(star)-.5)))*.68;
    if (r < 1.15) {
      // The bright asymmetric ring remains tilted. Differential drift is confined to the dust.
      vec2 point = q;
      vec2 crossAxis=vec2(.684,.73);
      point-=crossAxis*dot(point,crossAxis)*.39*(1.-smoothstep(.083,.255,r));
      vec2 uv = vec2(.435,.476) + point*vec2(.63,1.12);
      vec2 fade = smoothstep(vec2(0.),vec2(.095,.10),min(uv,1.-uv));
      vec3 col = texture2D(plate,clamp(uv,.001,.999)).rgb;
      col = col*.98+vec3(.038,.041,.039);
      vec2 orbit=vec2(dot(q,vec2(.73,-.684)),dot(q,crossAxis)*1.57);
      float radial=max(.0001,length(orbit));
      // Backtrace a logarithmic spiral. At t seconds a parcel has rotated
      // +.026*t radians and contracted by exp(-.007*t). No seam at +/- pi.
      float origin=log(radial)+.007*clockTime;
      vec2 arm=spin(2.7*origin-.026*clockTime)*orbit/radial;
      vec2 disk=arm*vec2(3.9,4.6)+origin*vec2(3.,1.4);
      float drift=billows(arm*vec2(2.,3.8)+origin*vec2(-1.,3.));
      float dust=billows(disk+vec2(2.,-3.)*drift);
      float fibres=billows(disk*vec2(1.9,2.6)+origin*vec2(9.,5.)+4.*dust+1.8*drift);
      float ring=smoothstep(.049,.093,radial)*(1.-smoothstep(.128,.51,radial));
      ring*=1.-.81*smoothstep(.038,.193,dot(q,crossAxis));
      float thread=smoothstep(.36,.82,fibres*.71+dust*.51);
      col*=1.+ring*(.49*(dust-.5)+.24*(fibres-.45));
      col+=ring*thread*thread*mix(vec3(.28,.13,.047),vec3(.115,.103,.09),smoothstep(.064,.165,radial));
      // Rim light diffuses into a broad bank of pale dust below the opening.
      float veil=smoothstep(.042,.17,-dot(q,crossAxis))*(1.-smoothstep(.16,.41,r));
      col+=veil*vec3(.19,.17,.154)*(.42+dust*.59+fibres*.34);
      vec2 starCell=plane*1630.;
      col+=smoothstep(.996,1.,hash(floor(starCell)))*(.85-.84*smoothstep(.05,.57,length(fract(starCell)-.5)))*smoothstep(.125,.36,r);
      sky = mix(sky,col,fade.x*fade.y);
    }
    // The lower hemisphere and the far mesh meet in the same optically thick haze.
    sky=mix(vec3(.20,.207,.194),sky,smoothstep(-.011,.058,d.y));
    vec3 night = vec3(.134,.206,.33) + vec3(.47,.33,.18)*(1.-smoothstep(.02,.15,r));
    night=mix(vec3(.18,.285,.43),night,smoothstep(-.011,.058,d.y));
    gl_FragColor = vec4(sky * mix(night,vec3(1.),day),1.);
    #include <colorspace_fragment>
  }
`;

// Crests travel along sheared streamlines. The angularly displaced distant front
// rises outside the entire flight volume, leaving a fixed upper bound under visitors.
const flowFunctions = /* glsl */ `
  ${turbulence}
  uniform float clockTime;
  vec2 stream(vec2 p) {
    return vec2(p.x+.00071*p.y*p.y, p.y-.00074*p.x*p.x+6.*sin(p.x*.029));
  }
  float surface(vec2 p) {
    vec2 q=stream(p);
    float t=clockTime;
    float surge=smoothstep(270.,390.,-p.y);
    // Sub-wavelength structure gives way to a single distant arc as the grid opens out.
    float distant=smoothstep(360.,760.,length(p));
    vec2 advected=q+vec2(-3.8,12.)*t;
    float bend=noise2(q*.025+vec2(.09,.18)*t);
    float curl=noise2(advected*.061);
    q+=vec2(19.,30.)*(bend-.5)+vec2(5.,7.)*(curl-.5);
    float ridge=noise2(q*vec2(.016,.039)+vec2(.06,.48)*t);
    float tear=noise2(q*vec2(.042,.097)+vec2(-.25,1.54)*t);
    float crest=pow(max(0.,1.-abs(ridge-.72)*2.5),2.);
    // Bound the fast ridges below the observer even when the fields coincide.
    float height=-20.+5.2*ridge+4.3*crest+2.*curl+2.7*tear;
    float bank=smoothstep(70.,280.,abs(p.x));
    float wall=smoothstep(.16,.43,p.x/max(1.,-p.y)+.052*(curl-.5));
    float eddy=noise2(vec2(.009*p.x+.003*p.y,.015*p.y)+vec2(.11,.18)*t);
    float ramp=6.+11.*bend+21.*eddy*eddy+bank*(18.+19.*eddy)+wall*(29.+21.*bend);
    return mix(height,-14.,distant) + surge*(1.-smoothstep(630.,1200.,length(p)))*(ramp+5.*crest*(1.-distant));
  }
`;

const flowVertex = /* glsl */ `
  ${flowFunctions}
  varying vec3 world;
  varying vec2 trace;
  varying float froth;
  varying vec3 flowNormal;
  void main(){
    vec2 p=position.xz;
    float h=surface(p);
    flowNormal=normalize(vec3(surface(p-vec2(.75,0))-surface(p+vec2(.75,0)),1.5,
      surface(p-vec2(0,.75))-surface(p+vec2(0,.75))));
    trace=stream(p);
    froth=smoothstep(-16.,-9.,h-smoothstep(270.,390.,-p.y)*24.);
    world=vec3(p.x,h,p.y);
    gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
  }
`;

const flowFragment = /* glsl */ `
  ${turbulence}
  uniform float clockTime, day;
  varying vec3 world;
  varying vec2 trace;
  varying float froth;
  varying vec3 flowNormal;
  void main(){
    vec2 p=trace*vec2(.255,.20)+clockTime*vec2(-.97,2.4);
    p+=2.37*vec2(billows(p*.53),noise2(p*.68+1.4));
    float wisps=billows(p*.24);
    float fibre=billows(p*vec2(.83,1.23)+wisps*3.1);
    float frothMask=smoothstep(.64,1.08,froth*.57+fibre*.59+wisps*.25);
    float filaments=billows(p*vec2(6.1,3.1)+fibre*4.7);
    vec3 n=normalize(flowNormal+vec3(.68*(filaments-.48),.10,.49*(fibre-.5)));
    vec3 eye=normalize(cameraPosition-world);
    vec3 sun=normalize(vec3(.68,.5,-.58));
    float rim=pow(1.-clamp(dot(n,eye),0.,1.),3.);
    float light=max(0.,dot(n,sun));
    float rip=pow(max(0.,dot(reflect(-eye,n),sun)+.10*(fibre-.6)),13.);
    vec3 deep=mix(vec3(.006,.017,.022),vec3(.04,.086,.079),wisps);
    vec3 silver=vec3(.89,.82,.70);
    vec3 col=mix(deep,silver,.01+light*.063+rim*.13+frothMask*(.156+light*.66));
    col*=.25+.78*fibre+.64*wisps+.46*filaments;
    col+=silver*smoothstep(.55,.84,filaments)*pow(fibre,2.)*(.24+.86*froth);
    col+=silver*(rip*.86+.17*smoothstep(.64,.82,fibre)*froth);
    float umbra=smoothstep(.09,.41,world.x/max(1.,-world.z))*smoothstep(310.,425.,-world.z);
    col*=1.-.56*umbra;
    float dist=length(world-cameraPosition);
    col=mix(col,vec3(.20,.207,.194),smoothstep(440.,2000.,dist));
    gl_FragColor=vec4(col*mix(vec3(.18,.285,.43),vec3(1.),day),1.);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// A centred, non-uniform grid concentrates triangles where the layer passes under a flight.
function streamGrid(count: number) {
  const grid = new PlaneGeometry(2, 2, count, count);
  const pos = grid.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      z = pos.getY(i);
    pos.setXYZ(i, x * (220 + 1140 * x ** 4 + 8500 * x ** 52), 0, -158 + z * (192 + 1060 * z ** 4 + 8500 * z ** 52));
  }
  grid.computeBoundingSphere();
  return grid;
}

const sprayVertex = /* glsl */ `
  ${flowFunctions}
  attribute vec3 seed;
  varying vec3 particle;
  uniform float pixels;
  void main(){
    float age=fract(clockTime*(.31+seed.x*.48)+seed.y);
    float lift=4.*age*(1.-age);
    vec2 p=position.xz+vec2((seed.z-.5)*18.*age,-32.*age);
    float y=surface(p);
    float distant=smoothstep(270.,390.,-p.y);
    float strength=smoothstep(-17.,-10.,y-24.*distant);
    particle=vec3(lift*(.34+.66*strength),seed.y,age);
    float top=min(-5.+distant*145.,y+lift*(2.+6.*seed.z+19.*distant));
    vec4 v=viewMatrix*vec4(p.x,top,p.y,1.);
    gl_Position=projectionMatrix*v;
    gl_PointSize=clamp(pixels*(.3+seed.x*seed.x*7.5+11.*distant)*(.55+age)/max(1.,-v.z),1.,94.);
  }
`;

const sprayFragment = /* glsl */ `
  ${turbulence}
  varying vec3 particle;
  uniform float day;
  void main(){
    vec2 uv=gl_PointCoord-.5;
    float cloud=noise2(uv*7.+particle.y*32.+particle.z*2.);
    float alpha=particle.x*(1.-smoothstep(.0,.43,length(uv)+.24*(cloud-.5)))*(.056+.31*cloud);
    gl_FragColor=vec4(mix(vec3(.145,.19,.26),vec3(.75,.70,.62),day),alpha);
    #include <colorspace_fragment>
  }
`;

// Sheets are emitted from the moving layer, advected faster at their thin ends.
// Their split, rolled edges remain three-dimensional from above and from the side.
function tornVeils(uniforms: { day: { value: number }; clockTime: { value: number } }) {
  const count = 560,
    columns = 10,
    rows = 6,
    random = coastRandom(728);
  const vertices = [],
    parameters = [],
    indices = [];
  for (let i = 0; i < count; i++) {
    const start = vertices.length / 3;
    const far = i % 3 === 0;
    const x = (random() - 0.5) * (far ? 645 : 360),
      z = far ? -300 - random() * 172 : -48 - random() * 260;
    const phase = random(),
      size = 0.28 + random() * 0.72;
    for (let row = 0; row <= rows; row++)
      for (let col = 0; col <= columns; col++) {
        vertices.push(x, 0, z);
        parameters.push(col / columns, row / rows, phase, size);
        if (col === columns || row === rows) continue;
        const k = start + row * (columns + 1) + col;
        indices.push(k, k + 1, k + columns + 1, k + columns + 1, k + 1, k + columns + 2);
      }
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new BufferAttribute(new Float32Array(vertices), 3));
  geo.setAttribute('plume', new BufferAttribute(new Float32Array(parameters), 4));
  geo.setIndex(indices);
  const vertexShader = /* glsl */ `
    ${flowFunctions}
    attribute vec4 plume;
    varying vec4 sheet;
    varying float extent;
    void main(){
      float t=fract(plume.z+clockTime*(.41+.33*plume.w));
      float life=4.*t*(1.-t);
      float u=plume.x, v=plume.y, s=plume.w, f=smoothstep(280.,380.,-position.z);
      float angle=u*4.1+t*3.2+plume.z*17.;
      vec2 root=position.xz+vec2(7.*t*sin(plume.z*32.),-t*29.);
      float base=surface(root);
      vec2 p=root+vec2((v-.5)*(4.+s*9.)+sin(angle)*3.,-u*(7.+t*18.))*(1.+.54*f);
      p+=vec2(3.*sin(angle),7.*cos(angle))*u*(1.+f);
      float height=base+life*s*(7.+20.*f)*sin(2.82*u)+cos(angle+3.*v)*3.5*u;
      float y=min(height,-5.3+f*148.);
      sheet=vec4(u,v,life,plume.z);
      extent=mix(.72,.53,f)*smoothstep(-17.,-10.,base-17.*f);
      gl_Position=projectionMatrix*viewMatrix*vec4(p.x,y,p.y,1.);
    }`;
  const fragmentShader = /* glsl */ `
    ${turbulence}
    varying vec4 sheet;
    varying float extent;
    uniform float day,clockTime;
    void main(){
      vec2 p=sheet.xy*vec2(2.1,5.5)+sheet.w*15.;
      float puff=billows(p-vec2(clockTime*1.82,0.));
      float threads=billows(p*vec2(2.,5.)+puff*5.-clockTime*.71);
      float ends=max(0.,sin(sheet.x*3.14159)*sin(sheet.y*3.14159));
      float a=smoothstep(.56,1.08,puff*.74+threads*.53+ends*.33-sheet.x*.20);
      a*=pow(ends,.57)*sheet.z*extent;
      vec3 cloud=mix(vec3(.098,.155,.192),vec3(.73,.69,.617),day);
      gl_FragColor=vec4(cloud*(.58+threads*.72),.69*a);
      #include <colorspace_fragment>
    }`;
  const mesh = new Mesh(
    geo,
    new ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      forceSinglePass: true,
    }),
  );
  mesh.frustumCulled = false;
  mesh.name = 'Lifted filaments';
  return mesh;
}

export async function createSiderealFlow(scene: Scene) {
  const plate = await new TextureLoader().loadAsync('/sidereal-materials/vortex.png');
  plate.colorSpace = SRGBColorSpace;
  const day = { value: 1 },
    clockTime = { value: 0 },
    pixels = { value: 760 };
  const uniforms = { day, clockTime };
  const sky = new Mesh(
    new SphereGeometry(1900, 48, 24),
    new ShaderMaterial({
      uniforms: { ...uniforms, plate: { value: plate } },
      side: BackSide,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `varying vec3 direction;
      void main(){
        direction = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix)*position, 1.);
        gl_Position.z = gl_Position.w;
      }`,
      fragmentShader: skyFragment,
    }),
  );
  sky.name = 'Event horizon and surrounding starlight';
  sky.frustumCulled = false;
  const grid = new Mesh(
    streamGrid(320),
    new ShaderMaterial({
      uniforms,
      side: DoubleSide,
      vertexShader: flowVertex,
      fragmentShader: flowFragment,
    }),
  );
  grid.name = 'Shearing condensate';
  const geometry = new BufferGeometry(),
    random = coastRandom(521);
  const count = 12500,
    positions = new Float32Array(count * 3),
    seeds = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const span = i % 3 === 0 ? 510 : 210;
    positions.set([(random() * 2 - 1) * span, 0, HALL.front + 21 - random() * span * 1.45], i * 3);
    seeds.set([random(), random(), random()], i * 3);
  }
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('seed', new BufferAttribute(seeds, 3));
  const spray = new Points(
    geometry,
    new ShaderMaterial({
      uniforms: { ...uniforms, pixels },
      vertexShader: sprayVertex,
      fragmentShader: sprayFragment,
      transparent: true,
      depthWrite: false,
      blending: NormalBlending,
    }),
  );
  spray.name = 'Condensate tearing into vapour';
  spray.frustumCulled = false;
  spray.onBeforeRender = (renderer, _scene, camera) => {
    const viewport = renderer.getContext().drawingBufferHeight;
    pixels.value = viewport * camera.projectionMatrix.elements[5] * 0.48;
  };
  const veils = tornVeils(uniforms);
  scene.add(sky, grid, spray, veils);
  return {
    setDay(lit: boolean) {
      day.value = lit ? 1 : 0;
    },
    setHigh(high: boolean) {
      geometry.setDrawRange(0, high ? count : 7400);
    },
    update(seconds: number) {
      clockTime.value = seconds;
    },
  };
}
