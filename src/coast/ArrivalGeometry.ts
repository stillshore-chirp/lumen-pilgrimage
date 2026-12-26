import { Frustum, Matrix4, Mesh, MeshBasicMaterial, Scene, WebGLRenderTarget,
  type BufferGeometry, type Camera, type WebGLRenderer } from 'three';
import { restoreRendererCaptureState, saveRendererCaptureState } from './world/PlanarReflectionPass';

/** r184 projectObject updates geometry attributes before checking material.visible.
 * Borrow large static meshes, without touching their hierarchy or running any
 * material, water reflection, shadow or simulation callback. Indices and instance
 * attributes stay on the normal first-use path. */
export class ArrivalGeometry {
  private readonly scene = new Scene();
  private readonly material = new MeshBasicMaterial({ visible: false });
  private readonly target = new WebGLRenderTarget(1, 1, { depthBuffer: false });
  private readonly queue: BufferGeometry[];

  constructor(source: Scene, private readonly camera: Camera) {
    const frustum = new Frustum().setFromProjectionMatrix(
      new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    const large = new Map<BufferGeometry, number>();
    source.traverseVisible(object => {
      if (!(object instanceof Mesh) || large.has(object.geometry)) return;
      const geometry: BufferGeometry = object.geometry;
      const bytes = Object.values(geometry.attributes).reduce((sum, attr) => sum + attr.array.byteLength, 0);
      if (bytes >= 64 * 1024 && object.layers.test(camera.layers)
        && (!object.frustumCulled || frustum.intersectsObject(object))) large.set(geometry, bytes);
    });
    let remaining = 64 * 1024 * 1024;
    this.queue = [...large.entries()].sort((a, b) => b[1] - a[1]).filter(([, bytes]) => {
      if (bytes > remaining) return false;
      remaining -= bytes;
      return true;
    }).map(([geometry]) => geometry).reverse();
  }

  get pending(): boolean { return this.queue.length > 0; }

  advance(renderer: WebGLRenderer): void {
    const geometry = this.queue.pop();
    if (!geometry) return;
    const state = saveRendererCaptureState(renderer);
    const needsUpdate = renderer.shadowMap.needsUpdate;
    const proxy = new Mesh(geometry, this.material);
    proxy.frustumCulled = false;
    proxy.layers.mask = this.camera.layers.mask;
    this.scene.add(proxy);
    try {
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = renderer.shadowMap.needsUpdate = false;
      renderer.setRenderTarget(this.target);
      renderer.render(this.scene, this.camera);
    } finally {
      this.scene.clear();
      renderer.shadowMap.needsUpdate = needsUpdate;
      restoreRendererCaptureState(renderer, state);
    }
  }

  dispose(): void {
    this.queue.length = 0;
    this.material.dispose();
    this.target.dispose();
  }
}
