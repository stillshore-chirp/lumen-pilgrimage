import { MonitorPairingSource } from './monitorPairing';
import { describeMonitorVideo, measureMonitorVideo, type MonitorVideoMeasurement } from './monitorVideoMetrics';
import { captureErrorMessage, MonitorCapture } from './monitorCapture';
import { MonitorSender, type MonitorConnectionState, type MonitorOutput } from './monitorSession';
import { monitorAvailable, monitorUnavailable, type MonitorPairingDisplay, type MonitorSenderSnapshot } from './monitorControllerTypes';

/** Owns capture, approval and media; rendering does not advance the handshake. */
export class MonitorSenderController {
  private readonly localPairing = new MonitorPairingSource();
  private readonly capture = new MonitorCapture(navigator.mediaDevices);
  private readonly events = new AbortController();
  private readonly listeners = new Set<() => void>();
  private readonly unsupported = !window.isSecureContext
    ? '画面共有にはHTTPSまたはlocalhostで開いたページが必要です。'
    : !this.capture.supported || typeof RTCPeerConnection === 'undefined'
      ? 'このブラウザーは画面共有に対応していません。対応ブラウザーで開いてください。' : '';
  private readonly sender: MonitorSender;
  private state: MonitorConnectionState | undefined;
  private preferredOutput: MonitorOutput = 'both';
  private message = '';
  private audioExplanation = '';
  private audioReselection = false;
  private generation = 0;
  private capturePhase: 'ready' | 'choosing' | 'ended' | 'failed' = 'ready';
  private deciding = false;
  private measurement: AbortController | undefined;
  private measurementText = '';
  private measurementResult: MonitorVideoMeasurement | undefined;

  constructor() {
    this.sender = new MonitorSender({ onState: next => {
      if (this.events.signal.aborted) return;
      if (next.phase !== 'approval') this.deciding = false;
      if (next.phase === 'ended' || next.phase === 'failed') {
        this.localPairing.dispose();
        this.cancelMeasurement();
        ++this.generation;
        this.capture.stop();
        this.capturePhase = next.phase;
      }
      this.state = next;
      // Code publication belongs to the domain notification, never read/render.
      this.localPairing.publish(next.phase === 'waiting' ? next.code : undefined);
      this.notify();
    } });
    window.addEventListener('pagehide', () => { this.localPairing.dispose(); this.stop(); }, { signal: this.events.signal });
  }

  read(): MonitorSenderSnapshot {
    const active = this.capture.active;
    const choosing = this.capturePhase === 'choosing';
    const hasAudio = this.capture.hasAudio;
    let detail = this.state?.detail || '共有する画面を選ぶと、接続コードを表示します。';
    if (choosing) detail = 'ブラウザーの画面選択で、共有する画面・ウィンドウ・タブを選んでください。';
    if (active) {
      detail = this.state?.phase === 'connected' ? '共有中。視聴先と接続しています。'
        : this.deciding ? '接続の確認を反映しています。'
          : this.state?.phase === 'approval' ? '共有対象を取得しました。確認番号を照合して接続を許可してください。許可するまで映像と音声は送りません。'
            : this.state?.phase === 'connecting' ? '接続を許可しました。共有映像に接続しています。'
              : `共有対象を取得しました。${this.state?.detail || '視聴先の接続を準備しています。'}`;
      if (this.state?.audioPending) detail += '音声の設定を視聴先に反映中です。';
    }
    let audioDetail = '';
    if (active) {
      audioDetail = hasAudio ? this.audioExplanation : this.capture.selectAudio(this.preferredOutput).explanation;
      if (hasAudio && this.capture.sharesFullDisplay && this.state?.audio.output !== 'pc') {
        const feedback = '同じ端末で視聴する場合は、音の回り込みを防ぐため、共有先で「音声を止める」を押してください。';
        audioDetail = audioDetail ? `${audioDetail} ${feedback}` : feedback;
      }
    }
    const outputAvailability = this.unsupported ? monitorUnavailable('sender-unsupported', this.unsupported)
      : choosing ? monitorUnavailable('sender-choosing', '画面選択を完了するか、共有を停止してください。') : monitorAvailable;
    return {
      phase: this.unsupported ? 'unsupported' : choosing ? 'choosing' : this.state?.phase ?? this.capturePhase,
      detail: this.unsupported || this.message || detail, active, choosing, deciding: this.deciding,
      audio: { requestedOutput: this.preferredOutput, effectiveOutput: this.state?.audio.output ?? this.preferredOutput,
        available: this.state?.audio.available ?? hasAudio, pending: Boolean(this.state?.audioPending),
        needsReselection: this.audioReselection, detail: audioDetail, outputAvailability },
      captureAvailability: this.unsupported ? monitorUnavailable('sender-unsupported', this.unsupported)
        : choosing || active ? monitorUnavailable('sender-active', '共有中です。共有対象を選び直すか、共有を停止できます。') : monitorAvailable,
      restartAvailability: !active ? monitorUnavailable('sender-inactive', '共有を開始すると選び直せます。')
        : this.deciding ? monitorUnavailable('sender-decision-pending', '接続の確認を反映しています。') : monitorAvailable,
      measurement: { pending: Boolean(this.measurement), text: this.measurementText,
        ...(this.measurementResult ? { result: { ...this.measurementResult } } : {}),
        availability: this.measurement ? monitorUnavailable('sender-measurement-pending', '3秒間計測しています。')
          : this.state?.phase === 'connected' ? monitorAvailable : monitorUnavailable('sender-not-connected', '視聴先に接続すると計測できます。') },
    };
  }

