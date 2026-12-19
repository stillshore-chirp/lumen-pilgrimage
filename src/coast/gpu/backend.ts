import type { Texture, WebGLRenderer, WebGLRenderTarget } from 'three';

export interface GPUFrame {
  copyScreen(texture: Texture): void;
  readMeter(target: WebGLRenderTarget, x: number): Promise<Uint8Array>;
}

// Render-to-texture and readback consumers must use the device that wrote the frame.
export const webGPUFrames = new WeakMap<WebGLRenderer, GPUFrame>();
