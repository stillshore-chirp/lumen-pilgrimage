// Common dimensionless radius and direction in the inclined orbital plane.
// Both the solid ribbons and the volume use these same streamline invariants.
export const trajectories = /* glsl */ `
  const float speed=.0115;
  const float pitch=3.3;
  vec3 label(vec2 axis, float r) {
    float origin=r+speed*clockTime;
    return vec3(spin(-pitch*log(r/.42))*axis,origin);
  }
`;

// The hot rear wall lies behind the tipped, optically thick sheet. Project
// a world-space hit rather than centring the glow on the view direction.
const throat = /* glsl */ `
  vec3 ember(vec3 sky, vec3 eye, vec3 d){
    vec3 front=vec3(0.,.30746,-.95156);
    float facing=dot(front,d);
    if(facing<.89)return sky;
    vec3 hit=eye+d*((1800.-dot(front,eye))/facing);
    vec2 q=vec2(hit.x,dot(hit,vec3(0.,.95156,.30746)))/1800.+vec2(.0445,.017);
    vec2 uv=vec2(dot(q,vec2(.73,-.684)),1.57*dot(q,vec2(.684,.73)));
    // Open the back of the throat across its shorter axis. The near
    // sheet retains its own tilt and cuts across the lower part.
    uv*=vec2(.969,.911);
    float r=length(uv);
    if(r>.28)return sky;
    vec2 axis=uv/max(.001,r);
    float t=clockTime;
    vec2 v=spin(-2.4*log(.053+r)+.106*t)*uv;
    vec3 p=vec3(v*4.7,r*2.+.042*t);
    vec2 a=texture(densityVolume,p).rg;
    vec2 b=texture(densityVolume,p*3.74+.23*a.r).rg;
    vec2 c=texture(densityVolume,p*12.6+.26*a.r+.19*b.r,-1.45).rg;
    vec2 e=texture(densityVolume,p*38.1+.28*b.r+.37*c.r,-2.25).rg;
    float knot=.41*a.r+.29*b.r+.18*c.r+.12*e.r;
    float fire=smoothstep(.32,.8,knot+.18*(b.g-c.g)+.14*(e.g-.68));
    // A deep umbra under the raised rim. Compressed threads appear
    // near the inner turn and fade as they pass behind the crest.
    float u=length((uv+vec2(.001,.026))*vec2(1.,.866));
    u+=.024*(knot-.5)+.011*(b.g-.62);
    float facingWall=smoothstep(.017,.096,u);
    // A short sunward caustic at the bend. On the receding wall the
    // same material is seen through a longer column of cooler dust.
    float bend=1.-smoothstep(-.83,-.21,axis.x+.23*(a.r-.5));
    float crest=exp(-pow(abs(u-.091+.006*bend)*36.,2.));
    float sparks=pow(fire,3.)*smoothstep(.022,.08,u);
    vec3 ember=vec3(.072,.088,.088)+vec3(.317,.143,.055)*facingWall*(.46+.5*fire);
    float heat=.36*fire+.34*crest+.19*sparks;
    ember+=vec3(.77,.45,.227)*(heat+.094*bend)*smoothstep(.019,.074,u);
    ember+=vec3(.92,.78,.544)*crest*crest*bend*(.322+.284*fire);
    float veins=smoothstep(.36,.83,c.r+.45*(b.g-.65)+.23*(e.r-.52));
    ember+=vec3(.168,.064,.018)*veins*veins*smoothstep(.024,.082,u);
    float umbra=1.-smoothstep(.026,.082,u);
    float tongues=smoothstep(.41,.82,.54*b.r+.23*c.r+.23*e.g+.16*(a.g-.63));
    vec3 shade=vec3(.022,.04,.045)+vec3(.115,.061,.035)*knot;
    ember=mix(ember,shade,umbra*(.77-.41*tongues));
    float caustic=exp(-abs(u-.062-.018*(a.g-.59)-.012*(c.r-.5))*107.);
    ember+=vec3(.83,.356,.099)*caustic*(.16+1.28*tongues*tongues)*(.42+.42*axis.y);
    float glowing=pow(smoothstep(.54,.88,.21*b.r+.4*c.g+.39*e.r),3.);
    ember+=vec3(.57,.26,.11)*glowing*smoothstep(.018,.054,u);
    // Bands of cooler dust cross the hotter streaks instead of
    // blending the entire crest towards the same pale yellow.
    float density=smoothstep(.31,.87,.37*b.g+.35*c.g+.28*e.r+.28*(b.r-.49));
    float soot=smoothstep(.061,.093,r)*density;
    ember*=1.-.43*soot;
    float ash=smoothstep(.074,.115,r+.051*(.52-knot)+.026*(.62-c.g));
    ember*=1.-.79*ash*(1.-.52*fire);
    // The flow winds past a softer hot wall. The brightest lines
    // follow the crease, rather than encircling a uniformly black disk.
    float wall=smoothstep(.0,.86,axis.y)*smoothstep(.016,.063,u);
    float streak=abs(u-.068-.014*(a.g-.59)-.009*(c.r-.49));
    float glimmer=exp(-streak*139.)*smoothstep(.36,.81,.5*e.g+.28*c.g+.22*b.r);
    float veil=smoothstep(.65,.98,axis.y)*(1.-.47*veins);
    // When the flow turns downward a narrow reflection runs along its foot.
    ember+=vec3(.577,.42,.21)*smoothstep(.52,.91,axis.x)*crest*(.53+.69*veins);
    ember*=1.-.38*veil;
    ember+=vec3(.048,.037,.025)*wall;
    ember+=vec3(.59,.32,.17)*wall*(glimmer+.26*tongues*veins);
    ember*=vec3(1.,.959,1.024);
    ember*=1.-.33*umbra;
    ember+=vec3(.062,.049,.024)*umbra*(.51+.76*fire);
    float turn=smoothstep(.53,.83,axis.x)*(1.-smoothstep(.11,.57,axis.y));
    ember+=vec3(.697,.427,.143)*turn*crest*crest*(.52+.48*tongues);
    // Long, narrow filaments glint inside the shadow of the upper fold.
    float sparksInside=smoothstep(.514,.823,.42*e.g+.35*c.r+.23*b.r);
    ember+=vec3(.73,.371,.122)*sparksInside*sparksInside
      *exp(-77.*abs(u-.043+.016*(a.r-.54)))*smoothstep(.06,.57,axis.y);
    float lip=r+.058*(.49-knot)+.013*(.61-c.g)+.012*(.55-e.r);
    return mix(sky,ember,1.-smoothstep(.066,.121,lip));
  }
`;

