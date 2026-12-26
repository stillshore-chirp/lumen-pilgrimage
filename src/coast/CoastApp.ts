import { beginRendererCaptureFrame } from './world/PlanarReflectionPass';
import { NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Vector3, WebGLRenderer, type Scene } from 'three';
import { CoastAudio } from './CoastAudio';
import { CoastXR } from './CoastXR';
import { createLakeKotoTransport, type LakeKotoControls } from './lakeKotoTransport';
import type { ImmersiveStatus } from '../xr/ImmersiveSession';
import { applyImmersiveRenderQuality } from '../xr/ImmersiveRenderQuality';
import { ImmersiveMirror } from '../xr/ImmersiveMirror';
import { yieldPresentationFrames } from '../xr/presentationYield';
import { CoastControls, EYE_HEIGHT, describeCoastInputOperations, desktopPostureFrameSeconds,
  type CoastMovement, type CoastNavigation } from './CoastControls';
import { DesktopGrab, type DesktopGrabTarget } from './DesktopGrab';
import { createDesktopGrabOcclusion } from './desktopGrabOcclusion';
import type { MonitorTheater } from '../monitor/monitorObject';
import type { WorldMonitorOutput, WorldMonitorPlaybackFactory } from '../monitor/monitorAudio';
import type { MonitorView, MonitorViewBinding } from '../monitor/monitorView';
import type { CoastBirdCue } from './coastBirdCue';
import { EXPLORATION_WORLDS, findDestination, type ExplorationWorldId } from './coastDestinations';
import { decideTravel, parseStartupRoute, readInitialExplorationState, urlForTime } from './explorationRoute';
import { createExplorationSoundController, type ExplorationSoundController } from './ExplorationSoundController';
import { DesktopPresentation } from './DesktopPresentation';
import { CoastWorld, type CoastQuality } from './CoastWorld';
import type { ResidenceControlSection } from './ResidenceControlTypes';
import type { CoastTimeOfDay } from './world/coastAtmosphere';
import type { CinemaControls } from './world/cinema/CinemaControls';
import { createCinemaSeatTransition } from './world/cinema/cinemaSeatTransition';
import { KASUMI_FOV } from './world/kasumi/kasumiLayout';
import { SIDEREAL_FOV } from './world/sidereal/siderealLayout';
import { LAKE_VIEW_FOV, LAKE_VIEW_VERTICAL_OFFSET } from './world/lake/lakeLayout';
import type { LakeSettings } from './world/lake/lakeSettings';
import { disposeSceneDrawables } from './disposeSceneDrawables';
import type { WorldLightingControl } from './WorldLightingControl';
import { ResidenceShaderPreparation } from './world/residence/residenceShaderPreparation';
import { SceneShaderPreparation } from './SceneShaderPreparation';
import { ArrivalGeometry } from './ArrivalGeometry';
import { SceneTexturePreparation } from './SceneTexturePreparation';
import { groundHeight } from './terrain';
import { ExplorationUIHost, handleSceneEditingEscape } from './ui/ExplorationUIHost';
import { ExplorationViews } from './ui/ExplorationViews';
import { createExplorationRuntimeBindings } from './ui/ExplorationRuntimeBindings';
import type { UIAvailability, UICatalogEntry } from './ui/ExplorationCommands';
import './coast.css';

const qualitySettings = {
  light: { desktopResolution: 0.80 },
  high: { desktopResolution: 1.75 },
} satisfies Record<CoastQuality, { desktopResolution: number }>;
const FOV_STORAGE_KEY = 'lumen-pilgrimage:fov';

const movementLabels: Record<CoastMovement, string> = {
  walk: '歩行', crouch: 'しゃがみ', wade: '浅瀬', swim: '遊泳', dive: '潜水', flight: '自由飛行',
};

interface ExplorationWorld extends WorldLightingControl {
  readonly scene: Scene;
  readonly theater?: MonitorTheater;
  readonly monitorAudio?: WorldMonitorPlaybackFactory;
  readonly monitorAudioOutputs?: readonly WorldMonitorOutput[];
  readonly grabTargets?: readonly DesktopGrabTarget[];
  setQuality(quality: CoastQuality): void;
  setTimeOfDay(time: CoastTimeOfDay): void;
  update(elapsed: number, camera: PerspectiveCamera): readonly CoastBirdCue[];
  prepareRender?(renderer: WebGLRenderer, camera: PerspectiveCamera): void;
  diveObstacleHeight?(x: number, z: number): number | undefined;
  dispose(): void;
}

type ExplorationAudio = Pick<CoastAudio, 'start' | 'isRunning' | 'setMix' | 'dispose'> & {
  update(position: Vector3, forward: Vector3, up: Vector3, elapsed: number, movement: CoastMovement,
    birdCues: readonly CoastBirdCue[], grounded: boolean, navigationPosition: Vector3): void;
  setTimeOfDay?(time: CoastTimeOfDay): void;
  prepare?(): Promise<void>;
};

interface ExplorationInteraction {
  label(position: Vector3, facing: Vector3): string | null;
  invoke(): void | { readonly openSection: string };
}

export type ExplorationScene = {
  readonly world: ExplorationWorld;
  readonly audio: ExplorationAudio;
  readonly interaction?: ExplorationInteraction;
  readonly residenceControls?: readonly ResidenceControlSection[];
  readonly cinemaControls?: CinemaControls;
  readonly lakeSettings?: LakeSettings;
  readonly lakeKoto?: LakeKotoControls;
  readonly sceneOperations?: readonly UICatalogEntry[];
} & (
  | { readonly id: 'coast'; readonly navigation?: never }
  | { readonly id: Exclude<ExplorationWorldId, 'coast'>; readonly navigation: CoastNavigation }
);

export async function loadExplorationScene(worldId: ExplorationWorldId, signal?: AbortSignal): Promise<ExplorationScene> {
  switch (worldId) {
    case 'residence': return (await import('./world/residence/ResidenceWorld')).loadResidenceScene();
    case 'cinema': return (await import('./world/cinema/CinemaWorld')).loadCinemaScene();
    case 'atrium': return (await import('./world/atrium/AtriumWorld')).loadAtriumScene();
    case 'kasumi': return (await import('./world/kasumi/KasumiWorld')).loadKasumiScene();
    case 'sidereal': return (await import('./world/sidereal/SiderealWorld')).loadSiderealScene();
    case 'lake': return (await import('./world/lake/LakeWorld')).loadLakeScene();
    case 'overlook': return (await import('./world/overlook/OverlookWorld')).loadOverlookScene();
    case 'coast': return { id: 'coast', world: await CoastWorld.create({ signal }), audio: new CoastAudio() };
  }
}

