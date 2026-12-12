import type { Vector3 } from 'three';
import type { CoastBirdCue } from '../../coastBirdCue';
import type { CoastMovement } from '../../CoastControls';
import { connectExplorationOutput } from '../../explorationOutput';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from '../../explorationSound';
import { coastRandom } from '../../terrain';
import { HALL, siderealFloor } from './siderealLayout';

function fieldBuffer(ctx: AudioContext, index: number) {
  const seconds = 13 + index * 2;
  const buffer = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
  const data = buffer.getChannelData(0),
    random = coastRandom(5492 + index);
  let slow = 0,
    medium = 0;
  const low = 1 - Math.exp((-2 * Math.PI * 85) / ctx.sampleRate);
  const high = 1 - Math.exp((-2 * Math.PI * 1560) / ctx.sampleRate);
  for (let i = 0; i < data.length; i++) {
    const t = (i / data.length) * 2 * Math.PI;
    const n = random() * 2 - 1;
    slow += low * (n - slow);
    medium += high * (n - medium);
    const roll = 0.5 + 0.31 * Math.sin(t * 3 + index) + 0.16 * Math.sin(t * 7);
    const rip = Math.max(0, Math.sin(t * 11 + 1.91 * Math.sin(t * 4))) ** 4;
    const tone =
      Math.sin(t * seconds * 49 + Math.sin(3 * t) * 2) + 0.47 * Math.sin(t * seconds * 73 + 2 * Math.cos(t * 2));
    data[i] =
      index === 2
        ? 0.35 * slow + 0.042 * tone * (0.55 + roll)
        : slow * (0.45 + roll) + (0.068 + roll * 0.18 + 0.29 * rip) * (medium - slow) + 0.011 * n * rip;
  }
  return buffer;
}

function footSample(ctx: AudioContext, index: number) {
  const buffer = ctx.createBuffer(1, Math.ceil(0.29 * ctx.sampleRate), ctx.sampleRate);
  const data = buffer.getChannelData(0),
    random = coastRandom(1981 + index);
  let body = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate,
      noise = 2 * random() - 1;
    body += (noise - body) * 0.13;
    const strike = Math.exp(-t * 43) + 0.4 * Math.exp(-Math.abs(t - 0.064) * 68);
    data[i] = (0.19 * noise + 0.87 * body + 0.24 * Math.sin((1030 + index * 17) * t)) * strike;
  }
  return buffer;
}

function build(ctx: AudioContext) {
  const master = ctx.createGain(),
    water = ctx.createGain(),
    wind = ctx.createGain(),
    feet = ctx.createGain();
  connectExplorationOutput(ctx, master);
  for (const bus of [water, wind, feet]) bus.connect(master);
  const samples = [0, 1, 2, 3].map((i) => footSample(ctx, i));
  const room = ctx.createConvolver();
  const response = ctx.createBuffer(2, Math.ceil(ctx.sampleRate * 2.6), ctx.sampleRate);
  for (const channel of [0, 1]) {
    const data = response.getChannelData(channel),
      random = coastRandom(427 + channel);
    for (let i = Math.ceil(0.039 * ctx.sampleRate); i < data.length; i++) {
      data[i] = (random() * 2 - 1) * Math.exp((-i / ctx.sampleRate) * 2.95);
    }
  }
  room.buffer = response;
  const send = ctx.createGain();
  feet.connect(send).connect(room).connect(master);
  const voices = Array.from({ length: 4 }, (_, i) => {
    const source = ctx.createBufferSource(),
      filter = ctx.createBiquadFilter(),
      gain = ctx.createGain();
    const panner = ctx.createPanner(),
      position = HALL.sources[i];
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = i === 2 ? 88 : 18;
    panner.rolloffFactor = 0.91;
    if (position) {
      panner.positionX.value = position[0];
      panner.positionY.value = position[1];
      panner.positionZ.value = position[2];
    }
    gain.gain.value = 0;
    filter.type = 'lowpass';
    source.buffer = fieldBuffer(ctx, i);
    source.loop = true;
    source
      .connect(filter)
      .connect(gain)
      .connect(panner)
      .connect(i === 2 ? wind : water);
    source.start();
    return { source, gain, panner, filter };
  });
  return { master, water, wind, feet, samples, voices, send, room };
}

export class SiderealAudio {
  private ctx?: AudioContext;
  private graph?: ReturnType<typeof build>;
  private disposed = false;
  private mix = DEFAULT_EXPLORATION_MIX;
  private previous?: { x: number; z: number; seconds: number };
  private travel = 0;
  private steps = 0;
  private lastStep = -1;
  private nextUpdate = 0;

  isRunning() {
    return Boolean(this.graph && this.ctx?.state === 'running');
  }

