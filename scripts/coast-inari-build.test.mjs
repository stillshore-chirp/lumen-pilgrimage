import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { test } from 'node:test';
import { BufferGeometry, InstancedMesh, Material, Texture, TextureLoader } from 'three';

const sourceRoot = new URL('../src/coast/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(sourceRoot) && specifier.startsWith('.') && !/\.[a-z]+$/i.test(specifier)) return nextResolve(`${specifier}.ts`, context);
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    return url.startsWith(sourceRoot) ? { ...result, format: 'module', source: stripTypeScriptTypes(
      String(result.source).replaceAll('import.meta.env.BASE_URL', "'/'"), { mode: 'transform' }) } : result;
  },
});
const { createInariTrail, createInariTrailSteps } = await import('../src/coast/world/coastInariTrail.ts');
const { inariFinishesSteps } = await import('../src/coast/world/coastInariFinishes.ts');
const { disposeSceneDrawables } = await import('../src/coast/disposeSceneDrawables.ts');
hooks.deregister();

const hash = array => createHash('sha256').update(Buffer.from(array.buffer, array.byteOffset, array.byteLength)).digest('hex');
function signature(group) {
  const rows = [];
  group.traverse(object => {
    const materials = (object.material ? Array.isArray(object.material) ? object.material : [object.material] : []).map(material => ({
      type: material.type, color: material.color?.toArray(), roughness: material.roughness, metalness: material.metalness,
      bumpScale: material.bumpScale, normalScale: material.normalScale?.toArray(), opacity: material.opacity,
      transparent: material.transparent, depthWrite: material.depthWrite, vertexColors: material.vertexColors, side: material.side,
      maps: ['map', 'normalMap', 'bumpMap', 'alphaMap'].map(key => {
        const texture = material[key]; return !texture ? null : { name: texture.name, pixels: texture.image?.data ? hash(texture.image.data) : null,
          width: texture.image?.width, height: texture.image?.height, colorSpace: texture.colorSpace, wrap: [texture.wrapS, texture.wrapT],
          filter: [texture.magFilter, texture.minFilter], anisotropy: texture.anisotropy, mipmaps: texture.generateMipmaps };
      }),
    }));
    rows.push({ name: object.name, type: object.type, children: object.children.length, visible: object.visible,
      position: object.position.toArray(), quaternion: object.quaternion.toArray(), scale: object.scale.toArray(),
      castShadow: object.castShadow, receiveShadow: object.receiveShadow, materials,
      attributes: object.geometry ? Object.entries(object.geometry.attributes).map(([name, attribute]) => [name, attribute.itemSize, attribute.normalized, hash(attribute.array)]) : null,
      index: object.geometry?.index ? hash(object.geometry.index.array) : null,
      matrix: object.instanceMatrix ? hash(object.instanceMatrix.array) : null, color: object.instanceColor ? hash(object.instanceColor.array) : null });
  });
  return rows;
}
function fixture(t, failLoad = 0) {
  const resources = new Map(), requests = [], oldLoad = TextureLoader.prototype.load, oldValues = Material.prototype.setValues,
    oldAttribute = BufferGeometry.prototype.setAttribute, oldMatrix = InstancedMesh.prototype.setMatrixAt;
  const watch = value => { if (!resources.has(value)) { resources.set(value, 0); value.addEventListener('dispose', () => resources.set(value, resources.get(value) + 1)); } return value; };
  const wood = watch(new Texture()); wood.name = 'borrowed-wood';
  TextureLoader.prototype.load = function (url) {
    requests.push(String(url).split('/').at(-1));
    if (requests.length === failLoad) throw new Error('Synthetic Inari texture failure');
    const texture = watch(new Texture()); texture.name = requests.at(-1); return texture;
  };
  Material.prototype.setValues = function (...args) {
    watch(this); const result = oldValues.apply(this, args);
    for (const value of Object.values(this)) if (value instanceof Texture) watch(value);
    return result;
  };
  BufferGeometry.prototype.setAttribute = function (...args) { watch(this); return oldAttribute.apply(this, args); };
  InstancedMesh.prototype.setMatrixAt = function (...args) { watch(this); return oldMatrix.apply(this, args); };
  t.after(() => { TextureLoader.prototype.load = oldLoad; Material.prototype.setValues = oldValues;
    BufferGeometry.prototype.setAttribute = oldAttribute; InstancedMesh.prototype.setMatrixAt = oldMatrix; wood.dispose(); });
  return { wood, resources, requests,
    disposed() { for (const [value, count] of resources) assert.equal(count, value === wood ? 0 : 1, value.type ?? value.constructor.name); },
    retire(group) {
      // This fixture borrows wood from an external owner; the real World owns it.
      group.traverse(object => { for (const material of object.material ? Array.isArray(object.material) ? object.material : [object.material] : [])
        for (const key of Object.keys(material)) if (material[key] === wood) material[key] = null; });
      disposeSceneDrawables(group);
    } };
}