function readHistoryIndex(state: unknown): number {
  if (state && typeof state === 'object' && 'coastWorldIndex' in state
    && typeof state.coastWorldIndex === 'number') return state.coastWorldIndex;
  return 0;
}

type TravelShaderPreparation = {
  matricesReady?: boolean;
  geometry?: ArrivalGeometry;
  preparation?: SceneShaderPreparation;
  readonly textures: SceneTexturePreparation;
  readonly scene: Scene;
  readonly signal: AbortSignal;
  readonly camera: PerspectiveCamera;
  readonly quality: CoastQuality;
  readonly qualityGeneration: number;
};

export class CoastApp {
  private readonly world: ExplorationWorld;
  private readonly worldId: ExplorationWorldId;
  private readonly pcVR: boolean;
  private readonly audio: ExplorationAudio;
  private readonly audioControls: ExplorationSoundController;
  private readonly camera: PerspectiveCamera;
  private readonly desktopCamera = new PerspectiveCamera();
  private readonly reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)');
  private readonly defaultFov: number;
  private presentation?: DesktopPresentation;
  private readonly canvasLabel: string;
  private readonly ui: HTMLElement;
  private readonly uiHost: ExplorationUIHost;
  private readonly views: ExplorationViews;
  private readonly runtimeBindings: ReturnType<typeof createExplorationRuntimeBindings<CoastApp, PerspectiveCamera>>;
  private readonly events = new AbortController();
  private nativeInput?: { current: CoastApp; lifetime: AbortController };
  private readonly travelStatus = document.createElement('p');
  private readonly xr: CoastXR;
  private readonly residenceShaders?: ResidenceShaderPreparation;
  private readonly immersiveMirror?: ImmersiveMirror;
  private xrSupported = false;
  private xrStatus?: ImmersiveStatus;
  private unsubscribeXR?: () => void;
  private unsubscribeMonitor?: () => void;
  private readonly subscriptions: (() => void)[] = [];
  private readonly lockView: () => void;
  private readonly forward = new Vector3();
  private readonly up = new Vector3();
  private readonly controls: CoastControls;
  private readonly desktopGrab: DesktopGrab;
  private readonly grabOccluded: ReturnType<typeof createDesktopGrabOcclusion>;
  private readonly grabHint = document.createElement('div');
  private readonly resize: ResizeObserver;
  private readonly interaction?: ExplorationInteraction;
  private readonly interactionButton?: HTMLButtonElement;
  private readonly cinemaControls?: CinemaControls;
  private readonly lakeSettings?: LakeSettings;
  private readonly seatTransition?: ReturnType<typeof createCinemaSeatTransition>;
  private loadingTravel = false;
  private hasRetainedCinemaScreening = false;
  private showTravelStatusUntil = 0;
  private monitor?: MonitorView;
  private monitorLoading = false;
  private monitorFailed = false;
  private qualityTarget?: CoastQuality;
  private qualityRequest = 0;
  private lastPlaceId: string;
  private time: CoastTimeOfDay;
  private quality: CoastQuality;
  private lastFrame = 0;
  private elapsed = 0;
  private disposed = false;
  private travelRequest = 0;
  private travelBuildAbort: AbortController | undefined;
  private travelShaders: TravelShaderPreparation | undefined;
  private restoringHistory = false;
  private refreshGrabHintAt = 0;

  constructor(
    private readonly mount: HTMLElement,
    loaded: ExplorationScene,
    private currentUrl = new URL(location.href),
    private readonly renderer = new WebGLRenderer({ antialias: true, powerPreference: 'high-performance' }),
    private currentHistoryIndex = readHistoryIndex(history.state),
    xr?: CoastXR,
  ) {
    this.worldId = loaded.id;
    this.pcVR = currentUrl.searchParams.get('vr') === 'pc';
    if (this.pcVR) this.immersiveMirror = new ImmersiveMirror(this.renderer);
    this.quality = this.pcVR ? 'high' : 'light';
    this.xr = xr ?? new CoastXR(this.renderer);
    this.world = loaded.world;
    this.audio = loaded.audio;
    this.interaction = loaded.interaction;
    this.cinemaControls = loaded.cinemaControls;
    this.lakeSettings = loaded.lakeSettings;
    const initial = readInitialExplorationState(this.worldId, currentUrl.search);
    const description = EXPLORATION_WORLDS.find(world => world.id === this.worldId)!;
    const residence = this.worldId === 'residence', cinema = this.worldId === 'cinema';
    const atrium = this.worldId === 'atrium', lake = this.worldId === 'lake', overlook = this.worldId === 'overlook';
    if (residence && this.renderer.xr.enabled) this.residenceShaders = new ResidenceShaderPreparation(this.renderer, this.world.scene);
    if (cinema) this.seatTransition = createCinemaSeatTransition(this.world.scene);
    this.camera = atrium ? new PerspectiveCamera(42, 1, .08, 92)
      : overlook ? new PerspectiveCamera(54, 1, .20, 43500)
      : this.worldId === 'kasumi' ? new PerspectiveCamera(KASUMI_FOV, 1, .08, 1800)
      : this.worldId === 'sidereal' ? new PerspectiveCamera(SIDEREAL_FOV, 1, .08, 3000)
      : lake ? new PerspectiveCamera(LAKE_VIEW_FOV, 1, .10, 2400)
      : new PerspectiveCamera(60, 1, residence || cinema ? .08 : .12, residence ? 43500 : cinema ? 110 : 2500);
    if (lake) this.camera.setViewOffset(1, 1, 0, LAKE_VIEW_VERTICAL_OFFSET, 1, 1);
    this.defaultFov = this.camera.fov;
    try {
      const stored = Number(localStorage.getItem(FOV_STORAGE_KEY));
      if (Number.isInteger(stored) && stored >= 40 && stored <= 95) this.camera.fov = stored;
    } catch { /* FOV remains adjustable for this page. */ }
    this.camera.updateProjectionMatrix();
    this.grabOccluded = createDesktopGrabOcclusion(this.world.scene);
    this.desktopGrab = new DesktopGrab(this.desktopCamera, this.world.grabTargets, this.grabOccluded);
    this.runtimeBindings = createExplorationRuntimeBindings<CoastApp, PerspectiveCamera>({
      start: previous => this.startRuntime(previous),
      look: () => { if (!this.renderer.xr.isPresenting && !this.sceneInputBlocked()) this.controls.requestLock(); },
      grab: () => {
        if (this.desktopGrabBlocked()) return true;
        this.desktopViewer;
        this.refreshGrabHintAt = 0;
        return this.desktopGrab.toggle(this.monitor?.grabTarget);
      },
      interact: viewer => this.invokeInteraction(viewer), history: this.onPopState, viewport: () => this.resizeViewport(),
    });
    this.time = initial.time;
    this.world.setTimeOfDay(this.time);
    this.audio.setTimeOfDay?.(this.time);
    const destination = findDestination(this.worldId, initial.placeId) ?? description.places[0];
    this.lastPlaceId = destination.id;
    this.canvasLabel = `${description.label}の探索画面`;
    const canvas = this.renderer.domElement;
    this.controls = new CoastControls(this.camera, canvas, {
      onGrabKey: () => {
        return this.runtimeBindings.grab();
      },
      diveObstacleHeight: (x, z) => this.world.diveObstacleHeight?.(x, z),
      onMovementChange: () => this.uiHost?.refresh(),
      onLockChange: (locked, externalUnlock) => {
        if (this.ui?.isConnected) this.mount.classList.toggle('coast-locked', locked);
        if (externalUnlock) this.openMenuAfterPointerUnlock();
      },
      onLockError: () => this.showTravelStatus('視点操作を開始できませんでした。メニューの「探索を再開」をもう一度押してください。'),
    }, loaded.navigation, !this.renderer.xr.isPresenting);
    this.controls.relocate(destination);
    this.desktopViewer;
    this.lockView = this.runtimeBindings.look;
    this.audioControls = createExplorationSoundController({ worldId: this.worldId, audio: this.audio,
      screening: () => {
        const cinema = this.cinemaControls;
        if (!cinema) return false;
        const screening = cinema.localScreening;
        return cinema.samplePlaying || screening.playing || screening.blocked;
      },
      onMasterVolume: master => this.monitor?.setMasterVolume(master) });
    const koto = loaded.lakeKoto ? createLakeKotoTransport(loaded.lakeKoto) : undefined;
    this.views = new ExplorationViews({
      worldId: this.worldId, world: this.world, sound: this.audioControls, sections: loaded.residenceControls ?? [],
      cinema: loaded.cinemaControls, lake: loaded.lakeSettings, koto,
      sceneOperations: [...this.runtimeBindings.operations, ...describeCoastInputOperations(), ...(loaded.sceneOperations ?? [])],
      time: () => this.time, setTime: time => this.setTimeOfDay(time), quality: () => this.quality,
      qualityRequested: () => this.qualityTarget,
      qualityPending: () => this.qualityTarget !== undefined, setQuality: quality => this.requestQuality(quality),
      fieldOfView: () => this.camera.fov, setFieldOfView: value => this.setFieldOfView(value),
      canFly: () => !this.controls.flightUnavailable, flightUnavailable: () => this.controls.flightUnavailable,
      flying: () => this.controls.currentMovement === 'flight', toggleFlight: () => this.controls.toggleFlight(),
      posture: () => this.controls.viewPosture,
      postureAvailability: value => this.renderer.xr.isPresenting ? this.xr.readPostureAvailability(value) : this.controls.readPostureAvailability(value),
      setPosture: value => { if (this.renderer.xr.isPresenting) this.xr.requestPosture(value); else this.controls.requestPosture(value); },
      travel: (world, place) => this.goTo(world, place), lastPlace: () => this.lastPlaceId,
      monitor: () => this.monitor, monitorLoading: () => this.monitorLoading, monitorFailed: () => this.monitorFailed,
      reloadMonitor: () => { void this.ensureMonitor(); }, immersive: () => this.renderer.xr.isPresenting,
      xrInteraction: this.xr,
      xrState: () => this.readXRState(), toggleXR: () => this.toggleXR(), status: () => this.travelStatus.textContent ?? '',
    });
    this.uiHost = new ExplorationUIHost({
      canvas, buildView: (route, host) => this.views.build(route, host), buildExtension: (route, host) => this.views.extension(route, host),
      decorateView: (route, body) => this.views.decorate(route, body),
      recoveryRouteFor: id => this.views.routeForCommand(id),
      beforeOpen: () => { this.controls.releaseInput(); this.desktopGrab.release(); this.monitor?.releaseGrab(); this.monitor?.setPlacementMode(null); },
      beforeClose: () => { this.monitor?.setPlacementMode(null); this.controls.releaseInput(); },
      onRoute: route => {
        this.views.routeChanged(route);
        if (route.kind === 'watch' || route.kind === 'browser-preparation') void this.ensureMonitor();
      },
      onControlFocus: id => this.views.focusControl(id), worldLabel: () => description.label,
      movementLabel: () => (cinema || atrium) && this.controls.currentMovement === 'crouch' ? '座位' : movementLabels[this.controls.currentMovement],
      isImmersive: () => this.renderer.xr.isPresenting, isEditing: () => this.monitor?.blocksSceneInput === true,
      summary: () => {
        const state = this.monitor?.read();
        if (!state || (!state.connection.active && !state.connection.localPairingPending)) return '';
        const target = state.display.targets.find(item => item.id === state.display.target)?.label ?? '浮遊モニター';
        return state.connection.phase === 'connected' ? `${target} · ${state.audio.statusLabel}` : '画面共有の接続を準備中';
      },
      appliedQuality: () => this.quality, pendingQuality: () => this.qualityTarget,
      lockView: this.lockView, prepareBrowser: task => this.prepareBrowser(task),
    });
    this.ui = this.uiHost.element;
    this.grabHint.className = 'coast-grab-hint'; this.grabHint.setAttribute('role', 'status'); this.grabHint.hidden = true;
    const reticle = document.createElement('div'); reticle.className = 'coast-reticle'; reticle.setAttribute('aria-hidden', 'true');
    this.travelStatus.className = 'exploration-travel-status'; this.travelStatus.setAttribute('role', 'status'); this.travelStatus.hidden = true;
    this.ui.append(this.grabHint, reticle, this.travelStatus);
    if (this.interaction) {
      this.interactionButton = document.createElement('button'); this.interactionButton.type = 'button';
      this.interactionButton.className = 'coast-interact'; this.interactionButton.hidden = true;
      this.interactionButton.setAttribute('aria-keyshortcuts', 'E');
      this.interactionButton.addEventListener('click', () => { if (this.runtimeBindings.interact() && !this.uiHost.active) canvas.focus({ preventScroll: true }); });
      this.ui.append(this.interactionButton);
    }
    this.subscriptions.push(this.audioControls.subscribe(() => this.uiHost.refresh()));
    if (loaded.cinemaControls) this.subscriptions.push(loaded.cinemaControls.subscribe(() => this.uiHost.refresh()));
    koto?.observe(() => this.uiHost.refresh());
    this.resize = new ResizeObserver(this.runtimeBindings.viewport);
  }

  start(previous?: CoastApp): Promise<void> { return this.runtimeBindings.start(previous); }

  private async startRuntime(previous?: CoastApp): Promise<void> {
    await this.prepareStart();
    if (!this.disposed && !this.events.signal.aborted) this.commitStart(previous);
  }

  private async prepareStart(requestSignal?: AbortSignal): Promise<void> {
    // A cancelled travel retires its unpublished candidate, including waits when
    // neither the Window nor XR clock will produce another callback.
    const abort = () => this.events.abort(null);
    requestSignal?.addEventListener('abort', abort, { once: true });
    if (requestSignal?.aborted) abort();
    try {
      if (!this.audio.prepare || this.disposed || this.events.signal.aborted) return;
      // Give the existing loading status a paint before context construction.
      await yieldPresentationFrames(this.renderer.xr, this.events.signal);
      if (this.disposed || this.events.signal.aborted) return;
      const preparation = this.audio.prepare().catch(() => undefined);
      await new Promise<void>(resolve => {
        const signal = this.events.signal;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true; signal.removeEventListener('abort', finish); resolve();
        };
        signal.addEventListener('abort', finish, { once: true });
        void preparation.then(finish);
        if (signal.aborted) finish();
      });
    } finally { requestSignal?.removeEventListener('abort', abort); }
  }

  /** The canvas and document live across travel. Route their events to the
   * committed world only; never retain a candidate or a retired world. */
  private static bindNativeInput(canvas: HTMLCanvasElement, owner: NonNullable<CoastApp['nativeInput']>): void {
    const listeners = { signal: owner.lifetime.signal };
    const reset = () => {
      const app = owner.current;
      if (app.residenceShaders) { app.residenceShaders.reset(); app.uiHost.refresh(); }
    };
    canvas.addEventListener('click', () => owner.current.lockView(), listeners);
    canvas.addEventListener('webglcontextlost', reset, listeners);
    canvas.addEventListener('webglcontextrestored', reset, listeners);
    window.addEventListener('keydown', event => owner.current.onSceneKey(event), listeners);
    window.addEventListener('keydown', event => owner.current.onPlacementKey(event), { ...listeners, capture: true });
    window.addEventListener('click', event => owner.current.onUserGesture(event), listeners);
    window.addEventListener('keydown', event => owner.current.onUserGesture(event), listeners);
    window.addEventListener('popstate', () => owner.current.runtimeBindings.history(), listeners);
    window.addEventListener('pagehide', event => owner.current.onPageHide(event), listeners);
    window.addEventListener('pageshow', event => owner.current.onPageShow(event), listeners);
  }

  private commitStart(previous?: CoastApp): void {
    const canvas = this.renderer.domElement;
    this.mount.classList.add('coast');
    this.mount.classList.toggle('coast-cinema', this.worldId === 'cinema');
    this.mount.classList.toggle('coast-locked', document.pointerLockElement === canvas);
    canvas.setAttribute('aria-label', this.canvasLabel);
    if (previous) {
      this.presentation = previous.presentation;
      previous.ui.replaceWith(this.ui);
    } else {
      this.renderer.toneMapping = NeutralToneMapping; this.renderer.toneMappingExposure = 1;
      this.renderer.shadowMap.enabled = true; this.renderer.shadowMap.type = PCFShadowMap;
      canvas.className = 'coast-view'; canvas.tabIndex = 0;
      this.mount.replaceChildren(canvas, this.ui);
      if (this.currentUrl.searchParams.get('renderer') !== 'webgl') {
        this.presentation = new DesktopPresentation(this.renderer);
        this.renderer.xr.addEventListener('sessionstart', this.presentation.suspend);
        this.presentation.start();
      }
    }
    this.unsubscribeXR = this.xr.session.observe((status, session) => {
      this.xrStatus = status; this.xrSupported = status.state !== 'unavailable' && status.state !== 'checking';
      if (session) { this.desktopGrab.release(); this.uiHost.close(); }
      this.uiHost.refresh();
    });
    this.xr.bind({
      scene: this.world.scene, camera: this.camera, controls: this.controls, ui: this.uiHost,
      worldRevision: () => this.uiHost.worldRevision,
      sceneInputObservation: () => {
        const object = this.monitor?.grabTarget.object;
        object?.updateWorldMatrix(true, false);
        return { monitorHeld: this.monitor?.isGrabbing ?? false, monitorVisible: object?.visible ?? false,
          monitorMatrix: object ? object.matrixWorld.toArray() : null, worldHeld: this.xr.isGrabbingWorldObject,
          worldTargets: (this.world.grabTargets ?? []).map(target => {
            target.object.updateWorldMatrix(true, false);
            return { matrix: target.object.matrixWorld.toArray(), visible: target.object.visible };
          }) };
      },
      grabTargets: this.world.grabTargets, grabOccluded: (ray, target, distance) => this.monitor?.interceptsGrip(ray, distance) === true || this.grabOccluded(ray, target, distance),
      openMenu: () => this.uiHost.openHome(),
      onMenuOpen: () => { this.monitor?.releaseGrab(); this.desktopGrab.release(); this.controls.releaseInput(); },
      interaction: viewer => this.interactionLabel(viewer), interact: viewer => { this.runtimeBindings.interact(viewer); },
      blocking: () => this.uiHost.modalOpen || Boolean(this.seatTransition?.active) || Boolean(this.monitor?.isGrabbing) || this.loadingTravel,
      status: () => this.loadingTravel || performance.now() < this.showTravelStatusUntil ? this.travelStatus.textContent ?? '' : '',
    });
    this.resize.observe(this.mount);
    this.applyQuality(previous?.quality ?? this.quality);
    if (previous?.nativeInput) {
      this.nativeInput = previous.nativeInput;
      this.nativeInput.current = this;
      previous.nativeInput = undefined;
    } else {
      this.nativeInput = { current: this, lifetime: new AbortController() };
      CoastApp.bindNativeInput(canvas, this.nativeInput);
    }
    if (previous) {
      this.monitor = previous.monitor;
      this.monitor?.rebind(this.monitorBinding(), this.world.theater ?? null);
      this.monitor?.setMasterVolume(this.audioControls.read().master);
      this.subscribeMonitor(); previous.monitor = undefined;
      previous.disposeWorld(); this.controls.releaseInput(); canvas.focus({ preventScroll: true });
    }
    this.renderer.xr.addEventListener('sessionend', this.onXRSessionEnd);
    void this.audioControls.resume('restore');
    if (this.renderer.xr.isPresenting) this.renderer.xr.setAnimationLoop(this.render); else this.renderer.setAnimationLoop(this.render);
  }

  private readonly onUserGesture = (event: Event): void => {
    if (!event.isTrusted || navigator.userActivation?.isActive === false || (event instanceof KeyboardEvent && event.repeat)) return;
    const id = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-ui-control]')?.dataset.uiControl : '';
    if (id === 'settings.sound.environment' || id === 'settings.sound.footsteps' || id === 'settings.sound.music' || id === 'settings.sound.resume') return;
    if (this.audioControls.read().resumeNeeded) void this.audioControls.resume('gesture-restore');
  };

  private readonly onXRSessionEnd = (): void => {
    this.uiHost.close(); this.lastFrame = 0; this.resizeViewport(); this.renderer.setAnimationLoop(this.render);
  };

  private readonly onPlacementKey = (event: KeyboardEvent): void => {
    if (event.key !== 'Escape' || this.renderer.xr.isPresenting) return;
    handleSceneEditingEscape(event, this.monitor?.read().display.placementMode != null, () => this.views.finishPlacement());
  };

  private readonly onSceneKey = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') { this.handleMenuEscape(event); return; }
    if (this.renderer.xr.isPresenting || (event.code !== 'KeyT' && event.code !== 'KeyE') || event.repeat || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    if (this.sceneInputBlocked() || (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))) return;
    if (event.code === 'KeyT') { event.preventDefault(); this.uiHost.open({ kind: 'travel' }); }
    else if (this.runtimeBindings.interact()) event.preventDefault();
  };

  private handleMenuEscape(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || this.renderer.xr.isPresenting
      || document.visibilityState === 'hidden' || !document.hasFocus()) return;
    if (event.repeat) { event.preventDefault(); return; }
    // Native controls and the dialog own Escape while a task is open. Placement
    // consumes it earlier in capture, before its replacement dialog is shown.
    if (this.uiHost.active || this.sceneInputBlocked()) return;
    const entry = event.target instanceof Element && event.target.closest('[data-ui-entry]');
    if (!entry && !this.controls.canUseSceneShortcuts) return;
    // A delivered Escape must also work when the user agent does not unlock for
    // that input. beforeOpen releases pointer lock; consuming this default action
    // prevents the same key from canceling the dialog it has just opened.
    event.preventDefault();
    this.uiHost.openHome();
  }

  private openMenuAfterPointerUnlock(): void {
    if (this.disposed || !this.ui?.isConnected || this.renderer.xr.isPresenting || this.sceneInputBlocked()
      || document.visibilityState === 'hidden' || !document.hasFocus()) return;
    this.uiHost.openHome();
  }

  private sceneInputBlocked(): boolean { return this.uiHost?.active === true || this.monitor?.blocksSceneInput === true || Boolean(this.seatTransition?.active) || this.loadingTravel; }
  private sceneDialogOpen(): boolean { return this.uiHost.active; }
  private get desktopViewer(): PerspectiveCamera {
    this.controls.copyDesktopView(this.desktopCamera);
    return this.desktopCamera;
  }
  private interactionLabel(viewer = this.desktopViewer): string | null {
    if (this.sceneInputBlocked()) return null;
    return this.interaction?.label(viewer.position, viewer.getWorldDirection(this.forward)) ?? null;
  }
  private invokeInteraction(viewer = this.desktopViewer): boolean {
    if (!this.interaction || !this.interactionLabel(viewer)) return false;
    const action = this.interaction.invoke();
    if (action && 'openSection' in action) this.uiHost.open({ kind: 'device', sectionId: action.openSection, entry: 'local' }, this.renderer.domElement);
    return true;
  }
  private desktopGrabBlocked(): boolean { return this.renderer.xr.isPresenting || this.sceneInputBlocked(); }
  private updateGrabHint(now: number): void {
    if (this.desktopGrabBlocked() || !this.controls.canUseSceneShortcuts) { this.grabHint.hidden = true; this.refreshGrabHintAt = 0; return; }
    if (now < this.refreshGrabHintAt) return;
    this.refreshGrabHintAt = now + 80;
    const label = this.desktopGrab.label(this.monitor?.grabTarget);
    this.grabHint.hidden = !label;
    if (label && label !== this.grabHint.textContent) this.grabHint.textContent = label;
  }

  private monitorBinding(): MonitorViewBinding {
    const app = this;
    return { scene: this.world.scene, get camera() { return app.desktopViewer; }, createSpatialAudio: this.world.monitorAudio,
      audioQuality: () => this.quality, worldAudioOutputs: this.world.monitorAudioOutputs,
      canUseSceneInput: () => !this.sceneInputBlocked(), releaseInput: () => this.controls.releaseInput(),
      releaseDesktopGrab: target => this.desktopGrab.release(target) };
  }
  private subscribeMonitor(): void {
    this.unsubscribeMonitor?.();
    this.unsubscribeMonitor = this.monitor?.subscribe(() => this.uiHost.refresh());
  }
  private async ensureMonitor(): Promise<void> {
    if (this.monitor || this.monitorLoading || this.disposed) return;
    this.monitorLoading = true; this.monitorFailed = false;
    try {
      const { MonitorView } = await import('../monitor/monitorView');
      if (this.disposed) return;
      this.monitor = new MonitorView(this.monitorBinding(), this.renderer, this.mount, this.xr);
      this.monitor.setTheater(this.world.theater ?? null);
      this.monitor.setMasterVolume(this.audioControls.read().master);
      this.subscribeMonitor();
    } catch { this.monitorFailed = true; }
    finally { this.monitorLoading = false; this.uiHost.refresh(); }
  }
  private readXRState(): { label: string; availability: UIAvailability; status: string; busy: boolean } {
    const state = this.xrStatus ?? { state: 'checking', message: 'VRへの対応を確認中です。' };
    const canStart = state.state === 'available' || state.state === 'error';
    const preparing = canStart && Boolean(this.residenceShaders?.pending);
    const retryPrepare = canStart && this.residenceShaders?.state === 'failed';
    const recheck = this.pcVR && state.state === 'unavailable' && isSecureContext && Boolean(navigator.xr);
    const enabled = state.state === 'presenting' || recheck || (canStart && !preparing);
    let message = state.message;
    if (preparing) message = 'VRの描画を準備しています。';
    else if (retryPrepare) message = 'VRの描画を準備できませんでした。準備をやり直してください。';
    else if (recheck) message = 'Meta Horizon Link で Quest を接続し、OpenXR ランタイムを確認してから再確認してください。';
    else if (this.pcVR && state.state === 'available') {
      message = 'Quest を Meta Horizon Link で接続したら、Windows の Chrome でこのページの「VRを開始」を押してください。';
    } else if (this.pcVR && state.state === 'error') {
      message = `${state.message} Windows の Meta Horizon Link で Quest を接続し、OpenXR ランタイムを確認してください。`;
    } else if (this.pcVR && state.state === 'unavailable' && isSecureContext) {
      message = `${state.message} Windows の Chrome でページを開いてください。`;
    }
    return { label: state.state === 'presenting' ? 'VRを終了' : preparing ? 'VRの描画を準備中' : retryPrepare ? '描画準備をやり直す' : recheck ? 'VRの接続を再確認' : 'VRを開始',
      availability: enabled ? { enabled: true } : { enabled: false, reason: { code: preparing ? 'xr.preparing' : `xr.${state.state}`, message } },
      status: message, busy: state.state === 'starting' || preparing };
  }
  private toggleXR(): Promise<void> {
    if (this.pcVR && this.xrStatus?.state === 'unavailable' && navigator.xr) return this.xr.session.checkSupport();
    if (this.residenceShaders?.state === 'failed') { this.residenceShaders.reset(); this.uiHost.refresh(); return Promise.resolve(); }
    const finish = this.monitor?.prepareXRWatchEntry();
    return this.xr.session.toggle().finally(() => finish?.());
  }
  private prepareBrowser(task: 'capture' | 'screening-files' | 'connection-code'): void {
    void this.xr.session.stop().then(() => {
      if (!this.disposed) this.uiHost.open({ kind: 'browser-preparation', task, resume: 'watch' }, this.renderer.domElement);
    });
  }
  private setFieldOfView(value: number | null): void {
    const fov = value ?? this.defaultFov;
    if (!Number.isFinite(fov) || fov < 40 || fov > 95) return;
    this.camera.fov = fov; this.camera.updateProjectionMatrix();
    try { if (value === null) localStorage.removeItem(FOV_STORAGE_KEY); else localStorage.setItem(FOV_STORAGE_KEY, String(fov)); } catch { /* Current page keeps the FOV. */ }
  }
  private applyQuality(quality: CoastQuality): void {
    this.quality = quality; this.world.setQuality(quality); applyImmersiveRenderQuality(this.renderer.xr, quality); this.resizeViewport();
    this.uiHost.refresh();
  }
  private async requestQuality(quality: CoastQuality): Promise<void> {
    if (this.disposed || quality === (this.qualityTarget ?? this.quality)) return;
    const request = ++this.qualityRequest;
    // A new quality generation supersedes any destination built for the old one.
    if (this.travelShaders) { this.retireTravelRequest(); this.showTravelStatus(''); }
    // Returning to the applied quality cancels an older preparation as well.
    this.qualityTarget = quality === this.quality ? undefined : quality;
    this.uiHost.refresh();
    if (!this.qualityTarget) return;
    await yieldPresentationFrames(this.renderer.xr, this.events.signal);
    if (this.disposed || request !== this.qualityRequest) return;
    try { this.applyQuality(quality); }
    finally { if (request === this.qualityRequest) { this.qualityTarget = undefined; this.uiHost.refresh(); } }
  }

  private goTo(worldId: string, placeId: string): void {
    const decision = decideTravel({
      href: this.currentUrl.href,
      currentWorldId: this.worldId,
      targetWorldId: worldId,
      destination: findDestination(worldId, placeId),
      time: this.time,
    });
    if (decision.kind === 'invalid') return;
    this.desktopGrab.release();
    if (decision.kind === 'navigate') {
      void this.changeWorld(decision.url);
      return;
    }
    this.retireTravelRequest();
    this.showTravelStatus('');
    const relocate = () => {
      this.controls.relocate(decision.destination);
      this.monitor?.releaseGrab();
      this.xr.relocate();
      this.lastPlaceId = placeId;
      this.replaceUrl(decision.url);
    };
    if (!this.seatTransition || (!this.renderer.xr.isPresenting && this.reducedMotionQuery.matches)) {
      relocate();
      return;
    }
    this.controls.releaseInput();
    this.seatTransition.start(relocate);
  }

  private readonly onPopState = (): void => {
    const url = new URL(location.href);
    const index = readHistoryIndex(history.state);
    const returning = this.restoringHistory && index === this.currentHistoryIndex && url.href === this.currentUrl.href;
    this.restoringHistory = false;
    if (returning) return;
    const { worldId } = parseStartupRoute(url.search);
    if (worldId !== this.worldId) {
      void this.changeWorld(url, index);
      return;
    }
    this.retireTravelRequest();
    this.seatTransition?.cancel();
    this.showTravelStatus('');
    this.currentHistoryIndex = index;
    if (url.href === this.currentUrl.href) return;
    const { placeId, time } = readInitialExplorationState(worldId, url.search);
    const description = EXPLORATION_WORLDS.find(({ id }) => id === worldId)!;
    const destination = findDestination(worldId, placeId) ?? description.places[0];
    this.controls.releaseInput();
    this.desktopGrab.release();
    this.controls.relocate(destination);
    this.monitor?.releaseGrab();
    this.xr.relocate();
    this.lastPlaceId = destination.id;
    this.applyTimeOfDay(time);
    this.currentUrl = url;
  };

  private get shouldKeepCinemaFiles(): boolean {
    return this.cinemaControls?.localScreening.available ?? this.hasRetainedCinemaScreening;
  }

  /** Retire pending CPU work as soon as another route/state owns travel. */
  private retireTravelRequest(): number {
    this.travelBuildAbort?.abort();
    this.travelBuildAbort = undefined;
    return ++this.travelRequest;
  }

  private disposeUnstartedScene(scene: ExplorationScene): void {
    scene.audio.dispose(); scene.world.dispose();
    disposeSceneDrawables(scene.world.scene);
  }

  private beginCoastTravelPreparation(scene: ExplorationScene, url: URL, signal: AbortSignal): TravelShaderPreparation {
    // Resolve only destination scene state. No candidate App/input listeners or
    // renderer/XR size and quality settings are published during this wait.
    if (this.qualityTarget !== undefined) {
      this.retireTravelRequest(); this.showTravelStatus('');
      throw new Error('Travel superseded by pending quality preparation');
    }
    const initial = readInitialExplorationState(scene.id, url.search);
    scene.world.setTimeOfDay(initial.time);
    scene.world.setQuality(this.quality);
    const camera = this.camera.clone();
    camera.layers.mask = this.camera.layers.mask;
    // Authored coast arrivals are supported standing poses. Reuse their public
    // destination/terrain/eye-height data without constructing input controls.
    const destination = findDestination('coast', initial.placeId)
      ?? EXPLORATION_WORLDS.find(world => world.id === 'coast')!.places[0];
    camera.position.set(destination.x, groundHeight(destination.x, destination.z) + EYE_HEIGHT, destination.z);
    camera.rotation.set(destination.pitch, destination.yaw, 0, 'YXZ'); camera.updateMatrixWorld();
    const record: TravelShaderPreparation = { camera, scene: scene.world.scene, signal,
      quality: this.quality, qualityGeneration: this.qualityRequest,
      textures: new SceneTexturePreparation(this.renderer, (scene.world as CoastWorld).texturePreparationCandidates(camera),
        { signal, byteBudget: 256 * 1024 * 1024 }) };
    this.travelShaders = record;
    return record;
  }

  private async settleCoastTravelPreparation(record: TravelShaderPreparation): Promise<void> {
    const textures = await record.textures.whenSettled();
    record.signal.throwIfAborted();
    // Partial is explicit bounded coverage: deferred/dynamic inputs retain their
    // normal first-render path. It is never reported as a complete VRAM upload.
    if (!['ready', 'partial'].includes(textures) || !this.travelShaderGenerationCurrent(record))
      throw new Error('Destination texture preparation failed');
    record.preparation = new SceneShaderPreparation(this.renderer, record.scene,
      { signal: record.signal, includeOrdinaryReflection: true, budgetMs: 2, maxBatchObjects: 512, staticInstances: true,
        extraRoots: [this.xr.rig, ...(this.monitor ? [this.monitor.grabTarget.object] : [])] });
    const state = await record.preparation.whenSettled();
    record.signal.throwIfAborted();
    if (state !== 'ready' || !this.travelShaderReady(record)) throw new Error('Destination shader preparation failed');
  }

  private travelShaderGenerationCurrent(record: TravelShaderPreparation | undefined): boolean {
    return !record || record.quality === this.quality && record.qualityGeneration === this.qualityRequest
      && this.qualityTarget === undefined;
  }

  private travelShaderReady(record: TravelShaderPreparation | undefined): boolean {
    return this.travelShaderGenerationCurrent(record) && (!record || ['ready', 'partial'].includes(record.textures.state)
      && record.preparation?.state === 'ready');
  }

  private advanceShaderPreparation(viewer: PerspectiveCamera, immersive: boolean): void {
    const travel = this.travelShaders;
    if (travel) {
      if (this.disposed || !this.travelShaderGenerationCurrent(travel)) this.retireTravelRequest();
      else if (immersive && !travel.matricesReady && (travel.textures.pending || travel.preparation?.pending)) {
        // Populate the static vegetation tile transforms on a separate callback.
        // The first real eye still performs the normal dynamic matrix update.
        try {
          travel.scene.updateMatrixWorld();
          travel.matricesReady = true;
          travel.geometry = new ArrivalGeometry(travel.scene, travel.camera);
        } catch { this.travelBuildAbort?.abort(); }
      } else if (travel.textures.pending) travel.textures.advance();
      else if (travel.preparation && ['pending', 'ready'].includes(travel.preparation.state)) {
        if (immersive && travel.geometry?.pending && travel.preparation.pending) {
          try { travel.geometry.advance(this.renderer); }
          catch { travel.preparation.dispose(); return; }
        }
        travel.preparation.advance(travel.camera);
      }
    }
    if (this.residenceShaders && this.xrSupported) {
      const state = this.residenceShaders.state;
      this.residenceShaders.advance(immersive ? this.renderer.xr.getCamera() : viewer);
      if (state !== this.residenceShaders.state) this.uiHost.refresh();
    }
  }

  private async changeWorld(url: URL, historyIndex?: number): Promise<void> {
    const request = this.retireTravelRequest();
    const build = new AbortController();
    this.travelBuildAbort = build;
    const abortBuild = () => build.abort();
    this.events.signal.addEventListener('abort', abortBuild, { once: true });
    if (this.events.signal.aborted) abortBuild();
    const { worldId } = parseStartupRoute(url.search);
    const label = EXPLORATION_WORLDS.find(({ id }) => id === worldId)!.label;
    this.uiHost.close();
    this.seatTransition?.cancel();
    this.controls.releaseInput();
    this.desktopGrab.release();
    this.uiHost.close();
    this.showTravelStatus(`${label}を読み込んでいます。`, true);
    let loaded: ExplorationScene | undefined;
    let next: CoastApp | undefined;
    let targetHistoryIndex: number;
    let finishAudioTransition: (() => void) | undefined;
    let shaders: TravelShaderPreparation | undefined;
    try {
      await yieldPresentationFrames(this.renderer.xr, build.signal);
      if (request !== this.travelRequest || this.disposed || this.events.signal.aborted || build.signal.aborted) return;
      loaded = await loadExplorationScene(worldId, build.signal);
      if (request !== this.travelRequest || this.disposed || build.signal.aborted) {
        this.disposeUnstartedScene(loaded);
        return;
      }
      if (worldId === 'coast') {
        // The coast switch above loads this concrete world. Its CPU factory does
        // not await optional GLTF packs; inventory only after their final bind.
        await (loaded.world as CoastWorld).whenSceneryReady(build.signal);
        if (build.signal.aborted || request !== this.travelRequest || this.disposed) {
          this.disposeUnstartedScene(loaded); return;
        }
        shaders = this.beginCoastTravelPreparation(loaded, url, build.signal);
        await this.settleCoastTravelPreparation(shaders);
        if (build.signal.aborted || request !== this.travelRequest || this.disposed) {
          this.disposeUnstartedScene(loaded); return;
        }
        if (!this.travelShaderReady(shaders)) throw new Error('Destination shader preparation failed');
      }
      finishAudioTransition = this.monitor ? await this.monitor.prepareWorldChange(build.signal,
        loaded.world.monitorAudio ?? null, loaded.world.theater ?? null) : undefined;
      if (request === this.travelRequest && !this.disposed && !build.signal.aborted && !this.travelShaderReady(shaders))
        throw new Error('Destination shader generation changed during handoff');
      if (request !== this.travelRequest || this.disposed || build.signal.aborted) {
        finishAudioTransition?.();
        this.disposeUnstartedScene(loaded);
        return;
      }
      targetHistoryIndex = historyIndex ?? readHistoryIndex(history.state) + 1;
      next = new CoastApp(this.mount, loaded, url, this.renderer, targetHistoryIndex, this.xr);
      // Keep the document and its local File handles alive on both legs of the trip.
      next.hasRetainedCinemaScreening = this.shouldKeepCinemaFiles;
      await next.prepareStart(build.signal);
      if (request === this.travelRequest && !this.disposed && !build.signal.aborted && !this.travelShaderReady(shaders))
        throw new Error('Destination shader generation changed during startup');
      if (request !== this.travelRequest || this.disposed || build.signal.aborted) {
        finishAudioTransition?.(); next.disposeWorld(); return;
      }
    } catch {
      finishAudioTransition?.();
      if (next) next.disposeWorld();
      else if (loaded) this.disposeUnstartedScene(loaded);
      if (request === this.travelRequest && !this.disposed) {
        if (historyIndex !== undefined && historyIndex !== this.currentHistoryIndex) {
          // Return to the displayed world's entry and leave the failed entry available to retry.
          this.restoringHistory = true;
          history.go(this.currentHistoryIndex - historyIndex);
        }
        this.showTravelStatus(`${label}を読み込めませんでした。もう一度移動を試してください。`);
      }
      return;
    } finally {
      if (shaders) {
        if (this.travelShaders === shaders) this.travelShaders = undefined;
        shaders.preparation?.dispose(); shaders.textures.dispose(); shaders.geometry?.dispose();
      }
      this.events.signal.removeEventListener('abort', abortBuild);
      if (this.travelBuildAbort === build) this.travelBuildAbort = undefined;
    }
    try {
      if (historyIndex === undefined) history.pushState({ coastWorldIndex: targetHistoryIndex }, '', url);
      next.commitStart(this);
    } finally { finishAudioTransition?.(); }
  }

  private showTravelStatus(message: string, loading = false): void {
    this.loadingTravel = loading;
    this.showTravelStatusUntil = message ? performance.now() + 6500 : 0;
    this.travelStatus.textContent = message;
    this.travelStatus.hidden = !message;
    this.uiHost.refresh();
  }

  private replaceUrl(url: URL): void {
    const cursor = readHistoryIndex(history.state);
    if (cursor === this.currentHistoryIndex) history.replaceState(history.state, '', url);
    else {
      // A new in-world action can supersede an outstanding Back/Forward load.
      this.currentHistoryIndex = cursor + 1;
      history.pushState({ coastWorldIndex: this.currentHistoryIndex }, '', url);
    }
    this.currentUrl = url;
  }

  private applyTimeOfDay(time: CoastTimeOfDay): void {
    this.time = time;
    this.world.setTimeOfDay(time);
    this.desktopGrab.update();
    this.xr.releaseUnavailableWorldGrab();
    this.audio.setTimeOfDay?.(time);
  }

  private setTimeOfDay(time: CoastTimeOfDay): void {
    this.retireTravelRequest();
    this.showTravelStatus('');
    this.applyTimeOfDay(time);
    this.replaceUrl(urlForTime(this.currentUrl.href, time));
  }

  private resizeViewport(): void {
    if (this.renderer.xr.isPresenting) return;
    const width = Math.max(1, this.mount.clientWidth);
    const height = Math.max(1, this.mount.clientHeight);
    const { desktopResolution: resolution } = qualitySettings[this.quality];
    const pixelRatio = this.quality === 'light'
      ? Math.min(window.devicePixelRatio, 1) * resolution
      : Math.min(window.devicePixelRatio, resolution);
    if (this.renderer.getPixelRatio() !== pixelRatio) this.renderer.setPixelRatio(pixelRatio);
    this.renderer.setSize(width, height, false);
    this.presentation?.resize(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  private readonly render = (now: number, frame?: XRFrame): void => {
    beginRendererCaptureFrame(this.renderer);
    const frameSeconds = this.lastFrame === 0 ? 0 : Math.max(0, (now - this.lastFrame) / 1000);
    const dt = Math.min(frameSeconds, 0.05);
    this.lastFrame = now;
    this.elapsed += dt;
    this.audioControls.refreshRuntime();
    this.uiHost.tick(now);
    const immersive = this.renderer.xr.isPresenting;
    if (!immersive && !this.sceneInputBlocked()) this.controls.update(dt);
    this.controls.updateDesktopView(desktopPostureFrameSeconds(frameSeconds), immersive || this.reducedMotionQuery.matches);
    this.seatTransition?.update(dt);
    const xrViewer = this.xr.update(frame, dt);
    const viewer = immersive ? xrViewer : this.desktopViewer;
    if (!immersive) this.desktopGrab.update();
    const allowGrab = this.xr.sceneInputReady && !this.xr.isGrabbingWorldObject && !this.sceneDialogOpen()
      && !this.loadingTravel && !this.seatTransition?.active;
    if (!allowGrab) this.monitor?.releaseGrab();
    this.monitor?.update(viewer, allowGrab ? frame : undefined);
    const birdCues = this.world.update(this.elapsed, viewer);
    this.updateGrabHint(now);
    if (this.interactionButton) {
      const label = immersive ? null : this.interactionLabel();
      this.interactionButton.hidden = !label;
      if (label && label !== this.interactionButton.textContent) this.interactionButton.textContent = label;
    }
    viewer.getWorldDirection(this.forward);
    this.up.copy(viewer.up).applyQuaternion(viewer.quaternion);
    const movement = this.controls.currentMovement;
    this.audio.update(viewer.position, this.forward, this.up, this.elapsed,
      immersive && movement === 'crouch' ? 'walk' : movement, birdCues, this.controls.isGrounded,
      this.camera.position);
    const draw = () => {
      this.world.prepareRender?.(this.renderer, viewer);
      this.xr.observeMainRender(this.renderer, 'before');
      this.renderer.render(this.world.scene, immersive ? this.xr.camera : viewer);
      this.xr.observeMainRender(this.renderer, 'after');
    };
    if (!immersive && this.presentation && !this.renderer.getContext().isContextLost()) {
      this.presentation.present(this.world.scene, draw);
    } else draw();
    if (immersive && frame) this.immersiveMirror?.copy(frame);
    this.advanceShaderPreparation(viewer, immersive);
  };

  private readonly onPageShow = (event: PageTransitionEvent): void => {
    if (!event.persisted) return;
    this.lakeSettings?.refresh();
    this.audioControls.refreshStored();
    void this.audioControls.resume('restore');
    if (location.href !== this.currentUrl.href) this.onPopState();
  };

  private readonly onPageHide = (event: PageTransitionEvent): void => {
    this.retireTravelRequest();
    this.desktopGrab.release();
    if (event.persisted) {
      this.showTravelStatus('');
      void this.xr.session.stop();
      // A cached document can resume with its existing receiver and media.
      return;
    }
    this.renderer.setAnimationLoop(null);
    this.monitor?.dispose();
    this.renderer.xr.removeEventListener('sessionend', this.onXRSessionEnd);
    if (this.presentation) {
      this.renderer.xr.removeEventListener('sessionstart', this.presentation.suspend);
      this.presentation.dispose();
    }
    this.xr.dispose();
    this.disposeWorld();
    this.renderer.dispose();
  };

  private disposeWorld(): void {
    this.disposed = true;
    this.retireTravelRequest();
    ++this.qualityRequest;
    // UI teardown needs no exception stack that could retain the replacement App.
    this.nativeInput?.lifetime.abort(null);
    this.events.abort(null);
    this.unsubscribeXR?.();
    this.unsubscribeMonitor?.();
    for (const unsubscribe of this.subscriptions) unsubscribe();
    this.uiHost.dispose();
    this.renderer.xr.removeEventListener('sessionend', this.onXRSessionEnd);
    this.audioControls.dispose();
    this.seatTransition?.dispose();
    this.immersiveMirror?.dispose();
    this.residenceShaders?.dispose();
    this.resize.disconnect();
    this.controls.dispose();
    this.audio.dispose();
    this.world.dispose();
    disposeSceneDrawables(this.world.scene);
    this.renderer.renderLists.dispose();
  }
}
