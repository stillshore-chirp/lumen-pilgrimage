import type { CoastNavigation } from '../../CoastControls';
import {
  CINEMA_BOUNDS, CINEMA_CEILING_BAFFLES, CINEMA_DESTINATIONS,
  CINEMA_ROOM_HEIGHT, CINEMA_SCREEN, cinemaGroundHeight,
} from './cinemaLayout';
import { cinemaSpeakerEquipmentBlocked } from './cinemaSpeakerGeometry';
import { CINEMA_RETURN_COFFER_BOXES, CINEMA_VENTILATION_PARTS, cinemaVentilationBlocked } from './cinemaVentilation';

const ceilingPanels = [...CINEMA_CEILING_BAFFLES, ...CINEMA_RETURN_COFFER_BOXES,
  ...CINEMA_VENTILATION_PARTS.map(part => part.box)];
const ceilingEdgeClearance = .22;

export const cinemaNavigation: CoastNavigation = {
  bounds: CINEMA_BOUNDS,
  spawn: CINEMA_DESTINATIONS[0],
  groundHeight: cinemaGroundHeight,
  blocksWalking: (_x, z) => z < CINEMA_SCREEN.z + .58,
  blocksFlight: (x, z, eyeY?: number, clearance = .25) => z < CINEMA_SCREEN.z + .58
    || (eyeY !== undefined && (cinemaSpeakerEquipmentBlocked(x, eyeY, z, clearance)
      || cinemaVentilationBlocked(x, eyeY, z, clearance))),
  flightCeiling: CINEMA_ROOM_HEIGHT,
  ceilingHeight(x, z) {
    let ceiling = CINEMA_ROOM_HEIGHT;
    for (const [cx, y, cz, width, height, depth] of ceilingPanels) {
      if (Math.abs(x - cx) < width / 2 + ceilingEdgeClearance
        && Math.abs(z - cz) < depth / 2 + ceilingEdgeClearance) {
        ceiling = Math.min(ceiling, y - height / 2);
      }
    }
    return ceiling;
  },
  walkSpeed: 3.2,
};
