import type { Vector3 } from 'three';
import type { CoastBirdCue } from '../../coastBirdCue';
import type { CoastMovement } from '../../CoastControls';
import { connectExplorationOutput } from '../../explorationOutput';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from '../../explorationSound';
import { coastRandom } from '../../terrain';
import { BELL, CHIME, CHIME_POSITION, floorFinish, interiorAt, street, townFloor } from './kasumiLayout';

function lapping(ctx: AudioContext, index: number) {
  const duration = 9 + index * 2;
  const water = index !== 2,
    random = coastRandom(801 + index);
  const buffer = ctx.createBuffer(1, ctx.sampleRate * duration, ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  let bass = 0,
    medium = 0,
    air = 0;
  for (let i = 0; i < samples.length; i++) {
    const t = i / ctx.sampleRate,
      f = (2 * Math.PI * t) / duration,
      n = random() * 2 - 1;
    bass += 0.032 * (n - bass);
    medium += 0.247 * (n - medium);
    air += 0.007 * (n - air);
    const lobe = 0.5 + 0.31 * Math.sin(f * 4 + 0.88 * Math.cos(f * 2)) + 0.19 * Math.sin(f * 7);
    const splash = Math.max(0, Math.cos(f * 11 + Math.sin(f * 7))) ** 4;
    samples[i] = water
      ? (0.056 + 0.23 * lobe) * bass + (0.022 + 0.052 * splash) * (medium - bass)
      : (0.18 + 0.38 * lobe) * air + 0.014 * (medium - bass);
  }
  // Short falling drops interrupt the continuous current at different times on each bank.
  if (water)
    for (let n = 0; n < duration * 11; n++) {
      const start = Math.floor(random() * samples.length),
        base = 403 + random() * 1170;
      const amplitude = 0.004 + 0.038 * random() ** 3;
      for (let j = 0; j < 0.112 * ctx.sampleRate; j++) {
        const t = j / ctx.sampleRate;
        samples[(start + j) % samples.length] +=
          amplitude * Math.sin(6.283 * base * (t + 2.2 * t * t)) * (1 - Math.exp(-t * 880)) * Math.exp(-t * 58);
      }
    }
  return buffer;
}

function strike(ctx: AudioContext, bronze: boolean) {
  const sample = ctx.createBuffer(1, ctx.sampleRate * (bronze ? 9 : 2), ctx.sampleRate);
  const data = sample.getChannelData(0),
    base = bronze ? 131.4 : 1542.5;
  const ratios = bronze ? [1, 1.007, 2.06, 2.76, 4.12, 5.33, 7.24] : [1, 1.004, 2.61, 3.39, 4.62];
  for (let j = 0; j < ratios.length; j++) {
    const decay = (bronze ? 0.69 : 3.81) * (1 + 0.22 * j * j),
      level = (bronze ? 0.164 : 0.041) / (1 + j * 0.63);
    for (let i = 0; i < data.length; i++) {
      const t = i / ctx.sampleRate;
      data[i] += level * Math.sin(t * 2 * Math.PI * base * ratios[j]) * Math.exp(-decay * t) * (1 - Math.exp(-t * 258));
    }
  }
  return sample;
}

function step(ctx: AudioContext, timber: boolean, index: number) {
  const sample = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.279), ctx.sampleRate);
  const data = sample.getChannelData(0),
    random = coastRandom(907 + index);
  let low = 0,
    mid = 0;
  for (let i = 0; i < data.length; i++) {
    const t = i / ctx.sampleRate,
      n = random() * 2 - 1;
    low += 0.064 * (n - low);
    mid += 0.43 * (n - mid);
    const heel = Math.exp(-t * (30 + index * 1.5)) * (1 - Math.exp(-t * 690));
    const toe = Math.exp(-Math.abs(t - (0.073 + index * 0.008)) * (40 + index * 3));
    const thump = Math.sin(6.283 * t * (95 + index * 3 - 140 * t));
    const ring = timber
      ? 0.102 * Math.sin(6.283 * t * (165 + index * 8)) + 0.026 * Math.sin(6.283 * t * 414)
      : 0.023 * Math.sin(6.283 * t * (629 + index * 22));
    data[i] = (0.64 * low + 0.128 * thump + ring) * heel + (0.21 * low + (timber ? 0.043 : 0.127) * mid) * toe;
  }
  return sample;
}

