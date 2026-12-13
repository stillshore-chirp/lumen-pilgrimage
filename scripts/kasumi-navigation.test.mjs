import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { CanvasTexture, DoubleSide, Matrix4, OrthographicCamera, PerspectiveCamera, Vector3, Raycaster, Scene } from 'three';
import {
  TOWN as t,
  GALLERY,
  BRONZE_STANDARD,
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
  for (const { x, s } of [...BANK_TREES, ...COURTS, ...GARDENS])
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
    assert.equal(nav.ceilingHeight(ax, -as), street(h.s) + (t.ceiling - 0.32));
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
    // Sweep through the full depth of the shop, including counters, seats and small props.
    for (let depth = 0.54; depth < h.depth - 0.5; depth += 0.18) {
      for (let across = -u; across <= u; across += 0.18) {
        const [x, s] = h.side ? [h.x + h.side * depth, h.s + across] : [h.x + across, h.s + depth];
        assert.ok(!nav.blocksWalking(x, -s));
        assert.equal(nav.groundHeight(x, -s), street(h.s));
        assert.equal(nav.ceilingHeight(x, -s), street(h.s) + (t.ceiling - 0.32));
      }
    }
    walk(ends);
    for (const [x, s] of ends) assert.equal(interiorAt(x, s), h);
  }
  const { x, s } = CHIME_POSITION;
  assert.ok(!nav.blocksWalking(x, -s));
  assert.equal(nav.ceilingHeight(x, -s), street(s) + (t.ceiling - 0.32));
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

let builders;
async function loadBuilders() {
  if (builders) return builders;
  const root = new URL('../src/', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const local =
        context.parentURL?.startsWith(root) && specifier.startsWith('.') && !/\.(ts|js|json)$/.test(specifier);
      return nextResolve(local ? specifier + '.ts' : specifier, context);
    },
  });
  try {
    builders = {
      ...(await import('../src/coast/world/kasumi/fabric.ts')),
      ...(await import('../src/coast/world/kasumi/lampField.ts')),
      ...(await import('../src/coast/world/kasumi/streets.ts')),
      ...(await import('../src/coast/world/kasumi/carpentry.ts')),
      ...(await import('../src/coast/world/kasumi/machiya.ts')),
      ...(await import('../src/coast/world/kasumi/grove.ts')),
      ...(await import('../src/coast/world/kasumi/harbour.ts')),
      ...(await import('../src/coast/world/kasumi/sanctuary.ts')),
    };
    return builders;
  } finally {
    hooks.deregister();
  }
}
function buildModel(...parts) {
  const scene = new Scene(),
    city = new builders.Fabric(scene);
  for (const build of parts) build(city);
  city.finish();
  scene.updateMatrixWorld(true);
  // Check the inside faces as well, even when they would normally be culled.
  scene.traverse((o) => {
    if (o.isMesh) o.material.side = DoubleSide;
  });
  return scene;
}
test('distant details retain the lamp transform and restore full geometry for close and sun views', async () => {
  const { Fabric, Skin } = await loadBuilders();
  const scene = new Scene(), city = new Fabric(scene);
  const fittings = city.parcel('Fittings');
  for (let i = 0; i < 100; i++) {
    const lamp = i === 43;
    fittings.box(i / 100, 3, 3, 0.012, 1, 0.012, lamp ? 0xffaa57 : 0x434343, lamp ? Skin.Paper : Skin.Wood);
  }
  city.finish();
  const mesh = scene.getObjectByName('Fittings block');
  const camera = new PerspectiveCamera(), transform = new Matrix4();
  city.cull(new Vector3(0, 1, 200), false);
  mesh.onBeforeRender({}, scene, camera);
  assert.equal(mesh.count, 1);
  mesh.getMatrixAt(0, transform);
  assert.ok(Math.abs(transform.elements[12] - 0.43) < 1e-6);
  assert.equal(mesh.geometry.getAttribute('surface').getW(0), Skin.Paper);
  mesh.onAfterRender();
  assert.equal(mesh.count, 100);
  mesh.onBeforeRender({}, scene, new OrthographicCamera());
  assert.equal(mesh.count, 100);
  mesh.onAfterRender();
  city.cull(new Vector3(0, 1, -3), true);
  mesh.onBeforeRender({}, scene, camera);
  assert.equal(mesh.count, 100);
  mesh.onAfterRender();
});

