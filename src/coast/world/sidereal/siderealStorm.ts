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

export const stormFragment = /* glsl */ `
  varying vec3 direction;
  uniform highp sampler3D densityVolume;
  uniform float day, quality;

  vec3 sphereHit(vec3 eye, vec3 ray, float radius) {
    float along=dot(eye,ray);
    vec3 offset=eye-ray*along;
    return (offset+ray*sqrt(radius*radius-dot(offset,offset)))/radius;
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
    float west=-d.x-.34*max(0.,d.y-.43)+.072*(1.-smoothstep(.18,.41,d.y));
    float bank=1.-smoothstep(.085,.24,d.y);
    float wall=smoothstep(.276,.483,west);
    float twist=axis.x*sin(2.52*log(.42+r))+axis.y*cos(2.52*log(.42+r));
    float curl=smoothstep(.394,.746,abs(d.x)+.10*d.z+.084*twist);
    float vault=smoothstep(.54,.93,d.y-.25*d.x+.14*d.z);
    float cover=max(max(wall,bank),max(curl,vault));
    cover*=1.-.58*smoothstep(-.39,.06,d.x)*(1.-smoothstep(.21,.56,d.x))*smoothstep(.14,.44,d.y)*(1.-smoothstep(.62,.87,d.y));
    float mask=smoothstep(.19,.48,r)*smoothstep(-.96,-.65,-d.z);
    float threshold=.979-.567*cover+.18*pow(abs(2.*depth-1.),3.)+.74*(1.-mask);
    threshold-=.085*smoothstep(.3,.54,r)*(1.-smoothstep(.47,.63,r))*smoothstep(.1,.32,west);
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
    bg=mix(vec3(.018,.023,.021),bg,smoothstep(.06,.235,r));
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
    vec2 path=spin(1.73*trace.z)*trace.xy;
    float rope=billows(path*vec2(2.2,3.4)+vec2(12.,-9.)*trace.z);
    float thread=billows(path*15.+vec2(95.,23.)*trace.z+rope*3.2);
    float pull=smoothstep(.18,.44,radius)*(1.-smoothstep(.55,1.45,radius))*(1.-smoothstep(.21,.57,dir.y+dir.x*.78));
    float fold=smoothstep(.285,.785,.62*rope+.38*thread);
    vec3 dust=d*862.;
    bg+=.32*smoothstep(.937,1.,hash(floor(dust.xy)+floor(dust.z)*.368))*(1.-smoothstep(.0,.49,length(fract(dust)-.5)))*smoothstep(.127,.33,r);
    vec3 cell=d*403.;
    bg+=.73*smoothstep(.986,1.,hash(floor(cell.xy)+floor(cell.z)*.17))*(1.-smoothstep(.06,.43,length(fract(cell)-.5)))*smoothstep(.16,.35,r);
    bg+=vec3(.096,.097,.095)*pull*fold*fold;
    vec3 lit=vec3(0.);
    float transmission=1.;
    float count=mix(16.,32.,quality);
    float envelope=min(min(nearPoint.threshold,farPoint.threshold),middle.threshold-.115);
    float weight=1.-smoothstep(.797,.9,envelope);
    count*=step(.00001,weight);
    float flank=smoothstep(-.45,.46,-d.x+.1*d.y);
    float scatter=.19+.77*flank;
    vec2 drift=vec2(rope-.5,thread-.5);
    float shear=pull*smoothstep(.00,.46,dir.y)*(1.-smoothstep(.43,.68,radius));
    float jitter=.5+.61*(hash(floor(gl_FragCoord.xy))-.5);
    for(float i=0.;i<count;i+=1.){
      float h=(i+jitter)/count;
      vec3 w=vec3(max(1.-2.*h,0.),1.-abs(2.*h-1.),max(2.*h-1.,0.));
      vec3 p=nearPoint.a*w.x+middle.a*w.y+farPoint.a*w.z;
      vec3 q=nearPoint.b*w.x+middle.b*w.y+farPoint.b*w.z;
      float threshold=dot(vec3(nearPoint.threshold,middle.threshold,farPoint.threshold),w)-.115*sin(h*3.14159);
      p.xy+=drift*shear*.045;
      q.xy+=drift*shear*.045;
      vec2 raw=(texture(densityVolume,p).rg-.5)*weights.x+(texture(densityVolume,q).rg-.5)*weights.y;
      float mass=raw.x+.5-threshold;
      if(mass<-.12)continue;
      vec2 ripple=(texture(densityVolume,p*3.63).rg-.5)*weights.x+(texture(densityVolume,q*3.63).rg-.5)*weights.y;
      float seams=.36*(raw.y-.18)+.27*(ripple.y-.18)+.39*ripple.x;
      mass+=seams;
      if(mass>-.04){
        float grain=dot(vec2(texture(densityVolume,p*13.).r,texture(densityVolume,q*13.).r)-.5,weights);
        mass+=.34*grain;
        if(mass<=0.)continue;
        vec3 delta=vec3(.019,.039,.016);
        vec2 shadow=(texture(densityVolume,p+delta).rg-.5)*weights.x+(texture(densityVolume,q+delta).rg-.5)*weights.y;
        float slope=raw.x-shadow.x+.17*(raw.y-shadow.y);
        float occlusion=smoothstep(.035,.31,shadow.x+.49-threshold);
        float light=clamp(.192+2.59*slope+.615*h+.56*ripple.x+.83*grain-.31*occlusion,0.,1.);
        float rim=exp(-mass*13.)*smoothstep(.135,.48,h)*(1.-occlusion);
        vec3 color=mix(vec3(.017,.036,.042),vec3(1.31,1.15,.967),light*light);
        color=(color+rim*vec3(.62,.54,.45)+.079*h)*scatter;
        float alpha=1.-exp(-mass*157./count);
        lit+=color*alpha*transmission;
        transmission*=1.-alpha;
        if(transmission<.012) break;
      }
    }
    vec3 sky=mix(bg,lit+bg*transmission,weight);
    sky+=vec3(.187,.173,.146)*pull*fold*thread;
    sky=mix(vec3(.20,.207,.194),sky,smoothstep(-.04,.024,d.y));
    gl_FragColor=vec4(sky*mix(vec3(.15,.22,.35),vec3(1.),day),1.);
    #include <colorspace_fragment>
  }
`;
