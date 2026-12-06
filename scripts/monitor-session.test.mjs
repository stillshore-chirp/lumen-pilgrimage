import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MonitorReceiver, MonitorSender, monitorVideoBitrate } from '../src/monitor/monitorSession.ts';
import { preserveMonitorOpusStereo } from '../src/monitor/monitorAudioNegotiation.ts';

class Track extends EventTarget {
  readyState = 'live';
  enabled = true;

  constructor(kind) {
    super();
    this.kind = kind;
  }

  getSettings() { return { width: 320, height: 180, frameRate: 60 }; }

  stop() {
    this.readyState = 'ended';
  }

  end() {
    this.stop();
    this.dispatchEvent(new Event('ended'));
  }
}

class Stream {
  constructor(tracks = []) { this.tracks = tracks; }
  getTracks() { return this.tracks; }
  getVideoTracks() { return this.tracks.filter((track) => track.kind === 'video'); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
  addTrack(track) { this.tracks.push(track); }
}

function installTransport(t) {
  const peers = [];
  class Peer extends EventTarget {
    iceGatheringState = 'new';
    connectionState = 'new';
    remoteDescription = null;
    localDescription = null;
    signalingState = 'stable';
    transceivers = [];

    constructor(options) {
      super();
      assert.deepEqual(options, { iceServers: [] });
      peers.push(this);
    }

    addTransceiver(track, options) {
      this.transceivers.push({ track, options });
    }

    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0' }; }
    async setRemoteDescription(description) {
      this.remoteDescription = description;
      this.signalingState = description.type === 'offer' ? 'have-remote-offer' : 'stable';
    }

    async setLocalDescription(description) {
      this.localDescription = description;
      this.signalingState = description.type === 'offer' ? 'have-local-offer' : 'stable';
      this.iceGatheringState = 'gathering';
    }

    finishIce() {
      this.iceGatheringState = 'complete';
      this.localDescription.sdp += '\r\na=candidate:local';
      this.dispatchEvent(new Event('icegatheringstatechange'));
    }

    receive(track) {
      this.dispatchEvent(Object.assign(new Event('track'), { track }));
    }

    setConnectionState(state) {
      this.connectionState = state;
      this.dispatchEvent(new Event('connectionstatechange'));
    }

    close() { this.signalingState = 'closed'; this.setConnectionState('closed'); }
  }

  for (const [name, value] of [['RTCPeerConnection', Peer], ['MediaStream', Stream]]) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  return peers;
}

function installSignaling(t, initial = {}) {
  let snapshot = { revision: 1, phase: 'waiting', audio: { available: false, output: 'both' }, ...initial };
  function currentSnapshot() {
    return snapshot.phase === 'approved'
      ? { authorization: { approvalRemainingMs: 8 * 60 * 60_000, activityRemainingMs: 90_000 }, ...snapshot }
      : snapshot;
  }

  const pending = new Set();
  const calls = [];
  const overrides = {};
  function publish(changes) {
    snapshot = { ...snapshot, revision: snapshot.revision + 1, ...changes };
    for (const resume of pending) resume();
    pending.clear();
  }

  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.match(url, /^\/api\/virtual-monitor\//);
    assert.equal(options.method, 'POST');
    assert.equal(options.cache, 'no-store');
    const action = url.split('/').pop();
    const payload = JSON.parse(options.body);
    calls.push({ action, payload, options });
    if (overrides[action]) {
      const result = await overrides[action](payload);
      if (result) return result;
    }
    switch (action) {
      case 'create':
        return Response.json({ sessionId: 'session', token: 'sender-token', code: 'AAAA-BBBB-CCCC', snapshot: currentSnapshot() });
      case 'join':
        return Response.json({ sessionId: payload.code, token: 'viewer-token', snapshot: currentSnapshot() });
      case 'audio': publish({ audio: payload.audio }); break;
      case 'approve': publish({ phase: payload.accept ? 'approved' : 'closed' }); break;
      case 'offer': publish({ offer: payload.description }); break;
      case 'answer': publish({ answer: payload.description }); break;
      case 'close': publish({ phase: 'closed' }); break;
      case 'poll':
        options.signal.throwIfAborted();
        if (snapshot.revision === payload.revision) {
          await new Promise((resolve, reject) => {
            const abort = () => {
              pending.delete(resume);
              reject(options.signal.reason);
            };
            const resume = () => {
              options.signal.removeEventListener('abort', abort);
              resolve();
            };
            pending.add(resume);
            options.signal.addEventListener('abort', abort, { once: true });
          });
        }
        break;
    }
    return Response.json({ snapshot: currentSnapshot() });
  });
  return { calls, overrides, publish };
}