test('the lantern volume distinguishes height, side, screen transmission and distant fire', async () => {
  const { bakeLamps } = await loadBuilders();
  const lamp = [9.375, 4.5, -10.5, 3, 1];
  const volume = bakeLamps([...lamp, 4.125, 4.5, -184.5, 9, -0.7]);
  const { width, height, depth, data } = volume.image;
  assert.ok(Math.max(width, height, depth) <= 256);
  const at = (x, y, s) => {
    const index = 4 * ((y * height + s + 16) * width + Math.floor((x + 48) / 0.75));
    const level = data[index + 3];
    return { level, dx: 2 * data[index] - level, dy: 2 * data[index + 1] - level };
  };
  const west = at(8.625, 4, 10);
  const inside = at(10.125, 4, 10);
  assert.ok(west.dx > 0 && inside.dx < 0);
  assert.ok(inside.level > 0 && inside.level < west.level * 0.32);
  assert.ok(at(9.375, 3, 10).dy > 0 && at(9.375, 5, 10).dy < 0);
  assert.equal(at(9.375, 12, 10).level, 0);
  assert.equal(at(4.125, 4, 184).level, 0);
  volume.dispose();
});

test('lamp roofs and supports stay outside the head path during a jump', async () => {
  const { buildStreets } = await loadBuilders();
  const scene = buildModel(buildStreets);
  for (const x of [-3.75, 6.75])
    for (const sign of [-1, 1]) {
      const s = t.arch.s + sign * 2.07;
      assert.ok(!nav.blocksWalking(x, -s));
      const ray = new Raycaster(new Vector3(x, bridge(x) + 3.15, -s), new Vector3(0, -1, 0), 0, 2.52);
      assert.equal(ray.intersectObjects(scene.children).length, 0, 'arch lamp over the deck');
    }
  // At crouching height the near plane must still clear the right rail caps.
  for (const s of [3.44, 8.96, 14.48]) {
    const x = 4.421;
    assert.ok(!nav.blocksWalking(x, -s));
    const origin = new Vector3(x, street(s) + 1.15, -s);
    const west = new Raycaster(origin, new Vector3(-1, 0, 0), 0, 0.125);
    assert.equal(west.intersectObjects(scene.children).length, 0);
  }
  walk([
    [5.03, 8.61],
    [4.44, 8.61],
  ]);
  assert.ok(!nav.blocksWalking(4.421, -11.905));
  for (const { x, s, side } of [...BANK_LAMPS, { ...BRONZE_STANDARD, side: 1 }]) {
    assert.ok((bank(side, s) - x) * side > 0.4);
    // Bypass the planting beds on the landward side, never a lamp radius.
    const path =
      bank(side, s) + side * (BANK_TREES.some((t) => t.side === side && Math.abs(s - t.s) < 1.2) ? 1.86 : 0.46);
    assert.ok(!nav.blocksWalking(path, -s));
    const down = new Raycaster(new Vector3(path, street(s) + 3.15, -s), new Vector3(0, -1, 0), 0, 2.52);
    assert.equal(down.intersectObjects(scene.children).length, 0, `lamp over path at ${x},${s}`);
  }
  for (const e of [-1, 1]) {
    for (let j = 0; j < 29; j++) {
      const x = e * (t.halfWidth - 0.68);
      const s = -14 + j * 8.92;
      for (const z of [s - 0.19, s, s + 0.19]) {
        assert.equal(nav.ceilingHeight(x, -z), Infinity);
        const origin = new Vector3(x, street(z) + 3.02, -z);
        const ray = new Raycaster(origin, new Vector3(0, -1, 0), 0, 2.34);
        assert.equal(ray.intersectObjects(scene.children).length, 0, `rear alley at ${x},${z}`);
      }
    }
    const position = new Vector3(e * 38.58, street(-14) + 1.65, 14);
    const hit = new Raycaster(position, new Vector3(e, 0, 0)).intersectObjects(scene.children)[0];
    assert.ok(hit.distance > 0.12, 'near plane clears rear posts');
  }
});