  async start() {
    if (this.disposed) throw new Error('Scene closed');
    const ctx = (this.ctx ??= new AudioContext({ latencyHint: 'interactive' }));
    await ctx.resume();
    if (this.disposed || this.ctx !== ctx) return;
    this.graph ??= build(ctx);
    this.setMix(this.mix);
  }

  setMix(mix: ExplorationMix) {
    this.mix = mix;
    const graph = this.graph;
    if (!graph || !this.ctx) return;
    const now = this.ctx.currentTime;
    graph.master.gain.setTargetAtTime(mix.master * 0.78, now, 0.025);
    for (const kind of ['water', 'wind', 'footsteps'] as const) {
      const bus = kind === 'footsteps' ? graph.feet : graph[kind];
      bus.gain.setTargetAtTime(explorationSoundGain(mix, kind), now, 0.024);
    }
  }

  update(
    position: Vector3,
    forward: Vector3,
    up: Vector3,
    seconds: number,
    movement: CoastMovement,
    _cues: readonly CoastBirdCue[],
    grounded: boolean,
    nav: Vector3,
  ) {
    const g = this.graph,
      ctx = this.ctx;
    if (!ctx || !g || ctx.state !== 'running') return;
    const ear = ctx.listener,
      now = ctx.currentTime;
    ear.positionX.value = position.x;
    ear.positionY.value = position.y;
    ear.positionZ.value = position.z;
    ear.forwardX.value = forward.x;
    ear.forwardY.value = forward.y;
    ear.forwardZ.value = forward.z;
    ear.upX.value = up.x;
    ear.upY.value = up.y;
    ear.upZ.value = up.z;
    if (now >= this.nextUpdate) {
      this.nextUpdate = now + 0.044;
      // From the camera position to the inner railing the rumble draws nearer.
      // Only at the lip do the high-frequency tears overtake the stone reflections.
      const approach = Math.min(1, Math.max(0, position.z / HALL.front));
      const edge = Math.min(1, Math.max(0, (HALL.front + 1 - position.z) / 3.5));
      const outside = edge * edge * (3 - 2 * edge);
      const behind = Math.abs(position.x) > HALL.arch && position.z > HALL.pierBack;
      g.send.gain.setTargetAtTime(0.056 + 0.46 * (1 - outside), now, 0.08);
      const swell = 0.5 + 0.32 * Math.sin(seconds * 0.81) + 0.18 * Math.sin(seconds * 1.93);
      const turbulence = (0.36 + 0.25 * approach ** 3 + 0.43 * outside) * (0.78 + 0.36 * swell);
      const opening = 450 + 920 * approach ** 3 + 5800 * outside;
      g.voices.forEach(({ gain, filter, panner }, i) => {
        if (i === 3) {
          panner.positionX.value = position.x;
          panner.positionY.value = -12;
          panner.positionZ.value = position.z - 4;
        }
        let energy = behind ? 0.25 : turbulence;
        if (i === 2) energy = 0.32 + 0.18 * approach + 0.24 * outside;
        if (i === 3) energy = (0.8 + 0.36 * swell) * outside;
        gain.gain.setTargetAtTime(energy, now, 0.074);
        filter.frequency.setTargetAtTime(i === 2 ? 156 + 99 * outside : behind ? 370 : opening, now, 0.07);
      });
    }
    const last = this.previous;
    this.previous = { x: nav.x, z: nav.z, seconds };
    const floor = siderealFloor(nav.x, nav.z);
    const distance = last ? Math.hypot(nav.x - last.x, nav.z - last.z) : 0;
    if (
      !last ||
      seconds - last.seconds > 0.32 ||
      distance > 1.6 ||
      !grounded ||
      floor === undefined ||
      movement === 'flight' ||
      !explorationSoundGain(this.mix, 'footsteps')
    ) {
      this.travel = 0;
      return;
    }
    this.travel += distance;
    if (distance < 0.0001 || this.travel < 0.81 || now - this.lastStep < 0.18) return;
    this.lastStep = now;
    this.travel = 0;
    const src = ctx.createBufferSource(),
      pan = ctx.createPanner(),
      level = ctx.createGain();
    src.buffer = g.samples[this.steps++ % g.samples.length];
    level.gain.value = movement === 'crouch' ? 0.46 : 0.78;
    pan.positionX.value = nav.x + (this.steps % 2 ? 0.12 : -0.12) * -forward.z;
    pan.positionY.value = floor + 0.08;
    pan.positionZ.value = nav.z + (this.steps % 2 ? 0.12 : -0.12) * forward.x;
    src.connect(level).connect(pan).connect(g.feet);
    src.onended = () => {
      src.disconnect();
      level.disconnect();
      pan.disconnect();
    };
    src.start();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.graph?.voices.forEach(({ source }) => {
      source.stop();
      source.disconnect();
    });
    this.graph?.room.disconnect();
    this.graph = undefined;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = undefined;
  }
}
