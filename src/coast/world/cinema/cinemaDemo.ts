import { SoundBank } from '../../soundBank';
import { CINEMA_PREVIEW_DURATION } from './cinemaPreview';
import { CINEMA_CHANNELS, CINEMA_SAMPLE_RATE, type CinemaAudioAsset, type CinemaObjectKey } from './cinemaProgram';

const rate = CINEMA_SAMPLE_RATE;
const bed = CINEMA_CHANNELS.slice(0, 12);
const movement: readonly CinemaObjectKey[] = [
  { sample: 5.6 * rate, position: [-13.31, 12.6125, -1.4], gainDb: 0 },
  { sample: 9.2 * rate, position: [13.31, 12.6125, -1.4], gainDb: 0 },
  { sample: 15.6 * rate, position: [6.655, 20.381, 14], gainDb: 0 },
  { sample: 19.3 * rate, position: [6.655, 20.381, 50], gainDb: 0 },
];

// Track, start (seconds), playback rate and gain. Use the same contact as the simple preview.
const cues = [
  [2, .6, 1, 1], [0, 5.6, 1.13, .65], [1, 10.6, 1.28, 1], [6, 20.6, .75, 1],
  [7, 21.5, .88, 1], [3, 22.3, .115, .3],
  [12, 6.8, 1, .8], [12, 7.6, 1.08, .8], [12, 8.4, 1.22, .8], [12, 15.6, 1.68, .8],
  [12, 16.5, 1.51, .8], [12, 17.4, 1.37, .8], [12, 18.4, 1.22, .8],
] as const;

/** Read arbitrary blocks, including seeks through tails, without restarting the cue. */
export function createCinemaDemo(context: BaseAudioContext): CinemaAudioAsset & { dispose(): void } {
  const bank = new SoundBank(context);
  return {
    durationSamples: CINEMA_PREVIEW_DURATION * rate,
    program: { bed, lfeGainDb: 0, objects: [{ keys: movement }] },
    dispose: () => bank.dispose(),
    async read(start, count) {
      await bank.load(['cue']);
      const buffer = bank.get('cue');
      const pcm = buffer.getChannelData(0);
      const tracks = Array.from({ length: bed.length + 1 }, () => new Float32Array(count));
      for (const [track, time, speed, gain] of cues) {
        const first = Math.round(time * rate) - start;
        const step = speed * buffer.sampleRate / rate;
        for (let i = Math.max(0, first); i < count; i++) {
          const offset = (i - first) * step;
          const j = Math.floor(offset);
          if (j >= pcm.length - 1) break;
          tracks[track][i] += (pcm[j] + (pcm[j + 1] - pcm[j]) * (offset - j)) * gain;
        }
      }
      return tracks;
    },
  };
}
