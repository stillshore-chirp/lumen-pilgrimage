import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getEventListeners } from 'node:events';
import { Group, PerspectiveCamera } from 'three';
import { MonitorAudio } from '../src/monitor/monitorAudio.ts';
import { MONITOR_SURROUND_KERNEL_SOURCE, MONITOR_SURROUND_PROCESSOR_SOURCE } from '../src/monitor/monitorSurroundProcessor.ts';
import { describeMonitorSurround } from '../src/monitor/monitorSurround.ts';

class MockParam {
  value = 0;
  events = [];

  cancelScheduledValues(time) { this.events.push(['cancel', time]); }
  setValueAtTime(value, time) { this.events.push(['set', value, time]); }
  linearRampToValueAtTime(value, time) { this.events.push(['ramp', value, time]); }
}

class MockNode {
  connections = [];
  outputs = [];
  disconnected = false;

  connect(node, output = 0) {
    this.connections.push(node);
    this.outputs.push(output);
    return node;
  }

  disconnect(node) {
    if (node) {
      const index = this.connections.indexOf(node);
      if (index < 0) throw new DOMException('No connection to this target', 'InvalidAccessError');
      this.connections.splice(index, 1);
      this.outputs.splice(index, 1);
      return;
    }
    this.connections = [];
    this.outputs = [];
    this.disconnected = true;
  }
}

class MockTrack extends EventTarget {
  readyState = 'live';
  enabled = true;
  muted = false;

  constructor(kind) {
    super();
    this.kind = kind;
  }

  end() {
    this.readyState = 'ended';
    this.dispatchEvent(new Event('ended'));
  }

  getSettings() { return { channelCount: 2 }; }
}

class MockStream extends EventTarget {
  constructor(tracks) {
    super();
    this.tracks = tracks;
  }

  addTrack(track) {
    this.tracks.push(track);
    this.dispatchEvent(new Event('addtrack'));
  }

  removeTrack(track) {
    this.tracks = this.tracks.filter(candidate => candidate !== track);
    this.dispatchEvent(new Event('removetrack'));
  }

  getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio'); }
}

function poseParams(...groups) {
  return Object.fromEntries(groups.flatMap(group =>
    ['X', 'Y', 'Z'].map(axis => [group + axis, new MockParam()])));
}

function setup(t, { spatial = true, blocked = false } = {}) {
  const contexts = [];
  class MockContext extends EventTarget {
    currentTime = 10;
    state = 'suspended';
    destination = new MockNode();
    listener = poseParams('position', 'forward', 'up');
    sources = [];
    gains = [];
    panners = [];
    splitters = [];
    filters = [];
    compressors = [];
    waveshapers = [];

    constructor() { super(); contexts.push(this); }

    async resume() {
      if (blocked) throw new Error('resume blocked');
      this.state = 'running';
    }

    async close() { this.state = 'closed'; }

    createMediaStreamSource(stream) {
      const source = Object.assign(new MockNode(), { stream });
      this.sources.push(source);
      return source;
    }

    createGain() {
      const gain = Object.assign(new MockNode(), { context: this, numberOfInputs: 1, gain: new MockParam() });
      this.gains.push(gain);
      return gain;
    }

    createPanner() {
      if (!spatial) throw new Error('spatial unavailable');
      const panner = Object.assign(new MockNode(), poseParams('position', 'orientation'));
      this.panners.push(panner);
      return panner;
    }

    createChannelSplitter(channels) {
      const splitter = Object.assign(new MockNode(), { channels });
      this.splitters.push(splitter);
      return splitter;
    }

    createBiquadFilter() {
      const filter = Object.assign(new MockNode(), { frequency: new MockParam(), Q: new MockParam() });
      this.filters.push(filter);
      return filter;
    }

    createDynamicsCompressor() {
      const compressor = Object.assign(new MockNode(), {
        threshold: new MockParam(),
        knee: new MockParam(),
        ratio: new MockParam(),
        attack: new MockParam(),
        release: new MockParam(),
      });
      this.compressors.push(compressor);
      return compressor;
    }

    createWaveShaper() {
      const waveshaper = Object.assign(new MockNode(), { curve: null });
      this.waveshapers.push(waveshaper);
      return waveshaper;
    }
  }

  const savedContext = globalThis.AudioContext;
  const savedStream = globalThis.MediaStream;
  globalThis.AudioContext = MockContext;
  globalThis.MediaStream = MockStream;
  const audio = new MonitorAudio();
  t.after(() => {
    audio.dispose();
    globalThis.AudioContext = savedContext;
    globalThis.MediaStream = savedStream;
  });
  return { audio, contexts };
}

function near(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `expected ${expected}, got ${actual}`);
}

test('media readiness distinguishes an unlocked context, late input, mute, gain and removal', async t => {
  const { audio, contexts } = setup(t);
  const stream = new MockStream([]);
  audio.setStream(stream);
  await audio.start();
  assert.equal(audio.getStatus(), 'ready', 'context permission remains independent of media readiness');
  assert.deepEqual(audio.readReadiness(), { context: 'running', track: 'missing', graph: false, volume: .75, masterVolume: 1 });
  let notifications = 0;
  const unsubscribe = audio.subscribe(() => { ++notifications; });
  const track = new MockTrack('audio');
  stream.addTrack(track);
  assert.equal(audio.readReadiness().track, 'live');
  assert.equal(audio.readReadiness().graph, true);
  const context = contexts[0], source = context.sources[0];
  let before = notifications;
  track.muted = true; track.dispatchEvent(new Event('mute'));
  assert.equal(audio.readReadiness().track, 'muted');
  assert.ok(notifications > before);
  before = notifications;
  track.muted = false; track.dispatchEvent(new Event('unmute'));
  assert.equal(audio.readReadiness().track, 'live');
  assert.ok(notifications > before);
  track.enabled = false;
  assert.equal(audio.readReadiness().track, 'disabled');
  track.enabled = true;
  audio.setVolume(0); audio.setMasterVolume(0);
  assert.equal(audio.readReadiness().volume, 0);
  assert.equal(audio.readReadiness().masterVolume, 0);
  context.state = 'suspended'; context.dispatchEvent(new Event('statechange'));
  assert.equal(audio.readReadiness().context, 'suspended');
  await audio.start();
  assert.equal(contexts.length, 1);
  assert.equal(context.sources[0], source);
  assert.equal(audio.getStatus(), 'ready');
  stream.removeTrack(track);
  assert.equal(audio.readReadiness().track, 'missing');
  assert.equal(audio.readReadiness().graph, false);
  assert.equal(getEventListeners(track, 'mute').length, 0);
  assert.equal(getEventListeners(track, 'unmute').length, 0);
  stream.addTrack(track); track.end();
  assert.equal(audio.readReadiness().track, 'missing');
  assert.equal(audio.readReadiness().graph, false);
  unsubscribe(); audio.stop();
  assert.equal(getEventListeners(context, 'statechange').length, 0);
});

test('floating stereo keeps separate edge channels and reuses the shared owner while moving', async t => {
  const { audio, contexts } = setup(t);
  const monitor = new Group();
  monitor.position.set(3, 2, -4);
  monitor.scale.setScalar(2);
  const edges = [-1.35, 1.35].map(x => {
    const emitter = new Group();
    emitter.position.x = x;
    monitor.add(emitter);
    return emitter;
  });
  audio.setFloatingSpeakers(edges);
  audio.setMode('spatial');
  const track = new MockTrack('audio');
  audio.setStream(new MockStream([track]));
  await audio.start();
  audio.setMode('spatial');
  const [context] = contexts;
  const source = context.sources[0];
  const layout = source.connections.find(node => node.channelCount === 2 && node.channelInterpretation === 'speakers');
  assert.ok(layout);
  const splitter = layout.connections[0];
  assert.equal(splitter.channels, 2);
  assert.deepEqual(splitter.outputs, [0, 1]);
  const feeds = splitter.connections;
  assert.notEqual(feeds[0], feeds[1]);
  assert.ok(feeds.every(node => node.gain.value === Math.SQRT1_2));
  const pans = feeds.map(feed => feed.connections[0]);
  const headphone = source.connections.find(node => node !== layout);
  assert.equal(headphone.gain.value, 0, 'startup does not begin through the head-locked headphone route');
  assert.equal(pans[0].connections[0].gain.value, 1);
  assert.deepEqual(pans.map(pan => pan.positionX.value), [.2999999999999998, 5.7]);
  monitor.position.x += 2;
  audio.setFloatingSpeakers(edges);
  audio.update(new PerspectiveCamera(), monitor);
  near(pans[0].positionX.value, 2.3);
  near(pans[1].positionX.value, 7.7);
  assert.equal(context.sources.length, 1);
  assert.equal(source.stream.getAudioTracks()[0], track);
  assert.equal(track.readyState, 'live');
  audio.stop();
  assert.ok([layout, splitter, ...feeds, ...pans].every(node => node.disconnected));
});

test('world speaker selection and renderer failure keep the same track/source/context', async t => {
  const { audio, contexts } = setup(t);
  const calls = [];
  const definition = id => ({ id, label: id, createAudio(context, source, destination, channels) {
    const input = context.createGain();
    source.connect(input).connect(destination);
    const call = { id, input, upstream: source, destination, channels, disposed: 0, updates: 0, fail: false, throwOnDispose: false };
    calls.push(call);
    return { setQuality() {}, update() { call.updates++; if (call.fail) throw new Error('renderer failure'); },
      dispose() {
        call.disposed++;
        if (call.throwOnDispose) throw new Error('dispose failure');
        source.disconnect(input); input.disconnect();
      } };
  } });
  audio.setWorldOutputs([definition('atrium'), definition('cafe')]);
  audio.setMode('atrium');
  const track = new MockTrack('audio');
  audio.setStream(new MockStream([track]));
  await audio.start();
  const [context] = contexts;
  const source = context.sources[0];
  assert.ok(audio.supportsOutput('atrium') && audio.supportsOutput('cafe'));
  audio.setMode('atrium');
  assert.equal(calls[0].destination.gain.value, 1, 'the selected installation is audible on the initial graph');
  assert.equal(calls[1].destination.gain.value, 0);
  audio.setMode('cafe');
  assert.equal(audio.getMode(), 'cafe');
  calls[1].fail = true;
  calls[1].throwOnDispose = true;
  audio.update(new PerspectiveCamera(), new Group());
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(calls[1].disposed, 1);
  assert.equal(calls[1].upstream.disconnected, true);
  assert.equal(calls[1].destination.disconnected, true);
  assert.equal(source.connections.includes(calls[1].upstream), false);
  assert.equal(calls[0].disposed, 0);
  calls[0].throwOnDispose = true;
  audio.setWorldOutputs([]);
  assert.equal(calls[0].disposed, 1);
  assert.equal(context.sources[0], source);
  assert.equal(contexts.length, 1);
  assert.equal(source.stream.getAudioTracks()[0], track);
  assert.equal(track.readyState, 'live');
});

