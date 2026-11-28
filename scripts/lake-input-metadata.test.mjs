import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Box3, Group, Object3D, Texture, TextureLoader, Vector3 } from 'three';

const sourceRoot = new URL('../src/', import.meta.url).href;
const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('.') && context.parentURL?.startsWith(sourceRoot)
      && !/\.[a-z]+$/i.test(specifier)) {
      const target = new URL(`${specifier}.ts`, context.parentURL);
      if (target.href.startsWith(sourceRoot) && existsSync(fileURLToPath(target))) return nextResolve(target.href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    return url.startsWith(sourceRoot) && result.source ? { ...result,
      source: result.source.toString().replaceAll('import.meta.env.BASE_URL', "'/'") } : result;
  },
});
const { buildLakeAndon, describeLakeAndonGrabOperations } = await import('../src/coast/world/lake/lakeAndon.ts');
const { disposeSceneDrawables } = await import('../src/coast/disposeSceneDrawables.ts');
hooks.deregister();

test('andon metadata never constructs a target or reads live state and returns isolated safe data', () => {
  const forbidden = () => { throw new Error('Metadata touched a live target'); };
  const loader = TextureLoader.prototype.load;
  const add = Group.prototype.add;
  const getWorldPosition = Object3D.prototype.getWorldPosition;
  TextureLoader.prototype.load = forbidden;
  Group.prototype.add = forbidden;
  Object3D.prototype.getWorldPosition = forbidden;
  try {
    const [entry] = describeLakeAndonGrabOperations();
    assert.deepEqual(Object.keys(entry).sort(),
      ['adapter', 'featureBindings', 'id', 'invokes', 'kind', 'routes', 'sceneInteraction', 'source', 'surface']);
    assert.equal(entry.id, 'lake.andon.grab');
    assert.equal(entry.kind, 'scene-input');
    assert.equal(entry.surface, 'scene-input');
    assert.equal(entry.invokes, true);
    assert.deepEqual(entry.featureBindings, [{ featureId: entry.id }]);
    assert.deepEqual(entry.routes, []);
    assert.deepEqual(entry.sceneInteraction, { targetId: 'lake.andon', trigger: 'grab', effect: { kind: 'direct' },
      reach: { metric: 'ray-distance', maxDistance: 2.25, conditions: [] },
      selection: { scope: 'source-group', policy: 'nearest' } });
    entry.sceneInteraction.reach.maxDistance = 999;
    entry.featureBindings[0].featureId = 'consumer.changed';
    const [fresh] = describeLakeAndonGrabOperations();
    assert.equal(fresh.sceneInteraction.reach.maxDistance, 2.25);
    assert.deepEqual(fresh.featureBindings, [{ featureId: 'lake.andon.grab' }]);
  } finally {
    TextureLoader.prototype.load = loader;
    Group.prototype.add = add;
    Object3D.prototype.getWorldPosition = getWorldPosition;
  }
});

test('andon metadata shares the real grab target identity and reach without invoking its callbacks', () => {
  const loader = TextureLoader.prototype.load;
  TextureLoader.prototype.load = () => new Texture();
  const parent = new Group();
  let futonReads = 0;
  try {
    const andon = buildLakeAndon(parent, new Box3(new Vector3(100, 100, 100), new Vector3(101, 101, 101)), () => {
      futonReads += 1;
      throw new Error('Metadata read futon placement');
    });
    const target = andon.grabTarget;
    const position = target.object.position.clone();
    const visible = target.object.visible;
    target.available = target.hitDistance = target.floorHeight = target.constrainCarry = () => {
      throw new Error('Metadata invoked a grab callback');
    };
    const [entry] = describeLakeAndonGrabOperations();
    assert.equal(entry.sceneInteraction.targetId, target.id);
    assert.equal(entry.id, `${target.id}.grab`);
    assert.equal(entry.sceneInteraction.reach.maxDistance, target.reach);
    assert.equal(target.label, '行灯');
    assert.equal(futonReads, 0);
    assert.ok(target.object.position.equals(position));
    assert.equal(target.object.visible, visible);
  } finally {
    TextureLoader.prototype.load = loader;
    disposeSceneDrawables(parent);
  }
});
