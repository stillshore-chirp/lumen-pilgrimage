import {
  BufferGeometry, Float32BufferAttribute, Matrix4, Mesh, ShaderMaterial, Vector3,
  type PerspectiveCamera,
} from 'three';

// Half angles in radians. These are presentation choices, not clinical thresholds.
const INNER_ANGLE = 28 * Math.PI / 180;
const OUTER_ANGLE = 48 * Math.PI / 180;
const ATTACK_SECONDS = 0.12;
const RELEASE_SECONDS = 0.2;
const HIDDEN_STRENGTH = 0.001;

/** A head-oriented angular mask, evaluated using each XR eye's actual projection. */
export class ImmersiveVignette {
  readonly object: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly worldForward = new Vector3(0, 0, -1);
  private readonly eyeForward = new Vector3(0, 0, -1);
  private readonly inverseProjection = new Matrix4();
  private strength = 0;
  private disposed = false;

  constructor() {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    geometry.setDrawRange(0, 0);
    const material = new ShaderMaterial({
      uniforms: {
        inverseEyeProjection: { value: this.inverseProjection },
        eyeForward: { value: this.eyeForward },
        strength: { value: 0 },
        innerCosine: { value: Math.cos(INNER_ANGLE) },
        outerCosine: { value: Math.cos(OUTER_ANGLE) },
      },
      vertexShader: /* glsl */`
        uniform mat4 inverseEyeProjection;
        varying vec4 eyePoint;
        void main() {
          eyePoint = inverseEyeProjection * vec4(position.xy, 0.0, 1.0);
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */`
        uniform vec3 eyeForward;
        uniform float strength;
        uniform float innerCosine;
        uniform float outerCosine;
        varying vec4 eyePoint;
        void main() {
          vec3 ray = normalize(eyePoint.xyz / eyePoint.w);
          float cosine = dot(ray, eyeForward);
          float edge = 1.0 - smoothstep(outerCosine, innerCosine, cosine);
          gl_FragColor = vec4(0.0, 0.0, 0.0, strength * edge);
        }
      `,
      transparent: true, depthTest: false, depthWrite: false, toneMapped: false, fog: false,
    });
    // Capture materials must never replace this presentation shader.
    material.allowOverride = false;
    this.object = new Mesh(geometry, material);
    this.object.name = 'immersive-locomotion-vignette';
    this.object.renderOrder = 9000;
    this.object.frustumCulled = false;
    this.object.visible = false;
    this.object.raycast = () => {};
    this.object.onBeforeRender = (renderer, scene, camera) => {
      const target = renderer.getRenderTarget();
      const xrTarget = target !== null && 'isXRRenderTarget' in target && target.isXRRenderTarget === true;
      const eye = renderer.xr.getCamera().cameras.some(view => view === camera);
      // Three r184 supplies the real eye camera here, after setting its viewport.
      // A zero draw range also protects nested/capture renders whose list already contains this mesh.
      const present = !this.disposed && this.strength > 0 && renderer.xr.enabled && renderer.xr.isPresenting
        && eye && xrTarget && scene.overrideMaterial === null;
      geometry.setDrawRange(0, present ? 3 : 0);
      if (!present) return;
      this.inverseProjection.copy(camera.projectionMatrixInverse);
      this.eyeForward.copy(this.worldForward).transformDirection(camera.matrixWorldInverse);
      // The material is shared by both eyes; upload changed uniforms for every draw.
      material.uniformsNeedUpdate = true;
    };
  }

  /** moving is accepted artificial locomotion, excluding physical head tracking. */
  update(dt: number, enabled: boolean, moving: boolean, viewer: PerspectiveCamera): void {
    if (this.disposed) return;
    if (!enabled) { this.reset(); return; }
    viewer.getWorldDirection(this.worldForward);
    const seconds = Number.isFinite(dt) ? Math.max(0, dt) : 0;
    const target = moving ? 1 : 0;
    const timeConstant = moving ? ATTACK_SECONDS : RELEASE_SECONDS;
    this.strength = target + (this.strength - target) * Math.exp(-seconds / timeConstant);
    if (!moving && this.strength < HIDDEN_STRENGTH) this.strength = 0;
    this.object.material.uniforms.strength.value = this.strength;
    this.object.visible = this.strength > 0;
    this.object.geometry.setDrawRange(0, this.object.visible ? 3 : 0);
  }

  /** Session, tracking, menu and world transitions discard the fade immediately. */
  reset(): void {
    this.strength = 0;
    this.object.material.uniforms.strength.value = 0;
    this.object.visible = false;
    this.object.geometry.setDrawRange(0, 0);
  }

  dispose(): void {
    if (this.disposed) return;
    this.reset(); this.disposed = true;
    this.object.removeFromParent();
    this.object.onBeforeRender = () => {};
    this.object.geometry.dispose(); this.object.material.dispose();
  }
}
