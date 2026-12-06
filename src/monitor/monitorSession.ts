// @ts-expect-error The Node test runner needs the explicit extension for native TypeScript loading.
import { preserveMonitorOpusStereo } from './monitorAudioNegotiation.ts';
// @ts-expect-error The Node test runner needs the explicit extension for native TypeScript loading.
import { MONITOR_TARGET_FRAME_RATE, monitorVideoSnapshot, type MonitorVideoSnapshot } from './monitorVideoMetrics.ts';

export type MonitorOutput = 'pc' | 'viewer' | 'both';

export type MonitorSharedAudio = {
  available: boolean;
  output: MonitorOutput;
  pcPlaybackSuppressed?: true;
};

export type MonitorConnectionState = {
  phase: 'idle' | 'waiting' | 'approval' | 'connecting' | 'connected' | 'ended' | 'failed';
  code?: string;
  verification?: string;
  audio: MonitorSharedAudio;
  audioPending?: boolean;
  detail: string;
};

type Description = { type: 'offer' | 'answer'; sdp: string };
type Authorization = { approvalRemainingMs: number; activityRemainingMs: number };
type Snapshot = {
  revision: number;
  phase: 'waiting' | 'pending' | 'approved' | 'closed';
  verification?: string;
  offer?: Description;
  answer?: Description;
  authorization?: Authorization;
  audio: MonitorSharedAudio;
};
type Credentials = { sessionId: string; token: string };
type SnapshotResult = { snapshot: Snapshot };
type Enrollment = Credentials & SnapshotResult;
type RetryEndpoint = 'poll' | 'audio';
type Endpoint = 'create' | 'join' | 'approve' | 'offer' | 'answer' | 'close' | RetryEndpoint;

type Connection = {
  controller: AbortController;
  state: MonitorConnectionState;
  credentials?: Credentials;
  peer?: RTCPeerConnection;
  video?: MediaStreamTrack;
  authorizationClock?: { wall: number; monotonic: number; elapsed: number };
  authorization?: { approvalDeadline: number; activityDeadline: number };
  authorizationTimer?: ReturnType<typeof setTimeout>;
  connectionTimer?: ReturnType<typeof setTimeout>;
  disconnectTimer?: ReturnType<typeof setTimeout>;
};

const SIGNAL_TIMEOUT = 15_000;
const MAX_APPROVAL_DURATION = 8 * 60 * 60_000;
const MAX_ACTIVITY_DURATION = 90_000;
const AUTHORIZATION_EXPIRED = '接続の有効期限が切れたため、共有を終了しました。';
const INITIAL_SIGNAL_RETRY_DELAY = 1_000;
const MAX_SIGNAL_RETRY_DELAY = 8_000;
const ICE_TIMEOUT = 8_000;
const CONNECTION_TIMEOUT = 30_000;
const DISCONNECT_GRACE = 5_000;
const CONNECTION_FAILURE = '接続が途切れました。配信元と同じネットワークを確認し、新しいコードで接続してください。';

class SignalError extends Error {
  readonly status: number;

  constructor(status: number) {
    super('Monitor signaling request failed');
    this.status = status;
  }
}

class MonitorFailure extends Error {}

function authorizationTime(connection: Connection): number {
  const wall = Date.now();
  const monotonic = performance.now();
  const previous = connection.authorizationClock;
  // Elapsed time includes suspension and cannot be reduced by turning back the system clock.
  const elapsed = previous ? previous.elapsed + Math.max(wall - previous.wall, monotonic - previous.monotonic) : 0;
  connection.authorizationClock = { wall, monotonic, elapsed };
  return elapsed;
}

function remainingAuthorization(value: number, limit: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new MonitorFailure('共有の有効期限を確認できません。配信サーバーを確認してください。');
  }
  return Math.min(value, limit);
}

