import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { test } from 'node:test';
import { createExplorationFrame } from '../src/coast/explorationFrame.ts';
import { travel } from '../src/coast/worldTravel.ts';

test('frame timing, viewer identity and presentation precede mirror and deferred work', () => {
  const order = [], intervals = [];
  const desktop = {}, xr = {}, frame = {};
  let previous = 0, immersive = false;
  const check = (viewer, mode) => {
    assert.equal(mode, immersive);
    assert.equal(viewer, immersive ? xr : desktop);
  };
  const render = createExplorationFrame({
    previous: () => previous,
    begin(now) { previous = now; order.push('begin'); return immersive; },
    view(input, dt, seconds, mode) {
      assert.equal(input, mode ? frame : undefined);
      intervals.push([dt, seconds]);
      order.push('view');
      return mode ? xr : desktop;
    },
    update(viewer, mode, now, input) {
      check(viewer, mode); assert.equal(now, previous); assert.equal(input, mode ? frame : undefined);
      order.push('world and audio');
    },
    draw(viewer, mode) { check(viewer, mode); order.push('draw'); },
    mirror(input) { assert.equal(input, frame); order.push('mirror'); },
    prepare(viewer, mode) { check(viewer, mode); order.push('prepare'); },
  });
  render(100);
  assert.deepEqual(order.splice(0), ['begin', 'view', 'world and audio', 'draw', 'prepare']);
  immersive = true;
  render(350, frame);
  assert.deepEqual(order.splice(0), ['begin', 'view', 'world and audio', 'draw', 'mirror', 'prepare']);
  immersive = false;
  render(340); render(356);
  assert.deepEqual(intervals, [[0, 0], [.05, .25], [0, 0], [.016, .016]]);
});

function requestFixture(stopAt, failAt) {
  const events = [], build = new AbortController(), lifetime = new AbortController();
  const mark = name => {
    events.push(name);
    if (stopAt === name) build.abort();
    if (failAt === name) throw new Error('destination failure');
  };
  const scene = {}, record = {};
  const request = {
    build, lifetime: lifetime.signal, current: () => !build.signal.aborted,
    async yieldFrame() { mark('yield'); },
    async load() { mark('load'); return scene; },
    async waitForScenery() { mark('scenery'); },
    begin() { mark('begin'); return record; },
    async settle() { mark('settle'); },
    ready: value => value === record,
    release(value) { assert.equal(value, record); mark('release'); },
    async prepareAudio() { mark('audio'); return () => mark('finish'); },
    create(value) {
      assert.equal(value, scene);
      mark('create');
      return { async prepare() { mark('prepare'); }, publish() { mark('publish'); }, dispose() { mark('dispose'); } };
    },
    discard(value) { assert.equal(value, scene); mark('discard'); },
    failed() { mark('failed'); }, detach() { mark('detach'); },
  };
  return { events, async run() {
    await travel(request);
    assert.equal(getEventListeners(lifetime.signal, 'abort').length, 0);
    assert.equal(events.filter(name => name === 'detach').length, 1);
  } };
}

test('a cancelled trip releases only acquired resources and never publishes or rolls back a newer request', async () => {
  for (const phase of ['yield', 'load', 'scenery', 'settle', 'audio', 'prepare']) {
    const fixture = requestFixture(phase);
    await fixture.run();
    const events = fixture.events;
    assert.ok(!events.includes('failed') && !events.includes('publish'));
    assert.equal(events.filter(e => e === 'finish').length, Number(events.includes('audio')));
    assert.equal(events.filter(e => e === 'release').length, Number(events.includes('begin')));
    assert.equal(events.filter(e => e === 'discard').length, Number(events.includes('load') && !events.includes('create')));
    assert.equal(events.filter(e => e === 'dispose').length, Number(events.includes('create')));
  }
});

test('candidate failure releases shared audio and the candidate, then retry publishes exactly once', async () => {
  const failed = requestFixture(null, 'prepare');
  await failed.run();
  assert.deepEqual(failed.events.slice(-5), ['finish', 'dispose', 'failed', 'release', 'detach']);
  const retry = requestFixture();
  await retry.run();
  assert.deepEqual(retry.events, ['yield', 'load', 'scenery', 'begin', 'settle', 'audio', 'create',
    'prepare', 'release', 'detach', 'publish', 'finish']);
});
