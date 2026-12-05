import { MathUtils, type Vector3 } from 'three';
import type { CoastMovement, CoastNavigation } from '../../CoastControls';
import type { CoastBirdCue } from '../../coastBirdCue';
import { REFRACTION_SHELF_HZ, thermalLowShelfDb, thermalRayLift } from '../../coastAcoustics';
import { connectExplorationOutput } from '../../explorationOutput';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from '../../explorationSound';
import type { CoastTimeOfDay } from '../coastAtmosphere';
import { createFootfall } from '../residence/residenceAudioSamples';
import { isMainDeckPaving } from './overlookDeck';
import { isOverlookStairTread, isUpperDeck, overlookDeckGround, overlookStairSupport } from './overlookUpperDeck';
import { DECK_LEVEL, type OverlookSurfaceHeight } from './overlookTerrain';

type SoundPoint = Readonly<{ x: number; y: number; z: number }>;
type RoadSection = { point: SoundPoint; length: number; interiorDistance?: number };
type Corridor = { points: readonly SoundPoint[]; weight: number; sections?: readonly RoadSection[]; playbackRate?: number; offsetSeconds?: number };
type TrafficVoice = {
  road: readonly RoadSection[];
  weight: number;
  panner: PannerNode;
  filter: BiquadFilterNode;
  atmosphere: BiquadFilterNode;
  level: GainNode;
};
type CricketVoice = {
  point: SoundPoint;
  filter: BiquadFilterNode;
  level: GainNode;
  patch: typeof CRICKET_PATCHES[number];
  nextCall: number;
  playing: boolean;
};

const ASSET_DIRECTORY = `${import.meta.env.BASE_URL}coast-overlook/`;
const BIRD_PHRASE_SECONDS = 2.5;
const BIRD_PHRASE_COUNT = 4;
// Source activity drops at night. The receiver-side spectrum follows propagation separately.
const TRAFFIC_GAIN = { day: 0.33, night: 0.18 };
const CRICKET_RECORDING_GAIN = 1.7;
const NOMINAL_MASTER_GAIN = 0.7;
const MIX_SOUNDS = ['traffic', 'insects', 'birds', 'footsteps'] as const;
type MixSound = typeof MIX_SOUNDS[number];
const FOOTSTEP_PROFILES = {
  deck: { material: 'stone', stride: 0.72, interval: 0.40, gain: 0.34, rate: 0.95 },
  stair: { material: 'stone', stride: 0.59, interval: 0.36, gain: 0.38, rate: 1.13 },
  path: { material: 'balcony', stride: 0.72, interval: 0.40, gain: 0.32, rate: 0.96 },
  ground: { material: 'balcony', stride: 0.66, interval: 0.39, gain: 0.25, rate: 0.80 },
} as const;
type FootstepSurface = keyof typeof FOOTSTEP_PROFILES;
type FootstepMaterial = typeof FOOTSTEP_PROFILES[FootstepSurface]['material'];
// The grass and scrub below the front railing. Each patch has its own slice of the field recording.
const CRICKET_PATCHES = [
  { x: 7, z: -35, clipStart: 2, firstCall: 0.06, rate: 1.00, gain: 0.96 },
  { x: -9, z: -31, clipStart: 12, firstCall: 0.48, rate: 0.95, gain: 0.70 },
  { x: 23, z: -31, clipStart: 22, firstCall: 0.96, rate: 1.04, gain: 0.68 },
  { x: -19, z: -46, clipStart: 32, firstCall: 1.74, rate: 1.07, gain: 0.50 },
  { x: 17, z: -49, clipStart: 42, firstCall: 2.42, rate: 0.98, gain: 0.73 },
];
const BIRD_PERCHES = [{ x: -41, z: -9 }, { x: 48, z: -31 }] as const;

function roadSections(points: readonly SoundPoint[]): RoadSection[] {
  return points.map((point, i) => {
    const previous = points[i - 1] ?? point;
    const next = points[i + 1] ?? point;
    const length = (Math.hypot(point.x - previous.x, point.z - previous.z)
      + Math.hypot(next.x - point.x, next.z - point.z)) * 0.5;
    return { point, length };
  }).filter(section => section.length > 0);
}