function canRetrySignal(endpoint: RetryEndpoint, error: unknown): boolean {
  if (error instanceof SignalError) {
    return error.status === 408 || error.status === 429
      || (endpoint === 'poll' && error.status === 409) || (error.status >= 500 && error.status <= 599);
  }
  return error instanceof TypeError || (error instanceof DOMException && error.name === 'TimeoutError');
}

function waitForSignalRetry(delay: number, abort: AbortSignal): Promise<void> {
  abort.throwIfAborted();
  return new Promise(resolve => {
    const timer = setTimeout(finish, delay);
    function finish() {
      clearTimeout(timer);
      abort.removeEventListener('abort', finish);
      resolve();
    }
    abort.addEventListener('abort', finish, { once: true });
  });
}

async function signal<T>(
  endpoint: Endpoint,
  payload: Record<string, unknown>,
  credentials?: Credentials,
  sessionSignal?: AbortSignal,
): Promise<T> {
  const timeout = AbortSignal.timeout(SIGNAL_TIMEOUT);
  const response = await fetch(`/api/virtual-monitor/${endpoint}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(credentials && { Authorization: `Bearer ${credentials.token}` }),
    },
    cache: 'no-store',
    body: JSON.stringify(credentials ? { ...payload, sessionId: credentials.sessionId } : payload),
    signal: sessionSignal ? AbortSignal.any([sessionSignal, timeout]) : timeout,
    keepalive: endpoint === 'close',
  });
  if (!response.ok) throw new SignalError(response.status);
  return response.json();
}

function closeRemote(credentials: Credentials): void {
  void signal('close', {}, credentials).catch(() => {});
}

/** Engineering upper budget, not a minimum allocation or a quality guarantee. */
export function monitorVideoBitrate(settings: MediaTrackSettings): number {
  const positive = (value: number | undefined, fallback: number) => typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback;
  const pixels = positive(settings.width, 1280) * positive(settings.height, 720);
  const fps = Math.min(MONITOR_TARGET_FRAME_RATE, positive(settings.frameRate, MONITOR_TARGET_FRAME_RATE));
  return Math.round(Math.max(2_000_000, Math.min(12_000_000, pixels * fps * .1)));
}

function liveTrack(tracks: MediaStreamTrack[]): MediaStreamTrack | undefined {
  return tracks.find((track) => track.readyState === 'live');
}

function sameAudio(left: MonitorSharedAudio | undefined, right: MonitorSharedAudio): boolean {
  return left?.available === right.available && left.output === right.output
    && left.pcPlaybackSuppressed === right.pcPlaybackSuppressed;
}

function requireWebRTC(): void {
  if (globalThis.isSecureContext === false) {
    throw new MonitorFailure('仮想モニターの接続には HTTPS または localhost で開いたページが必要です。');
  }
  if (typeof RTCPeerConnection === 'undefined' || typeof MediaStream === 'undefined') {
    throw new MonitorFailure('このブラウザでは映像の接続に必要な WebRTC を利用できません。');
  }
}

function waitForIce(peer: RTCPeerConnection, abort: AbortSignal): Promise<void> {
  abort.throwIfAborted();
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', onChange);
      abort.removeEventListener('abort', onAbort);
    };
    const onChange = () => {
      if (peer.iceGatheringState !== 'complete') return;
      cleanup();
      resolve();
    };
    const onAbort = () => {
      cleanup();
      reject(abort.reason);
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new MonitorFailure(CONNECTION_FAILURE));
    }, ICE_TIMEOUT);
    peer.addEventListener('icegatheringstatechange', onChange);
    abort.addEventListener('abort', onAbort, { once: true });
  });
}

async function localDescription(
  peer: RTCPeerConnection,
  description: RTCSessionDescriptionInit,
  abort: AbortSignal,
  isCurrent: () => boolean,
): Promise<Description> {
  abort.throwIfAborted();
  if (!isCurrent()) throw new MonitorFailure(CONNECTION_FAILURE);
  const originalState = peer.signalingState;
  const originalLocalType = peer.localDescription?.type;
  const originalLocalSdp = peer.localDescription?.sdp;
  // UA compatibility workaround: JSEP 5.4/5.5 does not permit this local edit.
  // Keep the generated description for one safe fallback if the UA rejects it.
  const amendedSdp = typeof description.sdp === 'string' && (description.type === 'offer' || description.type === 'answer')
    ? preserveMonitorOpusStereo(description.sdp, description.type) : description.sdp;
  const amended = amendedSdp === description.sdp ? description : { ...description, sdp: amendedSdp };
  try {
    await peer.setLocalDescription(amended);
  } catch (error) {
    abort.throwIfAborted();
    const expectedState = description.type === 'offer' ? 'stable' : 'have-remote-offer';
    if (amended === description || !isCurrent() || peer.connectionState === 'closed'
      || originalState !== expectedState || peer.signalingState !== originalState
      || peer.localDescription?.type !== originalLocalType || peer.localDescription?.sdp !== originalLocalSdp) throw error;
    await peer.setLocalDescription(description);
  }
  await waitForIce(peer, abort);
  const gathered = peer.localDescription;
  if ((gathered?.type !== 'offer' && gathered?.type !== 'answer') || !gathered.sdp.includes('a=candidate:')) {
    throw new MonitorFailure(CONNECTION_FAILURE);
  }
  return { type: gathered.type, sdp: gathered.sdp };
}

abstract class MonitorSession<Active extends Connection> {
  protected current?: Active;
  private readonly onState: (state: MonitorConnectionState) => void;

  constructor(onState: (state: MonitorConnectionState) => void) {
    this.onState = onState;
  }

  async videoStats(): Promise<MonitorVideoSnapshot | null> {
    const connection = this.current;
    if (!connection?.peer || connection.state.phase !== 'connected') return null;
    const report = await connection.peer.getStats();
    return this.current === connection ? monitorVideoSnapshot(report) : null;
  }

  protected begin(connection: Active): void {
    if (this.current) this.release(this.current);
    this.current = connection;
    this.onState(connection.state);
  }

  protected publish(connection: Active, state: MonitorConnectionState): void {
    if (this.current !== connection) return;
    const previous = connection.state;
    if (previous.phase === state.phase && previous.detail === state.detail
      && previous.code === state.code && previous.verification === state.verification
      && previous.audioPending === state.audioPending && sameAudio(previous.audio, state.audio)) return;
    connection.state = state;
    this.onState(state);
  }

  protected bindEnrollment(connection: Active, enrollment: Enrollment): boolean {
    const { sessionId, token } = enrollment;
    if (this.current !== connection) {
      closeRemote({ sessionId, token });
      return false;
    }
    connection.credentials = { sessionId, token };
    return true;
  }

  protected async request<T extends SnapshotResult>(
    connection: Active,
    endpoint: Endpoint,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const requestedAt = authorizationTime(connection);
    this.checkAuthorization(connection, requestedAt);
    const abort = connection.controller.signal;
    const result = await signal<T>(endpoint, payload, connection.credentials, abort);
    this.checkAuthorization(connection, authorizationTime(connection));
    if (result.snapshot.phase === 'approved') {
      this.updateAuthorization(connection, result.snapshot.authorization, requestedAt);
    }
    return result;
  }

  private checkAuthorization(connection: Active, now: number): void {
    const authorization = connection.authorization;
    if (authorization && now >= Math.min(authorization.approvalDeadline, authorization.activityDeadline)) {
      this.finish(connection, 'ended', AUTHORIZATION_EXPIRED);
    }
    connection.controller.signal.throwIfAborted();
  }

  private updateAuthorization(connection: Active, reported: Authorization | undefined, requestedAt: number): void {
    const approval = requestedAt + remainingAuthorization(reported?.approvalRemainingMs ?? -1, MAX_APPROVAL_DURATION);
    const activity = requestedAt + remainingAuthorization(reported?.activityRemainingMs ?? -1, MAX_ACTIVITY_DURATION);
    const previous = connection.authorization;
    // A delayed reply must not extend approval or replace a more recent heartbeat.
    const approvalDeadline = Math.min(previous?.approvalDeadline ?? approval, approval);
    const activityDeadline = Math.max(previous?.activityDeadline ?? activity, activity);
    connection.authorization = { approvalDeadline, activityDeadline };
    const now = authorizationTime(connection);
    this.checkAuthorization(connection, now);
    clearTimeout(connection.authorizationTimer);
    connection.authorizationTimer = setTimeout(() => {
      this.finish(connection, 'ended', AUTHORIZATION_EXPIRED);
    }, Math.min(approvalDeadline, activityDeadline) - now);
  }

  protected async poll(connection: Active, snapshot: Snapshot, apply: (snapshot: Snapshot) => Promise<void>): Promise<void> {
    try {
      while (this.current === connection) {
        await apply(snapshot);
        if (this.current !== connection) return;
        const response = await this.retrySignal(connection, 'poll', () =>
          this.request(connection, 'poll', { revision: snapshot.revision }));
        snapshot = response.snapshot;
      }
    } catch (error) {
      this.failSignaling(connection, error);
    }
  }

  protected async retrySignal<Result>(
    connection: Active,
    endpoint: RetryEndpoint,
    perform: () => Promise<Result>,
  ): Promise<Result> {
    const abort = connection.controller.signal;
    let delay = INITIAL_SIGNAL_RETRY_DELAY;
    while (true) {
      abort.throwIfAborted();
      try {
        return await perform();
      } catch (error) {
        abort.throwIfAborted();
        // An established peer can keep carrying media during a signaling outage.
        if (connection.state.phase !== 'connected' || connection.video?.readyState !== 'live' || !canRetrySignal(endpoint, error)) {
          throw error;
        }
        await waitForSignalRetry(delay, abort);
        delay = Math.min(delay * 2, MAX_SIGNAL_RETRY_DELAY);
      }
    }
  }

  protected startConnectionTimer(connection: Active): void {
    connection.connectionTimer ??= setTimeout(() => {
      this.finish(connection, 'failed', CONNECTION_FAILURE);
    }, CONNECTION_TIMEOUT);
  }

  protected clearConnectionTimer(connection: Active): void {
    clearTimeout(connection.connectionTimer);
    connection.connectionTimer = undefined;
  }

  protected createPeer(connection: Active, onConnected: () => void): RTCPeerConnection {
    connection.controller.signal.throwIfAborted();
    const peer = new RTCPeerConnection({ iceServers: [] });
    connection.peer = peer;
    peer.addEventListener('connectionstatechange', () => {
      switch (peer.connectionState) {
        case 'connected':
          clearTimeout(connection.disconnectTimer);
          connection.disconnectTimer = undefined;
          onConnected();
          break;
        case 'disconnected':
          connection.disconnectTimer ??= setTimeout(() => {
            this.finish(connection, 'failed', CONNECTION_FAILURE);
          }, DISCONNECT_GRACE);
          break;
        case 'failed':
        case 'closed':
          this.finish(connection, 'failed', CONNECTION_FAILURE);
          break;
      }
    }, { signal: connection.controller.signal });
    return peer;
  }

  protected finish(
    connection: Active,
    phase: 'ended' | 'failed',
    detail: string,
    notifyServer = true,
  ): void {
    if (this.current !== connection) return;
    this.release(connection, notifyServer);
    this.onState({ phase, detail, audio: { available: false, output: connection.state.audio.output } });
  }

  protected fail(connection: Active, error: unknown, detail = '接続を完了できませんでした。新しいコードで接続してください。'): void {
    this.finish(connection, 'failed', error instanceof MonitorFailure ? error.message : detail);
  }

  protected failSignaling(connection: Active, error: unknown, detail?: string): void {
    if (error instanceof SignalError && error.status === 404) {
      this.finish(connection, 'ended', '接続の有効期限が切れたか、共有が終了しました。', false);
      return;
    }
    this.fail(connection, error, detail);
  }

  protected abstract releaseMedia(connection: Active): void;

  private release(connection: Active, notifyServer = true): void {
    this.current = undefined;
    connection.controller.abort();
    clearTimeout(connection.authorizationTimer);
    clearTimeout(connection.connectionTimer);
    clearTimeout(connection.disconnectTimer);
    connection.peer?.close();
    this.releaseMedia(connection);
    if (notifyServer && connection.credentials) closeRemote(connection.credentials);
  }
}

type SenderConnection = Connection & {
  stream: MediaStream;
  audioTrack?: MediaStreamTrack;
  audioWrite?: Promise<void>;
  announcedAudio?: MonitorSharedAudio;
  audioSequence: number;
  code?: string;
  decision?: boolean;
};

export class MonitorSender extends MonitorSession<SenderConnection> {
  constructor({ onState }: { onState: (state: MonitorConnectionState) => void }) {
    super(onState);
  }

  async start(stream: MediaStream, audio: MonitorSharedAudio): Promise<void> {
    if (this.current?.stream === stream) return;
    const connection: SenderConnection = {
      stream,
      video: liveTrack(stream.getVideoTracks()),
      audioTrack: liveTrack(stream.getAudioTracks()),
      audioSequence: 1,
      controller: new AbortController(),
      state: {
        phase: 'waiting',
        detail: '共有の準備中です。',
        audio: { available: false, output: audio.output },
      },
    };
    this.begin(connection);
    try {
      requireWebRTC();
      if (!connection.video) throw new MonitorFailure('画面映像を取得できませんでした。共有する画面を選び直してください。');
      const listener = { signal: connection.controller.signal, once: true };
      connection.video.addEventListener('ended', () => {
        this.finish(connection, 'ended', '画面共有が停止されました。');
      }, listener);
      connection.audioTrack?.addEventListener('ended', () => {
        void this.updateAudio({ available: false, output: connection.state.audio.output });
      }, listener);
      await this.updateAudio(audio);
      if (this.current !== connection) return;
      // Allow a late allocation to return its credentials so a canceled attempt can close it.
      const enrollment = await signal<Enrollment & { code: string }>('create', {});
      if (!this.bindEnrollment(connection, enrollment)) return;
      connection.code = enrollment.code;
      connection.announcedAudio = enrollment.snapshot.audio;
      await this.writeAudio(connection);
      if (this.current !== connection) return;
      void this.poll(connection, enrollment.snapshot, (snapshot) => this.apply(connection, snapshot));
    } catch (error) {
      this.fail(connection, error, '画面共有を開始できませんでした。接続先を確認して、共有を開始し直してください。');
    }
  }

  async decide(accept: boolean): Promise<void> {
    const connection = this.current;
    if (!connection || connection.state.phase !== 'approval' || connection.decision !== undefined) return;
    connection.decision = accept;
    try {
      // A rejected request never creates a peer or attaches any media.
      const { snapshot } = await this.request<SnapshotResult>(connection, 'approve', { accept });
      if (snapshot.phase === 'closed') {
        this.finish(connection, 'ended', '接続を拒否し、共有を終了しました。', false);
      }
    } catch (error) {
      this.fail(connection, error, '接続の確認を完了できませんでした。共有を開始し直してください。');
    }
  }

  async updateAudio(audio: MonitorSharedAudio): Promise<void> {
    const connection = this.current;
    if (!connection) return;
    const available = audio.available && connection.audioTrack?.readyState === 'live';
    if (connection.audioTrack) connection.audioTrack.enabled = available && audio.output !== 'pc';
    const effectiveAudio: MonitorSharedAudio = { available, output: audio.output };
    if (available && audio.pcPlaybackSuppressed) effectiveAudio.pcPlaybackSuppressed = true;
    if (!sameAudio(connection.state.audio, effectiveAudio)) ++connection.audioSequence;
    this.publish(connection, { ...connection.state, audio: effectiveAudio });
    if (!connection.credentials) return;
    try {
      await this.writeAudio(connection);
    } catch (error) {
      this.failSignaling(connection, error, '音声の設定を接続先へ送れなかったため、画面共有を終了しました。');
    }
  }

  stop(): void {
    if (this.current) this.finish(this.current, 'ended', '画面共有を停止しました。');
  }

  protected releaseMedia(connection: SenderConnection): void {
    for (const track of connection.stream.getTracks()) track.stop();
  }

  private writeAudio(connection: SenderConnection): Promise<void> {
    if (connection.audioWrite) return connection.audioWrite;
    if (sameAudio(connection.announcedAudio, connection.state.audio)) return Promise.resolve();
    const writing = this.flushAudio(connection);
    connection.audioWrite = writing;
    this.publish(connection, { ...connection.state, audioPending: true });
    return writing;
  }

  private async flushAudio(connection: SenderConnection): Promise<void> {
    try {
      while (!sameAudio(connection.announcedAudio, connection.state.audio)) {
        await this.retrySignal(connection, 'audio', async () => {
          const { audio } = connection.state;
          // If the response is lost, the server may already have applied the change.
          connection.announcedAudio = undefined;
          await this.request(connection, 'audio', { audio, audioSequence: connection.audioSequence });
          connection.announcedAudio = audio;
        });
      }
    } finally {
      connection.audioWrite = undefined;
    }
    this.publish(connection, { ...connection.state, audioPending: false });
  }

  private async apply(connection: SenderConnection, snapshot: Snapshot): Promise<void> {
    const { audio } = connection.state;
    switch (snapshot.phase) {
      case 'closed':
        this.finish(connection, 'ended', connection.decision === false
          ? '接続を拒否し、共有を終了しました。'
          : '接続先が切断したか、共有が終了しました。', false);
        return;
      case 'waiting':
        this.publish(connection, { phase: 'waiting', code: connection.code, audio, detail: '視聴先からの接続を待っています。' });
        return;
      case 'pending':
        this.publish(connection, {
          phase: 'approval', code: connection.code, verification: snapshot.verification, audio,
          detail: '視聴先に表示された確認番号を照合し、接続を許可してください。',
        });
        return;
      case 'approved':
        break;
    }
    const abort = connection.controller.signal;
    let peer = connection.peer;
    if (!peer) {
      if (!connection.video || connection.video.readyState !== 'live') {
        this.finish(connection, 'ended', '画面共有が停止されました。');
        return;
      }
      this.startConnectionTimer(connection);
      this.publish(connection, { phase: 'connecting', audio, detail: '視聴先に接続しています。' });
      peer = this.createPeer(connection, () => {
        this.clearConnectionTimer(connection);
        this.publish(connection, { ...connection.state, phase: 'connected', detail: '画面を共有しています。' });
      });
      const options: RTCRtpTransceiverInit = { direction: 'sendonly', streams: [connection.stream] };
      peer.addTransceiver(connection.video, { ...options, sendEncodings: [{ maxFramerate: MONITOR_TARGET_FRAME_RATE, maxBitrate: monitorVideoBitrate(connection.video.getSettings?.() ?? {}) }] });
      if (connection.audioTrack?.readyState === 'live') peer.addTransceiver(connection.audioTrack, options);
      const offer = await localDescription(peer, await peer.createOffer(), abort, () => this.current === connection && connection.peer === peer);
      await this.request(connection, 'offer', { description: offer });
    }
    if (snapshot.answer && peer.remoteDescription === null) {
      abort.throwIfAborted();
      await peer.setRemoteDescription(snapshot.answer);
    }
  }
}

type ReceiverConnection = Connection & {
  code: string;
  stream?: MediaStream;
  streamPublished: boolean;
};

export class MonitorReceiver extends MonitorSession<ReceiverConnection> {
  private readonly onStream: (stream: MediaStream | null) => void;

  constructor({ onState, onStream }: {
    onState: (state: MonitorConnectionState) => void;
    onStream: (stream: MediaStream | null) => void;
  }) {
    super(onState);
    this.onStream = onStream;
  }

  async connect(code: string): Promise<void> {
    const normalized = code.replace(/[\s-]/g, '').toUpperCase();
    if (this.current?.code === normalized) return;
    const connection: ReceiverConnection = {
      code: normalized,
      streamPublished: false,
      controller: new AbortController(),
      state: {
        phase: 'connecting',
        detail: '接続コードを確認しています。',
        audio: { available: false, output: 'both' },
      },
    };
    this.begin(connection);
    try {
      requireWebRTC();
      if (this.current !== connection) return;
      // Allow a late allocation to return its credentials so a canceled attempt can close it.
      const enrollment = await signal<Enrollment>('join', { code: normalized });
      if (!this.bindEnrollment(connection, enrollment)) return;
      void this.poll(connection, enrollment.snapshot, (snapshot) => this.apply(connection, snapshot));
    } catch (error) {
      const detail = error instanceof SignalError && [400, 404, 409].includes(error.status)
        ? '接続コードを使えません。配信元に表示された新しいコードを入力してください。'
        : '配信元に接続できませんでした。ネットワークを確認して、接続し直してください。';
      this.fail(connection, error, detail);
    }
  }

  disconnect(): void {
    if (this.current) this.finish(this.current, 'ended', '接続を切断しました。');
  }

  protected releaseMedia(connection: ReceiverConnection): void {
    for (const track of connection.stream?.getTracks() ?? []) track.stop();
    if (connection.streamPublished) this.onStream(null);
  }

  private async apply(connection: ReceiverConnection, snapshot: Snapshot): Promise<void> {
    const { audio } = snapshot;
    if (snapshot.phase === 'closed') {
      this.finish(connection, 'ended', '配信元が接続を拒否したか、画面共有を終了しました。', false);
      return;
    }
    if (snapshot.phase === 'pending' || snapshot.phase === 'waiting') {
      this.publish(connection, {
        phase: 'approval', verification: snapshot.verification, audio,
        detail: '確認番号を配信元と照合し、接続の許可を待ってください。',
      });
      return;
    }
    if (connection.state.phase === 'connected') {
      this.publish(connection, { ...connection.state, audio });
      return;
    }
    this.startConnectionTimer(connection);
    this.publish(connection, { phase: 'connecting', audio, detail: '共有映像に接続しています。' });
    if (!snapshot.offer || connection.peer) return;

    const abort = connection.controller.signal;
    const stream = new MediaStream();
    connection.stream = stream;
    const peer = this.createPeer(connection, () => {
      this.publishStream(connection);
    });
    peer.addEventListener('track', ({ track }) => {
      stream.addTrack(track);
      if (track.kind === 'video') {
        track.addEventListener('ended', () => {
          this.finish(connection, 'ended', '共有映像が終了しました。');
        }, { signal: abort, once: true });
      }
      // addTrack() changes our own container without firing its addtrack event.
      // Notify the media owner even after the initial video was published.
      this.publishStream(connection, true);
    }, { signal: abort });
    await peer.setRemoteDescription(snapshot.offer);
    abort.throwIfAborted();
    const answer = await localDescription(peer, await peer.createAnswer(), abort, () => this.current === connection && connection.peer === peer);
    await this.request(connection, 'answer', { description: answer });
  }

  private publishStream(connection: ReceiverConnection, mediaChanged = false): void {
    const { peer, stream } = connection;
    const video = stream && liveTrack(stream.getVideoTracks());
    if (peer?.connectionState !== 'connected' || !stream || !video) return;
    connection.video = video;
    this.clearConnectionTimer(connection);
    if (!connection.streamPublished || mediaChanged) {
      connection.streamPublished = true;
      this.onStream(stream);
    }
    this.publish(connection, { phase: 'connected', audio: connection.state.audio, detail: '共有映像を受信しています。' });
  }
}
