import { AdditiveBlending, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial } from 'three';

// The same parcel labels follow the rising sheet, the spiral arms and the hot rim.
// Along a streamline dr/dt = -speed and dθ/dt = -pitch*speed/r.
// The unit vector avoids a texture seam whenever the flow crosses ±π.
const advection = /* glsl */ `
  const float speed=.0115;
  const float pitch=3.3;
  varying vec3 parcel;
  varying vec3 flowPoint;
  varying float gather;
  varying vec3 sight;
  vec3 label(vec2 axis, float r) {
    float origin=r+speed*clockTime;
    return vec3(spin(-pitch*log(r/.42))*axis,origin);
  }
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
    vec3 disk=cameraPosition+ray*depth;
    // The outer, lower arc is embedded in the exact displaced surface used
    // under the terraces. Pull billows from there into the same narrowing throat.
    float entry=smoothstep(.296,.50,r)*foot;
    float lobe=smoothstep(.33,.59,r);
    vec2 bed=vec2(8.+q.x*(730.+440.*lobe),-330.-(.58-r)*1030.);
    float base=surface(bed);
    float rise=(1.-smoothstep(.31,.548,r))*(22.+97.*bulge);
    vec3 root=vec3(bed.x,base+rise-10.*smoothstep(.53,.57,r),bed.y);
    disk=mix(disk,root,entry);
    gather=foot;
    sight=disk-cameraPosition;
    return disk;
  }
`;

const sheetVertex = /* glsl */ `
  void main() {
    float a=position.x*3.14159265;
    float r=.065+.515*pow(.5+.5*position.y,1.45);
    vec3 p=infall(vec2(cos(a),sin(a)),r);
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

// Draw ragged, incandescent material on the trajectories themselves. Each strip
// starts submerged, lifts clear of the crest and winds into the throat. Per-strip
// flight times are implicit in the same radial speed used for the sheet.
const filamentVertex = /* glsl */ `
  varying vec4 wisp;
  void main(){
    float seed=position.z;
    float width=hash(vec2(seed,17.));
    float phase=fract(speed*clockTime/.5+hash(vec2(seed,41.)));
    float u=position.x,v=position.y;
    float r=.58-.5*phase + u*(.007+.031*width);
    float launch=-1.11+1.38*hash(vec2(seed,8.));
    float a=launch+pitch*log(r/.58);
    vec2 axis=vec2(cos(a),sin(a));
    vec3 p=infall(axis,r);
    float breeze=sin(34.*r+seed*47.)+.5*cos(62.*r-seed*13.);
    float wave=smoothstep(.077,.31,r)*(1.-smoothstep(.36,.55,r));
    float lift=wave*(32.+72.*hash(vec2(seed,33.)));
    vec3 upright=vec3(.31*breeze,1.,-.47);
    p+=upright*lift*(.75+.21*breeze);
    float spread=(1.5+23.*width*width)*(.19+wave);
    p+=vec3(.684,.694,.225)*v*spread*(.3+sin(u*3.14159));
    wisp=vec4(u,v,seed,r);
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const filamentFragment = /* glsl */ `
  varying vec4 wisp;
  uniform float day;
  void main(){
    float r=wisp.w;
    vec2 p=wisp.xy*vec2(4.,2.)+wisp.z*31.;
    float cloud=billows(p);
    float erosion=billows(p*vec2(.81,5.1)+cloud*3.);
    float strand=pow(1.-smoothstep(.0,1.,abs(wisp.y+.43*(cloud-.5))),2.);
    float trail=smoothstep(.0,.08,wisp.x)*(1.-smoothstep(.05,.95,wisp.x));
    float fade=smoothstep(.083,.10,r)*(1.-smoothstep(.463,.564,r));
    float brightness=smoothstep(.3,.76,erosion*.61+cloud*.39);
    vec3 shade=mix(vec3(1.,.52,.16),vec3(.906,.866,.757),smoothstep(.124,.28,r));
    shade*=mix(vec3(.54,.58,.71),vec3(1.),day);
    gl_FragColor=vec4(shade,fade*trail*strand*brightness*(.21+.33*hash(vec2(wisp.z,6.))));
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
  uniform float day;
  void main() {
    float r=flowPoint.z;
    vec2 axis=normalize(flowPoint.xy);
    vec3 id=parcel;
    float z=id.z;
    vec2 arm=spin(3.15*z)*id.xy;
    float mass=cloudMass(id);
    vec2 field=arm*vec2(4.4,5.7)+vec2(-31.,13.)*z;
    float billow=billows(field+vec2(3.,-2.)*mass);
    vec2 striae=arm*vec2(9.,12.)+z*vec2(71.,-41.)+2.*mass+billow*1.65;
    float smoke=billows(striae);
    float grain=billows(striae*vec2(3.6,5.2)+vec2(4.,-2.)*smoke);
    float strands=mix(grain,.48,smoothstep(.38,2.4,length(fwidth(striae))));
    float density=clamp(.37*mass+.29*billow+.16*smoke+.18*strands,0.,1.);
    float vein=smoothstep(.38,.68,density);
    float fire=smoothstep(.48,.74,.36*mass+.30*smoke+.34*strands);
    float wisps=smoothstep(.31,.76,billow*.45+smoke*.3+strands*.25);

    float inner=r+.003*(.5-billow)+.002*(.5-smoke);
    float rim=exp(-max(0.,inner-.079)*67.);
    float hot=1.-smoothstep(.102,.176,inner+.069*(.51-density));
    float opening=smoothstep(.069,.085,inner);
    float lee=smoothstep(-.74,.75,axis.y);
    float under=1.-lee;
    float light=.24+.76*under;
    float front=smoothstep(.252,.54,r);
    vec3 core=mix(vec3(.19,.059,.016),vec3(1.16,.482,.138),vein);
    vec3 ash=mix(vec3(.031,.054,.064),vec3(.87,.812,.715),.41*wisps+.59*vein);
    ash*=.34+.82*density+.53*fire;
    vec3 gold=core*(.27+.64*vein+fire*.89)+vec3(1.,.71,.44)*rim*(.13+under*1.13);
    vec3 col=mix(ash,gold,hot)*(.51+.61*light);
    col+=vec3(1.,.91,.76)*(.14*under*under+fire*.12)*(1.-front)*(1.-hot);
    col+=vec3(1.,.74,.5)*fire*fire*(.27+.33*hot);
    vec3 cool=mix(vec3(.009,.035,.041),vec3(.69,.663,.606),pow(vein*.6+wisps*.4,1.85));
    col=mix(col,cool*(.39+smoke+.36*fire),front);
    float coverage=1.-smoothstep(.123,.456,r+.18*(.48-density)+.115*lee);
    coverage=mix(coverage,1.,gather*smoothstep(.19,.38,r));
    float a=opening*coverage*mix(.29,1.,smoothstep(.32,.63,density));
    a=max(a,opening*(1.-smoothstep(.115,.19,r)));
    a*=1.-smoothstep(.467,.575,r+.053*(.51-smoke));
    float gradient=fwidth(r)/max(.00001,length(fwidth(normalize(sight))));
    a*=1.-.86*smoothstep(1.6,5.5,gradient)*smoothstep(.131,.25,r);
    vec3 night=vec3(.14,.21,.34)+vec3(.49,.33,.16)*hot;
    gl_FragColor=vec4(col*mix(night,vec3(1.),day),a);
    #include <colorspace_fragment>
  }
`;

export function accretion(uniforms: { day: { value: number }; clockTime: { value: number } }, surface: string) {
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
    makeFilaments(680),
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
