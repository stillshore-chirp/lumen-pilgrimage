import { coastRandom, smoothstep } from '../../terrain';
import { RESIDENCE_ROOMS } from './residencePlan';

/** The sound covers the motion that just started, even across a dropped frame. */
export function doorSampleOffset(before: number, direction: number, duration: number): number {
  return (direction > 0 ? before : 1 - before) * duration;
}

const SAMPLE_RATE = 24_000;
const TAU = 2 * Math.PI;

type RoomResponse = { size: readonly [number, number, number]; decay: number; damping: number; send: number };

function roomResponse(roomId: string, absorption: number, damping: number, send: number): RoomResponse {
  const room = RESIDENCE_ROOMS.find(room => room.id === roomId)!;
  const [west, south, east, north] = room.rectangles[0];
  const w = east - west;
  const h = room.ceiling!;
  const d = north - south;
  // Effective mid-band absorption includes furniture and open circulation paths.
  const decay = (0.161 * w * h * d) / (2 * (w * h + w * d + h * d) * absorption);
  return { size: [w, h, d], decay, damping, send };
}

export const RESIDENCE_ROOM_RESPONSES: readonly RoomResponse[] = [
  roomResponse('LD', 0.245, 0.47, 0.43),
  roomResponse('01', 0.32, 0.56, 0.31),
  roomResponse('03', 0.35, 0.58, 0.28),
  roomResponse('FO', 0.145, 0.31, 0.52),
  roomResponse('BA', 0.10, 0.20, 0.61),
  roomResponse('04', 0.45, 0.75, 0.23),
  roomResponse('05', 0.39, 0.66, 0.26),
];

function coefficient(cutoff: number, rate = SAMPLE_RATE): number {
  return 1 - Math.exp(-TAU * cutoff / rate);
}

export function createRoomImpulse(context: BaseAudioContext, profile: RoomResponse, seed: number): AudioBuffer {
  const { size, decay, damping } = profile;
  const [width, , depth] = size;
  // Web Audio convolution requires the impulse response to use its context's sample rate.
  const rate = context.sampleRate;
  const buffer = context.createBuffer(2, Math.ceil(rate * (decay + 0.035)), rate);
  const source = [width * 0.35, 0.75, depth * 0.40];
  const diffuseGain = 0.67 / Math.sqrt(rate * decay * 0.074);
  const lowBand = coefficient(720, rate);
  const highBand = coefficient(6_200, rate);
  const mixing = 0.013 + Math.hypot(...size) / 343;
  for (let channel = 0; channel < 2; channel += 1) {
    const random = coastRandom(seed + channel * 71);
    const data = buffer.getChannelData(channel);
    const ear = [width * 0.58 + (channel === 0 ? -0.085 : 0.085), 1.65, depth * 0.55];
    const direct = Math.hypot(...ear.map((value, axis) => value - source[axis]));
    let low = 0;
    let high = 0;
    for (let i = 0; i < data.length; i += 1) {
      const time = i / rate;
      const noise = random() * 2 - 1;
      low += (noise - low) * lowBand;
      high += (noise - high) * highBand;
      const tail = smoothstep(mixing * 0.38, mixing, time) * Math.exp(-Math.log(1000) * time / decay);
      const bright = (high - low) * Math.exp(-Math.log(1000) * damping * time / decay);
      data[i] = (low + bright * 0.48) * tail * diffuseGain;
    }

    // Mirror sources across floor, ceiling and each wall, with a weaker return from each
    // opposite face. Material damping spreads each arrival over a fraction of a millisecond.
    const reflection = 0.67 - damping * 0.35;
    const tapRate = coefficient(5_600 - damping * 5_000, rate);
    for (const [axis, length] of size.entries()) {
      const coordinate = source[axis];
      const images = [-coordinate, 2 * length - coordinate, coordinate - 2 * length, coordinate + 2 * length];
      for (const [order, mirrored] of images.entries()) {
        const image = source.slice();
        image[axis] = mirrored;
        const traveled = Math.hypot(...ear.map((value, index) => value - image[index]));
        const delay = (traveled - direct) / 343;
        const strength = reflection ** (order < 2 ? 1 : 2) * direct / traveled;
        const sample = Math.round(delay * rate);
        for (let i = 0; i < Math.ceil(rate * 0.001); i += 1) {
          data[sample + i] += strength * tapRate * (1 - tapRate) ** i;
        }
      }
    }
  }
  return buffer;
}
