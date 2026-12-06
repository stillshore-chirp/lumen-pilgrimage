import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { INARI_COURT, INARI_INNER_COURT, INARI_WALKS, coastRandom, groundHeight, type CoastPoint } from '../terrain';
import { createInariArchitectureSteps, type InariGatePlacement, type InariPlacement } from './coastInariModels';
import { createInariGrove } from './coastInariGrove';
import { InariStoneBatch, stoneCourse } from './coastInariStonework';
import { loadCoastTexture } from './coastSurface';
import { drainBuild, type BuildSteps } from '../cooperativeBuild';

const [entrance, west, east] = INARI_WALKS;

function placement(x: number, z: number, yaw: number): InariPlacement {
  return { x, z, yaw, y: groundHeight(x, z) };
}

function atZ(points: readonly CoastPoint[], z: number): InariPlacement {
  const next = points.findIndex(point => point.z >= z);
  const a = points[next - 1], b = points[next];
  const along = (z - a.z) / (b.z - a.z);
  return placement(THREE.MathUtils.lerp(a.x, b.x, along), z, Math.atan2(b.x - a.x, b.z - a.z));
}

function stations(points: readonly CoastPoint[], spacing: number, start: number, end: number): InariPlacement[] {
  const result: InariPlacement[] = [];
  let travelled = 0;
  let next = spacing * 0.5;
  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1], b = points[i];
    const dx = b.x - a.x, dz = b.z - a.z;
    const length = Math.hypot(dx, dz);
    while (next <= travelled + length) {
      const along = (next - travelled) / length;
      const z = a.z + along * dz;
      if (z >= start && z <= end) result.push(placement(a.x + along * dx, z, Math.atan2(dx, dz)));
      next += spacing;
    }
    travelled += length;
  }
  return result;
}

function across(at: InariPlacement, distance: number, forward = 0): InariPlacement {
  const sine = Math.sin(at.yaw), cosine = Math.cos(at.yaw);
  return placement(at.x + cosine * distance + sine * forward, at.z - sine * distance + cosine * forward, at.yaw);
}

function trailFrames(points: readonly CoastPoint[], start: InariPlacement, end: InariPlacement,
  pitch: number): InariPlacement[] {
  return [start, ...stations(points, pitch, start.z + pitch * 0.48, end.z - pitch * 0.48), end];
}

function straightFrames(start: InariPlacement, end: InariPlacement, rows: number): InariPlacement[] {
  return Array.from({ length: rows + 1 }, (_, i) => {
    const t = i / rows;
    return placement(THREE.MathUtils.lerp(start.x, end.x, t), THREE.MathUtils.lerp(start.z, end.z, t),
      THREE.MathUtils.lerp(start.yaw, end.yaw, t));
  });
}

/** Retire unpublished parts once, retaining all explicitly borrowed samplers. */
function disposeTrailParts(roots: readonly THREE.Object3D[], extraMaterials: readonly THREE.Material[],
  extraTextures: readonly THREE.Texture[], borrowed: readonly THREE.Texture[]): void {
  const geometry = new Set<THREE.BufferGeometry>(), materials = new Set(extraMaterials), textures = new Set(extraTextures);
  for (const root of roots) root.traverse(object => {
    if (object instanceof THREE.InstancedMesh) object.dispose();
    if (object instanceof THREE.Mesh) {
      geometry.add(object.geometry);
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) materials.add(material);
    }
  });
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof THREE.Texture) textures.add(value);
    material.dispose();
  }
  for (const texture of textures) if (!borrowed.includes(texture)) texture.dispose();
  for (const buffer of geometry) buffer.dispose();
  for (const root of roots) root.clear();
}

function* stoneworkSteps(texture: THREE.Texture, normal: THREE.Texture, worship: InariPlacement,
  shrine: InariPlacement): BuildSteps<THREE.Group> {
  const material = new THREE.MeshStandardMaterial({
    map: texture, normalMap: normal, normalScale: new THREE.Vector2(0.93, 0.93), roughness: 0.91, vertexColors: true,
  });
  const group = new THREE.Group();
  group.name = 'Worn granite paving and uphill stairs';
  let complete = false;
  try { yield* pavingSteps(group, material, worship, shrine); complete = true; return group; }
  finally { if (!complete) disposeTrailParts([group], [material], [], [texture, normal]); }
}

