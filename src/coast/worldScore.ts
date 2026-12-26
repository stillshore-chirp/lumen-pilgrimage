import type { ExplorationWorldId } from './coastDestinations';
import { connectExplorationOutput } from './explorationOutput';
import { SoundBank } from './soundBank';

// The lake has its own positional, manually operated koto transport.
const scores: Partial<Record<ExplorationWorldId, string>> = {
  coast: 'horizon', overlook: 'lanterns', residence: 'loft', cinema: 'overture',
  atrium: 'arcade', sidereal: 'orbit', kasumi: 'bridges',
};

/** Opt-in stereo music. Its download and autoplay state are independent of spatial effects. */
export class WorldScore {
  private session?: { context: AudioContext; output: GainNode; bank: SoundBank; source?: AudioBufferSourceNode };
  private level = 0;
  private screened = false;
  private readonly name?: string;

  constructor(world: ExplorationWorldId) { this.name = scores[world]; }

  get available(): boolean { return Boolean(this.name); }
  get running(): boolean { return Boolean(this.session?.source && this.session.context.state === 'running'); }

  mix(level: number, screened: boolean): void {
    if (this.screened === screened && this.level === level) return;
    this.level = level;
    this.screened = screened;
    if (this.session) {
      const { output, context } = this.session;
      output.gain.setTargetAtTime(screened ? 0 : level, context.currentTime, screened ? 0.008 : 0.12);
    }
  }

  async start(): Promise<void> {
    const name = this.name;
    if (!name || this.running) return;
    if (!this.session) {
      const context = new AudioContext({ latencyHint: 'playback' });
      const output = context.createGain();
      output.gain.value = this.screened ? 0 : this.level;
      connectExplorationOutput(context, output);
      this.session = { context, output, bank: new SoundBank(context, 2) };
    }
    const session = this.session;
    const { context, output, bank } = session;
    await Promise.all([context.resume(), bank.load([name])]);
    if (this.session !== session || session.source) return;
    const buffer = bank.get(name);
    const schedule = (pause: number) => {
      if (this.session !== session) return;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(output);
      source.onended = () => {
        source.disconnect();
        // Leave room for the environment between complete performances.
        schedule(45 + Math.random() * 60);
      };
      source.start(context.currentTime + pause);
      session.source = source;
    };
    schedule(0);
  }

  stop(): void {
    if (!this.session) return;
    const { context, bank, source, output } = this.session;
    this.session = undefined;
    bank.dispose();
    if (source) {
      source.onended = null;
      output.gain.setTargetAtTime(0, context.currentTime, 0.008);
      source.stop(context.currentTime + 0.06);
    }
    const close = () => { void context.close().catch(() => undefined); };
    if (source && context.state === 'running') setTimeout(close, 80);
    else close();
  }
}
