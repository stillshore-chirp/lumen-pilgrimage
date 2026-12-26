import { SoundBank } from './soundBank';
import { DEFAULT_EXPLORATION_MIX, explorationSoundGain, type ExplorationMix } from './explorationSound';
import { groundEyeHeight, type CoastMovement } from './CoastControls';
import {
  coastBedrock, coastTrailDistance, coastWaterLevel, groundHeight, groundSlope, type CoastPoint,
} from './terrain';

type Contact = 'sand' | 'gravel' | 'leaves' | 'wade' | 'stroke' | 'bubbles' | 'splash';
export type ContactBuffers = Map<Contact, readonly AudioBuffer[]>;
type ContactSound = 'water' | 'footsteps';
type ContactVoice = {
  panner: PannerNode;
  gain: GainNode;
  next: number;
  hit?: { source: AudioBufferSourceNode; sound: ContactSound; strength: number };
};

const CONTACTS: Record<Contact, number> = {
  sand: 0.68, gravel: 0.56, leaves: 0.62, wade: 0.44, stroke: 0.36, bubbles: 0.31, splash: 0.44,
};

function contactSound(contact: Contact): ContactSound {
  return contact === 'sand' || contact === 'gravel' || contact === 'leaves' ? 'footsteps' : 'water';
}

/** Short contacts follow actual displacement and stay at their world position through each hit. */
export class CoastFoley {
  private readonly context: AudioContext;
  private readonly bank: SoundBank;
  private readonly lastContact = new Map<Contact, number>();
  private readonly voices: ContactVoice[] = [];
  private readonly send: GainNode;
  private previous: (CoastPoint & { movement: CoastMovement; elapsed: number; grounded?: boolean }) | undefined;
  private traveled = 0;
  private side = 1;
  private mix = DEFAULT_EXPLORATION_MIX;

  constructor(context: AudioContext, output: AudioNode, reflections: AudioNode,
    private readonly buffers: ContactBuffers = new Map()) {
    this.context = context;
    this.bank = new SoundBank(context);
    this.send = context.createGain();
    this.send.gain.value = 0.35;
    this.send.connect(reflections);
    for (let index = 0; index < 3; index += 1) {
      const panner = context.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 0.75;
      panner.rolloffFactor = 0.65;
      const gain = context.createGain();
      gain.connect(panner).connect(output);
      gain.connect(this.send);
      this.voices.push({ gain, panner, next: 0 });
    }
  }

  async load(): Promise<void> {
    const contacts = Object.keys(CONTACTS) as Contact[];
    await Promise.all(contacts.map(async contact => {
      if (this.buffers.has(contact)) return;
      await this.bank.load([contact]);
      const count = contact === 'stroke' || contact === 'splash' ? 3 : 4;
      this.buffers.set(contact, this.bank.split(contact, count));
    }));
  }

  setMix(mix: ExplorationMix): void {
    this.mix = mix;
    const now = this.context.currentTime;
    for (const voice of this.voices) {
      if (!voice.hit) continue;
      const { sound, strength } = voice.hit;
      const target = strength * explorationSoundGain(mix, sound);
      voice.gain.gain.setTargetAtTime(target, now, 0.035);
    }
  }