test('bridge reflections distinguish upstream and downstream lamps even at full brightness', async () => {
  const { buildStreets } = await loadBuilders();
  buildModel((city) => {
    buildStreets(city);
    assert.equal(city.bridgePendants.size, 28);
    for (const [offset, side] of city.bridgePendants) {
      assert.equal(side, Math.sign(-city.halos[offset + 2] - t.arch.s));
      assert.ok(city.halos[offset + 4] > 0);
    }
  });
});

test('the three lanterns on a standard have connected seats above the crossbar', async () => {
  const { buildStreets } = await loadBuilders();
  const scene = buildModel(buildStreets);
  function seat(x, s, height, bar) {
    const from = new Vector3(x + 0.011, street(s) + height + 0.8, -s + 0.009);
    const down = new Raycaster(from, new Vector3(0, -1, 0), 0, 4);
    const spans = new Map();
    for (const hit of down.intersectObjects(scene.children)) {
      const key = hit.object.id + ':' + hit.instanceId;
      const pair = spans.get(key) ?? [Infinity, 0];
      spans.set(key, [Math.min(pair[0], hit.distance), Math.max(pair[1], hit.distance)]);
    }
    // Follow the union of closed spans from the centre of the light to the crossbar.
    let depth = 0.8;
    for (const [start, end] of [...spans.values()].sort((a, b) => a[0] - b[0])) {
      if (start < depth + 0.001) depth = Math.max(depth, end);
    }
    assert.ok(depth >= 0.8 + height - bar, `missing seat at ${x},${s}`);
  }
  const { x, s, collar } = BRONZE_STANDARD;
  for (const side of [-1, 1]) {
    seat(x + side * 0.57, s, 3.83 + collar, 3.29 + collar);
    for (const lamp of BANK_LAMPS.filter((p) => (p.side === 1 && p.s === 37) || p.s === 83)) {
      const drop = lamp.s === 37 ? 1.88 : 0;
      if (lamp.s === 37) seat(lamp.x + side * 1.02, lamp.s, 6.8 - drop, 6.36 - drop);
      else seat(lamp.x, lamp.s + side * 1.02, 6.8, 6.36);
    }
  }
  seat(x, s, 3.92 + collar, 3.29 + collar);
});

test('jump envelope at the riverside forks and the uphill side of the rear gardens', async () => {
  const { growGardens } = await loadBuilders();
  const scene = buildModel((city) => growGardens(city, new CanvasTexture()));
  const up = new Vector3(0, 1, 0);
  function check(group, x, s) {
    if (nav.blocksWalking(x, -s)) return;
    const ray = new Raycaster(new Vector3(x, street(s) + 0.83, -s), up, 0, 2.25);
    assert.equal(ray.intersectObject(group).length, 0, `low branch at ${x},${s}`);
  }
  const gorge = scene.getObjectByName('Water gate planters');
  const sprays = scene.children.filter((o) => o.name === 'Water gate foliage');
  assert.equal(sprays.length, 5);
  for (const mesh of sprays) {
    const p = mesh.geometry.getAttribute('position');
    for (let i = 0; i < p.count; i++) {
      const s = -p.getZ(i);
      assert.ok(p.getX(i) >= bank(-1, s) && p.getX(i) <= bank(1, s) && s < t.portal);
    }
  }
  check(gorge, 17.43, 165.392);
  check(gorge, 17.831, 160.55);
  for (const side of [-1, 1]) {
    for (let j = 0; j <= 100; j++) {
      const s = 150 + j * 0.21;
      check(gorge, bank(side, s) + side * 0.43, s);
    }
  }
  for (const tree of BANK_TREES) {
    const group = scene.getObjectByName('Riverside branches ' + Math.floor(tree.s / 48));
    for (let i = 0; i < 16; i++) {
      const a = i * Math.PI / 8;
      check(group, tree.x + Math.cos(a) * 1.01, tree.s + Math.sin(a) * 1.01);
    }
  }
  for (let k = 0; k < 10; k++) {
    const group = scene.getObjectByName('Gardens ' + k);
    for (let j = 0; j < 4; j++) {
      for (let i = -4; i <= 10; i++) {
        check(group, (j % 2 ? 1 : -1) * 38.54, -15 + k * 26 + j * 6.54 + i * 0.28);
      }
    }
  }
});