function spatialPanner(context: AudioContext, point: SoundPoint): PannerNode {
  const panner = context.createPanner();
  panner.panningModel = 'HRTF';
  panner.rolloffFactor = 0;
  panner.positionX.value = point.x;
  panner.positionY.value = point.y;
  panner.positionZ.value = point.z;
  return panner;
}

export function overlookFootstepSurface(x: number, z: number, footY: number, terrainY?: number): FootstepSurface {
  const stair = overlookStairSupport(x, z);
  if (isOverlookStairTread(x, z) && stair !== undefined && Math.abs(stair - footY) < 0.25) return 'stair';
  if ((isUpperDeck(x, z) && Math.abs(footY - overlookDeckGround(x, z)) < 0.10)
    || (isMainDeckPaving(x, z) && Math.abs(footY - DECK_LEVEL) < 0.10)) return 'deck';
  return terrainY !== undefined && Math.abs(terrainY - footY) < 0.08 ? 'ground' : 'path';
}

export class OverlookAudio {
  private readonly roads: { sections: readonly RoadSection[]; weight: number; playbackRate?: number; offsetSeconds?: number }[];
  private readonly request = new AbortController();
  private readonly traffic: TrafficVoice[] = [];
  private readonly crickets: CricketVoice[] = [];
  private context: AudioContext | undefined;
  private master: GainNode | undefined;
  private output: readonly AudioNode[] = [];
  private mixBuses: Record<MixSound, GainNode> | undefined;
  private trafficBus: GainNode | undefined;
  private insectBus: GainNode | undefined;
  private cricketBuffer: AudioBuffer | undefined;
  private birdBus: GainNode | undefined;
  private birdBuffer: AudioBuffer | undefined;
  private readonly birdPerches: PannerNode[] = [];
  private readonly footstepSamples = new Map<FootstepMaterial, readonly AudioBuffer[]>();
  private previousStep: { x: number; z: number; elapsed: number } | undefined;
  private stepTravel = 0;
  private lastFootstep = -Infinity;
  private stepIndex = 0;
  private pendingStart: Promise<void> | undefined;
  private mix = DEFAULT_EXPLORATION_MIX;
  private time: CoastTimeOfDay = 'day';
  private nextPropagation = 0;
  private nextBird = 0;
  private birdPhrase = -1;

  constructor(corridors: readonly Corridor[], private readonly heightAt: OverlookSurfaceHeight,
    private readonly sourceHeightAt?: OverlookSurfaceHeight,
    private readonly walkingSupport?: CoastNavigation['supportAt']) {
    for (const corridor of corridors) {
      if ((corridor.playbackRate !== undefined && (!Number.isFinite(corridor.playbackRate) || corridor.playbackRate <= 0))
        || (corridor.offsetSeconds !== undefined && (!Number.isFinite(corridor.offsetSeconds) || corridor.offsetSeconds < 0))) {
        throw new Error('Invalid traffic playback profile.');
      }
    }
    for (const corridor of corridors) for (const section of corridor.sections ?? []) {
      if (![section.point.x, section.point.y, section.point.z, section.length, section.interiorDistance ?? 0].every(Number.isFinite)
        || section.length <= 0 || (section.interiorDistance ?? 0) < 0) throw new Error('Invalid traffic sound path.');
    }
    this.roads = corridors
      .map(({ points, weight, sections, playbackRate, offsetSeconds }) => ({ sections: sections ?? roadSections(points), weight, playbackRate, offsetSeconds }))
      .filter(({ sections, weight }) => sections.length && weight > 0);
  }

  isRunning(): boolean {
    return Boolean(this.master && this.context?.state === 'running');
  }

  start(): Promise<void> {
    if (this.request.signal.aborted) return Promise.reject(new Error('OverlookAudio has been disposed'));
    try {
      this.context ??= new AudioContext({ latencyHint: 'interactive' });
      const context = this.context;
      // A gesture can unlock an earlier start that is still waiting on resume.
      const resume = context.state === 'running' ? Promise.resolve() : context.resume();
      if (this.pendingStart) return Promise.all([resume, this.pendingStart]).then(() => undefined);
      if (this.master) return resume;
      this.pendingStart = Promise.all([
        resume,
        this.load(context, 'distant-traffic.ogg'),
        this.load(context, 'hillside-crickets.ogg'),
        this.load(context, 'hillside-towhee-calls.ogg'),
      ]).then(([, traffic, crickets, birds]) => {
        if (this.request.signal.aborted) throw new Error('OverlookAudio is no longer active');
        this.beginLayers(context, traffic, crickets, birds);
      }).finally(() => { this.pendingStart = undefined; });
      return this.pendingStart;
    } catch (error) {
      return Promise.reject(error);
    }
  }

