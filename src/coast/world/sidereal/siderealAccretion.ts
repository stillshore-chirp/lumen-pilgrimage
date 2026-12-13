import { AdditiveBlending, DoubleSide, Mesh, PlaneGeometry, ShaderMaterial } from 'three';
import type { VolumeUniforms } from './siderealDensity';

// The same parcel labels follow the rising sheet, the spiral arms and the hot rim.
// Along a streamline dr/dt = -speed and dθ/dt = -pitch*speed/r.
// The unit vector avoids a texture seam whenever the flow crosses ±π.
const advection = /* glsl */ `
  varying vec3 parcel;
  varying vec3 flowPoint;
  varying float gather;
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
    // The leading stream peels towards the east before it steepens at the lip.
    float turn=smoothstep(.13,.46,r)*smoothstep(-.91,.21,axis.x)*(1.-smoothstep(.06,.85,axis.y));
    q=spin(.58*turn)*q;
    // In the east the rolling edge rises in separated ridges. Use the
    // material coordinates of the sheet also for the detached filaments.
    float roll=smoothstep(.081,.19,q.x)*(1.-smoothstep(.31,.47,r));
    q.y+=roll*(.043*(bulge-.5)+.008*(folds-.5));
    flowPoint=vec3(axis,r);
    vec3 ray=vec3(0.,.30746,-.95156)+vec3(1.,0.,0.)*(q.x-.0445)
      +vec3(0.,.95156,.30746)*(q.y-.006);
    float depth=1570.*(1.+.77*axis.y*r)-137.*(1.-smoothstep(-.38,.62,axis.y));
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
    return disk;
  }
`;

