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
        float reflectivity=.06+.233*pow(1.-angle,3.);
        vec2 uv=projected.xy/max(projected.w,.0001);
        uv+=vec2(.025,.076)*((stone.rg-.22)+.61*(grain-.22)+.9*(wear-.22));
        uv+=vec2(.004,.015)*(shade-.5);
        vec3 refl=textureLod(reflection,clamp(uv,.001,.999),.17+.69*shade+1.13*ridges).rgb*captured;
        vec2 light=vec2(p.x-.29*p.y,p.y+.43*p.x);
        float spacing=abs(mod(light.y+8.27,12.)-6.);
        // Project the clerestory rhythm obliquely across the stone.
        // Let the margins of the aperture and brass rails soften the penumbra.
        float access=1.-smoothstep(9.8,16.7,abs(p.x-2.5));
        float falloff=.5+.5*cos(.33*light.y);
        float variable=texture2D(marble,p*vec2(.132,.41)+.26*wear).r;
        float cloud=clamp((variable-.22)*3.9,-.37,.43);
        float erosion=1.31*fleck+.69*(ridges-.22)+.43*cloud;
        float pool=(1.-smoothstep(1.72,3.6,spacing+erosion))*access;
        vec2 bars=light*vec2(2.42,2.29)+vec2(1.36,1.09)*erosion;
        bars+=vec2(.4,.24)*(wear-.21);
        float penumbra=smoothstep(.05,.38,abs(cloud)+.36*abs(fleck));
        vec2 rib=smoothstep(vec2(.055),vec2(.94,.88)+.13*cloud,abs(sin(bars)));
        float lattice=mix(rib.x*rib.y,.52,penumbra*.35);
        float muntins=mix(lattice,.5,smoothstep(.16,.92,length(fwidth(light))));
        vec3 sun=vec3(1.,.689,.492)*pool*(.073+1.47*muntins)*(.97+.19*cloud+.08*falloff);
        float border=abs(abs(p.x)-17.6);
        float inlay=max(1.-smoothstep(.07,.10,border),1.-smoothstep(.025,.05,abs(border-.31)));
        vec3 color=(.25+.12*shade+.48*stone)*mix(vec3(.105,.084,.068),vec3(.04,.034,.03),inlay);
        color=color*mix(vec3(.12,.21,.38),vec3(1.),day)+sun*day*(.57+stone*.68);
        float lampPools=9./(1.+lampDistance2(world));
        color+=lamps*vec3(.24,.105,.025)*lampPools;
        float gloss=clamp(.78+2.53*fleck+.31*shade+.23*cloud,.43,1.47);
        // The lamp and window images slip across the grain as the observer moves.
        vec3 reflected=refl*reflectivity*gloss;
        reflected*=vec3(.832,.944,.99)+.14*stone;
        color=(color*(.75+.83*fleck)+reflected)*(1.-.31*seam);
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