  update(listener: CoastPoint, listenerSurface: number, movement: CoastMovement, elapsed: number, now: number,
    grounded?: boolean, navigationPosition = listener): void {
    const swimming = movement === 'swim' || movement === 'dive';
    const position = swimming || movement === 'flight' ? listener : navigationPosition;
    const previous = this.previous;
    this.previous = { ...position, movement, elapsed, grounded };
    if (!previous || movement === 'flight') return;
    const dx = position.x - previous.x;
    const dz = position.z - previous.z;
    const dy = position.y - previous.y;
    const horizontal = Math.hypot(dx, dz);
    const elapsedDelta = elapsed - previous.elapsed;
    if (horizontal > 3.4 || Math.abs(dy) > 2.8 || elapsedDelta <= 0 || elapsedDelta > 0.32) {
      this.traveled = 0;
      return;
    }
    const surface = movement === 'wade' && position !== listener
      ? coastWaterLevel(position.x, position.z) : listenerSurface;
    if (movement !== previous.movement) {
      this.traveled = 0;
      if (movement === 'dive') this.play('bubbles', position.x, position.y + 0.24, position.z, now);
      else if (movement === 'swim' || (movement === 'wade' && previous.movement === 'flight')) {
        this.play('splash', position.x, surface + 0.17, position.z, now);
      }
    }

    const floor = groundHeight(position.x, position.z);
    const supported = grounded !== undefined
      ? grounded && previous.grounded !== false
      : Math.abs(position.y - groundEyeHeight(movement) - floor) <= 0.16;
    if (!swimming && !supported) {
      this.traveled = 0;
      return;
    }
    const distance = movement === 'dive' ? Math.hypot(horizontal, dy * 0.6) : horizontal;
    if (distance < 0.016) return;
    this.traveled += distance;
    const strideSeconds = swimming ? 0.57 : movement === 'wade' ? 0.41 : 0.31;
    const stride = Math.max(swimming ? 1.18 : 0.82, distance / elapsedDelta * strideSeconds);
    if (this.traveled < stride) return;
    this.traveled %= stride;

    let contact: Contact;
    if (movement === 'dive') contact = 'bubbles';
    else if (movement === 'swim') contact = 'stroke';
    else if (movement === 'wade') contact = 'wade';
    else if (coastBedrock(position.x, position.z) > 0.45 || groundSlope(position.x, position.z, 0.7) > 0.58) {
      contact = 'gravel';
    } else if (position.z > 143 && floor > 9) contact = 'leaves';
    else contact = coastTrailDistance(position.x, position.z) < 1.7 ? 'gravel' : 'sand';

    this.side *= -1;
    const lateral = horizontal > 0.018 ? this.side * (swimming ? 0.4 : 0.19) / horizontal : 0;
    const y = movement === 'dive' ? position.y - 0.42 : swimming || movement === 'wade' ? surface + 0.16 : floor + 0.1;
    this.play(contact, position.x - dz * lateral, y, position.z + dx * lateral, now);
  }

  dispose(): void {
    for (const voice of this.voices) {
      if (voice.hit) {
        const { source } = voice.hit;
        source.onended = null;
        source.stop();
        source.disconnect();
        voice.hit = undefined;
      }
      voice.panner.disconnect();
      voice.gain.disconnect();
    }
    this.send.disconnect();
    this.bank.dispose();
  }

  private play(contact: Contact, x: number, y: number, z: number, now: number): void {
    const sound = contactSound(contact);
    const channelGain = explorationSoundGain(this.mix, sound);
    if (channelGain === 0) return;
    const voice = this.voices.find(candidate => !candidate.hit && candidate.next <= now);
    if (!voice) return;
    const samples = this.buffers.get(contact);
    if (!samples) return;
    const previous = this.lastContact.get(contact) ?? -1;
    const index = (previous + 1 + Math.floor(Math.random() * (samples.length - 1))) % samples.length;
    this.lastContact.set(contact, index);
    const buffer = samples[index];
    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.89 + Math.random() * 0.25;
    voice.panner.positionX.setValueAtTime(x, now);
    voice.panner.positionY.setValueAtTime(y, now);
    voice.panner.positionZ.setValueAtTime(z, now);
    const strength = CONTACTS[contact] * (0.82 + Math.random() * 0.18);
    voice.gain.gain.setValueAtTime(strength * channelGain, now);
    source.connect(voice.gain);
    voice.hit = { source, sound, strength };
    voice.next = now + buffer.duration / source.playbackRate.value + 0.04;
    source.onended = () => {
      source.disconnect();
      voice.hit = undefined;
    };
    source.start(now);
  }
}
