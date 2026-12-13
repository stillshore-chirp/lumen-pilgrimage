import { BoxGeometry, InstancedBufferAttribute, InstancedBufferGeometry, Mesh, ShaderMaterial } from 'three';
import type { VolumeUniforms } from './siderealDensity';
import { coastRandom } from '../../terrain';

const uplift = /* glsl */ `
  attribute vec4 seed;
  varying vec3 localPoint;
  varying vec3 sightLine;
  varying vec4 detail;

  void main() {
    // Side walls, tall columns and the breaking front share one draw.
    bool breaker=seed.w>=1. && seed.w<2.;
    float size=fract(seed.w);
    float side=sign(seed.x);
    bool tower=seed.w>=2.;
    float rate=tower?.023+.008*size:.037+.033*size;
    if(breaker) rate=.092+.057*size;
    float age=fract(clockTime*rate+seed.z);
    float rise=side<0.||breaker||tower ? age : 1.-age;
    float life=smoothstep(.0,.24,age)*(1.-smoothstep(.70,1.,age));
    vec2 root=seed.xy+vec2(side*24.*sin(2.8*rise),-rise*92.);
    if(breaker) root=seed.xy+vec2(21.,-87.)*age;
    float west=1.-smoothstep(-303.,-121.,seed.x);
    if(tower) root=seed.xy+age*vec2(side*(23.+57.*west),-46.);
    float crest=surface(root);
    float swath=smoothstep(.15,.87,noise2(root*.008+vec2(.9,.10*clockTime)));
    vec3 centre=vec3(root.x,crest,root.y);
    vec3 extent;
    float light;
    if(tower){
      // Tall rolling columns grow out of the crest behind the flight boundary.
      float reach=18.+318.*west+42.*smoothstep(90.,250.,seed.x);
      life=smoothstep(0.,.19,age)*(1.-smoothstep(.78,1.,age));
      centre.y=crest*.34+age*reach-19.;
      extent=vec3(1.,1.22,1.)*(11.+40.*size)*(1.+.35*west)*(.53+.47*life);
      light=1.-.54*smoothstep(36.,212.,seed.x);
    }else if(breaker){
      extent=vec3(1.1,.8+rise*.53,1.)*(6.+size*16.)*(.53+.47*life);
      centre.y=crest-extent.y*.85+rise*(11.+19.*swath+size*10.);
      life*=.33+.58*swath;
      light=1.-.64*smoothstep(80.,167.,root.x);
    }else{
      extent=vec3(1.,1.12+rise*.84,1.13)*(14.+27.*size)*(.59+.41*life)*(.48+.49*swath);
      centre.y=crest*.82+(16.+size*74.)*rise*(.42+1.21*swath)-6.;
      light=side<0.?1.:.36;
      life*=.24;
    }
    // The density cutoff below is radius squared = .91. Clip only the
    // empty part of the proxy, and suppress fully dissipated instances.
    localPoint=position*.955;
    detail=vec4(seed.z*38.,rise,life,light);
    vec3 p=centre+extent*localPoint;
    sightLine=(p-cameraPosition)/extent;
    gl_Position=life<.01?vec4(2.,2.,2.,1.):projectionMatrix*viewMatrix*vec4(p,1.);
  }
`;

const vapour = /* glsl */ `
  uniform mat4 projectionMatrix;
  uniform highp sampler3D densityVolume;
  uniform float day, quality;
  varying vec3 localPoint;
  varying vec3 sightLine;
  varying vec4 detail;
  void main(){
    vec3 ray=normalize(sightLine);
    vec3 mid=localPoint-ray*dot(ray,localPoint);
    // Determine the footprint before the divergent march. Adjacent pixels
    // can stop on different lobes, smearing the outline with implicit LOD.
    float lod=log2(max(length(fwidth(mid))*14.,.001));
    float chord=1.-dot(mid,mid);
    if(chord<=0.) discard;
    float halfSpan=sqrt(chord);
    vec3 colour=vec3(0.);
    float tr=1.;
    float depth=0.;
    float jitter=.5+.32*(hash(floor(gl_FragCoord.xy))-.5);
    float steps=mix(9.,15.,quality);
    for(float i=0.;i<steps;i+=1.){
      vec3 p=mid+ray*(2.*(i+jitter)/steps-1.)*halfSpan;
      float radius=dot(p,p);
      if(radius>.91) continue;
      vec3 at=p*.223+vec3(detail.x,-.48*detail.y,.22*detail.x);
      vec2 n=textureLod(densityVolume,at,max(0.,lod)).rg;
      if(n.r+.1<.26+.61*radius) continue;
      vec2 fine=textureLod(densityVolume,at*4.2,max(0.,lod+1.38)).rg;
      vec2 grain=textureLod(densityVolume,at*13.6,max(0.,lod+2.83)).rg;
      float m=.42*n.r+.41*(n.g-.69)+.21*(fine.g-.68);
      float v=m+.20-.69*radius+.32*(fine.r-.46)+.15*(grain.g-.65)+.18*(grain.r-.55);
      if(v<=0.)continue;
      vec3 sunDir=vec3(.69,.51,-.51);
      vec2 sun=textureLod(densityVolume,at+sunDir*.04,max(0.,lod)).rg;
      vec2 micro=textureLod(densityVolume,at*4.2+sunDir*.067,max(0.,lod+1.38)).rg;
      float slope=dot(sunDir,p)+dot(n-sun,vec2(1.14,.87))+dot(fine-micro,vec2(.48,.45));
      float light=clamp(.312+.869*slope+.37*(grain.r-.47),0.,1.);
      float scatter=exp(-5.3*v)*smoothstep(.1,.71,slope);
      vec3 tint=mix(vec3(.193,.189,.166),vec3(.788,.715,.607),light*light);
      tint+=vec3(.528,.471,.406)*scatter;
      tint*=detail.w;
      float absorb=min(1.,v*(126./steps)*halfSpan);
      colour+=tr*tint*absorb;
      depth+=tr*absorb*dot(p-localPoint,ray);
      tr*=1.-absorb;
      if(tr<.022) break;
    }
    float alpha=1.-tr;
    // Compare the weighted plume depth against the opaque crest rather than
    // the proxy box. The latter cuts rectangular holes where a crest intersects it.
    if(alpha<=.001)discard;
    float ratio=1.+depth/(alpha*length(sightLine));
    // Preserve the x/y terms of an oblique reflection projection.
    gl_FragDepth=gl_FragCoord.z+.5*projectionMatrix[3].z*gl_FragCoord.w*(1./ratio-1.);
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
  for (let i = 0; i < 166; i++) {
    const size = random();
    const side = i % 2 === 0 ? 1 : -1;
    const x = side * (174 + 36 * size + random() * 195);
    seeds.push(x, -515 + 575 * (i / 166), random(), size);
  }
  // A separate sequence keeps the western skyline independent of side density.
  const front = coastRandom(3940710871);
  for (let i = 0; i < 84; i++) {
    seeds.push((front() - 0.5) * 570, -326 - front() * 81, front(), 1 + front());
  }
  for (let i = 0; i < 130; i++) {
    const x = i < 84 ? -179 - front() * 128 : -186 + front() * 531;
    seeds.push(x, -396 - front() * 141, front(), 2 + front());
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
