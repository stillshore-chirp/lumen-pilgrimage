import {
  BoxGeometry,
  BufferGeometry,
  Int8BufferAttribute,
  Uint8BufferAttribute,
  CylinderGeometry,
  DoubleSide,
  Float32BufferAttribute,
  FrontSide,
  IcosahedronGeometry,
  LatheGeometry,
  Vector2,
  InstancedBufferAttribute,
  InstancedMesh,
  Matrix4,
  Mesh,
  Object3D,
  Quaternion,
  ShaderMaterial,
  Vector3,
  type Scene,
} from 'three';
import { PlanarReflectionPass } from '../PlanarReflectionPass';
import { coastRandom } from '../../terrain';
import { street } from './kasumiLayout';
import { illumination, masonry, vertex } from './pigments';
import { bakeLamps } from './lampField';

// All construction, including the rotated frames inside shops, uses (east, height, upstream).
export type Point = readonly [number, number, number];
export const pi = Math.PI;
export const wood = 0x62402f,
  ebony = 0x342426,
  brass = 0xc18743,
  slate = 0x334248,
  red = 0xa43c21;
export enum Skin {
  Wood,
  Stone,
  Brass,
  Tile,
  Paper,
  Shoji,
  Ground,
  Cloth,
  Fire,
  Timber,
  Leaf,
  Glass,
  Ink,
  Rock,
  Mat,
  Ceramic,
  Washi,
  Brocade,
}
const axis = new Vector3(0, 1, 0);
const templates = {
  block: new BoxGeometry(),
  // Bamboo hoops follow the shoulders of a collapsible paper lantern.
  shade: new LatheGeometry(
    [-1.23, -1.13, -0.91, -0.54, 0, 0.54, 0.91, 1.13, 1.23].map(
      (y) => new Vector2(Math.pow(1 - Math.pow(Math.abs(y) / 1.29, 3.35), 1 / 3.35), y),
    ),
    20,
  ),
  // Joined roof ribs have their ends buried in the eaves and ridge.
  rib: new CylinderGeometry(1, 1, 1, 3, 1, true),
  spindle: new CylinderGeometry(1, 1, 1, 10),
  taper: new CylinderGeometry(0.61, 1, 1, 7),
  // Inside bends are visible from below the tree canopy.
  branch: new CylinderGeometry(0.59, 1, 1, 5),
  rock: new IcosahedronGeometry(1),
  round: new IcosahedronGeometry(1, 1),
};
type Form = keyof typeof templates;
function attributes(a: number[], tint: number, skin: Skin, light = 1) {
  // Hex colours are already in display space. Reserve headroom up to 1.5
  // for brighter detailing. The fourth byte remains an exact material ID.
  const gain = light * (170 / 255);
  a.push(
    Math.min(255, Math.round((tint >>> 16) * gain)),
    Math.min(255, Math.round(((tint >>> 8) & 255) * gain)),
    Math.min(255, Math.round((tint & 255) * gain)),
    skin,
  );
}

// Group fittings once, from structural timbers down to the finest twigs.
// A single instanced draw uses a shorter prefix when a whole parcel is far
// away. Emissive panels are retained even when they only light one pixel.
type DetailView = { eye: Vector3; high: boolean };
function detailRanges(mesh: InstancedMesh, colors: Uint8Array, form: Form, view: DetailView) {
  const full = mesh.count;
  if (full < 64) return;
  const data = mesh.instanceMatrix.array;
  const thresholds = [0.53, 0.38, 0.24, 0.16, 0.108, 0.077, 0.052, 0.032, 0.021];
  const groups = Array.from({ length: thresholds.length + 1 }, () => [] as number[]);
  for (let i = 0; i < full; i++) {
    const skin = colors[i * 4 + 3];
    let bucket = 0;
    if (skin !== Skin.Paper && skin !== Skin.Shoji && skin !== Skin.Washi && skin !== Skin.Fire) {
      const k = i * 16;
      const width = (index: number) => data[index] ** 2 + data[index + 1] ** 2 + data[index + 2] ** 2;
      const x = width(k),
        y = width(k + 4),
        z = width(k + 8);
      // The middle dimension is the width of a beam or smaller span of a
      // panel. A large thin wall must never be ranked by wall thickness.
      const middle = Math.sqrt(Math.max(Math.min(x, y), Math.min(Math.max(x, y), z)));
      const size = middle * (form === 'block' ? 1 : 1.7) * (Math.max(x, y, z) > 81 * middle * middle ? 1.24 : 1);
      while (bucket < thresholds.length && size < thresholds[bucket]) bucket++;
    }
    groups[bucket].push(i);
  }
  if (groups[0].length === full) return;
  let offset = 0;
  const original = data.slice(),
    tints = colors.slice();
  const ranges = groups.map((indices) => {
    for (const i of indices) {
      for (let j = 0; j < 16; j++) data[offset * 16 + j] = original[i * 16 + j];
      for (let j = 0; j < 4; j++) colors[offset * 4 + j] = tints[i * 4 + j];
      offset++;
    }
    return offset;
  });
  mesh.computeBoundingBox();
  const bounds = mesh.boundingBox!;
  // Use the same observer for both eyes. The once-only orthographic sun
  // capture must see all fittings, independent of the starting location.
  mesh.onBeforeRender = (renderer, _scene, camera) => {
    if (camera.projectionMatrix.elements[15] === 1) {
      mesh.count = full;
      return;
    }
    const reflected = PlanarReflectionPass.active(renderer);
    const distance = bounds.distanceToPoint(view.eye);
    const limit = reflected ? Math.max(0.192, distance * 0.004) : distance * (view.high ? 0.00073 : 0.00103);
    let level = 0;
    while (level < thresholds.length && limit < thresholds[level]) level++;
    mesh.count = ranges[level];
  };
  mesh.onAfterRender = () => {
    mesh.count = full;
  };
}