test('the berth eaves clear the west promenade from a crouch through a jump', async () => {
  const { buildHarbour } = await loadBuilders();
  const scene = buildModel(buildHarbour);
  for (let s = 20.8; s <= 27; s += 0.08) {
    const x = bank(-1, s) - 0.421;
    assert.ok(!nav.blocksWalking(x, -s));
    const ray = new Raycaster(new Vector3(x, street(s) + 0.8, -s), new Vector3(0, 1, 0), 0, 2.5);
    assert.equal(ray.intersectObjects(scene.children).length, 0, `berth over path at ${s}`);
  }
});

test('upper galleries, watch houses and ferry roofs leave the head path open', async () => {
  const { buildHarbour, buildMachiya } = await loadBuilders();
  const scene = buildModel(buildHarbour, buildMachiya);
  const keys = ['Bathhouse drying galleries', 'Riverside watch houses', 'Ferry steps and landings'];
  const groups = keys.map((name) => scene.getObjectByName(name));
  assert.ok(groups.every((group) => group?.children.length));
  for (const side of [-1, 1]) {
    for (let s = 8; s < t.portal; s += 0.31) {
      const x = bank(side, s) + side * 0.421;
      if (nav.blocksWalking(x, -s)) continue;
      const from = new Vector3(x, street(s) + 0.68, -s);
      const ray = new Raycaster(from, new Vector3(0, 1, 0), 0, 2.49);
      assert.equal(ray.intersectObjects(groups).length, 0, `building above path at ${x},${s}`);
    }
  }
});

test('riverside branches clear the tiles of the ferry landings and the water gate houses', async () => {
  const { buildMachiya, buildHarbour, growGardens } = await loadBuilders();
  const scene = buildModel(buildMachiya, (city) => growGardens(city, new CanvasTexture()), buildHarbour);
  const roofs = ['Ferry steps and landings surfaces', 'Riverside watch houses surfaces'].map(
    (name) => scene.getObjectByName(name),
  );
  assert.ok(roofs.every((roof) => roof?.isMesh));
  const local = new Matrix4(), a = new Vector3(), b = new Vector3();
  const branches = /^(Riverside branches|Water gate planters|Cherry on the landing|Stone approach cherry).* (branch|rib)$/;
  let segments = 0;
  scene.traverse((mesh) => {
    if (!mesh.isInstancedMesh || !branches.test(mesh.name)) return;
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, local);
      local.premultiply(mesh.matrixWorld);
      a.set(0, -0.5, 0).applyMatrix4(local);
      b.set(0, 0.5, 0).applyMatrix4(local);
      const length = a.distanceTo(b);
      if (length <= 0.02) continue;
      const ray = new Raycaster(a, b.sub(a).normalize(), 0.01, length - 0.01);
      assert.equal(ray.intersectObjects(roofs).length, 0, mesh.name + ' ' + i);
      segments++;
    }
  });
  assert.ok(segments > 1000);
});