async function until(condition, description) {
  for (let turn = 0; turn < 30; turn += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail(description);
}

test('sender waits for one approval and gathers LAN candidates before sharing', async (t) => {
  const peers = installTransport(t);
  const { calls, publish } = installSignaling(t);
  const states = [];
  const sender = new MonitorSender({ onState: (state) => states.push(state) });
  t.after(() => sender.stop());
  const video = new Track('video');
  const audio = new Track('audio');
  await sender.start(new Stream([video, audio]), { available: true, output: 'pc' });
  assert.equal(states.at(-1).code, 'AAAA-BBBB-CCCC');
  assert.equal(audio.enabled, false);
  assert.equal(peers.length, 0);

  publish({ phase: 'pending', verification: '123456' });
  await until(() => states.at(-1).phase === 'approval', 'approval state missing');
  assert.equal(states.at(-1).verification, '123456');
  assert.equal(peers.length, 0);
  await Promise.all([sender.decide(true), sender.decide(false)]);
  assert.deepEqual(calls.filter(({ action }) => action === 'approve').map(({ payload }) => payload.accept), [true]);
  await until(() => peers[0]?.iceGatheringState === 'gathering', 'ICE gathering did not start');
  assert.ok(calls.every(({ action }) => action !== 'offer'));
  assert.deepEqual(peers[0].transceivers.map(({ track, options }) => [track.kind, options.direction]), [
    ['video', 'sendonly'], ['audio', 'sendonly'],
  ]);

  assert.deepEqual(peers[0].transceivers[0].options.sendEncodings, [{ maxFramerate: 60, maxBitrate: 2_000_000 }]);
  assert.equal(peers[0].transceivers[1].options.sendEncodings, undefined);
  peers[0].finishIce();
  await until(() => calls.some(({ action }) => action === 'offer'), 'offer was not sent');
  const offer = calls.find(({ action }) => action === 'offer');
  assert.match(offer.payload.description.sdp, /a=candidate:/);
  assert.equal(offer.options.headers.Authorization, 'Bearer sender-token');
  publish({ answer: { type: 'answer', sdp: 'v=0' } });
  await until(() => peers[0].remoteDescription?.type === 'answer', 'remote answer was not applied');
  peers[0].setConnectionState('connected');
  assert.equal(states.at(-1).phase, 'connected');

  await sender.updateAudio({ available: true, output: 'viewer' });
  assert.equal(audio.enabled, true);
  audio.end();
  await until(() => calls.filter(({ action }) => action === 'audio').at(-1).payload.audio.available === false, 'audio end was not signaled');
  assert.equal(video.readyState, 'live');

  video.end();
  assert.equal(states.at(-1).phase, 'ended');
  assert.equal(peers[0].connectionState, 'closed');
  assert.equal(calls.at(-1).action, 'close');
  assert.equal(calls.at(-1).options.keepalive, true);
});

test('denying a viewer stops capture and does not open a peer', async (t) => {
  const peers = installTransport(t);
  const { publish } = installSignaling(t);
  const states = [];
  const sender = new MonitorSender({ onState: (state) => states.push(state) });
  t.after(() => sender.stop());
  const video = new Track('video');
  await sender.start(new Stream([video]), { available: true, output: 'both' });
  assert.equal(states.at(-1).audio.available, false);
  publish({ phase: 'pending', verification: '123456' });
  await until(() => states.at(-1).phase === 'approval', 'approval state missing');
  await sender.decide(false);
  assert.equal(states.at(-1).phase, 'ended');
  assert.equal(states.at(-1).verification, undefined);
  assert.equal(video.readyState, 'ended');
  assert.equal(peers.length, 0);
});

test('receiver publishes and releases one stream when track and connection arrive in either order', async (t) => {
  const peers = installTransport(t);
  const { calls, publish } = installSignaling(t, { phase: 'pending', verification: '123456' });
  const states = [];
  const streams = [];
  const receiver = new MonitorReceiver({ onState: (state) => states.push(state), onStream: (stream) => streams.push(stream) });
  t.after(() => receiver.disconnect());

  for (const videoFirst of [true, false]) {
    publish({ phase: 'pending', offer: undefined, verification: '123456' });
    await receiver.connect('AAAA-BBBB-CCCC');
    assert.equal(states.at(-1).phase, 'approval');
    assert.equal(states.at(-1).verification, '123456');
    assert.equal(calls.at(-1).action, 'poll');
    assert.equal(calls.filter(({ action }) => action === 'join').at(-1).payload.code, 'AAAABBBBCCCC');

    publish({ phase: 'approved', offer: { type: 'offer', sdp: 'v=0' } });
    await until(() => peers.at(-1)?.iceGatheringState === 'gathering', 'receiver did not create an answer');
    const peer = peers.at(-1);
    peer.finishIce();
    const video = new Track('video');
    const audio = new Track('audio');
    const streamCount = streams.length;
    peer.receive(audio);
    if (videoFirst) peer.receive(video);
    peer.setConnectionState('connected');
    if (!videoFirst) {
      assert.equal(streams.length, streamCount);
      peer.receive(video);
    }
    assert.equal(states.at(-1).phase, 'connected');
    assert.equal(streams.length, streamCount + 1);
    assert.deepEqual(streams.at(-1).getTracks(), [audio, video]);

    publish({ audio: { available: true, output: 'viewer' } });
    await until(() => states.at(-1).audio.available, 'receiver audio metadata was not updated');
    peer.setConnectionState('connected');
    assert.equal(streams.length, streamCount + 1);
    receiver.disconnect();
    assert.equal(streams.at(-1), null);
    assert.equal(streams.length, streamCount + 2);
    assert.equal(video.readyState, 'ended');
    assert.equal(audio.readyState, 'ended');
  }
});

test('audio arriving after connected video republishes the same AV container without native addtrack events', async t => {
  const peers = installTransport(t);
  installSignaling(t, { phase: 'approved', audio: { available: true, output: 'both' }, offer: { type: 'offer', sdp: 'v=0' } });
  const streams = [];
  const receiver = new MonitorReceiver({ onState() {}, onStream: stream => streams.push(stream) });
  t.after(() => receiver.disconnect());
  await receiver.connect('AAAA-BBBB-CCCC');
  await until(() => peers[0]?.iceGatheringState === 'gathering', 'receiver did not create an answer');
  const peer = peers[0], video = new Track('video'), audio = new Track('audio');
  peer.finishIce(); peer.receive(video); peer.setConnectionState('connected');
  assert.equal(streams.length, 1);
  const stream = streams[0];
  assert.deepEqual(stream.getAudioTracks(), []);
  peer.receive(audio);
  assert.equal(streams.length, 2, 'the owner must be notified because script addTrack emits no stream event');
  assert.equal(streams[1], stream);
  assert.deepEqual(stream.getTracks(), [video, audio]);
  peer.setConnectionState('connected');
  assert.equal(streams.length, 2, 'an unchanged connected notification does not republish media');
  assert.equal(video.readyState, 'live');
  assert.equal(audio.readyState, 'live');
});

test('late pairing responses are closed without publishing stale state', async (t) => {
  const peers = installTransport(t);
  const { calls, overrides } = installSignaling(t, { phase: 'pending', verification: '123456' });
  const states = [];
  const receiver = new MonitorReceiver({ onState: (state) => states.push(state), onStream: () => {} });
  t.after(() => receiver.disconnect());
  const allocation = Promise.withResolvers();
  overrides.join = () => allocation.promise;
  const joining = receiver.connect('aaaa bbbb cccc');
  await receiver.connect('AAAA-BBBB-CCCC');
  assert.equal(calls.filter(({ action }) => action === 'join').length, 1);
  receiver.disconnect();
  allocation.resolve();
  await joining;

  assert.deepEqual(states.map(({ phase }) => phase), ['connecting', 'ended']);
  assert.equal(calls.at(-1).action, 'close');
  assert.equal(calls.at(-1).payload.sessionId, 'AAAABBBBCCCC');
  assert.equal(calls.at(-1).options.headers.Authorization, 'Bearer viewer-token');
  assert.equal(peers.length, 0);
});

for (const { name, terminalStatus, delays, phase } of [
  {
    name: 'session expiry ends playback after repeated transient poll failures',
    terminalStatus: 404, delays: [1_000, 2_000, 4_000, 8_000, 8_000], phase: 'ended',
  },
  { name: 'authorization failure ends playback immediately', terminalStatus: 403, delays: [], phase: 'failed' },
  { name: 'explicit disconnect cancels the scheduled poll retry', terminalStatus: 503, delays: [1_000], phase: 'ended' },
]) {
  test(name, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const peers = installTransport(t);
    const { calls, overrides, publish } = installSignaling(t, { phase: 'approved', offer: { type: 'offer', sdp: 'v=0' } });
    const states = [];
    const streams = [];
    const receiver = new MonitorReceiver({ onState: state => states.push(state), onStream: stream => streams.push(stream) });
    t.after(() => receiver.disconnect());

    await receiver.connect('AAAA-BBBB-CCCC');
    await until(() => peers[0]?.iceGatheringState === 'gathering', 'receiver did not start ICE gathering');
    const [peer] = peers;
    peer.finishIce();
    const video = new Track('video');
    peer.receive(video);
    peer.setConnectionState('connected');
    await until(() => calls.filter(call => call.action === 'poll').length >= 2, 'receiver did not start polling');
    const [stream] = streams;

    const revisions = [];
    overrides.poll = ({ revision }) => {
      revisions.push(revision);
      return new Response(null, { status: revisions.length <= delays.length ? 503 : terminalStatus });
    };
    publish({ audio: { available: true, output: 'viewer' } });
    await until(() => revisions.length === 1, 'receiver did not poll after update');

    for (const [index, delay] of delays.entries()) {
      assert.equal(states.at(-1).phase, 'connected');
      assert.deepEqual(peers, [peer]);
      assert.deepEqual(streams, [stream]);
      assert.equal(video.readyState, 'live');
      t.mock.timers.tick(delay - 1);
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(revisions.length, index + 1, 'receiver should wait before polling again');
      t.mock.timers.tick(1);
      await until(() => revisions.length === index + 2, 'receiver did not retry the poll');
    }

    if (terminalStatus === 503) {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(states.at(-1).phase, 'connected');
      receiver.disconnect();
    }
    await until(() => states.at(-1).phase === phase, 'receiver did not end playback');
    t.mock.timers.tick(16_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(revisions.length, delays.length + 1, 'no retry remains after teardown');
    assert.equal(new Set(revisions).size, 1, 'retrying a poll uses the last received revision');
    assert.equal(peer.connectionState, 'closed');
    assert.equal(video.readyState, 'ended');
    assert.deepEqual(streams, [stream, null]);
    assert.equal(calls.filter(call => call.action === 'close').length, terminalStatus === 404 ? 0 : 1);
  });
}

for (const { terminal, expectedPhase, closes } of [
  { terminal: 'stop', expectedPhase: 'ended', closes: 1 },
  { terminal: 404, expectedPhase: 'ended', closes: 0 },
  { terminal: 403, expectedPhase: 'failed', closes: 1 },
]) {
  test(`audio-setting retries end at ${terminal}`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const peers = installTransport(t);
    const { calls, overrides, publish } = installSignaling(t);
    const states = [];
    const sender = new MonitorSender({ onState: state => states.push(state) });
    t.after(() => sender.stop());
    const video = new Track('video');
    const audio = new Track('audio');
    await sender.start(new Stream([video, audio]), { available: true, output: 'both' });
    publish({ phase: 'approved' });
    await until(() => peers[0]?.iceGatheringState === 'gathering', 'sender did not start ICE gathering');
    const [peer] = peers;
    peer.finishIce();
    await until(() => calls.some(call => call.action === 'offer'), 'sender did not offer');
    publish({ answer: { type: 'answer', sdp: 'v=0' } });
    await until(() => peer.remoteDescription?.type === 'answer', 'sender did not apply the answer');
    peer.setConnectionState('connected');

    const outputs = [];
    const sequences = [];
    overrides.audio = ({ audio, audioSequence }) => {
      outputs.push(audio.output);
      sequences.push(audioSequence);
      const status = terminal === 403 || (terminal === 404 && outputs.length > 1) ? terminal : 503;
      return new Response(null, { status });
    };
    const first = sender.updateAudio({ available: true, output: 'pc' });
    assert.equal(audio.enabled, false);
    await until(() => outputs.length === 1, 'sender did not send the audio setting');

    if (terminal === 403) {
      await first;
    } else {
      assert.equal(states.at(-1).audioPending, true);
      assert.equal(peer.connectionState, 'connected');
      assert.equal(video.readyState, 'live');
      const newer = sender.updateAudio({ available: true, output: 'both' });
      assert.equal(audio.enabled, true);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(outputs, ['pc'], 'the new setting waits for the serialized retry');
      if (terminal === 'stop') sender.stop();
      else t.mock.timers.tick(1_000);
      await Promise.all([first, newer]);
    }

    assert.equal(states.at(-1).phase, expectedPhase);
    assert.equal(states.at(-1).audioPending, undefined);
    assert.equal(peer.connectionState, 'closed');
    assert.equal(video.readyState, 'ended');
    assert.equal(audio.readyState, 'ended');
    t.mock.timers.tick(16_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(outputs, terminal === 404 ? ['pc', 'both'] : ['pc']);
    assert.ok(sequences.every(sequence => Number.isSafeInteger(sequence) && sequence > 0));
    if (terminal === 404) assert.equal(sequences[1], sequences[0] + 1);
    assert.equal(calls.filter(call => call.action === 'close').length, closes);
  });
}

for (const { limit, approvalRemainingMs, expiresAt } of [
  { limit: 'peer activity', approvalRemainingMs: 8 * 60 * 60_000, expiresAt: 91_000 },
  { limit: 'original approval', approvalRemainingMs: 5_000, expiresAt: 5_000 },
]) {
  test(`an isolated live receiver releases media at the ${limit} deadline`, async t => {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
    t.mock.method(performance, 'now', () => Date.now());
    const peers = installTransport(t);
    const { calls, overrides, publish } = installSignaling(t, {
      phase: 'approved', offer: { type: 'offer', sdp: 'v=0' },
      authorization: { approvalRemainingMs, activityRemainingMs: 90_000 },
    });
    const states = [];
    const streams = [];
    const receiver = new MonitorReceiver({ onState: state => states.push(state), onStream: stream => streams.push(stream) });
    t.after(() => receiver.disconnect());

    await receiver.connect('AAAA-BBBB-CCCC');
    await until(() => peers[0]?.iceGatheringState === 'gathering', 'receiver did not start ICE gathering');
    const [peer] = peers;
    peer.finishIce();
    const video = new Track('video');
    peer.receive(video);
    peer.setConnectionState('connected');
    await until(() => calls.filter(call => call.action === 'poll').length >= 2, 'receiver did not start polling');
    const [stream] = streams;

    let failed = false;
    overrides.poll = () => {
      failed = true;
      return new Response(null, { status: 503 });
    };
    publish({});
    await until(() => failed, 'receiver did not encounter the signal failure');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(states.at(-1).phase, 'connected');
    assert.equal(video.readyState, 'live');

    // A successful retry refreshes activity; a new response cannot extend the original approval.
    delete overrides.poll;
    publish({ authorization: { approvalRemainingMs: 8 * 60 * 60_000, activityRemainingMs: 90_000 },
      audio: { available: true, output: 'viewer' } });
    t.mock.timers.tick(1_000);
    await until(() => states.at(-1).audio.output === 'viewer', 'receiver did not recover on the same peer');
    assert.deepEqual(peers, [peer]);
    assert.deepEqual(streams, [stream]);

    t.mock.timers.tick(expiresAt - 1_001);
    assert.equal(states.at(-1).phase, 'connected');
    assert.equal(video.readyState, 'live');
    t.mock.timers.tick(1);
    assert.equal(states.at(-1).phase, 'ended');
    assert.equal(peer.connectionState, 'closed');
    assert.equal(video.readyState, 'ended');
    assert.deepEqual(streams, [stream, null]);
    assert.equal(calls.filter(call => call.action === 'close').length, 1);
  });
}

test('a receiver requires expiration information before accepting approved media', async t => {
  const peers = installTransport(t);
  const { publish } = installSignaling(t, { phase: 'pending' });
  const states = [];
  const receiver = new MonitorReceiver({ onState: state => states.push(state), onStream: () => {} });
  t.after(() => receiver.disconnect());

  await receiver.connect('AAAA-BBBB-CCCC');
  publish({ phase: 'approved', authorization: undefined, offer: { type: 'offer', sdp: 'v=0' } });
  await until(() => states.at(-1).phase === 'failed', 'receiver did not reject an approval without expiration');
  assert.match(states.at(-1).detail, /有効期限/);
  assert.deepEqual(peers, []);
});

// Local pairing authenticates the exact launched window before transferring a private port.
const { MonitorLocalPairing, MonitorPairingSource } = await import('../src/monitor/monitorPairing.ts');
const { monitorVideoSnapshot, monitorVideoRates, measureMonitorVideo, describeMonitorVideo } = await import('../src/monitor/monitorVideoMetrics.ts');

function postEvent(host, { source, origin = host.location.origin, data, ports = [] }) {
  host.dispatchEvent(Object.assign(new Event('message'), { source, origin, data, ports }));
}

function localHost() {
  const host = new EventTarget();
  host.location = { origin: 'https://monitor.example' };
  host.opener = null;
  return host;
}

test('local launch accepts one code only from the exact same-origin launched sender', async t => {
  const host = localHost();
  let child;
  const transfers = [];
  const opened = [];
  host.open = (url, target) => {
    opened.push({ url, target });
    child = { postMessage: (data, origin, ports) => transfers.push({ data, origin, ports }) };
    return child;
  };
  const codes = [];
  const pairing = new MonitorLocalPairing(code => codes.push(code), host);
  t.after(() => pairing.cancel());
  const url = new URL('/?monitor=sender', host.location.origin);
  assert.equal(pairing.open(url), true);
  const ready = { type: 'lumen-monitor-sender-ready' };
  postEvent(host, { source: {}, data: ready });
  postEvent(host, { source: child, origin: 'https://other.example', data: ready });
  assert.equal(transfers.length, 0);
  postEvent(host, { source: child, data: ready });
  assert.equal(transfers.length, 1);
  assert.equal(transfers[0].origin, host.location.origin);
  const port = transfers[0].ports[0];
  t.after(() => port.close());
  port.postMessage({ type: 'lumen-monitor-pairing-code', code: 'bad' });
  port.postMessage({ type: 'lumen-monitor-pairing-code', code: 'AAAA-BBBB-CCCC' });
  port.postMessage({ type: 'lumen-monitor-pairing-code', code: 'DDDD-EEEE-FFFF' });
  await until(() => codes.length > 0, 'local code was not delivered');
  assert.deepEqual(codes, ['AAAA-BBBB-CCCC']);
  assert.deepEqual(opened, [{ url: url.href, target: '_blank' }]);
  assert.equal(pairing.open(new URL('https://other.example/')), false);
});

test('cancelling a handoff prevents an old channel or window from enrolling a later attempt', async t => {
  const host = localHost();
  const children = [];
  const ports = [];
  host.open = () => {
    const child = { postMessage: (_data, _origin, transfer) => ports.push(transfer[0]) };
    children.push(child);
    return child;
  };
  const codes = [];
  const pairing = new MonitorLocalPairing(code => codes.push(code), host);
  t.after(() => { pairing.cancel(); for (const port of ports) port.close(); });
  const url = new URL('/?monitor=sender', host.location.origin);
  pairing.open(url);
  postEvent(host, { source: children[0], data: { type: 'lumen-monitor-sender-ready' } });
  pairing.cancel();
  pairing.open(url);
  ports[0].postMessage({ type: 'lumen-monitor-pairing-code', code: 'AAAA-BBBB-CCCC' });
  postEvent(host, { source: children[0], data: { type: 'lumen-monitor-sender-ready' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ports.length, 1);
  assert.deepEqual(codes, []);
  host.open = () => null;
  assert.equal(pairing.open(url), false);
});

test('sender detaches opener immediately and sends only a single code over its authenticated port', async t => {
  const host = localHost();
  const ready = [];
  const opener = { postMessage: (data, origin) => ready.push({ data, origin }) };
  host.opener = opener;
  const source = new MonitorPairingSource(host);
  t.after(() => source.dispose());
  assert.equal(host.opener, null);
  assert.deepEqual(ready, [{ data: { type: 'lumen-monitor-sender-ready' }, origin: host.location.origin }]);
  const channel = new MessageChannel();
  t.after(() => { channel.port1.close(); channel.port2.close(); });
  const received = [];
  channel.port1.onmessage = ({ data }) => received.push(data);
  source.publish('AAAA-BBBB-CCCC');
  postEvent(host, { source: {}, data: { type: 'lumen-monitor-pairing-port' }, ports: [channel.port2] });
  postEvent(host, { source: opener, origin: 'https://other.example', data: { type: 'lumen-monitor-pairing-port' }, ports: [channel.port2] });
  assert.deepEqual(received, []);
  postEvent(host, { source: opener, data: { type: 'lumen-monitor-pairing-port' }, ports: [channel.port2] });
  await until(() => received.length > 0, 'sender handoff missing');
  source.publish('DDDD-EEEE-FFFF');
  assert.deepEqual(received, [{ type: 'lumen-monitor-pairing-code', code: 'AAAA-BBBB-CCCC' }]);
});

test('video diagnostics measure each counter interval and preserve missing or reset metrics', () => {
  const report = rows => new Map(rows.map(row => [row.id, row]));
  const source = (frames, timestamp = 1000) => ({ id: 'source', type: 'media-source', kind: 'video', frames, timestamp, width: 640, height: 360, trackIdentifier: 'private-label' });
  const send = (framesSent, timestamp = 1000) => ({ id: 'send', type: 'outbound-rtp', kind: 'video', framesSent, framesEncoded: framesSent, timestamp, qualityLimitationReason: 'cpu', address: 'private-address' });
  const first = monitorVideoSnapshot(report([source(60), send(60)]));
  const second = monitorVideoSnapshot(report([source(240, 4000), send(210, 4000)]));
  const rates = monitorVideoRates(first, second);
  assert.equal(rates.captureFps, 60);
  assert.equal(rates.sentFps, 50);
  assert.equal(rates.encodedFps, 50);
  assert.equal(rates.durationMs, 3000);
  assert.equal(rates.qualityLimitation, 'cpu');
  assert.equal(rates.decodedFps, undefined);
  assert.equal(JSON.stringify(second).includes('private'), false);
  assert.equal(monitorVideoRates(first, monitorVideoSnapshot(report([source(1, 4000)]))).captureFps, undefined);
  assert.equal(monitorVideoRates(first, monitorVideoSnapshot(report([{ ...source(240, 4000), id: 'new-source' }]))).captureFps, undefined);
  assert.equal(monitorVideoRates(first, monitorVideoSnapshot(report([source(60, 4000)]))).captureFps, 0);
});

test('video measurement cancels promptly and never converts absent counters into zero fps', async () => {
  const abort = new AbortController();
  const read = async () => ({ counters: [] });
  const pending = measureMonitorVideo(read, abort.signal, undefined, 10_000);
  await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  const result = await measureMonitorVideo(read, new AbortController().signal, undefined, 1);
  assert.equal(result.sentFps, undefined);
  assert.equal(result.presentedFps, undefined);
  assert.match(describeMonitorVideo(result, 'sender'), /取得 未取得.*送信 未取得/);
  assert.match(describeMonitorVideo(result, 'viewer'), /受信 未取得.*デコード 未取得/);
});

test('presentation measurements include frozen time and distinguish zero, one and missing callbacks', async () => {
  async function observe(frames) {
    let callback;
    let handle = 0;
    const video = {
      srcObject: {},
      requestVideoFrameCallback(next) { callback = next; return ++handle; },
      cancelVideoFrameCallback() { callback = undefined; },
    };
    const measured = measureMonitorVideo(async () => ({ counters: [] }), new AbortController().signal, video, 40);
    await new Promise(resolve => setImmediate(resolve));
    for (const presentedFrames of frames) callback?.(performance.now(), { presentedFrames, presentationTime: presentedFrames });
    const result = await measured;
    assert.ok(result.presentationDurationMs >= 35);
    return result;
  }
  const none = await observe([]);
  assert.equal(none.presentedFps, 0);
  assert.equal(none.presentationFrames, 0);
  const one = await observe([1]);
  assert.equal(one.presentationFrames, 1);
  assert.ok(one.presentedFps > 0 && one.presentedFps < 30);
  const burst = await observe([10, 11]);
  assert.equal(burst.presentationFrames, 2);
  assert.ok(burst.presentedFps > 0 && burst.presentedFps < 60, 'frozen time must lower the reported rate');
});

test('a backgrounded video measurement is rejected instead of reporting throttling as source fps', async t => {
  const document = new EventTarget();
  document.visibilityState = 'visible';
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document });
  t.after(() => previous ? Object.defineProperty(globalThis, 'document', previous) : delete globalThis.document);
  const pending = measureMonitorVideo(async () => ({ counters: [] }), new AbortController().signal, undefined, 5);
  await new Promise(resolve => setImmediate(resolve));
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  document.visibilityState = 'visible';
  await assert.rejects(pending, /visible page/);
});

test('handoff expiry removes the temporary window and port authority without extending server enrollment', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const host = localHost();
  const transferred = [];
  const child = { postMessage: (_data, _origin, ports) => transferred.push(ports[0]) };
  host.open = () => child;
  const codes = [];
  const pairing = new MonitorLocalPairing(code => codes.push(code), host);
  t.after(() => pairing.cancel());
  pairing.open(new URL('/?monitor=sender', host.location.origin));
  t.mock.timers.tick(120_000);
  postEvent(host, { source: child, data: { type: 'lumen-monitor-sender-ready' } });
  assert.deepEqual(transferred, []);
  assert.deepEqual(codes, []);

  const sourceHost = localHost();
  const opener = { postMessage() {} };
  sourceHost.opener = opener;
  const source = new MonitorPairingSource(sourceHost);
  t.after(() => source.dispose());
  const channel = new MessageChannel();
  t.after(() => { channel.port1.close(); channel.port2.close(); });
  const received = [];
  channel.port1.onmessage = ({ data }) => received.push(data);
  postEvent(sourceHost, { source: opener, data: { type: 'lumen-monitor-pairing-port' }, ports: [channel.port2] });
  t.mock.timers.tick(120_000);
  source.publish('AAAA-BBBB-CCCC');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(received, []);
});


