import {
  AdditiveBlending,
  BackSide,
  BufferGeometry,
  Float32BufferAttribute,
  Matrix4,
  Mesh,
  PerspectiveCamera,
  PlaneGeometry,
  ShaderMaterial,
  SphereGeometry,
  type Texture,
} from 'three';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import type { Fabric } from './fabric';
import { atmosphere } from './pigments';

export function addSky(city: Fabric) {
  const sky = new Mesh(
    new SphereGeometry(1160, 40, 22),
    new ShaderMaterial({
      uniforms: city.paint.uniforms,
      side: BackSide,
      depthWrite: false,
      vertexShader: `varying vec3 ray;
 void main(){ray=position;gl_Position=projectionMatrix*viewMatrix*vec4(cameraPosition+ray,1.);}`,
      fragmentShader:
        atmosphere +
        `
 varying vec3 ray;
 void main(){
 vec3 dir=normalize(ray);
 float up=clamp(dir.y,0.,1.);
 vec2 p=dir.xz/(up+.15);
 float cloud=clouds(p*1.4+time*.0016)*.67+clouds(p*6.+time*.003)*.33;
 vec3 sky=mix(air(up),mix(vec3(.032,.052,.10),vec3(.29,.51,.68),day),smoothstep(.11,1.,up));
 sky+=mix(.05,.36,day)*(cloud-.44);
 float sun=max(dot(dir,normalize(vec3(-.32,.78,.55))),0.);
 sky+=pow(sun,18.)*.34*vec3(1.,.83,.59);
 sky+=vec3(.34,.4,.48)*(1.-day)*smoothstep(.994,1.,noise2(dir.xy*893.+dir.z*742.));
 gl_FragColor=vec4(lightGrade(sky),1.);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
 }`,
    }),
  );
  sky.frustumCulled = false;
  sky.renderOrder = 50;
  city.scene.add(sky);
}

