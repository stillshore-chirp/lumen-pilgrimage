import type { CoastNavigation, CoastPose } from '../../CoastControls';
import type { OverlookContactGeometry } from './overlookContactGeometry';
import { blocksPavilionFlight } from './overlookPavilionPlan';
import { DECK_LEVEL, type OverlookSurfaceHeight } from './overlookTerrain';
import { overlookStairClearance, overlookStairSupport } from './overlookUpperDeck';

/** No horizontal or altitude limit: only authored terrain and finite structures constrain movement. */
export function createOverlookNavigation(surfaceHeight: OverlookSurfaceHeight,
  geometry: OverlookContactGeometry, spawn: CoastPose): CoastNavigation {
  const supportAt = (x: number, z: number, limit: number): number | undefined => {
    const ground = surfaceHeight(x, z), stair = overlookStairSupport(x, z);
    // The same continuous stair profile used before the exploration expansion
    // avoids turning each visible riser into a frame-rate-dependent obstacle.
    const structure = stair !== undefined && limit >= DECK_LEVEL - 0.05 && stair <= limit + 0.20
      ? stair : geometry.supportAt(x, z, limit);
    if (ground === undefined) return structure;
    return structure === undefined ? ground : Math.max(ground, structure);
  };
  const blocksHead = (x: number, y: number, z: number, radius: number): boolean =>
    blocksPavilionFlight(x, z, y - DECK_LEVEL, radius) || geometry.blocksSphere(x, y, z, radius);
  return {
    spawn, groundHeight: surfaceHeight, supportAt,
    blocksWalking(x, z, foot, previousFoot, bodyHeight = 1.65) {
      const stair = overlookStairClearance(x, z);
      // The continuous support crosses visible 164 mm risers. The body radius
      // reaches the following tread before its centre, so exclude that tread's
      // low face within the authored stair only; its guards remain solid.
      // On a shallow descent into a paving joint, the capsule overlaps the tile
      // it is leaving. Keep that previous support below the floor-ignore plane.
      // Controls already retain the old physical foot across larger drops.
      const floor = Math.max(foot, previousFoot ?? foot);
      const ignoreBelow = stair !== undefined && Math.abs(foot - stair) < 0.25 ? stair + 0.24 : floor + 0.01;
      return geometry.blocksBody(x, z, foot, bodyHeight, ignoreBelow);
    },
    blocksFlight: (x, z, y, radius) => blocksHead(x, y, z, radius),
    blocksHead,
  };
}