test('surface supply rates use the surface observation interval and keep the target explicit', async () => {
  let reads = 0;
  const surface = () => ++reads === 1
    ? { renderedFrames: 60, videoFrames: 30, uploadFrames: 30, timestamp: 1000, surface: 'floating', freshness: 'video-frame-callback' }
    : { renderedFrames: 120, videoFrames: 60, uploadFrames: 60, timestamp: 2000, surface: 'floating', freshness: 'video-frame-callback' };
  const result = await measureMonitorVideo(async () => ({ counters: [] }), new AbortController().signal, undefined, 1, surface);
  assert.equal(result.renderedFps, 60);
  assert.equal(result.suppliedFps, 30);
  assert.equal(result.surface, 'floating');
  assert.match(describeMonitorVideo(result, 'viewer'), /景観描画 60.0fps.*景観への映像供給 30.0fps（浮遊面）/);
});


test('video upper budgets scale with source geometry and rate while remaining bounded', () => {
  assert.equal(monitorVideoBitrate({ width: 1280, height: 720, frameRate: 60 }), 5_529_600);
  assert.equal(monitorVideoBitrate({ width: 1280, height: 720, frameRate: 30 }), 2_764_800);
  assert.equal(monitorVideoBitrate({ width: 1280, height: 720, frameRate: 15 }), 2_000_000);
  assert.equal(monitorVideoBitrate({ width: 1920, height: 1080, frameRate: 60 }), 12_000_000);
  assert.equal(monitorVideoBitrate({ width: 10000, height: 10000, frameRate: 240 }), 12_000_000);
  assert.equal(monitorVideoBitrate({ width: NaN, height: -1, frameRate: 0 }), 5_529_600);
});


