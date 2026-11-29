export const MONITOR_TARGET_FRAME_RATE = 60;

const counterNames = ['frames', 'framesEncoded', 'framesSent', 'framesReceived', 'framesDecoded', 'framesDropped',
  'packetsSent', 'totalEncodeTime', 'totalPacketSendDelay', 'jitterBufferDelay', 'jitterBufferTargetDelay',
  'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'totalProcessingDelay', 'totalDecodeTime',
  'freezeCount', 'totalFreezesDuration'] as const;
type CounterName = typeof counterNames[number];
type Counter = { id: string; timestamp: number; type: string } & Partial<Record<CounterName, number>>;
export type MonitorVideoSnapshot = {
  counters: Counter[];
  width?: number;
  height?: number;
  qualityLimitation?: 'none' | 'cpu' | 'bandwidth' | 'other';
};
export type MonitorSurfaceFrames = {
  renderedFrames: number;
  videoFrames?: number;
  uploadFrames: number;
  timestamp: number;
  surface: 'floating' | 'television';
  freshness: 'video-frame-callback' | 'unavailable';
};
export type MonitorVideoMeasurement = {
  durationMs: number;
  captureFps?: number;
  encodedFps?: number;
  sentFps?: number;
  receivedFps?: number;
  decodedFps?: number;
  droppedFps?: number;
  presentedFps?: number;
  presentationFrames?: number;
  presentationDurationMs?: number;
  renderedFps?: number;
  suppliedFps?: number;
  uploadFps?: number;
  surfaceDurationMs?: number;
  surfaceFreshness?: MonitorSurfaceFrames['freshness'];
  playbackPresentedFps?: number;
  playbackDroppedFps?: number;
  playbackQualityScope?: 'visible-dom' | 'unavailable-hidden-dom';
  surface?: MonitorSurfaceFrames['surface'];
  width?: number;
  height?: number;
  qualityLimitation?: MonitorVideoSnapshot['qualityLimitation'];
  encodeMs?: number;
  packetSendWaitMs?: number;
  jitterBufferMs?: number;
  jitterBufferTargetMs?: number;
  jitterBufferMinimumMs?: number;
  receiveToDecodeMs?: number;
  decodeMs?: number;
  freezeCount?: number;
  freezeDurationMs?: number;
  timingSamples?: number;
  timingSampleLimit?: number;
  frameIntervalSamples?: number;
  frameIntervalP50Ms?: number;
  frameIntervalP95Ms?: number;
  frameIntervalMaxMs?: number;
  callbackGapMaxMs?: number;
  captureToDisplaySamples?: number;
  captureToDisplayEstimateP50Ms?: number;
  captureToDisplayEstimateP95Ms?: number;
  captureToDisplayEstimateMaxMs?: number;
  captureToDisplayGrowthMsPerSecond?: number;
  receiveToDisplaySamples?: number;
  receiveToDisplayP95Ms?: number;
  frameProcessingSamples?: number;
  frameProcessingP95Ms?: number;
  missedVideoFrameCallbacks?: number;
  mediaTimeRegressions?: number;
};

type VideoStat = RTCStats & Partial<Record<CounterName, number>> & {
  kind?: string;
  frameWidth?: number;
  frameHeight?: number;
  width?: number;
  height?: number;
  qualityLimitationReason?: string;
};

/** Keep only numeric pipeline inputs; SDP, ICE addresses and track labels never leave getStats. */
export function monitorVideoSnapshot(report: RTCStatsReport): MonitorVideoSnapshot {
  const snapshot: MonitorVideoSnapshot = { counters: [] };
  report.forEach((value: VideoStat) => {
    if (value.kind !== 'video' || !['media-source', 'outbound-rtp', 'inbound-rtp'].includes(value.type)) return;
    const counter: Counter = { id: value.id, type: value.type, timestamp: value.timestamp };
    for (const name of counterNames) {
      const count = value[name];
      if (typeof count === 'number' && Number.isFinite(count) && count >= 0) counter[name] = count;
    }
    snapshot.counters.push(counter);
    snapshot.width = value.frameWidth ?? value.width ?? snapshot.width;
    snapshot.height = value.frameHeight ?? value.height ?? snapshot.height;
    const reason = value.qualityLimitationReason;
    if (reason === 'none' || reason === 'cpu' || reason === 'bandwidth' || reason === 'other') snapshot.qualityLimitation = reason;
  });
  return snapshot;
}

