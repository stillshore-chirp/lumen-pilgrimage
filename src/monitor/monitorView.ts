import { PerspectiveCamera, Vector2, type Raycaster, type Scene, type WebGLRenderer } from 'three';
import { MonitorAudio, type MonitorAudioMode, type MonitorAudioStatus, type WorldMonitorOutput, type WorldMonitorPlaybackFactory } from './monitorAudio';
import { MonitorDesktop, type MonitorDragMode } from './monitorDesktop';
import { MonitorObject, type MonitorTheater } from './monitorObject';
import { MonitorReceiver, type MonitorConnectionState } from './monitorSession';
import { MonitorLocalPairing } from './monitorPairing';
import { describeMonitorVideo, measureMonitorVideo, type MonitorVideoMeasurement } from './monitorVideoMetrics';
import { MonitorXR } from './monitorXR';
import { adjustMonitorPlacement } from './monitorPlacement';
import { monitorAvailable, monitorUnavailable, type MonitorChoice, type MonitorDisplayTarget, type MonitorPairingDisplay, type MonitorPlacementAdjustment, type MonitorSnapshot } from './monitorControllerTypes';
import type { CoastXR } from '../coast/CoastXR';
import type { DesktopGrabTarget } from '../coast/DesktopGrab';
import type { UIAvailability } from '../coast/ui/ExplorationCommands';
import './monitorView.css';

export interface MonitorViewBinding {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  canUseSceneInput(): boolean;
  releaseInput(): void;
  releaseDesktopGrab?(target: DesktopGrabTarget): void;
  readonly createSpatialAudio?: WorldMonitorPlaybackFactory;
  readonly audioQuality?: () => 'light' | 'high';
  readonly worldAudioOutputs?: readonly WorldMonitorOutput[];
}

/** Media lifetime owner. DOM and XR views only project read()/commands. */
export class MonitorView {
  private binding: MonitorViewBinding;
  private readonly renderer: WebGLRenderer;
  private readonly screen = new MonitorObject();
  readonly grabTarget: DesktopGrabTarget = {
    label: '浮遊モニター', object: this.screen.group,
    // Default placement can exceed 7 m on a narrow portrait display.
    reach: 7.25,
    available: () => this.binding.canUseSceneInput() && this.placementMode === null && this.xrSession === null
      && !this.renderer.xr.isPresenting && this.screen.isFloating && this.screen.isVisible,
    hitDistance: ray => this.screen.intersect(ray)?.distance,
  };
  private readonly desktop = new MonitorDesktop(this.screen);
  private readonly audio = new MonitorAudio();
  private readonly unsubscribeAudio = this.audio.subscribe(() => this.notify());
  private audioCapabilities = -1;
  private audioStatus: MonitorAudioStatus = 'idle';
  private surroundProcessing: ReturnType<MonitorAudio['getSurroundProcessing']> = null;
  private readonly xr: MonitorXR;
  private readonly unsubscribeXR: () => void;
  private xrSession: XRSession | null = null;
  private readonly receiver: MonitorReceiver;
  private readonly localPairing: MonitorLocalPairing;
  private readonly senderUrl: URL;
  private measurement: AbortController | undefined;
  private measurementText = '';
  private measurementResult: MonitorVideoMeasurement | undefined;
  private readonly events = new AbortController();
  private readonly listeners = new Set<() => void>();
  private readonly pointer = new Vector2();
  private readonly canvas: HTMLCanvasElement;
  private readonly video: HTMLVideoElement;
  private state: MonitorConnectionState = {
    phase: 'idle', detail: '配信元の接続コードを入力してください。', audio: { available: false, output: 'both' },
  };
  private placed = false;
  private pointerId: number | null = null;
  private placementMode: MonitorDragMode | null = null;
  private pendingXRSummon = false;
  private summonOnEntry = false;
  private theater: MonitorTheater | null = null;
  private viewer: PerspectiveCamera;
  private videoNeedsPlay = false;
  private audioPlayback: 'off' | 'on' | 'retry' = 'off';
  private audioStart: Promise<boolean> | null = null;

