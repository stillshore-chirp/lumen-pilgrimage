import { Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, ShaderMaterial, type Scene, type Texture } from 'three';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import { lampFalloff } from './siderealStone';
import { HALL } from './siderealLayout';

export function buildSiderealFloor(scene: Scene, marble: Texture) {
  const mirror = new PlanarReflectionPass(768, 432, 0.0003, { mipmaps: true });
  const uniforms = {
    marble: { value: marble },
    reflection: { value: null as Texture | null },
    projection: { value: new Matrix4() },
    lamps: { value: 1 },
    day: { value: 1 },
    captured: { value: 0 },
  };
  const slab = new Mesh(
    new PlaneGeometry(HALL.wall * 2, HALL.rear - HALL.front),
    new ShaderMaterial({
      uniforms,
      vertexShader: `
      varying vec3 world;
      varying vec4 projected;
      uniform mat4 projection;
      void main(){
        world=(modelMatrix*vec4(position,1.)).xyz;
        projected=projection*vec4(position,1.);
        gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
      }`,
      fragmentShader: `
      ${lampFalloff}
      varying vec3 world;
      varying vec4 projected;
      uniform sampler2D reflection, marble;
      uniform float day, lamps, captured;
      void main(){
        vec2 p=world.xz;
        vec2 tile=p/1.6;
        vec2 edge=abs(fract(tile+.5)-.5);
        vec2 width=max(fwidth(tile),vec2(.0001));
        vec2 joint=1.-smoothstep(vec2(.0015),.003+width*.7,edge);
        float seam=max(joint.x,joint.y)*(1.-smoothstep(.07,.38,max(width.x,width.y)));
        vec3 stone=texture2D(marble,p/14.).rgb;
        vec2 wear=texture2D(marble,p*vec2(.72,.29)).rg;
        vec2 grain=texture2D(marble,p*vec2(2.71,1.26)).gb;
        float ridges=texture2D(marble,p*vec2(.35,3.16)).g;
        float fleck=grain.x+wear.x-.51;
        float shade=.5+.5*cos(floor(tile.x)*39.+floor(tile.y)*9.);
        float angle=max(0.,normalize(cameraPosition-world).y);
        float reflectivity=.062+.265*pow(1.-angle,3.);
        vec2 uv=projected.xy/max(projected.w,.0001);
        uv+=vec2(.025,.076)*((stone.rg-.22)+.61*(grain-.22)+.9*(wear-.22));
        uv+=vec2(.004,.015)*(shade-.5);
        vec3 refl=textureLod(reflection,clamp(uv,.001,.999),.17+.69*shade+1.13*ridges).rgb*captured;
        vec2 light=vec2(p.x-.43*p.y,p.y+.46*p.x);
        float spacing=abs(mod(light.y+4.9,12.)-6.);
        float pool=(1.-smoothstep(2.36,3.36,spacing+.69*fleck))*(1.-smoothstep(11.,33.,abs(light.x-6.)));
        float gridY=abs(sin(light.y*1.81+.21*fleck));
        float gridX=abs(sin(light.x*2.12+.39*fleck));
        float muntins=smoothstep(.09,.68,gridY)*smoothstep(.09,.59,gridX);
        muntins=mix(muntins,.76,smoothstep(.1,.51,length(fwidth(light))));
        vec3 sun=vec3(.94,.73,.56)*pool*(.003+1.12*muntins);
        float border=abs(abs(p.x)-17.6);
        float inlay=max(1.-smoothstep(.07,.10,border),1.-smoothstep(.025,.05,abs(border-.31)));
        vec3 color=(.25+.12*shade+.48*stone)*mix(vec3(.105,.084,.068),vec3(.04,.034,.03),inlay);
        color=color*mix(vec3(.12,.21,.38),vec3(1.),day)+sun*day*(.57+stone*.68);
        float lampPools=9./(1.+lampDistance2(world));
        color+=lamps*vec3(.24,.105,.025)*lampPools;
        float gloss=clamp(.82+2.32*fleck+.27*shade,.46,1.32);
        color=(color*(.75+.81*fleck)+refl*reflectivity*gloss)*(1.-.31*seam);
        gl_FragColor=vec4(color,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
    }),
  );
  slab.name = 'Polished limestone and brass inlays';
  slab.position.z = (HALL.rear + HALL.front) / 2;
  slab.rotation.x = -Math.PI / 2;
  scene.add(slab);
  let elapsed = 0,
    revision = 0,
    high = false;
  const last = new WeakMap<PerspectiveCamera, number>();
  slab.onBeforeRender = (renderer, _scene, camera) => {
    if (!(camera instanceof PerspectiveCamera) || PlanarReflectionPass.active(renderer)) return;
    const age = elapsed - (last.get(camera) ?? -Infinity);
    const sample = mirror.capture(renderer, scene, camera, slab, revision, {
      worldMatricesCurrent: true,
      cache: { width: high ? 1024 : 576, height: high ? 576 : 324, refresh: age < 0 || age >= (high ? 0.024 : 0.062) },
    });
    if (sample?.updated) last.set(camera, elapsed);
    if (sample) {
      uniforms.projection.value.copy(sample.matrix);
      uniforms.reflection.value = sample.texture;
    }
    uniforms.captured.value = sample ? 1 : 0;
    slab.material.uniformsNeedUpdate = true;
  };
  return {
    lighting(day: boolean, lit: boolean) {
      uniforms.day.value = day ? 1 : 0;
      uniforms.lamps.value = lit ? 1 : 0;
      revision++;
    },
    setHigh(value: boolean) {
      high = value;
    },
    update(seconds: number) {
      elapsed = seconds;
    },
    dispose() {
      mirror.dispose();
    },
  };
}
