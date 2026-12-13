import { Matrix4, Mesh, PerspectiveCamera, PlaneGeometry, ShaderMaterial, type Scene, type Texture } from 'three';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import { lampFalloff } from './siderealStone';
import { CLERESTORY as glass, HALL } from './siderealLayout';

// Project the seven east openings onto the slab. The warm sky spans a
// slightly steeper elevation than the key, with the same azimuth (36/84).
const windowLight = /* glsl */ `
  float daylight(vec2 p, float wear, float grain, float haze) {
    const float first=${glass.first.toFixed(1)};
    const float pitch=${glass.pitch.toFixed(1)};
    const vec2 pane=vec2(${glass.pane},${glass.course});
    float wall=${(HALL.wall - 0.08).toFixed(2)}-p.x;
    float z=p.y-wall*(3./7.)-first;
    float index=clamp(floor(z/pitch+.5),0.,${(glass.count - 1).toFixed(1)});
    float depth=index<1.5 ? ${glass.recess}-p.x : wall;
    const float elevation=.559;
    vec2 uv=vec2(p.y-depth*(3./7.)-first-index*pitch,depth*elevation-${glass.sill});
    // The apparent elevation across a bay falls towards the open arch.
    uv.y+=.226*uv.x;
    vec2 footprint=fwidth(vec2(z,wall*elevation+.226*z));
    float scatter=.83*wear+1.34*grain+.41*haze;
    uv+=vec2(.46,-.63)*scatter;
    float margin=${glass.radius}-length(vec2(uv.x,max(0.,uv.y-${(glass.spring - glass.sill).toFixed(2)})));
    float aperture=smoothstep(-.22,1.02,min(margin,uv.y)-1.39+scatter);
    // All derivatives are evaluated above, before skipping the unlit slab.
    if(aperture<=0.) return 0.;
    // Follow the ray through the lower colonnade. The entablature cuts a
    // broad penumbra across the window image; column gaps open by the stairs.
    float screen=${HALL.pillarX.toFixed(1)}-p.x;
    float along=p.y-screen*(3./7.)+.28*scatter;
    float height=screen*elevation;
    float gap=100.;
    ${HALL.sidePillars.map((z) => 'gap=min(gap,abs(along-(' + z.toFixed(2) + ')));').join('\n    ')}
    float capital=1.-smoothstep(12.4,14.7,height);
    float open=mix(.15,1.,smoothstep(.21,.94,gap));
    float cornice=smoothstep(.17,1.02,abs(height-13.77+.4*scatter));
    float screenLight=mix(1.,open,capital)*mix(.24,1.,cornice);
    float rail=abs(uv.y-10.*pane.y);
    float coupler=abs(mod(uv.x-${glass.lead}+pane.x,2.*pane.x)-pane.x);
    float pier=min(abs(uv.x+3.*pane.x-${glass.lead}),abs(uv.x-2.*pane.x-${glass.lead}));
    vec2 frame=abs(mod(uv+vec2(-${glass.lead},0.)+.5*pane,pane)-.5*pane);
    // Independent penumbras for the wide stone posts and slender lead.
    // At grazing angles integrate unresolved bars towards their mean.
    vec2 blur=max(.073,.173+.13*haze+.28*grain)*vec2(1.02,1.35)+.44*footprint;
    vec2 fine=smoothstep(-.26*blur,1.19*blur,frame);
    fine=mix(fine,vec2(.72,.73),smoothstep(vec2(.11),pane,footprint));
    vec2 mullion=smoothstep(vec2(.17,.19)-blur,vec2(.18,.21)+blur,vec2(pier,rail));
    float light=mix(.125,1.,mullion.x)*mix(.26,1.,mullion.y);
    // Paired panes leave a softer line where their narrow shadows
    // overlap. Clip the corners of the pools under the wider junctions.
    float crossbar=smoothstep(-.32*blur.x,1.66*blur.x,coupler);
    float paired=mix(.72*crossbar+.28*fine.x,.69,smoothstep(.12,.64,footprint.x));
    float shafts=mix(.039,1.,smoothstep(.068,.983,paired*fine.y));
    // Uneven transmission through glass and a softer footprint near
    // the edge of each pane keep the broad highlights off worn patches.
    vec2 cell=(uv+vec2(-${glass.lead},0.))/pane;
    float uneven=.5+.5*cos(dot(cell,vec2(1.36,2.17))+index*3.9);
    shafts*=mix(.55+.625*uneven,.86,smoothstep(.12,.48,max(footprint.x,footprint.y)));
    float stain=clamp(.72+1.43*haze+1.79*grain,.07,1.43);
    return aperture*light*shafts*screenLight*stain;
  }
`;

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
      ${windowLight}
      varying vec3 world;
      varying vec4 projected;
      uniform sampler2D reflection, marble;
      uniform float day, lamps, captured;
      // Mirror an interior patch of one stone (UV origin at the bottom).
      // Filtering the full masonry photograph at several scales would
      // project its mortar into the windows and the reflected image.
      vec3 mineral(vec2 p) {
        const vec2 extent=vec2(.35,.185);
        vec2 folded=1.-abs(2.*fract(.5*p)-1.);
        return textureGrad(marble,vec2(.09,.586)+extent*folded,
                           extent*dFdx(p),extent*dFdy(p)).rgb;
      }
      void main(){
        vec2 p=world.xz;
        vec2 tile=p/1.6;
        vec2 edge=abs(fract(tile+.5)-.5);
        vec2 width=max(fwidth(tile),vec2(.0001));
        vec2 joint=1.-smoothstep(vec2(.0015),.003+width*.7,edge);
        float seam=max(joint.x,joint.y)*(1.-smoothstep(.07,.38,max(width.x,width.y)));
        vec2 vein=mat2(.93,.37,-.37,.93)*p;
        vec3 stone=mineral(vein*vec2(.27,.44));
        vec2 wear=mineral(p*vec2(.73,.94)+.4*stone.rg).rg;
        vec2 grain=mineral(vein*vec2(2.11,3.71)+vec2(.45,-.72)*wear).gb;
        float ridges=mineral(p*vec2(.46,4.17)).g;
        float fleck=grain.x+wear.x-.51;
        float shade=.5+.5*cos(floor(tile.x)*39.+floor(tile.y)*9.);
        float angle=max(0.,normalize(cameraPosition-world).y);
        float reflectivity=.049+.185*pow(1.-angle,3.);
        vec2 uv=projected.xy/max(projected.w,.0001);
        uv+=vec2(.021,.061)*((stone.rg-.22)+.61*(grain-.22)+.9*(wear-.22));
        uv+=vec2(.004,.015)*(shade-.5);
        vec3 refl=textureLod(reflection,clamp(uv,.001,.999),.12+.57*shade+1.04*ridges).rgb*captured;
        // Broad mineral staining affects the light footprint; finer wear
        // changes only its strength and the roughness of the reflection.
        float cloud=clamp(3.7*(stone.g-.304)+1.48*(wear.g-.3),-.36,.47);
        float pool=daylight(p,wear.r-.23,stone.r-.21,cloud);
        vec3 sun=vec3(1.,.701,.505)*pool*2.14;
        float border=abs(abs(p.x)-17.6);
        float inlay=max(1.-smoothstep(.07,.10,border),1.-smoothstep(.025,.05,abs(border-.31)));
        vec3 color=(.25+.12*shade+.48*stone)*mix(vec3(.105,.084,.068),vec3(.04,.034,.03),inlay);
        color=color*mix(vec3(.12,.21,.38),vec3(1.),day)+sun*day*(.45+stone*1.13)*clamp(.88+1.8*(fleck-.205),.45,1.22);
        float lampPools=9./(1.+lampDistance2(world));
        color+=lamps*vec3(.24,.105,.025)*lampPools;
        float gloss=clamp(.93+2.96*(fleck-.19)+.36*shade+.5*cloud,.26,1.57);
        // The lamp and window images slip across the grain as the observer moves.
        vec3 reflected=refl*reflectivity*gloss;
        reflected*=vec3(.814,.925,.99)+.114*stone;
        color=(color*(.75+.83*fleck)+reflected)*(1.-.185*seam);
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
