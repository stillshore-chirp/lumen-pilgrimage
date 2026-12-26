// PCM codec retained for historical comparison tests. No production export.
export function encodePcm24(samples, sampleRate, seed = 0x6b6f746f) {
  const wav = Buffer.alloc(44 + samples.length * 3);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length - 8, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(sampleRate, 24); wav.writeUInt32LE(sampleRate * 3, 28);
  wav.writeUInt16LE(3, 32); wav.writeUInt16LE(24, 34); wav.write('data', 36);
  wav.writeUInt32LE(samples.length * 3, 40);
  let state = seed >>> 0;
  const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 0x100000000; };
  for (let i = 0; i < samples.length; i += 1) {
    if (!Number.isFinite(samples[i]) || Math.abs(samples[i]) > 0.99) throw new RangeError('Production PCM needs finite samples and headroom.');
    const quantized = Math.round(samples[i] * 8388608 + random() - random());
    wav.writeIntLE(quantized, 44 + i * 3, 3);
  }
  return wav;
}

export function decodePcm24(wav) {
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt16LE(20) !== 1
    || wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 24 || wav.toString('ascii', 36, 40) !== 'data') {
    throw new Error('Unexpected production WAV header.');
  }
  const frames = wav.readUInt32LE(40) / 3;
  if (!Number.isInteger(frames) || wav.length !== 44 + frames * 3) throw new Error('Unexpected production WAV size.');
  return { sampleRate: wav.readUInt32LE(24), samples: Float32Array.from({ length: frames }, (_, i) => wav.readIntLE(44 + i * 3, 3) / 8388608) };
}