export function monitorVideoRates(before: MonitorVideoSnapshot, after: MonitorVideoSnapshot): MonitorVideoMeasurement {
  const result: MonitorVideoMeasurement = { durationMs: 0, width: after.width, height: after.height, qualityLimitation: after.qualityLimitation };
  const fields = [
    ['media-source', 'frames', 'captureFps'], ['outbound-rtp', 'framesEncoded', 'encodedFps'],
    ['outbound-rtp', 'framesSent', 'sentFps'], ['inbound-rtp', 'framesReceived', 'receivedFps'],
    ['inbound-rtp', 'framesDecoded', 'decodedFps'], ['inbound-rtp', 'framesDropped', 'droppedFps'],
  ] as const;
  for (const [type, counter, field] of fields) {
    let total: number | undefined;
    for (const end of after.counters.filter(row => row.type === type)) {
      const start = before.counters.find(row => row.id === end.id && row.type === type);
      const elapsed = start ? end.timestamp - start.timestamp : 0;
      const first = start?.[counter];
      const last = end[counter];
      if (elapsed <= 0 || first === undefined || last === undefined || last < first) continue;
      total = (total ?? 0) + (last - first) * 1000 / elapsed;
      result.durationMs = Math.max(result.durationMs, elapsed);
    }
    if (total !== undefined) result[field] = total;
  }
  const delays = [
    ['outbound-rtp', 'totalEncodeTime', 'framesEncoded', 'encodeMs'],
    ['outbound-rtp', 'totalPacketSendDelay', 'packetsSent', 'packetSendWaitMs'],
    ['inbound-rtp', 'jitterBufferDelay', 'jitterBufferEmittedCount', 'jitterBufferMs'],
    ['inbound-rtp', 'jitterBufferTargetDelay', 'jitterBufferEmittedCount', 'jitterBufferTargetMs'],
    ['inbound-rtp', 'jitterBufferMinimumDelay', 'jitterBufferEmittedCount', 'jitterBufferMinimumMs'],
    ['inbound-rtp', 'totalProcessingDelay', 'framesDecoded', 'receiveToDecodeMs'],
    ['inbound-rtp', 'totalDecodeTime', 'framesDecoded', 'decodeMs'],
  ] as const;
  const delta = (start: Counter, end: Counter, name: CounterName): number | undefined => {
    const first = start[name], last = end[name];
    return first !== undefined && last !== undefined && Number.isFinite(first) && Number.isFinite(last)
      && first >= 0 && last >= first ? last - first : undefined;
  };
  for (const [type, numerator, denominator, field] of delays) {
    let seconds = 0, count = 0;
    for (const end of after.counters.filter(row => row.type === type)) {
      const start = before.counters.find(row => row.id === end.id && row.type === type);
      if (!start || end.timestamp <= start.timestamp) continue;
      const elapsed = delta(start, end, numerator), emitted = delta(start, end, denominator);
      if (elapsed === undefined || emitted === undefined || emitted <= 0) continue;
      seconds += elapsed;
      count += emitted;
    }
    if (count > 0) result[field] = seconds * 1000 / count;
  }
  for (const [counter, field, multiplier] of [
    ['freezeCount', 'freezeCount', 1], ['totalFreezesDuration', 'freezeDurationMs', 1000],
  ] as const) {
    let total: number | undefined;
    for (const end of after.counters.filter(row => row.type === 'inbound-rtp')) {
      const start = before.counters.find(row => row.id === end.id && row.type === end.type);
      if (!start || end.timestamp <= start.timestamp) continue;
      const value = delta(start, end, counter);
      if (value !== undefined) total = (total ?? 0) + value * multiplier;
    }
    if (total !== undefined) result[field] = total;
  }
  return result;
}

