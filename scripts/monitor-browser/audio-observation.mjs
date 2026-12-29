export function observeAudio() {
  const NativeContext = window.AudioContext;
  const connect = AudioNode.prototype.connect;
  const disconnect = AudioNode.prototype.disconnect;
  const contexts = [];
  let transitionCapture = null;
  function edges(node) { return node?.context.probe.edges.get(node) ?? []; }
  function reachable(root, stop) {
    const visited = new Set();
    const queue = root ? [root] : [];
    while (queue.length) {
      const node = queue.shift();
      if (visited.has(node) || node === stop) continue;
      visited.add(node);
      queue.push(...edges(node).map(edge => edge.node));
    }
    return [...visited];
  }
  function inspect(entry) {
    const source = entry.sources.at(-1);
    const outgoing = edges(source).map(edge => edge.node);
    const stereo = outgoing.find(node => node instanceof GainNode && node.channelCount === 2
      && node.channelCountMode === 'explicit' && !(edges(node)[0]?.node instanceof ChannelSplitterNode));
    const master = edges(stereo)[0]?.node;
    const single = outgoing.filter(node => node instanceof PannerNode || node instanceof GainNode
      && node.channelCountMode === 'explicit' && (node.channelCount === 1 || node.channelCount === 2
        && edges(node)[0]?.node instanceof ChannelSplitterNode))
      .map(node => ({ node, panners: reachable(node, master).filter(value => value instanceof PannerNode).length }))
      .filter(candidate => candidate.panners > 0).sort((a, b) => a.panners - b.panners)[0]?.node;
    const surround = outgoing.find(node => (node instanceof AudioWorkletNode
      || node instanceof GainNode && node.channelCount === 6 && node.channelInterpretation === 'speakers')
      && edges(node)[0]?.node instanceof ChannelSplitterNode);
    const singleNodes = reachable(single, master);
    const surroundNodes = reachable(surround, master);
    const modeLevel = nodes => nodes.find(node => node instanceof GainNode && edges(node).some(edge => edge.node === master));
    const surroundAttach = modeLevel(surroundNodes);
    const surroundMode = surroundNodes.find(node => node instanceof GainNode && node !== surroundAttach
      && edges(node).some(edge => edge.node === surroundAttach)) ?? surroundAttach;
    const splitter = edges(surround)[0]?.node;
    const channels = Array.from({ length: 6 }, (_, channel) => {
      const input = edges(splitter).find(edge => edge.output === channel)?.node;
      return reachable(input, master).filter(node => node instanceof PannerNode);
    });
    return { stereo, master, spatial: modeLevel(singleNodes), surround: surroundMode, surroundAttach,
      singlePanners: singleNodes.filter(node => node instanceof PannerNode), channels,
      active: reachable(source) };
  }
  function contributionRoutes(entry, routing) {
    // A provider keeps fixed path slots, including silent and retired panners.
    // Preserve their enumeration separately; position checks use connected dry
    // routes whose own gain and branch mode gain can currently contribute.
    const incoming = new Map();
    let truncated = entry.edges.size > 4096;
    for (const [node, links] of [...entry.edges].slice(0, 4096)) {
      if (links.length > 128) truncated = true;
      for (const edge of links.slice(0, 128)) {
        const inputs = incoming.get(edge.node) ?? [];
        inputs.push(node);
        incoming.set(edge.node, inputs);
      }
    }
    const describe = (panners, level) => {
      if (panners.length > 128) truncated = true;
      return panners.slice(0, 128).map(panner => {
        const inputs = incoming.get(panner) ?? [];
        const dryGain = Math.max(0, ...inputs.map(node => node instanceof GainNode ? Math.abs(node.gain.value) : 1));
        const modeGain = Math.abs(level?.gain.value ?? 0);
        return { pose: pannerPose(panner), dryGain, modeGain,
          contributing: inputs.length > 0 && dryGain > 1e-6 && modeGain > 1e-6 };
      });
    };
    const single = describe(routing.singlePanners, routing.spatial);
    const channels = routing.channels.map(panners => describe(panners, routing.surround));
    return { single, channels, truncated };
  }
  const pannerPose = ({ positionX, positionY, positionZ, panningModel }) =>
    [positionX.value, positionY.value, positionZ.value, panningModel];
  window.monitorSound = {
    outputReferences() {
      return contexts.filter(entry => entry.hasStream).flatMap(entry => [...entry.edges]
        .filter(([, edges]) => edges.some(edge => edge.node === entry.context.destination))
        .map(([node]) => ({ context: entry.context, node })));
    },
    sourceReferences() {
      return contexts.filter(entry => entry.hasStream).map(entry => ({ context: entry.context,
        source: entry.sources.at(-1), stream: entry.sources.at(-1)?.mediaStream }));
    },
    listener() {
      const listener = contexts.find(({ context, hasStream }) => !hasStream && context.state === 'running')?.context.listener;
      return listener && [listener.positionX.value, listener.positionY.value, listener.positionZ.value,
        listener.forwardX.value, listener.forwardY.value, listener.forwardZ.value];
    },
    placement() {
      const entry = contexts.find(({ hasStream }) => hasStream);
      if (!entry) return null;
      const listener = entry.context.listener;
      const [source] = inspect(entry).singlePanners;
      if (!source) return null;
      return {
        eye: [listener.positionX.value, listener.positionY.value, listener.positionZ.value],
        source: [source.positionX.value, source.positionY.value, source.positionZ.value],
      };
    },
    surroundReferences() {
      return contexts.filter(entry => entry.hasStream).map(entry => {
        const routing = inspect(entry);
        const node = edges(entry.sources.at(-1)).map(edge => edge.node).find(value =>
          (value instanceof AudioWorkletNode || value instanceof GainNode && value.channelCount === 6)
          && edges(value)[0]?.node instanceof ChannelSplitterNode);
        return { context: entry.context, node, splitter: edges(node)[0]?.node,
          formats: entry.workletFormats.get(node) ?? [], master: routing.master, mode: routing.surround, attach: routing.surroundAttach };
      });
    },
    beginSurroundTransition() {
      const entry = contexts.find(value => value.hasStream), routing = inspect(entry);
      const split = entry.context.createChannelSplitter(2); routing.master.connect(split);
      const analysers = [0, 1].map(channel => {
        const analyser = entry.context.createAnalyser(); analyser.fftSize = 32768;
        split.connect(analyser, channel); return analyser;
      });
      const source = entry.sources.at(-1), sourceSplit = entry.context.createChannelSplitter(2); source.connect(sourceSplit);
      const sourceAnalysers = [0, 1].map(channel => {
        const analyser = entry.context.createAnalyser(); analyser.fftSize = 32768;
        sourceSplit.connect(analyser, channel); return analyser;
      });
      transitionCapture = { context: entry.context, target: routing.surroundAttach.gain, automation: [], controlsAutomation: [],
        controlTargets: new Map([[routing.surround.gain, 'mode'], [routing.master.gain, 'master']]), split, analysers,
        source, sourceSplit, sourceAnalysers, master: routing.master, started: entry.context.currentTime };
      return transitionCapture.started;
    },
    surroundControlAutomation() { return transitionCapture.controlsAutomation.map(row => ({ ...row, args: [...row.args] })); },
    markSurroundTransitionRelease() {
      const capture = transitionCapture;
      const read = analyser => { const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data); return Array.from(data); };
      capture.baseline = { ears: capture.analysers.map(read), source: capture.sourceAnalysers.map(read) };
      capture.releaseTime = capture.context.currentTime;
      return capture.releaseTime;
    },
    finishSurroundTransition() {
      const capture = transitionCapture;
      const read = analyser => { const data = new Float32Array(analyser.fftSize); analyser.getFloatTimeDomainData(data); return Array.from(data); };
      const result = { started: capture.started, releaseTime: capture.releaseTime, finished: capture.context.currentTime,
        sampleRate: capture.context.sampleRate, automation: capture.automation, controlsAutomation: capture.controlsAutomation, baseline: capture.baseline,
        pcm: { ears: capture.analysers.map(read), source: capture.sourceAnalysers.map(read) },
        scope: 'Actual scheduled mode-level ramps and bounded native PCM ring window; no render-thread CPU or physical dropout measurement' };
      capture.master.disconnect(capture.split); capture.split.disconnect(); capture.analysers.forEach(node => node.disconnect());
      capture.source.disconnect(capture.sourceSplit); capture.sourceSplit.disconnect(); capture.sourceAnalysers.forEach(node => node.disconnect());
      transitionCapture = null; return result;
    },
    holdSurroundModule: false,
    rejectSurroundModule: false,
    pinSurroundModuleRejection: false,
    surroundModuleRejections: 0,
    monitorResume: 'native',
    heldResumeInUserGesture: false,
    rejectedResumeInUserGesture: false,
    read() {
      return contexts.map(entry => {
        const { context, analyser, hasStream } = entry;
        const routing = inspect(entry);
        const routes = contributionRoutes(entry, routing);
        const data = new Float32Array(analyser.fftSize);
        analyser.getFloatTimeDomainData(data);
        return {
          hasStream,
          streamSources: context.probe.streamSources,
          state: context.state,
          time: context.currentTime,
          peak: Math.max(...data.map(Math.abs)),
          rms: Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length),
          stereo: routing.stereo?.gain.value,
          spatial: routing.spatial?.gain.value ?? 0,
          surround: routing.surround?.gain.value ?? 0,
          master: routing.master?.gain.value,
          panners: [...routing.singlePanners, ...routing.channels.flat()].map(pannerPose),
          surroundChannels: routing.channels.map(nodes => nodes.map(pannerPose)),
          spatialRoutes: routes.single,
          surroundRouteChannels: routes.channels,
          routesTruncated: routes.truncated,
          nodeCount: routing.active.length,
          trackedNodeCount: entry.edges.size,
          convolvers: routing.active.filter(node => node instanceof ConvolverNode).length,
          filters: routing.active.filter(node => node instanceof BiquadFilterNode)
            .map(node => ({ type: node.type, hz: node.frequency.value, q: node.Q.value })),
          delays: routing.active.filter(node => node instanceof DelayNode).map(node => node.delayTime.value),
        };
      });
    },
  };
  window.AudioContext = class extends NativeContext {
    constructor(...args) {
      super(...args);
      this.probe = {
        context: this, analyser: this.createAnalyser(), edges: new Map(), sources: [], hasStream: false, streamSources: 0,
        workletFormats: new Map(),
      };
      contexts.push(this.probe);
      if (this.audioWorklet) {
        const addModule = this.audioWorklet.addModule.bind(this.audioWorklet);
        this.audioWorklet.addModule = (module, ...options) => {
          if (!window.monitorSound.rejectSurroundModule && !window.monitorSound.holdSurroundModule) return addModule(module, ...options);
          return fetch(module).then(response => response.text()).then(text => {
            if (!text.includes("registerProcessor('monitor-surround'")) return addModule(module, ...options);
            if (window.monitorSound.rejectSurroundModule) {
              window.monitorSound.surroundModuleRejections++;
              if (!window.monitorSound.pinSurroundModuleRejection) window.monitorSound.rejectSurroundModule = false;
              throw new Error('Test-requested surround module rejection');
            }
            return addModule(module, ...options).then(() => new Promise(resolve => {
              window.monitorSound.releaseSurroundModule = () => { window.monitorSound.holdSurroundModule = false; resolve(); };
            }));
          });
        };
      }
    }
    get state() {
      if (this.probe?.hasStream && window.monitorSound.monitorResume !== 'native') return 'suspended';
      return super.state;
    }
    resume() {
      const mode = this.probe?.hasStream ? window.monitorSound.monitorResume : 'native';
      if (mode === 'reject') {
        window.monitorSound.rejectedResumeInUserGesture = navigator.userActivation.isActive;
        return Promise.reject(new DOMException('', 'NotAllowedError'));
      }
      if (mode === 'hold') {
        window.monitorSound.heldResumeInUserGesture = navigator.userActivation.isActive;
        return new Promise((resolve, reject) => {
          window.monitorSound.releaseMonitorResume = () => {
            window.monitorSound.monitorResume = 'native';
            return super.resume().then(resolve, reject);
          };
        });
      }
      return super.resume();
    }
    createMediaStreamSource(stream) {
      this.probe.hasStream = stream.getAudioTracks().length > 0;
      this.probe.streamSources++;
      const source = super.createMediaStreamSource(stream);
      this.probe.sources.push(source);
      return source;
    }
  };
  AudioNode.prototype.connect = function (destination, ...args) {
    if (destination === this.context.destination) connect.call(this, this.context.probe.analyser);
    const result = connect.call(this, destination, ...args);
    if (destination instanceof AudioNode && this.context.probe) {
      if (destination instanceof AudioWorkletNode && !this.context.probe.workletFormats.has(destination)) {
        const formats = [];
        this.context.probe.workletFormats.set(destination, formats);
        destination.port.addEventListener('message', ({ data }) => {
          if (data?.type === 'format' && Number.isInteger(data.channels) && formats.length < 64) formats.push(data.channels);
        });
        destination.port.start();
      }
      const map = this.context.probe.edges;
      const connections = map.get(this) ?? [];
      const output = args[0] ?? 0;
      const input = args[1] ?? 0;
      if (!connections.some(edge => edge.node === destination && edge.output === output && edge.input === input)) {
        connections.push({ node: destination, output, input });
        map.set(this, connections);
      }
    }
    return result;
  };
  AudioNode.prototype.disconnect = function (...args) {
    const result = disconnect.call(this, ...args);
    const map = this.context.probe?.edges;
    if (!map) return result;
    const [destination, output, input] = args;
    const remaining = (map.get(this) ?? []).filter(edge => {
      if (!args.length) return false;
      if (typeof destination === 'number') return edge.output !== destination;
      return edge.node !== destination || output !== undefined && edge.output !== output
        || input !== undefined && edge.input !== input;
    });
    if (remaining.length) map.set(this, remaining);
    else map.delete(this);
    return result;
  };
  for (const method of ['setValueAtTime', 'linearRampToValueAtTime', 'cancelScheduledValues']) {
    const original = AudioParam.prototype[method];
    AudioParam.prototype[method] = function (...args) {
      const result = original.apply(this, args);
      if (transitionCapture?.target === this && transitionCapture.automation.length < 64) {
        transitionCapture.automation.push({ method, args: [...args], observed: transitionCapture.context.currentTime });
      }
      const target = transitionCapture?.controlTargets.get(this);
      if (target && transitionCapture.controlsAutomation.length < 128) {
        transitionCapture.controlsAutomation.push({ target, method, args: [...args], observed: transitionCapture.context.currentTime });
      }
      return result;
    };
  }
}