test('presentation and surface windows close before a delayed final stats read', async t => {
  const savedPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let now = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  t.after(() => Object.defineProperty(globalThis, 'performance', savedPerformance));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let callback;
  let registrations = 0;
  const cancelled = [];
  const quality = { totalVideoFrames: 0, droppedVideoFrames: 0 };
  const video = {
    srcObject: {}, hidden: false,
    requestVideoFrameCallback(next) { callback = next; return ++registrations; },
    cancelVideoFrameCallback(handle) { cancelled.push(handle); },
    getVideoPlaybackQuality: () => quality,
  };
  const surface = { renderedFrames: 0, videoFrames: 0, uploadFrames: 0, timestamp: 0,
    surface: 'floating', freshness: 'video-frame-callback' };
  let reads = 0;
  let resolveFinal;
  let cancelledAtFinalRead;
  const read = async () => {
    if (++reads === 1) return { counters: [{ id: 'incoming', type: 'inbound-rtp', timestamp: 0, framesDecoded: 0 }] };
    cancelledAtFinalRead = [...cancelled];
    now = 1500;
    callback(1500, { presentedFrames: 31 }); // A queued callback can outlive cancellation.
    Object.assign(surface, { renderedFrames: 180, videoFrames: 31, uploadFrames: 31, timestamp: now });
    quality.totalVideoFrames = 31;
    return new Promise(resolve => { resolveFinal = resolve; });
  };
  const pending = measureMonitorVideo(read, new AbortController().signal, video, 1000, () => surface);
  await new Promise(resolve => setImmediate(resolve));
  callback(100, { presentedFrames: 1 });
  now = 1000;
  Object.assign(surface, { renderedFrames: 60, videoFrames: 1, uploadFrames: 1, timestamp: now });
  quality.totalVideoFrames = 1;
  t.mock.timers.tick(1000);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 2);
  assert.equal(registrations, 2, 'late queued callbacks cannot register more observation work');
  now = 2000;
  resolveFinal({ counters: [{ id: 'incoming', type: 'inbound-rtp', timestamp: now, framesDecoded: 120 }] });
  const result = await pending;
  assert.equal(result.presentationDurationMs, 1000);
  assert.equal(result.presentationFrames, 1);
  assert.equal(result.presentedFps, 1);
  assert.deepEqual(cancelledAtFinalRead, [2], 'observation is cancelled before the asynchronous stats read');
  assert.equal(result.surfaceDurationMs, 1000);
  assert.equal(result.renderedFps, 60);
  assert.equal(result.uploadFps, 1);
  assert.equal(result.suppliedFps, 1);
  assert.equal(result.playbackPresentedFps, 1);
  assert.equal(result.durationMs, 2000, 'RTC counter intervals retain their own reported timestamps');
  assert.equal(result.decodedFps, 60);
  assert.deepEqual(cancelled, [2], 'finally cleanup is idempotent after observation has closed');
});

