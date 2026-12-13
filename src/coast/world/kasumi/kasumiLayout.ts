import type { CoastNavigation } from '../../CoastControls';

// Plans use upstream chainage s in metres. Only the scene and controls use Z = -s.
export const KASUMI_LABEL = '水都・霞ノ宮';
export const KASUMI_FOV = 40;
export const TOWN = {
  halfWidth: 39,
  south: -18,
  north: 244,
  quay: 2.3,
  portal: 172,
  stairs: [114, 146, 178],
  run: 18,
  rise: 6,
  steps: 40,
  arch: { s: 100, west: -14, east: 17, half: 2.5, rise: 4 },
  landing: { s: -1.7, half: 3.3 },
  gate: { s: 207, x: 2.7, half: 11, top: 29 },
  door: 1.52,
  lintel: 2.65,
  ceiling: 3.55,
  ring: { x: -45, y: 148, s: 420, r: 63 },
} as const;
const t = TOWN;
export const KASUMI_DESTINATIONS = [
  { id: 'wharf', label: '見晴らし橋の撮影点', x: 0, z: 0, yaw: 0, pitch: 0.075 },
  { id: 'tea', label: '花見茶屋', x: 8, z: -10, yaw: -Math.PI / 2, pitch: -0.055 },
  { id: 'arc', label: '朱の太鼓橋', x: 1.5, z: -100, yaw: Math.PI, pitch: -0.095 },
  { id: 'bell', label: '鐘楼を望む踊り場', x: -18, z: -139, yaw: -1.57, pitch: 0.49 },
  { id: 'gate', label: '大鳥居の参道', x: t.gate.x, z: -175, yaw: 0, pitch: 0.561 },
  { id: 'prayer', label: '奥の拝所', x: t.gate.x, z: -229, yaw: Math.PI, pitch: 0.05 },
] as const;

export function bank(side: number, s: number) {
  const mix = Math.min(1, Math.max(0, (s - 20) / 56));
  return side < 0 ? -16 + mix * 2 : 4 + mix * 13;
}
export function street(s: number) {
  let y: number = t.quay;
  for (const start of t.stairs) y += t.rise * Math.min(1, Math.max(0, (s - start) / t.run));
  return y;
}
export function bridge(x: number) {
  const { west, east, rise } = t.arch;
  const u = (x - west) / (east - west);
  return t.quay + 4 * rise * u * (1 - u);
}

