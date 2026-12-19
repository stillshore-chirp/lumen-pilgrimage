import { webGPUFrames } from '../../gpu/backend';
import {
  DepthTexture,
  DoubleSide,
  Matrix4,
  Mesh,
  MeshDepthMaterial,
  OrthographicCamera,
  RedFormat,
  Vector3,
  WebGLRenderTarget,
  type WebGLRenderer,
} from 'three';
import { restoreRendererCaptureState, saveRendererCaptureState } from '../PlanarReflectionPass';
import type { Fabric } from './fabric';

// The architecture and sun do not move. Project just the stationary fabric once,
// independently of the player's position and of which interiors happen to be drawn.
export function sunlight(city: Fabric) {
  const { scene, paint } = city;
  const camera = new OrthographicCamera(-84, 84, 148, -148, 2, 432);
  camera.up.set(0, 0, -1);
  const focus = new Vector3(0, 9, -111);
  camera.position.copy(focus).add(new Vector3(-0.32, 0.78, 0.55).multiplyScalar(225));
  camera.lookAt(focus);
  camera.updateMatrixWorld(true);
  paint.uniforms.sunMap.value = new Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const target = new WebGLRenderTarget(1536, 3072, {
    format: RedFormat,
    depthTexture: new DepthTexture(1536, 3072),
  });
  const depth = new MeshDepthMaterial({ side: DoubleSide, colorWrite: false });
  const interior = new Set(city.interiorDetails());
  const casters = new Set(
    scene.children.filter(
      (group) =>
        group.children.some((o) => o instanceof Mesh && o.geometry.hasAttribute('surface')) &&
        !interior.has(group) &&
        !group.userData.moving,
    ),
  );
  let previousBackend: boolean | undefined;
  let canvas: HTMLCanvasElement | undefined;
  const invalidate = () => {
    paint.uniforms.shadow.value = null;
  };
  function capture(renderer: WebGLRenderer) {
    if (!canvas) {
      canvas = renderer.domElement;
      canvas.addEventListener('webglcontextlost', invalidate);
      canvas.addEventListener('webglcontextrestored', invalidate);
    }
    if (webGPUFrames.has(renderer) !== previousBackend) {
      previousBackend = webGPUFrames.has(renderer);
      invalidate();
    }
    if (paint.uniforms.shadow.value || renderer.getContext().isContextLost()) return;
    const state = saveRendererCaptureState(renderer);
    const hidden = scene.children.filter((o) => o.visible && !casters.has(o));
    const original = scene.overrideMaterial;
    const previous = scene.onBeforeRender;
    try {
      scene.onBeforeRender = () => {};
      for (const o of hidden) o.visible = false;
      renderer.xr.enabled = false;
      renderer.shadowMap.autoUpdate = false;
      scene.overrideMaterial = depth;
      renderer.setRenderTarget(target);
      renderer.state.buffers.depth.setMask(true);
      renderer.clearDepth();
      renderer.render(scene, camera);
      paint.uniforms.shadow.value = target.depthTexture;
    } finally {
      scene.overrideMaterial = original;
      scene.onBeforeRender = previous;
      for (const o of hidden) o.visible = true;
      restoreRendererCaptureState(renderer, state);
    }
  }
  return {
    capture,
    dispose() {
      canvas?.removeEventListener('webglcontextlost', invalidate);
      canvas?.removeEventListener('webglcontextrestored', invalidate);
      invalidate();
      depth.dispose();
      target.dispose();
      casters.clear();
    },
  };
}
