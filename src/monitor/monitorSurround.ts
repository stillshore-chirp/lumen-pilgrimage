// @ts-expect-error The Node test runner needs the explicit extension for native TypeScript loading.
import { MONITOR_SURROUND_PROCESSOR_SOURCE } from './monitorSurroundProcessor.ts';

export interface MonitorSurroundState {
  readonly phase: 'pending' | 'ready' | 'fallback';
  readonly inputChannels: number | null;
  readonly reason?: 'unsupported' | 'module' | 'processor' | 'transition';
}

export interface MonitorSurroundLegacy {
  readonly layout: GainNode;
  readonly splitter: ChannelSplitterNode;
  readonly lowpass: BiquadFilterNode;
}

export interface MonitorSurroundAttach {
  valid(): boolean;
  finish(): void;
}

export interface MonitorSurroundRouting {
  read(): MonitorSurroundState;
  available(): boolean;
  retry(): void;
  dispose(): void;
}

const modules = new WeakMap<AudioContext, Promise<void>>();

function loadModule(context: AudioContext): Promise<void> {
  const existing = modules.get(context);
  if (existing) return existing;
  let url: string;
  try { url = URL.createObjectURL(new Blob([MONITOR_SURROUND_PROCESSOR_SOURCE], { type: 'application/javascript' })); }
  catch { return Promise.reject(new Error('Surround module unavailable')); }
  let loading: Promise<void>;
  try { loading = context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)); }
  catch { URL.revokeObjectURL(url); return Promise.reject(new Error('Surround module unavailable')); }
  modules.set(context, loading);
  void loading.catch(() => { if (modules.get(context) === loading) modules.delete(context); });
  return loading;
}

function createLegacy(context: AudioContext, source: AudioNode, outputs: readonly AudioNode[]): MonitorSurroundLegacy {
  const owned: AudioNode[] = [];
  try {
    const layout = context.createGain(); owned.push(layout);
    const splitter = context.createChannelSplitter(6); owned.push(splitter);
    const lowpass = context.createBiquadFilter(); owned.push(lowpass);
    layout.channelCount = 6; layout.channelCountMode = 'explicit'; layout.channelInterpretation = 'speakers';
    lowpass.type = 'lowpass'; lowpass.frequency.value = 120; lowpass.Q.value = Math.SQRT1_2;
    layout.connect(splitter);
    outputs.forEach((output, channel) => {
      if (channel === 3) splitter.connect(lowpass, channel).connect(output);
      else splitter.connect(output, channel);
    });
    source.connect(layout);
    return { layout, splitter, lowpass };
  } catch {
    owned.forEach(node => node.disconnect());
    throw new Error('Surround fallback unavailable');
  }
}