  constructor(binding: MonitorViewBinding, renderer: WebGLRenderer,
    mediaRoot: HTMLElement, explorationXR: CoastXR) {
    this.binding = binding;
    this.renderer = renderer;
    this.canvas = renderer.domElement;
    this.viewer = binding.camera;
    this.senderUrl = new URL(location.pathname, location.origin);
    this.senderUrl.searchParams.set('monitor', 'sender');
    this.video = document.createElement('video');
    this.video.hidden = true;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('data-monitor-video', '');
    // The playing element survives world controls, surfaces and host routes.
    mediaRoot.append(this.video);
    binding.scene.add(this.screen.group);
    this.audio.setMode('spatial');
    this.xr = new MonitorXR(renderer.xr, explorationXR.rig, this.screen);
    this.localPairing = new MonitorLocalPairing(code => {
      if (this.hasActiveConnection || this.events.signal.aborted) return;
      this.setScreenVisible(true);
      void this.receiver.connect(code);
    }, window, () => this.notify());
    this.receiver = new MonitorReceiver({ onState: state => this.setConnectionState(state), onStream: stream => this.setStream(stream) });
    this.unsubscribeXR = explorationXR.session.observe((_status, session) => {
      if (session === this.xrSession) return;
      this.xrSession = session;
      this.xr.setSession(session);
      this.setXRPresentation(Boolean(session));
      this.notify();
    });
    window.addEventListener('pagehide', () => this.localPairing.cancel(), { signal: this.events.signal });
    this.bindPointer();
    this.normalizeAudioMode();
  }

  get hasActiveConnection(): boolean {
    return this.state.phase === 'approval' || this.state.phase === 'connecting' || this.state.phase === 'connected';
  }
  get blocksSceneInput(): boolean { return this.placementMode !== null; }
  get isGrabbing(): boolean { return this.xr.isGrabbing; }
  get displayActionLabel(): string { return this.visibilityLabel(); }
  get audioActionLabel(): string { return this.audioPresentation().label; }
  get canToggleAudio(): boolean { return this.audioPresentation().availability.enabled; }
  get canSetFloatingPose(): boolean { return this.screen.isFloating; }

  read(): MonitorSnapshot {
    const floating = this.screen.isFloating;
    const editable = floating && this.screen.isVisible;
    const editAvailability = editable ? monitorAvailable : monitorUnavailable('monitor-placement-unavailable',
      floating ? '浮遊モニターを表示すると配置を調整できます。' : '配置を調整するには表示先を浮遊モニターにします。', 'monitor.display.target');
    const targets: MonitorChoice<MonitorDisplayTarget>[] = [{ id: 'floating', label: '浮遊モニター', availability: monitorAvailable }];
    if (this.theater) targets.push({ id: 'world-screen', label: this.theater.cinema ? '映画館のスクリーン' : 'リビングのテレビ', availability: monitorAvailable });
    const sound = this.audioPresentation();
    const { position, scale } = this.screen.group;
    return {
      connection: { phase: this.state.phase, detail: this.state.detail, active: this.hasActiveConnection,
        localPairingPending: this.localPairing.pending, localPairingDetail: this.localPairingDetail() },
      display: { target: floating ? 'floating' : 'world-screen', targets, visible: this.screen.isVisible,
        visibilityLabel: this.visibilityLabel(), floating, resetAvailability: editAvailability, editAvailability,
        placementMode: this.placementMode, placement: { positionMeters: [position.x, position.y, position.z], uniformScale: scale.x } },
      audio: { available: this.state.audio.available, senderOutput: this.state.audio.output,
        requestedOn: this.audioPlayback === 'on' || this.audioStart !== null, playback: sound.playback,
        reason: sound.reason, statusLabel: sound.statusLabel, recoveryCommandId: sound.recoveryCommandId,
        detail: sound.detail, toggleAvailability: sound.availability, volume: this.audio.getVolume(),
        mode: this.audio.getMode(), modes: this.audioChoices() },
      video: { needsPlayGesture: this.videoNeedsPlay,
        measurement: { pending: Boolean(this.measurement), text: this.measurementText,
          ...(this.measurementResult ? { result: { ...this.measurementResult } } : {}), availability: this.measureAvailability() } },
    };
  }