function* pavingSteps(group: THREE.Group, material: THREE.MeshStandardMaterial, worship: InariPlacement,
  shrine: InariPlacement): BuildSteps<void> {
  const random = coastRandom(187734);
  function* pave(batch: InariStoneBatch, frames: InariPlacement[], width: number, columns: number,
    finish: 'flag' | 'step', curb = false): BuildSteps<void> {
    for (let row = 0; row < frames.length - 1; row += 1) {
      const course = stoneCourse(frames[row], frames[row + 1]);
      const joints = [-width * 0.5];
      // Long treads occasionally span the full stair. Shift the other joints to break the centre seam.
      const pieces = finish === 'step' && random() < 0.17 ? 1 : columns;
      const pitch = width / pieces;
      const shift = finish === 'flag' && row % 2 ? pitch * 0.45 : 0;
      for (let col = 1; col <= pieces; col += 1) {
        const joint = col * pitch - width * 0.5 - shift;
        if (joint < width * 0.5 - 0.19) joints.push(joint + (random() - 0.5) * (finish === 'step' ? 0.49 : 0.19));
      }
      joints.push(width * 0.5);
      for (let col = 1; col < joints.length; col += 1) batch.slab(course, joints[col - 1], joints[col], finish);
      const z = (course.near.z + course.far.z) * 0.5;
      if (curb && z > 902 && z < 944) {
        const edge = width * 0.5;
        batch.slab(course, -edge - 0.18, -edge, 'edge');
        batch.slab(course, edge, edge + 0.18, 'edge');
      }
      yield;
    }
  }

  const courtSouth = INARI_COURT.z - 5.04, courtNorth = INARI_COURT.z + 5.88;
  const entranceSouth = { ...atZ(entrance.points, courtSouth), yaw: 0 };
  const entranceNorth = { ...atZ(entrance.points, courtNorth), yaw: 0 };
  const apron = new InariStoneBatch(50138);
  yield* pave(apron, trailFrames(entrance.points, atZ(entrance.points, 895), entranceSouth, 0.83), 3.2, 3, 'flag', true);
  yield* pave(apron, trailFrames(entrance.points, entranceNorth, atZ(entrance.points, 947), 0.83), 3.2, 3, 'flag', true);
  group.add(apron.mesh('Entrance flags and embedded curbs', material));
  yield;

  const courtWidth = 8.15, courtX = INARI_COURT.x + 0.85;
  const court = new InariStoneBatch(50139);
  yield* pave(court, straightFrames(placement(courtX, courtSouth, 0), placement(courtX, courtNorth, 0), 13), courtWidth, 10, 'flag');
  const worshipSteps = across(worship, 0, -3.06);
  yield* pave(court, straightFrames({ ...worshipSteps, yaw: worship.yaw + Math.PI },
    placement(courtX - courtWidth * 0.5, INARI_COURT.z - 2.95, Math.PI * 0.5), 7), 2.55, 3, 'flag');
  group.add(court.mesh('Forecourt and worship hall approach', material));
  yield;

  for (const [lane, pitch, name, seed] of [
    [west, 0.41, 'West dressed granite stairs', 50140], [east, 0.39, 'East dressed granite stairs', 50141],
  ] as const) {
    const stairs = new InariStoneBatch(seed);
    // Stone gives way to the hillside before the two trails merge.
    yield* pave(stairs, trailFrames(lane.points, atZ(lane.points, 952), atZ(lane.points, 1027.45), pitch), 2.41, 2, 'step');
    group.add(stairs.mesh(name, material));
    yield;
  }

  const upper = new InariStoneBatch(50142);
  yield* pave(upper, straightFrames(placement(INARI_INNER_COURT.x, 1033.55, shrine.yaw), across(shrine, 0, -2.44), 5),
    3.12, 4, 'flag');
  group.add(upper.mesh('Hill shrine foresteps', material));
  yield;
}

