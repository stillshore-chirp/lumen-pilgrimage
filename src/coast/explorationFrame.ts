import type { PerspectiveCamera } from 'three';

interface FrameStages {
  previous(): number;
  begin(now: number, dt: number): boolean;
  view(frame: XRFrame | undefined, dt: number, frameSeconds: number, immersive: boolean): PerspectiveCamera;
  update(viewer: PerspectiveCamera, immersive: boolean, now: number, frame?: XRFrame): void;
  draw(viewer: PerspectiveCamera, immersive: boolean): void;
  mirror(frame: XRFrame): void;
  prepare(viewer: PerspectiveCamera, immersive: boolean): void;
}

/** Use one viewer per frame. Posture sees the full interval, physics and
 * animation use the bounded step. Deferred work follows both visible outputs. */
export function createExplorationFrame(stages: FrameStages) {
  return (now: number, frame?: XRFrame): void => {
    const previous = stages.previous();
    const seconds = previous === 0 ? 0 : Math.max(0, (now - previous) / 1000);
    const dt = Math.min(seconds, .05);
    const immersive = stages.begin(now, dt);
    const viewer = stages.view(frame, dt, seconds, immersive);
    stages.update(viewer, immersive, now, frame);
    stages.draw(viewer, immersive);
    if (immersive && frame) stages.mirror(frame);
    stages.prepare(viewer, immersive);
  };
}