test('initialization or update plus throwing disposal cannot strand the shared audio owner', async t => {
  const { audio, contexts } = setup(t);
  const calls = [];
  const factory = (id, failure) => (context, upstream, destination) => {
    const input = context.createGain();
    upstream.connect(input).connect(destination);
    const call = { id, upstream, input, destination, disposed: 0 };
    calls.push(call);
    return {
      setQuality() { if (failure === 'quality') throw new Error('quality failure'); },
      update() { if (failure === 'update') throw new Error('update failure'); },
      dispose() {
        call.disposed++;
        if (failure) throw new Error('dispose failure before cleanup');
        upstream.disconnect(input); input.disconnect();
      },
    };
  };
  audio.setCinema(factory('cinema-initial', 'quality'));
  audio.setWorldOutputs([
    { id: 'atrium', label: 'atrium', createAudio: factory('atrium', 'update') },
    { id: 'cafe', label: 'cafe', createAudio: factory('cafe') },
  ]);
  audio.setMode('cinema');
  const track = new MockTrack('audio');
  audio.setStream(new MockStream([track]));
  assert.equal(await audio.start(), true);
  const [context] = contexts;
  const source = context.sources[0];
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(audio.supportsCinema(), false);
  assert.equal(audio.supportsOutput('atrium'), false);
  assert.equal(audio.supportsOutput('cafe'), true);
  for (const call of calls.filter(call => call.id !== 'cafe')) {
    assert.equal(call.disposed, 1);
    assert.equal(call.upstream.disconnected, true);
    assert.equal(call.destination.disconnected, true);
    assert.equal(source.connections.includes(call.upstream), false);
  }
  audio.setCinema(factory('cinema-update', 'update'));
  audio.setMode('cinema');
  audio.update(new PerspectiveCamera(), new Group());
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(calls.at(-1).disposed, 1);
  assert.equal(calls.at(-1).upstream.disconnected, true);
  audio.setMode('cafe');
  assert.equal(audio.getMode(), 'cafe');
  assert.equal(context.sources[0], source);
  assert.equal(contexts.length, 1);
  audio.stop();
  assert.ok(calls.every(call => call.disposed === 1));
  assert.equal(context.state, 'closed');
  assert.equal(source.disconnected, true);
  assert.equal(track.readyState, 'live');
});

test('attaches late shared audio to one private graph and frees it on replacement, end and stop', async t => {
  const { audio, contexts } = setup(t);
  const video = new MockTrack('video');
  const first = new MockTrack('audio');
  const stream = new MockStream([video]);
  audio.setStream(stream);
  assert.equal(audio.getStatus(), 'idle');
  assert.deepEqual(contexts, []);
  assert.equal(await audio.start(), true);
  assert.equal(audio.getStatus(), 'ready');
  const [context] = contexts;
  assert.deepEqual(context.sources, []);

  stream.addTrack(first);
  const [source] = context.sources;
  const [master, stereo, spatial] = context.gains;
  const [limiter] = context.compressors;
  const [ceiling] = context.waveshapers;
  const trim = context.gains.at(-1);
  const [panner] = context.panners;
  assert.deepEqual(source.stream.tracks, [first]);
  assert.deepEqual(source.connections, [stereo, panner]);
  assert.deepEqual(panner.connections, [spatial]);
  assert.deepEqual(stereo.connections, [master]);
  assert.deepEqual(spatial.connections, [master]);
  assert.deepEqual(master.connections, [trim]);
  assert.deepEqual(trim.connections, [limiter]);
  assert.deepEqual(limiter.connections, [ceiling]);
  assert.deepEqual(ceiling.connections, [context.destination]);
  assert.equal(master.gain.value, 0);
  assert.deepEqual(master.gain.events.at(-1), ['ramp', 0.5625, 10.08]);
  assert.equal(stereo.gain.value, 1);
  assert.equal(spatial.gain.value, 0);

  audio.setStream(stream);
  assert.equal(await audio.start(), true);
  assert.equal(contexts.length, 1);
  assert.equal(context.sources.length, 1);

  const second = new MockTrack('audio');
  const otherStream = new MockStream([video, second]);
  audio.setStream(otherStream);
  assert.equal(first.readyState, 'live');
  assert.equal(context.sources.length, 2);
  assert.ok([source, master, trim, limiter, ceiling, stereo, panner, spatial].every(node => node.disconnected));
  stream.addTrack(new MockTrack('audio'));
  assert.equal(context.sources.length, 2);

  second.end();
  assert.ok(context.sources[1].disconnected);
  const third = new MockTrack('audio');
  otherStream.addTrack(third);
  audio.stop();
  assert.ok(context.sources[2].disconnected);
  assert.equal(third.readyState, 'live');
  assert.equal(context.state, 'closed');
  assert.equal(audio.getStatus(), 'idle');
  assert.equal(await audio.start(), true);
  assert.equal(contexts.length, 2);
  assert.deepEqual(contexts[1].sources, []);
  audio.dispose();
  assert.equal(contexts[1].state, 'closed');
  assert.equal(await audio.start(), false);
});

function providerFixture({ reject = () => false, invalid = () => false } = {}) {
  const calls = [];
  const factory = (context, destination, emitters) => {
    const inputs = emitters.map(() => context.createGain());
    const dry = context.createGain();
    const late = context.createGain();
    const owned = [...inputs, dry, late];
    inputs.forEach(input => { input.connect(dry); input.connect(late); });
    dry.connect(destination);
    late.connect(destination);
    const call = {
      context, destination, emitters, inputs, owned, qualities: [], poses: [], disposed: 0,
      initialListener: [context.listener.positionX.value, context.listener.positionY.value, context.listener.positionZ.value],
    };
    calls.push(call);
    const playback = {
      inputs: invalid(emitters) ? inputs.slice(1) : inputs,
      setQuality(quality) { call.qualities.push(quality); },
      update(camera) {
        assert.equal(call.disposed, 0);
        const position = camera.getWorldPosition(camera.position.clone());
        call.poses.push(position.toArray());
        assert.equal(inputs.some(input => context.sources[0].connections.includes(input)), false);
      },
      dispose() {
        if (call.disposed) return;
        call.disposed++;
        owned.forEach(node => node.disconnect());
      },
    };
    if (reject(emitters)) { playback.dispose(); throw new Error('provider unavailable'); }
    return playback;
  };
  return { factory, calls };
}

function routeReaches(node, target, seen = new Set()) {
  if (node === target) return true;
  if (seen.has(node)) return false;
  seen.add(node);
  return node.connections.some(next => routeReaches(next, target, seen));
}

test('world playback owns no media and receives initialized poses/quality before attachment', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera();
  camera.position.set(20, 1.6, -3);
  const parent = new Group();
  parent.position.set(17, .1, -5);
  parent.rotation.y = .3;
  const display = new Group();
  display.position.set(2, 1.3, -1);
  parent.add(display);
  const speakers = Array.from({ length: 6 }, (_, i) => {
    const object = new Group(); object.position.set(18 + i, 1.2, -6); return object;
  });
  const fixture = providerFixture();
  audio.setPlaybackSpace(fixture.factory, speakers, camera, display, 'high');
  audio.setMode('television');
  const track = new MockTrack('audio');
  const stream = new MockStream([track]);
  audio.setStream(stream);
  assert.equal(await audio.start(), true);
  const [context] = contexts;
  const [source] = context.sources;
  assert.equal(context.panners.length, 0, 'the legacy distance/HRTF Panners are not in series');
  assert.equal(fixture.calls.length, 2);
  const single = fixture.calls.find(call => call.inputs.length === 1);
  const surround = fixture.calls.find(call => call.inputs.length === 6);
  assert.deepEqual(single.initialListener, camera.position.toArray());
  assert.deepEqual(single.qualities, ['high']);
  assert.deepEqual(single.poses, [camera.position.toArray()]);
  assert.notEqual(single.emitters[0].object, display, 'provider receives a plain pose, not a world-owned object');
  assert.deepEqual(single.emitters[0].object.getWorldPosition(display.position.clone()).toArray(),
    display.getWorldPosition(display.position.clone()).toArray());
  assert.deepEqual(surround.emitters.map(({ id, band }) => [id, band]),
    ['L', 'R', 'C', 'LFE', 'SL', 'SR'].map(id => [id, id === 'LFE' ? 'lfe' : 'fullrange']));
  const mono = source.connections.find(node => node.channelCount === 1);
  const layout = source.connections.find(node => node.channelCount === 6);
  assert.deepEqual([mono.channelCountMode, mono.channelInterpretation], ['explicit', 'speakers']);
  assert.deepEqual([layout.channelCountMode, layout.channelInterpretation], ['explicit', 'speakers']);
  assert.deepEqual(mono.connections, single.inputs);
  const [splitter] = context.splitters;
  const [lfe] = context.filters;
  assert.equal(context.filters.length, 1);
  assert.equal(lfe.frequency.value, 120);
  assert.deepEqual(splitter.outputs, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(splitter.connections, [...surround.inputs.slice(0, 3), lfe, ...surround.inputs.slice(4)]);
  assert.deepEqual(lfe.connections, [surround.inputs[3]]);
  const master = context.gains[0];
  assert.ok(fixture.calls.every(call => call.owned.every(node => routeReaches(node, call.destination))));
  assert.ok(fixture.calls.every(call => routeReaches(call.destination, master)));
  audio.setMasterVolume(0);
  assert.deepEqual(master.gain.events.at(-1), ['ramp', 0, 10.08]);
  audio.setMode('surround');
  assert.deepEqual(surround.destination.gain.events.at(-1), ['ramp', 1, 10.12]);
  assert.deepEqual(single.destination.gain.events.at(-1), ['ramp', 0, 10.12]);
  camera.position.x += 2;
  audio.update(camera, display);
  assert.equal(context.listener.positionX.value, camera.position.x, 'provider-only graph still updates the shared listener');
  assert.ok(fixture.calls.every(call => call.poses.at(-1)[0] === camera.position.x));
  audio.setWorldQuality('light');
  assert.ok(fixture.calls.every(call => call.qualities.at(-1) === 'light'));

  const oldUpdates = fixture.calls.map(call => call.poses.length);
  const next = providerFixture();
  const nextCamera = new PerspectiveCamera(); nextCamera.position.set(-8, 1.5, 6);
  const nextDisplay = new Group(); nextDisplay.position.set(-9, 1.7, 3);
  audio.setPlaybackSpace(next.factory, null, nextCamera, nextDisplay, 'high');
  assert.ok(fixture.calls.every(call => call.disposed === 1 && call.owned.every(node => node.disconnected)));
  assert.deepEqual(fixture.calls.map(call => call.poses.length), oldUpdates);
  assert.deepEqual(next.calls[0].initialListener, nextCamera.position.toArray());
  assert.deepEqual(next.calls[0].qualities, ['high']);
  assert.deepEqual(context.sources, [source]);
  assert.equal(contexts.length, 1);
  assert.equal(source.stream.tracks[0], track);
  assert.equal(track.readyState, 'live');
  assert.equal(context.gains[0], master);
  audio.setPlaybackSpace(next.factory, null, nextCamera, nextDisplay, 'high');
  assert.equal(next.calls.length, 1, 'same binding does not allocate another renderer');
  audio.setPlaybackSpace(null, null, nextCamera, nextDisplay, 'light');
  assert.equal(next.calls[0].disposed, 1);
  assert.equal(context.panners.length, 1, 'other worlds recover the original spatial renderer');
  track.end();
  assert.equal(source.disconnected, true);
});