  setMix(mix: ExplorationMix): void {
    this.mix = mix;
    if (!this.master || !this.context || !this.mixBuses) return;
    const now = this.context.currentTime;
    this.master.gain.setTargetAtTime(mix.master * NOMINAL_MASTER_GAIN, now, 0.035);
    for (const sound of MIX_SOUNDS) {
      this.mixBuses[sound].gain.setTargetAtTime(explorationSoundGain(mix, sound), now, 0.035);
    }
  }

  setTimeOfDay(time: CoastTimeOfDay): void {
    if (this.time === time) return;
    this.time = time;
    this.nextPropagation = 0;
    const context = this.context;
    if (!context || !this.trafficBus || !this.insectBus || !this.birdBus) return;
    const now = context.currentTime;
    const night = time === 'night';
    this.trafficBus.gain.setTargetAtTime(TRAFFIC_GAIN[time], now, 0.65);
    this.insectBus.gain.setTargetAtTime(night ? 1 : 0, now, 0.24);
    this.birdBus.gain.setTargetAtTime(night ? 0 : 1, now, 0.22);
    if (night) {
      for (const cricket of this.crickets) {
        cricket.nextCall = now + cricket.patch.firstCall + 0.18 * Math.random();
      }
    }
    this.nextBird = now + 5 + 6 * Math.random();
  }

  update(position: Vector3, forward: Vector3, up: Vector3, elapsed: number, movement: CoastMovement,
    _birdCues: readonly CoastBirdCue[], grounded: boolean, navigationPosition: Vector3): void {
    const context = this.context;
    if (!context || context.state !== 'running') return;
    const listener = context.listener;
    listener.positionX.value = position.x;
    listener.positionY.value = position.y;
    listener.positionZ.value = position.z;
    listener.forwardX.value = forward.x;
    listener.forwardY.value = forward.y;
    listener.forwardZ.value = forward.z;
    listener.upX.value = up.x;
    listener.upY.value = up.y;
    listener.upZ.value = up.z;
    if (!this.mixBuses) return;
    const now = context.currentTime;
    this.updateFootsteps(context, this.mixBuses.footsteps, navigationPosition, elapsed, movement, grounded);
    if (now >= this.nextPropagation) {
      this.nextPropagation = now + 0.24;
      for (const voice of this.traffic) this.updateTraffic(voice, position, now);
      if (this.time === 'night') {
        for (const voice of this.crickets) this.updateCricketPropagation(voice, position, now);
      }
    }
    if (this.time === 'day' && now >= this.nextBird) this.playBird(context, position);
    const crickets = this.cricketBuffer;
    if (this.time === 'night' && crickets) {
      for (const voice of this.crickets) {
        if (!voice.playing && now >= voice.nextCall && voice.level.gain.value > 0.004) {
          this.playCricket(context, crickets, voice);
        }
      }
    }
  }

  dispose(): void {
    if (this.request.signal.aborted) return;
    this.request.abort();
    const context = this.context;
    this.context = undefined;
    this.master?.disconnect();
    for (const node of this.output) node.disconnect();
    this.output = [];
    if (this.mixBuses) for (const sound of MIX_SOUNDS) this.mixBuses[sound].disconnect();
    this.mixBuses = undefined;
    if (context && context.state !== 'closed') void context.close().catch(() => undefined);
    this.master = undefined;
    this.trafficBus = undefined;
    this.insectBus = undefined;
    this.cricketBuffer = undefined;
    this.birdBus = undefined;
    this.birdBuffer = undefined;
    this.traffic.length = 0;
    this.crickets.length = 0;
    this.birdPerches.length = 0;
    this.footstepSamples.clear();
  }