export const stormFragment = /* glsl */ `
  varying vec3 direction;
  uniform highp sampler3D densityVolume;
  uniform float day, quality;

  vec3 sphereHit(vec3 eye, vec3 ray, float radius) {
    float along=dot(eye,ray);
    vec3 offset=eye-ray*along;
    return (offset+ray*sqrt(radius*radius-dot(offset,offset)))/radius;
  }

  ${throat}

  // The translucent infall sheet lies in front of this luminous wake.
  // Sample it behind both the sheet and the incandescent rear wall.
  vec3 easternFlow(vec3 dir) {
    float facing=dot(dir,vec3(0.,.30746,-.95156));
    vec2 east=vec2(dir.x,.95156*dir.y+.30746*dir.z)+vec2(.0445,.006)*facing;
    float x=east.x;
    float y=east.y+x*(.95-2.01*x);
    vec3 path=vec3(1.8, -.57, 0.)*(x+speed*clockTime)+vec3(2.7*y,6.4*y,.035*clockTime);
    // Compute derivatives before culling. The far sky and the western
    // plume do not need the extra volume samples.
    float lod=log2(max(.001,96.*max(length(dFdx(path)),length(dFdy(path)))));
    float trail=smoothstep(.03,.143,x)*(1.-smoothstep(.30,.539,x))*smoothstep(.68,.9,facing);
    trail*=1.-smoothstep(.118,.236,abs(y));
    if (trail<=.0001) return vec3(0.);
    vec2 fold=textureLod(densityVolume,path,lod).rg;
    vec3 whorl=path+vec3(.085,.158,-.18)*(fold.r-.5);
    vec2 edge=textureLod(densityVolume,whorl*vec3(3.37,3.93,1.3)+vec3(0.,.19,.12)*fold.g,lod+1.6).rg;
    vec3 spray=whorl+vec3(-.052,.089,.094)*(edge.r-.48);
    vec2 knots=textureLod(densityVolume,spray*vec3(10.76,10.9,1.84)+edge.g*.34,lod+2.5).rg;
    vec2 wisps=textureLod(densityVolume,spray*vec3(27.,33.,3.)+knots.r*.43,lod+3.3).rg;
    float grain=dot(vec4(fold.r,edge.r,knots.r,wisps.r),vec4(.21,.262,.26,.268));
    float slope=y+.11*(.5-grain)+.047*(.69-edge.g)+.034*(.66-fold.g);
    slope+=.026*(.5-fold.r)+.014*(.66-wisps.g);
    // Condensations in the advected volume pinch off the outer arm.
    // Keep a thin strand through the gaps between the larger eddies.
    float body=smoothstep(.31,.72,fold.r+.44*(edge.g-.65)+.29*(edge.r-.51));
    float taper=smoothstep(.153,.238,x);
    // Keep the outer edge strictly beyond the .002 core at minimum density.
    float width=max(.003,mix(.118,.005+.043*body,taper)+.014*(edge.r-.5));
    float band=1.-smoothstep(.002,width,abs(slope));
    float flecks=smoothstep(.534,.82,.71*grain+.17*knots.g+.12*edge.g+.31*(wisps.r-.5));
    float broken=smoothstep(.29,.76,grain+.28*(knots.g-.61));
    float filaments=exp(-abs(slope-.067-.028*(fold.r-.5))*66.);
    float skim=filaments*(.012+.14*flecks)+.038*exp(-abs(y)*11.)*(.34+knots.g);
    float bright=band*(.115+.75*broken)+flecks*(.07+.59*band)*exp(-13.*abs(slope));
    bright*=1.-.35*smoothstep(.032,.095,y);
    // Finer, warm edged knots catch the light at the boundary of the wake.
    float fleck=smoothstep(.68,.915,.31*knots.g+.38*wisps.g+.31*edge.g);
    bright*=.67+.52*wisps.g;
    bright+=fleck*fleck*band*.62;
    // The inside edge separates into a dark trough and a curled,
    // sunward crest. Pull a thinner breadth of vapour out above it.
    float reach=smoothstep(.13,.246,x);
    float edgeY=y+.012+.055*(fold.r-.48)+.038*(edge.r-.5)+.024*(knots.r-.54)+.015*(wisps.g-.64);
    float curl=exp(-abs(edgeY+.008)*185.);
    float ledge=exp(-abs(edgeY+.026)*66.);
    float breakUp=smoothstep(.425,.78,.41*knots.r+.36*wisps.g+.23*edge.g);
    bright*=1.-reach*(.22+.68*ledge);
    bright+=reach*curl*(.038+2.32*breakUp*breakUp)*(.29+body);
    // Shade the underside of the curl with a second density sample
    // offset along the light. A backlit shelf can break away in pieces.
    float under=textureLod(densityVolume,whorl*vec3(3.37,3.93,1.3)
      +vec3(0.,.19,.12)*fold.g+vec3(.014,.056,-.021),lod+1.6).r;
    float relief=clamp(.86+2.4*(edge.r-under),.21,1.83);
    bright*=mix(1.,.143+.663*body,taper)*mix(1.,relief,smoothstep(.055,.187,x));
    float crestY=y+.007+.102*(fold.r-.54)+.071*(edge.r-.51)+.029*(knots.g-.67)+.024*(wisps.r-.57);
    float foam=1.-smoothstep(.0,.049,abs(crestY));
    bright+=foam*(.22+2.38*breakUp)*smoothstep(.39,.69,edge.r+.31*(knots.r-.55))
      *smoothstep(.085,.15,x)*(1.-smoothstep(.164,.302,x));
    float liftY=edgeY-.053-(x-.25)*max(.0,x-.25)*3.9;
    float lift=exp(-78.*abs(liftY-.021*(edge.r-.5)));
    skim+=lift*reach*(.006+.22*breakUp)*(.33+body);
    // At the bend a second crest picks up the light, separated
    // from the first by the darker underside of the sloping arm.
    float outer=y+.036+.27*(x-.31)+.033*(fold.r-.5)+.014*(knots.r-.5);
    float ridge=exp(-abs(outer+.016*(edge.r-.5))*105.);
    float roll=smoothstep(.21,.75,body+.48*(knots.g-.68)+.42*(wisps.g-.65));
    float surge=smoothstep(.282,.366,x)*(1.-smoothstep(.392,.447,x));
    bright+=surge*ridge*(.16+5.04*breakUp*breakUp)*(.26+.92*roll);
    bright+=surge*exp(-27.*abs(outer-.022))*(.027+.29*roll)*relief;
    float accent=exp(-61.*abs(slope+.014+.02*(fold.r-.69)));
    return trail*(vec3(.434,.413,.385)*bright+vec3(.52,.51,.484)*skim+
      vec3(.43,.325,.231)*accent*(.027+.21*flecks));
  }
  struct Shell {
    vec3 a;
    vec3 b;
    float threshold;
  };

  vec3 traceBack(vec2 axis,float r,float elapsed,float depth){
    float start=max(.045,r+speed*elapsed);
    vec2 origin=spin(pitch*log(start/max(.04,r)))*axis*start;
    return vec3(1.05*origin,depth*.57)+vec3(.428,.215,.357)*floor((clockTime-elapsed)/18.+.5);
  }
  vec3 orbit(vec3 d) {
    float f=.30746*d.y-.95156*d.z;
    vec2 q=vec2(d.x,.95156*d.y+.30746*d.z)+vec2(.0445,.006)*f;
    vec2 uv=vec2(dot(q,vec2(.73,-.684)),1.57*dot(q,vec2(.684,.73)));
    float len=max(length(uv),.0001);
    float a=atan(length(q),f);
    float stretch=mix(len/max(.0001,length(q)),1.27,smoothstep(.52,1.83,a));
    float r=a*stretch*(1.+.084*smoothstep(.0,.55,a));
    return vec3(uv/len,max(.001,r));
  }

  Shell parcelAt(vec3 d, float depth, vec2 age) {
    vec3 polar=orbit(d);
    vec2 axis=polar.xy;
    float r=polar.z;
    float west=-d.x-.11*max(0.,d.y-.43)+.072*(1.-smoothstep(.18,.41,d.y));
    float bank=1.-smoothstep(.085,.24,d.y);
    float wall=smoothstep(.268,.55,west);
    float twist=axis.x*sin(2.52*log(.42+r))+axis.y*cos(2.52*log(.42+r));
    float curl=smoothstep(.362,.724,abs(d.x)+.10*d.z+.084*twist);
    float vault=smoothstep(.54,.93,d.y-.25*d.x+.14*d.z);
    float cover=max(max(wall,bank),max(curl,vault));
    cover*=1.-.58*smoothstep(-.39,.06,d.x)*(1.-smoothstep(.21,.56,d.x))*smoothstep(.14,.44,d.y)*(1.-smoothstep(.62,.87,d.y));
    float mask=smoothstep(.19,.48,r)*smoothstep(-.96,-.65,-d.z);
    float threshold=.985-.557*cover+.18*pow(abs(2.*depth-1.),3.)+.74*(1.-mask);
    threshold-=.042*smoothstep(.3,.54,r)*(1.-smoothstep(.47,.63,r))*smoothstep(.1,.32,west);
    threshold+=.083*smoothstep(.02,.32,d.x)*(1.-smoothstep(.3,.68,d.x));
    return Shell(traceBack(axis,r,age.x,depth),traceBack(axis,r,age.y,depth),threshold);
  }

  void main(){
    vec3 d=normalize(direction);
    if (d.y<-.04) {
      gl_FragColor=vec4(vec3(.20,.207,.194)*mix(vec3(.15,.22,.35),vec3(1.),day),1.);
      #include <colorspace_fragment>
      return;
    }
    vec3 eye=cameraPosition-vec3(8.,1.65,0.);
    float high=1.-smoothstep(.15,.8,d.y);
    vec3 bg=mix(vec3(.018,.026,.027),vec3(.102,.138,.149),high);
    float f=.30746*d.y-.95156*d.z;
    vec2 off=vec2(d.x,.95156*d.y+.30746*d.z)+vec2(.0445,.006)*f;
    float r=length(off)/max(.01,f);
    bg*=.63;
    vec3 grain=d*3350.;
    float grainLight=hash(floor(grain.xy)+floor(grain.z)*.319);
    float stars=smoothstep(.967,1.,grainLight)*(.47+.53*high);
    bg+=vec3(.093,.062,.036)*stars*stars+.009*(grainLight-.5);
    // Two staggered origin times bound the shear. Reset a field only
    // where its contribution vanishes. Preserve variance between origins.
    float clock=mod(clockTime+18.,36.)-18.;
    vec2 age=vec2(clock,clock-sign(clock)*18.);
    float blend=smoothstep(0.,18.,abs(clock));
    vec2 weights=normalize(vec2(1.-blend,blend));
    // Interpolate the traced coordinates between three ray hits. Polar
    // projection and backtracking are independent of the sample count.
    Shell nearPoint=parcelAt(sphereHit(eye,d,410.),0.,age);
    Shell middle=parcelAt(sphereHit(eye,d,695.),.5,age);
    Shell farPoint=parcelAt(sphereHit(eye,d,980.),1.,age);
    vec3 dir=sphereHit(eye,d,810.);
    vec3 spiral=orbit(dir);
    float radius=spiral.z;
    vec3 trace=label(spiral.xy,radius);
    // Break long strands into curls on the flanks, retaining the radial
    // motion through the arch. The distortion is carried by the same flow.
    float outside=smoothstep(.62,1.35,radius);
    vec2 tear=texture(densityVolume,vec3(trace.xy*.52,trace.z*.97)).rg;
    vec2 path=spin(1.73*trace.z+(tear.r-.5)*(.077+.42*outside))*trace.xy;
    path+=outside*(tear.rg-vec2(.5,.68))*.38;
    float rope=billows(path*vec2(2.2,3.4)+vec2(12.,-9.)*trace.z);
    float thread=billows(path*15.+vec2(95.,23.)*trace.z+rope*3.2);
    float pull=smoothstep(.18,.44,radius)*(1.-smoothstep(.55,1.45,radius))*(1.-smoothstep(.21,.57,dir.y+dir.x*.78));
    float fold=smoothstep(.285,.785,.62*rope+.38*thread);
    vec3 dust=d*862.;
    bg+=.32*smoothstep(.937,1.,hash(floor(dust.xy)+floor(dust.z)*.368))*(1.-smoothstep(.0,.49,length(fract(dust)-.5)))*smoothstep(.127,.33,r);
    vec3 cell=d*403.;
    bg+=.73*smoothstep(.986,1.,hash(floor(cell.xy)+floor(cell.z)*.17))*(1.-smoothstep(.06,.43,length(fract(cell)-.5)))*smoothstep(.16,.35,r);
    bg+=vec3(.034,.034,.033)*pull*fold*fold;
    vec3 lit=vec3(0.);
    float transmission=1.;
    float count=mix(16.,32.,quality);
    float envelope=min(min(nearPoint.threshold,farPoint.threshold),middle.threshold-.115);
    float weight=1.-smoothstep(.797,.9,envelope);
    count*=step(.00001,weight);
    float flank=smoothstep(-.45,.46,-d.x+.1*d.y);
    float scatter=.19+.715*flank;
    vec2 drift=vec2(rope-.5,thread-.5);
    float shear=.071*pull*smoothstep(.00,.46,dir.y)*(1.-smoothstep(.43,.68,radius));
    float jitter=.5+.46*(hash(floor(gl_FragCoord.xy))-.5);
    float lod=log2(max(.001,64.*max(length(fwidth(middle.a)),length(fwidth(middle.b)))));
    for(float i=0.;i<count;i+=1.){
      float h=(i+jitter)/count;
      vec3 w=vec3(max(1.-2.*h,0.),1.-abs(2.*h-1.),max(2.*h-1.,0.));
      vec3 p=nearPoint.a*w.x+middle.a*w.y+farPoint.a*w.z;
      vec3 q=nearPoint.b*w.x+middle.b*w.y+farPoint.b*w.z;
      float threshold=dot(vec3(nearPoint.threshold,middle.threshold,farPoint.threshold),w)-.115*sin(h*3.14159);
      p.xy+=drift*shear*.045;
      q.xy+=drift*shear*.045;
      vec2 raw=(textureLod(densityVolume,p,max(0.,lod)).rg-.5)*weights.x+(textureLod(densityVolume,q,max(0.,lod)).rg-.5)*weights.y;
      float mass=raw.x+.5-threshold;
      if(mass<-.12)continue;
      vec2 ripple=(textureLod(densityVolume,p*3.63,max(0.,lod+1.32)).rg-.5)*weights.x+(textureLod(densityVolume,q*3.63,max(0.,lod+1.32)).rg-.5)*weights.y;
      float seams=.36*(raw.y-.18)+.27*(ripple.y-.18)+.39*ripple.x;
      mass+=seams;
      if(mass>-.04){
        float grain=dot(vec2(textureLod(densityVolume,p*13.,max(0.,lod+2.87)).r,textureLod(densityVolume,q*13.,max(0.,lod+2.87)).r)-.5,weights);
        mass+=.24*grain;
        if(mass<=0.)continue;
        vec3 delta=vec3(.019,.039,.016);
        vec2 shadow=(textureLod(densityVolume,p+delta,max(0.,lod)).rg-.5)*weights.x+(textureLod(densityVolume,q+delta,max(0.,lod)).rg-.5)*weights.y;
        float slope=raw.x-shadow.x+.17*(raw.y-shadow.y);
        float occlusion=smoothstep(.035,.31,shadow.x+.49-threshold);
        float light=clamp(.192+2.59*slope+.615*h+.56*ripple.x+.59*grain-.31*occlusion,0.,1.);
        float rim=exp(-mass*13.)*smoothstep(.135,.48,h)*(1.-occlusion);
        vec3 color=mix(vec3(.017,.036,.042),vec3(1.31,1.15,.967),light*light);
        color=(color+rim*vec3(.35,.31,.26)+.079*h)*scatter;
        float alpha=1.-exp(-mass*121./count);
        lit+=color*alpha*transmission;
        transmission*=1.-alpha;
        if(transmission<.012) break;
      }
    }
    vec3 sky=mix(bg,lit+bg*transmission,weight);
    sky+=vec3(.035,.033,.03)*pull*fold*thread;
    float foldLight=smoothstep(.09,.55,-dir.x+.16*dir.y);
    float bankLight=smoothstep(.28,.58,-dir.x+.16*dir.y);
    float driftMass=billows(path*7.9+vec2(14.,-72.)*trace.z+thread);
    float sweep=texture(densityVolume,vec3(path*1.2+rope*.29,trace.z*8.)).g;
    float seam=smoothstep(.52,.92,thread*.45+driftMass*.26+sweep*.29);
    vec3 ribbons=vec3(.26,.23,.18)*(.053*rope+.26*driftMass*driftMass+1.25*seam*seam)*foldLight;
    float filament=texture(densityVolume,vec3(path*2.7+.49*driftMass,trace.z*18.),-1.7).g;
    sky+=ribbons*(.16+1.1*bankLight+.56*fold)*smoothstep(.32,.73,radius)*(.31+1.2*filament*filament)*(1.-.69*outside);
    // Sparse fragments shear away above the western arm and across the starfield.
    float fracture=smoothstep(.56,.91,.26*rope+.36*filament+.38*sweep);
    float dustLane=smoothstep(.13,.54,radius)*(1.-smoothstep(.51,1.3,radius));
    float streak=exp(-abs(dir.y-.46-dir.x*.47+.045*(rope-.5))*26.);
    sky+=vec3(.19,.16,.119)*dustLane*fracture*fracture*(.096*foldLight+.34*streak);
    float eddy=texture(densityVolume,dir*3.4+rope*.19+trace.z*.055).r;
    vec2 cloud=texture(densityVolume,vec3(path*.47+eddy*.27,trace.z*3.1)).rg;
    float veil=smoothstep(.4,.82,.43*eddy+.36*cloud.x+.21*filament);
    float arch=smoothstep(.15,.68,dir.y)*smoothstep(.22,.71,-dir.x+.25*dir.y);
    sky+=vec3(.64,.56,.455)*arch*veil*veil*(.29+.65*cloud.g)*(1.-.38*outside);
    float westArc=smoothstep(.14,.39,-dir.x)*(1.-smoothstep(.36,.57,-dir.x))*
      smoothstep(.24,.78,dir.y);
    float cavity=smoothstep(.19,.405,-dir.x+.057*dir.y);
    // The inside of the rising plume is in shadow; light escapes through
    // gaps in the steep outer edge and illuminates the dust beside it.
    float flankEdge=-dir.x+.034*(rope-.5)+.061*(dir.y-.43)*(dir.y-.43);
    float riseBand=smoothstep(.226,.44,flankEdge)*(1.-smoothstep(.48,.73,flankEdge));
    sky*=1.-.79*cavity*(1.-outside)*(.48+.52*fold);
    float wallCloud=texture(densityVolume,vec3(trace.xy*.87+thread*.059,trace.z*4.7)).r;
    float rimDust=smoothstep(.25,.79,.47*wallCloud+.23*driftMass+.17*cloud.g+.13*filament);
    float plumeLight=smoothstep(.16,.39,dir.y)*(1.-smoothstep(.58,.82,dir.y));
    sky+=vec3(.473,.414,.33)*riseBand*plumeLight*(.082+.51*rimDust*rimDust);
    sky+=vec3(.291,.262,.221)*westArc*smoothstep(.42,.97,eddy*.27+cloud.r*.38+thread*.35);
    // The star field shows through a torn seam on the upper return.
    float eddyLight=smoothstep(.38,.83,cloud.r*.46+filament*.37+thread*.17);
    float swirl=texture(densityVolume,dir*1.64+vec3(.032,.024,.01)*clockTime).r;
    float foldTop=dir.y-.518-.526*dir.x+.059*(swirl-.5)+.041*(rope-.5);
    float cirrus=exp(-abs(foldTop)*34.)*smoothstep(.21,.51,dir.y)*
      (1.-smoothstep(.62,.84,dir.y))*(1.-smoothstep(.035,.21,abs(dir.x)));
    sky+=vec3(.23,.184,.134)*cirrus*(.06+.58*eddyLight)*smoothstep(.29,.63,swirl);
    float glints=pow(smoothstep(.72,.921,.42*filament+.29*sweep+.29*thread),3.);
    sky+=vec3(.51,.354,.218)*glints*dustLane*foldLight;
    // A few narrow stellar highlights show through the upper gap.
    // Their directions stay fixed on the sky as the veil crosses them.
    float gap=smoothstep(.008,.14,off.x)*(1.-smoothstep(.36,.57,off.x))*smoothstep(.8,.92,f);
    float pin=smoothstep(.96,.9998,hash(floor(cell.xy)+floor(cell.z)*.755));
    float star=max(0.,1.-length(fract(cell)-.5)*2.25);
    sky+=vec3(.86,.634,.428)*gap*pin*star*star*(.43+.57*transmission);
    vec2 point=off-vec2(.009,.137)*f;
    float spike=exp(-abs(point.x)*1790.-abs(point.y)*63.);
    sky+=vec3(.62,.505,.38)*spike*smoothstep(.89,.99,f)*(.38+.62*transmission);
    // A shadowed channel between the rising bank and the inner flow.
    // The channel bends with the column at 810 m and opens above the turn.
    float forward=dot(dir,vec3(0.,.30746,-.95156));
    float rise=dot(dir,vec3(0.,.95156,.30746));
    float pocket=-dir.x-.337*forward+.49*rise*rise+.064*(rope-.48)+.031*(thread-.51);
    float hollow=(1.-smoothstep(.022,.168,abs(pocket)))*smoothstep(.69,.94,forward)
      *smoothstep(-.157,.13,rise);
    // Strands climbing through the shadow remain visible against the
    // dark floor of the channel. The same advected ridges catch light.
    float ridge=smoothstep(.407,.789,.31*rope+.39*thread+.30*driftMass+.35*(sweep-.64));
    vec3 trough=vec3(.014,.025,.025)+vec3(.267,.249,.225)*ridge*ridge;
    sky=mix(sky,trough,.81*hollow);
    sky+=easternFlow(sphereHit(eye,d,2210.));
    sky=ember(sky,eye,d);
    sky=mix(vec3(.20,.207,.194),sky,smoothstep(-.04,.024,d.y));
    gl_FragColor=vec4(sky*mix(vec3(.15,.22,.35),vec3(1.),day),1.);
    #include <colorspace_fragment>
  }
`;
