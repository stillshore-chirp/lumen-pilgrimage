import type { WebXRManager } from 'three';

// Use runtime-recommended XR dimensions for both qualities. Desktop DPR is separate.
export const IMMERSIVE_FRAMEBUFFER_SCALE = 1;
// Request the runtime's minimum supported foveation for either quality.
// A runtime may ignore this request; world detail budgets remain separate.
const foveation = { light: 0, high: 0 } as const;

export function applyImmersiveRenderQuality(xr: WebXRManager, quality: keyof typeof foveation): void {
  xr.setFoveation(foveation[quality]);
}

/** Layer dimensions are fixed at session creation; never queue a resize while active or starting. */
export function prepareImmersiveFramebuffer(xr: WebXRManager): boolean {
  if (xr.isPresenting || xr.getSession() !== null) return false;
  xr.setFramebufferScaleFactor(IMMERSIVE_FRAMEBUFFER_SCALE);
  return true;
}