/** Own only channel processing. The world retains spatialization and the caller its media and levels. */
export function createMonitorSurroundRouting(context: AudioContext, source: AudioNode,
  outputs: readonly AudioNode[], initial: MonitorSurroundLegacy, onUnavailable: () => void = () => {},
  beforeAttach: (signal: AbortSignal) => MonitorSurroundAttach | null | Promise<MonitorSurroundAttach | null>
    = () => ({ valid: () => true, finish: () => {} })): MonitorSurroundRouting {
  let legacy: MonitorSurroundLegacy | null = initial;
  let node: AudioWorkletNode | null = null;
  let splitter: ChannelSplitterNode | null = null;
  let disposed = false;
  const lifetime = new AbortController();
  let preparing = false;
  const active = () => !disposed && context.state !== 'closed';
  let state: MonitorSurroundState = { phase: 'fallback', inputChannels: null, reason: 'unsupported' };
  const detachLegacy = () => {
    if (!legacy) return;
    source.disconnect(legacy.layout);
    legacy.layout.disconnect(); legacy.splitter.disconnect(); legacy.lowpass.disconnect(); legacy = null;
  };
  const detachWorklet = () => {
    if (!node) return;
    source.disconnect(node);
    node.removeEventListener('processorerror', failed);
    node.port.onmessage = null;
    node.port.postMessage({ type: 'dispose' });
    node.port.close();
    node.disconnect(); splitter?.disconnect(); node = null; splitter = null;
  };
  const fallback = (reason: 'module' | 'processor') => {
    detachWorklet();
    if (!legacy && !disposed) {
      try { legacy = createLegacy(context, source, outputs); }
      catch { onUnavailable(); }
    }
    state = { phase: 'fallback', inputChannels: null, reason };
  };
  const failed = () => { if (!disposed) fallback('processor'); };
  const retry = () => {
    if (disposed || preparing || node || !context.audioWorklet || typeof AudioWorkletNode !== 'function') return;
    preparing = true;
    state = { phase: 'pending', inputChannels: null };
    void loadModule(context).then(async () => {
      if (!active()) return;
      const prepared = beforeAttach(lifetime.signal);
      // A proven-silent ticket must splice in this microtask, before an awaiting UI enables master audio.
      const ticket = prepared && 'then' in prepared ? await prepared : prepared;
      if (!active()) { ticket?.finish(); return; }
      if (!ticket || !ticket.valid()) {
        ticket?.finish();
        state = { phase: 'fallback', inputChannels: null, reason: 'transition' };
        return;
      }
      let created: AudioWorkletNode | null = null;
      let split: ChannelSplitterNode | null = null;
      try {
        created = new AudioWorkletNode(context, 'monitor-surround', {
          numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [6],
          channelCountMode: 'max', channelInterpretation: 'discrete',
        });
        split = context.createChannelSplitter(6);
        split.channelCount = 6; split.channelCountMode = 'explicit'; split.channelInterpretation = 'discrete';
        created.connect(split);
        outputs.forEach((output, channel) => split!.connect(output, channel));
        source.connect(created);
        node = created; splitter = split;
        node.addEventListener('processorerror', failed);
        node.port.onmessage = event => {
          const data = event.data;
          if (disposed || node !== created || data?.type !== 'format' || !Number.isInteger(data.channels) || data.channels < 0) return;
          const count = data.channels as number;
          if (state.phase === 'ready' && state.inputChannels === count) return;
          state = { phase: 'ready', inputChannels: count,
            ...(![0, 1, 2, 6].includes(count) ? { reason: 'unsupported' as const } : {}) };
        };
        detachLegacy();
        state = { phase: 'ready', inputChannels: null };
      } catch {
        if (created && node !== created) {
          created.port.postMessage({ type: 'dispose' }); created.port.close(); created.disconnect(); split?.disconnect();
        }
        fallback('module');
      } finally { ticket.finish(); }
    }).catch(() => { if (!disposed) fallback('module'); }).finally(() => { preparing = false; });
  };
  retry();
  return {
    read: () => state,
    available: () => legacy !== null || node !== null,
    retry,
    dispose() { if (disposed) return; disposed = true; lifetime.abort(); detachWorklet(); detachLegacy(); },
  };
}

export function describeMonitorSurround(state: MonitorSurroundState | null): string {
  if (!state) return '自動拡張なし。現在のスピーカー配線で再生します。';
  if (state.phase === 'pending') return '自動拡張を準備しています。準備中は元のスピーカー配線で再生します。';
  if (state.reason === 'transition') return '自動拡張への切替を保留しました。音響を選び直すか、音声を開始すると再試行します。';
  if (state.phase === 'fallback') return '自動拡張なし。この環境では元のスピーカー配線で再生します。';
  if (state.reason === 'unsupported') return 'この入力形式は自動拡張の対象外です。元の6出力の配線規則で再生します。';
  if (state.inputChannels === 1) return 'モノラル音声を前方中心に再生し、弱い拡散と低域を各スピーカーへ送ります。';
  if (state.inputChannels === 2) return 'ステレオの前方定位を保ち、共通成分・弱い拡散・低域を各スピーカーへ送ります。';
  if (state.inputChannels === 6) return '到着した5.1chの各チャンネルを対応するスピーカーへ送ります。';
  return '自動拡張の入力音声を確認しています。';
}
