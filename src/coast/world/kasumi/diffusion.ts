import { webGPUFrames } from '../../gpu/backend';
import {
  FramebufferTexture,
  LinearFilter,
  Mesh,
  NoBlending,
  PlaneGeometry,
  ShaderMaterial,
  Vector2,
  type Scene,
} from 'three';

// Display-space diffusion of bright windows and lamps. Sample only the current
// frame, after the water and transparent foliage. Never filter a headset eye.
export function addDiffusion(scene: Scene) {
  const size = new Vector2();
  const light = new FramebufferTexture(1, 1);
  light.magFilter = light.minFilter = LinearFilter;
  const filter = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: true,
    blending: NoBlending,
    uniforms: { frame: { value: light }, size: { value: size } },
    vertexShader: `varying vec2 tex;
    uniform sampler2D frame;
    varying float farFocus;
    void main(){
      gl_Position=vec4(position.xy,0.,1.);tex=uv;
      // Five centre samples keep a close subject legible when examining it.
      float focus=(texture2D(frame,vec2(.5)).a*2.+
       texture2D(frame,vec2(.46,.5)).a+texture2D(frame,vec2(.54,.5)).a+
       texture2D(frame,vec2(.5,.43)).a+texture2D(frame,vec2(.5,.57)).a)/6.;
      farFocus=smoothstep(.34,.93,focus);
    }`,
    fragmentShader: `
    varying vec2 tex;
    uniform sampler2D frame;
    uniform vec2 size;
    varying float farFocus;
    void main(){
      vec2 unit=vec2(max(.87,size.y/916.))/size;
      vec4 here=texture2D(frame,tex);
      float defocus=farFocus*(1.-smoothstep(.172,.514,here.a));
      vec3 soft=vec3(0.),halo=vec3(0.);
      float total=0.;
      float radius=1.19+defocus*4.47;
      for(int i=0;i<16;i++){
        if(i>=8 && defocus<.03) break;
        float a=float(i)*2.39996;
        vec2 u=vec2(cos(a),sin(a))*unit;
        vec4 local=texture2D(frame,tex+u*sqrt((mod(float(i),8.)+.57)*.125)*radius);
        float weight=1.+dot(local.rgb,local.rgb)*.53;
        soft+=local.rgb*weight;
        total+=weight;
        if(i<8){
          vec3 scatter=texture2D(frame,tex+u*(2.32+.83*float(i))).rgb;
          halo+=max(scatter-vec3(.54,.465,.35),vec3(0.))*max(0.,scatter.r-scatter.b);
        }
      }
      vec3 film=mix(here.rgb,soft/total,.39+.61*defocus)+halo*vec3(.144,.127,.092);
      float luma=dot(film,vec3(.28,.6,.12));
      film=mix(vec3(luma),film,.86);
      film=film*vec3(1.012,1.005,.981)+vec3(.023,.034,.035)*(1.-film);
      float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711,.005837))))-.5;
      film+=grain*.019;
      gl_FragColor=vec4(film,1.);
    }`,
  });
  const glass = new Mesh(new PlaneGeometry(2, 2), filter);
  glass.name = 'Lantern diffusion';
  glass.renderOrder = 8500;
  glass.frustumCulled = false;
  glass.visible = false;
  glass.onBeforeRender = (renderer) => {
    renderer.getDrawingBufferSize(size);
    if (light.image.width !== size.x || light.image.height !== size.y) {
      light.dispose();
      light.image.width = size.x;
      light.image.height = size.y;
      light.needsUpdate = true;
    }
    const gpu = webGPUFrames.get(renderer);
    if (gpu) gpu.copyScreen(light);
    else renderer.copyFramebufferToTexture(light);
  };
  scene.add(glass);
  return glass;
}