// All per-frame clocks remain local to this bounded observation. Only aggregates leave it.
class VideoTimingObservation {
  private readonly limit = 4096;
  private readonly intervals: number[] = [];
  private readonly captureAges: number[] = [];
  private readonly receiveAges: number[] = [];
  private readonly processing: number[] = [];
  private previous: { now: number; presentation: number; frames: number; media?: number } | undefined;
  private firstAge: { presentation: number; age: number } | undefined;
  private lastAge: { presentation: number; age: number } | undefined;
  private samples = 0;
  private gap: number | undefined;
  private missed = 0;
  private regressions = 0;
  private mediaComparisons = 0;

  observe(now: number, frame: VideoFrameCallbackMetadata): void {
    if (!Number.isFinite(now) || !Number.isFinite(frame.presentationTime) || !Number.isFinite(frame.presentedFrames)) return;
    const previous = this.previous;
    if (previous) {
      const interval = frame.presentationTime - previous.presentation;
      if (interval > 0 && this.intervals.length < this.limit) this.intervals.push(interval);
      if (now >= previous.now) this.gap = Math.max(this.gap ?? 0, now - previous.now);
      if (frame.presentedFrames > previous.frames) this.missed += Math.max(0, frame.presentedFrames - previous.frames - 1);
      if (Number.isFinite(frame.mediaTime) && previous.media !== undefined) {
        ++this.mediaComparisons;
        if (frame.mediaTime < previous.media) ++this.regressions;
      }
    }
    this.previous = { now, presentation: frame.presentationTime, frames: frame.presentedFrames,
      media: Number.isFinite(frame.mediaTime) ? frame.mediaTime : undefined };
    ++this.samples;
    const timing = frame as VideoFrameCallbackMetadata & { captureTime?: number; receiveTime?: number };
    if (Number.isFinite(timing.captureTime) && Number.isFinite(frame.expectedDisplayTime)) {
      const age = frame.expectedDisplayTime - timing.captureTime!;
      if (age >= 0 && Number.isFinite(age)) {
        if (this.captureAges.length < this.limit) this.captureAges.push(age);
        const sample = { presentation: frame.presentationTime, age };
        this.firstAge ??= sample;
        this.lastAge = sample;
      }
    }
    if (Number.isFinite(timing.receiveTime) && Number.isFinite(frame.expectedDisplayTime)) {
      const age = frame.expectedDisplayTime - timing.receiveTime!;
      if (age >= 0 && Number.isFinite(age) && this.receiveAges.length < this.limit) this.receiveAges.push(age);
    }
    if (typeof frame.processingDuration === 'number' && Number.isFinite(frame.processingDuration)
      && frame.processingDuration >= 0 && this.processing.length < this.limit) {
      this.processing.push(frame.processingDuration * 1000);
    }
  }

  read(): Partial<MonitorVideoMeasurement> {
    if (!this.samples) return {};
    const percentile = (values: number[], quantile: number) => values[Math.max(0, Math.ceil(values.length * quantile) - 1)];
    for (const values of [this.intervals, this.captureAges, this.receiveAges, this.processing]) values.sort((a, b) => a - b);
    const result: Partial<MonitorVideoMeasurement> = { timingSamples: this.samples, timingSampleLimit: this.limit,
      frameIntervalSamples: this.intervals.length,
      captureToDisplaySamples: this.captureAges.length, receiveToDisplaySamples: this.receiveAges.length,
      frameProcessingSamples: this.processing.length, missedVideoFrameCallbacks: this.missed };
    if (this.mediaComparisons) result.mediaTimeRegressions = this.regressions;
    if (this.intervals.length) {
      result.frameIntervalP50Ms = percentile(this.intervals, .5);
      result.frameIntervalP95Ms = percentile(this.intervals, .95);
      result.frameIntervalMaxMs = this.intervals[this.intervals.length - 1];
    }
    if (this.gap !== undefined) result.callbackGapMaxMs = this.gap;
    if (this.captureAges.length) {
      result.captureToDisplayEstimateP50Ms = percentile(this.captureAges, .5);
      result.captureToDisplayEstimateP95Ms = percentile(this.captureAges, .95);
      result.captureToDisplayEstimateMaxMs = this.captureAges[this.captureAges.length - 1];
    }
    if (this.receiveAges.length) result.receiveToDisplayP95Ms = percentile(this.receiveAges, .95);
    if (this.processing.length) result.frameProcessingP95Ms = percentile(this.processing, .95);
    if (this.firstAge && this.lastAge && this.lastAge.presentation > this.firstAge.presentation) {
      result.captureToDisplayGrowthMsPerSecond = (this.lastAge.age - this.firstAge.age) * 1000
        / (this.lastAge.presentation - this.firstAge.presentation);
    }
    return result;
  }
}

