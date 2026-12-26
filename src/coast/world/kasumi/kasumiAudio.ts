import type { Vector3 } from 'three';
import type { CoastBirdCue } from '../../coastBirdCue';
import type { CoastMovement } from '../../CoastControls';
import { connectExplorationOutput } from '../../explorationOutput';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from '../../explorationSound';
import { SoundBank } from '../../soundBank';
import { coastRandom } from '../../terrain';
import { BELL, CHIME, CHIME_POSITION, floorFinish, interiorAt, street, townFloor } from './kasumiLayout';

const SOUNDS = ['canal', 'harbour', 'breeze', 'bell', 'glass', 'cedar', 'stone'] as const;

function build(ctx: AudioContext, bank: SoundBank) {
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
    source.buffer = bank.get(SOUNDS[i]);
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
      sample = bank.get(i === 0 ? 'bell' : 'glass'),
      filter = ctx.createBiquadFilter();
    pan.positionX.value = i === 0 ? h.x + h.depth * 0.5 : CHIME_POSITION.x;
    pan.positionY.value = street(h.s) + (i === 0 ? 15.5 : CHIME_POSITION.height);
    pan.positionZ.value = i === 0 ? -h.s : -CHIME_POSITION.s;
    pan.refDistance = i === 0 ? 31 : 6;
    pan.distanceModel = 'inverse';
    filter.Q.value = 0.38;
    const level = ctx.createGain();
    level.gain.value = i === 0 ? 2.2 : 1.65;
    filter.connect(level).connect(pan).connect(wind);
    return { sample, filter, next: ctx.currentTime + (i === 0 ? 1.14 : 0.51) };
  });
  const steps = [bank.split('stone'), bank.split('cedar')];
  return { water, wind, feet, master, notes, steps, voices, returnLevel };
}

export class KasumiAudio {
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
    const bank = (this.bank ??= new SoundBank(ctx));
    await Promise.all([ctx.resume(), bank.load(SOUNDS)]);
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
        const level = wind ? (this.night ? 0.62 : 0.82) : i === 0 ? 0.25 : 0.65;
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
    this.bank?.dispose();
    this.bank = undefined;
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
