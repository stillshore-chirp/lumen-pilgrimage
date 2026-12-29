// Playwright serializes this function. All probe state belongs to the test page.
export function installBrowserProbes({ blockAudioUntilGesture = false, measureFootsteps = false } = {}) {
  const records = new WeakMap();
  const probe = {
    context: null, analyser: null, pannerTargets: new WeakMap(), pad: null,
    decoded: 0, contexts: 0, resumeGestures: [], sourceStarts: 0, audioFetches: 0, ledger: [],
  };
  window.coastProbe = probe;
  const current = () => records.get(probe.context);
  Object.defineProperties(probe, {
    panners: { get: () => current()?.panners ?? [] },
    delays: { get: () => current()?.delays ?? [] },
    graphNodes: { get: () => current()?.nodes.size ?? 0 },
    graphConnections: { get: () => current()?.connections ?? 0 },
  });
  const register = (context, node) => {
    records.get(context)?.nodes.add(node);
    return node;
  };
  probe.snapshot = () => probe.ledger.map(record => ({
    id: record.id, state: record.context.state, nodes: record.nodes.size,
    edges: [...record.edges.values()].reduce((count, edges) => count + edges.length, 0),
    destinationEdges: [...record.edges.values()].reduce((count, edges) => count
      + edges.filter(edge => edge.destination === record.context.destination).length, 0),
    connections: record.connections, sourceStarts: record.sourceStarts,
    activeSources: [...record.sources.values()].filter(source => source.started && !source.stopped && !source.ended
      && record.context.state !== 'closed').length,
    sourceContextsClosed: [...record.sources.keys()].every(source => source.context.state === 'closed'),
    startsAtClose: record.startsAtClose, startsAfterClose: record.startsAfterClose,
    sources: record.sources.size, sourcesAtClose: record.sourcesAtClose, sourcesAfterClose: record.sourcesAfterClose,
    closeCalls: record.closeCalls, resumeCalls: record.resumeGestures.length,
    decoded: record.decoded, audioFetches: record.audioFetches,
  }));
  probe.peak = () => {
    const signal = new Float32Array(probe.analyser.fftSize);
    probe.analyser.getFloatTimeDomainData(signal);
    return Math.max(...signal.map(Math.abs));
  };
  const fetch = window.fetch;
  window.fetch = function (input, ...args) {
    const address = input instanceof Request ? input.url : String(input);
    const pathname = new URL(address, location.href).pathname;
    if (pathname.startsWith('/sound/') || /^\/(?:coast|residence|cinema|atrium|lake)-audio\//.test(pathname)
      || /^\/coast-overlook\/.*\.(?:ogg|wav)$/.test(pathname)) {
      probe.audioFetches++;
      if (current()) current().audioFetches++;
    }
    return fetch.call(this, input, ...args);
  };
  const nativeSourceStart = AudioBufferSourceNode.prototype.start;
  const nativeSourceStop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (...args) {
    probe.sourceStarts++;
    const record = records.get(this.context);
    if (record) {
      record.sourceStarts++;
      if (record.startsAtClose !== null || this.context.state === 'closed') record.startsAfterClose++;
    }
    const result = nativeSourceStart.apply(this, args);
    const source = record?.sources.get(this);
    if (source) source.started = true;
    return result;
  };
  AudioBufferSourceNode.prototype.stop = function (...args) {
    const result = nativeSourceStop.apply(this, args);
    const source = records.get(this.context)?.sources.get(this);
    if (source) source.stopped = true;
    return result;
  };
  const soundFiles = new WeakMap();
  if (measureFootsteps) {
    const responseBytes = Response.prototype.arrayBuffer;
    Response.prototype.arrayBuffer = async function () {
      const bytes = await responseBytes.call(this);
      if (this.url) soundFiles.set(bytes, new URL(this.url).pathname);
      return bytes;
    };
    const copy = AudioBuffer.prototype.copyToChannel;
    AudioBuffer.prototype.copyToChannel = function (data, ...args) {
      if (soundFiles.has(data.buffer)) soundFiles.set(this, soundFiles.get(data.buffer));
      return copy.call(this, data, ...args);
    };
    const start = AudioBufferSourceNode.prototype.start;
    let windowSample;
    let timer;
    probe.beginFootstepWindow = () => {
      windowSample = { peak: 0, steps: [] };
      timer = setInterval(() => { windowSample.peak = Math.max(windowSample.peak, probe.peak()); }, 12);
    };
    probe.endFootstepWindow = () => {
      clearInterval(timer);
      const result = windowSample;
      windowSample = undefined;
      return result;
    };
    AudioBufferSourceNode.prototype.start = function (...args) {
      // Trace the material through decode and splitting, independent of device sample rate.
      const buffer = this.buffer;
      const material = soundFiles.get(buffer)?.split('/').at(-1);
      if (windowSample && !this.loop && buffer?.numberOfChannels === 1
        && ['sand.flac', 'gravel.flac', 'leaves.flac', 'wade.flac', 'stone.flac',
          'cedar.flac', 'tile.flac', 'carpet.flac', 'mat.flac'].includes(material)) {
        const data = buffer.getChannelData(0);
        let energy = 0, slope = 0;
        for (let i = 1201; i < data.length; ++i) {
          energy += data[i] ** 2;
          slope += (data[i] - data[i - 1]) ** 2;
        }
        windowSample.steps.push({
          material, time: this.context.currentTime, rate: this.playbackRate.value, duration: buffer.duration,
          texture: Math.sqrt(slope / energy),
        });
      }
      return start.apply(this, args);
    };
  }
  let trustedGesture = false;
  if (blockAudioUntilGesture) {
    const recordGesture = event => { trustedGesture ||= event.isTrusted; };
    window.addEventListener('click', recordGesture, true);
    window.addEventListener('keydown', recordGesture, true);
    probe.blockResumeAgain = async () => {
      trustedGesture = false;
      probe.context.testSuspended = true;
      await probe.context.suspend();
    };
  }
  const NativeAudioContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  window.AudioContext = class extends NativeAudioContext {
    constructor(...args) {
      super(...args);
      const record = { id: ++probe.contexts, context: this, nodes: new Set(), edges: new Map(), sources: new Map(),
        panners: [], delays: [], connections: 0, sourceStarts: 0, startsAtClose: null, startsAfterClose: 0,
        sourcesAtClose: null, sourcesAfterClose: 0, closeCalls: 0, resumeGestures: [], decoded: 0, audioFetches: 0 };
      records.set(this, record);
      probe.ledger.push(record);
      probe.context = this;
      probe.analyser = super.createAnalyser();
      probe.analyser.fftSize = 1024;
      record.analyser = probe.analyser;
      this.testSuspended = blockAudioUntilGesture;
      if (this.testSuspended) void this.suspend();
    }
    get state() {
      const state = super.state;
      return this.testSuspended && state !== 'closed' ? 'suspended' : state;
    }
    close() {
      const record = records.get(this);
      record.closeCalls++;
      record.startsAtClose ??= record.sourceStarts;
      record.sourcesAtClose ??= record.sources.size;
      return super.close();
    }
    async resume() {
      const gesture = blockAudioUntilGesture ? trustedGesture : navigator.userActivation.isActive;
      probe.resumeGestures.push(gesture);
      records.get(this).resumeGestures.push(gesture);
      if (this.testSuspended && !gesture) {
        await new Promise(resolve => { this.releaseResume = resolve; });
        return;
      }
      await super.resume();
      this.testSuspended = false;
      this.releaseResume?.();
    }
    createGain() { return register(this, super.createGain()); }
    createBiquadFilter() { return register(this, super.createBiquadFilter()); }
    createConvolver() { return register(this, super.createConvolver()); }
    createDynamicsCompressor() { return register(this, super.createDynamicsCompressor()); }
    createAnalyser() { return register(this, super.createAnalyser()); }
    createBufferSource() {
      const source = register(this, super.createBufferSource());
      const state = { started: false, stopped: false, ended: false };
      const record = records.get(this);
      if (record.startsAtClose !== null || this.state === 'closed') record.sourcesAfterClose++;
      record.sources.set(source, state);
      source.addEventListener('ended', () => { state.ended = true; });
      return source;
    }
    createPanner() {
      const panner = register(this, super.createPanner());
      records.get(this).panners.push(panner);
      return panner;
    }
    createDelay(...args) {
      const delay = register(this, super.createDelay(...args));
      records.get(this).delays.push(delay);
      return delay;
    }
    async decodeAudioData(buffer, success, failure) {
      const decoded = await super.decodeAudioData(buffer, success, failure);
      if (measureFootsteps && soundFiles.has(buffer)) soundFiles.set(decoded.getChannelData(0).buffer, soundFiles.get(buffer));
      probe.decoded++;
      records.get(this).decoded++;
      return decoded;
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    const result = connect.call(this, destination, ...args);
    const record = records.get(this.context);
    if (record) {
      record.connections++;
      const edges = record.edges.get(this) ?? [];
      const output = args[0] ?? 0, input = args[1] ?? 0;
      if (!edges.some(edge => edge.destination === destination && edge.output === output && edge.input === input)) {
        edges.push({ destination, output, input });
        record.edges.set(this, edges);
      }
      if (destination === this.context.destination) connect.call(this, record.analyser);
    }
    if (this instanceof PannerNode) probe.pannerTargets.set(this, destination);
    return result;
  };
  AudioNode.prototype.disconnect = function (...args) {
    const result = disconnect.apply(this, args);
    const edges = records.get(this.context)?.edges;
    if (!edges) return result;
    const [destination, output, input] = args;
    const remaining = (edges.get(this) ?? []).filter(edge => {
      if (!args.length) return false;
      if (typeof destination === 'number') return edge.output !== destination;
      return edge.destination !== destination || output !== undefined && edge.output !== output
        || input !== undefined && edge.input !== input;
    });
    if (remaining.length) edges.set(this, remaining); else edges.delete(this);
    return result;
  };
  Object.defineProperty(navigator, 'getGamepads', {
    value: () => [probe.pad, null, null, null],
  });
}
