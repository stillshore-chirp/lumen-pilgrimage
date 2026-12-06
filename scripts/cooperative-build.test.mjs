import assert from 'node:assert/strict';
import { test } from 'node:test';
import { drainBuild, runCooperativeBuild } from '../src/coast/cooperativeBuild.ts';

function fixture(trace, count = 4) {
  return (function* () {
    try {
      for (let i = 0; i < count; ++i) { trace.push(i); yield; }
      return trace.filter(value => typeof value === 'number').join(',');
    } finally { trace.push('released'); }
  })();
}

function tickingClock(t) {
  let tick = 0;
  t.mock.method(performance, 'now', () => tick++);
}

test('cooperative and synchronous construction preserve work order and the final value', async t => {
  tickingClock(t);
  const sync = [], async = [], turns = [];
  const expected = drainBuild(fixture(sync));
  const actual = await runCooperativeBuild(fixture(async), {
    budgetMs: 1, yieldTask: async () => { turns.push(async.slice()); },
  });
  assert.equal(actual, expected);
  assert.deepEqual(async, sync);
  assert.deepEqual(turns, [[0], [0, 1], [0, 1, 2], [0, 1, 2, 3]]);
});

test('abort closes a partially built candidate without waiting for the pending continuation', async t => {
  tickingClock(t);
  const controller = new AbortController(), trace = [];
  let release;
  const pending = runCooperativeBuild(fixture(trace), {
    signal: controller.signal, budgetMs: 1,
    yieldTask: () => new Promise(resolve => { release = resolve; }),
  });
  assert.deepEqual(trace, [0]);
  const rejection = assert.rejects(pending, error => error === controller.signal.reason);
  controller.abort(); await rejection;
  assert.deepEqual(trace, [0, 'released']);
  release(); await Promise.resolve(); await Promise.resolve();
  assert.deepEqual(trace, [0, 'released']);
});

test('a failed browser continuation releases candidate resources and stops later work', async t => {
  tickingClock(t);
  const trace = [], failure = new Error('fixture-continuation-failure');
  await assert.rejects(runCooperativeBuild(fixture(trace), {
    budgetMs: 1, yieldTask: () => Promise.reject(failure),
  }), error => error === failure);
  assert.deepEqual(trace, [0, 'released']);
});

test('an already cancelled request performs no construction', async () => {
  const controller = new AbortController(), trace = []; controller.abort();
  await assert.rejects(runCooperativeBuild(fixture(trace), { signal: controller.signal }),
    error => error === controller.signal.reason);
  assert.deepEqual(trace, []);
});

test('construction exceptions run cleanup in either execution mode', async () => {
  const traces = [[], []], failure = new Error('fixture-construction-failure');
  const build = trace => (function* () {
    try { trace.push('allocated'); yield; throw failure; }
    finally { trace.push('released'); }
  })();
  assert.throws(() => drainBuild(build(traces[0])), error => error === failure);
  await assert.rejects(runCooperativeBuild(build(traces[1])), error => error === failure);
  assert.deepEqual(traces, [['allocated', 'released'], ['allocated', 'released']]);
});