export interface House {
  readonly kind: 'tea' | 'silk' | 'paper' | 'boat' | 'bath' | 'inn' | 'wares' | 'books' | 'bell' | 'shrine';
  readonly name: string;
  readonly side: number;
  readonly x: number;
  readonly s: number;
  readonly span: number;
  readonly depth: number;
  readonly levels: number;
  readonly through: boolean;
}
type Lot = readonly [House['kind'], string, number, number, number, number, number, number, boolean];
const lots: readonly Lot[] = [
  ['boat', '櫂の蔵', -1, -23, -9, 13, 10, 2, true],
  ['inn', '川千鳥', -1, -21, 10, 15, 12, 3, false],
  ['paper', '花灯', -1, -21, 29, 13, 10, 1, true],
  ['tea', '桜桟敷', -1, -21, 48, 14, 11, 1, true],
  ['wares', '青磁堂', -1, -23, 64, 10, 10, 2, false],
  ['inn', '月見楼', -1, -21, 80, 15, 12, 2, true],
  ['books', '舟文庫', -1, -22, 103, 15, 10, 5, true],
  ['silk', '紫苑', -1, -21, 139, 10, 11, 2, true],
  ['bath', '石の湯', -1, -21, 171, 10, 12, 1, false],
  ['paper', '結び処', -1, -20, 211, 15, 11, 2, true],
  ['tea', '雲居', -1, -22, 232, 13, 11, 1, false],
  ['silk', '錦蔵', 1, 11, -9, 13, 11, 2, true],
  ['tea', '花見茶屋', 1, 10, 10, 14, 11, 2, true],
  ['books', '絵巻処', 1, 14, 29, 13, 12, 2, false],
  ['bath', '紅葉湯', 1, 18, 47, 14, 11, 3, false],
  ['paper', '灯市', 1, 21, 66, 14, 11, 2, true],
  ['wares', '釉薬房', 1, 23, 84, 13, 10, 3, true],
  ['inn', '橋の宿', 1, 23, 104, 14, 11, 2, true],
  ['bell', '時の楼', 1, 23, 139, 10, 11, 2, true],
  ['boat', '水守', 1, 23, 171, 10, 10, 1, true],
  ['inn', '参集所', 1, 24, 211, 15, 10, 2, true],
  ['wares', '神酒蔵', 1, 22, 232, 13, 11, 1, true],
  ['shrine', '石環の拝所', 0, t.gate.x, 224, 23, 14, 1, false],
];
export const HOUSES: readonly House[] = lots.map(([kind, name, side, x, s, span, depth, levels, through]) => ({
  kind,
  name,
  side,
  x,
  s,
  span,
  depth,
  levels,
  through,
}));
// Elevated gallery between the library's south balcony and the hillside storehouse.
export const GALLERY = { west: -42.18, east: -22.6, deck: 18.22, s: 94.75 };
export const BELL = HOUSES.find((h) => h.kind === 'bell')!;
export const CHIME = HOUSES.find((h) => h.name === '花見茶屋')!;
export const CHIME_POSITION = { x: CHIME.x - 0.697, s: CHIME.s - 1.32, height: 2.823 };
export function interiorAt(x: number, s: number) {
  return HOUSES.find((h) => {
    const u = h.side ? s - h.s : x - h.x,
      v = h.side ? h.side * (x - h.x) : s - h.s;
    return Math.abs(u) < h.span / 2 && v > 0 && v < h.depth;
  });
}
export const gatePillars = [t.gate.x - t.gate.half, t.gate.x + t.gate.half];

export function floorFinish(x: number, z: number) {
  const s = -z;
  if (interiorAt(x, s)) return 'wood';
  if (s >= t.portal || t.stairs.some((start) => s >= start && s < start + t.run)) return 'stone';
  if (x > bank(-1, s) - 2.7 && x < bank(1, s) + 2.7) return 'wood';
  return 'stone';
}

export function townFloor(x: number, z: number) {
  const s = -z;
  if (Math.abs(x) > t.halfWidth || s < t.south || s > t.north) return;
  if (s >= t.portal || x <= bank(-1, s) || x >= bank(1, s)) return street(s);
  if (Math.abs(s - t.arch.s) <= t.arch.half) return bridge(x);
  if (Math.abs(s - t.landing.s) <= t.landing.half) return t.quay;
  return;
}