test('the moored skiffs and oars clear the east bank and west breakwater throughout the swell', async () => {
  const { buildStreets, buildMachiya, buildSanctuary, growGardens, buildHarbour } = await loadBuilders();
  let animate;
  // Earlier construction consumes the same seed as the breakwaters.
  const scene = buildModel(buildStreets, buildMachiya, buildSanctuary, (city) => {
    growGardens(city, new CanvasTexture());
    animate = buildHarbour(city);
  });
  const east = scene.getObjectByName('Canal boat 1');
  const west = scene.getObjectByName('Canal boat 0');
  const rocks = scene.getObjectByName('Breakwater 21');
  const point = new Vector3();
  const transform = new Matrix4();
  function nearest(group, clearance) {
    group.updateMatrixWorld(true);
    let gap = Infinity;
    for (const mesh of group.children) {
      const positions = mesh.geometry.getAttribute('position');
      for (let i = 0; i < (mesh.count ?? 1); i++) {
        if (mesh.isInstancedMesh) mesh.getMatrixAt(i, transform);
        for (let j = 0; j < positions.count; j++) {
          point.fromBufferAttribute(positions, j);
          if (mesh.isInstancedMesh) point.applyMatrix4(transform);
          point.applyMatrix4(mesh.matrixWorld);
          gap = Math.min(gap, clearance(point));
        }
      }
    }
    return gap;
  }
  const edge = -nearest(rocks, (point) => -point.x);
  for (const t of [...Array.from({ length: 121 }, (_, i) => i * 0.5), 95.375]) {
    animate(t);
    const eastGap = nearest(east, (point) => bank(1, -point.z) - point.x);
    const westGap = nearest(west, (point) => point.x - edge);
    assert.ok(eastGap > 0.09 && westGap > 0.09, `clearances at ${t} s were ${westGap}, ${eastGap}`);
  }
});

test('a jump below each entrance lamp clears the fitting without a special ceiling', async () => {
  const { buildMachiya } = await loadBuilders();
  const scene = buildModel(buildMachiya);
  const down = new Vector3(0, -1, 0);
  function clearance(x, s) {
    assert.equal(nav.blocksWalking(x, -s), false);
    assert.equal(nav.ceilingHeight(x, -s), street(s) + (t.ceiling - 0.32));
    const ray = new Raycaster(new Vector3(x, street(s) + 3.02, -s), down, 0, 2.34);
    assert.equal(ray.intersectObjects(scene.children).length, 0, `lamp at ${x},${s}`);
  }
  for (const h of HOUSES) {
    for (const u of [-2.1, 2.1]) {
      if (h.side) clearance(h.x - h.side * 0.52, h.s + u);
      else clearance(h.x + u, h.s - 0.52);
    }
  }
  clearance(CHIME_POSITION.x, CHIME_POSITION.s);
});

test('the ferry roofs and hillside altar tie the eaves back to the soffit', async () => {
  const { roof } = await loadBuilders();
  const widths = [8.21 + 1.42, 6.59 + 1.42, 5.93 + 1.42, 7.13 + 1.42, 4.61];
  const scene = buildModel((city) => {
    for (const w of widths) roof(city.parcel('roof ' + w), w, w === 4.61 ? 4.13 : 4.35, 1.31, 1);
  });
  const up = new Vector3(0, 1, 0);
  for (const w of widths) {
    const d = w === 4.61 ? 4.13 : 4.35;
    const lip = Math.min(0.21, w * 0.037);
    const fittings = scene.getObjectByName('roof ' + w + ' block');
    for (const sign of [-1, 1]) {
      // A single sloping member spans the gap, overlapping both the edge
      // trim at half-depth and the board ending at 42.5 percent.
      const hits = (offset) => {
        const origin = new Vector3(0, -lip * 1.51, sign * d * offset);
        return new Raycaster(origin, up, 0, lip * 1.08).intersectObject(fittings).map((h) => h.instanceId);
      };
      const inner = new Set(hits(0.42));
      assert.ok(hits(0.496).some((id) => inner.has(id)), 'continuous support at width ' + w);
    }
  }
});