  readPairingDisplay(): MonitorPairingDisplay {
    return this.state?.phase === 'waiting' && this.state.code ? { code: this.state.code }
      : this.state?.phase === 'approval' && this.state.verification ? { verification: this.state.verification } : {};
  }
  subscribe(changed: () => void): () => void {
    this.listeners.add(changed);
    return () => this.listeners.delete(changed);
  }
  async start(): Promise<void> {
    if (this.unsupported || this.capturePhase === 'choosing' || this.events.signal.aborted) return;
    this.release();
    this.message = '';
    this.capturePhase = 'choosing';
    const attempt = this.generation;
    const requested = this.preferredOutput;
    this.notify();
    let stream: MediaStream | null;
    try {
      // The OS chooser is called synchronously before this first await.
      stream = await this.capture.open(requested);
    } catch (error) {
      if (attempt !== this.generation || this.events.signal.aborted) return;
      this.capturePhase = 'failed';
      this.message = captureErrorMessage(error);
      this.notify();
      return;
    }
    if (attempt !== this.generation || this.events.signal.aborted || !stream) return;
    this.capturePhase = 'ready';
    const selection = this.capture.selectAudio(requested);
    this.audioExplanation = selection.explanation;
    this.audioReselection = Boolean(selection.requiresReselection);
    if (selection.audio.available && !this.audioReselection) this.preferredOutput = selection.audio.output;
    await this.sender.start(stream, selection.audio);
  }
  restart(): Promise<void> {
    if (!this.read().restartAvailability.enabled) return Promise.resolve();
    return this.start();
  }
  stop(): void {
    if (!this.capture.active && this.capturePhase !== 'choosing') return;
    this.localPairing.dispose();
    this.release();
    this.capturePhase = 'ended';
    this.message = '画面共有を停止しました。';
    this.notify();
  }
  decide(accepted: boolean): void {
    if (this.deciding || this.state?.phase !== 'approval' || !this.state.verification || this.events.signal.aborted) return;
    this.deciding = true;
    this.notify();
    void this.sender.decide(accepted);
  }
  setOutput(output: MonitorOutput): void {
    if (this.events.signal.aborted || !this.read().audio.outputAvailability.enabled) return;
    this.preferredOutput = output;
    if (!this.capture.active) { this.notify(); return; }
    const selection = this.capture.selectAudio(output, this.state?.audio.output);
    this.audioExplanation = selection.explanation;
    this.audioReselection = Boolean(selection.requiresReselection);
    if (selection.audio.available && !this.audioReselection) this.preferredOutput = selection.audio.output;
    if (!selection.audio.available || selection.audio.output === this.state?.audio.output) { this.notify(); return; }
    void this.sender.updateAudio(selection.audio);
  }
  async measureVideo(): Promise<void> {
    if (!this.read().measurement.availability.enabled || this.events.signal.aborted) return;
    const attempt = new AbortController();
    this.measurement = attempt;
    this.measurementResult = undefined;
    this.measurementText = 'この画面を手前に置き、動きのある映像でお待ちください。';
    this.notify();
    try {
      const result = await measureMonitorVideo(() => this.sender.videoStats(), attempt.signal);
      if (!attempt.signal.aborted && this.measurement === attempt) {
        this.measurementResult = result;
        this.measurementText = describeMonitorVideo(result, 'sender');
      }
    } catch {
      if (!attempt.signal.aborted) this.measurementText = '映像を計測できませんでした。接続とブラウザーの対応を確認してください。';
    } finally {
      if (this.measurement !== attempt) return;
      this.measurement = undefined;
      this.notify();
    }
  }
  cancelMeasurement(): void {
    this.measurement?.abort();
    this.measurement = undefined;
    this.measurementResult = undefined;
    this.measurementText = '';
    this.notify();
  }
  openViewer(): void {
    if (this.events.signal.aborted) return;
    const url = new URL(window.location.pathname, window.location.origin);
    window.open(url.href, '_blank', 'noopener,noreferrer');
  }
  dispose(): void {
    if (this.events.signal.aborted) return;
    this.events.abort();
    this.listeners.clear();
    this.localPairing.dispose();
    this.release();
  }
  private release(): void {
    ++this.generation;
    this.cancelMeasurement();
    this.capture.stop();
    this.capturePhase = 'ready';
    this.deciding = false;
    this.audioExplanation = '';
    this.audioReselection = false;
    this.sender.stop();
    this.state = undefined;
  }
  private notify(): void {
    if (!this.events.signal.aborted) for (const listener of this.listeners) listener();
  }
}
