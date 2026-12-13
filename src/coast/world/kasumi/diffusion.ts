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
    void main(){gl_Position=vec4(position.xy,0.,1.);tex=uv;}`,
    fragmentShader: `
    varying vec2 tex;
    uniform sampler2D frame;
    uniform vec2 size;
    void main(){
      vec2 unit=vec2(max(.83,size.y/1050.))/size;
      vec3 c=texture2D(frame,tex).rgb;
      vec3 soft=vec3(0.),halo=vec3(0.);
      for(int i=0;i<8;i++){
        float a=float(i)*2.39996;
        vec2 u=vec2(cos(a),sin(a))*unit;
        vec3 local=texture2D(frame,tex+u*(.67+.1*float(i))).rgb;
        soft+=local;
        vec3 scatter=texture2D(frame,tex+u*(1.9+.64*float(i))).rgb;
        halo+=max(scatter-vec3(.58,.49,.38),vec3(0.))*max(0.,scatter.r-scatter.b);
      }
      soft*=.125;
      vec3 film=mix(c,soft,.49)+halo*vec3(.153,.139,.106);
      film+=vec3(.025,.025,.022)*(1.-film);
      float luma=dot(film,vec3(.28,.6,.12));
      film=mix(vec3(luma),film,.904);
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
    renderer.copyFramebufferToTexture(light);
  };
  scene.add(glass);
  return glass;
}