test('a rejected world branch falls back atomically without discarding a successful sibling', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera();
  const display = new Group();
  const speakers = Array.from({ length: 6 }, () => new Group());
  const fixture = providerFixture({ invalid: emitters => emitters.length === 1 });
  audio.setPlaybackSpace(fixture.factory, speakers, camera, display, 'light');
  audio.setMode('television');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const [context] = contexts;
  const source = context.sources[0];
  const stereo = source.connections.find(node => node.channelCount === 2);
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(audio.supportsSpatial(), false);
  assert.equal(audio.supportsSurround(), true);
  assert.equal(stereo.gain.events.at(-1)?.[1] ?? stereo.gain.value, 1);
  const failed = fixture.calls.find(call => call.inputs.length === 1);
  const success = fixture.calls.find(call => call.inputs.length === 6);
  assert.equal(failed.disposed, 1);
  assert.equal(success.disposed, 0);
  audio.setMode('surround');
  assert.equal(audio.getMode(), 'surround');
  assert.deepEqual(success.destination.gain.events.at(-1), ['ramp', 1, 10.12]);
  audio.dispose();
  audio.dispose();
  assert.equal(success.disposed, 1);
  assert.equal(failed.disposed, 1);
});

test('world update failure removes only its owned branch and restores headphone stereo', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera();
  const display = new Group();
  const fixture = providerFixture();
  let fail = false;
  const factory = (...args) => {
    const playback = fixture.factory(...args);
    const update = playback.update;
    playback.update = listener => { if (fail) throw new Error('inactive renderer'); update(listener); };
    return playback;
  };
  audio.setPlaybackSpace(factory, null, camera, display, 'light');
  audio.setMode('spatial');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  fail = true;
  audio.update(camera, display);
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(audio.supportsSpatial(), false);
  assert.equal(fixture.calls[0].disposed, 1);
  const source = contexts[0].sources[0];
  assert.equal(source.connections.length, 1);
  assert.equal(source.connections[0].channelCount, 2);
  assert.deepEqual(source.connections[0].gain.events.slice(-2), [['cancel', 10], ['set', 1, 10]]);
  assert.equal(source.disconnected, false);
});

test('throwing and foreign-context providers clean partial handles while the stream remains usable', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera();
  const display = new Group();
  const speakers = Array.from({ length: 6 }, () => new Group());
  const rejected = providerFixture({ reject: emitters => emitters.length === 6 });
  audio.setPlaybackSpace(rejected.factory, speakers, camera, display, 'light');
  audio.setMode('surround');
  const first = new MockTrack('audio');
  audio.setStream(new MockStream([first]));
  await audio.start();
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(audio.supportsSpatial(), true);
  assert.equal(audio.supportsSurround(), false);
  assert.equal(rejected.calls.find(call => call.inputs.length === 6).disposed, 1);
  assert.equal(rejected.calls.find(call => call.inputs.length === 1).disposed, 0);
  const foreign = providerFixture();
  const factory = (...args) => {
    const handle = foreign.factory(...args);
    handle.inputs[0].context = {};
    return handle;
  };
  audio.setPlaybackSpace(factory, null, camera, display, 'light');
  assert.equal(audio.supportsSpatial(), false);
  assert.equal(foreign.calls[0].disposed, 1);
  assert.equal(contexts[0].sources.length, 1);
  assert.equal(first.readyState, 'live');
  const good = providerFixture();
  audio.setPlaybackSpace(good.factory, null, camera, display, 'light');
  const second = new MockTrack('audio');
  audio.setStream(new MockStream([second]));
  assert.equal(good.calls[0].disposed, 1);
  assert.equal(good.calls[1].disposed, 0);
  assert.equal(first.readyState, 'live');
  second.end();
  assert.equal(good.calls[1].disposed, 1);
  audio.stop();
  assert.ok(good.calls.every(call => call.disposed === 1));
});

test('the optional world renderer leaves cinema ownership and headphone stereo independent', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera();
  const display = new Group();
  const world = providerFixture();
  const cinema = [];
  audio.setPlaybackSpace(world.factory, null, camera, display, 'light');
  audio.setCinema((context, source, output, channels) => {
    const input = context.createGain();
    source.connect(input).connect(output);
    const record = { channels, output, disposed: 0 };
    cinema.push(record);
    return { update() {}, setQuality() {}, dispose() { source.disconnect(input); input.disconnect(); record.disposed++; } };
  });
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  audio.setMode('cinema');
  assert.equal(cinema.length, 1);
  assert.equal(cinema[0].channels, 2);
  assert.equal(audio.getMode(), 'cinema');
  assert.deepEqual(cinema[0].output.gain.events.at(-1), ['ramp', 1, 10.12]);
  audio.setPlaybackSpace(null, null, camera, display, 'high');
  assert.equal(world.calls[0].disposed, 1);
  assert.equal(cinema[0].disposed, 0);
  assert.equal(audio.getMode(), 'cinema');
  const source = contexts[0].sources[0];
  const stereo = source.connections.find(node => node.channelCount === 2);
  audio.setMode('stereo');
  assert.deepEqual(stereo.gain.events.at(-1), ['ramp', 1, 10.12]);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0].sources.length, 1);
  audio.dispose();
  assert.equal(cinema[0].disposed, 1);
});

test('a short world output handoff preserves media and restores the latest user mix', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera(), display = new Group();
  const original = providerFixture();
  audio.setPlaybackSpace(original.factory, null, camera, display, 'light');
  audio.setMode('spatial');
  const track = new MockTrack('audio'); audio.setStream(new MockStream([track]));
  await audio.start();
  const context = contexts[0], source = context.sources[0], master = context.gains[0];
  context.currentTime = 11;
  const pending = audio.prepareWorldChange(new AbortController().signal);
  assert.deepEqual(master.gain.events.at(-1), ['ramp', 0, 11.024]);
  assert.equal(original.calls[0].disposed, 0, 'the old renderer remains valid until the synchronous swap');
  audio.setVolume(.4); audio.setMasterVolume(1.5);
  assert.equal(master.gain.events.at(-1)[1], 0);
  const finish = await pending;
  const next = providerFixture();
  context.currentTime = 11.032;
  audio.setPlaybackSpace(next.factory, null, camera, display, 'high');
  assert.equal(original.calls[0].disposed, 1);
  assert.equal(context.sources[0], source);
  assert.equal(context.gains[0], master);
  finish(); finish();
  const event = master.gain.events.at(-1);
  assert.equal(event[0], 'ramp'); near(event[1], .4 * 1.5 * .75); near(event[2], 11.056);
  assert.equal(track.readyState, 'live');
  assert.equal(contexts.length, 1);
});

for (const reason of [undefined, null]) test(`aborted/stale world handoffs preserve mute and stop with ${reason === null ? 'null' : 'default'} reason`, async t => {
  const { audio, contexts } = setup(t);
  audio.setPlaybackSpace(providerFixture().factory, null, new PerspectiveCamera(), new Group(), 'light');
  audio.setMode('spatial');
  const track = new MockTrack('audio'), stream = new MockStream([track]);
  audio.setStream(stream); await audio.start();
  const context = contexts[0], master = context.gains[0], source = context.sources[0];
  const contextListeners = getEventListeners(context, 'statechange').length;
  context.currentTime = 11;
  const first = audio.prepareWorldChange(new AbortController().signal);
  const abort = new AbortController();
  const second = audio.prepareWorldChange(abort.signal);
  const staleFinish = await first;
  const before = master.gain.events.length;
  staleFinish();
  assert.equal(master.gain.events.length, before, 'an older caller cannot release the current handoff');
  audio.setEnabled(false);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 1);
  assert.equal(getEventListeners(context, 'statechange').length, contextListeners + 1,
    'the handoff adds one temporary listener beside the media readiness observer');
  abort.abort(reason);
  const finish = await second; finish();
  assert.equal(abort.signal.aborted, true);
  assert.equal(getEventListeners(abort.signal, 'abort').length, 0);
  assert.equal(getEventListeners(context, 'statechange').length, contextListeners,
    'aborting retires the handoff listener while preserving the live media observer');
  if (reason === null) assert.equal(abort.signal.reason, null);
  else assert.equal(abort.signal.reason.name, 'AbortError');
  assert.equal(master.gain.events.at(-1)[1], 0, 'cancelled world loading preserves a user mute');
  assert.equal(context.sources[0], source);
  assert.equal(source.stream.getAudioTracks()[0], track);
  assert.equal(track.readyState, 'live');
  assert.equal(contexts.length, 1);
  audio.setEnabled(true);
  const last = audio.prepareWorldChange(new AbortController().signal);
  audio.stop();
  const afterStop = master.gain.events.length;
  (await last)();
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(master.gain.events.length, afterStop);
  assert.equal(context.state, 'closed');
  assert.equal(getEventListeners(context, 'statechange').length, 0, 'stopping releases the remaining media observer');
});