export function addHalos(city: Fabric) {
  const g = new BufferGeometry(),
    positions: number[] = [],
    sizes: number[] = [],
    uv: number[] = [],
    indices: number[] = [];
  for (let i = 0; i < city.halos.length; i += 5) {
    const n = positions.length / 3;
    for (let j = 0; j < 4; j++) {
      positions.push(city.halos[i], city.halos[i + 1], city.halos[i + 2]);
      sizes.push(city.halos[i + 3], city.halos[i + 4]);
    }
    uv.push(-1, -1, 1, -1, 1, 1, -1, 1);
    indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  g.setAttribute('position', new Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setAttribute('aura', new Float32BufferAttribute(sizes, 2));
  g.setIndex(indices);
  const m = new ShaderMaterial({
    uniforms: city.paint.uniforms,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    vertexShader: `attribute vec2 aura;varying vec2 q;varying float power;uniform float time,lit;
 void main(){
 vec4 p=viewMatrix*vec4(position,1.);
 float d=length(p.xyz);
 q=uv;
 power=.57*abs(aura.y)*mix(1.,lit,step(0.,aura.y))*exp(-.003*d)*(.97+.03*cos(time*2.4+position.z));
 p.xyz-=normalize(p.xyz+vec3(.0001))*min(.45,aura.x*.15);
 p.xy+=uv*(aura.x*.63+d*.0043);gl_Position=projectionMatrix*p;
 }`,
    fragmentShader: `varying vec2 q;varying float power;
 void main(){float r=dot(q,q);
 float a=.46*exp(-r*16.)+.155*exp(-r*4.)+1.06*exp(-r*95.);
 gl_FragColor=vec4(1.,.46,.135,power*a);}`,
  });
  const mesh = new Mesh(g, m);
  mesh.renderOrder = 2;
  mesh.name = 'Warm scattering around paper shades';
  city.scene.add(mesh);
}

// Integrate the elongated specular image of each low lantern along its
// reflected sightline. Small wave slopes spread a point over metres at grazing incidence.
function lanternPaths(city: Fabric) {
  const pos: number[] = [],
    params: number[] = [],
    indices: number[] = [];
  for (let j = 0; j < city.halos.length; j += 5) {
    const [x, y, z, r, power] = city.halos.slice(j, j + 5);
    if (Math.abs(x) > 25 || y > 7 || z > 148) continue;
    const i = pos.length / 3;
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      pos.push(x, y, z);
      params.push(u, v, r, power);
    }
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('path', new Float32BufferAttribute(params, 4));
  g.setIndex(indices);
  const mesh = new Mesh(
    g,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      uniforms: city.paint.uniforms,
      vertexShader: `attribute vec4 path;
 varying vec2 q,p;varying float bright;uniform float lit;
 void main(){
 float h=clamp(cameraPosition.y,0.,36.);
 vec2 toLamp=position.xz-cameraPosition.xz;
 float len=max(length(toLamp),.001);
 vec2 dir=toLamp/len;
 float center=h/max(.01,h+position.y);
 float t=center+path.y*min(.37,min(center-.015,1.-center));
 float radius=min(1.57,.22+len*.012+path.z*.019);
 p=cameraPosition.xz+toLamp*t+vec2(-dir.y,dir.x)*radius*path.x;
 q=path.xy;
 bright=(path.w<0.?1.:lit)*abs(path.w)*smoothstep(1.,16.,len)*exp(-len*.005)*smoothstep(.001,.31,h);
 gl_Position=projectionMatrix*viewMatrix*vec4(p.x,.012,p.y,1.);
 }`,
      fragmentShader: `uniform sampler2D grain;uniform float time;
 varying vec2 q,p;varying float bright;
 void main(){
 vec2 u=p*vec2(4.,10.)+vec2(.5,-1.)*time;
 vec3 n=texture2D(grain,u/256.).xyz-.5;
 n+=.58*(texture2D(grain,(p*vec2(12.,25.)+vec2(-.51,1.83)*time+n.xy)/256.).xyz-.5);
 float spec=exp(-37.*pow(abs(q.x+n.r*.53),2.)-1.82*q.y*q.y);
 float spark=smoothstep(-.047,.33,n.y-.079*q.y);
 gl_FragColor=vec4(1.,.47,.129,bright*spec*(.079+spark*1.31));
 }`,
    }),
  );
  mesh.frustumCulled = false;
  mesh.name = 'Broken lantern reflections';
  mesh.renderOrder = 1;
  city.scene.add(mesh);
  return mesh;
}
export function addCanal(city: Fabric) {
  const paths = lanternPaths(city);
  const mirror = new PlanarReflectionPass(768, 432, 0.00023, { mipmaps: true });
  const U = {
    ...city.paint.uniforms,
    reflection: { value: null as Texture | null },
    project: { value: new Matrix4() },
    valid: { value: 0 },
  };
  const material = new ShaderMaterial({
    uniforms: U,
    vertexShader: `
 uniform mat4 project;
 varying vec4 reflected;varying vec3 world;
 void main(){
 world=(modelMatrix*vec4(position,1.)).xyz;
 reflected=project*vec4(position,1.);
 gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
 }`,
    fragmentShader:
      atmosphere +
      `
 varying vec4 reflected;varying vec3 world;
 uniform sampler2D reflection;
 uniform float valid;
 vec2 ripple(vec2 p,float t){
 vec2 a=texture2D(grain,(p*vec2(1.4,4.9)+vec2(.46,-1.06)*t)/256.).rg-.5;
 vec2 b=texture2D(grain,(p*vec2(4.6,10.1)+vec2(-.57,1.56)*t+a*1.05)/256.).rg-.5;
 vec2 c=texture2D(grain,(p*vec2(14.2,36.)+vec2(.6,-1.96)*t+b*.72)/256.).rg-.5;
 return a*.67+b*.51+c*.31;
 }
 void main(){
 vec3 v=cameraPosition-world;
 float d=length(v);v/=d;
 vec2 p=world.xz;
 float wave=sin(dot(p,vec2(.59,2.71))-time*1.6)+.52*sin(dot(p,vec2(-.8,4.8))-time*2.19);
 vec2 n=ripple(p+wave*.047,time);
 n.y+=wave*.102;
 vec2 center=reflected.xy/max(.001,reflected.w);
 vec2 bend=n*vec2(.016,.129)*clamp(.52+d*.011,.61,1.4);
 vec2 uv=clamp(center+bend,.002,.998);
 vec3 refl=texture2D(reflection,uv).rgb*.68+textureLod(reflection,mix(center,uv,.71),1.45).rgb*.32;
 float fresnel=pow(1.-max(0.,dot(normalize(vec3(n.x*.13,1.,n.y*.14)),v)),3.);
 vec3 base=vec3(.004,.015,.014)*(.23+day)*(.8+n.x*.33);
 vec3 col=base+valid*refl*(.122+.36*fresnel);
 float hot=max(0.,refl.r-refl.b*.97);
 col+=hot*vec3(1.,.44,.13)*(.36+1.16*smoothstep(.11,.68,hot))*(1.16+n.x);
 col+=pow(max(0.,n.y+.25),5.)*vec3(.08,.11,.116)*day;
 gl_FragColor=vec4(col,1.);
 #include <tonemapping_fragment>
 #include <colorspace_fragment>
 }`,
  });
  const sheet = new Mesh(new PlaneGeometry(36, 372), material);
  sheet.name = 'Canal';
  sheet.rotation.x = -Math.PI / 2;
  sheet.position.z = -18;
  sheet.renderOrder = 1;
  city.scene.add(sheet);
  let revision = 0,
    high = false;
  const last = new WeakMap<PerspectiveCamera, number>();
  // Small fittings behind shop windows cover less than a reflection texel.
  const hidden = [paths, ...city.interiorDetails()];
  sheet.onBeforeRender = (renderer, scene, eye) => {
    if (!(eye instanceof PerspectiveCamera) || PlanarReflectionPass.active(renderer)) return;
    const now = U.time.value,
      age = now - (last.get(eye) ?? -Infinity);
    const sample = mirror.capture(renderer, scene, eye, sheet, revision, {
      hidden,
      worldMatricesCurrent: true,
      cache: {
        width: high ? 1536 : 864,
        height: high ? 864 : 486,
        refresh: age < 0 || age >= (high ? 0.034 : 0.098),
      },
    });
    if (sample?.updated) last.set(eye, now);
    if (sample) {
      U.project.value.copy(sample.matrix);
      U.reflection.value = sample.texture;
    }
    U.valid.value = sample ? 1 : 0;
    material.uniformsNeedUpdate = true;
  };
  return {
    invalidate() {
      revision++;
    },
    quality(value: boolean) {
      high = value;
      revision++;
    },
    dispose() {
      mirror.dispose();
    },
  };
}