test('pipeline delays use cumulative deltas and packet or frame weighted denominators', () => {
  const report = rows => new Map(rows.map(row => [row.id, row]));
  const send = (id, timestamp, framesEncoded, packetsSent, totalEncodeTime, totalPacketSendDelay) =>
    ({ id, timestamp, type: 'outbound-rtp', kind: 'video', framesEncoded, packetsSent, totalEncodeTime, totalPacketSendDelay });
  const receive = (timestamp, extra) => ({ id: 'receive', timestamp, type: 'inbound-rtp', kind: 'video', ...extra });
  const before = monitorVideoSnapshot(report([send('a', 1000, 10, 100, 1, 5), send('b', 1000, 5, 10, 1, 3),
    receive(1000, { framesDecoded: 10, jitterBufferEmittedCount: 10, jitterBufferDelay: 1,
      jitterBufferTargetDelay: .8, jitterBufferMinimumDelay: .4, totalProcessingDelay: 2, totalDecodeTime: 1,
      freezeCount: 2, totalFreezesDuration: .5 })]));
  const after = monitorVideoSnapshot(report([send('a', 4000, 190, 400, 2.8, 8), send('b', 4000, 65, 110, 2.2, 5),
    receive(4000, { framesDecoded: 190, jitterBufferEmittedCount: 210, jitterBufferDelay: 21,
      jitterBufferTargetDelay: 16.8, jitterBufferMinimumDelay: 8.4, totalProcessingDelay: 38, totalDecodeTime: 2.8,
      freezeCount: 3, totalFreezesDuration: .9, address: 'private-address', decoderImplementation: 'private-decoder' })]));
  const result = monitorVideoRates(before, after);
  assert.equal(result.encodeMs, 12.5, 'different streams are weighted by frames, not averaged equally');
  assert.equal(result.packetSendWaitMs, 12.5, 'packet wait has packet count as its denominator');
  assert.equal(result.jitterBufferMs, 100);
  assert.equal(result.jitterBufferTargetMs, 80);
  assert.equal(result.jitterBufferMinimumMs, 40);
  assert.equal(result.receiveToDecodeMs, 200);
  assert.ok(Math.abs(result.decodeMs - 10) < 1e-9);
  assert.equal(result.freezeCount, 1);
  assert.equal(result.freezeDurationMs, 400);
  assert.equal(JSON.stringify(after).includes('private'), false);
  for (const broken of [
    { ...after.counters[0], packetsSent: 100, framesEncoded: 10 },
    { ...after.counters[0], totalEncodeTime: .5, totalPacketSendDelay: 1 },
    { ...after.counters[0], id: 'replacement' },
    { ...after.counters[0], timestamp: 1000 },
  ]) {
    const missing = monitorVideoRates({ counters: [before.counters[0]] }, { counters: [broken] });
    assert.equal(missing.encodeMs, undefined);
    assert.equal(missing.packetSendWaitMs, undefined);
  }
  const unsupported = monitorVideoRates({ counters: [] }, { counters: [] });
  assert.equal(unsupported.jitterBufferMs, undefined);
  assert.equal(unsupported.freezeCount, undefined);
});

