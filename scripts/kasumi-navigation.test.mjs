import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PerspectiveCamera, Vector3 } from 'three';
import {
  TOWN as t,
  HOUSES,
  CHIME_POSITION,
  BANK_LAMPS,
  COURTS,
  GARDENS,
  BANK_TREES,
  KASUMI_DESTINATIONS,
  KASUMI_FOV,
  bridge,
  bank,
  street,
  gatePillars,
  interiorAt,
  floorFinish,
  kasumiNavigation as nav,
} from '../src/coast/world/kasumi/kasumiLayout.ts';

function walk(waypoints) {
  let height;
  for (let k = 1; k < waypoints.length; k++) {
    const [ax, as] = waypoints[k - 1],
      [bx, bs] = waypoints[k];
    const count = Math.ceil(Math.hypot(bx - ax, bs - as) * 10);
    for (let i = 0; i <= count; i++) {
      const x = ax + ((bx - ax) * i) / count,
        s = as + ((bs - as) * i) / count;
      const y = nav.groundHeight(x, -s);
      assert.ok(Number.isFinite(y) && !nav.blocksWalking(x, -s), `blocked at ${x}, ${s}`);
      assert.ok(nav.ceilingHeight(x, -s) - y > 1.9);
      if (height !== undefined) assert.ok(Math.abs(y - height) < 0.06);
      height = y;
    }
  }
}
test('all landings have support and the lens frames the bridge, gate and ring', () => {
  for (const p of KASUMI_DESTINATIONS) {
    assert.ok(Number.isFinite(nav.groundHeight(p.x, p.z)));
    assert.ok(!nav.blocksWalking(p.x, p.z));
  }
  const cam = new PerspectiveCamera(KASUMI_FOV, 184 / 103, 0.08, 1800);
  cam.position.set(nav.spawn.x, t.quay + 1.65, nav.spawn.z);
  cam.rotation.x = nav.spawn.pitch;
  cam.updateMatrixWorld();
  for (const [x, y, s, px, py] of [
    [t.arch.west, t.quay, t.arch.s, 1153, 1032],
    [1.5, bridge(1.5), t.arch.s, 1506, 941],
    [t.gate.x, street(t.gate.s) + t.gate.top, t.gate.s, 1501, 504],
    [t.ring.x, t.ring.y, t.ring.s, 1235, 232],
  ]) {
    const p = new Vector3(x, y, -s).project(cam);
    assert.ok(Math.abs((1 + p.x) * 1472 - px) < 14 && Math.abs((1 - p.y) * 824 - py) < 18);
  }
});
test('return via the opposite bank with no gaps at three crossings and all stair heads', () => {
  walk([
    [0, 0],
    [7, 0],
    [7, 10],
    [35, 10],
    [35, 38],
    [13, 38],
    [20, 69],
    [20, 100],
    [-18, 100],
    [-18, 103],
    [-35, 103],
    [-35, 112],
    [-18, 112],
    [-18, 175],
    [2.7, 175],
    [2.7, 230],
    [2.7, 220],
    [19, 220],
    [19, 78],
    [13, 42],
    [7, 13],
    [7, -1],
    [-19, -1],
    [-19, 112],
  ]);
  assert.equal(street(t.north), 20.3);
  assert.ok(!nav.allowFlight);
  for (const { x, s } of [...BANK_LAMPS, ...BANK_TREES, ...COURTS, ...GARDENS])
    for (const offset of [-0.24, 0, 0.24]) assert.ok(nav.blocksWalking(x + offset, -s));
  for (const x of gatePillars) assert.ok(nav.blocksWalking(x, -t.gate.s));
});
test('door clearances, back passages, solid walls and uninterrupted support within the shops', () => {
  assert.equal(HOUSES.length, 23);
  for (const h of HOUSES) {
    const at = (v, u = 0) => (h.side ? [h.x + v * h.side, h.s + u] : [h.x + u, h.s + v]);
    walk([at(-2), at(h.depth / 2), at(h.depth - 1), at(h.through ? h.depth + 1.5 : -2)]);
    assert.equal(interiorAt(...at(h.depth / 2)), h);
    for (const sign of [-1, 1]) {
      for (const [x, s] of [at(0, 2 * sign), at(h.depth / 2, (sign * h.span) / 2), at(h.depth, 2 * sign)])
        assert.ok(nav.blocksWalking(x, -s));
    }
    const [ax, as] = at(-0.5, 2.1);
    assert.ok(nav.ceilingHeight(ax, -as) <= street(h.s) + 2.27);
    const [x, s] = at(h.depth);
    assert.equal(nav.blocksWalking(x, -s), !h.through);
    assert.equal(street(h.s - h.span / 2), street(h.s + h.span / 2));
  }
});
test('walk beside and through the furniture on both sides without losing support', () => {
  for (const h of HOUSES) {
    const v = h.depth * 0.44,
      u = h.span / 2 - 0.64;
    const ends = [-u, u].map((q) => (h.side ? [h.x + h.side * v, h.s + q] : [h.x + q, h.s + v]));
    walk(ends);
    for (const [x, s] of ends) assert.equal(interiorAt(x, s), h);
  }
  const { x, s, height } = CHIME_POSITION;
  assert.ok(!nav.blocksWalking(x, -s));
  assert.ok(nav.ceilingHeight(x, -s) < street(s) + height - 0.35);
});
test('the footsteps follow timber decks, rooms and stone between them', () => {
  for (const [x, s] of [
    [0, 0],
    [1.5, 100],
    [15, 10],
    [-16, 86],
  ])
    assert.equal(floorFinish(x, -s), 'wood');
  for (const [x, s] of [
    [7, 10],
    [-18, 118],
    [20, 80],
    [2.7, 208],
  ])
    assert.equal(floorFinish(x, -s), 'stone');
});

test('no openings at channel edges, bridge corners or the outside of town', () => {
  for (let s = t.south; s < t.portal; s += 0.1) {
    if (Math.abs(s - t.arch.s) < t.arch.half || Math.abs(s - t.landing.s) < t.landing.half) continue;
    assert.equal(nav.groundHeight(0, -s), undefined);
    for (const side of [-1, 1]) assert.ok(nav.blocksWalking(bank(side, s) + side * 0.16, -s));
  }
  for (const [x, s] of [
    [0, 1.5],
    [0, 97.6],
    [0, 102.4],
    [0, 172.2],
    [39, 30],
    [-39, 130],
    [4, 244],
    [10, -18],
  ])
    assert.ok(nav.blocksWalking(x, -s));
});
