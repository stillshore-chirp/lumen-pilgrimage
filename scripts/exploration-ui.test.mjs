import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';

const hooks = registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.includes('/src/coast/ui/') && specifier.startsWith('./') && !specifier.endsWith('.ts')) {
      return nextResolve(`${specifier}.ts`, context);
    }
    return nextResolve(specifier, context);
  },
});
const { dispatchUICommand } = await import('../src/coast/ui/ExplorationDispatch.ts');
const { ExplorationRouteStack } = await import('../src/coast/ui/ExplorationRouteStack.ts');
hooks.deregister();

function fixture(semantics = { kind: 'action' }) {
  let runs = 0;
  let enabled = true;
  let inHandler = false;
  let synchronous = false;
  const command = {
    id: 'test.operation', activation: 'transient-user', semantics,
    read: () => ({ label: '操作', availability: enabled ? { enabled: true }
      : { enabled: false, reason: { code: 'domain.blocked', message: '操作を利用できません。' } } }),
    invoke() { ++runs; synchronous = inHandler; return Promise.resolve(); },
  };
  const view = { id: 'watch.session', revision: 1, worldRevision: 1, title: '映像を見る', controls: [command], breadcrumb: [], status: [], close() {} };
  const invocation = (fields = {}) => ({ commandId: command.id, source: 'dom', gesture: 'trusted-dom', at: 1,
    viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision, ...fields });
  return { command, view, invocation, get runs() { return runs; }, get synchronous() { return synchronous; },
    set enabled(value) { enabled = value; }, set inHandler(value) { inHandler = value; } };
}

test('dispatch invokes a permission-sensitive operation synchronously and leaves its completion asynchronous', async () => {
  const f = fixture();
  f.inHandler = true;
  const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation());
  f.inHandler = false;
  assert.equal(result.kind, 'invoked');
  assert.equal(f.runs, 1);
  assert.equal(f.synchronous, true);
  await result.completion;
});

test('stale view, world, command and unavailable operations cannot invoke an old closure', () => {
  const f = fixture();
  for (const fields of [{ viewId: 'old' }, { viewRevision: 0 }, { worldRevision: 0 }, { commandId: 'old' }]) {
    const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation(fields));
    assert.equal(result.kind, 'blocked');
    assert.equal(result.reason.code, 'ui.stale-invocation');
  }
  f.enabled = false;
  const result = dispatchUICommand(f.view, f.command.id, undefined, f.invocation());
  assert.equal(result.kind, 'blocked');
  assert.equal(result.reason.code, 'domain.blocked');
  assert.equal(f.runs, 0);
});

test('readonly outputs and invalid range or choice values have no side effects', () => {
  for (const [semantics, value] of [[{ kind: 'output' }, undefined], [{ kind: 'range', min: 0, max: 100, step: 1, unit: '%' }, 101],
    [{ kind: 'choice', options: [{ value: 'valid', label: '選択肢' }] }, 'invalid']]) {
    const f = fixture(semantics);
    assert.equal(dispatchUICommand(f.view, f.command.id, value, f.invocation()).kind, 'blocked');
    assert.equal(f.runs, 0);
  }
});

test('choice availability and missing gesture return their current recovery reason', () => {
  const f = fixture({ kind: 'choice', options: [{ value: 'blocked', label: '空間音響', availability: {
    enabled: false, reason: { code: 'audio.route-failed', message: 'ステレオを選んでください。', recoveryCommandId: 'audio.stereo' },
  } }] });
  const result = dispatchUICommand(f.view, f.command.id, 'blocked', f.invocation());
  assert.equal(result.kind, 'blocked');
  assert.equal(result.reason.recoveryCommandId, 'audio.stereo');
  const action = fixture();
  assert.equal(dispatchUICommand(action.view, action.command.id, undefined, action.invocation({ gesture: 'none' })).kind, 'blocked');
  assert.equal(action.runs, 0);
});

test('route Back restores UI context while Close and world bind invalidate captured presses', () => {
  const routes = new ExplorationRouteStack();
  routes.open({ kind: 'equipment', page: 'devices', roomId: '01' });
  const before = routes.revision;
  routes.push({ kind: 'device', sectionId: 'lighting-01', entry: 'remote' }, 'nav.device.lighting-01', 180);
  const restored = routes.back();
  assert.equal(restored.route.roomId, '01');
  assert.equal(restored.focusId, 'nav.device.lighting-01');
  assert.equal(restored.scrollTop, 180);
  assert.ok(routes.revision > before);
  const world = routes.worldRevision;
  routes.bindWorld();
  assert.equal(routes.worldRevision, world + 1);
  routes.close();
  assert.equal(routes.current, undefined);
  assert.equal(routes.canGoBack, false);
});