test('unchanged stereo/spatial routes and inaudible playback skip the world handoff', async t => {
  const { audio, contexts } = setup(t);
  const camera = new PerspectiveCamera(), display = new Group();
  const signal = new AbortController().signal;
  (await audio.prepareWorldChange(signal))();
  assert.equal(contexts.length, 0);
  const fixture = providerFixture();
  audio.setPlaybackSpace(fixture.factory, null, camera, display, 'light');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const master = contexts[0].gains[0];
  const noNewAutomation = async (factory = null) => {
    const count = master.gain.events.length;
    (await audio.prepareWorldChange(signal, factory))();
    assert.equal(master.gain.events.length, count);
  };
  await noNewAutomation();
  audio.setMode('spatial'); await noNewAutomation(fixture.factory);
  audio.setEnabled(false); await noNewAutomation();
  audio.setEnabled(true); audio.setVolume(0); await noNewAutomation();
  audio.setVolume(1); audio.setMasterVolume(0); await noNewAutomation();
  audio.setMasterVolume(1); audio.setPlaybackSpace(null, null, camera, display, 'light');
  audio.setMode('spatial'); await noNewAutomation();
});

test('level and playback enablement ramp independently of the complementary mode fade', async t => {
  const { audio, contexts } = setup(t);
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const [context] = contexts;
  const [master, stereo, spatial] = context.gains.map(node => node.gain);

  context.currentTime = 11;
  audio.setMasterVolume(2);
  near(master.events.at(-1)[1], 1.125);
  audio.setVolume(0.8);
  near(master.events.at(-1)[1], 1.2);
  context.currentTime += 0.04;
  audio.setEnabled(false);
  near(master.events.at(-2)[1], (0.5625 + 1.2) / 2);
  assert.equal(master.events.at(-1)[1], 0);
  audio.setVolume(2);
  assert.equal(master.events.at(-1)[1], 0);

  audio.setEnabled(true);
  assert.equal(master.events.at(-1)[1], 1.5);
  audio.setMasterVolume(1);
  assert.equal(master.events.at(-1)[1], 0.75);
  const masterEvents = master.events.length;

  context.currentTime = 12;
  audio.setMode('spatial');
  assert.deepEqual(stereo.events.at(-1), ['ramp', 0, 12.12]);
  assert.deepEqual(spatial.events.at(-1), ['ramp', 1, 12.12]);
  context.currentTime += 0.06;
  audio.setMode('stereo');
  near(stereo.events.at(-2)[1], 0.5);
  near(spatial.events.at(-2)[1], 0.5);
  assert.equal(stereo.events.at(-1)[1], 1);
  assert.equal(spatial.events.at(-1)[1], 0);
  assert.equal(master.events.length, masterEvents);
});

test('master multiplier is clamped, composes with local volume and survives late stream attachment', async t => {
  const { audio, contexts } = setup(t);
  audio.setMasterVolume(2);
  audio.setVolume(0.4);
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const [context] = contexts;
  const master = context.gains[0].gain;
  near(master.events.at(-1)[1], 0.6);

  audio.setMasterVolume(4);
  near(master.events.at(-1)[1], 0.9);
  audio.setEnabled(false);
  assert.equal(master.events.at(-1)[1], 0);
  audio.setMasterVolume(0.5);
  assert.equal(master.events.at(-1)[1], 0);
  audio.setEnabled(true);
  near(master.events.at(-1)[1], 0.15);
  audio.setMasterVolume(Number.POSITIVE_INFINITY);
  near(master.events.at(-1)[1], 0.15);
  audio.setMasterVolume(-1);
  assert.equal(master.events.at(-1)[1], 0);
});

test('HRTF uses the camera and monitor world positions and their respective viewing axes', async t => {
  const { audio, contexts } = setup(t);
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const [context] = contexts;
  const [panner] = context.panners;
  assert.equal(panner.panningModel, 'HRTF');
  assert.equal(panner.distanceModel, 'inverse');
  assert.ok(panner.refDistance > 0 && panner.coneOuterGain < 1);

  const rig = new Group();
  rig.position.set(20, 5, -10);
  rig.rotation.y = Math.PI / 2;
  const camera = new PerspectiveCamera();
  camera.position.set(1, 2, 3);
  rig.add(camera);
  const monitor = new Group();
  monitor.position.set(-2, 1, 0);
  rig.add(monitor);

  audio.update(camera, monitor);
  const listener = context.listener;
  near(listener.positionX.value, 23);
  near(listener.positionY.value, 7);
  near(listener.positionZ.value, -11);
  near(listener.forwardX.value, -1);
  near(listener.forwardZ.value, 0);
  near(listener.upY.value, 1);
  near(panner.positionX.value, 20);
  near(panner.positionY.value, 6);
  near(panner.positionZ.value, -8);
  near(panner.orientationX.value, 1);
  near(panner.orientationZ.value, 0);
});

test('reports a blocked context and keeps stereo available when HRTF is unavailable', async t => {
  const { audio, contexts } = setup(t, { spatial: false, blocked: true });
  audio.setMode('spatial');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  assert.equal(await audio.start(), false);
  assert.equal(audio.getStatus(), 'gesture-required');
  assert.equal(audio.supportsSpatial(), false);
  const [context] = contexts;
  audio.setMasterVolume(2);
  assert.equal(context.state, 'suspended');
  assert.equal(audio.getStatus(), 'gesture-required');
  const [master, stereo] = context.gains;
  assert.equal(stereo.gain.value, 1);
  assert.deepEqual(context.sources[0].connections, [stereo]);
  assert.deepEqual(stereo.connections, [master]);
  context.resume = async () => { context.state = 'running'; };
  assert.equal(await audio.start(), true);
  assert.equal(audio.getStatus(), 'ready');
});

