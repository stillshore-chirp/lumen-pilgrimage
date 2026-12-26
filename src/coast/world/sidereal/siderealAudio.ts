import type { Vector3 } from 'three';
import type { CoastBirdCue } from '../../coastBirdCue';
import type { CoastMovement } from '../../CoastControls';
import { connectExplorationOutput } from '../../explorationOutput';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from '../../explorationSound';
import { SoundBank } from '../../soundBank';
import { coastRandom } from '../../terrain';
import { HALL, siderealFloor } from './siderealLayout';

const LOOPS = ['shear', 'wake', 'tide', 'slip', 'pressure'] as const;

function build(ctx: AudioContext, bank: SoundBank) {
  const master = ctx.createGain(),
    water = ctx.createGain(),
    wind = ctx.createGain(),
    feet = ctx.createGain();
  connectExplorationOutput(ctx, master);
  for (const bus of [water, wind, feet]) bus.connect(master);
  const samples = bank.split('stone');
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
  const voices = LOOPS.map((name, i) => {
    const source = ctx.createBufferSource(),
      filter = ctx.createBiquadFilter(),
      gain = ctx.createGain();
    const panner = ctx.createPanner(),
      position = HALL.sources[name === 'pressure' ? 2 : i];
    panner.panningModel = 'equalpower';
    panner.distanceModel = 'inverse';
    panner.refDistance = name === 'tide' || name === 'pressure' ? 88 : 18;
    panner.rolloffFactor = 0.91;
    if (position) {
      panner.positionX.value = position[0];
      panner.positionY.value = position[1];
      panner.positionZ.value = position[2];
    }
    gain.gain.value = 0;
    filter.type = 'lowpass';
    source.buffer = bank.get(name);
    source.loop = true;
    source
      .connect(filter)
      .connect(gain)
      .connect(panner)
      .connect(name === 'shear' || name === 'wake' ? water : wind);
    source.start();
    return { name, source, gain, panner, filter };
  });
  return { master, water, wind, feet, samples, voices, send, room };
}

export class SiderealAudio {
  private ctx?: AudioContext;
  private bank?: SoundBank;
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
    const bank = (this.bank ??= new SoundBank(ctx));
    await Promise.all([ctx.resume(), bank.load([...LOOPS, 'stone'])]);
    if (this.disposed || this.ctx !== ctx) return;
    this.graph ??= build(ctx, bank);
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
      g.voices.forEach(({ name, gain, filter, panner }) => {
        let energy = behind ? 0.22 : turbulence * 0.78;
        let cutoff = behind ? 370 : opening;
        if (name === 'slip') {
          panner.positionX.value = position.x;
          panner.positionY.value = -12;
          panner.positionZ.value = position.z - 4;
          energy = (0.48 + 0.22 * swell) * outside;
        } else if (name === 'tide') {
          energy = 0.32 + 0.18 * approach + 0.24 * outside;
          cutoff = 156 + 99 * outside;
        } else if (name === 'pressure') {
          // The faster moving resonances share the distant source of the sub-bass.
          energy = 0.68 + 0.32 * approach + 0.38 * outside;
          cutoff = behind ? 310 : 710 + 1310 * outside;
        }
        gain.gain.setTargetAtTime(energy, now, 0.074);
        filter.frequency.setTargetAtTime(cutoff, now, 0.07);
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
    this.bank?.dispose();
    this.bank = undefined;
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