  private async load(context: AudioContext, file: string): Promise<AudioBuffer> {
    const response = await fetch(ASSET_DIRECTORY + file, { signal: this.request.signal });
    if (!response.ok) throw new Error(`Unable to load local overlook audio (${response.status})`);
    return context.decodeAudioData(await response.arrayBuffer());
  }

  private beginLayers(context: AudioContext, traffic: AudioBuffer, crickets: AudioBuffer, birds: AudioBuffer): void {
    // Validate the local source supports before allocating any output graph.
    // Road propagation continues to use the original regional height model.
    const cricketPoints = CRICKET_PATCHES.map(patch => this.sourcePoint(patch.x, patch.z, 0.4));
    const birdPoints = BIRD_PERCHES.map(perch => this.sourcePoint(perch.x, perch.z, 1.15));
    const night = this.time === 'night';
    const master = context.createGain();
    master.gain.value = this.mix.master * NOMINAL_MASTER_GAIN;
    this.output = connectExplorationOutput(context, master);
    const createMixBus = (sound: MixSound) => {
      const bus = context.createGain();
      bus.gain.value = explorationSoundGain(this.mix, sound);
      bus.connect(master);
      return bus;
    };
    const mixBuses = {
      traffic: createMixBus('traffic'),
      insects: createMixBus('insects'),
      birds: createMixBus('birds'),
      footsteps: createMixBus('footsteps'),
    };
    this.mixBuses = mixBuses;
    const trafficBus = context.createGain();
    trafficBus.gain.value = TRAFFIC_GAIN[this.time];
    trafficBus.connect(mixBuses.traffic);
    const insectBus = context.createGain();
    insectBus.gain.value = night ? 1 : 0;
    insectBus.connect(mixBuses.insects);
    const birdBus = context.createGain();
    birdBus.gain.value = night ? 0 : 1;
    birdBus.connect(mixBuses.birds);
    this.master = master;
    this.trafficBus = trafficBus;
    this.insectBus = insectBus;
    this.cricketBuffer = crickets;
    this.birdBus = birdBus;
    this.birdBuffer = birds;

    for (const [index, { sections, weight, playbackRate, offsetSeconds }] of this.roads.entries()) {
      const panner = spatialPanner(context, sections[0].point);
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1000;
      filter.Q.value = -3;
      const atmosphere = context.createBiquadFilter();
      atmosphere.type = 'lowshelf';
      atmosphere.frequency.value = REFRACTION_SHELF_HZ;
      const level = context.createGain();
      level.gain.value = 0;
      filter.connect(atmosphere).connect(level).connect(panner).connect(trafficBus);
      // The number of arrival voices must not progressively lower the sample pitch.
      // Explicit profiles retain each road's exposed stream and offset the bores.
      this.loop(context, traffic, filter, (offsetSeconds ?? index * 23.7) % traffic.duration,
        playbackRate ?? 1 - index * 0.011);
      this.traffic.push({ road: sections, weight, panner, filter, atmosphere, level });
    }

    for (const [index, patch] of CRICKET_PATCHES.entries()) {
      const point = cricketPoints[index];
      const panner = spatialPanner(context, point);
      const filter = context.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = -3;
      const level = context.createGain();
      level.gain.value = 0;
      filter.connect(level).connect(panner).connect(insectBus);
      const nextCall = night ? context.currentTime + patch.firstCall + 0.18 * Math.random() : Infinity;
      this.crickets.push({ point, patch, filter, level, nextCall, playing: false });
    }
    for (const point of birdPoints) {
      const panner = spatialPanner(context, point);
      panner.rolloffFactor = 1;
      panner.refDistance = 9;
      panner.connect(birdBus);
      this.birdPerches.push(panner);
    }
    this.nextBird = context.currentTime + 5 + 6 * Math.random();
  }

  private sourcePoint(x: number, z: number, aboveGround: number): SoundPoint {
    const ground = this.sourceHeightAt ? this.sourceHeightAt(x, z) : this.heightAt(x, z);
    if (ground === undefined || !Number.isFinite(ground)) throw new Error('Overlook audio source has no terrain support');
    return { x, y: ground + aboveGround, z };
  }

  private loop(
    context: AudioContext, buffer: AudioBuffer, output: AudioNode, offset: number, rate: number,
  ): void {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = rate;
    source.connect(output);
    source.start(0, offset);
  }