test('routes L, R, C, LFE, SL and SR to the fixed speakers and frees them on departure', async t => {
  const { audio, contexts } = setup(t);
  const speakers = Array.from({ length: 6 }, (_, index) => {
    const object = new Group();
    object.position.set(index + 1, 1.2, -2 * index);
    return object;
  });
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const [context] = contexts;
  const [source] = context.sources;
  const [master, stereo, spatial] = context.gains;
  const [screen] = context.panners;
  audio.setTheaterSpeakers(speakers);
  assert.equal(audio.supportsSurround(), true);
  const [layout, surround, attach] = context.gains.slice(4);
  const [splitter] = context.splitters;
  const [filter] = context.filters;
  const positions = context.panners.slice(1);
  assert.equal(layout.channelCount, 6);
  assert.equal(layout.channelCountMode, 'explicit');
  assert.equal(layout.channelInterpretation, 'speakers');
  assert.deepEqual(layout.connections, [splitter]);
  assert.equal(splitter.channels, 6);
  assert.deepEqual(splitter.outputs, [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(splitter.connections, [...positions.slice(0, 3), filter, ...positions.slice(4)]);
  assert.equal(filter.type, 'lowpass');
  assert.equal(filter.frequency.value, 120);
  assert.deepEqual(filter.connections, [positions[3]]);
  assert.deepEqual(positions.map(panner => [panner.positionX.value, panner.positionY.value, panner.positionZ.value]),
    speakers.map(speaker => speaker.position.toArray()));
  assert.ok(positions.every(panner => panner.panningModel === 'HRTF' && panner.connections[0] === surround));
  assert.deepEqual(surround.connections, [attach]);
  assert.deepEqual(attach.connections, [master]);

  audio.setMode('surround');
  assert.deepEqual(surround.gain.events.at(-1), ['ramp', 1, 10.12]);
  assert.deepEqual(stereo.gain.events.at(-1), ['ramp', 0, 10.12]);
  assert.equal(spatial.gain.value, 0);

  context.currentTime = 11;
  audio.setMode('television');
  assert.deepEqual(spatial.gain.events.at(-1), ['ramp', 1, 11.12]);
  assert.deepEqual(surround.gain.events.at(-1), ['ramp', 0, 11.12]);
  audio.setMode('surround');
  const masterEvents = master.gain.events.length;
  audio.setMode('stereo', 0);
  audio.setTheaterSpeakers(null);
  assert.equal(audio.supportsSurround(), false);
  assert.ok([layout, splitter, filter, ...positions, surround].every(node => node.disconnected));
  assert.deepEqual(source.connections, [stereo, screen]);
  assert.deepEqual(stereo.gain.events.slice(-2), [['cancel', 11], ['set', 1, 11]]);
  assert.equal(master.gain.events.length, masterEvents);
  assert.deepEqual(context.sources, [source]);
});

// The same JavaScript kernel is embedded in the production AudioWorklet.
const SurroundKernel = new Function(`${MONITOR_SURROUND_KERNEL_SOURCE}; return MonitorSurroundKernel;`)();
const kernelOutput = frames => Array.from({ length: 6 }, () => new Float32Array(frames));
const tone = (rate, hz, seconds = 2, phase = 0, amplitude = 10 ** (-12 / 20)) =>
  Float32Array.from({ length: Math.round(rate * seconds) }, (_, i) => amplitude * Math.sin(2 * Math.PI * hz * i / rate + phase));
const energy = (data, start = data.length / 2) => data.subarray(Math.floor(start)).reduce((sum, value) => sum + value * value, 0);
const amplitude = (data, start = data.length / 2) => Math.sqrt(2 * energy(data, start) / (data.length - Math.floor(start)));
const peak = channels => channels.reduce((max, channel) => channel.reduce((current, value) => Math.max(current, Math.abs(value)), max), 0);

function renderKernel(rate, input, kernel = new SurroundKernel(rate), block = 128) {
  const output = kernelOutput(input[0]?.length ?? block);
  for (let start = 0; start < output[0].length; start += block) {
    const end = Math.min(output[0].length, start + block);
    kernel.process(input.map(channel => channel.subarray(start, end)), output.map(channel => channel.subarray(start, end)));
  }
  return { kernel, output };
}

test('production kernel preserves native six-channel roles and removes old-format state before direct bypass', () => {
  for (const rate of [44_100, 48_000, 96_000]) {
    const input = Array.from({ length: 6 }, (_, channel) => tone(rate, 103 + channel * 137, .05, channel / 3));
    const { kernel, output } = renderKernel(rate, input);
    const start = Math.ceil(rate * .005);
    for (const channel of [0, 1, 2, 4, 5]) assert.deepEqual(output[channel].subarray(start), input[channel].subarray(start));
    assert.ok(energy(output[3], start) > 0);
    assert.ok(peak(output) <= peak(input));
    // No generated ambience, center or lowpass history survives an actual count change.
    renderKernel(rate, [tone(rate, 1000, .05)], kernel);
    const silentSix = renderKernel(rate, Array.from({ length: 6 }, () => new Float32Array(1024)), kernel).output;
    assert.equal(peak(silentSix), 0);
    input.forEach(channel => channel.fill(0)); input[3][0] = .5;
    renderKernel(rate, input, kernel);
    assert.equal(peak(renderKernel(rate, [new Float32Array(1024), new Float32Array(1024)], kernel).output), 0);
    kernel.process([], kernelOutput(128));
    assert.equal(kernel.format, 0);
    assert.equal(peak(renderKernel(rate, Array.from({ length: 6 }, () => new Float32Array(1024)), kernel).output), 0);
  }
});

test('mono LR4 and stereo partial bass management preserve raw branches, side bass and electrical reconstruction', () => {
  for (const rate of [44_100, 48_000, 96_000]) {
    for (const frequency of [20, 80, 1000, 10_000]) {
      const signal = tone(rate, frequency);
      const mono = renderKernel(rate, [signal]).output;
      const ratioDb = data => 20 * Math.log10(amplitude(data) / amplitude(signal));
      if (frequency === 80) {
        assert.ok(Math.abs(ratioDb(mono[2]) + 6.0206) < .15);
        assert.ok(Math.abs(ratioDb(mono[3]) + 6.0206) < .15);
      }
      const sum = mono[2].map((value, i) => value + mono[3][i]);
      assert.ok(Math.abs(ratioDb(sum)) < .2, 'aligned LR4 sum has unity magnitude');
      const opposite = signal.map(value => -value);
      const anti = renderKernel(rate, [signal, opposite]).output;
      assert.ok(Math.abs(ratioDb(anti[0])) < .2, 'anti-phase bass is retained in the original side channels');
      assert.equal(peak([anti[2], anti[3]]), 0);
      const stereo = renderKernel(rate, [signal, signal]).output;
      if (frequency === 80) {
        const rawHigh = stereo[2].map(value => value / .1);
        const rawLow = stereo[3].map(value => value / .25);
        const partialMain = stereo[0].map((value, i) => value + stereo[2][i] * Math.SQRT1_2);
        assert.ok(Math.abs(ratioDb(rawHigh) + 6.0206) < .15, 'the raw H branch keeps its LR4 Fc response');
        assert.ok(Math.abs(ratioDb(rawLow) + 6.0206) < .15, 'raw B is measured independently of its quarter-bass allocation');
        assert.ok(Math.abs(ratioDb(partialMain) + 1.15984) < .15, 'H+.75B is a partial redirect, not a full high-pass');
        assert.ok(Math.abs(ratioDb(stereo[3]) + 18.0618) < .15, 'the actual stereo sub sends .25B');
      }
      const folded = stereo[0].map((value, i) => value + stereo[2][i] * Math.SQRT1_2 + stereo[3][i]);
      assert.ok(Math.abs(ratioDb(folded)) < .2, 'front center fold plus redirected bass reconstructs the input magnitude');
      assert.equal(peak(stereo.slice(4)), 0, 'coherent dual-mono never becomes rear difference');
    }
  }
});

test('center, hard-pan and mono rear stem limits use the frozen steady windows and sample-frame denominators', () => {
  for (const rate of [44_100, 48_000, 96_000]) {
    const signal = tone(rate, 1000);
    const mono = renderKernel(rate, [signal]);
    const rearDb = 10 * Math.log10((energy(mono.output[4]) + energy(mono.output[5])) / energy(mono.output[2]));
    assert.ok(rearDb <= -30, `mono rear RSS stem level ${rearDb}`);
    assert.ok(energy(mono.output[0]) > 0 && energy(mono.output[1]) > 0);
    const dual = renderKernel(rate, [signal, signal]);
    assert.ok(energy(dual.output[2]) > 0);
    assert.equal(peak(dual.output.slice(4)), 0);
    for (const input of [[signal, new Float32Array(signal.length)], [new Float32Array(signal.length), signal]]) {
      const hard = renderKernel(rate, input);
      assert.equal(energy(hard.output[2]) + energy(hard.output[4]) + energy(hard.output[5]), 0);
      assert.ok(hard.kernel.guardFrames > rate, 'hard-pan guard is active after settling');
    }
    const independent = renderKernel(rate, [tone(rate, 731), tone(rate, 947)]);
    assert.ok(energy(independent.output[4]) > 0 && energy(independent.output[5]) > 0);
    assert.notDeepEqual(independent.output[4], independent.output[5], 'diffuse rear channels are not identical duplicates');
    assert.equal(independent.kernel.limitedFrames, 0, 'normal -12dBFS input is not held in limiting');
    assert.equal(mono.kernel.processedFrames, signal.length);
  }
});

test('fast envelope does not confuse quadrature zero crossings with one-sided input and suppresses stale steering', () => {
  for (const rate of [44_100, 48_000, 96_000]) {
    for (const hz of [20, 250, 1000]) {
      const { kernel } = renderKernel(rate, [tone(rate, hz, .3), tone(rate, hz, .3, Math.PI / 2)]);
      assert.equal(kernel.guardFrames, 0, 'quadrature must not trip the one-sided guard');
      renderKernel(rate, [tone(rate, hz, .05), new Float32Array(Math.round(rate * .05))], kernel);
      assert.equal(kernel.guard, true);
      assert.equal(kernel.centerGain, 0);
      assert.equal(kernel.rearGain, 0);
    }
  }
});

test('legacy unsupported layouts, finite safety, peak protection and format ramp have explicit boundaries', () => {
  const rate = 48_000;
  for (const count of [3, 4, 5, 8]) {
    const input = Array.from({ length: count }, (_, i) => new Float32Array(1024).fill((i + 1) / 20));
    const { output, kernel } = renderKernel(rate, input);
    const at = 1000;
    if (count === 4) {
      assert.deepEqual(output.map(channel => channel[at]), [input[0][at], input[1][at], 0, 0, input[2][at], input[3][at]]);
    } else for (const channel of [0, 1, 2, 4, 5]) assert.equal(output[channel][at], input[channel]?.[at] ?? 0);
    assert.equal(kernel.limitedFrames, 0, 'native/unsupported layouts do not use the new gain guard');
  }
  const input = [new Float32Array(1024).fill(4), new Float32Array(1024).fill(-4)];
  const limited = renderKernel(rate, input);
  assert.ok(peak(limited.output) <= .891251);
  assert.ok(limited.kernel.limitedFrames > 0);
  const invalid = [Float32Array.from([NaN, Infinity, -Infinity, 0, 1e-40])];
  assert.ok(renderKernel(rate, invalid).output.every(channel => channel.every(Number.isFinite)));
  const native = Array.from({ length: 6 }, () => new Float32Array(300).fill(.25));
  const { output } = renderKernel(rate, native);
  assert.ok(output[0][0] > 0 && output[0][0] < .25);
  assert.equal(output[0][239], .25, 'the explicit format ramp reaches unity within 5ms');
});

function installSurroundWorklet(t, contextPrototype, load) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'AudioWorkletNode');
  const nodes = [];
  class Worklet extends MockNode {
    events = new EventTarget();
    port = { onmessage: null, sent: [], closed: false,
      postMessage(message) { this.sent.push(message); }, close() { this.closed = true; } };
    constructor(context, name, options) { super(); this.context = context; this.name = name; this.options = options; nodes.push(this); }
    connect(node, output = 0) {
      if (this.context.rejectSurroundConnect) throw new Error('fixture connection failure');
      return super.connect(node, output);
    }
    addEventListener(...args) { this.events.addEventListener(...args); }
    removeEventListener(...args) { this.events.removeEventListener(...args); }
  }
  Object.defineProperty(globalThis, 'AudioWorkletNode', { configurable: true, value: Worklet });
  contextPrototype.audioWorklet = { addModule: load };
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'AudioWorkletNode', previous);
    else delete globalThis.AudioWorkletNode;
  });
  return nodes;
}
const flushModule = () => new Promise(resolve => setImmediate(resolve));
const sixSpeakers = () => Array.from({ length: 6 }, () => new Group());

function attachWakeups(t) {
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const clock = Object.getOwnPropertyDescriptor(globalThis, 'performance');
  let now = 0;
  const pending = new Map();
  Object.defineProperty(globalThis, 'performance', { configurable: true, value: { now: () => now } });
  globalThis.setTimeout = (callback, ms, ...args) => {
    if (ms !== 8) return originalSet(callback, ms, ...args);
    const token = {}; pending.set(token, () => callback(...args)); return token;
  };
  globalThis.clearTimeout = token => { if (!pending.delete(token)) originalClear(token); };
  t.after(() => {
    globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear;
    if (clock) Object.defineProperty(globalThis, 'performance', clock); else delete globalThis.performance;
  });
  return { pending, async wake() {
    assert.equal(pending.size, 1, 'one 8ms attach wakeup is owned at a time');
    const [token, callback] = pending.entries().next().value;
    pending.delete(token); now += 8; callback(); await flushModule();
  } };
}