const sheetVertex = /* glsl */ `
  void main() {
    float a=position.x*3.14159265;
    float r=.012+.568*pow(.5+.5*position.y,1.45);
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
    strandLight=vec4(shade,fade*.18*smoothstep(.12,.25,r)*(1.-.94*shelter)*(.18+.33*hash(vec2(seed,6.))));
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
  vec3 origin(vec2 axis, float r, float age){
    float start=max(.013,r+speed*age);
    float epoch=floor((clockTime-age)/6.+.5);
    vec2 drift=spin(pitch*log(start/r))*axis*start;
    vec2 warped=spin(-1.04*log(.041+start))*drift;
    return vec3(warped*5.,start*2.7)+epoch*vec3(.183,.37,.41);
  }
  vec2 eddies(vec3 p,vec3 q,vec2 weights,float bias){
    return .5+(texture(densityVolume,p,bias).rg-.5)*weights.x
             +(texture(densityVolume,q,bias).rg-.5)*weights.y;
  }
  void main() {
    float r=flowPoint.z;
    vec2 axis=normalize(flowPoint.xy);
    vec3 id=parcel;
    // The near side curls over the mouth and breaks up on the far side.
    vec2 uv=axis*r;
    // Backtrace the tightening curve for a finite interval. Stagger two
    // reference times so fresh eddies replace stretched ones continuously.
    float age=mod(clockTime+6.,12.)-6.;
    float other=age-sign(age)*6.;
    vec3 p=origin(axis,r,age);
    vec3 q=origin(axis,r,other);
    float blend=smoothstep(0.,6.,abs(age));
    vec2 weights=normalize(vec2(1.-blend,blend));
    vec2 m=eddies(p,q,weights,-.5);
    vec3 bend=vec3(.26,-.31,.15)*(m.x-.5);
    vec2 n=eddies(p*3.2+bend,q*3.2+bend,weights,-.85);
    vec3 curl=bend+vec3(.36,.26,-.47)*(n.x-.5);
    vec2 h=eddies(p*9.3+curl,q*9.3+curl,weights,-1.54);
    vec2 s=eddies(p*29.2+curl+.38*h.r,q*29.2+curl+.38*h.r,weights,-2.);
    float shape=.41*m.r+.29*n.r+.19*h.r+.11*s.r;
    float dust=.37*n.g+.32*h.g+.31*s.g;
    float turbulence=.64*shape+.36*dust;
    float fall=axis.x;
    float d=r+.044*(.49-shape)+.015*(.66-dust);
    float overhang=length((uv-vec2(.003,.019))*vec2(.951,1.093));
    // A tongue of bright foreground material curls over the far wall
    // only on the lower, sunward shoulder. Keep the aperture open above.
    float hook=smoothstep(.21,.87,axis.x)*(1.-smoothstep(.015,.47,axis.y));
    float rim=overhang+.013*(.5-shape)+.009*(.69-dust)
      +hook*(.017+.024*(shape-.53)+.012*(h.g-.64));
    float lower=1.-smoothstep(-.56,.24,axis.y-.11*fall-.32*hook);
    float upper=1.-lower;
    float inner=mix(.090,.108,upper);
    float broken=.176*upper*(.5-shape)+.126*upper*(.66-dust);
    // Soften the subpixel cuts in the foreground without blurring
    // the wider, translucent region on the opposite side.
    float blur=min(.005,.44*fwidth(rim))+.0015*hook;
    float open=smoothstep(inner-.004-blur,inner+.0005+upper*.058+blur,rim+broken);
    float edge=.198+.069*fall+.09*fall*fall-upper*(.173+.066*fall);
    float plume=1.-smoothstep(edge-.046,edge+.065,d+broken);
    float ash=smoothstep(.211,.89,turbulence+.21*(h.r-.5)+.12*(s.g-.69));
    // Shear stretches the lifted sheet into tongues. Let thin fingers
    // transmit the darker sky and reveal the second stream behind it.
    float east=smoothstep(.075,.226,uv.x)*(1.-smoothstep(.13,.29,uv.y));
    float fold=smoothstep(.29,.72,.58*m.r+.42*n.r+.31*(h.g-.64));
    float coast=d+east*(.296-.227*fold-.19*(s.r-.51));
    float trench=smoothstep(.164,.295,coast-.049*fall-.061*fall*fall);
    float w=1.-smoothstep(.32,.52,d-.05*fall);
    vec3 salt=mix(vec3(.071,.101,.097),vec3(.842,.774,.681),ash);
    salt+=vec3(.22,.21,.18)*exp(-max(0.,rim-inner)*13.)*(.36+.67*ash);
    salt+=vec3(.34,.16,.036)*upper*pow(ash,4.);
    // Forward scattering is confined to the curled, broken leading rim.
    float litLip=exp(-max(0.,rim-inner)*168.)*lower;
    salt+=vec3(.69,.58,.44)*litLip;
    float shoulderLight=smoothstep(.25,.95,axis.x)*(1.-smoothstep(.12,.23,r));
    float sprayEdge=exp(-max(0.,rim-inner)*65.)*(1.-smoothstep(-.61,.19,axis.y));
    salt+=vec3(.61,.53,.411)*shoulderLight*sprayEdge*(.38+.96*ash);
    vec3 col=mix(salt,vec3(.027,.043,.045)+vec3(.072,.08,.076)*ash*ash,trench);
    float a=open*mix(w,plume,upper);
    a*=1.-east*smoothstep(.216,.33,coast)*(.83-.42*ash);
    col*=1.-east*(1.-fold)*(.31-.33*ash);
    a*=1.-upper*(.82-.43*ash);
    a=max(a,.45*upper*smoothstep(.071,.106,d)*(1.-smoothstep(.083,.139,d+broken*.7)));
    col=mix(col,vec3(.23,.195,.15)+ash*.46,upper*.37);
    a*=1.-smoothstep(.27,.459,r)*gather;
    a*=1.-smoothstep(.45,.572,r);
    float stream=texture(densityVolume,vec3(id.xy*1.8+id.z*17.,id.z*8.)).r;
    // Frost rides the inner face along parcel labels. Break its edge with
    // dark stretched seams and fine debris swept out on the same trajectory.
    vec2 groove=texture(densityVolume,vec3(id.xy*3.8+id.z*vec2(32.,-23.),id.z*10.7),-1.4).rg;
    float furrow=smoothstep(.29,.77,groove.x+.61*(groove.g-.64)+.25*(s.r-.53));
    float stria=smoothstep(.099,.24,r)*lower;
    col*=.71+.42*stream+stria*(.28*furrow-.153);
    col+=vec3(.34,.29,.25)*stria*pow(furrow,5.)*.31;
    float tear=smoothstep(.42,.78,n.g*.25+s.g*.32+s.r*.43);
    col+=vec3(.32,.27,.19)*tear*tear*(.65-.44*ash);
    float spray=smoothstep(.12,.26,r)*smoothstep(-.73,.12,axis.y);
    a*=1.-spray*(.76-.86*tear)*smoothstep(.09,.18,r);
    col*=1.-.26*spray*(1.-tear);
    float bendLight=smoothstep(.116,.29,r)*(1.-smoothstep(-.23,.64,axis.x));
    col*=1.-.44*bendLight;
    float backwash=smoothstep(.208,.336,r)*(1.-smoothstep(.35,.52,r))*(1.-smoothstep(-.82,.26,axis.x));
    float shadow=backwash*(1.-smoothstep(.08,.78,axis.y));
    a=max(a,.74*shadow);
    col=mix(col,vec3(.025,.041,.041)+.022*ash,shadow*.94);

    // Thin sheets peel off the western turn before curling back above the
    // glowing wall. Irregular holes reveal the long shadow behind them.
    float angle=axis.y+.158*(stream-.5)+.13*(m.r-.5);
    float shoulder=(1.-smoothstep(-.83,-.41,axis.x))*smoothstep(-.58,-.12,angle)
      *(1.-smoothstep(.095,.714,angle));
    float strand=texture(densityVolume,vec3(id.xy*.84+vec2(23.,19.)*id.z,id.z*5.1)).r;
    float width=.235+.037*angle+.112*(strand-.51)+.091*(furrow-.53);
    float shred=smoothstep(.09,.162,r+.04*(n.r-.48))*(1.-smoothstep(width-.073,width+.09,r));
    float escape=smoothstep(.39,.891,.54*strand+.46*furrow+.67*(groove.g-.68));
    float peel=shred*shoulder;
    col=mix(col,vec3(.059,.067,.066)+salt*furrow*(.21+.54*escape),.89*peel);
    col+=vec3(.33,.18,.08)*peel*escape*escape*(.24+.8*tear);
    a=max(a,peel*(.17+.51*escape));
    // Clumps tear away from the forward edge and scatter over the
    // base of the receding arm. Leave the upper mouth in shadow.
    float apron=smoothstep(.092,.155,r)*(1.-smoothstep(.153,.257,r));
    float flock=smoothstep(.44,.86,.39*furrow+.32*tear+.29*h.g);
    float crumble=smoothstep(.62,.94,fall)*(1.-smoothstep(.31,.71,axis.y));
    float fragments=apron*crumble*(.18+.81*flock);
    // Compressed white flakes wrap around the copper wall on the far bank.
    float curlEdge=smoothstep(.35,.82,fall)*(1.-smoothstep(.078,.129,abs(r-.131)));
    float ridge=exp(-abs(r-.121-.043*(shape-.49)-.026*(h.r-.53))*58.);
    float ice=curlEdge*ridge*smoothstep(.24,.81,tear+.42*(s.g-.61));
    col+=vec3(.56,.55,.49)*ice;
    // A rolled shoulder joins the narrow churning edge to the smoother
    // sliding plane below it. Preserve small shaded cavities within the foam.
    float delta=r-.158-.111*(shape-.51)-.052*(furrow-.55)-.064*(h.r-.5);
    float lip=exp(-abs(delta)*31.)*smoothstep(.27,.79,fall)*(1.-smoothstep(.19,.52,axis.y));
    float shade=smoothstep(.37,.74,.48*h.r+.29*groove.r+.23*s.g);
    col=mix(col,vec3(.054,.069,.068)+vec3(.93,.854,.76)*shade*shade,lip*.84);
    a=max(a,lip*(.56+.39*shade));
    a=max(a,.83*ice);
    col=mix(col,vec3(.074,.095,.098)+.76*salt*ash,fragments);
    a=max(a,fragments);
    // A partially transparent, ragged crust along the receding side.
    float ledge=exp(-abs(r-.129-.034*(shape-.5)-.013*(h.g-.67))*82.);
    float crust=ledge*smoothstep(-.12,.4,axis.y)*smoothstep(-.8,.21,axis.x);
    // Broken fragments in front of the hot, far edge cast brief
    // dark lines on the leading face. Their tips scatter the light.
    float chips=smoothstep(.342,.66,.47*flock+.23*s.g+.3*h.g);
    float curlBack=exp(-abs(r-.122+.046*(shape-.46)+.012*(h.g-.59))*74.);
    float crustEdge=smoothstep(.19,.67,axis.x)*smoothstep(-.13,.32,axis.y)*curlBack;
    col=mix(col,vec3(.046,.062,.059)+vec3(.93,.84,.72)*chips*chips,crustEdge);
    a=max(a,crustEdge*(.46+.45*tear));
    col=mix(col,vec3(.071,.086,.089)+.54*salt*furrow,crust);
    a=max(a,crust*(.43+.49*tear));
    // Serrated hollows between the rough crest and the flatter, fast
    // underside cut across the strands without severing the arm.
    float front=smoothstep(.12,.26,r)*smoothstep(.02,.51,-axis.y)*(1.-smoothstep(.28,.39,r));
    float silt=smoothstep(.31,.66,groove.g+.29*(h.g-.68)+.14*(s.g-.66));
    float flaked=smoothstep(.42,.84,.58*furrow+.42*tear+.25*(n.r-.5));
    col=mix(col,vec3(.032,.045,.045),front*(1.-silt)*(.23+.54*east));
    col+=vec3(.22,.21,.18)*front*flaked*flaked*fold*(1.-trench);
    float slide=smoothstep(.15,.24,r)*(1.-smoothstep(.243,.36,r))*smoothstep(.45,.88,-axis.y);
    float pits=1.-smoothstep(.17,.43,groove.g+.22*(h.g-.65));
    col=mix(col,vec3(.672,.64,.581)*(.61+.45*ash-.42*pits),.51*slide);
    // A narrow cool valley separates the climbing material from the
    // overhanging lip. Only the crests of the folds catch light there.
    float channel=smoothstep(.159,.345,r+.033*(.58-furrow))
      *(1.-smoothstep(.331,.51,r))*smoothstep(.07,.57,-fall);
    float glints=smoothstep(.72,.95,.48*furrow+.22*groove.g+.19*tear+.11*s.r);
    col=mix(col, vec3(.027,.041,.041)+vec3(.059,.061,.055)*glints*glints,.75*channel);
    a=max(a,channel*.79);
    a=min(1.,a);
    gl_FragColor=vec4(col*mix(vec3(.17,.24,.36),vec3(1.),day),a);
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