async function measureTimedFrames(t, metadata, durationMs = 3000) {
  const savedPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let now = 0;
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  t.after(() => Object.defineProperty(globalThis, 'performance', savedPerformance));
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let callback;
  let handle = 0;
  let registrations = 0;
  const video = { srcObject: {}, hidden: true,
    requestVideoFrameCallback(next) { callback = next; ++registrations; return ++handle; },
    cancelVideoFrameCallback() { callback = undefined; } };
  let reads = 0;
  const read = async () => ({ counters: [{ id: 'receive', type: 'inbound-rtp', timestamp: reads++ ? durationMs : 0,
    framesReceived: reads === 1 ? 0 : 180, framesDecoded: reads === 1 ? 0 : 180 }] });
  const pending = measureMonitorVideo(read, new AbortController().signal, video, durationMs);
  await new Promise(resolve => setImmediate(resolve));
  for (const frame of metadata) {
    now = frame.presentationTime ?? now;
    callback?.(now, frame);
  }
  now = durationMs;
  t.mock.timers.tick(durationMs);
  const result = await pending;
  assert.equal(callback, undefined, 'per-frame observer is released at the end of the window');
  assert.equal(registrations, metadata.length + 1);
  return result;
}

test('sixty fps with old frames remains a measured latency failure and exposes no raw clocks', async t => {
  const frames = Array.from({ length: 180 }, (_, index) => {
    const presentationTime = (index + 1) * 1000 / 60;
    return { presentedFrames: index + 1, presentationTime, expectedDisplayTime: presentationTime + 16,
      mediaTime: index / 60, captureTime: presentationTime - 984, receiveTime: presentationTime - 84,
      processingDuration: .008, rtpTimestamp: 90000 + index * 1500 };
  });
  const result = await measureTimedFrames(t, frames);
  assert.equal(result.decodedFps, 60);
  assert.equal(result.presentedFps, 60);
  assert.equal(result.captureToDisplayEstimateP95Ms, 1000);
  assert.equal(result.captureToDisplayEstimateMaxMs, 1000);
  assert.ok(result.captureToDisplayEstimateP95Ms > 250, 'a low-latency bound detects failure despite sixty fps');
  assert.equal(result.captureToDisplayGrowthMsPerSecond, 0);
  assert.equal(result.receiveToDisplayP95Ms, 100);
  assert.equal(result.frameProcessingP95Ms, 8);
  assert.equal(result.captureToDisplaySamples, 180);
  assert.equal(result.frameIntervalSamples, 179);
  assert.ok(Math.abs(result.frameIntervalP95Ms - 1000 / 60) < 1e-9);
  assert.equal(result.mediaTimeRegressions, 0);
  assert.equal(result.missedVideoFrameCallbacks, 0);
  const serialized = JSON.stringify(result);
  for (const raw of ['captureTime', 'receiveTime', 'presentationTime', 'rtpTimestamp', 'mediaTime"', 'receive"']) {
    assert.equal(serialized.includes(raw), false, `measurement cannot expose ${raw}`);
  }
  assert.match(describeMonitorVideo(result, 'viewer'), /推定95%値 1000.0ms/);
});

test('frame timing identifies growing delay, uneven cadence and missing optional clocks', async t => {
  const result = await measureTimedFrames(t, [
    { presentedFrames: 1, presentationTime: 1000, expectedDisplayTime: 1016, captureTime: 916, mediaTime: 1 },
    { presentedFrames: 2, presentationTime: 1016, expectedDisplayTime: 1032, captureTime: NaN, mediaTime: 1.016 },
    { presentedFrames: 5, presentationTime: 2000, expectedDisplayTime: 2016, captureTime: 1616, mediaTime: .5 },
  ]);
  assert.equal(result.captureToDisplaySamples, 2);
  assert.equal(result.captureToDisplayGrowthMsPerSecond, 300);
  assert.equal(result.captureToDisplayEstimateP95Ms, 400);
  assert.equal(result.frameIntervalP95Ms, 984);
  assert.equal(result.callbackGapMaxMs, 984);
  assert.equal(result.missedVideoFrameCallbacks, 2);
  assert.equal(result.mediaTimeRegressions, 1);
  assert.equal(result.receiveToDisplaySamples, 0);
  assert.equal(result.receiveToDisplayP95Ms, undefined);
  assert.equal(result.frameProcessingP95Ms, undefined);
});

test('per-frame timing storage is bounded and does not invent unsupported ages', async t => {
  const frames = Array.from({ length: 4200 }, (_, index) => ({
    presentedFrames: index + 1, presentationTime: index / 2, expectedDisplayTime: index / 2 + 16,
  }));
  const result = await measureTimedFrames(t, frames);
  assert.equal(result.timingSamples, 4200);
  assert.equal(result.timingSampleLimit, 4096);
  assert.equal(result.frameIntervalSamples, 4096);
  assert.equal(result.captureToDisplaySamples, 0);
  assert.equal(result.captureToDisplayEstimateP95Ms, undefined);
  assert.equal(result.captureToDisplayGrowthMsPerSecond, undefined);
  assert.equal(result.mediaTimeRegressions, undefined);
});

const opusFixture = (ending = '\r\n', trailing = true) => [
  'v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111 0', 'a=sendrecv',
  'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1',
  'a=rtpmap:0 PCMU/8000', 'a=mid:fixture-audio', 'a=msid:fixture-stream fixture-track',
  'a=ice-ufrag:fixture', 'a=ice-pwd:fixture-only', 'a=fingerprint:sha-256 fixture',
  'a=setup:actpass', 'a=candidate:fixture',
].join(ending) + (trailing ? ending : '');