test('surround module cache, late-world replacement and actual-count state preserve the one media owner', async t => {
  const { audio, contexts } = setup(t);
  let release, loads = 0;
  const pending = new Promise(resolve => { release = resolve; });
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => { ++loads; return pending; });
  audio.setTheaterSpeakers(sixSpeakers());
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  assert.equal(audio.getSurroundProcessing().phase, 'pending');
  audio.setTheaterSpeakers(sixSpeakers());
  assert.equal(loads, 1, 'one pending module is cached per context');
  release(); await flushModule();
  assert.equal(nodes.length, 1, 'a retired world branch must not attach after module completion');
  const node = nodes[0];
  assert.deepEqual(node.options, { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [6], channelCountMode: 'max', channelInterpretation: 'discrete' });
  const before = audio.getSurroundProcessing();
  node.port.onmessage({ data: { type: 'format', channels: 6 } });
  assert.notEqual(audio.getSurroundProcessing(), before);
  assert.equal(audio.getSurroundProcessing().inputChannels, 6);
  assert.match(audio.getSurroundDetail(), /到着した5.1ch/);
  const unchanged = audio.getSurroundProcessing();
  node.port.onmessage({ data: { type: 'format', channels: 6 } });
  assert.equal(audio.getSurroundProcessing(), unchanged, 'same format does not generate new UI state');
  node.port.onmessage({ data: { type: 'format', channels: 2 } });
  assert.match(audio.getSurroundDetail(), /ステレオの前方定位/);
  node.port.onmessage({ data: { type: 'format', channels: 8 } });
  assert.match(audio.getSurroundDetail(), /対象外/);
  assert.equal(contexts.length, 1); assert.equal(contexts[0].sources.length, 1);
  assert.ok(contexts[0].sources[0].connections.includes(node));
  audio.stop();
  assert.equal(node.port.closed, true);
  assert.ok(node.disconnected);
  assert.deepEqual(node.port.sent.at(-1), { type: 'dispose' });
});

test('module failure and processor error retain honest native fallback and allow only explicit load retry', async t => {
  const { audio, contexts } = setup(t);
  let loads = 0;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => ++loads === 1 ? Promise.reject(new Error('fixture')) : Promise.resolve());
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start(); await flushModule();
  assert.deepEqual(audio.getSurroundProcessing(), { phase: 'fallback', inputChannels: null, reason: 'module' });
  assert.match(audio.getSurroundDetail(), /自動拡張なし/);
  assert.equal(loads, 1); assert.equal(audio.getMode(), 'surround');
  contexts[0].currentTime = 10.2;
  await audio.start(); await flushModule(); contexts[0].currentTime += .02;
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(loads, 2); assert.equal(nodes.length, 1);
  nodes[0].events.dispatchEvent(new Event('processorerror'));
  assert.equal(audio.getSurroundProcessing().reason, 'processor');
  assert.equal(audio.getMode(), 'surround'); assert.equal(contexts.length, 1); assert.equal(contexts[0].sources.length, 1);
  const layouts = contexts[0].sources[0].connections.filter(node => node.channelCount === 6);
  assert.equal(layouts.length, 1, 'exactly one fresh legacy branch survives processor failure');
  assert.ok(nodes[0].disconnected && nodes[0].port.closed);
  assert.match(describeMonitorSurround(null), /自動拡張なし/);
});

test('a pending module cannot attach to a stopped context or replace the stream after cancellation', async t => {
  const { audio } = setup(t);
  let release;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
  audio.setTheaterSpeakers(sixSpeakers());
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start(); audio.stop(); release(); await flushModule();
  assert.equal(nodes.length, 0);
  assert.equal(audio.getSurroundProcessing(), null);
});

test('worklet wrapper uses the exact kernel, reports only format changes and terminates after disposal', () => {
  let Processor;
  class PortOwner { port = { messages: [], onmessage: null, postMessage(message) { this.messages.push(message); } }; }
  new Function('AudioWorkletProcessor', 'sampleRate', 'registerProcessor', MONITOR_SURROUND_PROCESSOR_SOURCE)(PortOwner, 48_000, (name, constructor) => {
    assert.equal(name, 'monitor-surround'); Processor = constructor;
  });
  const processor = new Processor();
  const input = [new Float32Array(128).fill(.1)];
  assert.equal(processor.process([input], [kernelOutput(128)]), true);
  processor.process([input], [kernelOutput(128)]);
  assert.deepEqual(processor.port.messages, [{ type: 'format', channels: 1 }]);
  processor.port.onmessage({ data: { type: 'dispose' } });
  assert.equal(processor.process([input], [kernelOutput(128)]), false);
});

test('native LFE keeps the legacy 120Hz dB-Q response exactly once while generated bass uses its own crossover', () => {
  const rate = 48_000, q = 10 ** (Math.SQRT1_2 / 20);
  for (const hz of [20, 120, 1000]) {
    const signal = tone(rate, hz);
    const input = Array.from({ length: 6 }, () => new Float32Array(signal.length)); input[3] = signal;
    const native = renderKernel(rate, input).output;
    assert.equal(peak([native[0], native[1], native[2], native[4], native[5]]), 0);
    const omega = 2 * Math.PI * hz / rate, k = Math.tan(Math.PI * 120 / rate), d = 1 + k / q + k * k;
    const a1 = 2 * (k * k - 1) / d, a2 = (1 - k / q + k * k) / d, b0 = k * k / d;
    const numerator = b0 * Math.hypot(1 + 2 * Math.cos(omega) + Math.cos(2 * omega), -2 * Math.sin(omega) - Math.sin(2 * omega));
    const denominator = Math.hypot(1 + a1 * Math.cos(omega) + a2 * Math.cos(2 * omega), -a1 * Math.sin(omega) - a2 * Math.sin(2 * omega));
    const measured = amplitude(native[3]) / amplitude(signal);
    assert.ok(Math.abs(20 * Math.log10(measured / (numerator / denominator))) < .01);
  }
  const mono = renderKernel(rate, [tone(rate, 80)]).output;
  assert.ok(Math.abs(20 * Math.log10(amplitude(mono[3]) / 10 ** (-12 / 20)) + 6.0206) < .15,
    'redirected bass has no additional legacy lowpass');
});

test('same production kernel meets the normalized compute budget in this Node main-thread benchmark', t => {
  const rows = [];
  for (const rate of [44_100, 48_000, 96_000]) for (const count of [1, 2, 6]) {
    const kernel = new SurroundKernel(rate), block = 128;
    const input = Array.from({ length: count }, (_, c) => Float32Array.from({ length: block }, (_, i) => .1 * Math.sin(i * .13 + c * .7)));
    const output = kernelOutput(block);
    for (let warm = 0; warm < 600; ++warm) kernel.process(input, output);
    const samples = [];
    for (let trial = 0; trial < 1600; ++trial) {
      const start = performance.now(); kernel.process(input, output); samples.push(performance.now() - start);
    }
    samples.sort((a, b) => a - b);
    const p95 = samples[Math.ceil(samples.length * .95) - 1], budget = Math.min(.5, .2 * block / rate * 1000);
    rows.push({ rate, channels: count, block, warmupBlocks: 600, samples: samples.length, p50Ms: samples[800], p95Ms: p95,
      maxMs: samples.at(-1), budgetMs: budget, pass: p95 <= budget });
    assert.ok(p95 <= budget, `${rate}Hz/${count}ch Node compute p95 ${p95.toFixed(4)}ms exceeds ${budget.toFixed(4)}ms`);
  }
  t.diagnostic(`same-kernel Node main-thread compute: ${rows.length}/${rows.length} budgets passed; real AudioWorklet render-thread p95 remains unmeasured`);
  if (process.env.MONITOR_SURROUND_EVIDENCE) {
    return import('node:fs/promises').then(({ writeFile }) => writeFile(process.env.MONITOR_SURROUND_EVIDENCE,
      JSON.stringify({ environment: 'Node main thread, not AudioWorklet render thread', node: process.version, rows }, null, 2) + '\n'));
  }
});

test('low sample rates and variable block sizes retain finite output and the silence invariant', () => {
  for (const rate of [8000, 16_000, 22_050, 32_000]) for (const count of [1, 2, 6]) {
    const signal = tone(rate, 300, .1);
    const input = Array.from({ length: count }, (_, index) => signal.map(value => value * (index % 2 ? -1 : 1)));
    const { kernel, output } = renderKernel(rate, input, new SurroundKernel(rate), 73);
    assert.ok(output.every(channel => channel.every(Number.isFinite)));
    kernel.process([], kernelOutput(17));
    assert.equal(peak(renderKernel(rate, Array.from({ length: count }, () => new Float32Array(301)), kernel, 41).output), 0);
  }
});

function automationAt(parameter, time) {
  const events = parameter.events;
  let start = -1;
  for (let i = 0; i < events.length; ++i) if (events[i][0] === 'set' && events[i][2] <= time) start = i;
  if (start < 0) return parameter.value;
  const from = events[start];
  const ramp = events.slice(start + 1).find(event => event[0] === 'ramp');
  if (!ramp || time >= ramp[2]) return ramp ? ramp[1] : from[1];
  return from[1] + (ramp[1] - from[1]) * (time - from[2]) / (ramp[2] - from[2]);
}

test('late audible module cancels on mode change without replacing the user mode fade', async t => {
  const { audio, contexts } = setup(t);
  let release;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  const context = contexts[0], source = context.sources[0];
  context.currentTime = 10.2;
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  const mode = context.gains.find(node => node.gain.events.at(-1)?.[0] === 'ramp' && node.gain.events.at(-1)?.[1] === 1);
  const gate = mode.connections[0], master = context.gains[0];
  assert.notEqual(gate, master); assert.deepEqual(gate.connections, [master]);
  release(); await flushModule();
  assert.equal(nodes.length, 0);
  assert.deepEqual(gate.gain.events.at(-1), ['ramp', 0, 10.205]);
  assert.equal(automationAt(mode.gain, 10.202), 1, 'attach does not alter the audible mode envelope');
  context.currentTime = 10.202; audio.setMode('stereo');
  assert.deepEqual(mode.gain.events.at(-1), ['ramp', 0, 10.322], 'the requested 120ms mode fade remains independent');
  assert.ok(automationAt(mode.gain, 10.208) > .9);
  context.currentTime = 10.208;
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(nodes.length, 0, 'never splice while the user mode fade is still audible');
  assert.ok(source.connections.includes(oldLayout));
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  assert.match(audio.getSurroundDetail(), /選び直す/);
  assert.deepEqual(mode.gain.events.at(-1), ['ramp', 0, 10.322]);
  assert.equal(audio.getMode(), 'stereo');
  const modeEvents = mode.gain.events.length;
  await flushModule(); assert.equal(mode.gain.events.length, modeEvents, 'no automatic retry or fade rewriting');
});

