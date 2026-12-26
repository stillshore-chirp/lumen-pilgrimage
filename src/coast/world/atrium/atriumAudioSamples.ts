import { coastRandom } from '../../terrain';
import { ATRIUM_ROOM_DECAY } from './atriumAcoustics';

const TAU = 2 * Math.PI;

function coefficient(cutoff: number, sampleRate: number): number {
  return 1 - Math.exp(-TAU * cutoff / sampleRate);
}

export function createAtriumRoomTail(
  context: BaseAudioContext, seed: number, room: keyof typeof ATRIUM_ROOM_DECAY,
): AudioBuffer {
  const sampleRate = context.sampleRate;
  const rt60 = ATRIUM_ROOM_DECAY[room];
  const buffer = context.createBuffer(2, Math.ceil(sampleRate * (rt60 + 0.14)), sampleRate);
  const sheltered = room === 'sheltered';
  const onset = sheltered ? 0.016 : 0.029;
  const diffusion = sheltered ? 0.016 : 0.035;
  const lowCoefficient = coefficient(710, sampleRate);
  const highCoefficient = coefficient(sheltered ? 4_200 : 6_300, sampleRate);
  const decay = Math.log(1_000) / rt60;
  for (let channel = 0; channel < buffer.numberOfChannels; channel += 1) {
    const random = coastRandom(seed + channel * 97);
    const data = buffer.getChannelData(channel);
    let low = 0;
    let high = 0;
    let energy = 0;
    for (let i = Math.ceil(sampleRate * onset); i < data.length; i += 1) {
      const time = i / sampleRate - onset;
      const noise = random() * 2 - 1;
      low += (noise - low) * lowCoefficient;
      high += (noise - high) * highCoefficient;
      const rise = Math.min(1, time / diffusion);
      const release = Math.min(1, (data.length - 1 - i) / (0.04 * sampleRate));
      const lowTail = low * 0.64 * Math.exp(-decay * time);
      const highTail = (high - low) * 0.36 * Math.exp(-decay * 1.75 * time);
      const sample = (lowTail + highTail) * rise * release;
      data[i] = sample;
      energy += sample * sample;
    }
    // Both responses have comparable total energy before the live wet/dry mix.
    const gain = (sheltered ? 0.46 : 0.62) / Math.sqrt(energy);
    for (let i = 0; i < data.length; i += 1) data[i] *= gain;
  }
  return buffer;
}