class Section {
  readonly group = new Object3D();
  readonly shapes = new Map<Form, { transforms: number[]; surface: number[] }>();
  readonly geometry = { p: [] as number[], uv: [] as number[], surface: [] as number[], indices: [] as number[] };
  worldLights = true;
  constructor(
    readonly range: number,
    readonly key: string,
  ) {
    this.group.name = key;
  }
  finish(material: ShaderMaterial, solid: ShaderMaterial, view: DetailView) {
    for (const [form, batch] of this.shapes) {
      const horizon = this.key === 'Terraced basalt and the summit';
      const geo = form === 'spindle' && horizon ? new CylinderGeometry(1, 1, 1, 6) : templates[form].clone();
      const colors = new Uint8Array(batch.surface);
      geo.setAttribute('surface', new InstancedBufferAttribute(colors, 4));
      const mesh = new InstancedMesh(geo, solid, batch.transforms.length / 16);
      mesh.instanceMatrix.array.set(batch.transforms);
      if (this.worldLights && !Number.isFinite(this.range)) detailRanges(mesh, colors, form, view);
      mesh.computeBoundingSphere();
      mesh.name = this.key + ' ' + form;
      this.group.add(mesh);
    }
    const { p, uv, surface, indices } = this.geometry;
    if (p.length) {
      const geo = new BufferGeometry();
      geo.setAttribute('position', new Float32BufferAttribute(p, 3));
      geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
      geo.setAttribute('surface', new Uint8BufferAttribute(surface, 4));
      geo.setIndex(indices);
      geo.computeVertexNormals();
      const normals = geo.getAttribute('normal').array;
      geo.setAttribute(
        'normal',
        new Int8BufferAttribute(
          Int8Array.from(normals, (x) => Math.round(x * 127)),
          3,
          true,
        ),
      );
      geo.computeBoundingSphere();
      const mesh = new Mesh(geo, material);
      mesh.name = this.key + ' surfaces';
      this.group.add(mesh);
    }
    this.shapes.clear();
    p.length = uv.length = surface.length = indices.length = 0;
  }
}

export class Fabric {
  readonly random = coastRandom(271824);
  readonly paint = illumination();
  readonly material = new ShaderMaterial({
    uniforms: this.paint.uniforms,
    vertexShader: vertex,
    fragmentShader: masonry,
    side: DoubleSide,
  });
  readonly halos: number[] = [];
  // Offset into the halo buffer -> upstream (+1) or downstream (-1) bridge face.
  readonly bridgePendants = new Map<number, number>();
  private readonly view = { eye: new Vector3(), high: false };
  private readonly sections = new Map<string, Section>();
  private readonly limited: { group: Object3D; range: number; anchor: Vector3 }[] = [];
  constructor(readonly scene: Scene) {}
  parcel(key: string, range = Infinity, at: Point = [0, 0, 0]) {
    let cell = this.sections.get(key);
    if (!cell) {
      cell = new Section(range, key);
      this.sections.set(key, cell);
      if (Number.isFinite(range))
        this.limited.push({ group: cell.group, range, anchor: new Vector3(at[0], at[1], -at[2]) });
      this.scene.add(cell.group);
    }
    return new Frame(this, cell);
  }
  finish() {
    const solid = new ShaderMaterial({
      uniforms: this.paint.uniforms,
      vertexShader: vertex,
      fragmentShader: masonry,
      side: FrontSide,
    });
    for (const section of this.sections.values()) section.finish(this.material, solid, this.view);
    this.sections.clear();
    this.paint.bake();
    this.paint.uniforms.lanterns.value = bakeLamps(this.halos);
  }
  interiorDetails() {
    return this.limited.map((entry) => entry.group);
  }
  cull(eye: Vector3, high: boolean) {
    this.view.eye.copy(eye);
    this.view.high = high;
    for (const { group, range, anchor } of this.limited)
      group.visible = eye.distanceToSquared(anchor) < (range * (high ? 1.48 : 1)) ** 2;
  }
}