test('running attach waits across wall wakeups until audio silence without retrying or changing user fades', async t => {
  const { audio, contexts } = setup(t);
  const wakes = attachWakeups(t);
  let release, loads = 0;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => { ++loads; return new Promise(resolve => { release = resolve; }); });
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const context = contexts[0], source = context.sources[0]; context.currentTime = 10.2;
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  const listeners = getEventListeners(context, 'statechange').length;
  const master = context.gains[0];
  const mode = context.gains.find(node => node.gain.events.at(-1)?.[0] === 'ramp' && node.gain.events.at(-1)?.[1] === 1);
  const modeEvents = [...mode.gain.events], masterEvents = [...master.gain.events];
  release(); await flushModule();
  await wakes.wake(); // Wall time 8ms; audio time has not moved.
  context.currentTime = 10.202;
  await wakes.wake(); // Wall time 16ms; the 5ms audio fade is still incomplete.
  assert.equal(nodes.length, 0); assert.ok(source.connections.includes(oldLayout));
  assert.equal(audio.getSurroundProcessing().phase, 'pending');
  context.currentTime = 10.206; await wakes.wake();
  assert.equal(nodes.length, 1); assert.equal(source.connections.includes(oldLayout), false);
  const gate = context.gains.find(node => node.gain.value === 1 && node.connections[0] === context.gains[0]);
  assert.deepEqual(gate.gain.events.at(-1), ['ramp', 1, 10.206 + .005]);
  assert.deepEqual(mode.gain.events, modeEvents); assert.deepEqual(master.gain.events, masterEvents);
  assert.equal(loads, 1, 'the original attempt completes without another module load or retry');
  assert.equal(wakes.pending.size, 0); assert.equal(getEventListeners(context, 'statechange').length, listeners);
  assert.equal(audio.getSurroundProcessing().phase, 'ready');
  assert.equal(audio.getMode(), 'surround'); assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
});

test('a stalled attach expires after bounded wakeups and only an explicit retry may replace legacy', async t => {
  const { audio, contexts } = setup(t), wakes = attachWakeups(t);
  let release, loads = 0;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => { ++loads; return new Promise(resolve => { release = resolve; }); });
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  const stream = new MockStream([new MockTrack('audio')]);
  audio.setStream(stream); await audio.start();
  const context = contexts[0], source = context.sources[0]; context.currentTime = 10.2;
  const sourceStream = source.stream;
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  const listeners = getEventListeners(context, 'statechange').length;
  release(); await flushModule();
  for (let wake = 0; wake < 16; wake++) await wakes.wake();
  assert.equal(nodes.length, 0); assert.ok(source.connections.includes(oldLayout));
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  assert.equal(wakes.pending.size, 0); assert.equal(getEventListeners(context, 'statechange').length, listeners);
  context.currentTime = 10.4; await flushModule();
  assert.equal(nodes.length, 0, 'clock recovery alone never restarts processing');
  audio.retrySurround(); await flushModule(); context.currentTime = 10.406; await wakes.wake();
  assert.equal(nodes.length, 1); assert.equal(loads, 1);
  assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
  assert.equal(context.sources[0], source); assert.equal(source.stream, sourceStream);
  assert.equal(sourceStream.getAudioTracks().length, 1);
  assert.equal(sourceStream.getAudioTracks()[0], stream.getAudioTracks()[0]);
  assert.equal(wakes.pending.size, 0);
});

test('mute during an audio-clock wait cancels the splice without rewriting the master reservation', async t => {
  const { audio, contexts } = setup(t), wakes = attachWakeups(t);
  let release;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const context = contexts[0], source = context.sources[0], master = context.gains[0];
  context.currentTime = 10.2;
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  const listeners = getEventListeners(context, 'statechange').length;
  release(); await flushModule(); await wakes.wake();
  context.currentTime = 10.202; audio.setEnabled(false);
  const reservation = [...master.gain.events];
  context.currentTime = 10.208; await wakes.wake();
  assert.equal(nodes.length, 0); assert.ok(source.connections.includes(oldLayout));
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  assert.deepEqual(master.gain.events, reservation);
  assert.ok(automationAt(master.gain, context.currentTime) > 0, 'the original 80ms fade is still audible');
  assert.equal(wakes.pending.size, 0); assert.equal(getEventListeners(context, 'statechange').length, listeners);
  context.currentTime = 10.4; await flushModule();
  assert.equal(nodes.length, 0, 'ending the user fade does not introduce an automatic retry');
});

test('suspended or interrupted audio during the attach wait retains legacy and does not wait indefinitely', async t => {
  for (const state of ['suspended', 'interrupted']) await t.test(state, async child => {
    const { audio, contexts } = setup(child);
    const wakes = attachWakeups(child);
    let release;
    const nodes = installSurroundWorklet(child, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
    audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
    audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
    const context = contexts[0], source = context.sources[0]; context.currentTime = 10.2;
    const oldLayout = source.connections.find(node => node.channelCount === 6);
    const listeners = getEventListeners(context, 'statechange').length;
    release(); await flushModule(); context.currentTime = 10.202; context.state = state;
    context.dispatchEvent(new Event('statechange')); await flushModule();
    assert.equal(wakes.pending.size, 0, 'state interruption clears its wait without another wall wakeup');
    assert.equal(getEventListeners(context, 'statechange').length, listeners);
    assert.equal(nodes.length, 0); assert.ok(source.connections.includes(oldLayout));
    assert.equal(audio.getSurroundProcessing().reason, 'transition');
    assert.equal(audio.getMode(), 'surround');
    context.state = 'running'; context.currentTime = 10.25;
    await flushModule(); assert.equal(nodes.length, 0, 'resuming the clock is not an automatic retry');
    await audio.start(); await flushModule(); context.currentTime = 10.27;
    await wakes.wake();
    assert.equal(nodes.length, 1, 'a later explicit start may prepare safely');
    assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
  });
});

test('stop during an audible attach fade prevents late processor attachment', async t => {
  const { audio } = setup(t);
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => Promise.resolve());
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start(); await flushModule();
  assert.equal(nodes.length, 0);
  audio.stop();
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(nodes.length, 0);
  assert.equal(audio.getSurroundProcessing(), null);
});

test('partial processor attachment failure releases its nodes and leaves the native branch intact', async t => {
  const { audio, contexts } = setup(t);
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => Promise.resolve());
  audio.setStream(new MockStream([new MockTrack('audio')]));
  await audio.start();
  contexts[0].rejectSurroundConnect = true;
  audio.setTheaterSpeakers(sixSpeakers()); await flushModule();
  assert.equal(nodes.length, 1);
  assert.ok(nodes[0].disconnected && nodes[0].port.closed);
  assert.equal(audio.getSurroundProcessing().phase, 'fallback');
  assert.equal(contexts[0].sources[0].connections.filter(node => node.channelCount === 6).length, 1);
});

test('a failed fallback rebuild releases partial nodes and restores headphone stereo without replacing media', async t => {
  const { audio, contexts } = setup(t);
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => Promise.resolve());
  audio.setTheaterSpeakers(sixSpeakers());
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start(); await flushModule();
  audio.setMode('surround');
  const context = contexts[0], previousGains = context.gains.length;
  context.createBiquadFilter = () => { throw new Error('fixture allocation failure'); };
  nodes[0].events.dispatchEvent(new Event('processorerror'));
  assert.equal(audio.getMode(), 'stereo');
  assert.equal(audio.supportsSurround(), false);
  assert.ok(context.gains.slice(previousGains).every(node => node.disconnected));
  assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
});

test('stopping a branch retires its pending attach timer immediately', async t => {
  const { audio, contexts } = setup(t);
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => Promise.resolve());
  const originalSet = globalThis.setTimeout, originalClear = globalThis.clearTimeout;
  const waits = new Set(), cleared = new Set();
  globalThis.setTimeout = (callback, ms, ...args) => {
    const timer = originalSet(callback, ms, ...args);
    if (ms === 8) waits.add(timer);
    return timer;
  };
  globalThis.clearTimeout = timer => { if (waits.has(timer)) cleared.add(timer); originalClear(timer); };
  t.after(() => { globalThis.setTimeout = originalSet; globalThis.clearTimeout = originalClear; });
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start(); await flushModule();
  assert.equal(waits.size, 1);
  audio.stop();
  assert.equal(cleared.size, 1, 'dispose cancels the scheduled attach wait rather than waiting for wall time');
  assert.equal(getEventListeners(contexts[0], 'statechange').length, 0, 'stop removes both owner and attach listeners');
  await flushModule(); assert.equal(nodes.length, 0);
});

test('pending module follows the new source generation without attaching the retired track', async t => {
  const { audio, contexts } = setup(t);
  let release, loads = 0;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => { ++loads; return new Promise(resolve => { release = resolve; }); });
  audio.setTheaterSpeakers(sixSpeakers());
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const first = contexts[0].sources[0];
  audio.setStream(new MockStream([new MockTrack('audio')]));
  release(); await flushModule();
  assert.equal(loads, 1); assert.equal(nodes.length, 1);
  assert.deepEqual(first.connections, []);
  assert.ok(contexts[0].sources[1].connections.includes(nodes[0]));
  assert.equal(contexts.length, 1);
});

test('a mode change before module resolution cannot bypass the still-audible 120ms envelope', async t => {
  const { audio, contexts } = setup(t);
  let release;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const context = contexts[0], source = context.sources[0];
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  const mode = context.gains.find(node => node.gain.events.at(-1)?.[0] === 'ramp' && node.gain.events.at(-1)?.[1] === 1);
  context.currentTime = 10.2; audio.setMode('stereo'); context.currentTime = 10.202;
  assert.ok(automationAt(mode.gain, context.currentTime) > .98, 'the retired surround branch is still audible');
  const automation = [...mode.gain.events];
  release(); await flushModule();
  assert.equal(nodes.length, 0, 'changed mode flags do not prove silence at preparation entry');
  assert.ok(source.connections.includes(oldLayout));
  assert.deepEqual(mode.gain.events, automation, 'cancellation preserves the requested mode envelope');
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  context.currentTime = 10.4;
  assert.equal(automationAt(mode.gain, context.currentTime), 0);
  await audio.start(); await flushModule();
  assert.equal(nodes.length, 1, 'an explicit start can attach immediately once the actual mode fade has ended');
  assert.equal(audio.getMode(), 'stereo'); assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
});

