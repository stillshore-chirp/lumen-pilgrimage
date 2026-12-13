import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { Matrix4, PerspectiveCamera, Raycaster, Scene, Texture, Vector3 } from 'three';
import {
  HALL,
  SIDEREAL_DESTINATIONS,
  SIDEREAL_FOV,
  SIDEREAL_SPAWN,
  onTerrace,
  siderealBlocked,
  siderealFlightBlocked,
  siderealFloor,
} from '../src/coast/world/sidereal/siderealLayout.ts';

test('all arrival points have stone floors, with the photo view looking through the arch', () => {
  for (const p of SIDEREAL_DESTINATIONS) {
    assert.equal(siderealBlocked(p.x, p.z), false);
    assert.equal(siderealFloor(p.x, p.z), p.floorY ?? 0);
  }
  const cam = new PerspectiveCamera(SIDEREAL_FOV, 2944 / 1648, 0.08, 4000);
  cam.position.set(SIDEREAL_SPAWN.x, 1.65, 0);
  cam.rotation.x = SIDEREAL_SPAWN.pitch;
  cam.updateMatrixWorld();
  const pt = new Vector3(-24, 224, -700).project(cam);
  assert.ok(Math.abs(1472 * (1 + pt.x) - 1390) < 12 && Math.abs(824 * (1 - pt.y) - 835) < 12);
  for (const sign of [-1, 1]) {
    const spring = new Vector3(sign * HALL.arch, HALL.spring, HALL.front).project(cam);
    assert.ok(Math.abs(824 * (1 - spring.y) - 435) < 5);
  }
});

async function assemblePiers(...names) {
  const source = new URL('../src/coast/world/sidereal/', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      const local = context.parentURL?.startsWith(source) && /^\.\/\w+$/.test(specifier);
      return nextResolve(local ? specifier + '.ts' : specifier, context);
    },
  });
  const scene = new Scene();
  try {
    const assemblies = await import('../src/coast/world/sidereal/siderealHall.ts');
    const { masonry } = await import('../src/coast/world/sidereal/siderealStone.ts');
    const builder = masonry(scene, new Texture());
    for (const name of names) {
      for (const side of [-1, 1]) assemblies[name](builder, side);
    }
    builder.finish();
  } finally {
    hooks.deregister();
  }

  return scene;
}

test('both carved reveals stay behind the flight boundary, including the leaf tips', async () => {
  const scene = await assemblePiers('pierColumns');
  const { radius, spacing, span } = HALL.reveal;
  assert.ok(span / 2 >= spacing + 1.485 * radius, 'the shelf bears the end capitals');
  assert.ok(spacing >= 2.97 * radius, 'the abaci do not intersect');
  const matrix = new Matrix4();
  const point = new Vector3();
  const fronts = [Infinity, Infinity];
  for (const mesh of scene.children) {
    const vertices = mesh.geometry.getAttribute('position');
    for (let i = 0; i < mesh.count; i++) {
      mesh.getMatrixAt(i, matrix);
      for (let j = 0; j < vertices.count; j++) {
        point.fromBufferAttribute(vertices, j).applyMatrix4(matrix);
        const side = point.x < 0 ? 0 : 1;
        fronts[side] = Math.min(fronts[side], point.z);
      }
    }
  }
  for (const z of fronts) assert.ok(Number.isFinite(z) && z > HALL.front, 'pier front at z=' + z);
});

test('the first transverse beam uses the rear order without any intersecting shafts', async () => {
  const scene = await assemblePiers('portal', 'gallery');
  const matrix = new Matrix4();
  for (const side of [-1, 1]) {
    const shafts = [];
    const blocks = [];
    for (const mesh of scene.children) {
      for (let i = 0; i < mesh.count; i++) {
        mesh.getMatrixAt(i, matrix);
        const e = matrix.elements;
        const x = e[12] * side;
        const z = e[14];
        if (x < HALL.arch || z < HALL.pierBack || z > HALL.pierBack + 2) continue;
        if (mesh.name.includes('fluted') && e[5] > 14) shafts.push({ x, z, radius: e[0] });
        // A dentil can overlap the joint in projection but cannot bear the rib.
        if (mesh.geometry.type !== 'BoxGeometry' || e[0] < 1 || e[10] < 1 || e[13] < 32 || e[13] >= 34) continue;
        blocks.push({ x, z, w: e[0], d: e[10], bottom: e[13] - e[5] / 2, top: e[13] + e[5] / 2 });
      }
    }
    assert.equal(shafts.length, 4);
    shafts.sort((a, b) => a.x - b.x);
    for (let i = 1; i < shafts.length; i++) {
      const a = shafts[i - 1];
      const b = shafts[i];
      assert.ok(Math.hypot(b.x - a.x, b.z - a.z) >= a.radius + b.radius);
    }
    const bearing = side > 0 ? shafts[2] : shafts[3];
    const stack = blocks
      .filter((b) => Math.abs(b.x - bearing.x) < 0.001 && Math.abs(b.z - bearing.z) < 0.001)
      .sort((a, b) => a.bottom - b.bottom);
    assert.ok(stack.length > 1, 'abacus and bearing stones');
    let top = stack[0].top;
    for (const b of stack.slice(1)) {
      assert.ok(Math.abs(b.bottom - top) < 0.001, 'mortar joint above the capital');
      top = b.top;
    }
    for (const b of blocks.sort((a, b) => a.bottom - b.bottom)) {
      if (b.w < HALL.wall - HALL.arch || Math.abs(b.z - bearing.z) > b.d / 2) continue;
      if (Math.abs(b.x - bearing.x) <= b.w / 2 && b.bottom <= top + 0.001) top = Math.max(b.top, top);
    }
    assert.ok(top >= 34, 'continuous support from the abacus to the beam');
  }
});