test('the belfry, upper passage and folded papers meet their physical supports', async () => {
  const { buildMachiya, buildSanctuary } = await loadBuilders();
  const scene = buildModel(buildMachiya, buildSanctuary);
  const tower = scene.getObjectByName('Pagoda'),
    axis = HOUSES.find((h) => h.kind === 'bell');
  const X = axis.x + axis.depth / 2,
    h = street(axis.s);
  const up = new Vector3(0, 1, 0),
    west = new Vector3(-1, 0, 0);
  for (const x of [-3.2, 3.2])
    for (const z of [-3.2, 3.2]) {
      // The four pillars pass through the lower tiled roof into the ceiling beam.
      const probe = new Vector3(X + x, h + 7.64, -axis.s - z);
      assert.ok(new Raycaster(probe, west, 0, 0.35).intersectObject(tower).length, 'column reaches the lower beam');
    }
  for (const start of [10, 20, 30]) {
    const center = new Vector3(X, h + start + 7.38, -axis.s);
    const hits = new Raycaster(center, up, 0, 0.6).intersectObject(tower);
    assert.ok(
      hits.some((hit) => hit.object.name.endsWith('block')),
      'a cross beam bears the bell hanger',
    );
  }
  const fromWalk = new Vector3(GALLERY.west + 0.02, GALLERY.deck + 0.07, -GALLERY.s);
  const receiver = new Raycaster(fromWalk, west, 0, 1.14).intersectObjects(scene.children);
  assert.ok(
    receiver.some((hit) => hit.object.name.startsWith('Terraces -1')),
    'a receiving floor at the west end',
  );
  const porch = new Vector3(GALLERY.east - 2, GALLERY.deck - 0.16, -GALLERY.s);
  const southWall = new Raycaster(porch, new Vector3(0, 0, -1), 0, 2.5).intersectObjects(scene.children);
  assert.ok(southWall.some((hit) => hit.object.name.startsWith('Street ')), 'gallery returns into the archive');
  const gate = scene.getObjectByName('Shimenawa and the sanctuary');
  for (let j = -3; j <= 3; j++) {
    const x = t.gate.x + 1.04 + (j * (t.gate.half - 0.4)) / 4;
    const z = -t.gate.s + 0.51;
    const probe = new Vector3(x, street(t.gate.s) + 8, z);
    const hits = new Raycaster(probe, up, 0, 11).intersectObject(gate);
    const paper = hits.filter((hit) => hit.object.name.endsWith('block'));
    const rope = hits.find((hit) => hit.object.name.endsWith('spindle'));
    assert.ok(paper.length && rope && paper.at(-1).distance >= rope.distance, 'paper reaches the braid');
  }
});

test('the wharf sees the gallery, the near lantern and the hillside within the ring', async () => {
  const { buildMachiya, buildSanctuary, buildStreets } = await loadBuilders();
  const scene = buildModel(buildStreets, buildMachiya, buildSanctuary);
  const cam = new PerspectiveCamera(KASUMI_FOV, 184 / 103, 0.08, 1800);
  cam.position.set(nav.spawn.x, t.quay + 1.65, nav.spawn.z);
  cam.rotation.x = nav.spawn.pitch;
  cam.updateMatrixWorld();
  // First solid along an observed image ray. Foliage, lighting and the full
  // silhouette must still be evaluated on the rendered frames.
  const ray = new Raycaster();
  for (const [name, points] of [
    ['Covered link', [[678, 627], [770, 631], [865, 645]]],
    ['Quayside', [[2650, 1260]]],
    ['Terraced basalt', [[1140, 212], [1200, 180], [1270, 211]]],
    ['Teahouse oriel', [[911, 802]]],
    ['Inn river salon', [[1928, 553]]],
    ['Western ridge halls', [[603, 445]]],
    ['Stone ring', [[1000, 175]]],
  ]) {
    for (const [x, y] of points) {
      ray.setFromCamera({ x: x / 1472 - 1, y: 1 - y / 824 }, cam);
      const hit = ray.intersectObjects(scene.children)[0];
      assert.ok(hit?.object.name.startsWith(name), `${name} obscured at ${x},${y}`);
    }
  }
});
test('the lower channel continues through the customs arch and bends behind the far bank', async () => {
  const { buildSanctuary } = await loadBuilders();
  const scene = buildModel(buildSanctuary);
  const ray = new Raycaster(new Vector3(-6, 2, 6), new Vector3(0, 0, 1));
  const bank = ray.intersectObjects(scene.children)[0];
  assert.ok(bank.distance > 111 && bank.distance < 162, 'open water under the bridge and no exposed end');
  const deck = new Raycaster(new Vector3(-6, 2, 83), new Vector3(0, 1, 0)).intersectObjects(scene.children)[0];
  assert.ok(deck.distance > 4 && deck.distance < 6);
});