export async function measureMonitorVideo(
  read: () => Promise<MonitorVideoSnapshot | null>,
  abort: AbortSignal,
  video?: HTMLVideoElement,
  durationMs = 3_000,
  surface?: () => MonitorSurfaceFrames | null,
): Promise<MonitorVideoMeasurement> {
  abort.throwIfAborted();
  const source = video?.srcObject;
  let backgrounded = typeof document !== 'undefined' && document.visibilityState !== 'visible';
  const visibilityChanged = () => { backgrounded ||= document.visibilityState !== 'visible'; };
  const before = await read();
  if (!before) throw new Error('Monitor video is unavailable');
  abort.throwIfAborted();
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibilityChanged);
  const sampleSurface = () => {
    const sample = surface?.();
    return sample ? { ...sample } : undefined;
  };
  const sampleQuality = () => {
    const sample = video?.getVideoPlaybackQuality?.();
    return sample ? { totalVideoFrames: sample.totalVideoFrames, droppedVideoFrames: sample.droppedVideoFrames } : undefined;
  };
  const surfaceBefore = sampleSurface();
  let callback: number | undefined;
  let first: number | undefined;
  let last: number | undefined;
  const presentationStarted = performance.now();
  const qualityBefore = sampleQuality();
  const presentationSupported = typeof video?.requestVideoFrameCallback === 'function';
  const timing = new VideoTimingObservation();
  let observing = true;
  const closeObservation = () => {
    if (!observing) return;
    observing = false;
    if (callback !== undefined) video?.cancelVideoFrameCallback(callback);
    callback = undefined;
  };
  const observe: VideoFrameRequestCallback = (now, metadata) => {
    if (!observing) return;
    last = metadata.presentedFrames;
    first ??= last;
    timing.observe(now, metadata);
    callback = video!.requestVideoFrameCallback(observe);
  };
  if (presentationSupported) callback = video!.requestVideoFrameCallback(observe);
  try {
    await new Promise<void>((resolve, reject) => {
      const stop = () => { clearTimeout(timer); reject(abort.reason); };
      const timer = setTimeout(() => { abort.removeEventListener('abort', stop); resolve(); }, durationMs);
      abort.addEventListener('abort', stop, { once: true });
    });
    abort.throwIfAborted();
    const presentationDurationMs = performance.now() - presentationStarted;
    closeObservation();
    const presentationFrames = first !== undefined && last !== undefined ? Math.max(0, last - first + 1) : 0;
    const surfaceAfter = sampleSurface();
    const qualityAfter = sampleQuality();
    // The following stats read has its own RTCStats timestamps and may finish later.
    // Callback and surface samples are already closed and cannot grow while it waits.
    const after = await read();
    abort.throwIfAborted();
    if (!after || video && video.srcObject !== source) throw new Error('Monitor video changed during measurement');
    if (backgrounded) throw new Error('Monitor measurement requires a visible page');
    const result = monitorVideoRates(before, after);
    Object.assign(result, timing.read());
    if (presentationSupported && presentationDurationMs > 0) {
      // Count the entire observation window, including freezes after the last callback.
      // The first callback contributes one frame. Delayed initial callbacks can undercount composition.
      result.presentationFrames = presentationFrames;
      result.presentationDurationMs = presentationDurationMs;
      result.presentedFps = result.presentationFrames * 1000 / presentationDurationMs;
    }
    if (qualityBefore && qualityAfter && presentationDurationMs > 0 && !video?.hidden) {
      result.playbackQualityScope = 'visible-dom';
      const displayedBefore = qualityBefore.totalVideoFrames - qualityBefore.droppedVideoFrames;
      const displayedAfter = qualityAfter.totalVideoFrames - qualityAfter.droppedVideoFrames;
      if (displayedAfter >= displayedBefore) result.playbackPresentedFps = (displayedAfter - displayedBefore) * 1000 / presentationDurationMs;
      if (qualityAfter.droppedVideoFrames >= qualityBefore.droppedVideoFrames) result.playbackDroppedFps = (qualityAfter.droppedVideoFrames - qualityBefore.droppedVideoFrames) * 1000 / presentationDurationMs;
    }
    if (video?.hidden) result.playbackQualityScope = 'unavailable-hidden-dom';
    if (surfaceBefore && surfaceAfter && surfaceBefore.surface === surfaceAfter.surface && surfaceAfter.timestamp > surfaceBefore.timestamp) {
      result.surface = surfaceAfter.surface;
      result.surfaceFreshness = surfaceAfter.freshness;
      result.surfaceDurationMs = surfaceAfter.timestamp - surfaceBefore.timestamp;
      const seconds = result.surfaceDurationMs / 1000;
      if (surfaceAfter.renderedFrames >= surfaceBefore.renderedFrames) result.renderedFps = (surfaceAfter.renderedFrames - surfaceBefore.renderedFrames) / seconds;
      if (surfaceAfter.uploadFrames >= surfaceBefore.uploadFrames) result.uploadFps = (surfaceAfter.uploadFrames - surfaceBefore.uploadFrames) / seconds;
      if (surfaceBefore.freshness === 'video-frame-callback' && surfaceAfter.freshness === 'video-frame-callback'
        && surfaceBefore.videoFrames !== undefined && surfaceAfter.videoFrames !== undefined
        && surfaceAfter.videoFrames >= surfaceBefore.videoFrames) {
        result.suppliedFps = (surfaceAfter.videoFrames - surfaceBefore.videoFrames) / seconds;
      }
    }
    return result;
  } finally {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibilityChanged);
    closeObservation();
  }
}