function build(ctx: AudioContext) {
  const master = ctx.createGain(),
    water = ctx.createGain(),
    wind = ctx.createGain(),
    feet = ctx.createGain();
  connectExplorationOutput(ctx, master);
  for (const bus of [water, wind, feet]) bus.connect(master);
  const echo = ctx.createDelay(0.2),
    returnLevel = ctx.createGain();
  echo.delayTime.value = 0.071;
  feet.connect(echo).connect(returnLevel).connect(master);
  const voices = [0, 1, 2].map((i) => {
    const source = ctx.createBufferSource(),
      filter = ctx.createBiquadFilter(),
      gain = ctx.createGain(),
      pan = ctx.createPanner();
    source.buffer = lapping(ctx, i);
    source.loop = true;
    pan.refDistance = i === 2 ? 13 : 9;
    filter.type = 'lowpass';
    filter.Q.value = 0.42;
    gain.gain.value = 0;
    source
      .connect(filter)
      .connect(gain)
      .connect(pan)
      .connect(i === 2 ? wind : water);
    source.start();
    return { source, filter, gain, pan };
  });
  const notes = [BELL, CHIME].map((h, i) => {
    const pan = ctx.createPanner(),
      sample = strike(ctx, i === 0),
      filter = ctx.createBiquadFilter();
    pan.positionX.value = i === 0 ? h.x + h.depth * 0.5 : CHIME_POSITION.x;
    pan.positionY.value = street(h.s) + (i === 0 ? 15.5 : CHIME_POSITION.height);
    pan.positionZ.value = i === 0 ? -h.s : -CHIME_POSITION.s;
    pan.refDistance = i === 0 ? 31 : 6;
    pan.distanceModel = 'inverse';
    filter.Q.value = 0.38;
    filter.connect(pan).connect(wind);
    return { sample, filter, next: ctx.currentTime + (i === 0 ? 1.14 : 0.51) };
  });
  const steps = [false, true].map((timber) => Array.from({ length: 4 }, (_, i) => step(ctx, timber, i)));
  return { water, wind, feet, master, notes, steps, voices, returnLevel };
}

export class KasumiAudio {
  private ctx?: AudioContext;
  private graph?: ReturnType<typeof build>;
  private disposed = false;
  private mix = DEFAULT_EXPLORATION_MIX;
  private previous?: { x: number; z: number; seconds: number };
  private travel = 0;
  private steps = 0;
  private lastStep = -1;
  private nextUpdate = 0;
  private night = false;
  private readonly random = coastRandom(661);
  setTimeOfDay(value: 'day' | 'night') {
    this.night = value === 'night';
  }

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

      const s = -position.z;
      const h = interiorAt(position.x, s);
      const depth = h ? (h.side ? h.side * (position.x - h.x) : s - h.s) : 0;
      const absorbed = h ? Math.min(1, Math.min(depth, h.through ? h.depth - depth : Infinity) / 2.7) : 0;
      g.returnLevel.gain.setTargetAtTime(0.072 + 0.23 * absorbed, now, 0.08);
      g.voices.forEach(({ gain, filter, pan }, i) => {
        const wind = i === 2;
        pan.positionX.value = wind ? position.x - 6 : i === 0 ? -5 : 3;
        pan.positionY.value = wind ? position.y + 7 : 0.46;
        pan.positionZ.value = wind ? position.z + 4 : -Math.min(166, s + (i === 0 ? -9 : 10));
        const level = wind ? (this.night ? 0.62 : 0.82) : 0.81;
        gain.gain.setTargetAtTime(level * (1 - absorbed * 0.73), now, 0.092);
        filter.frequency.setTargetAtTime((wind ? 1790 : 5300) * (1 - absorbed * 0.85), now, 0.087);
      });
      g.notes.forEach((note, i) => {
        note.filter.frequency.setTargetAtTime(6200 - absorbed * 4920, now, 0.15);
        if (now < note.next) return;
        const sound = ctx.createBufferSource();
        sound.buffer = note.sample;
        sound.playbackRate.value = i === 0 ? 1 : 0.91 + this.random() * 0.18;
        sound.connect(note.filter);
        sound.onended = () => sound.disconnect();
        sound.start();
        note.next =
          now +
          (i === 0
            ? (this.night ? 34 : 23) + 9 * this.random()
            : this.random() < 0.24
              ? 0.27
              : 3.7 + 6.4 * this.random());
      });
    }
    const last = this.previous;
    this.previous = { x: nav.x, z: nav.z, seconds };
    const floor = townFloor(nav.x, nav.z);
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
    if (distance < 0.0001 || this.travel < (movement === 'crouch' ? 0.65 : 1.09) || now - this.lastStep < 0.276) return;
    this.lastStep = now;
    this.travel = 0;
    const src = ctx.createBufferSource(),
      pan = ctx.createPanner(),
      level = ctx.createGain();
    src.buffer = g.steps[floorFinish(nav.x, nav.z) === 'wood' ? 1 : 0][this.steps++ % 4];
    level.gain.value = (movement === 'crouch' ? 0.38 : 0.69) * (0.86 + this.random() * 0.19);
    src.playbackRate.value = 0.93 + 0.12 * this.random();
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
    this.graph?.returnLevel.disconnect();
    this.graph = undefined;
    void this.ctx?.close().catch(() => undefined);
    this.ctx = undefined;
  }
}
