import {
  InstancedMesh,
  Vector3,
  OneMinusSrcAlphaFactor,
  CustomBlending,
  OneFactor,
  ZeroFactor,
  SrcAlphaFactor,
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
import type { Object3D } from 'three';
import type { Fabric } from './fabric';
import { atmosphere } from './pigments';

// The desktop lens reads depth from destination alpha. Only add light to RGB.
export const lightBlend = {
  blending: CustomBlending,
  blendSrc: SrcAlphaFactor,
  blendDst: OneFactor,
  blendSrcAlpha: ZeroFactor,
  blendDstAlpha: OneFactor,
} as const;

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
    ...lightBlend,
    depthWrite: false,
    vertexShader: `attribute vec2 aura;varying vec2 q;varying float power;uniform float time,lit;
 void main(){
 vec4 p=viewMatrix*vec4(position,1.);
 float d=length(p.xyz);
 q=uv;
 power=(.66+.83*smoothstep(38.,153.,d)+.3*smoothstep(176.,372.,d))*abs(aura.y)*mix(1.,lit,step(0.,aura.y))*exp(-.00165*d)*(.97+.03*cos(time*2.4+position.z));
 // At arm's length the light comes from the actual paper. Pulling
 // the sprite through its opaque base projects a disc onto the metal.
 float farLamp=smoothstep(2.7,12.,d);
 power*=farLamp;
 p.xyz-=normalize(p.xyz+vec3(.0001))*min(.44,aura.x*(.061+.095*farLamp));
 p.xy+=uv*(aura.x*.843+d*.0074);gl_Position=projectionMatrix*p;
 }`,
    fragmentShader: `varying vec2 q;varying float power;
 void main(){float r=dot(q,q);
 float a=.209*exp(-r*24.)+.058*exp(-r*4.)+1.18*exp(-r*198.);
 gl_FragColor=vec4(1.,.367,.125,power*a);}`,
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
    bankSide: number[] = [],
    indices: number[] = [];
  for (let j = 0; j < city.halos.length; j += 5) {
    const [x, y, z, r, power] = city.halos.slice(j, j + 5);
    if (Math.abs(x) > 20 || y > 8 || z > 148 || (power > 0 && power < 0.46)) continue;
    const side = city.bridgePendants.get(j) ?? 0;
    const i = pos.length / 3;
    for (const [u, v] of [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ]) {
      pos.push(x, y, z);
      params.push(u, v, r, power);
      bankSide.push(side);
    }
    indices.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('bridgeSide', new Float32BufferAttribute(bankSide, 1));
  g.setAttribute('path', new Float32BufferAttribute(params, 4));
  g.setIndex(indices);
  const mesh = new Mesh(
    g,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      ...lightBlend,
      uniforms: city.paint.uniforms,
      vertexShader: `attribute vec4 path;attribute float bridgeSide;uniform float bridge;
 varying vec2 q,p;varying float bright,scale;uniform float lit;
 void main(){
 float h=clamp(cameraPosition.y,0.,36.);
 vec2 toLamp=position.xz-cameraPosition.xz;
 float len=max(length(toLamp),.001);
 vec2 dir=toLamp/len;
 float center=h/max(.01,h+position.y);
 float seed=sin(position.x*33.+position.z*13.);
 float reach=.69+.25*seed;
 // Spread changes with range and the physical size of the emitting aperture.
 float t=center+path.y*min(.48,min(center*reach,1.-center));
 // The width is angular. A fixed width here would put an enormous
 // triangle across the foreground whenever the nearest end approaches the eye.
 float radius=t*min(2.08,.109+len*.0094+path.z*.017)*(.94-.31*seed);
 p=cameraPosition.xz+toLamp*t+vec2(-dir.y,dir.x)*radius*path.x;
 q=vec2(path.x*t,path.y);scale=t;
 bright=(path.w<0.?1.:lit)*abs(path.w)*smoothstep(1.,11.,len)*exp(-len*.0033)*smoothstep(.001,.31,h);
 bright*=.735+.235*cos(18.16*position.z+2.3*position.x);
 // The deck blocks highlights from the pendants on its far side.
 // Fade both rows out under the arch when walking across the bridge.
 if(bridgeSide!=0.){
   float sheltered=.26+.59*pow(.5+.5*sin(position.x*1.41),2.);
   bright*=sheltered*smoothstep(2.5,6.,(-cameraPosition.z-bridge)*bridgeSide);
 }
 gl_Position=projectionMatrix*viewMatrix*vec4(p.x,.012,p.y,1.);
 }`,
      fragmentShader: `uniform sampler2D grain;uniform float time;
 varying vec2 q,p;varying float bright,scale;
 void main(){
 vec3 swell=texture2D(grain,(p*vec2(.63,1.36)+vec2(.16,-.41)*time)/256.).rgb-.5;
 vec2 u=p*vec2(2.49,11.41)+vec2(.5,-1.)*time+swell.zy*1.1;
 float level=clamp(log2(max(1.,length(fwidth(u))))*.41,0.,1.15);
 vec3 n=textureLod(grain,u/256.,level).xyz-.5;
 n+=1.09*(textureLod(grain,(p*vec2(7.31,27.09)+vec2(-.51,1.83)*time+n.xy)/256.,level+.2).xyz-.5);
 float v=q.x/max(.001,scale)+n.r*.419+swell.x*.195;
 float swash=textureLod(grain,(p*vec2(22.,37.)+vec2(-1.27,1.39)*time)/256.,level+.16).b;
 v+=.15*(swash-.5);
 float falloff=(.292+smoothstep(-.23,.21,swell.y))*exp(-1.46*q.y*q.y);
 float spec=exp(-28.*v*v);
 float spark=smoothstep(-.016,.17,n.y-.089*q.y+.14*swell.b);
 float glint=(.21+swash*1.62)*falloff*(.035+spark*(2.16+n.b))*(spec+.13*exp(-7.*v*v));
 gl_FragColor=vec4(1.,.314+.194*spec,.109+.123*spec,bright*glint);
 }`,
    }),
  );
  mesh.frustumCulled = false;
  mesh.name = 'Broken lantern reflections';
  mesh.renderOrder = 1;
  city.scene.add(mesh);
  return mesh;
}
// Each contact patch follows the moored hull, without following its pitch
// and roll. The moving edge is evaluated in boat space on the water plane.
function hullShadows(city: Fabric) {
  const boats: Object3D[] = [];
  for (const child of city.scene.children) if (child.userData.moving) boats.push(child);
  const material = new ShaderMaterial({
    transparent: true,
    depthWrite: false,
    ...lightBlend,
    blendDst: OneMinusSrcAlphaFactor,
    uniforms: city.paint.uniforms,
    vertexShader: `varying vec2 q;
   void main(){
     q=position.xy;
     gl_Position=projectionMatrix*viewMatrix*instanceMatrix*vec4(q.x,0.,q.y,1.);
   }`,
    fragmentShader: `varying vec2 q;uniform sampler2D grain;uniform float time;
   void main(){
     float n=texture2D(grain,(q*vec2(7.,3.)+time*vec2(1.,-.66))/256.).g;
     float r=length(q*vec2(.83,.269))+.13*n;
     float shade=1.-smoothstep(.65,1.87,r);
     float wave=cos(r*27.-3.*time+1.67*n);
     vec3 ripple=vec3(.122,.172,.162)*(.2+.8*smoothstep(.61,1.,wave));
     gl_FragColor=vec4(ripple,.73*shade);
   }`,
  });
  const marks = new InstancedMesh(new PlaneGeometry(4.8, 14.4), material, boats.length);
  marks.name = 'Contact at the waterline';
  marks.geometry.scale(1, -1, 1);
  marks.frustumCulled = false;
  marks.renderOrder = 1.5;
  const matrix = new Matrix4(),
    size = new Vector3();
  const update = () => {
    for (const [i, b] of boats.entries()) {
      matrix.makeRotationY(b.rotation.y).scale(size.setScalar(b.scale.x));
      matrix.setPosition(b.position.x, 0.018, b.position.z);
      marks.setMatrixAt(i, matrix);
    }
    marks.instanceMatrix.needsUpdate = true;
  };
  city.scene.add(marks);
  return { marks, update };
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
 vec3 channel=texture2D(grain,(p*vec2(.32,.64)+vec2(.04,-.18)*time)/256.).rgb;
 vec2 n=ripple(p+wave*.065+.17*channel.xy,time)*(.56+.924*channel.z);
 n.y+=wave*.127+.086*(channel.y-.5);
 vec2 center=reflected.xy/max(.001,reflected.w);
 vec2 bend=n*vec2(.016,.061)*clamp(.52+d*.011,.61,1.4);
 vec2 uv=clamp(center+bend,.002,.998);
 vec3 refl=texture2D(reflection,uv).rgb*.68+textureLod(reflection,mix(center,uv,.71),1.45).rgb*.32;
 float fresnel=pow(1.-max(0.,dot(normalize(vec3(n.x*.13,1.,n.y*.14)),v)),3.);
 vec3 base=vec3(.0041,.0182,.0189)*(.16+day)*(.46+n.x*.36+.33*channel.b);
 // Reserve the specular peaks for the individual paths instead of
 // counting the same light in both the planar pass and its glints.
 float hot=smoothstep(.045,.75,refl.r-refl.b);
 vec3 sky=refl/(1.+max(refl.r,refl.g)*2.25);
 vec3 col=base+valid*sky*(.092+.454*fresnel)*(1.-.68*hot);
 col+=valid*hot*vec3(.076,.031,.011)*(.13+1.25*smoothstep(.02,.54,n.y));
 col+=pow(max(0.,n.y+.24),4.)*vec3(.039,.049,.051)*day;
 col+=vec3(.034,.042,.046)*day*smoothstep(.35,.78,n.x)*channel.r;
 col+=vec3(.53,.179,.059)*smoothstep(58.,157.,-p.y)*exp(-abs(p.x-4.+n.x)*.84)*(.49+1.65*abs(n.y));
 gl_FragColor=vec4(col,focalDepth());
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
  const shadows = hullShadows(city);
  const hidden = [paths, shadows.marks, ...city.interiorDetails()];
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
    update: shadows.update,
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
