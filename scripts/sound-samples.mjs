import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

/** Decode the actual distributed lossless asset for signal assertions, without audio playback. */
export function samples(name) {
  const file = fileURLToPath(new URL(`../public/sound/${name}.flac`, import.meta.url));
  const pcm = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-f', 'f32le', '-'], {
    maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return new Float32Array(pcm.buffer, pcm.byteOffset, pcm.length / 4);
}

export function energyOf(data) {
  return data.reduce((total, sample) => total + sample * sample, 0);
}

export function brightnessOf(data) {
  let differences = 0;
  for (let i = 1; i < data.length; i++) differences += (data[i] - data[i - 1]) ** 2;
  return differences / energyOf(data);
}
