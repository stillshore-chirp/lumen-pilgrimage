import type { CoastNavigation } from '../../CoastControls';

export const SIDEREAL_LABEL = '星渦の大広間';
export const SIDEREAL_FOV = 48;
export const SIDEREAL_SPAWN = { x: 8, z: 0, yaw: 0, pitch: 0.31252603 } as const;

// Shared by the side-vault frames and their projected light on the nave.
export const CLERESTORY = {
  first: -46,
  pitch: 12,
  count: 7,
  recess: 42.42,
  sill: 16.1,
  spring: 27.8,
  radius: 4.08,
  pane: 0.71,
  course: 0.92,
  lead: 0.34,
} as const;

export const HALL = {
  arch: 30,
  spring: 36,
  front: -60,
  pierBack: -53,
  pierFace: -61,
  // The inner order and its projecting shelves stay behind the flight plane.
  reveal: { centre: -56.02, spacing: 2.44, radius: 0.815, span: 7.62 },
  wall: 46,
  rear: 34,
  rearTrim: 33.24,
  gallery: 33,
  cross: 24,
  rise: 4.8,
  stairFoot: 23,
  stairHalfWidth: 3,
  steps: 30,
  stairs: [-39, -11, 15],
  inner: 18,
  outer: 28,
  terrace: -76,
  rail: 1.12,
  flightWidth: 140,
  flightFront: -260,
  flightTop: 45,
  sources: [
    [-21, -5, -88],
    [21, -5, -88],
    [0, 16, -190],
  ],
  sideLamps: [-48, -30, -24, -18, -6, 0, 6, 21],
  sidePillars: [-51, -48, -45, -42, -36, -33, -30, -27, -24, -21, -18, -15, -7, -4, -1, 2, 5, 8, 11, 19, 22, 25],
  pillarX: 35,
  pillarRadius: 0.68,
  rearColumns: [9.14, 16.24, 23.34, 30.44, 37.54],
} as const;

export const SIDEREAL_DESTINATIONS = [
  { id: 'nave', label: '大広間の撮影点', ...SIDEREAL_SPAWN },
  { id: 'rim', label: '大アーチの下', x: 0, z: -57, yaw: 0, pitch: 0.24 },
  { id: 'gallery', label: '東の回廊', x: 38, z: -10, floorY: HALL.rise, yaw: 1.02, pitch: 0.1 },
  { id: 'west', label: '西の離着陸テラス', x: -23.5, z: -70, yaw: -0.18, pitch: 0.12 },
  { id: 'east', label: '東の離着陸テラス', x: 23.5, z: -70, yaw: 0.18, pitch: 0.12 },
] as const;

const h = HALL;
const margin = 0.32;
export function onTerrace(x: number, z: number): boolean {
  const u = Math.abs(x);
  return u >= h.inner + margin && u <= h.outer - margin && z >= h.terrace + margin && z <= h.front - margin;
}

export function siderealFloor(x: number, z: number): number | undefined {
  const u = Math.abs(x);
  if (z < h.terrace || z > h.rear || u > h.wall) return;
  if (z < h.front) return u >= h.inner && u <= h.outer ? 0 : undefined;
  if (z < h.pierBack && u > h.arch) return;
  if (z >= h.cross || u >= h.gallery) return h.rise;
  if (u > h.stairFoot && h.stairs.some((s) => Math.abs(z - s) <= h.stairHalfWidth)) {
    return (h.rise * (u - h.stairFoot)) / (h.gallery - h.stairFoot);
  }
  return 0;
}

export function siderealBlocked(x: number, z: number): boolean {
  const u = Math.abs(x);
  if (u > h.wall - 0.84 || z > h.rearTrim - margin || z < h.terrace + margin) return true;
  if (z > h.rear - 3.6 && h.rearColumns.some((p) => Math.abs(u - p) < 1.56)) return true;
  if (z < h.front + margin && (u < h.inner + margin || u > h.outer - margin)) return true;
  if (z < h.pierBack + margin && u > h.arch - margin) return true;
  if (u > h.arch && u < 36.22 && z < h.pierBack + 1.65) return true;
  if (Math.abs(z + 57) < 3.2 && u > 28.18) return true;
  if (
    Math.abs(u - h.pillarX) < h.pillarRadius + margin &&
    h.sidePillars.some((s) => Math.hypot(s - z, u - h.pillarX) < h.pillarRadius + margin)
  )
    return true;
  if (u >= h.stairFoot - margin && u < h.gallery + margin) {
    for (const s of h.stairs) {
      const d = Math.abs(z - s);
      if (d < h.stairHalfWidth - margin) return false;
      if (d <= h.stairHalfWidth + margin) return true;
    }
  }
  return (
    (Math.abs(u - h.gallery) < margin && z < h.cross + margin) ||
    (u < h.gallery + margin && Math.abs(z - h.cross) < margin)
  );
}

// The flying volume opens only beyond the facade. A return requires real stone underfoot.
export function siderealFlightBlocked(x: number, z: number, y: number, radius: number): boolean {
  const u = Math.abs(x);
  if (u > h.flightWidth - radius || z < h.flightFront + radius || y > h.flightTop - radius) return true;
  if (z > h.front - radius) return true;
  // Allow for the projecting cornice and the arch mouldings, even on diagonal approaches.
  if (z > h.pierFace - 3.5 - radius && Math.hypot(u, Math.max(0, y - h.spring)) > h.arch - 1.3 - radius) {
    return true;
  }
  if (onTerrace(x, z)) return y < radius;
  return y < h.rail + radius;
}

export const siderealNavigation = {
  bounds: { minX: -h.flightWidth, maxX: h.flightWidth, minZ: h.flightFront, maxZ: h.rear },
  spawn: SIDEREAL_SPAWN,
  groundHeight: siderealFloor,
  blocksWalking: siderealBlocked,
  blocksFlight: siderealFlightBlocked,
  flightCeiling: h.flightTop,
  walkSpeed: 4.4,
  ceilingHeight: (_x: number, z: number) => (z < h.front ? h.flightTop : h.spring),
  flightUnavailable: (x: number, z: number) =>
    onTerrace(x, z) ? undefined : '自由飛行の切替は左右の離着陸テラスで行えます。',
} satisfies CoastNavigation;
