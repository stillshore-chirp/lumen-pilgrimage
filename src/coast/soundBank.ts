/** A bank belongs to a single world. Only files requested by this world are decoded. */
export class SoundBank {
  private readonly request = new AbortController();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly decoded = new Map<string, AudioBuffer>();

  constructor(private readonly context: BaseAudioContext, private readonly channels: 1 | 2 = 1) {}

  async load(names: readonly string[]): Promise<void> {
    const { signal } = this.request;
    signal.throwIfAborted();
    await Promise.all(names.map(name => {
      if (this.decoded.has(name)) return;
      const existing = this.pending.get(name);
      if (existing) return existing;
      const task = this.decode(name, signal).finally(() => this.pending.delete(name));
      this.pending.set(name, task);
      return task;
    }));
    signal.throwIfAborted();
  }

  get(name: string): AudioBuffer {
    const buffer = this.decoded.get(name);
    if (!buffer) throw new Error(`Sound is not ready: ${name}`);
    return buffer;
  }

  /** Equal-duration, separately faded contacts share a single lossless download. */
  split(name: string, count = 4): AudioBuffer[] {
    const source = this.get(name);
    const result: AudioBuffer[] = [];
    const data = source.getChannelData(0);
    for (let index = 0; index < count; index++) {
      const start = Math.round(source.length * index / count);
      const end = Math.round(source.length * (index + 1) / count);
      const part = this.context.createBuffer(1, end - start, source.sampleRate);
      part.copyToChannel(data.subarray(start, end), 0);
      result.push(part);
    }
    return result;
  }

  dispose(): void {
    this.request.abort();
    this.decoded.clear();
    this.pending.clear();
  }

  private async decode(name: string, signal: AbortSignal): Promise<void> {
    if (!/^[a-z][a-z0-9-]*$/.test(name)) throw new Error('Invalid sound identifier');
    const response = await fetch(`${import.meta.env?.BASE_URL ?? '/'}sound/${name}.flac`, { signal });
    if (!response.ok) throw new Error(`Could not load sound: ${name}`);
    const bytes = await response.arrayBuffer();
    signal.throwIfAborted();
    const buffer = await this.context.decodeAudioData(bytes);
    signal.throwIfAborted();
    if (buffer.numberOfChannels !== this.channels || buffer.duration < 0.05 || !Number.isFinite(buffer.duration)) {
      throw new Error(`Invalid sound: ${name}`);
    }
    this.decoded.set(name, buffer);
  }
}