test('the inlaid gallery end wall clears the nearest standing and crouched views', async () => {
  const scene = await assemblePiers('gallery');
  for (let x = 36.9; x <= 45.1; x += 0.1) {
    for (const height of [1.1, 1.65, 1.87]) {
      const eye = new Vector3(x, HALL.rise + height, HALL.pierBack + 0.32);
      assert.equal(siderealBlocked(x, eye.z), false);
      const ray = new Raycaster(eye.add(new Vector3(0, 0, 0.5)), new Vector3(0, 0, -1), 0, 0.58);
      assert.equal(ray.intersectObjects(scene.children).length, 0, `end wall at x=${x}, height=${height}`);
    }
  }
});

test('both plinth corners clear the near plane along the walking edge', async () => {
  const scene = await assemblePiers('portal');
  for (const side of [-1, 1]) {
    for (const u of [29.645, HALL.arch - 0.32]) {
      for (const z of [-53.79, -53.64, -53.33, -53.1]) {
        const x = side * u;
        assert.equal(siderealBlocked(x, z), false);
        assert.equal(siderealFloor(x, z), 0);
        for (const y of [1.1, 1.65, 1.87, 2.55]) {
          // Start outside the masonry even when a regression would put
          // the eye inside a projecting course and hide its front face.
          const ray = new Raycaster(new Vector3(x - 0.5 * side, y, z), new Vector3(side, 0, 0));
          const hit = ray.intersectObjects(scene.children)[0];
          assert.ok(hit && hit.distance - 0.5 > 0.08, `pier at (${x},${y},${z}) too close to the eye`);
        }
      }
    }
  }
});

test('stairs connect both galleries without admitting lateral jumps across the rail', () => {
  for (const sign of [-1, 1]) {
    for (const z of HALL.stairs) {
      for (let i = 0; i <= 100; i++) {
        const x = sign * (23 + i / 10);
        assert.equal(siderealBlocked(x, z), false);
        assert.ok(Math.abs(siderealFloor(x, z) - 0.048 * i) < 1e-5);
        assert.equal(siderealBlocked(x, z + 3), true);
      }
    }
    assert.equal(siderealBlocked(sign * 33, 1), true);
    assert.equal(siderealBlocked(sign * 35, 2), true);
    assert.equal(siderealBlocked(sign * 33.3, -52), true);
    assert.equal(siderealBlocked(sign * 38, -52), false);
  }
  for (let z = 27; z <= 29; z += 0.2) {
    for (let x = -38; x <= 38; x += 0.1) {
      assert.equal(siderealBlocked(x, z), false);
      assert.equal(siderealFloor(x, z), HALL.rise);
    }
  }
  assert.equal(siderealBlocked(0, 24), true);
});

test('the standing and airborne path stops in front of all ten raised panels on the rear wall', () => {
  for (const sign of [-1, 1]) {
    for (let i = 0; i < 5; i++) {
      const x = sign * (12.69 + i * 7.1);
      assert.equal(siderealBlocked(x, 32.9), false);
      for (const z of [32.95, 33.24, 33.42, 33.66]) assert.equal(siderealBlocked(x, z), true);
    }
  }
});

test('terraces control both transitions and the exterior excludes low fog and the arch spandrels', () => {
  assert.equal(siderealBlocked(0, HALL.front), true);
  assert.equal(onTerrace(0, -70), false);
  assert.equal(siderealFloor(0, -70), undefined);
  for (const s of [-1, 1]) {
    assert.ok(onTerrace(s * 23, -70));
    for (let z = -52; z > -76; z -= 0.5) assert.equal(siderealBlocked(s * 23, z), false);
    for (let z = -70; z >= -259; z--) {
      assert.equal(siderealFlightBlocked(s * 23, z, 2, 0.25), false);
      if (z < -76) assert.equal(siderealFlightBlocked(s * 23, z, 1, 0.25), true);
    }
    assert.equal(siderealFlightBlocked(s * 29.5, -64, 44, 0.25), true);
    assert.equal(siderealFlightBlocked(s * 139.65, -64.8, 19, 0.25), false);
    assert.equal(siderealFlightBlocked(s * 144, -65, 19, 0.25), true);
  }
});