test('mute before module resolution waits for proven master silence instead of trusting the disabled flag', async t => {
  const { audio, contexts } = setup(t);
  let release;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => new Promise(resolve => { release = resolve; }));
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const context = contexts[0], source = context.sources[0], master = context.gains[0];
  const oldLayout = source.connections.find(node => node.channelCount === 6);
  context.currentTime = 10.2; audio.setEnabled(false); context.currentTime = 10.202;
  assert.ok(automationAt(master.gain, context.currentTime) > .5, 'master remains audible 2ms into its 80ms mute fade');
  const automation = [...master.gain.events];
  release(); await flushModule();
  assert.equal(nodes.length, 0, 'the disabled flag cannot permit an immediate audible splice');
  assert.ok(source.connections.includes(oldLayout));
  assert.deepEqual(master.gain.events, automation);
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  await flushModule(); assert.equal(nodes.length, 0, 'no polling or automatic retry is introduced');
  context.currentTime = 10.3;
  assert.equal(automationAt(master.gain, context.currentTime), 0);
  await audio.start(); await flushModule();
  assert.equal(nodes.length, 1, 'completed master mute permits a safe immediate explicit preparation');
  assert.deepEqual(master.gain.events, automation);
  assert.equal(audio.getMode(), 'surround'); assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
});

function revisionAllpass(signal, rate) {
  const k = Math.tan(Math.PI * 80 / rate), d = 1 + Math.SQRT2 * k + k * k;
  const a1 = 2 * (k * k - 1) / d, a2 = (1 - Math.SQRT2 * k + k * k) / d;
  const output = new Float64Array(signal.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < signal.length; ++i) {
    const x = signal[i], y = a2 * x + a1 * x1 + x2 - a1 * y1 - a2 * y2;
    output[i] = y; x2 = x1; x1 = x; y2 = y1; y1 = y;
  }
  return output;
}

function revisionSmoothInput(rate) {
  const input = [new Float32Array(rate * 8), new Float32Array(rate * 8)];
  for (let i = 0; i < input[0].length; ++i) {
    const time = i / rate, high = .7 * Math.sin(2 * Math.PI * 733 * time), low = .3 * Math.sin(2 * Math.PI * 47 * time);
    const direct = high + low, quadrature = .7 * Math.cos(2 * Math.PI * 733 * time) + low;
    const stage = Math.min(3, Math.floor(time / 2));
    const from = stage === 1 ? direct : stage === 2 ? quadrature : stage === 3 ? 0 : direct;
    const target = stage === 1 ? quadrature : stage === 2 ? 0 : direct;
    const progress = Math.min(1, (time - stage * 2) / .1);
    const mix = stage ? .5 - .5 * Math.cos(Math.PI * progress) : 1;
    input[0][i] = direct; input[1][i] = from + (target - from) * mix;
  }
  const scale = 10 ** (-12 / 20) / peak(input);
  input.forEach(channel => channel.forEach((value, i) => { channel[i] = value * scale; }));
  return input;
}

test('revision02 same-count smooth steering keeps fixed bass, Float32 fold, bounded gain changes and normal headroom', async t => {
  const rows = [];
  for (const rate of [44_100, 48_000, 96_000]) {
    const input = revisionSmoothInput(rate), frames = input[0].length;
    const mid = input[0].map((value, i) => (value + input[1][i]) * .5);
    const rawBass = renderKernel(rate, [mid]).output[3];
    const expectedL = revisionAllpass(input[0], rate), expectedR = revisionAllpass(input[1], rate);
    // A settled low-level impulse gives a linear impulse-L1 bound for the C feed's first differences.
    const impulse = new Float32Array(rate), impulseAt = Math.ceil(.02 * rate); impulse[impulseAt] = .1;
    const impulseHigh = renderKernel(rate, [impulse]).output[2];
    const highL1 = impulseHigh.subarray(impulseAt).reduce((sum, value) => sum + Math.abs(value) / .1, 0);
    const kernel = new SurroundKernel(rate), output = kernelOutput(frames);
    const sampleInput = [new Float32Array(1), new Float32Array(1)], sampleOutput = kernelOutput(1);
    let maxRise = 0, maxFall = 0, minGain = 1, maxGain = 0, lastGain = 0, lastC0 = 0, lastCenter = 0;
    let maxC0Step = 0, maxCenterStep = 0, maxBassError = 0, maxFoldError = 0, lastMid = 0;
    let maxBassStep = 0, maxMidStep = 0, previousBass = 0;
    const windows = Array.from({ length: 4 }, (_, stage) => ({ stage, frames: 0, gainSum: 0, limited: 0, bassEnergy: 0, rawBassEnergy: 0 }));
    for (let i = 0; i < frames; ++i) {
      sampleInput[0][0] = input[0][i]; sampleInput[1][0] = input[1][i];
      const limitedBefore = kernel.limitedFrames;
      kernel.process(sampleInput, sampleOutput);
      for (let channel = 0; channel < 6; ++channel) output[channel][i] = sampleOutput[channel][0];
      const gain = kernel.centerGain;
      assert.ok(Number.isFinite(gain) && gain >= 0 && gain <= 1);
      maxRise = Math.max(maxRise, gain - lastGain); maxFall = Math.max(maxFall, lastGain - gain);
      minGain = Math.min(minGain, gain); maxGain = Math.max(maxGain, gain); lastGain = gain;
      const currentMid = (input[0][i] + input[1][i]) * .5, c0 = .1 * gain * currentMid;
      maxC0Step = Math.max(maxC0Step, Math.abs(c0 - lastC0)); lastC0 = c0;
      maxCenterStep = Math.max(maxCenterStep, Math.abs(output[2][i] - lastCenter)); lastCenter = output[2][i];
      maxMidStep = Math.max(maxMidStep, Math.abs(currentMid - lastMid)); lastMid = currentMid;
      maxBassStep = Math.max(maxBassStep, Math.abs(output[3][i] - previousBass)); previousBass = output[3][i];
      if (i >= kernel.rampFrames) {
        maxBassError = Math.max(maxBassError, Math.abs(output[3][i] - .25 * rawBass[i]));
        const foldL = output[0][i] + output[2][i] * Math.SQRT1_2 + output[3][i];
        const foldR = output[1][i] + output[2][i] * Math.SQRT1_2 + output[3][i];
        maxFoldError = Math.max(maxFoldError, Math.abs(foldL - expectedL[i]), Math.abs(foldR - expectedR[i]));
      }
      const stage = Math.min(3, Math.floor(i / (2 * rate)));
      if (i % (2 * rate) >= rate) {
        const window = windows[stage]; ++window.frames; window.gainSum += gain;
        window.limited += kernel.limitedFrames - limitedBefore;
        window.bassEnergy += output[3][i] ** 2; window.rawBassEnergy += rawBass[i] ** 2;
      }
    }
    assert.equal(kernel.format, 2, 'this is a continuous same-count probe, not a format reset');
    assert.ok(maxRise <= 1 - kernel.slowAlpha + 1e-12);
    assert.ok(maxFall <= Math.max(1 - kernel.releaseAlpha, 1 / kernel.rampFrames) + 1e-12);
    assert.ok(maxC0Step > 0 && maxCenterStep <= highL1 * maxC0Step + 1e-7,
      'the C-feed difference is bounded by the stable linear HP response to its smooth input');
    assert.ok(maxBassError <= 1e-7, 'D stays .25B(M) throughout g changes, including transitions');
    assert.ok(maxFoldError <= 1e-6, 'Float32 fold follows the independent allpass reference sample by sample');
    assert.ok(output.every(channel => channel.every(Number.isFinite)));
    assert.ok(peak(output) <= .891251);
    for (const window of windows) {
      assert.equal(window.frames, rate, 'one-second steady windows follow one second of settling');
      assert.ok(window.limited / window.frames < .001);
      assert.ok(Math.abs(Math.sqrt(window.bassEnergy / window.rawBassEnergy) - .25) <= 1e-6);
      const meanGain = window.gainSum / window.frames;
      assert.ok(window.stage === 0 || window.stage === 3 ? meanGain > .99 : meanGain < .01);
    }
    rows.push({ rate, frames, sourcePeak: peak(input), source: '733Hz plus47Hz; dual/quadrature/hardpan/dual; four2s plateaus;100ms raised-cosine; no random seed',
      observation: 'same production kernel in Node main thread, not live AudioWorklet g', minGain, maxGain, maxRise, maxFall,
      maxC0Step, maxCenterStep, highL1, maxMidStep, maxBassStep, maxBassError, maxFoldError, peak: peak(output),
      limitedFrames: kernel.limitedFrames, guardFrames: kernel.guardFrames, processedFrames: kernel.processedFrames, windows });
  }
  t.diagnostic('revision02 smooth same-count probe: fixed quarter-bass, Float32 electrical fold, gain continuity and steady headroom passed at3rates; room pumping and human listening remain separate');
  if (process.env.MONITOR_SURROUND_REVISION_EVIDENCE) {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(process.env.MONITOR_SURROUND_REVISION_EVIDENCE, JSON.stringify({ candidate: 'kappa=.1;r=.25', rows }, null, 2) + '\n');
  }
});

test('explicit audio-on uses the UI await-start/enable ordering with a fulfilled module cache', async t => {
  const { audio, contexts } = setup(t);
  let release, loads = 0;
  const nodes = installSurroundWorklet(t, AudioContext.prototype, () => {
    ++loads; return new Promise(resolve => { release = resolve; });
  });
  audio.setTheaterSpeakers(sixSpeakers()); audio.setMode('surround');
  audio.setStream(new MockStream([new MockTrack('audio')])); await audio.start();
  const context = contexts[0], source = context.sources[0], master = context.gains[0];
  context.currentTime = 10.2; audio.setEnabled(false); context.currentTime = 10.202;
  release(); await flushModule();
  assert.equal(audio.getSurroundProcessing().reason, 'transition');
  assert.equal(nodes.length, 0);
  context.currentTime = 10.3;
  assert.equal(automationAt(master.gain, context.currentTime), 0);
  // Match MonitorView.toggleAudio: start in the trusted action, then enable after await.
  const start = audio.start();
  await start;
  audio.setEnabled(true);
  await flushModule();
  assert.equal(nodes.length, 1, 'the first explicit audio-on must attach before the UI starts its master fade');
  assert.equal(audio.getSurroundProcessing().phase, 'ready');
  assert.equal(loads, 1, 'the fulfilled same-context module is reused');
  assert.equal(audio.getMode(), 'surround');
  assert.equal(contexts.length, 1); assert.equal(context.sources.length, 1);
  assert.ok(source.connections.includes(nodes[0]));
  assert.deepEqual(master.gain.events.at(-1), ['ramp', .5625, 10.38]);
});