function createLanternLight(placements: readonly InariPlacement[]): THREE.Group {
  const light = new THREE.Group();
  light.name = 'Stone lantern flames and pools of light';
  const flames = new THREE.InstancedMesh(
    new THREE.CylinderGeometry(0.080, 0.113, 0.22, 8).translate(0, 1.057, 0),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0xffb667).multiplyScalar(2.2) }),
    placements.length,
  );
  const transform = new THREE.Matrix4();
  const patches = placements.map(({ x, y, z }, index) => {
    flames.setMatrixAt(index, transform.makeTranslation(x, y, z));
    const patch = new THREE.PlaneGeometry(4.8, 4.8, 12, 12).rotateX(-Math.PI / 2).translate(x, 0, z);
    const positions = patch.getAttribute('position');
    for (let i = 0; i < positions.count; i += 1) {
      positions.setY(i, groundHeight(positions.getX(i), positions.getZ(i)) + 0.088);
    }
    return patch;
  });
  const size = 32;
  const pixels = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const distance = Math.hypot((x + 0.5) * 2 / size - 1, (y + 0.5) * 2 / size - 1);
      const fade = Math.round(255 * Math.max(0, 1 - distance) ** 2);
      pixels.set([fade, fade, fade, 255], (y * size + x) * 4);
    }
  }
  const falloff = new THREE.DataTexture(pixels, size, size);
  falloff.magFilter = falloff.minFilter = THREE.LinearFilter;
  falloff.needsUpdate = true;
  const pools = new THREE.Mesh(mergeGeometries(patches), new THREE.MeshBasicMaterial({
    color: 0xffb561, alphaMap: falloff, opacity: 0.42,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  }));
  for (const patch of patches) patch.dispose();
  light.add(flames, pools);
  light.visible = false;
  return light;
}

export type InariTrail = { readonly group: THREE.Group; setLanterns(on: boolean): void };

export function createInariTrail(wood: THREE.Texture): InariTrail {
  return drainBuild(createInariTrailSteps(wood));
}

export function* createInariTrailSteps(wood: THREE.Texture): BuildSteps<InariTrail> {
  const textures: THREE.Texture[] = [], roots: THREE.Object3D[] = [];
  let complete = false;
  try {
    const granite = loadCoastTexture('trail-granite.webp', true); textures.push(granite);
    const graniteNormal = loadCoastTexture('trail-granite-normal.webp', true); textures.push(graniteNormal);
    graniteNormal.colorSpace = THREE.NoColorSpace;
    const random = coastRandom(835556);
    const main = atZ(entrance.points, 901.3);
    const gate = atZ(entrance.points, 913.2);
    const worship = placement(204.2, 923.6, -1.06);
    const shrine = placement(253.9, 1038.9, -0.10);
    const firstRow = [west, east].flatMap((lane, i) =>
      stations(lane.points, i === 0 ? 1.39 : 1.48, 955, 1025).map((at): InariGatePlacement => ({
        ...at, y: at.y - 0.08, scale: 0.98 + random() * 0.12, style: 'path',
      })));
    // Wider gateways mark the entrances to the two parallel stairs.
    const pair = [west, east].map((lane): InariGatePlacement => ({
      ...atZ(lane.points, 952.7), scale: 1.12, style: 'path',
    }));
    const lanterns = [
      across(main, -4.0, -1.9), across(main, 4.0, -1.9),
      across(gate, -4.9, -3.0), across(gate, 4.9, -3.0),
      placement(211.5, 925.3, 0.23), placement(224.1, 924.6, -0.63),
      placement(249.6, 1036.7, 0.24), placement(257.9, 1036.6, -0.26),
    ];
    const lanternLight = createLanternLight(lanterns);
    roots.push(lanternLight);
    const group = new THREE.Group();
    group.name = 'Vermilion trail';
    const paving = yield* stoneworkSteps(granite, graniteNormal, worship, shrine); roots.push(paving);
    const grove = createInariGrove(wood); roots.push(grove); yield;
    const architecture = yield* createInariArchitectureSteps({
      gates: [{ ...main, style: 'main' }, ...pair, ...firstRow],
      buildings: [
        { ...gate, y: gate.y - 0.09, kind: 'roumon' },
        { ...worship, kind: 'worship' },
        { ...shrine, kind: 'small' },
      ],
      lanterns,
    }, granite, graniteNormal);
    roots.push(architecture);
    group.add(paving, grove, architecture, lanternLight);
    complete = true; return { group, setLanterns(on: boolean) { lanternLight.visible = on; } };
  } finally { if (!complete) disposeTrailParts(roots, [], textures, [wood]); }
}