export function describeMonitorVideo(measured: MonitorVideoMeasurement, role: 'sender' | 'viewer'): string {
  const number = (value: number | undefined) => value === undefined ? '未取得' : `${value.toFixed(1)}fps`;
  const sender = role === 'sender';
  const stages = sender
    ? `取得 ${number(measured.captureFps)}・送信 ${number(measured.sentFps)}（エンコード ${number(measured.encodedFps)}）`
    : `受信 ${number(measured.receivedFps)}・デコード ${number(measured.decodedFps)}・映像フレーム更新 ${number(measured.presentedFps)}`;
  const label = measured.surface === 'floating' ? '浮遊面' : measured.surface === 'television' ? 'テレビ面' : '対象面';
  const surface = !sender ? ` 景観描画 ${number(measured.renderedFps)}・景観への映像供給 ${number(measured.suppliedFps)}（${label}）。` : '';
  const freshness = !sender && measured.surfaceFreshness === 'unavailable'
    ? ' 新しい映像フレームを識別できないため、映像供給は未取得です。' : '';
  const limitation = measured.qualityLimitation === 'cpu' ? ' 送信側の処理負荷による制限があります。'
    : measured.qualityLimitation === 'bandwidth' ? ' 通信帯域による制限があります。' : '';
  const milliseconds = (value: number | undefined) => value === undefined ? '未取得' : `${value.toFixed(1)}ms`;
  const delay = sender
    ? ` エンコード平均 ${milliseconds(measured.encodeMs)}・送信待ち平均（パケット単位） ${milliseconds(measured.packetSendWaitMs)}。`
    : ` 受信バッファ平均 ${milliseconds(measured.jitterBufferMs)}・取得から表示予定までの推定95%値 ${milliseconds(measured.captureToDisplayEstimateP95Ms)}。`;
  return `${stages}。${surface}${freshness}${limitation}${delay} 60fpsは目標値です。取得元・通信・処理負荷・表示環境により変わります。`;
}
