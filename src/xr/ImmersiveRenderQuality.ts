import type { WebXRManager } from 'three';

// Use runtime-recommended XR dimensions for both qualities. Desktop DPR is separate.
export const IMMERSIVE_FRAMEBUFFER_SCALE = 1;
const foveation = { light: .50, high: 0 } as const;

export function applyImmersiveRenderQuality(xr: WebXRManager, quality: keyof typeof foveation): void {
  xr.setFoveation(foveation[quality]);
}

/** Layer dimensions are fixed at session creation; never queue a resize while active or starting. */
export function prepareImmersiveFramebuffer(xr: WebXRManager): boolean {
  if (xr.isPresenting || xr.getSession() !== null) return false;
  xr.setFramebufferScaleFactor(IMMERSIVE_FRAMEBUFFER_SCALE);
  return true;
}
