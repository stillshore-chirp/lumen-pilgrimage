import type { SoundBank } from '../../soundBank';
import { coastRandom, type CoastPoint } from '../../terrain';
import type { ResidenceApplianceAudioSource } from './residenceAppliances';
import { createResidencePropagationDelay } from './residencePropagationDelay';

type Point = Readonly<CoastPoint>;
type ApplianceKind = ResidenceApplianceAudioSource['kind'];
type SoundPath = (listener: Point, source: Point) => {
  gain: number; cutoff: number; arrival: Point; diffuseGain: number; delay?: number;
};

const loopLevels: Record<ApplianceKind, number> = { water: .30, washer: .30, microwave: .16 };
const quietGain = .0008;
const motors = { water: 'tap', washer: 'washer', microwave: 'oven' } as const;

export function equipmentSounds(sources: readonly ResidenceApplianceAudioSource[]): string[] {
  return sources.flatMap(({ kind }) => kind === 'water' ? [motors.water]
    : [motors[kind], kind === 'microwave' ? 'done' : 'chime']);
}

function createVoice(context: BaseAudioContext, dry: AudioNode, wet: AudioNode) {
  const filter = context.createBiquadFilter();
  filter.type = 'lowpass';
  filter.Q.value = -.75;
  const operating = context.createGain();
  operating.gain.value = 0;
  const propagation = createResidencePropagationDelay(context, filter);
  operating.connect(propagation.input);
  const direct = context.createGain();
  const diffuse = context.createGain();
  direct.gain.value = 0;
  diffuse.gain.value = 0;
  const panner = context.createPanner();
  panner.panningModel = 'HRTF';
  panner.rolloffFactor = 0;
  filter.connect(direct).connect(panner).connect(dry);
  filter.connect(diffuse).connect(wet);
  return { filter, direct, diffuse, panner, operating, propagation, loop: undefined as AudioBufferSourceNode | undefined,
    tones: new Set<AudioBufferSourceNode>(), idleSince: undefined as number | undefined };
}

type Voice = ReturnType<typeof createVoice>;

function release(voice: Voice): void {
  if (voice.loop) {
    voice.loop.stop();
    voice.loop.disconnect();
  }
  for (const tone of voice.tones) {
    tone.onended = null;
    tone.stop();
    tone.disconnect();
  }
  voice.tones.clear();
  voice.operating.disconnect();
  voice.propagation.dispose();
  voice.filter.disconnect();
  voice.direct.disconnect();
  voice.diffuse.disconnect();
  voice.panner.disconnect();
}

export function createResidenceApplianceAudio(context: BaseAudioContext, dry: AudioNode, wet: AudioNode,
  sources: readonly ResidenceApplianceAudioSource[], bank: SoundBank) {
  const emitters = sources.map(source => ({ source, completed: source.completionCount?.() ?? 0,
    voice: undefined as Voice | undefined }));
  const random = coastRandom(4687);

  return {
    update(listener: Point, path: SoundPath): void {
      const time = context.currentTime;
      for (const emitter of emitters) {
        const { source } = emitter;
        const completed = source.completionCount?.() ?? 0;
        const chime = completed !== emitter.completed;
        emitter.completed = completed;
        const level = source.level();
        if (level === 0 && !chime && !emitter.voice) continue;
        const route = path(listener, source.position);
        const audible = Math.max(route.gain, route.diffuseGain) > quietGain;
        if (!emitter.voice && !audible) continue;
        const fresh = !emitter.voice;
        const voice = emitter.voice ??= createVoice(context, dry, wet);
        voice.propagation.update(route.delay ?? 0, time);
        const { x, y, z } = route.arrival;
        if (fresh) {
          voice.panner.positionX.value = x;
          voice.panner.positionY.value = y;
          voice.panner.positionZ.value = z;
          voice.filter.frequency.value = route.cutoff;
        } else {
          voice.panner.positionX.setTargetAtTime(x, time, .06);
          voice.panner.positionY.setTargetAtTime(y, time, .06);
          voice.panner.positionZ.setTargetAtTime(z, time, .06);
          voice.filter.frequency.setTargetAtTime(route.cutoff, time, .08);
        }
        voice.direct.gain.setTargetAtTime(route.gain, time, .07);
        voice.diffuse.gain.setTargetAtTime(route.diffuseGain * .76, time, .09);
        if (audible && level > 0 && !voice.loop) {
          const buffer = bank.get(motors[source.kind]);
          const loop = context.createBufferSource();
          loop.buffer = buffer;
          loop.loop = true;
          loop.connect(voice.operating);
          loop.start(time, random() * buffer.duration);
          voice.loop = loop;
        }
        if (audible && chime) {
          const buffer = source.kind === 'water' ? undefined : bank.get(source.kind === 'microwave' ? 'done' : 'chime');
          if (buffer) {
            const tone = context.createBufferSource();
            tone.buffer = buffer;
            tone.connect(voice.propagation.input);
            voice.tones.add(tone);
            tone.onended = () => { tone.disconnect(); voice.tones.delete(tone); };
            tone.start(time + .05);
          }
        }
        voice.operating.gain.setTargetAtTime(audible ? loopLevels[source.kind] * level : 0, time, .066);
        if (voice.loop && source.kind === 'washer' && level > 0) {
          voice.loop.playbackRate.setTargetAtTime(.62 + level * .92, time, .14);
        }
        if (audible && (level > 0 || voice.tones.size > 0)) {
          voice.idleSince = undefined;
        } else {
          voice.idleSince ??= time;
          if (time - voice.idleSince > .35) {
            release(voice);
            emitter.voice = undefined;
          }
        }
      }
    },
    dispose(): void {
      for (const emitter of emitters) {
        if (emitter.voice) release(emitter.voice);
        emitter.voice = undefined;
      }
    },
  };
}