test('compatibility Opus offer and answer preferences are directional, normalized and idempotent', () => {
  const input = opusFixture().replace('minptime=10;useinbandfec=1',
    'minptime=10; sprop-stereo=0;useinbandfec=1;stereo=0;sprop-stereo=invalid;stereo=invalid');
  const offer = preserveMonitorOpusStereo(input, 'offer');
  assert.ok(offer.includes('minptime=10; sprop-stereo=1;useinbandfec=1;stereo=0;stereo=invalid'));
  assert.equal((offer.match(/sprop-stereo=/g) ?? []).length, 1);
  assert.equal(preserveMonitorOpusStereo(offer, 'offer'), offer);
  const answer = preserveMonitorOpusStereo(input, 'answer');
  assert.ok(answer.includes('minptime=10; sprop-stereo=0;useinbandfec=1;stereo=1;sprop-stereo=invalid'));
  assert.equal((answer.match(/(?<!sprop-)stereo=/g) ?? []).length, 1);
  assert.equal(preserveMonitorOpusStereo(answer, 'answer'), answer);
  assert.equal(input.includes('sprop-stereo=1'), false, 'the original description string stays unchanged');
  const malformedTarget = opusFixture().replace('minptime=10;useinbandfec=1', 'stereo;useinbandfec=1;STEREO = -1');
  assert.ok(preserveMonitorOpusStereo(malformedTarget, 'answer').includes('a=fmtp:111 stereo=1;useinbandfec=1'));
});

test('Opus fmtp insertion preserves line endings, trailing state, candidates and unrelated media bytes', () => {
  for (const ending of ['\r\n', '\n', '\r']) for (const trailing of [false, true]) {
    const input = opusFixture(ending, trailing);
    const output = preserveMonitorOpusStereo(input, 'offer');
    assert.equal(output, input.replace('a=fmtp:111 minptime=10;useinbandfec=1', 'a=fmtp:111 minptime=10;useinbandfec=1;sprop-stereo=1'));
    const noFormat = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2'].join(ending) + (trailing ? ending : '');
    const expected = ['v=0', 'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 stereo=1']
      .join(ending) + (trailing ? ending : '');
    const added = preserveMonitorOpusStereo(noFormat, 'answer');
    assert.equal(added, expected);
    assert.equal(preserveMonitorOpusStereo(added, 'answer'), added);
  }
});

test('multiple audio sections and advertised Opus payloads are matched exactly without touching video or other codecs', () => {
  const input = [
    'v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 stereo=0',
    'm=audio 9 UDP/TLS/RTP/SAVPF 111 112 113 0', 'a=sendrecv',
    'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 useinbandfec=1',
    'a=rtpmap:112 OPUS/48000/2', 'a=rtpmap:113 multiopus/48000/6', 'a=fmtp:113 num_streams=4',
    'a=rtpmap:0 PCMU/8000', 'a=fmtp:0 fixture=1',
    'm=audio 9 UDP/TLS/RTP/SAVPF 114', 'a=recvonly', 'a=rtpmap:114 opus/48000/2',
    'm=audio 0 UDP/TLS/RTP/SAVPF 115', 'a=rtpmap:115 opus/48000/2',
    'm=audio 9 UDP/TLS/RTP/SAVPF 0', 'a=rtpmap:116 opus/48000/2', 'a=rtpmap:0 PCMU/8000',
  ].join('\r\n');
  const offer = preserveMonitorOpusStereo(input, 'offer');
  assert.equal((offer.match(/sprop-stereo=1/g) ?? []).length, 2);
  assert.ok(offer.startsWith('v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\na=fmtp:111 stereo=0\r\n'));
  for (const line of ['a=fmtp:113 num_streams=4', 'a=fmtp:0 fixture=1', 'a=rtpmap:114 opus/48000/2\r\nm=audio 0']) assert.ok(offer.includes(line));
  for (const payload of [114, 115, 116]) assert.equal(offer.includes(`a=fmtp:${payload} `), false);
  const answer = preserveMonitorOpusStereo(input, 'answer');
  assert.equal((answer.match(/a=fmtp:(?:111|112|114) .*stereo=1/g) ?? []).length, 3);
  assert.equal(preserveMonitorOpusStereo(offer, 'offer'), offer);
  assert.equal(preserveMonitorOpusStereo(answer, 'answer'), answer);
});

test('session direction, inactive sections and ambiguous codec declarations remain conservative', () => {
  const basic = opusFixture();
  assert.equal(preserveMonitorOpusStereo(basic.replace('a=sendrecv', 'a=recvonly'), 'offer'), basic.replace('a=sendrecv', 'a=recvonly'));
  assert.equal(preserveMonitorOpusStereo(basic.replace('a=sendrecv', 'a=sendonly'), 'answer'), basic.replace('a=sendrecv', 'a=sendonly'));
  for (const type of ['offer', 'answer']) {
    const inactive = basic.replace('a=sendrecv', 'a=inactive');
    assert.equal(preserveMonitorOpusStereo(inactive, type), inactive);
    const duplicate = basic.replace('a=rtpmap:111 opus/48000/2', 'a=rtpmap:111 opus/48000/2\r\na=rtpmap:111 PCMU/8000');
    assert.equal(preserveMonitorOpusStereo(duplicate, type), duplicate);
    const formatDuplicate = basic.replace('a=fmtp:111 minptime=10;useinbandfec=1', 'a=fmtp:111 minptime=10\r\na=fmtp:111 useinbandfec=1');
    assert.equal(preserveMonitorOpusStereo(formatDuplicate, type), formatDuplicate);
  }
  const inherited = basic.replace('v=0\r\n', 'v=0\r\na=recvonly\r\n').replace('a=sendrecv\r\n', '');
  assert.equal(preserveMonitorOpusStereo(inherited, 'offer'), inherited);
  assert.ok(preserveMonitorOpusStereo(inherited, 'answer').includes('stereo=1'));
  for (const unchanged of ['', 'v=0', basic.replace('opus/48000/2', 'opus/48000/1'), basic.replace('opus/48000/2', 'multiopus/48000/6')]) {
    assert.equal(preserveMonitorOpusStereo(unchanged, 'answer'), unchanged);
  }
});

test('sender applies only the local Opus expectation and preserves generated and remote descriptions', async t => {
  const peers = installTransport(t);
  const { calls, publish } = installSignaling(t);
  const generated = opusFixture().replace('a=sendrecv', 'a=sendonly').replace('useinbandfec=1', 'useinbandfec=1;stereo=0');
  t.mock.method(RTCPeerConnection.prototype, 'createOffer', async () => ({ type: 'offer', sdp: generated }));
  const states = [];
  const sender = new MonitorSender({ onState(state) { states.push(state); } }); t.after(() => sender.stop());
  await sender.start(new Stream([new Track('video'), new Track('audio')]), { available: true, output: 'both' });
  publish({ phase: 'pending', verification: '123456' });
  await until(() => states.at(-1).phase === 'approval', 'sender did not reach approval');
  await sender.decide(true);
  await until(() => peers[0]?.iceGatheringState === 'gathering', 'sender did not apply a local offer');
  const submitted = preserveMonitorOpusStereo(generated, 'offer');
  assert.equal(peers[0].localDescription.sdp, submitted);
  assert.equal(generated.includes('sprop-stereo'), false);
  peers[0].finishIce(); await until(() => calls.some(call => call.action === 'offer'), 'sender did not signal gathered offer');
  const gathered = submitted + '\r\na=candidate:local';
  assert.equal(peers[0].localDescription.sdp, gathered);
  assert.equal(calls.find(call => call.action === 'offer').payload.description.sdp, gathered);
  assert.equal(generated.includes('sprop-stereo'), false, 'the generated original is retained');
  const remote = opusFixture().replace('useinbandfec=1', 'useinbandfec=1;stereo=0');
  publish({ answer: { type: 'answer', sdp: remote } });
  await until(() => peers[0].remoteDescription !== null, 'sender did not apply remote answer');
  assert.equal(peers[0].remoteDescription.sdp, remote, 'remote stereo=0 must not be overridden');
});