test('interleaved Inari construction preserves every texture/geometry/instance record and lantern state', t => {
  const f = fixture(t), sync = createInariTrail(f.wood), expected = signature(sync.group), requestOrder = [...f.requests];
  f.retire(sync.group); f.requests.length = 0;
  const first = createInariTrailSteps(f.wood), second = createInariTrailSteps(f.wood); let a, b;
  try {
    for (let i = 0; i < 10000 && (!a?.done || !b?.done); i++) { if (!a?.done) a = first.next(); if (!b?.done) b = second.next(); }
    assert.ok(a.done && b.done); assert.deepEqual(signature(a.value.group), expected); assert.deepEqual(signature(b.value.group), expected);
    assert.deepEqual(f.requests, [...requestOrder, ...requestOrder]);
    for (const result of [a.value, b.value]) {
      const light = result.group.children.at(-1); assert.equal(light.visible, false);
      result.setLanterns(true); assert.equal(light.visible, true); result.setLanterns(false); assert.equal(light.visible, false);
      f.retire(result.group);
    }
    f.disposed();
  } finally { first.return(); second.return(); }
});

for (const point of ['paving', 'architecture']) test(`Inari cancellation at ${point} releases partial and orphan resources while retaining borrowed wood`, t => {
  const f = fixture(t), steps = createInariTrailSteps(f.wood); let reached = false;
  try {
    for (let i = 0; i < 10000; i++) {
      assert.equal(steps.next().done, false);
      const maps = [...f.resources.keys()].filter(value => value instanceof Texture && value.image?.width === 256);
      if (point === 'paving' || maps.length === 6) { reached = true; break; }
    }
    assert.ok(reached); steps.return(); steps.return(); f.disposed();
  } finally { steps.return(); }
});

test('Inari partial image request failure releases the earlier map without taking wood ownership', t => {
  const f = fixture(t, 2), steps = createInariTrailSteps(f.wood);
  assert.throws(() => steps.next(), /Synthetic Inari texture failure/); f.disposed();
});

test('finish iterator.throw releases completed maps/materials and keeps input samplers', t => {
  const f = fixture(t), stone = f.wood, normal = new Texture(), steps = inariFinishesSteps(stone, normal); let reached = false;
  let normalDisposals = 0; normal.addEventListener('dispose', () => { normalDisposals++; });
  try {
    for (let i = 0; i < 600; i++) {
      assert.equal(steps.next().done, false);
      if ([...f.resources.keys()].some(value => value instanceof Material)) { reached = true; break; }
    }
    assert.ok(reached); assert.throws(() => steps.throw(new Error('Synthetic finish cancellation')), /Synthetic finish cancellation/);
    f.disposed(); assert.equal(normalDisposals, 0);
  } finally { steps.return(); normal.dispose(); }
});
