import { AdditiveBlending, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial } from 'three';
import type { VolumeUniforms } from './siderealDensity';

// The same parcel labels follow the rising sheet, the spiral arms and the hot rim.
// Along a streamline dr/dt = -speed and dθ/dt = -pitch*speed/r.
// The unit vector avoids a texture seam whenever the flow crosses ±π.
const advection = /* glsl */ `
  varying vec3 parcel;
  varying vec3 flowPoint;
  varying float gather;
  varying vec3 sight;
  float cloudMass(vec3 id) {
    vec2 curl = spin(10.*id.z)*id.xy;
    return billows(curl*vec2(1.87,2.42)+vec2(14.,-9.)*id.z);
  }
`;

const shape = /* glsl */ `
  vec3 infall(vec2 axis, float r) {
    parcel=label(axis,r);
    float mass=cloudMass(parcel);
    float folds=noise2(parcel.xy*6.5+parcel.z*vec2(38.,53.));
    float bulge=mass+.14*(folds-.5);

    // Tilt the circular throat. Its projected long axis falls to the right.
    vec2 crossAxis=vec2(.684,.73);
    vec2 q=(axis.x*vec2(.73,-.684)+axis.y*crossAxis/1.57)*r;
    float lower=-q.y/r;
    float foot=smoothstep(.22,.72,lower);
    float spread=smoothstep(.129,.45,r);
    float height=(bulge-.49)*(.005+.034*spread);
    float ripple=.52*height*axis.y;
    q+=crossAxis*height + q*ripple;
    flowPoint=vec3(axis,r);
    vec3 ray=vec3(0.,.30746,-.95156)+vec3(1.,0.,0.)*(q.x-.0445)
      +vec3(0.,.95156,.30746)*(q.y-.006);
    float depth=1570.*(1.+.77*axis.y*r);
    vec3 disk=vec3(8.,1.65,0.)+ray*depth;
    // The outer, lower arc is embedded in the exact displaced surface used
    // under the terraces. Pull billows from there into the same narrowing throat.
    float entry=smoothstep(.296,.50,r)*foot;
    if(entry>0.){
      float lobe=smoothstep(.33,.59,r);
      vec2 bed=vec2(8.+q.x*(730.+440.*lobe),-330.-max(.58-r,0.)*1030.);
      float base=surface(bed);
      float rise=(1.-smoothstep(.31,.548,r))*(14.+74.*bulge);
      vec3 root=vec3(bed.x,base+rise-10.*smoothstep(.53,.57,r),bed.y);
      disk=mix(disk,root,entry);
    }
    gather=foot;
    sight=disk-cameraPosition;
    return disk;
  }
`;