  private updateFootsteps(
    context: AudioContext, bus: GainNode, position: SoundPoint, elapsed: number,
    movement: CoastMovement, grounded: boolean,
  ): void {
    const previous = this.previousStep;
    const walking = grounded && (movement === 'walk' || movement === 'crouch')
      && explorationSoundGain(this.mix, 'footsteps') > 0;
    const { x, z } = position;
    this.previousStep = walking ? { x, z, elapsed } : undefined;
    if (!previous || !walking || elapsed <= previous.elapsed || elapsed - previous.elapsed > 0.26) {
      this.stepTravel = 0;
      return;
    }
    const dx = x - previous.x, dz = z - previous.z;
    const distance = Math.hypot(dx, dz);
    if (distance < 0.001 || distance > 1.4) {
      this.stepTravel = 0;
      return;
    }
    const crouching = movement === 'crouch';
    const footY = position.y - (crouching ? 1.15 : 1.65);
    const surface = overlookFootstepSurface(x, z, footY, this.sourceHeightAt?.(x, z));
    const { material, stride, interval, gain, rate } = FOOTSTEP_PROFILES[surface];
    this.stepTravel += distance;
    if (this.stepTravel < stride * (crouching ? 0.68 : 1) || elapsed - this.lastFootstep < interval) return;
    this.stepTravel = 0;
    this.lastFootstep = elapsed;

    const lateral = (this.stepIndex % 2 ? -0.15 : 0.15) / distance;
    const footX = x - dz * lateral, footZ = z + dx * lateral;
    const support = this.walkingSupport ? this.walkingSupport(footX, footZ, footY + 0.05)
      : this.sourceHeightAt?.(footX, footZ) ?? overlookDeckGround(footX, footZ);
    if (support === undefined) return;
    const point = { x: footX, y: support + 0.045, z: footZ };
    const panner = spatialPanner(context, point);
    panner.refDistance = 1.15;
    panner.rolloffFactor = 0.72;
    const level = context.createGain();
    level.gain.value = gain * (crouching ? 0.64 : 1);
    let samples = this.footstepSamples.get(material);
    if (!samples) {
      samples = [439, 887, 1237, 547, 2027].map(seed => createFootfall(context, material, seed));
      this.footstepSamples.set(material, samples);
    }
    const source = context.createBufferSource();
    source.buffer = samples[this.stepIndex % samples.length];
    source.playbackRate.value = rate * (0.96 + 0.08 * Math.random());
    source.connect(level).connect(panner).connect(bus);
    source.onended = () => {
      source.disconnect();
      level.disconnect();
      panner.disconnect();
    };
    source.start();
    this.stepIndex += 1;
  }

  private updateTraffic(voice: TrafficVoice, listener: SoundPoint, now: number): void {
    let power = 0;
    let x = 0, y = 0, z = 0;
    let cutoff = 0;
    let lowBand = 0;
    for (const { point, length, interiorDistance = 0 } of voice.road) {
      const horizontal = Math.hypot(point.x - listener.x, point.z - listener.z);
      const outsideDistance = Math.hypot(horizontal, point.y - listener.y);
      // The last real opening supplies arrival direction; the same manual
      // distance law follows the complete internal plus exterior route.
      // Panner rolloff is zero. This is a bounded point proxy, not a calibrated
      // tunnel-reflection/directivity model or an added internal low-pass.
      const distance = Math.max(100, outsideDistance + interiorDistance);
      const blocked = this.terrainScreen(listener, point, Math.max(100, outsideDistance), thermalRayLift(horizontal, this.time));
      // Sum acoustic power along the road; a long line loses about 3 dB per distance doubling.
      const contribution = length / distance ** 2 * Math.exp(-distance / 5500) * 0.075 ** blocked;
      power += contribution;
      x += contribution * point.x;
      y += contribution * point.y;
      z += contribution * point.z;
      cutoff += contribution * Math.max(210, 4300 / (1 + distance / 1250) ** 1.12 * 0.25 ** blocked);
      lowBand += contribution * thermalLowShelfDb(distance, this.time, 2300);
    }
    if (power <= 0) return;
    voice.panner.positionX.setTargetAtTime(x / power, now, 0.18);
    voice.panner.positionY.setTargetAtTime(y / power, now, 0.18);
    voice.panner.positionZ.setTargetAtTime(z / power, now, 0.18);
    voice.filter.frequency.setTargetAtTime(cutoff / power, now, 0.18);
    voice.atmosphere.gain.setTargetAtTime(lowBand / power, now, 0.25);
    voice.level.gain.setTargetAtTime(Math.min(0.65, 0.84 * Math.sqrt(460 * power * voice.weight)), now, 0.22);
  }

