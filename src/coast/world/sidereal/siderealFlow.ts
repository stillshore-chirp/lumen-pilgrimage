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
  type Scene,
} from 'three';
import { coastRandom } from '../../terrain';
import { accretion } from './siderealAccretion';
import { stormDensity } from './siderealDensity';
import { stormFragment, trajectories } from './siderealStorm';
import { buildUplift } from './siderealUplift';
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

// Crests travel along sheared streamlines. The angularly displaced distant front
// rises outside the entire flight volume, leaving a fixed upper bound under visitors.
const flowFunctions = /* glsl */ `
  ${turbulence}
  uniform float clockTime;
  ${trajectories}
  vec2 stream(vec2 p) {
    return vec2(p.x+.00071*p.y*p.y, p.y-.00074*p.x*p.x+6.*sin(p.x*.029));
  }
  float surface(vec2 p) {
    vec2 q=stream(p);
    float t=clockTime;
    float surge=max(smoothstep(262.,364.,-p.y),smoothstep(155.,350.,abs(p.x)));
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
    // A rolling trough opens a dark gap beneath each breaking front. The
    // crest still stays below the same overhead clearance along the walk.
    float bore=noise2(advected*vec2(.023,.032)+.58*bend);
    float foam=smoothstep(.42,.8,bore+.29*(tear-.5));
    height+=mix(-6.2,2.45,foam)*(1.-distant);
    height=min(height,-5.8);
    if(surge==0.)return height;
    float bank=smoothstep(70.,280.,abs(p.x));
    float wall=smoothstep(.16,.43,p.x/max(1.,-p.y)+.052*(curl-.5));
    float eddy=noise2(vec2(.009*p.x+.003*p.y,.015*p.y)+vec2(.11,.18)*t);
    float side=smoothstep(166.,340.,abs(p.x))*smoothstep(.28,.78,abs(p.x)/max(1.,-p.y));
    float ramp=9.+side*(4.+29.*eddy+24.*bend)+6.+11.*bend+21.*eddy*eddy
      +bank*(16.+18.*eddy)+wall*(13.+12.*bend);
    // Give the far slope a descending cross-current. Wide undulations
    // carry finer breaking ridges, with no displacement inside the walk.
    float outer=1.-smoothstep(510.,880.,length(p));
    vec2 fold=vec2(advected.x*.021,advected.y*.034+.014*advected.x);
    fold+=vec2(1.2,.77)*(eddy-.5)+vec2(.5,.43)*(curl-.5);
    float seam=noise2(fold+.85*bend);
    float lip=noise2(fold*2.71+.52*seam);
    float hook=noise2(fold*5.32+vec2(seam,lip)*.81)-.5;
    float overturn=13.*(seam-.5)+6.4*(lip-.5)+7.*(ridge-.5)+3.*(tear-.5)+4.1*hook;
    return mix(height,-14.,distant)+surge*outer*(ramp+overturn*(1.-distant));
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
  uniform highp sampler3D densityVolume;
  varying vec3 world;
  varying vec2 trace;
  varying float froth;
  varying vec3 flowNormal;
  uniform float quality;
  // A low sheet of mist shears past the larger crests. Integrate only the
  // segment between the displaced surface and y=-5.1. Using detached volume
  // proxies here would expose straight cuts looking down from the rail.
  vec3 spindrift(vec3 col,vec3 view,float dist){
    float reach=min(min(32.,dist),(-5.1-world.y)/max(.01,view.y));
    if(reach<=0. || dist>315.)return col;
    float steps=mix(5.,8.,quality);
    float stride=reach/steps;
    float haze=0.;
    float phase=.5+.17*(hash(floor(gl_FragCoord.xy))-.5);
    vec3 drift=vec3(-6.4,.6,19.5)*clockTime;
    for(float i=0.;i<steps;i+=1.){
      vec3 hit=world+view*((i+phase)*stride);
      vec3 local=hit+drift;
      local.y+=1.56*sin(.19*hit.x+.23*local.z);
      vec3 v=local*vec3(.034,.092,.022);
      vec2 tuft=textureLod(densityVolume,v,0.).rg;
      float mass=tuft.r+.48*(tuft.g-.69);
      if(mass<.42) continue;
      float fibre=textureLod(densityVolume,v*vec3(4.3,3.5,1.4)+tuft.r*.32,0.).r;
      float veil=smoothstep(.49,.94,mass+.59*(fibre-.5));
      float air=smoothstep(-18.,-10.,hit.y)*(1.-smoothstep(-8.,-5.1,hit.y));
      haze+=air*veil*stride;
    }
    float tr=exp(-.068*haze*(1.-smoothstep(162.,315.,dist)));
    return mix(vec3(.76,.71,.626),col,tr);
  }
  void main(){
    // Measure detail in metres along the deformed front, including its
    // vertical face. Using xz alone stretches the foam into vertical streaks.
    vec3 view=normalize(cameraPosition-world);
    vec3 p=vec3(trace.x-clockTime*3.8,world.y,trace.y+clockTime*12.);
    p.y+=.23*p.z-.124*p.x;
    p*=vec3(.012,.048,.025);
    vec2 body=texture(densityVolume,p).rg;
    p+=vec3(.12,.074,.15)*(body.r-.5);
    vec2 eddy=texture(densityVolume,p*3.4,-.55).rg;
    vec3 f=p*10.7+vec3(.062,.097,.054)*eddy.r;
    vec2 ripple=texture(densityVolume,f,-1.25).rg;
    vec2 mist=texture(densityVolume,3.6*f+.085*ripple.r,-2.15).rg;
    float grain=texture(densityVolume,f*13.+.81*mist.r).r;
    float speck=mix(grain,.5,smoothstep(.015,.16,length(fwidth(f))));
    float fleck=.42*ripple.x+.25*mist.x+.33*speck;
    vec3 n=normalize(flowNormal+vec3(.9*(eddy.r-.5),.94*(fleck-.43),.87*(ripple.g-.63)));
    vec3 key=normalize(vec3(.63,.49,-.69));
    float light=dot(n,key);
    float loft=1.-abs(dot(n,view));
    float sheen=pow(max(0.,dot(reflect(-view,n),key)),18.);
    float farField=smoothstep(196.,385.,-world.z);
    float flank=1.-smoothstep(-.47,.27,world.x/max(25.,-world.z));
    float w=clamp(.78*flank+.52*light+.56*loft+.23*farField,0.,1.);
    float peak=smoothstep(-.53,.65,light+.47*loft+.53*(body.r-.6));
    float fluid=.19*body.r+.29*eddy.r+.28*fleck+.24*mist.g;
    float sheet=smoothstep(.46,.711,fluid+.155*(froth-.99)+.12*(ripple.g-.65)+.27*(body.r-.52));
    float crack=smoothstep(.61,.79,.64*mist.g+.36*speck+.26*(fleck-.48));
    vec3 silver=vec3(1.,.888,.716);
    vec3 deep=mix(vec3(.003,.012,.016),vec3(.042,.081,.069),body.x*body.x);
    float lobe=sheet*(.14+.86*peak)*(.21+1.35*fleck)+.36*crack*sheet;
    float lee=.23+.77*smoothstep(-.26,.75,light+.13)+.34*loft;
    vec3 col=deep*(.52+.75*w)+silver*(.007*lee+.73*sheen+.014*loft*loft);
    col+=silver*(.051+.59*w)*lobe*(.26+.68*loft);
    col+=silver*farField*(.026+.34*flank*flank)*(.12+peak*lee)*(.04+fluid*.81);
    col*=1.-.63*smoothstep(.07,.39,world.x/max(1.,-world.z))*farField;
    float dist=length(world-cameraPosition);
    float shreds=texture(densityVolume,vec3(p.x*.72,p.y*3.2,p.z*2.1)+eddy.r*.083,-.7).r;
    float broken=smoothstep(.35,.76,.41*shreds+.33*ripple.g+.26*mist.g);
    col*=.26+.82*broken;
    col+=silver*(.42*peak+.58*loft)*pow(broken,5.)*(.08+.13*w);
    // Across each rolling lip the low sun catches narrow, sheared facets.
    vec3 streak=vec3(p.x*.82,p.y*1.25,p.z*3.7)+vec3(.2,.04,.25)*eddy.g;
    float film=texture(densityVolume,streak,-1.1).r;
    float crest=smoothstep(.47,.79,.64*film+.36*ripple.g+.34*(fleck-.51));
    float bevel=pow(max(0.,loft),3.);
    col*=.76+.46*film;
    col+=silver*(.12+.88*bevel)*(.08+1.58*peak)*crest*crest*(.21+.92*flank);
    col=spindrift(col,view,dist);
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
  // Keep enough samples on the breaking front 200–400 m from the
  // grid centre while reserving the last rows for the distant horizon.
  const span = (u: number) => u * (226 + 312 * u ** 2 + 9200 * u ** 32);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i),
      z = pos.getY(i);
    pos.setXYZ(i, span(x), 0, -158 + span(z));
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
    float top=min(-5.+distant*145.,y+lift*(2.+9.*seed.z+32.*distant));
    vec4 v=viewMatrix*vec4(p.x,top,p.y,1.);
    gl_Position=projectionMatrix*v;
    gl_PointSize=clamp(pixels*(.3+seed.x*seed.x*7.5+6.*distant)*(.55+age)/max(1.,-v.z),1.,94.);
  }
`;