  readPairingDisplay(): MonitorPairingDisplay {
    return this.state.phase === 'approval' && this.state.verification ? { verification: this.state.verification } : {};
  }

  subscribe(changed: () => void): () => void {
    this.listeners.add(changed);
    return () => this.listeners.delete(changed);
  }

  openLocalShare(): void {
    if (this.events.signal.aborted || this.hasActiveConnection || this.localPairing.pending) return;
    this.localPairing.open(this.senderUrl);
  }
  cancelLocalShare(): void { this.localPairing.cancel(); }
  openSenderPage(): void {
    if (!this.events.signal.aborted) window.open(this.senderUrl.href, '_blank', 'noopener,noreferrer');
  }
  async connectCode(code: string): Promise<void> {
    if (this.events.signal.aborted || this.hasActiveConnection) return;
    this.localPairing.cancel();
    this.setScreenVisible(true);
    await this.receiver.connect(code);
  }
  disconnect(): void {
    this.localPairing.cancel();
    this.cancelMeasurement();
    this.receiver.disconnect();
  }
  async playVideo(): Promise<void> {
    if (this.video.srcObject instanceof MediaStream) await this.playVideoStream(this.video.srcObject);
  }
  setDisplayTarget(target: MonitorDisplayTarget): void {
    if (this.events.signal.aborted || target === 'world-screen' && !this.theater) return;
    this.releaseDesktopGrab();
    this.xr.release();
    this.setPlacementMode(null);
    const theater = target === 'world-screen' ? this.theater : null;
    this.screen.setTarget(theater?.screen ?? null, Boolean(theater?.cinema));
    this.setScreenVisible(true);
    this.normalizeAudioMode();
    this.syncSharedAudio();
    this.notify();
  }
  setVisible(visible: boolean): void { if (!this.events.signal.aborted) this.setScreenVisible(visible); }
  resetDisplay(viewer = this.binding.camera): void {
    if (this.events.signal.aborted || !this.screen.isFloating || !this.screen.isVisible) return;
    this.finishDrag();
    this.resetScreen(viewer);
    this.notify();
  }
  toggleDisplayInXR(): void {
    if (this.events.signal.aborted) return;
    this.pendingXRSummon = !this.screen.isVisible;
    if (!this.pendingXRSummon) this.setScreenVisible(false);
  }
  resetDisplayInXR(): void {
    if (this.events.signal.aborted || !this.screen.isFloating) return;
    this.releaseDesktopGrab();
    this.xr.release();
    this.placed = false;
    this.pendingXRSummon = true;
  }
  prepareXRWatchEntry(): () => void {
    this.summonOnEntry = !this.xrSession;
    return () => { this.summonOnEntry = false; };
  }
  setPlacementMode(mode: MonitorDragMode | null): void {
    if (mode !== null && (!this.screen.isFloating || !this.screen.isVisible || this.events.signal.aborted)) return;
    if (this.placementMode === mode) return;
    this.releaseDesktopGrab();
    this.xr.release();
    this.finishDrag();
    this.placementMode = mode;
    this.canvas.classList.toggle('monitor-editing', mode !== null);
    this.binding.releaseInput();
    this.notify();
  }
  adjustPlacement(adjustment: MonitorPlacementAdjustment): void {
    if (this.events.signal.aborted || this.placementMode === null || !this.screen.isFloating || !this.screen.isVisible) return;
    this.releaseDesktopGrab();
    this.xr.release();
    this.finishDrag();
    if (adjustMonitorPlacement(this.screen.group, this.viewer, adjustment)) this.notify();
  }
  setVolume(gain: number): void { if (!this.events.signal.aborted) { this.audio.setVolume(gain); this.notify(); } }
  setAudioMode(mode: MonitorAudioMode): void {
    if (this.events.signal.aborted) return;
    if (!this.audioChoices().find(choice => choice.id === mode)?.availability.enabled) return;
    const source = mode === 'television' ? this.theater?.screen : this.screen.group;
    this.audio.update(this.viewer, source ?? this.screen.group);
    this.audio.setMode(mode);
    if (mode === 'surround') this.audio.retrySurround();
    this.normalizeAudioMode();
    this.syncSharedAudio();
    this.notify();
  }
  setMasterVolume(multiplier: number): void { this.audio.setMasterVolume(multiplier); }
  async toggleAudio(): Promise<void> {
    if (!this.canToggleAudio || this.events.signal.aborted) return;
    if (this.audioStart || this.audioPlayback === 'on' && this.audio.getStatus() === 'ready') {
      this.audioStart = null;
      this.audioPlayback = 'off';
    } else {
      this.audioPlayback = 'off';
      this.syncSharedAudio();
      // Context creation/resume occurs in this trusted action, before await.
      const start = this.audio.start();
      this.audioStart = start;
      this.notify();
      const ready = await start;
      if (this.audioStart !== start || this.events.signal.aborted) return;
      this.audioStart = null;
      this.audioPlayback = ready && this.audio.getStatus() === 'ready' ? 'on' : 'retry';
      this.normalizeAudioMode();
    }
    this.syncSharedAudio();
    this.notify();
  }
  async measureVideo(): Promise<void> {
    if (!this.measureAvailability().enabled || this.events.signal.aborted) return;
    const attempt = new AbortController();
    this.measurement = attempt;
    this.measurementResult = undefined;
    this.measurementText = '映像面を視野内に保ち、この画面を手前に置いてお待ちください。';
    this.notify();
    try {
      const result = await measureMonitorVideo(() => this.receiver.videoStats(), attempt.signal, this.video, 3_000, () => this.screen.surfaceFrames());
      if (!attempt.signal.aborted && this.measurement === attempt) {
        this.measurementResult = result;
        this.measurementText = describeMonitorVideo(result, 'viewer');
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
  interceptsGrip(ray: Raycaster, distance: number): boolean {
    const hit = this.screen.intersect(ray);
    return hit !== undefined && hit.distance < distance;
  }
  releaseGrab(): void { this.xr.release(); }
  prepareWorldChange(signal: AbortSignal, factory: WorldMonitorPlaybackFactory | null, theater: MonitorTheater | null): Promise<() => void> {
    return this.audio.prepareWorldChange(signal, factory, theater?.speakers ?? null);
  }
  rebind(binding: MonitorViewBinding, theater: MonitorTheater | null): void {
    this.releaseDesktopGrab();
    this.setPlacementMode(null);
    this.xr.release();
    this.theater?.cinema?.project(null);
    this.binding = binding;
    this.viewer = binding.camera;
    binding.scene.add(this.screen.group);
    this.placed = false;
    this.setTheater(theater, true);
    if (this.renderer.xr.isPresenting) {
      this.pendingXRSummon = this.screen.isVisible || this.pendingXRSummon;
      if (this.pendingXRSummon) this.placed = false;
    }
    this.notify();
  }
  setTheater(theater: MonitorTheater | null, floating = false): void {
    this.theater = theater;
    const cinema = theater?.cinema;
    if (floating && this.audio.getMode() !== 'stereo' && this.audio.getMode() !== 'spatial') this.audio.setMode('spatial', 0);
    else if (!floating && cinema) this.audio.setMode('cinema');
    const target = !floating && cinema ? theater : !theater || floating || this.screen.isFloating ? null : theater;
    this.screen.setTarget(target?.screen ?? null, Boolean(target?.cinema));
    this.setScreenVisible(!floating && Boolean(cinema) || this.screen.isVisible);
    const source = this.audio.getMode() === 'television' ? theater?.screen : this.screen.group;
    this.audio.setFloatingSpeakers(this.screen.isFloating ? this.screen.audioEmitters : null);
    this.audio.setPlaybackSpace(this.binding.createSpatialAudio ?? null, theater?.speakers ?? null,
      this.binding.camera, source ?? this.screen.group, this.binding.audioQuality?.() ?? 'light');
    this.audio.setCinema(cinema?.createAudio ?? null);
    this.audio.setWorldOutputs(this.binding.worldAudioOutputs ?? []);
    this.normalizeAudioMode();
    this.syncSharedAudio();
    this.notify();
  }
  update(viewer: PerspectiveCamera, frame?: XRFrame): void {
    this.viewer = viewer;
    this.screen.beginPresentationFrame(this.renderer.xr.isPresenting ? this.renderer.xr.getCamera() : this.binding.camera, this.renderer.getRenderTarget());
    if (frame && this.pendingXRSummon) {
      this.pendingXRSummon = false;
      this.setScreenVisible(true, viewer);
      this.notify();
    }
    this.xr.update(frame);
    this.screen.update();
    const cinema = this.theater?.cinema;
    if (cinema) {
      const frameTexture = this.screen.projectedTexture;
      const projected = !this.screen.isFloating && this.screen.isVisible ? frameTexture : null;
      cinema.project(projected, projected ? this.video.videoWidth / this.video.videoHeight : undefined);
      this.audio.setCinemaQuality(cinema.quality());
      this.syncSharedAudio();
    }
    const source = this.audio.getMode() === 'television' ? this.theater?.screen : this.screen.group;
    this.audio.setFloatingSpeakers(this.screen.isFloating ? this.screen.audioEmitters : null);
    this.audio.setWorldQuality(this.binding.audioQuality?.() ?? 'light');
    this.audio.update(viewer, source ?? this.screen.group);
    const capabilities = this.audioCapabilityState();
    const status = this.audio.getStatus();
    const processing = this.audio.getSurroundProcessing();
    if (capabilities !== this.audioCapabilities || status !== this.audioStatus || processing !== this.surroundProcessing) {
      this.surroundProcessing = processing;
      this.normalizeAudioMode();
      this.audioStatus = status;
      this.notify();
    }
  }
  release(): void {
    this.releaseDesktopGrab();
    this.setPlacementMode(null);
    this.localPairing.cancel();
    this.cancelMeasurement();
    this.receiver.disconnect();
    this.audioStart = null;
    this.audioPlayback = 'off';
    this.audio.stop();
    this.theater?.cinema?.project(null);
    this.xr.release();
  }
  dispose(): void {
    if (this.events.signal.aborted) return;
    this.release();
    this.events.abort();
    this.listeners.clear();
    this.unsubscribeXR();
    this.unsubscribeAudio();
    this.xr.dispose();
    this.audio.dispose();
    this.screen.dispose();
    this.screen.group.removeFromParent();
    this.video.remove();
  }
  private notify(): void {
    if (!this.events.signal.aborted) for (const listener of this.listeners) listener();
  }
  private visibilityLabel(): string {
    const visible = this.screen.isVisible;
    return this.screen.isFloating ? visible ? 'モニターを隠す' : 'モニターを表示'
      : this.theater?.cinema ? visible ? '投影を止める' : 'スクリーンに映す'
        : visible ? 'テレビの表示を切る' : 'テレビに表示';
  }
  private localPairingDetail(): string {
    switch (this.localPairing.getState()) {
      case 'waiting': return '配信画面で共有対象を選び、確認番号を照合して接続を許可してください。';
      case 'expired': return '自動接続の待機が終了しました。配信画面の有効なコードを入力するか、配信画面を開き直してください。';
      case 'blocked': return '配信画面を開けませんでした。ポップアップ設定を確認するか、配信画面を開いてコードを入力してください。';
      case 'cancelled': return '自動接続の待機を取り消しました。';
      default: return '';
    }
  }
  private releaseDesktopGrab(): void { this.binding.releaseDesktopGrab?.(this.grabTarget); }
  private resetScreen(camera: PerspectiveCamera): void {
    this.releaseDesktopGrab();
    this.screen.reset(camera);
    this.placed = true;
  }
  private setScreenVisible(visible: boolean, camera = this.binding.camera): void {
    if (!visible) { this.releaseDesktopGrab(); this.xr.release(); }
    if (visible && this.screen.isFloating && !this.placed) this.resetScreen(camera);
    this.screen.setVisible(visible);
    if (!visible || !this.screen.isFloating) this.setPlacementMode(null);
    this.syncSharedAudio();
    this.notify();
  }
  private audioChoices(): MonitorChoice<MonitorAudioMode>[] {
    const spatial = this.audio.supportsSpatial();
    const choices: MonitorChoice<MonitorAudioMode>[] = [{ id: 'stereo', label: 'ヘッドホンのステレオ', availability: monitorAvailable }];
    const supported = (value: boolean) => value ? monitorAvailable : monitorUnavailable('monitor-audio-mode-unavailable', 'このブラウザーまたは現在の音声で利用できません。');
    if (this.screen.isFloating) choices.push({ id: 'spatial', label: 'モニター左右から', availability: supported(spatial) });
    if (this.theater?.cinema) choices.push({ id: 'cinema', label: '映画館の空間音響', availability: supported(this.audio.supportsCinema()) });
    else if (this.theater) choices.push({ id: 'television', label: 'リビングのテレビから', availability: supported(spatial) },
      { id: 'surround', label: 'リビングの5.1chスピーカー', availability: supported(this.audio.supportsSurround()) });
    for (const output of this.binding.worldAudioOutputs ?? []) choices.push({ id: output.id, label: output.label, availability: supported(this.audio.supportsOutput(output.id)) });
    return choices;
  }
  private normalizeAudioMode(): void {
    this.audioCapabilities = this.audioCapabilityState();
    let mode = this.audio.getMode();
    if (mode === 'spatial' && !this.screen.isFloating && this.audio.supportsSpatial()) mode = this.theater?.cinema ? 'cinema' : 'television';
    if (!this.audioChoices().find(choice => choice.id === mode)?.availability.enabled) mode = 'stereo';
    this.audio.setMode(mode);
  }
  private audioCapabilityState(): number {
    return (this.audio.supportsSpatial() ? 1 : 0) | (this.audio.supportsSurround() ? 2 : 0)
      | (this.audio.supportsCinema() ? 4 : 0) | (this.audio.supportsOutput('atrium') ? 8 : 0) | (this.audio.supportsOutput('cafe') ? 16 : 0);
  }
  private audioPresentation(): Pick<MonitorSnapshot['audio'], 'playback' | 'reason' | 'statusLabel' | 'detail' | 'recoveryCommandId'>
    & { label: string; availability: UIAvailability } {
    const status = this.audio.getStatus();
    const readiness = this.audio.readReadiness();
    const { phase, audio } = this.state;
    const canPlay = phase === 'connected' && audio.available && audio.output !== 'pc' && status !== 'unavailable';
    const gate = this.cinemaAudioGate();
    let reason: MonitorSnapshot['audio']['reason'];
    if (phase !== 'connected') reason = 'not-connected';
    else if (!audio.available) reason = 'source-missing';
    else if (audio.output === 'pc') reason = 'sender-muted';
    else if (status === 'unavailable') reason = 'unavailable';
    else if (this.audioStart) reason = 'starting';
    else if (this.audioPlayback === 'off') reason = 'off';
    else if (status === 'stream-unavailable') reason = 'graph-unavailable';
    else if (this.audioPlayback === 'retry' || status === 'gesture-required' || status === 'idle') reason = 'context-suspended';
    else if (readiness.track === 'missing') reason = 'receiver-missing';
    else if (readiness.track === 'muted') reason = 'track-muted';
    else if (readiness.track === 'disabled') reason = 'track-disabled';
    else if (!readiness.graph) reason = 'graph-unavailable';
    else if (readiness.masterVolume === 0) reason = 'master-zero';
    else if (readiness.volume === 0) reason = 'volume-zero';
    else reason = gate ?? 'ready';
    const descriptions: Record<MonitorSnapshot['audio']['reason'], readonly [string, string, string?]> = {
      'not-connected': ['未接続', '音声付きの共有映像に接続すると再生できます。'],
      'source-missing': ['音声なし', '配信元から共有音声を取得できていません。配信画面で共有対象を選び直し、ブラウザーの音声共有をオンにしてください。'],
      'sender-muted': ['送信停止中', audio.pcPlaybackSuppressed
        ? '共有先への音声送信は停止中です。元のタブの音も抑止されています。配信画面で音声付きの共有対象を選び直してください。'
        : '配信元で「共有元のみ」が選ばれています。配信画面で「共有元と共有先」または「共有先のみ」を選んでください。'],
      unavailable: ['再生不可', 'この視聴ブラウザーで共有音声を再生できません。'],
      starting: ['開始待ち', '共有音声を開始しています。もう一度押すと取り消せます。'],
      off: ['停止中', '共有映像の音は停止中です。「共有映像の音を再生」で開始します。環境音とは別の設定です。', 'monitor.audio.toggle'],
      'context-suspended': ['再開待ち', 'ブラウザーの音声再生が停止しています。「音声を再開」で再試行してください。', 'monitor.audio.toggle'],
      'receiver-missing': ['受信待ち', '共有音声のトラックを待っています。続く場合は配信画面で音声付きの共有対象を選び直してください。'],
      'track-muted': ['入力待ち', '共有音声の入力が一時停止しています。共有元の再生状態を確認してください。入力が戻ると再生を続けます。'],
      'track-disabled': ['入力停止中', '受信した共有音声が停止しています。配信画面の音声設定を確認してください。'],
      'graph-unavailable': ['再試行待ち', '共有音声の再生準備ができていません。「音声を再開」で再試行してください。', 'monitor.audio.toggle'],
      'volume-zero': ['音量0%', '共有音声の音量が0%です。共有音声の音量を上げると再生します。', 'monitor.audio.volume'],
      'master-zero': ['全体音量0%', '全体音量が0%です。全体音量を上げると共有音声も再生します。', 'settings.sound.master'],
      'cinema-paused': ['上映停止中', '映画館の上映が停止しているため、共有音声も停止しています。上映を再開すると音声も続きます。'],
      'cinema-hidden': ['投影停止中', '映画館への投影が停止しているため、共有音声も停止しています。スクリーンに映すと音声も続きます。', 'monitor.display.visibility'],
      'video-blocked': ['映像再生待ち', 'ブラウザーが共有映像の再生を止めています。「映像を再生」を押すと音声も続きます。', 'monitor.video.retry'],
      ready: ['再生中', this.audio.getMode() === 'surround' ? this.audio.getSurroundDetail()
        : '共有音声を、この端末の既定の音声出力へ再生しています。VRではOSやヘッドセット側の出力先も適用されます。'],
    };
    const [statusLabel, detail, recoveryCommandId] = descriptions[reason];
    const retry = reason === 'context-suspended' || reason === 'graph-unavailable';
    const playback = !canPlay ? 'unavailable' : this.audioStart ? 'starting' : reason === 'ready' ? 'on' : retry ? 'retry' : 'off';
    const label = this.audioStart ? '音声の開始を取り消す' : retry ? '音声を再開'
      : this.audioPlayback === 'on' ? '音声を止める' : '共有映像の音を再生';
    return { playback, reason, statusLabel, detail, recoveryCommandId, label,
      availability: canPlay ? monitorAvailable : monitorUnavailable('monitor-audio-unavailable', detail) };
  }
  private measureAvailability(): UIAvailability {
    return this.measurement ? monitorUnavailable('monitor-measurement-pending', '3秒間計測しています。')
      : this.state.phase !== 'connected' ? monitorUnavailable('monitor-not-connected', '共有映像に接続すると計測できます。') : monitorAvailable;
  }
  private setXRPresentation(presenting: boolean): void {
    this.setPlacementMode(null);
    if (presenting) {
      this.releaseDesktopGrab();
      this.pendingXRSummon = this.summonOnEntry && !this.screen.isVisible && (this.screen.isFloating || !this.theater?.cinema);
      if (this.pendingXRSummon) this.placed = false;
    } else this.pendingXRSummon = false;
  }
  private setConnectionState(state: MonitorConnectionState): void {
    this.state = state;
    this.screen.setStatus(state.detail);
    if (this.hasActiveConnection) this.localPairing.cancel();
    if (state.phase === 'ended' || state.phase === 'failed') {
      this.cancelMeasurement();
      this.audioPlayback = 'off';
      this.audioStart = null;
      this.audio.stop();
    }
    this.syncSharedAudio();
    this.normalizeAudioMode();
    this.notify();
  }
  private syncSharedAudio(): void {
    const { available, output } = this.state.audio;
    this.audio.setEnabled(this.audioPlayback === 'on' && available && output !== 'pc' && this.cinemaAudioGate() === null);
  }
  private cinemaAudioGate(): 'cinema-paused' | 'cinema-hidden' | 'video-blocked' | null {
    const cinema = this.theater?.cinema;
    const usesCinema = !this.screen.isFloating || this.audio.getMode() === 'cinema';
    const videoPlaying = this.screen.isVisible && this.screen.projectedTexture !== null;
    if (!cinema || !usesCinema) return null;
    return cinema.paused() ? 'cinema-paused' : this.videoNeedsPlay ? 'video-blocked' : !videoPlaying ? 'cinema-hidden' : null;
  }
  private setStream(stream: MediaStream | null): void {
    if (stream && this.video.srcObject === stream) {
      // A late received audio track updates the existing AV container. Its
      // programmatic addTrack() emits no event; preserve the playing video.
      this.audio.setStream(stream);
      this.normalizeAudioMode();
      this.notify();
      return;
    }
    this.videoNeedsPlay = false;
    this.video.pause();
    this.video.srcObject = stream;
    this.screen.setVideo(stream ? this.video : null);
    this.audio.setStream(stream);
    this.normalizeAudioMode();
    if (stream) void this.playVideoStream(stream);
    this.notify();
  }
  private async playVideoStream(stream: MediaStream): Promise<void> {
    try {
      await this.video.play();
      if (this.video.srcObject === stream && !this.events.signal.aborted) { this.videoNeedsPlay = false; this.notify(); }
    } catch {
      if (this.video.srcObject !== stream || this.events.signal.aborted) return;
      this.videoNeedsPlay = true;
      this.screen.setStatus('視聴操作の「映像を再生」を押してください。');
      this.notify();
    }
  }
  private bindPointer(): void {
    const listen = { signal: this.events.signal };
    const canvas = this.canvas;
    const position = ({ clientX, clientY }: PointerEvent) => {
      const area = canvas.getBoundingClientRect();
      return this.pointer.set(2 * (clientX - area.left) / area.width - 1, 1 - 2 * (clientY - area.top) / area.height);
    };
    canvas.addEventListener('pointerdown', event => {
      if (this.placementMode === null || this.pointerId !== null || event.button !== 0) return;
      if (!this.desktop.begin(this.binding.camera, position(event), this.placementMode, event.pointerId, event.clientX, event.clientY)) return;
      this.pointerId = event.pointerId;
      canvas.setPointerCapture(event.pointerId);
      canvas.focus({ preventScroll: true });
      event.preventDefault();
    }, listen);
    canvas.addEventListener('pointermove', event => {
      if (this.pointerId !== event.pointerId) return;
      if (this.desktop.move(this.binding.camera, position(event), event.pointerId, event.clientX, event.clientY)) this.notify();
    }, listen);
    const finish = (event: PointerEvent) => { if (this.pointerId === event.pointerId) this.finishDrag(); };
    canvas.addEventListener('pointerup', finish, listen);
    canvas.addEventListener('pointercancel', finish, listen);
    canvas.addEventListener('lostpointercapture', finish, listen);
    window.addEventListener('blur', () => this.finishDrag(), listen);
  }
  private finishDrag(): void {
    if (this.pointerId === null) return;
    const id = this.pointerId;
    this.pointerId = null;
    this.desktop.end(id);
    if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
  }
}