const a3 = new Vector3(),
  b3 = new Vector3(),
  size3 = new Vector3(),
  matrix = new Matrix4(),
  turn = new Quaternion();
export class Frame {
  readonly sin: number;
  readonly cos: number;
  constructor(
    readonly fabric: Fabric,
    readonly cell: Section,
    readonly x = 0,
    readonly y = 0,
    readonly s = 0,
    readonly yaw = 0,
  ) {
    this.sin = Math.sin(yaw);
    this.cos = Math.cos(yaw);
  }
  point(u: number, y: number, v: number): Point {
    return [this.x + this.cos * u - this.sin * v, this.y + y, this.s + this.sin * u + this.cos * v];
  }
  at(u: number, y: number, v: number, yaw = 0) {
    const [x, h, s] = this.point(u, y, v);
    return new Frame(this.fabric, this.cell, x, h, s, this.yaw + yaw);
  }
  private instance(form: Form, tint: number, skin: Skin, light: number) {
    let batch = this.cell.shapes.get(form);
    if (!batch) {
      batch = { transforms: [], surface: [] };
      this.cell.shapes.set(form, batch);
    }
    batch.transforms.push(...matrix.elements);
    attributes(batch.surface, tint, skin, light);
  }
  // Flush joinery on opaque walls beyond the quays. The wall itself
  // supplies the unseen back of the panel, including in the water mirror.
  panel(u: number, y: number, v: number, w: number, h: number, tint: number, skin: Skin, light = 1) {
    const a = u - w / 2,
      b = u + w / 2,
      c = y - h / 2,
      d = y + h / 2;
    this.face([a, c, v], [b, c, v], [b, d, v], [a, d, v], tint, skin, light);
  }
  shape(
    form: Form,
    u: number,
    y: number,
    v: number,
    w: number,
    h: number,
    d: number,
    tint: number,
    skin = Skin.Wood,
    light = 1,
    angle = 0,
  ) {
    const [x, z, s] = this.point(u, y, v);
    matrix.compose(a3.set(x, z, -s), turn.setFromAxisAngle(axis, this.yaw + angle), size3.set(w, h, d));
    this.instance(form, tint, skin, light);
    if (this.cell.worldLights && Math.abs(x) < 41 && s >= -18 && s <= 244 && h > 0.09 && w < 12 && d < 12) {
      const floor = street(s),
        bottom = z - h * 0.5 - floor;
      if (bottom < 1.3 && bottom + h > 0.15) {
        const a = form === 'block' ? 0.5 : 0.84,
          near = Math.max(0, bottom);
        const dx = a * (Math.abs(this.cos) * w + Math.abs(this.sin) * d),
          ds = a * (Math.abs(this.cos) * d + Math.abs(this.sin) * w);
        this.fabric.paint.shade(x, s, dx, ds, 0.34 + 0.45 * near, 0.72 / (1 + near * 1.2));
      }
    }
  }
  box(u: number, y: number, v: number, w: number, h: number, d: number, tint = wood, skin = Skin.Wood, light = 1) {
    this.shape('block', u, y, v, w, h, d, tint, skin, light);
  }
  post(u: number, y: number, v: number, r: number, h: number, tint = wood, skin = Skin.Wood, light = 1) {
    this.shape('spindle', u, y, v, r, h, r, tint, skin, light);
  }
  beam(
    a: Point,
    b: Point,
    width: number,
    depth: number,
    tint = wood,
    skin = Skin.Wood,
    form: Form = 'block',
    light = 1,
  ) {
    const [x, y, s] = this.point(...a),
      [xx, yy, ss] = this.point(...b);
    a3.set(x, y, -s);
    b3.set(xx, yy, -ss).sub(a3);
    const length = b3.length();
    if (length < 1e-6) return;
    a3.addScaledVector(b3, 0.5);
    turn.setFromUnitVectors(axis, b3.normalize());
    matrix.compose(a3, turn, size3.set(width, form === 'branch' ? length + width * 0.85 : length, depth));
    // Twig ends terminate inside larger limbs or dense sprays.
    this.instance(form === 'branch' && width <= 0.04 ? 'rib' : form, tint, skin, light);
  }
  face(a: Point, b: Point, c: Point, d: Point, tint: number, skin: Skin, light = 1, width = 1, height = 1) {
    const g = this.cell.geometry,
      n = g.p.length / 3;
    for (const q of [a, b, c, d]) {
      const [x, y, s] = this.point(...q);
      g.p.push(x, y, -s);
      attributes(g.surface, tint, skin, light);
    }
    g.uv.push(0, 0, width, 0, width, height, 0, height);
    g.indices.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }
  glow(u: number, y: number, v: number, radius: number, power: number, pool = 0) {
    const [x, h, s] = this.point(u, y, v);
    if (!this.cell.worldLights) return;
    const offset = this.fabric.halos.length;
    this.fabric.halos.push(x, h, -s, radius, power);
    if (pool > 0) this.fabric.paint.pool(x, s, pool, Math.min(1.5, power));
    return offset;
  }
}