const sprayFragment = /* glsl */ `
  ${turbulence}
  varying vec3 particle;
  uniform float day;
  void main(){
    vec2 uv=gl_PointCoord-.5;
    float cloud=noise2(uv*7.+particle.y*32.+particle.z*2.);
    float drop=1.-smoothstep(.012,.094,length(uv));
    float filament=noise2(uv*vec2(9.,21.)+cloud*3.8-particle.z*7.);
    float alpha=smoothstep(.24,.79,filament)*particle.x*((1.-smoothstep(.0,.46,length(uv)+.35*(cloud-.5)))*(.037+.33*cloud)+.047*drop);
    gl_FragColor=vec4(mix(vec3(.145,.19,.26),vec3(1.,.91,.77),day),alpha);
    #include <colorspace_fragment>
  }
`;

// Sheets are emitted from the moving layer, advected faster at their thin ends.
// Their split, rolled edges remain three-dimensional from above and from the side.
function tornVeils(uniforms: { day: { value: number }; clockTime: { value: number } }) {
  const count = 700,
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
      vec2 root=position.xz+vec2(t*(5.+7.*sin(plume.z*32.)),-t*30.);
      float base=surface(root);
      vec2 p=root+vec2((v-.5)*(4.+s*9.)+sin(angle)*3.,-u*(7.+t*18.))*(1.+.54*f);
      p+=vec2(3.*sin(angle),7.*cos(angle))*u*(1.+f);
      float height=base+life*s*(9.+27.*f)*sin(2.82*u)+cos(angle+3.*v)*3.5*u;
      float y=min(height,-5.3+f*148.);
      sheet=vec4(u,v,life,plume.z);
      extent=mix(.72,.36,f)*smoothstep(-17.,-10.,base-17.*f);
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
      float lace=billows(p*vec2(5.,11.)+threads*4.-clockTime*2.1);
      float ends=max(0.,sin(sheet.x*3.14159)*sin(sheet.y*3.14159));
      float a=smoothstep(.56,1.08,puff*.74+threads*.53+ends*.33-sheet.x*.20);
      a*=pow(ends,.43)*sheet.z*extent*smoothstep(.15,.71,lace*.71+threads*.44);
      vec3 cloud=mix(vec3(.098,.155,.192),vec3(.73,.69,.617),day);
      gl_FragColor=vec4(cloud*(.42+threads*.72+.9*lace),.98*a);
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

export function createSiderealFlow(scene: Scene) {
  const quality = { value: 0 };
  const day = { value: 1 },
    clockTime = { value: 0 },
    pixels = { value: 760 };
  const uniforms = { day, clockTime };
  const volume = { ...uniforms, quality, densityVolume: { value: stormDensity() } };
  const sky = new Mesh(
    new SphereGeometry(1900, 48, 24),
    new ShaderMaterial({
      uniforms: volume,
      side: BackSide,
      depthWrite: false,
      toneMapped: false,
      vertexShader: `varying vec3 direction;
      void main(){
        direction = position;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix)*position, 1.);
        gl_Position.z = gl_Position.w;
      }`,
      fragmentShader: flowFunctions + stormFragment,
    }),
  );
  // Draw at the far plane after the opaque hall and condensate, before the
  // transparent funnel. Occluded pixels then need no volume integration.
  sky.renderOrder = 1;
  sky.name = 'Event horizon and surrounding starlight';
  sky.frustumCulled = false;
  const grid = new Mesh(
    streamGrid(368),
    new ShaderMaterial({
      uniforms: volume,
      side: DoubleSide,
      vertexShader: flowVertex,
      toneMapped: false,
      fragmentShader: flowFragment,
    }),
  );
  grid.name = 'Shearing condensate';
  const geometry = new BufferGeometry(),
    random = coastRandom(521);
  const count = 18500,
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
  const funnel = accretion(volume, flowFunctions);
  const uplift = buildUplift(flowFunctions, volume);
  scene.add(uplift, sky, grid, spray, veils, funnel);
  return {
    setDay(lit: boolean) {
      day.value = lit ? 1 : 0;
    },
    setHigh(high: boolean) {
      quality.value = high ? 1 : 0;
      geometry.setDrawRange(0, high ? count : 9800);
    },
    update(seconds: number) {
      clockTime.value = seconds;
    },
  };
}
