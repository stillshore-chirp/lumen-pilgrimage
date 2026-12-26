import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SoundBank } from '../src/coast/soundBank.ts';

function makeBuffer(length = 401) {
  const pcm = new Float32Array(length);
  return {
    length, sampleRate: 1000, duration: length / 1000, numberOfChannels: 1,
    getChannelData: () => pcm, copyToChannel: data => pcm.set(data),
  };
}

test('a world decodes once and splits contacts without losing a resampled frame', async t => {
  const original = makeBuffer();
  original.getChannelData()[202] = 0.25;
  const request = t.mock.method(globalThis, 'fetch', async () => new Response('data'));
  const bank = new SoundBank({
    decodeAudioData: async () => original,
    createBuffer: (_, length) => makeBuffer(length),
  });
  await Promise.all([bank.load(['stone', 'stone']), bank.load(['stone'])]);
  await bank.load(['stone']);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(request.mock.calls[0].arguments[0], '/sound/stone.flac');
  assert.deepEqual(bank.split('stone').flatMap(b => [...b.getChannelData(0)]), [...original.getChannelData(0)]);
  bank.dispose();
  assert.throws(() => bank.get('stone'));
  await assert.rejects(bank.load(['stone']), { name: 'AbortError' });
});

test('a failed download or bad layout never supplies an alternative and can be retried', async t => {
  let attempts = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response('data', { status: ++attempts === 1 ? 404 : 200 }));
  const bank = new SoundBank({
    decodeAudioData: async () => ({ ...makeBuffer(), numberOfChannels: attempts === 2 ? 2 : 1 }),
  });
  await assert.rejects(bank.load(['../other']));
  await assert.rejects(bank.load(['air']), /Could not load/);
  await assert.rejects(bank.load(['air']), /Invalid sound/);
  assert.throws(() => bank.get('air'));
  await bank.load(['air']);
  assert.equal(bank.get('air').numberOfChannels, 1);
});

test('decoding after departure cannot repopulate the bank', async t => {
  const ready = Promise.withResolvers();
  const decoded = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async () => new Response('data'));
  const bank = new SoundBank({ decodeAudioData() { ready.resolve(); return decoded.promise; } });
  const pending = bank.load(['air']);
  await ready.promise;
  bank.dispose();
  decoded.resolve(makeBuffer());
  await assert.rejects(pending, { name: 'AbortError' });
  assert.throws(() => bank.get('air'));
});
