import { browser, screenshotDirectory } from './support.mjs';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { createServer } from 'vite';

// Direct native DSP evidence complements the built application's RTC/UI cases below.
// The source-server pattern is shared with cinema-audio.test.mjs; it does not expose App state.
test('native residence upmix preserves discrete six channels and measured stereo bass folds', { timeout: 180_000 }, async () => {
  const sourceServer = await createServer({ configFile: false, logLevel: 'error',
    optimizeDeps: { include: ['three'], noDiscovery: true }, server: { host: '127.0.0.1', port: 0, watch: null } });
  let page;
  let result;
  try {
    await sourceServer.listen();
    page = await browser.newPage();
    await page.goto(`http://127.0.0.1:${sourceServer.httpServer.address().port}/@vite/client`);
    // Fixed same-scene linear prediction c4095396; diagnostic tolerances are not listening evidence.
    // tone row: frequencyHz, predicted summed/left/right dB, preserved first-run summed dB.
    const tonePredictions = [
      { pose: [19.99,1.65,-3.06,0], tones: [
        [31,-1.1287859191374852,-1.1421113198121777,-1.1136594275034435,-5.760378316703024],
        [47,-1.0377076207349218,-1.0583484494200914,-1.0154423944273885,-5.1592205361005625],
        [73,-0.7407957195016214,-0.7859226205280888,-0.7025585335169627,-3.4539246261504757],
        [101,-0.4803503683650435,-0.5007520921718583,-0.4577413232066586,-2.1882932055620476],
        [503,-1.3760263171601694,-1.3734542364205315,-1.3786988427395905,-11.43566101033745],
        [733,-0.8949862754675675,-0.8598209571563752,-0.9431724819664176,-4.626205838598012],
        [1091,1.0282067379964013,1.602352924043691,0.8103969431098004,4.498425081354695],
        [1601,-0.5557946648816077,0.17210292260233595,-2.471018409936869,1.4428347527465295],
        [2347,-0.31102097822079505,-0.6065726795445635,1.1266884342560708,-0.5652396699277081],
        [3169,-0.5283723120910959,-0.4450987522280979,-0.5689804816274642,-2.8103574533713775],
      ] },
      { pose: [18.8,1.65,-3.06,0], tones: [
        [31,-1.190108665528964,-1.200217302649712,-1.1803804316628752,-6.016179571869841],
        [47,-1.051283077741609,-1.0852423540954463,-1.02194951191244,-4.9171802329404874],
        [73,-0.6203756134350816,-0.7826341789405832,-0.5131087663267528,-2.5272599576335164],
        [101,-0.07655555001120767,-0.2369741682864459,0.053563656099608885,0.03578728625926511],
        [503,-1.2262751265765603,-1.093034168542471,-1.8298284236755522,-7.919457245376224],
        [733,-0.08025097247522245,-0.23920481396913604,0.5003966437431996,-0.08504540940709981],
        [1091,0.21990168674763835,-0.1736134576445127,0.38531607474360674,1.5135442547626363],
        [1601,-0.7308864823943018,-0.8421685893149745,-0.29434707758227785,-1.2589571804265072],
        [2347,-0.33594093005723824,-0.5162215068629118,-0.2642763795149704,-1.4240024733317123],
        [3169,-0.6106413741572028,-0.8820310661919932,-0.5084558820675216,-3.035614008731449],
      ] },
      { pose: [21.1,1.65,-2,1.5707963267948966], tones: [
        [31,-0.9542631021817362,-0.7668017747819361,-1.0952695399480192,-4.426796921713356],
        [47,-0.8371392786329173,-0.6163409806165129,-0.9856192717976431,-3.6508995371141193],
        [73,-0.5358892875763236,-0.4311157452075382,-0.5901816237053276,-2.112796752052321],
        [101,-0.16232214389820251,-0.21386306015579615,-0.1158804710857784,-0.4335890104269333],
        [503,-0.518727309407961,-0.6458812198252537,-0.11421099293893004,0.1969511499774047],
        [733,-1.1213364937867227,-0.8408017612086831,-1.1577214922378098,-7.912635475166407],
        [1091,-0.41289321184493843,-0.26261653824128306,-0.4699757525679287,-1.890253251377677],
        [1601,-0.15197453995502663,0.19975708471064055,-0.9659789419646302,1.3632856321615252],
        [2347,0.5417283579501687,-0.2698816955240434,1.704762664933686,3.0465633752115737],
        [3169,-1.0232276564353389,-0.28954566097239,-1.0321169829166004,-6.622197642624442],
      ] },
    ];
    result = await page.evaluate(async tonePredictions => {
      const { MONITOR_SURROUND_PROCESSOR_SOURCE, MONITOR_SURROUND_KERNEL_SOURCE } =
        await import('/src/monitor/monitorSurroundProcessor.ts');
      const level = 10 ** (-12 / 20);
      const energy = values => values.reduce((sum, value) => sum + value * value, 0);
      const rms = values => Math.sqrt(energy(values) / values.length);
      const peak = values => values.reduce((maximum, value) => Math.max(maximum, Math.abs(value)), 0);
      const dbRatio = (numerator, denominator) => denominator > 1e-16 ? 10 * Math.log10(Math.max(1e-30, numerator) / denominator) : null;
      const difference = (a, b) => rms(a.map((value, index) => value - b[index]));
      const encodePCM = data => {
        const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        let binary = '';
        for (let offset = 0; offset < bytes.length; offset += 8192) binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
        return btoa(binary);
      };
      const configurations = [];
      async function prepare(context) {
        const module = URL.createObjectURL(new Blob([MONITOR_SURROUND_PROCESSOR_SOURCE], { type: 'text/javascript' }));
        try { await context.audioWorklet.addModule(module); } finally { URL.revokeObjectURL(module); }
        const node = new AudioWorkletNode(context, 'monitor-surround', { numberOfInputs: 1, numberOfOutputs: 1,
          outputChannelCount: [6], channelCountMode: 'max', channelInterpretation: 'discrete' });
        configurations.push([node.numberOfInputs, node.numberOfOutputs, node.channelCountMode, node.channelInterpretation]);
        return node;
      }
      function filter(context, type, frequency, q) {
        const node = context.createBiquadFilter();
        node.type = type; node.frequency.value = frequency; node.Q.value = q;
        return node;
      }
      // For Butterworth Q, H2(s)^2+L2(s)^2 is an AP2. Use independent
      // native IIR processing with RBJ sin/cos coefficients, not kernel code.
      // Four native Biquads exceeded the electrical error bound in a separate
      // native/formal accuracy probe; their rendering is not an exact oracle.
      function referenceFold(context, input, merger, channel) {
        const w0 = 2 * Math.PI * 80 / context.sampleRate, alpha = Math.sin(w0) / Math.SQRT2, a0 = 1 + alpha;
        const node = context.createIIRFilter([(1 - alpha) / a0, -2 * Math.cos(w0) / a0, 1],
          [1, -2 * Math.cos(w0) / a0, (1 - alpha) / a0]);
        input.connect(node).connect(merger, 0, channel);
      }
      function formalFoldSine(rate, frequency, start, frames, peak) {
        // Evaluate the analog AP2 at the bilinear-warped input frequency.
        // This does not reuse the native IIR coefficient calculation.
        const x = Math.tan(Math.PI * frequency / rate) / Math.tan(Math.PI * 80 / rate);
        const real = 1 - x * x, imaginary = Math.SQRT2 * x, norm = real * real + imaginary * imaginary;
        const responseReal = (real * real - imaginary * imaginary) / norm, responseImaginary = -2 * real * imaginary / norm;
        return Array.from({ length: frames }, (_, index) => {
          const phase = 2 * Math.PI * frequency * (start + index) / rate;
          return peak * (responseReal * Math.sin(phase) + responseImaginary * Math.cos(phase));
        });
      }
      function legacyLfeCoefficients(rate) {
        // Preserve the legacy API's positive Q in dB, not Butterworth Q.
        const q = 10 ** (Math.SQRT1_2 / 20), w0 = 2 * Math.PI * 120 / rate, alpha = Math.sin(w0) / (2 * q), a0 = 1 + alpha;
        return { q, b: [(1 - Math.cos(w0)) / (2 * a0), (1 - Math.cos(w0)) / a0, (1 - Math.cos(w0)) / (2 * a0)],
          a: [1, -2 * Math.cos(w0) / a0, (1 - alpha) / a0] };
      }
      function formalLegacyLfe(rate, frequency, start, frames, peak, impulseFrame, impulseDelta) {
        const { q, b, a } = legacyLfeCoefficients(rate);
        const x = Math.tan(Math.PI * frequency / rate) / Math.tan(Math.PI * 120 / rate);
        const re = 1 - x * x, im = x / q, norm = re * re + im * im;
        const hr = re / norm, hi = -im / norm, radius = Math.sqrt(a[2]), theta = Math.acos(-a[1] / (2 * radius));
        const poleImpulse = n => n < 0 ? 0 : radius ** n * Math.sin((n + 1) * theta) / Math.sin(theta);
        return Array.from({ length: frames }, (_, index) => {
          const frame = start + index, phase = 2 * Math.PI * frequency * frame / rate;
          return peak * (hr * Math.sin(phase) + hi * Math.cos(phase))
            + impulseDelta * b.reduce((sum, coefficient, offset) => sum + coefficient * poleImpulse(frame - impulseFrame - offset), 0);
        });
      }
      async function render(rate, kind, channel = 0, frequency = 1000, sourceLevel = level) {
        const count = kind === 'six' ? 6 : kind === 'mono' ? 1 : 2;
        const frames = Math.round(rate * 2.1);
        const context = new OfflineAudioContext(8, frames, rate);
        const node = await prepare(context);
        const buffer = context.createBuffer(count, frames, rate);
        for (let frame = 0; frame < frames; frame++) {
          const time = frame / rate;
          const tone = sourceLevel * Math.sin(2 * Math.PI * frequency * time);
          const right = kind === 'quadrature' ? sourceLevel * Math.cos(2 * Math.PI * frequency * time)
            : kind === 'ambience' ? sourceLevel * (.6 * Math.sin(2 * Math.PI * 733 * time) + .4 * Math.sin(2 * Math.PI * 1277 * time)) : tone;
          for (let c = 0; c < count; c++) buffer.getChannelData(c)[frame] = kind === 'silence' ? 0
            : kind === 'six' ? c === channel ? tone : 0
            : kind === 'hard-left' ? c === 0 ? tone : 0
            : kind === 'hard-right' ? c === 1 ? tone : 0
            : kind === 'antiphase' && c === 1 ? -tone : c === 1 ? right : tone;
        }
        if (kind === 'six') buffer.getChannelData(channel)[Math.round(rate * 1.25)] = level;
        const source = context.createBufferSource(); source.buffer = buffer;
        const merger = context.createChannelMerger(8); merger.channelInterpretation = 'discrete';
        const split = context.createChannelSplitter(6);
        source.connect(node).connect(split);
        for (let c = 0; c < 6; c++) split.connect(merger, c, c);
        const sourceSplit = context.createChannelSplitter(count); source.connect(sourceSplit);
        const monoInputs = Array.from({ length: count }, (_, c) => {
          const input = context.createGain(); input.channelCount = 1;
          input.channelCountMode = 'explicit'; input.channelInterpretation = 'discrete';
          sourceSplit.connect(input, c); return input;
        });
        let legacyLfeParameters;
        if (kind === 'six') {
          if (channel === 3) {
            const { b, a } = legacyLfeCoefficients(rate), calibrated = context.createIIRFilter(b, a);
            const legacy = filter(context, 'lowpass', 120, Math.SQRT1_2);
            monoInputs[channel].connect(calibrated).connect(merger, 0, 6);
            monoInputs[channel].connect(legacy).connect(merger, 0, 7);
            legacyLfeParameters = { requestedQDb: Math.SQRT1_2, actualQDb: legacy.Q.value, cutoff: legacy.frequency.value };
          } else monoInputs[channel].connect(context.createGain()).connect(merger, 0, 6);
        } else {
          referenceFold(context, monoInputs[0], merger, 6);
          referenceFold(context, monoInputs.at(-1), merger, 7);
        }
        merger.connect(context.destination); source.start();
        const rendered = await context.startRendering();
        const start = rate, end = rate * 2;
        const outputs = Array.from({ length: 6 }, (_, c) => rendered.getChannelData(c).slice(start, end));
        const refs = [6, 7].map(c => rendered.getChannelData(c).slice(start, end));
        const original = buffer.getChannelData(kind === 'hard-right' ? 1 : channel < count ? channel : 0).slice(start, end);
        const metrics = { rate, kind, channel, frequency, sourceSamplePeak: sourceLevel, frames: end - start,
          peaks: outputs.map(peak), rms: outputs.map(rms), finite: outputs.every(data => data.every(Number.isFinite)),
          rearRSSDb: dbRatio(energy(outputs[4]) + energy(outputs[5]), energy(outputs[2])),
          centerVsInputDb: dbRatio(energy(outputs[2]), energy(original)),
          rearVsInputDb: dbRatio(energy(outputs[4]) + energy(outputs[5]), energy(original)) };
        if (kind === 'dualmono' && [20, 80, 1000].includes(frequency)) {
          const formal = formalFoldSine(rate, frequency, start, end - start, sourceLevel);
          metrics.referenceAccuracyRms = refs.map(data => difference(data, formal));
          metrics.referenceAccuracyMaximum = refs.map(data => data.reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - formal[index])), 0));
        }
        if (kind === 'six') {
          metrics.identityError = difference(outputs[channel], refs[0]);
          metrics.crossfeedDb = dbRatio(outputs.reduce((sum, data, c) => sum + (c === channel ? 0 : energy(data)), 0), energy(refs[0]));
          if (channel === 3) {
            const impulseFrame = Math.round(rate * 1.25), delta = buffer.getChannelData(channel)[impulseFrame]
              - sourceLevel * Math.sin(2 * Math.PI * frequency * impulseFrame / rate);
            const formal = formalLegacyLfe(rate, frequency, start, end - start, sourceLevel, impulseFrame, delta);
            metrics.legacyReferenceAccuracyRms = difference(refs[0], formal);
            metrics.legacyReferenceAccuracyMaximum = refs[0].reduce((maximum, value, index) => Math.max(maximum, Math.abs(value - formal[index])), 0);
            metrics.rawNativeBiquadDifferenceRms = difference(outputs[channel], refs[1]);
            metrics.rawNativeBiquadVsCalibratedRms = difference(refs[1], refs[0]);
            metrics.legacyLfeParameters = legacyLfeParameters;
          }
        } else if (kind === 'mono') {
          metrics.foldError = difference(outputs[2].map((value, i) => value + outputs[3][i]), refs[0]);
        } else {
          metrics.foldErrors = [0, 1].map(c => difference(outputs[c].map((value, i) =>
            value + outputs[2][i] / Math.SQRT2 + outputs[3][i]), refs[c]));
          if (kind === 'antiphase') metrics.sideLevelDb = dbRatio(energy(outputs[0]), energy(original));
        }
        if (kind === 'dualmono' || kind === 'mono') {
          metrics.bassGainDb = dbRatio(energy(outputs[3]), energy(original));
          metrics.mainGainDb = dbRatio(energy(kind === 'mono' ? outputs[2]
            : outputs[0].map((value, i) => value + outputs[2][i] / Math.SQRT2)), energy(original));
        }
        if (rate === 48000 && ['mono', 'quadrature', 'antiphase'].includes(kind) && frequency === 1000) {
          metrics.waveform = outputs.map(data => Array.from(data.slice(0, 4096)));
        }
        node.port.close(); node.disconnect(); source.disconnect();
        return metrics;
      }
      const rows = [];
      for (const rate of [44100, 48000]) {
        for (const kind of ['silence', 'mono', 'dualmono', 'hard-left', 'hard-right', 'antiphase', 'quadrature', 'ambience']) {
          rows.push(await render(rate, kind));
        }
        for (let channel = 0; channel < 6; channel++) rows.push(await render(rate, 'six', channel, channel === 3 ? 80 : 1000));
        for (const frequency of [20, 80, 160]) rows.push(await render(rate, 'dualmono', 0, frequency));
        rows.push(await render(rate, 'mono', 0, 80));
        rows.push(await render(rate, 'antiphase', 0, 20));
      }
      const stressRows = [await render(48000, 'dualmono', 0, 1000, 1), await render(48000, 'ambience', 0, 1000, 1)];
      // Cumulative counters are measured over the same production kernel's exact steady sampleframe window.
      // These are browser-main execution statistics, not render-thread CPU measurements.
      const Kernel = new Function(`${MONITOR_SURROUND_KERNEL_SOURCE}; return MonitorSurroundKernel;`)();
      const counters = [];
      for (const kind of ['mono', 'quadrature', 'hard-left']) {
        const rate = 48000, block = 128, kernel = new Kernel(rate);
        const inputs = Array.from({ length: kind === 'mono' ? 1 : 2 }, () => new Float32Array(block));
        const outputs = Array.from({ length: 6 }, () => new Float32Array(block));
        let previous, frame = 0;
        while (frame < rate * 2) {
          if (frame >= rate && !previous) previous = { frames: kernel.processedFrames, limited: kernel.limitedFrames, guard: kernel.guardFrames };
          for (let i = 0; i < block; i++) {
            inputs[0][i] = level * Math.sin(2 * Math.PI * 1000 * (frame + i) / rate);
            if (inputs[1]) inputs[1][i] = kind === 'hard-left' ? 0 : level * Math.cos(2 * Math.PI * 1000 * (frame + i) / rate);
          }
          kernel.process(inputs, outputs); frame += block;
        }
        const frames = kernel.processedFrames - previous.frames;
        counters.push({ kind, frames, limitedRate: (kernel.limitedFrames - previous.limited) / frames,
          guardRate: (kernel.guardFrames - previous.guard) / frames });
      }
      async function transitions() {
        const rate = 48000, context = new OfflineAudioContext(6, rate * 8, rate);
        const node = await prepare(context); node.connect(context.destination);
        const sources = [1, 2, 6].map(count => {
          const source = context.createBufferSource();
          source.buffer = context.createBuffer(count, rate * 8, rate);
          for (let c = 0; c < count; c++) for (let i = 0; i < rate * 8; i++) {
            source.buffer.getChannelData(c)[i] = count === 6 ? c === 3 ? level * Math.sin(2 * Math.PI * 80 * i / rate) : c === 0 ? level : 0
              : count === 1 ? 0 : level * Math.sin(2 * Math.PI * (c ? 733 : 1000) * i / rate);
          }
          source.start(); return source;
        });
        sources[1].connect(node);
        const changes = [];
        let current = sources[1];
        for (const [at, next] of [[1.5, sources[2]], [3, sources[0]], [4.5, null], [6, sources[1]]]) {
          void context.suspend(at).then(() => {
            current?.disconnect(node); next?.connect(node); current = next;
            changes.push({ requested: at, actual: context.currentTime }); return context.resume();
          });
        }
        const rendered = await context.startRendering();
        const samples = Array.from({ length: 6 }, (_, c) => rendered.getChannelData(c));
        const silence = changes.filter(row => row.requested === 3 || row.requested === 4.5).map(row => ({ ...row,
          peak: Math.max(...samples.map(data => peak(data.subarray(Math.ceil((row.actual + 128 / rate) * rate), Math.floor((row.actual + 1.25) * rate))))),
          first50ms: samples.map(data => Array.from(data.slice(Math.round(row.actual * rate), Math.round((row.actual + .05) * rate)))) }));
        node.port.close(); node.disconnect(); sources.forEach(source => source.disconnect());
        const entry = changes.find(row => row.requested === 1.5);
        const rampStart = Math.round(entry.actual * rate);
        const rampEnd = Math.ceil((entry.actual + .005 + 128 / rate) * rate);
        const nativeRamp = { windowSeconds: .005, first50ms: Array.from(samples[0].slice(rampStart, rampStart + rate * .05)),
          settledError: peak(samples[0].slice(rampEnd, rampEnd + rate).map(value => value - level)) };
        return { changes, silence, nativeRamp, scope: 'Actual graph format changes, cleared old stereo/native-LFE state; transition samples separate from steady native identity' };
      }
      // Use the production furniture's emitter objects and unchanged room renderer, not six invented panners.
      const { PerspectiveCamera } = await import('/node_modules/three/build/three.module.js');
      const { FurnitureModel } = await import('/src/coast/world/residence/residenceFurnitureModel.ts');
      const { createResidenceMaterials } = await import('/src/coast/world/residence/residenceMaterials.ts');
      const { addResidenceTheater } = await import('/src/coast/world/residence/residenceTheater.ts');
      const { createResidenceMonitorPlaybackFactory } = await import('/src/coast/world/residence/residenceMonitorAudio.ts');
      const complexAmplitude = (values, frequency, rate) => {
        let real = 0, imaginary = 0;
        for (let frame = 0; frame < values.length; frame++) {
          const angle = 2 * Math.PI * frequency * frame / rate;
          real += values[frame] * Math.cos(angle); imaginary -= values[frame] * Math.sin(angle);
        }
        return { real: 2 * real / values.length, imaginary: 2 * imaginary / values.length };
      };
      const complexPower = value => value.real ** 2 + value.imaginary ** 2;
      const roomLowTones = [[31, 47, 73, 101], [37, 59, 83, 113]];
      const roomMidTones = [[503, 733, 1091, 1601, 2347, 3169], [557, 811, 1237, 1873, 2659, 3529]];
      const roomSignal = (time, independent = 0, quadrature = false) => {
        const wave = quadrature ? Math.cos : Math.sin;
        return roomLowTones[independent].reduce((sum, hz) => sum + .075 * wave(2 * Math.PI * hz * time), 0)
          + roomMidTones[independent].reduce((sum, hz) => sum + .7 / 6 * wave(2 * Math.PI * hz * time), 0);
      };
      const makeRoomSource = (context, seconds, channels = 2) => {
        const source = context.createBufferSource(); source.buffer = context.createBuffer(channels, Math.round(context.sampleRate * seconds), context.sampleRate);
        for (let channel = 0; channel < channels; channel++) {
          const data = source.buffer.getChannelData(channel);
          for (let frame = 0; frame < data.length; frame++) data[frame] = roomSignal(frame / context.sampleRate);
        }
        const maximum = peak(source.buffer.getChannelData(0));
        for (let channel = 0; channel < channels; channel++) {
          const data = source.buffer.getChannelData(channel); for (let frame = 0; frame < data.length; frame++) data[frame] *= level / maximum;
        }
        return source;
      };
      const materials = createResidenceMaterials(), furniture = new FurnitureModel();
      const theater = addResidenceTheater(furniture, materials);
      furniture.finish();
      const renderer = [], roomComparisons = [];
      let branchIntervention, temporal;
      const makeRoomPlayback = (context, destination, pose) => {
        const listener = new PerspectiveCamera(); listener.position.set(...pose.slice(0, 3)); listener.rotation.y = pose[3];
        context.listener.positionX.value = pose[0]; context.listener.positionY.value = pose[1]; context.listener.positionZ.value = pose[2];
        context.listener.forwardX.value = -Math.sin(pose[3]); context.listener.forwardY.value = 0; context.listener.forwardZ.value = -Math.cos(pose[3]);
        const factory = createResidenceMonitorPlaybackFactory({ doorOpenness: () => 1, balconyDoor: () => 0 });
        const emitters = theater.speakers.map((object, channel) => ({ id: ['L', 'R', 'C', 'LFE', 'SL', 'SR'][channel], object,
          band: channel === 3 ? 'lfe' : 'fullrange' }));
        const playback = factory(context, destination, emitters);
        playback.setQuality('high'); playback.update(listener); return playback;
      };
      async function renderCentralBranches() {
        const rate = 48000, context = new OfflineAudioContext(10, Math.round(rate * 2.1), rate);
        const source = makeRoomSource(context, 2.1), node = await prepare(context);
        const split = context.createChannelSplitter(6), merger = context.createChannelMerger(10);
        merger.channelInterpretation = 'discrete'; source.connect(node).connect(split);
        const names = ['full', 'front', 'center', 'sub'];
        const playbacks = names.map((name, branch) => {
          const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
          const ears = context.createChannelSplitter(2); destination.connect(ears);
          for (let ear = 0; ear < 2; ear++) ears.connect(merger, ear, branch * 2 + ear);
          const playback = makeRoomPlayback(context, destination, [19.99, 1.65, -3.06, 0]);
          for (let channel = 0; channel < 6; channel++) {
            if (name === 'full' || name === 'front' && channel < 2 || name === 'center' && channel === 2 || name === 'sub' && channel === 3) {
              split.connect(playback.inputs[channel], channel);
            }
          }
          return playback;
        });
        split.connect(merger, 2, 8); split.connect(merger, 3, 9);
        merger.connect(context.destination); source.start();
        const buffer = await context.startRendering();
        const channels = Array.from({ length: 10 }, (_, channel) => buffer.getChannelData(channel).slice(rate, 2 * rate));
        const parts = Object.fromEntries(names.map((name, branch) => [name, [channels[branch * 2], channels[branch * 2 + 1]]]));
        const reconstructed = [0, 1].map(ear => parts.front[ear].map((value, frame) => value + parts.center[ear][frame] + parts.sub[ear][frame]));
        const tones = [...roomLowTones[0], ...roomMidTones[0]].map(frequency => {
          const values = Object.fromEntries(names.map(name => [name, parts[name].map(data => complexAmplitude(data, frequency, rate))]));
          const cross = (a, b) => 2 * (a.real * b.real + a.imaginary * b.imaginary);
          return { frequency, branches: values, crossPower: [0, 1].map(ear => ({
            frontCenter: cross(values.front[ear], values.center[ear]), frontSub: cross(values.front[ear], values.sub[ear]),
            centerSub: cross(values.center[ear], values.sub[ear]) })) };
        });
        const result = { sourceChannels: 2, pose: [19.99, 1.65, -3.06, 0], sampleRate: rate, window: [1, 2],
          roles: names.map(name => ({ name, rms: parts[name].map(rms), peak: parts[name].map(peak), finite: parts[name].every(data => data.every(Number.isFinite)) })),
          stemRms: { center: rms(channels[8]), redirectedBass: rms(channels[9]) },
          reconstructionRms: reconstructed.map((data, ear) => difference(data, parts.full[ear])), tones,
          waveform: { encoding: 'base64-native-Float32', littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
            sampleRate: rate, framesPerChannel: rate, labels: [...names.flatMap(name => [name + '-left', name + '-right']), 'center-stem', 'bass-stem'], channels: channels.map(encodePCM) },
          scope: 'Actual selective connections from one production worklet into four copies of the same room factory; no saved-PCM counterfactual or replacement of the live app' };
        playbacks.forEach(playback => playback.dispose()); node.port.close(); node.disconnect(); source.disconnect(); split.disconnect();
        return result;
      }
      async function renderCoherence() {
        const rate = 48000, frames = rate * 8, context = new OfflineAudioContext(31, frames, rate);
        const source = context.createBufferSource(); source.buffer = context.createBuffer(2, frames, rate);
        const stages = ['dualmono', 'quadrature', 'independent', 'hard-left', 'dualmono'];
        const changeTimes = [2, 3.5, 5, 6.5];
        const tables = stages.map(name => {
          const pair = [0, 1].map(channel => Float32Array.from({ length: rate }, (_, frame) =>
            name === 'hard-left' && channel === 1 ? 0 : roomSignal(frame / rate, name === 'independent' ? channel : 0, name === 'quadrature' && channel === 1)));
          const maximum = Math.max(...pair.map(peak));
          pair.forEach(data => { for (let frame = 0; frame < data.length; frame++) data[frame] *= level / maximum; }); return pair;
        });
        for (let frame = 0; frame < frames; frame++) {
          const time = frame / rate; let stage = 0;
          while (stage < changeTimes.length && time >= changeTimes[stage]) stage++;
          const transitionStart = stage ? changeTimes[stage - 1] : -1;
          const fraction = stage && time < transitionStart + .1 ? (time - transitionStart) / .1 : 1;
          const weight = .5 - .5 * Math.cos(Math.PI * fraction);
          for (let channel = 0; channel < 2; channel++) {
            const next = tables[stage][channel][frame % rate], previous = tables[Math.max(0, stage - 1)][channel][frame % rate];
            source.buffer.getChannelData(channel)[frame] = stage && fraction < 1 ? previous * (1 - weight) + next * weight : next;
          }
        }
        const node = await prepare(context), split = context.createChannelSplitter(6), sourceSplit = context.createChannelSplitter(2);
        const merger = context.createChannelMerger(31); merger.channelInterpretation = 'discrete';
        source.connect(node).connect(split); source.connect(sourceSplit);
        const wire = (from, output, slot) => {
          const mono = context.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit'; mono.channelInterpretation = 'discrete';
          from.connect(mono, output); mono.connect(merger, 0, slot);
          for (const [offset, low, high] of [[8, 20, 125], [16, 125, 4000]]) mono
            .connect(filter(context, 'highpass', low, -3.010299956639812))
            .connect(filter(context, 'lowpass', high, -3.010299956639812)).connect(merger, 0, offset + slot);
        };
        wire(sourceSplit, 0, 0); wire(sourceSplit, 1, 1); wire(split, 2, 2); wire(split, 3, 3);
        const playbacks = [0, 1].map(branch => {
          const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
          const ears = context.createChannelSplitter(2); destination.connect(ears);
          for (let ear = 0; ear < 2; ear++) wire(ears, ear, 4 + branch * 2 + ear);
          return makeRoomPlayback(context, destination, [19.99, 1.65, -3.06, 0]);
        });
        for (let channel = 0; channel < 6; channel++) split.connect(playbacks[0].inputs[channel], channel);
        const legacy = context.createGain(); legacy.channelCount = 6; legacy.channelCountMode = 'explicit'; legacy.channelInterpretation = 'speakers';
        const legacySplit = context.createChannelSplitter(6), oldLfe = filter(context, 'lowpass', 120, Math.SQRT1_2);
        source.connect(legacy).connect(legacySplit);
        for (let channel = 0; channel < 6; channel++) {
          if (channel === 3) legacySplit.connect(oldLfe, channel).connect(playbacks[1].inputs[channel]);
          else legacySplit.connect(playbacks[1].inputs[channel], channel);
        }
        const monoSources = [0, 1].map(channel => {
          const mono = context.createGain(); mono.channelCount = 1; mono.channelCountMode = 'explicit';
          sourceSplit.connect(mono, channel); referenceFold(context, mono, merger, 24 + channel); return mono;
        });
        split.connect(merger, 0, 26); split.connect(merger, 1, 27); split.connect(merger, 4, 28); split.connect(merger, 5, 29);
        const mid = context.createGain(); mid.channelCount = 1; mid.channelCountMode = 'explicit';
        monoSources.forEach(input => { const half = context.createGain(); half.gain.value = .5; input.connect(half).connect(mid); });
        const quarter = context.createGain(); quarter.gain.value = .25;
        mid.connect(filter(context, 'lowpass', 80, -3.010299956639812))
          .connect(filter(context, 'lowpass', 80, -3.010299956639812)).connect(quarter).connect(merger, 0, 30);
        merger.connect(context.destination); source.start();
        const buffer = await context.startRendering();
        const data = Array.from({ length: 31 }, (_, channel) => buffer.getChannelData(channel));
        const windows = [{ kind: 'steady', stage: 'dualmono-initial', start: 1, end: 2 }];
        changeTimes.forEach((time, index) => {
          windows.push({ kind: 'transition', stage: stages[index] + '-to-' + stages[index + 1], start: time, end: time + .25 });
          windows.push({ kind: 'steady', stage: stages[index + 1], start: time + .5, end: time + 1.5 });
        });
        const envelopes = [];
        const powerWindow = (channels, first, end) => channels.reduce((total, channel) => total + energy(data[channel].subarray(first, end)), 0);
        for (const [band, offset] of [['low20to125', 8], ['mid125to4000', 16]]) {
          for (let first = rate; first + rate * .1 <= frames; first += rate * .02) {
            const end = first + rate * .1, reference = powerWindow([offset + 6, offset + 7], first, end);
            const candidate = powerWindow([offset + 4, offset + 5], first, end), legacyRms = Math.sqrt(reference / (2 * (end - first)));
            envelopes.push({ band, firstFrame: first, endFrame: end, legacyRms,
              sourceRms: Math.sqrt(powerWindow([offset, offset + 1], first, end) / (2 * (end - first))),
              centerRms: Math.sqrt(powerWindow([offset + 2], first, end) / (end - first)),
              bassRms: Math.sqrt(powerWindow([offset + 3], first, end) / (end - first)),
              candidateRms: Math.sqrt(candidate / (2 * (end - first))),
              ratioDb: Number.isFinite(legacyRms) && Number.isFinite(candidate) && legacyRms >= .001 ? dbRatio(candidate, reference) : null,
              missingReason: !Number.isFinite(legacyRms) || !Number.isFinite(candidate) ? 'non-finite-band-power'
                : legacyRms >= .001 ? null : 'legacy-band-rms-below-.001' });
          }
        }
        const nativeWaveform = [0, 1, 2, 3, 4, 5, 6, 7].map(channel => encodePCM(data[channel]));
        const result = { sampleRate: rate, frames, sourceChannels: 2, smoothingSeconds: .1, sourcePeakLimit: level,
          sourcePeaks: [peak(data[0]), peak(data[1])], nativeInternalG: null, windows, envelopes,
          windowMetrics: windows.map(window => {
            const first = Math.round(window.start * rate), end = Math.round(window.end * rate);
            return { ...window, frames: end - first,
              sourcePeak: Math.max(peak(data[0].subarray(first, end)), peak(data[1].subarray(first, end))),
              earPeaks: [4, 5].map(channel => peak(data[channel].subarray(first, end))),
              feedPeaks: [26, 27, 2, 3, 28, 29].map(channel => peak(data[channel].subarray(first, end))) };
          }),
          foldErrors: [0, 1].map(ear => difference(data[26 + ear].slice(rate).map((value, i) => value + data[2][i + rate] / Math.SQRT2 + data[3][i + rate]), data[24 + ear].slice(rate))),
          redirectedBassReferenceError: difference(data[3].slice(rate), data[30].slice(rate)),
          finite: data.every(channel => channel.every(Number.isFinite)),
          waveform: { encoding: 'base64-native-Float32', littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
            labels: ['source-left', 'source-right', 'center-stem', 'bass-stem', 'candidate-left', 'candidate-right', 'legacy-left', 'legacy-right'], channels: nativeWaveform },
          scope: 'Same native worklet/node and actual production room, smooth source morph; input-driven changes versus legacy measured separately. Internal g/counters require separately labeled Node same-kernel replay.' };
        playbacks.forEach(playback => playback.dispose()); node.port.close(); node.disconnect(); source.disconnect(); split.disconnect(); legacy.disconnect(); legacySplit.disconnect();
        return result;
      }
      try {
        for (const pose of [[19.99, 1.65, -3.06, 0], [18.8, 1.65, -3.06, 0], [21.1, 1.65, -2, Math.PI / 2]]) {
          for (const stimulus of ['six', 'mono', 'dualmono', 'hard-left', 'hard-right', 'antiphase', 'independent']) {
            const rate = 48000, outputChannels = stimulus === 'six' ? 4 : 12;
            const context = new OfflineAudioContext(outputChannels, rate * 2.1, rate);
            const listener = new PerspectiveCamera(); listener.position.set(...pose.slice(0, 3)); listener.rotation.y = pose[3];
            context.listener.positionX.value = pose[0]; context.listener.positionY.value = pose[1]; context.listener.positionZ.value = pose[2];
            context.listener.forwardX.value = -Math.sin(pose[3]); context.listener.forwardY.value = 0; context.listener.forwardZ.value = -Math.cos(pose[3]);
            const factory = createResidenceMonitorPlaybackFactory({ doorOpenness: () => 1, balconyDoor: () => 0 });
            const emitters = theater.speakers.map((object, channel) => ({ id: ['L', 'R', 'C', 'LFE', 'SL', 'SR'][channel], object,
              band: channel === 3 ? 'lfe' : 'fullrange' }));
            const merger = context.createChannelMerger(outputChannels); merger.channelInterpretation = 'discrete';
            const destinations = [0, 1].map(branch => {
              const destination = context.createGain(); destination.channelCount = 2; destination.channelCountMode = 'explicit';
              const split = context.createChannelSplitter(2); destination.connect(split);
              for (let ear = 0; ear < 2; ear++) {
                const offset = branch * (stimulus === 'six' ? 2 : 6);
                split.connect(merger, ear, offset + ear);
                if (stimulus !== 'six') for (const [index, low, high] of [[1, 20, 125], [2, 125, 4000]]) {
                  const input = context.createGain(); input.channelCount = 1; input.channelCountMode = 'explicit';
                  split.connect(input, ear);
                  input.connect(filter(context, 'highpass', low, -3.010299956639812))
                    .connect(filter(context, 'lowpass', high, -3.010299956639812)).connect(merger, 0, offset + index * 2 + ear);
                }
              }
              return destination;
            });
            const playbacks = destinations.map(destination => factory(context, destination, emitters));
            const sourceChannels = stimulus === 'six' ? 6 : stimulus === 'mono' ? 1 : 2;
            const source = context.createBufferSource(); source.buffer = context.createBuffer(sourceChannels, rate * 2.1, rate);
            const frequencies = [503, 701, 997, 40, 1301, 1601];
            const signal = roomSignal;
            for (let channel = 0; channel < sourceChannels; channel++) for (let frame = 0; frame < source.buffer.length; frame++) {
              const time = frame / rate, data = source.buffer.getChannelData(channel);
              data[frame] = stimulus === 'six' ? .04 * Math.sin(2 * Math.PI * frequencies[channel] * time)
                : stimulus === 'hard-left' && channel === 1 || stimulus === 'hard-right' && channel === 0 ? 0
                : stimulus === 'antiphase' && channel === 1 ? -signal(time, 0) : signal(time, stimulus === 'independent' ? channel : 0);
            }
            const inputPeak = Math.max(...Array.from({ length: sourceChannels }, (_, channel) => peak(source.buffer.getChannelData(channel))));
            if (stimulus !== 'six') for (let channel = 0; channel < sourceChannels; channel++) {
              const data = source.buffer.getChannelData(channel);
              for (let frame = 0; frame < data.length; frame++) data[frame] *= level / inputPeak;
            }
            const processed = await prepare(context), splitProcessed = context.createChannelSplitter(6);
            source.connect(processed).connect(splitProcessed);
            const legacy = context.createGain(); legacy.channelCount = 6; legacy.channelCountMode = 'explicit'; legacy.channelInterpretation = 'speakers';
            const splitLegacy = context.createChannelSplitter(6), nativeLFE = filter(context, 'lowpass', 120, Math.SQRT1_2);
            source.connect(legacy).connect(splitLegacy);
            for (let channel = 0; channel < 6; channel++) {
              splitProcessed.connect(playbacks[0].inputs[channel], channel);
              if (channel === 3) splitLegacy.connect(nativeLFE, channel).connect(playbacks[1].inputs[channel]);
              else splitLegacy.connect(playbacks[1].inputs[channel], channel);
            }
            playbacks.forEach(playback => { playback.setQuality('high'); playback.update(listener); });
            merger.connect(context.destination); source.start();
            const buffer = await context.startRendering();
            const candidate = [0, 1].map(channel => buffer.getChannelData(channel).slice(rate, rate * 2));
            const baselineOffset = stimulus === 'six' ? 2 : 6;
            const baseline = [0, 1].map(ear => buffer.getChannelData(baselineOffset + ear).slice(rate, rate * 2));
            if (stimulus === 'six') renderer.push({ sourceChannels: 6, emitterNames: theater.speakers.map(object => object.name), pose,
              rms: candidate.map(rms), peak: candidate.map(peak), finite: candidate.every(data => data.every(Number.isFinite)),
              legacyDifferenceRms: candidate.map((data, ear) => difference(data, baseline[ear])),
              waveform: candidate.map(data => Array.from(data.slice(0, 8192))),
              scope: 'Real Buffer6 into production theater emitters and production residence room/HRTF renderer, separately from RTC' });
            else {
              const measure = channels => {
                const powers = channels.map(energy), power = powers[0] + powers[1];
                const cross = channels[0].reduce((sum, value, frame) => sum + value * channels[1][frame], 0);
                return { power, rms: channels.map(rms), peak: channels.map(peak), combinedRms: Math.sqrt(power / (2 * rate)),
                  ildDb: powers.every(value => value > 1e-16) ? 10 * Math.log10(powers[0] / powers[1]) : null,
                  correlation: powers.every(value => value > 1e-16) ? cross / Math.sqrt(powers[0] * powers[1]) : null,
                  finite: channels.every(data => data.every(Number.isFinite)) };
              };
              const bands = {};
              for (const [name, index] of [['full', 0], ['low20to125', 1], ['mid125to4000', 2]]) {
                const next = [0, 1].map(ear => buffer.getChannelData(index * 2 + ear).slice(rate, rate * 2));
                const old = [0, 1].map(ear => buffer.getChannelData(6 + index * 2 + ear).slice(rate, rate * 2));
                const nextMetrics = measure(next), oldMetrics = measure(old);
                bands[name] = { candidate: nextMetrics, legacy: oldMetrics,
                  powerRatioDb: nextMetrics.power > 1e-16 && oldMetrics.power > 1e-16 ? 10 * Math.log10(nextMetrics.power / oldMetrics.power) : null };
              }
              const mid = bands.mid125to4000;
              const prediction = tonePredictions.find(row => row.pose.every((value, index) => value === pose[index]));
              const tones = stimulus === 'dualmono' ? prediction.tones.map(([frequency, expectedSumDb, expectedLeftDb, expectedRightDb, priorSumDb]) => {
                const next = candidate.map(data => complexAmplitude(data, frequency, rate));
                const old = baseline.map(data => complexAmplitude(data, frequency, rate));
                const nextPower = next.map(complexPower), oldPower = old.map(complexPower);
                const ratios = oldPower.map((value, ear) => value > 1e-16 ? dbRatio(nextPower[ear], value) : null);
                const sumDb = oldPower[0] + oldPower[1] > 1e-16 ? dbRatio(nextPower[0] + nextPower[1], oldPower[0] + oldPower[1]) : null;
                return { frequency, candidate: next, legacy: old, summedEarRatioDb: sumDb, perEarRatioDb: ratios,
                  phaseDifferenceDegrees: next.map((value, ear) => nextPower[ear] > 1e-16 && oldPower[ear] > 1e-16
                    ? Math.atan2(value.imaginary * old[ear].real - value.real * old[ear].imaginary,
                    value.real * old[ear].real + value.imaginary * old[ear].imaginary) * 180 / Math.PI : null),
                  expectedSummedEarRatioDb: expectedSumDb, expectedPerEarRatioDb: [expectedLeftDb, expectedRightDb],
                  predictionDifferenceDb: sumDb === null ? null : sumDb - expectedSumDb,
                  perEarPredictionDifferenceDb: ratios.map((value, ear) => value === null ? null : value - [expectedLeftDb, expectedRightDb][ear]),
                  priorMeasuredSummedEarRatioDb: priorSumDb, improvementDb: sumDb === null ? null : sumDb - priorSumDb };
              }) : [];
              roomComparisons.push({ stimulus, sourceChannels, sourceSamplePeak: level, pose,
                sameGain: destinations[0].gain.value === destinations[1].gain.value ? destinations[0].gain.value : null,
                window: { warmupSeconds: 1, steadySeconds: 1, startFrame: rate, endFrame: 2 * rate },
                bandDefinition: 'Identical native two-pole Butterworth highpass and lowpass at each named edge; sloped passbands, not rectangular spectral bins',
                bands, tones, midIldDifferenceDb: mid.candidate.ildDb !== null && mid.legacy.ildDb !== null ? mid.candidate.ildDb - mid.legacy.ildDb : null,
                sameMidIldSign: mid.candidate.ildDb !== null && mid.legacy.ildDb !== null && Math.abs(mid.legacy.ildDb) > 1e-6
                  ? Math.sign(mid.candidate.ildDb) === Math.sign(mid.legacy.ildDb) : null,
                waveform: { encoding: 'base64-native-Float32', sampleRate: rate, framesPerEar: rate,
                  littleEndian: new Uint8Array(new Uint32Array([1]).buffer)[0] === 1,
                  candidate: candidate.map(encodePCM), legacy: baseline.map(encodePCM) },
                scope: 'Unweighted summed-ear power/RMS level proxy, not LUFS or perceived loudness; room/HRTF output and localization proxy, not human clarity judgment' });
            }
            playbacks.forEach(playback => { playback.dispose(); playback.dispose(); });
            processed.port.close(); processed.disconnect(); source.disconnect(); legacy.disconnect(); splitLegacy.disconnect(); splitProcessed.disconnect();
          }
        }
        branchIntervention = await renderCentralBranches();
        temporal = await renderCoherence();
      } finally { theater.screen.geometry.dispose(); theater.screen.material.dispose(); furniture.dispose(); materials.dispose(); }
      const performanceRows = [];
      for (const rate of [44100, 48000, 96000]) for (const channels of [1, 2, 6]) {
        const blockFrames = 128, kernel = new Kernel(rate);
        const input = Array.from({ length: channels }, (_, channel) => Float32Array.from({ length: blockFrames },
          (_, frame) => level * Math.sin(2 * Math.PI * (503 + channel * 198) * frame / rate)));
        const output = Array.from({ length: 6 }, () => new Float32Array(blockFrames));
        for (let block = 0; block < 128; block++) kernel.process(input, output);
        const clockSteps = []; let previousClock = performance.now();
        for (let attempt = 0; attempt < 10000 && clockSteps.length < 16; attempt++) {
          const clock = performance.now(); if (clock > previousClock) clockSteps.push(clock - previousClock); previousClock = clock;
        }
        const clockStepMs = clockSteps.length ? Math.min(...clockSteps) : null;
        const times = [];
        for (let block = 0; block < 512; block++) {
          const start = performance.now(); kernel.process(input, output); times.push(performance.now() - start);
        }
        times.sort((a, b) => a - b);
        performanceRows.push({ rate, channels, blockFrames, samples: times.length,
          p95Ms: times[Math.ceil(times.length * .95) - 1], maxMs: times.at(-1),
          observedClockStepMs: clockStepMs,
          p95ConservativeUpperMs: clockStepMs !== null ? times[Math.ceil(times.length * .95) - 1] + clockStepMs : null,
          budgetMs: Math.min(.5, .2 * blockFrames / rate * 1000),
          scope: 'Same production kernel on browser main thread; clock quantization retained, not real AudioWorklet render-thread CPU' });
      }
      const impulses = [];
      for (const channels of [1, 2, 6]) {
        const rate = 48000, frames = rate * 2.1, sourceFrame = Math.round(rate * 1.25);
        const context = new OfflineAudioContext(6, frames, rate), node = await prepare(context);
        const source = context.createBufferSource(); source.buffer = context.createBuffer(channels, frames, rate);
        source.buffer.getChannelData(0)[sourceFrame] = level;
        source.connect(node).connect(context.destination); source.start();
        const rendered = await context.startRendering(), mainChannel = channels === 1 ? 2 : 0;
        const data = rendered.getChannelData(mainChannel);
        const first = data.findIndex(value => Math.abs(value) > 1e-8);
        const tail = data.slice(sourceFrame, sourceFrame + Math.round(rate * .05));
        let maximumFrame = 0;
        for (let frame = 1; frame < tail.length; frame++) if (Math.abs(tail[frame]) > Math.abs(tail[maximumFrame])) maximumFrame = frame;
        const total = energy(tail), centroid = total > 1e-16 ? tail.reduce((sum, value, frame) => sum + frame * value * value, 0) / total : null;
        impulses.push({ sourceChannels: channels, rate, sourceFrame, mainChannel, firstOutputFrame: first,
          addedBulkSamples: first >= 0 ? first - sourceFrame : null, peakLagSamples: maximumFrame, energyCentroidSamples: centroid,
          budgetFrames: 128, first50ms: Array.from(tail),
          scope: 'Native electrical impulse onset measures bulk scheduling/queue delay; peak/centroid include causal IIR phase, rear intentional delays and room/HRTF are separate' });
        source.disconnect(); node.disconnect(); node.port.close();
      }
      return { rows, stressRows, counters, renderer, roomComparisons, branchIntervention, temporal, performanceRows, impulses, configurations, transitions: await transitions(), scope: 'Native OfflineAudioContext electrical feeds; direct Buffer6 is distinct from WebRTC channel delivery',
        renderThreadCPU: null, humanListening: 'unjudged', sourceSamplePeak: level,
        electricalFoldReference: { type: 'native-IIR-AP2', productionKernelReused: false,
          identity: 'H2(s)^2+L2(s)^2=(s^2-sqrt(2)*s+1)/(s^2+sqrt(2)*s+1)',
          coefficients: 'RBJ APF normalized sin/cos; accuracy checked against independently evaluated bilinear analog response',
          sources: ['https://www.w3.org/TR/audio-eq-cookbook/', 'https://www.w3.org/TR/2021/REC-webaudio-20210617/#IIRFilterNode'] },
        legacyLfeReference: { type: 'native-IIR-LP2', cutoff: 120, requestedQDb: Math.SQRT1_2,
          formalQ: 10 ** (Math.SQRT1_2 / 20), productionKernelReused: false,
          accuracy: 'Independent analog-bilinear tone plus conjugate-pole impulse response',
          rawNativeBiquad: 'Measured separately; no below-1e-6 claim for raw native rendering' } };
    }, tonePredictions);
    // Replay the actual native source samples in Node, without adding worklet messages or product APIs.
    const { MONITOR_SURROUND_KERNEL_SOURCE } = await import('../../src/monitor/monitorSurroundProcessor.ts');
    const NodeKernel = new Function(`${MONITOR_SURROUND_KERNEL_SOURCE}; return MonitorSurroundKernel;`)();
    const decode = encoded => {
      const bytes = Buffer.from(encoded, 'base64');
      return new Float32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    };
    const temporal = result.temporal;
    assert.equal(temporal.waveform.littleEndian, new Uint8Array(new Uint32Array([1]).buffer)[0] === 1);
    const native = temporal.waveform.channels.map(decode), kernel = new NodeKernel(temporal.sampleRate);
    const predicted = [new Float32Array(temporal.frames), new Float32Array(temporal.frames)];
    const scratch = Array.from({ length: 6 }, () => new Float32Array(128));
    const boundaries = [...new Set([0, temporal.frames, ...temporal.windows.flatMap(window =>
      [Math.round(window.start * temporal.sampleRate), Math.round(window.end * temporal.sampleRate)])])].sort((a, b) => a - b);
    const snapshots = new Map(), curve = [];
    const snapshot = frame => ({ frame, processedFrames: kernel.processedFrames, limitedFrames: kernel.limitedFrames,
      guardFrames: kernel.guardFrames, predictedG: Number.isFinite(kernel.centerGain) ? kernel.centerGain : null });
    let frame = 0, boundary = 1; snapshots.set(0, snapshot(0));
    while (frame < temporal.frames) {
      const length = Math.min(128, temporal.frames - frame, boundaries[boundary] - frame);
      const output = scratch.map(channel => channel.subarray(0, length));
      kernel.process([native[0].subarray(frame, frame + length), native[1].subarray(frame, frame + length)], output);
      predicted[0].set(output[2], frame); predicted[1].set(output[3], frame); frame += length;
      curve.push({ frame, predictedG: Number.isFinite(kernel.centerGain) ? kernel.centerGain : null });
      if (frame === boundaries[boundary]) { snapshots.set(frame, snapshot(frame)); boundary++; }
    }
    const errorRms = (a, b, first) => {
      let sum = 0; for (let index = first; index < a.length; index++) sum += (a[index] - b[index]) ** 2;
      return Math.sqrt(sum / (a.length - first));
    };
    temporal.nodeKernelPrediction = { scope: 'Node same production kernel replay of actual native source Float32; g and counter values are predictions, not observed render-thread state',
      curve, processedFrames: kernel.processedFrames,
      nativeStemDifferenceRms: predicted.map((data, index) => errorRms(data, native[index + 2], temporal.sampleRate)),
      windows: temporal.windows.map(window => {
        const first = Math.round(window.start * temporal.sampleRate), end = Math.round(window.end * temporal.sampleRate);
        const before = snapshots.get(first), after = snapshots.get(end), frames = end - first;
        return { ...window, frames, limitedRate: (after.limitedFrames - before.limitedFrames) / frames,
          guardRate: (after.guardFrames - before.guardFrames) / frames, predictedGStart: before.predictedG, predictedGEnd: after.predictedG };
      }) };
    assert.ok(result.configurations.length > 30);
    for (const configuration of result.configurations) assert.deepEqual(configuration, [1, 1, 'max', 'discrete']);
    const referenceAccuracy = result.rows.filter(row => row.referenceAccuracyRms);
    assert.equal(referenceAccuracy.length, 6, 'both rates validate the native reference at20/80/1000Hz');
    assert.ok(referenceAccuracy.every(row => row.referenceAccuracyRms.length === 2 && row.referenceAccuracyRms.every(error => error <= 2e-6)),
      'the independent native reference must satisfy the original electrical bound against formal response');
    const legacyReferenceAccuracy = result.rows.filter(row => row.legacyReferenceAccuracyRms !== undefined);
    assert.equal(legacyReferenceAccuracy.length, 2, 'both sample rates validate the formal legacy LFE reference');
    assert.ok(legacyReferenceAccuracy.every(row => row.legacyReferenceAccuracyRms <= 1e-6), 'the calibrated reference preserves the original LFE identity bound');
    for (const row of result.rows) {
      assert.equal(row.finite, true, `${row.rate}/${row.kind} remains finite`);
      if (row.kind === 'six') {
        assert.ok(row.identityError <= 1e-6, `native channel ${row.channel} preserves its ${row.channel === 3 ? 'formal legacy LFE transfer' : 'old native response'}`);
        assert.ok(row.crossfeedDb <= -80, `native channel ${row.channel} stays discrete`);
      } else {
        assert.ok(Math.max(...row.peaks) <= 10 ** (-1 / 20) + 1e-6);
        if (row.foldErrors) assert.ok(row.foldErrors.every(error => error <= 2e-6), `${row.kind} preserves electrical folds`);
        if (row.foldError !== undefined) assert.ok(row.foldError <= 2e-6);
        if (row.kind === 'mono' || row.kind === 'dualmono') assert.ok(row.rearRSSDb <= -30);
        if (row.kind.startsWith('hard-')) assert.ok(row.centerVsInputDb <= -60 && row.rearVsInputDb <= -60);
        if (row.kind === 'antiphase') assert.ok(row.centerVsInputDb <= -60 && Math.abs(row.sideLevelDb) <= .2,
          'antiphase low-frequency side content remains on the mains');
        if (row.kind === 'silence') assert.equal(Math.max(...row.peaks), 0);
        // Mono preserves the original raw LR4 criterion; the accepted stereo contract redirects25%.
        if (row.kind === 'mono' && row.frequency === 80) {
          assert.ok(Math.abs(row.bassGainDb + 6.020599913) <= .15);
          assert.ok(Math.abs(row.mainGainDb + 6.020599913) <= .15);
        }
        if (row.kind === 'dualmono' && row.frequency === 80) {
          assert.ok(Math.abs(row.bassGainDb - 20 * Math.log10(.125)) <= .15, 'stereo sub is25% of the LR4 lowpass');
          assert.ok(Math.abs(row.mainGainDb - 20 * Math.log10(.875)) <= .15, 'stereo mains retain75% of the lowpass');
        }
      }
    }
    for (const row of result.counters) {
      assert.ok(row.frames > 47000 && row.frames <= 48128);
      assert.ok(row.limitedRate < .001, 'ordinary -12dBFS inputs do not rely on sustained limiting');
      if (row.kind === 'quadrature') assert.equal(row.guardRate, 0, 'quadrature zero-crossings are not hardpan guards');
      if (row.kind === 'hard-left') assert.equal(row.guardRate, 1);
    }
    assert.equal(result.transitions.changes.length, 4);
    assert.ok(result.transitions.nativeRamp.settledError <= 1e-6, 'native six format ramp ends within 5ms plus observed quantum boundary');
    for (const row of result.renderer) {
      assert.equal(row.sourceChannels, 6); assert.equal(row.emitterNames.length, 6); assert.equal(row.finite, true);
      assert.ok(row.rms.every(value => value > 1e-6), 'direct native six reaches both ears through the actual residence renderer');
      assert.ok(row.legacyDifferenceRms.every(value => value <= 1e-5), 'native six retains the old room-rendered response');
    }
    for (const row of result.stressRows) {
      assert.equal(row.finite, true);
      assert.ok(Math.max(...row.peaks) <= 10 ** (-1 / 20) + 1e-6, 'native fullscale feed stress keeps the common samplepeak ceiling');
    }
    assert.equal(result.performanceRows.length, 9);
    for (const row of result.performanceRows) {
      assert.notEqual(row.p95ConservativeUpperMs, null, 'missing timer resolution cannot become zero processing cost');
      assert.ok(row.p95ConservativeUpperMs <= row.budgetMs, 'same-kernel browser-main p95 with clock-step margin respects min(.5ms,20% block duration)');
    }
    assert.equal(result.impulses.length, 3);
    for (const row of result.impulses) {
      assert.notEqual(row.addedBulkSamples, null, 'native impulse onset must be acquired');
      assert.ok(row.addedBulkSamples >= 0 && row.addedBulkSamples <= row.budgetFrames, 'native front bulk delay remains within one 128-frame quantum budget');
    }
    assert.equal(result.roomComparisons.length, 18, 'three poses compare all six approved mono/stereo stimuli');
    for (const row of result.roomComparisons) {
      assert.equal(row.sameGain, 1);
      assert.ok(Object.values(row.bands).every(band => band.candidate.finite && band.legacy.finite));
      assert.notEqual(row.bands.full.powerRatioDb, null, 'missing baseline ear power cannot pass');
      assert.ok(Math.abs(row.bands.full.powerRatioDb) <= 1, `${row.stimulus}/${row.pose}: room-output RMS level proxy stays within ±1dB`);
      assert.notEqual(row.bands.low20to125.powerRatioDb, null, 'missing low-band baseline cannot pass');
      assert.ok(Math.abs(row.bands.low20to125.powerRatioDb) <= 3, `${row.stimulus}/${row.pose}: room-output bass stays within ±3dB`);
      assert.ok(row.bands.full.candidate.peak.every(value => value < 10 ** (-1 / 20)), 'actual ear samplepeak stays below -1dBFS');
      if (row.stimulus.startsWith('hard-')) {
        assert.notEqual(row.midIldDifferenceDb, null);
        assert.ok(Math.abs(row.midIldDifferenceDb) <= 1, 'hardpan retains the legacy mid-band left/right level difference');
        assert.equal(row.sameMidIldSign, true, 'hardpan retains the legacy left/right direction at the same head yaw');
      }
      if (row.stimulus === 'antiphase') assert.ok(row.bands.low20to125.powerRatioDb >= -3, 'antiphase bass does not acquire a deeper room-output null');
      if (row.stimulus === 'dualmono') {
        assert.equal(row.tones.length, 10);
        for (const tone of row.tones) {
          assert.notEqual(tone.summedEarRatioDb, null, 'tone baseline must be measurable');
          assert.ok(Math.abs(tone.summedEarRatioDb) <= 3, 'an integrated RMS pass cannot hide an individual tone hole or peak');
          assert.notEqual(tone.predictionDifferenceDb, null);
          assert.ok(Math.abs(tone.predictionDifferenceDb) <= .05, 'summed-ear native tone remains within the frozen prediction diagnostic');
          assert.ok(tone.perEarPredictionDifferenceDb.every(value => value !== null && Math.abs(value) <= .10), 'per-ear prediction diagnostic remains within .10dB');
          if (row.pose[0] === 19.99 && tone.frequency === 503) assert.ok(tone.improvementDb >= 6, 'the central503Hz hole improves by at least6dB');
          if (row.pose[0] === 21.1 && tone.frequency === 733) assert.ok(tone.improvementDb >= 4, 'the turned733Hz hole improves by at least4dB');
        }
      }
    }
    const branches = result.branchIntervention;
    assert.ok(branches.roles.every(role => role.finite && role.rms.some(value => value > 1e-8)), 'actual front,center,sub interventions retain active roles');
    assert.ok(branches.stemRms.center > 1e-8 && branches.stemRms.redirectedBass > 1e-8);
    assert.ok(branches.reconstructionRms.every(value => value <= 1e-5), 'actual separate room branches reconstruct the full native sum');
    assert.equal(temporal.finite, true);
    assert.equal(temporal.nativeInternalG, null, 'no new product telemetry is mistaken for native g observation');
    assert.ok(temporal.sourcePeaks.every(value => value <= temporal.sourcePeakLimit + 1e-6));
    assert.ok(temporal.foldErrors.every(value => value <= 2e-6), 'smooth input changes retain the independent native allpass fold');
    assert.ok(temporal.redirectedBassReferenceError <= 2e-6, 'redirected bass follows a fixed quarter of the independent native LP4 mid');
    for (const window of temporal.windowMetrics) {
      assert.ok(window.earPeaks.every(value => value < 10 ** (-1 / 20)), 'coherence transition ear samplepeak retains the ordinary bound');
      assert.ok(window.feedPeaks.every(value => value <= 10 ** (-1 / 20) + 1e-6));
    }
    for (const band of ['low20to125', 'mid125to4000']) {
      const available = temporal.envelopes.filter(row => row.band === band && row.ratioDb !== null);
      assert.ok(available.length > 0, 'each temporal band needs applicable windows');
      assert.ok(available.every(row => Number.isFinite(row.ratioDb) && Math.abs(row.ratioDb) <= 3), '100ms summed-ear band power stays within ±3dB with20ms hops');
    }
    assert.equal(temporal.nodeKernelPrediction.processedFrames, temporal.frames);
    assert.ok(temporal.nodeKernelPrediction.nativeStemDifferenceRms.every(value => value <= 2e-6), 'Node prediction and actual native C/D remain separately measured but consistent');
    assert.ok(temporal.nodeKernelPrediction.windows.every(window => window.limitedRate < .001), 'normal source does not depend on peak protection');
    assert.ok(result.transitions.silence.every(row => row.peak === 0), '6→1 and input0 clear native LFE and diffusion tails');
  } finally {
    if (screenshotDirectory && result) await writeFile(join(screenshotDirectory, 'monitor-residence-upmix-native.json'), `${JSON.stringify(result)}\n`);
    await page?.close(); await sourceServer.close();
  }
});