const sheetVertex = /* glsl */ `
  void main() {
    float a=position.x*3.14159265;
    float r=.045+.535*pow(.5+.5*position.y,1.45);
    vec3 p=infall(vec2(cos(a),sin(a)),r);
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

// Draw ragged, incandescent material on the trajectories themselves. Each strip
// starts submerged, lifts clear of the crest and winds into the throat. Per-strip
// flight times are implicit in the same radial speed used for the sheet.
const filamentVertex = /* glsl */ `
  varying vec3 wisp;
  varying vec4 strandLight;
  void main(){
    float seed=position.z;
    float width=hash(vec2(seed,17.));
    float outer=step(450.,seed);
    float start=mix(.58,.809,outer);
    float phase=fract(speed*clockTime/(start-.08)+hash(vec2(seed,41.)));
    float u=position.x,v=position.y;
    float r=start-(start-.08)*phase+u*(.007+.031*width+.047*width*outer);
    float launch=mix(-1.11+1.38*hash(vec2(seed,8.)),-1.58+1.21*hash(vec2(seed,8.)),outer);
    float a=launch+pitch*log(r/start);
    vec2 axis=vec2(cos(a),sin(a));
    vec3 p=infall(axis,r);
    float breeze=sin(34.*r+seed*47.)+.5*cos(62.*r-seed*13.);
    float wave=smoothstep(.077,.31,r)*(1.-smoothstep(.36,.55,r));
    float lift=wave*(32.+72.*hash(vec2(seed,33.)));
    vec3 upright=vec3(.31*breeze,1.,-.47);
    p+=upright*lift*(.75+.21*breeze);
    float spread=(1.5+23.*width*width)*(.19+wave+outer*1.42*smoothstep(.3,.61,r));
    p+=vec3(.684,.694,.225)*v*spread*(.3+sin(u*3.14159));
    float shelter=smoothstep(-.07,.81,axis.y)*smoothstep(.07,.29,r);
    wisp=vec3(u,v,seed);
    // The start and width are constant per strip. Resolve the lifetime
    // and hue here so the fragment work scales with surviving wisps.
    float head=start-(start-.08)*phase;
    float fade=smoothstep(.08,.099,head)*(1.-smoothstep(.463+.14*outer,.564+.225*outer,r));
    fade*=mix(1.,.78*smoothstep(.11,.51,r),outer);
    vec3 shade=mix(vec3(1.,.52,.16),vec3(.906,.866,.757),smoothstep(.124,.28,r));
    strandLight=vec4(shade,fade*(1.-.94*shelter)*(.18+.33*hash(vec2(seed,6.))));
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const filamentFragment = /* glsl */ `
  varying vec3 wisp;
  varying vec4 strandLight;
  uniform highp sampler3D densityVolume;
  uniform float day;
  void main(){
    if(strandLight.a<=0.) {
      gl_FragColor=vec4(0.);
      return;
    }
    vec3 p=vec3(wisp.xy*vec2(.74,.42),wisp.z*.154)+vec3(.071,.179,0.)*wisp.z;
    float cloud=texture(densityVolume,p).r;
    float erosion=texture(densityVolume,p*vec3(1.,4.5,1.)+cloud*.33).r;
    float strand=pow(1.-smoothstep(.0,1.,abs(wisp.y+.43*(cloud-.5))),2.);
    float trail=smoothstep(.0,.08,wisp.x)*(1.-smoothstep(.05,.95,wisp.x));
    float brightness=smoothstep(.3,.76,erosion*.61+cloud*.39);
    vec3 shade=strandLight.rgb*mix(vec3(.54,.58,.71),vec3(1.),day);
    gl_FragColor=vec4(shade,trail*strand*brightness*strandLight.a);
    #include <colorspace_fragment>
  }
`;

function makeFilaments(count: number) {
  // Omit triangles between strips so each trajectory has its own four edges.
  const geometry = new PlaneGeometry(1, 1, 28, 2 * count - 1);
  const pos = geometry.getAttribute('position');
  for (let row = 0; row < 2 * count; row++) {
    for (let col = 0; col <= 28; col++) {
      pos.setXYZ(row * 29 + col, col / 28, row % 2 === 0 ? -1 : 1, Math.floor(row / 2) + 1);
    }
  }
  const indices: number[] = [];
  for (let i = 0; i < count; i++) {
    for (let j = 0; j < 28; j++) {
      const a = i * 58 + j;
      indices.push(a, a + 1, a + 29, a + 1, a + 30, a + 29);
    }
  }
  geometry.setIndex(indices);
  return geometry;
}

const radiance = /* glsl */ `
  uniform highp sampler3D densityVolume;
  uniform float day;
  void main() {
    float r=flowPoint.z;
    vec2 axis=normalize(flowPoint.xy);
    vec3 id=parcel;
    float z=id.z;
    vec2 arm=spin(3.15*z)*id.xy;
    float mass=cloudMass(id);
    // Intermittent ripples advected with each parcel break the otherwise
    // smooth transition from the white arm to the incandescent material.
    float knot=texture(densityVolume,vec3(arm*vec2(1.37,1.09)+z*vec2(-2.35,5.7)+.74*mass,z)).r;
    vec2 field=arm*vec2(4.4,5.7)+vec2(-31.,13.)*z;
    float billow=texture(densityVolume,vec3(field*.21+vec2(.57,-.4)*mass,.53*z)).r;
    vec2 striae=arm*vec2(9.,12.)+z*vec2(71.,-41.)+2.*mass+billow*1.65;
    float smoke=texture(densityVolume,vec3(striae*.19,.17*z)).r;
    float grain=texture(densityVolume,vec3(striae*vec2(.68,.99)+vec2(.78,-.36)*smoke,z)).r;
    float strands=mix(grain,.48,smoothstep(.38,2.4,length(fwidth(striae))));
    float density=clamp(.37*mass+.29*billow+.16*smoke+.18*strands,0.,1.);
    float vein=smoothstep(.38,.68,density);
    float fire=smoothstep(.48,.74,.36*mass+.30*smoke+.34*strands);
    float wisps=smoothstep(.31,.76,billow*.45+smoke*.3+strands*.25);

    float inner=r+.012*(.5-billow)+.007*(.5-smoke)+.018*(.5-knot);
    float rim=exp(-max(0.,inner-.077)*69.);
    float hot=1.-smoothstep(.081,.159,inner+.064*(.51-density)+.025*max(0.,-axis.y));
    float opening=smoothstep(.042,.094,inner+.019*max(0.,-axis.y)+.027*(mass-.5));
    float lee=smoothstep(-.74,.75,axis.y);
    float under=1.-lee;
    float light=.11+.89*under;
    float front=smoothstep(.252,.54,r);
    vec3 core=mix(vec3(.19,.059,.016),vec3(1.16,.482,.138),vein);
    vec3 ash=mix(vec3(.031,.054,.064),vec3(.87,.812,.715),.41*wisps+.59*vein);
    ash*=.34+.82*density+.53*fire;
    vec3 gold=core*(.29+.57*vein+fire*.54)+vec3(1.,.71,.44)*rim*(.011+under*.29);
    vec3 col=mix(ash,gold,hot)*(.32+.74*light);
    col+=vec3(1.,.63,.31)*hot*max(0.,axis.y-.02)*(.13+.88*fire+.42*density+.71*knot*knot);
    col+=vec3(1.,.91,.76)*(.14*under*under+fire*.12)*(1.-front)*(1.-hot);
    col+=vec3(1.,.74,.5)*fire*fire*(.27+.33*hot);
    vec3 cool=mix(vec3(.009,.035,.041),vec3(.69,.663,.606),pow(vein*.6+wisps*.4,1.85));
    col=mix(col,cool*(.39+smoke+.36*fire),front);
    float armWidth=.215+.036*axis.x+.025*(mass-.5);
    float arc=under*(1.-smoothstep(armWidth,armWidth+.075,r));
    col=mix(col,vec3(.984,.91,.775)*(.5+.72*density+.45*fire),arc*.49*(1.-smoothstep(.25,.88,hot)));
    float wake=1.-smoothstep(.035,.126,abs(r-.325-.091*axis.x-.121*axis.x*axis.x+.025*(mass-.5)));
    wake*=1.-smoothstep(-.48,.34,axis.x+.55*axis.y);
    col=mix(col,vec3(.011,.026,.034)+.046*wisps*wisps,wake*.987);
    col*=.69+.47*knot+.26*smoke;
    float coverage=1.-smoothstep(.123,.448,r+.18*(.48-density)+.14*lee);
    coverage=mix(coverage,1.,gather*smoothstep(.19,.38,r));
    float a=opening*coverage*mix(.29,1.,smoothstep(.32,.63,density));
    a=max(a,opening*(1.-smoothstep(.115,.19,r)));
    a=max(a,max(wake*.95,arc*(1.-hot)*.92));
    a*=1.-smoothstep(.467,.575,r+.053*(.51-smoke));
    // The upper, receding arc thins into the stellar field. Retain the
    // illuminated edge even where the material behind it is faint.
    float receding=smoothstep(-.11,.671,axis.y+.065*axis.x);
    a*=1.-.966*receding*smoothstep(.104,.216,r+.107*(.5-billow)+.08*(.5-knot));
    // Where the sheet overturns, its two faces can overlap in projection.
    // Let the far lip fray into the underlying surface before the fold.
    float overlap=gather*smoothstep(.26,.447,r);
    float fringe=smoothstep(.31,.69,.51*knot+.29*strands+.20*smoke);
    a*=1.-overlap*(1.-.19*fringe);
    a*=smoothstep(.045,.068,r);
    float gradient=fwidth(r)/max(.00001,length(fwidth(normalize(sight))));
    a*=1.-.86*smoothstep(1.6,5.5,gradient)*smoothstep(.131,.25,r);
    vec3 night=vec3(.14,.21,.34)+vec3(.49,.33,.16)*hot;
    gl_FragColor=vec4(col*mix(night,vec3(1.),day),a);
    #include <colorspace_fragment>
  }
`;

export function accretion(uniforms: VolumeUniforms, surface: string) {
  const mesh = new Mesh(
    new PlaneGeometry(2, 2, 480, 208),
    new ShaderMaterial({
      uniforms,
      vertexShader: surface + advection + shape + sheetVertex,
      fragmentShader: surface + advection + radiance,
      side: DoubleSide,
      transparent: true,
      depthWrite: false,
      forceSinglePass: true,
      toneMapped: false,
    }),
  );
  mesh.name = 'Continuous infall from the condensate to the hot rim';
  mesh.renderOrder = -2;
  mesh.frustumCulled = false;
  const filaments = new Mesh(
    makeFilaments(970),
    new ShaderMaterial({
      uniforms,
      vertexShader: surface + advection + shape + filamentVertex,
      fragmentShader: surface + filamentFragment,
      transparent: true,
      side: DoubleSide,
      blending: AdditiveBlending,
      depthWrite: false,
      forceSinglePass: true,
      toneMapped: false,
    }),
  );
  filaments.frustumCulled = false;
  filaments.renderOrder = -1;
  filaments.name = 'Infalling plumes';
  mesh.add(filaments);
  return mesh;
}