// Keep the planting pits and heavy lantern bases out of all body and head paths.
export const BANK_TREES = [
  [-1, 6, 4, 0],
  [-1, 39, 5.65, 1],
  [-1, 58, 4.2, 0],
  [-1, 73, 3.5, 0],
  [-1, 94, 3, 1],
  [-1, 110, 4.1, 0],
  [-1, 151, 3.3, 1],
  [-1, 168, 3.1, 0],
  [1, 6, 4.5, 0],
  [1, 11, 2.05, 0],
  [1, 53, 3.4, 0],
  [1, 78, 6.1, 1],
  [1, 93, 3.7, 0],
  [1, 126, 3, 0],
  [1, 156, 4, 1],
].map(([side, s, size, flower]) => ({ side, x: bank(side, s) + side * 0.83, s, size, flower }));
export const BANK_LAMPS = [-1, 1].flatMap((side) =>
  [-12, -7, 8, 14, 20, 25, 32, 37, 44, 50, 56, 63, 70, 76, 83, 89, 96, 105, 113, 123, 133, 144, 154, 164, 170]
    .filter((s) => !BANK_TREES.some((tree) => tree.side === side && Math.abs(tree.s - s) < 1.9))
    .map((s) => {
      const roof = [8, 14, 20, 25].includes(s);
      // For the roofed lanterns include the diagonal to the upturned eaves.
      return { side, x: bank(side, s) + side * 0.34, s, roof, clearance: roof ? 1.21 : 0.86 };
    }),
);
export const BRONZE_STANDARD = { x: bank(1, 11.79) + 0.34, s: 11.79, clearance: 0.83 };
export const COURTS = [-1, 1].map((side) => ({ x: t.gate.x + 14 * side, s: 216 }));
export const GARDENS = [
  ...t.stairs.flatMap((start) =>
    (start === 178 ? [-28, -11, 12, 28] : [-28, 28]).map((x) => ({ x, s: start + 9, a: 2.35, b: 8, steps: true })),
  ),
  { x: 28, s: -2, a: 3.45, b: 11, steps: false },
  { x: 29.7, s: 29, a: 1.6, b: 6.7, steps: false },
  { x: -11, s: 234, a: 1.45, b: 6.3, steps: false },
  { x: 17, s: 234, a: 1.73, b: 5.6, steps: false },
];
const margin = 0.42;
export function townBlocked(x: number, z: number) {
  const s = -z;
  if (Math.abs(x) > t.halfWidth - margin || s < t.south + margin || s > t.north - margin) return true;
  if (
    s < t.portal + margin &&
    x > bank(-1, s) - margin &&
    x < bank(1, s) + margin &&
    Math.abs(s - t.arch.s) > t.arch.half - margin &&
    Math.abs(s - t.landing.s) > t.landing.half - margin
  )
    return true;
  if (Math.hypot(x - BRONZE_STANDARD.x, s - BRONZE_STANDARD.s) < BRONZE_STANDARD.clearance) return true;
  if (BANK_TREES.some((tree) => Math.abs(tree.s - s) < 1 && Math.hypot(x - tree.x, s - tree.s) < 0.99)) return true;
  if (
    BANK_LAMPS.some(
      (lamp) => Math.abs(lamp.s - s) < lamp.clearance && Math.hypot(x - lamp.x, s - lamp.s) < lamp.clearance,
    )
  )
    return true;
  if (GARDENS.some((p) => Math.abs(p.x - x) < p.a + margin && Math.abs(p.s - s) < p.b + margin)) return true;
  if (COURTS.some((p) => Math.abs(p.x - x) < 1.44 && Math.abs(p.s - s) < 1.94)) return true;
  if (gatePillars.some((px) => Math.hypot(x - px, s - t.gate.s) < 2.22)) return true;
  for (const h of HOUSES) {
    const u = Math.abs(h.side ? s - h.s : x - h.x),
      v = h.side ? h.side * (x - h.x) : s - h.s;
    if (u > h.span / 2 + margin || v < -margin || v > h.depth + margin) continue;
    if (u >= h.span / 2 - margin) return true;
    if (u > t.door - margin && (v < margin || v > h.depth - margin)) return true;
    if (!h.through && v > h.depth - margin) return true;
  }
  return false;
}

function ceilingHeight(x: number, z: number) {
  const s = -z;
  if (Math.abs(x) > t.halfWidth - 1.55) return street(s) + 2.09;
  for (const h of HOUSES) {
    const u = Math.abs(h.side ? s - h.s : x - h.x),
      v = h.side ? h.side * (x - h.x) : s - h.s;
    if (u > h.span / 2 + 1.5 || v < -1.5 || v > h.depth + 1.5) continue;
    const doorway = u < t.door && Math.min(Math.abs(v), Math.abs(v - h.depth)) < (h === CHIME ? 0.93 : 0.46);
    if (v < 0 && Math.abs(u - 2.1) < 0.73 && v > -1.15) return street(h.s) + 2.27;
    return street(h.s) + (doorway ? t.lintel - 0.26 : t.ceiling - 0.32);
  }
  return Infinity;
}
export const kasumiNavigation = {
  spawn: KASUMI_DESTINATIONS[0],
  bounds: { minX: -t.halfWidth, maxX: t.halfWidth, minZ: -t.north, maxZ: -t.south },
  groundHeight: townFloor,
  blocksWalking: townBlocked,
  ceilingHeight,
  allowFlight: false,
  walkSpeed: 4.7,
} satisfies CoastNavigation;
