import { BoxGeometry, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial } from 'three';
import type { VolumeUniforms } from './siderealDensity';
import { coastRandom } from '../../terrain';

const uplift = /* glsl */ `
  attribute vec4 seed;
  varying vec3 localPoint;
  varying vec3 sightLine;
  varying vec4 detail;

  void main() {
    // Side walls, low spindrift and the breaking front share one draw.
    bool breaker=seed.w>=2.;
    bool nearField=seed.w>=1. && !breaker;
    float size=fract(seed.w);
    float side=sign(seed.x);
    float age=fract(clockTime*(nearField?.31+.14*size:.037+.033*size)+seed.z);
    if(breaker) age=fract(clockTime*(.092+.057*size)+seed.z);
    float rise=side<0.||nearField||breaker ? age : 1.-age;
    float life=smoothstep(.0,.24,age)*(1.-smoothstep(.70,1.,age));
    vec2 root=seed.xy+vec2(side*24.*sin(2.8*rise),-rise*92.);
    if(nearField) root=seed.xy+age*vec2(9.,-36.);
    if(breaker) root=seed.xy+vec2(21.,-87.)*age;
    float crest=surface(root);
    float swath=smoothstep(.15,.87,noise2(root*.008+vec2(.9,.10*clockTime)));
    float height=(16.+size*74.)*rise*(.42+1.21*swath);
    vec3 extent=vec3(1.,1.12+rise*.84,1.13)*(14.+27.*size)*(.59+.41*life)*(.48+.49*swath);
    vec3 centre=vec3(root.x,crest*.82+height-6.,root.y);
    float light=side<0.?1.:.36;
    if(breaker){
      extent=vec3(1.1,.8+rise*.53,1.)*(6.+size*16.)*(.53+.47*life);
      centre.y=crest-extent.y*.85+rise*(11.+19.*swath+size*10.);
      life*=.33+.58*swath;
      light=1.-.64*smoothstep(80.,167.,root.x);
    }
    if(nearField){
      extent=vec3(4.+size*3.,1.25+size*1.7,5.+size*9.)*(.39+.61*life);
      centre.y=min(-5.1-extent.y,crest-1.+life*(1.5+size*2.1));
      light=1.;
    }
    localPoint=position;
    detail=vec4(seed.z*38.,rise,life,light);
    vec3 p=centre+extent*position;
    sightLine=(p-cameraPosition)/extent;
    gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const vapour = /* glsl */ `
  uniform highp sampler3D densityVolume;
  uniform float day, quality;
  varying vec3 localPoint;
  varying vec3 sightLine;
  varying vec4 detail;
  void main(){
    vec3 ray=normalize(sightLine);
    vec3 mid=localPoint-ray*dot(ray,localPoint);
    float chord=1.-dot(mid,mid);
    if(chord<=0.) discard;
    float halfSpan=sqrt(chord);
    vec3 colour=vec3(0.);
    float tr=1.;
    float jitter=.5+.6*(hash(floor(gl_FragCoord.xy))-.5);
    float steps=mix(7.,11.,quality);
    for(float i=0.;i<steps;i+=1.){
      vec3 p=mid+ray*(2.*(i+jitter)/steps-1.)*halfSpan;
      float radius=dot(p,p);
      if(radius>.91) continue;
      vec3 at=p*.223+vec3(detail.x,-.48*detail.y,.22*detail.x);
      vec2 n=texture(densityVolume,at).rg;
      if(n.r+.1<.26+.61*radius) continue;
      vec2 fine=texture(densityVolume,at*4.2).rg;
      float m=n.r+.22*(n.g-.7)+.13*(fine.g-.68);
      float v=m-.26-.61*radius;
      v+=.38*(fine.x-.5);
      if(v<=0.)continue;
      float sun=texture(densityVolume,at+vec3(.02,.045,.01)).r;
      float light=clamp(.32+.63*p.y+2.5*(m-sun)+.81*(fine.r-.5),0.,1.);
      vec3 tint=mix(vec3(.039,.065,.068),vec3(1.23,1.09,.88),light*light);
      tint*=detail.w;
      float absorb=min(1.,v*(34./steps)*halfSpan);
      colour+=tr*tint*absorb;
      tr*=1.-absorb;
      if(tr<.022) break;
    }
    float alpha=1.-tr;
    gl_FragColor=vec4(colour/max(.0001,alpha)*mix(vec3(.15,.22,.35),vec3(1.),day),alpha*detail.z*smoothstep(-.57,.21,mid.y)*.95);
    #include <colorspace_fragment>
  }
`;

export function buildUplift(shared: string, uniforms: VolumeUniforms) {
  const random = coastRandom(263);
  const geometry = new InstancedBufferGeometry();
  const box = new BoxGeometry(2, 2, 2);
  geometry.setIndex(box.index);
  geometry.setAttribute('position', box.getAttribute('position'));
  // Keep the lateral plumes beyond the full debug envelope (|x| <= 140).
  // Even before the outward drift, 174 + 36s - (14 + 27s) >= 160.
  const seeds: number[] = [];
  for (let i = 0; i < 284; i++) {
    const size = random();
    const side = i % 2 === 0 ? 1 : -1;
    const x = side * (174 + 36 * size + random() * 195);
    seeds.push(x, -515 + 575 * (i / 284), random(), size);
  }
  for (let i = 0; i < 138; i++) {
    seeds.push((random() - 0.5) * 218, -210 + i * 1.22, random(), 1 + random());
  }
  for (let i = 0; i < 84; i++) {
    seeds.push((random() - 0.5) * 570, -326 - random() * 81, random(), 2 + random());
  }
  geometry.instanceCount = seeds.length / 4;
  geometry.setAttribute('seed', new InstancedBufferAttribute(new Float32Array(seeds), 4));
  const clouds = new Mesh(geometry, new ShaderMaterial({
    vertexShader: shared + uplift,
    fragmentShader: shared + vapour,
    uniforms,
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  }));
  clouds.frustumCulled = false;
  clouds.name = 'Overturning crests';
  return clouds;
}
