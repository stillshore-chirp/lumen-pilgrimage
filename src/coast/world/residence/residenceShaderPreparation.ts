import { type Camera, type Scene, type WebGLRenderer } from 'three';
import { SceneShaderPreparation } from '../../SceneShaderPreparation';

export class ResidenceShaderPreparation {
  private readonly preparation: SceneShaderPreparation;

  constructor(private readonly renderer: WebGLRenderer, scene: Scene) {
    this.preparation = new SceneShaderPreparation(renderer, scene);
  }

  get state(): 'pending' | 'ready' | 'failed' {
    const state = this.preparation.state;
    // Session end retires the queue; ordinary callbacks prepare the next entry normally.
    return state === 'cancelled' ? 'pending' : state === 'disposed' ? 'failed' : state;
  }
  get pending(): boolean { return this.state === 'pending'; }
  reset(): void { this.preparation.reset(); }
  advance(camera: Camera): void {
    // Preserve the existing no-KHR contract: flat entry preparation is authoritative,
    // and this adapter starts no potentially blocking status work while presenting.
    if (this.renderer.xr.isPresenting && !this.preparation.coverage.parallel) return;
    if (this.preparation.state === 'cancelled') this.preparation.reset();
    this.preparation.advance(camera);
  }
  dispose(): void { this.preparation.dispose(); }
}