  private updateCricketPropagation(voice: CricketVoice, listener: SoundPoint, now: number): void {
    const { point, patch, filter, level } = voice;
    const distance = Math.hypot(point.x - listener.x, point.y - listener.y, point.z - listener.z);
    const screen = this.terrainScreen(listener, point, distance, 0, 8);
    const gain = (16 / Math.max(16, distance)) ** 1.3 * Math.exp(-distance / 150);
    level.gain.setTargetAtTime(CRICKET_RECORDING_GAIN * patch.gain * gain * MathUtils.lerp(1, 0.22, screen), now, 0.14);
    filter.frequency.setTargetAtTime(MathUtils.lerp(11000 / (1 + distance / 190), 2800, screen), now, 0.14);
  }

  private playCricket(context: AudioContext, buffer: AudioBuffer, voice: CricketVoice): void {
    const source = context.createBufferSource();
    const envelope = context.createGain();
    const rate = voice.patch.rate * (0.983 + 0.034 * Math.random());
    const offset = voice.patch.clipStart + 3.3 * Math.random();
    const duration = 1.7 + 2.5 * Math.random();
    const start = context.currentTime + 0.025;
    const end = start + duration / rate;
    source.buffer = buffer;
    source.playbackRate.value = rate;
    envelope.gain.setValueAtTime(0, start);
    envelope.gain.linearRampToValueAtTime(0.72 + 0.28 * Math.random(), start + 0.14);
    envelope.gain.setTargetAtTime(0, end - 0.36, 0.06);
    source.connect(envelope).connect(voice.filter);
    source.onended = () => {
      source.disconnect();
      envelope.disconnect();
      voice.playing = false;
    };
    source.start(start, offset, duration);
    voice.playing = true;
    voice.nextCall = end + 1.25 + 3.9 * Math.random();
  }

  private terrainScreen(listener: SoundPoint, source: SoundPoint, distance: number, rayLift: number, fullScreenHeight = 23): number {
    let obstruction = 0;
    // Finer sampling near the deck captures sudden rises in the land immediately below the listener.
    const samples = Math.ceil(10 + Math.sqrt(distance) * 0.6);
    for (let i = 1; i < samples; i += 1) {
      const fraction = (i / samples) ** 1.65;
      const x = MathUtils.lerp(listener.x, source.x, fraction);
      const z = MathUtils.lerp(listener.z, source.z, fraction);
      const y = MathUtils.lerp(listener.y, source.y, fraction) + 4 * rayLift * fraction * (1 - fraction);
      const ground = this.heightAt(x, z);
      if (ground !== undefined) obstruction = Math.max(obstruction, ground - y);
    }
    return MathUtils.smoothstep(obstruction, 1, fullScreenHeight);
  }

  private playBird(context: AudioContext, position: SoundPoint): void {
    const buffer = this.birdBuffer;
    if (!buffer) return;
    this.nextBird = context.currentTime + 23 + 24 * Math.random();
    const perch = this.birdPerches[Math.floor(Math.random() * this.birdPerches.length)];
    const distance = Math.hypot(perch.positionX.value - position.x, perch.positionY.value - position.y,
      perch.positionZ.value - position.z);
    if (distance > 95) return;
    this.birdPhrase = (this.birdPhrase + 1 + Math.floor(Math.random() * (BIRD_PHRASE_COUNT - 1))) % BIRD_PHRASE_COUNT;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.97 + 0.06 * Math.random();
    source.connect(perch);
    source.onended = () => source.disconnect();
    source.start(0, this.birdPhrase * BIRD_PHRASE_SECONDS, BIRD_PHRASE_SECONDS);
  }
}