test('receiver applies only the local Opus receive preference and preserves generated and remote descriptions', async t => {
  const peers = installTransport(t);
  const remote = opusFixture().replace('a=sendrecv', 'a=sendonly').replace('useinbandfec=1', 'useinbandfec=1;stereo=0;sprop-stereo=1');
  const { calls } = installSignaling(t, { phase: 'approved', offer: { type: 'offer', sdp: remote } });
  const generated = opusFixture().replace('a=sendrecv', 'a=recvonly');
  t.mock.method(RTCPeerConnection.prototype, 'createAnswer', async () => ({ type: 'answer', sdp: generated }));
  const receiver = new MonitorReceiver({ onState() {}, onStream() {} }); t.after(() => receiver.disconnect());
  await receiver.connect('AAAA-BBBB-CCCC');
  await until(() => peers[0]?.iceGatheringState === 'gathering', 'receiver did not apply a local answer');
  assert.equal(peers[0].remoteDescription.sdp, remote);
  const submitted = preserveMonitorOpusStereo(generated, 'answer');
  assert.equal(peers[0].localDescription.sdp, submitted);
  assert.equal(peers[0].localDescription.sdp.includes('sprop-stereo=1'), false);
  peers[0].finishIce(); await until(() => calls.some(call => call.action === 'answer'), 'receiver did not signal gathered answer');
  const gathered = submitted + '\r\na=candidate:local';
  assert.equal(peers[0].localDescription.sdp, gathered);
  assert.equal(calls.find(call => call.action === 'answer').payload.description.sdp, gathered);
  assert.equal(generated.includes('stereo=1'), false, 'the generated original is retained');
});


test('a rejected unchanged non-Opus local description is not retried', async t => {
  const peers = installTransport(t);
  const remote = opusFixture().replace('a=sendrecv', 'a=sendonly');
  const { calls } = installSignaling(t, { phase: 'approved', offer: { type: 'offer', sdp: remote } });
  const generated = { type: 'answer', sdp: 'v=0' };
  t.mock.method(RTCPeerConnection.prototype, 'createAnswer', async () => generated);
  let attempts = 0;
  t.mock.method(RTCPeerConnection.prototype, 'setLocalDescription', async description => {
    attempts++;
    assert.equal(description, generated);
    throw new DOMException('fixture rejection', 'OperationError');
  });
  const states = [];
  const receiver = new MonitorReceiver({ onState(state) { states.push(state); }, onStream() {} });
  t.after(() => receiver.disconnect());
  await receiver.connect('AAAA-BBBB-CCCC');
  await until(() => states.at(-1).phase === 'failed', 'rejection did not terminate safely');
  assert.equal(attempts, 1);
  assert.equal(peers[0].connectionState, 'closed');
  assert.equal(peers[0].remoteDescription.sdp, remote);
  assert.equal(calls.some(call => call.action === 'answer'), false);
});

for (const role of ['sender', 'receiver']) test(`${role} retries a rejected compatibility description once with the exact generated original`, async t => {
  const peers = installTransport(t);
  const { calls, publish } = installSignaling(t, role === 'receiver' ? { phase: 'approved', offer: { type: 'offer', sdp: 'v=0' } } : {});
  const generated = { type: role === 'sender' ? 'offer' : 'answer', sdp: opusFixture().replace('a=sendrecv', role === 'sender' ? 'a=sendonly' : 'a=recvonly') };
  t.mock.method(RTCPeerConnection.prototype, role === 'sender' ? 'createOffer' : 'createAnswer', async () => generated);
  const apply = RTCPeerConnection.prototype.setLocalDescription, attempts = [];
  t.mock.method(RTCPeerConnection.prototype, 'setLocalDescription', async function(description) {
    attempts.push(description);
    if (attempts.length === 1) throw new DOMException('fixture compatibility rejection', 'OperationError');
    assert.equal(description, generated);
    await apply.call(this, description);
  });
  const states = [], options = { onState(state) { states.push(state); }, onStream() {} };
  const session = role === 'sender' ? new MonitorSender(options) : new MonitorReceiver(options);
  t.after(() => role === 'sender' ? session.stop() : session.disconnect());
  if (role === 'sender') {
    await session.start(new Stream([new Track('video'), new Track('audio')]), { available: true, output: 'both' });
    publish({ phase: 'pending', verification: '123456' });
    await until(() => states.at(-1).phase === 'approval', 'sender approval missing');
    await session.decide(true);
  } else await session.connect('AAAA-BBBB-CCCC');
  await until(() => peers[0]?.iceGatheringState === 'gathering', 'original fallback did not gather ICE');
  assert.equal(attempts.length, 2);
  assert.notEqual(attempts[0].sdp, generated.sdp);
  assert.equal(peers[0].localDescription, generated);
  peers[0].finishIce();
  await until(() => calls.some(call => call.action === generated.type), 'original fallback was not signaled');
  assert.equal(calls.find(call => call.action === generated.type).payload.description.sdp, peers[0].localDescription.sdp);
  assert.equal(peers.length, 1, 'fallback never allocates another peer or capture');
});

for (const mutation of ['signaling', 'unexpected-entry', 'local-sdp', 'local-type', 'closed', 'abort', 'fallback-rejected'])
  test(`compatibility fallback is bounded and rejects unsafe ${mutation} changes`, async t => {
    const peers = installTransport(t);
    const { calls } = installSignaling(t, { phase: 'approved', offer: { type: 'offer', sdp: 'v=0' } });
    const generated = { type: 'answer', sdp: opusFixture().replace('a=sendrecv', 'a=recvonly') };
    t.mock.method(RTCPeerConnection.prototype, 'createAnswer', async () => {
      if (mutation === 'unexpected-entry') peers[0].signalingState = 'have-local-offer';
      return generated;
    });
    let attempts = 0;
    const states = [];
    const receiver = new MonitorReceiver({ onState(state) { states.push(state); }, onStream() {} });
    t.after(() => receiver.disconnect());
    t.mock.method(RTCPeerConnection.prototype, 'setLocalDescription', async function(description) {
      attempts++;
      if (mutation === 'signaling') this.signalingState = 'stable';
      if (mutation === 'local-sdp') this.localDescription = { type: 'answer', sdp: 'fixture state change' };
      if (mutation === 'local-type') this.localDescription = { type: 'offer', sdp: '' };
      if (mutation === 'closed') this.close();
      if (mutation === 'abort') receiver.disconnect();
      if (attempts === 2) assert.equal(description, generated);
      throw new DOMException('fixture rejection', 'OperationError');
    });
    await receiver.connect('AAAA-BBBB-CCCC');
    await until(() => ['failed', 'ended'].includes(states.at(-1).phase), 'unsafe rejection did not terminate');
    assert.equal(attempts, mutation === 'fallback-rejected' ? 2 : 1);
    assert.equal(peers[0].connectionState, 'closed');
    assert.equal(calls.some(call => call.action === 'answer'), false);
    assert.ok(states.every(state => !state.detail.includes('fixture rejection')), 'UA exception content is not displayed');
  });
