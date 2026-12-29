import { worldProfile } from '../worldProfiles';
import { EXPLORATION_WORLDS, type ExplorationWorldId } from '../coastDestinations';
import type { CoastQuality } from '../sceneQuality';
import type { CoastTimeOfDay } from '../world/coastAtmosphere';
import {
  describeExplorationSoundOperations, explorationSoundChannels, type ExplorationSoundController,
} from '../ExplorationSoundController';
import {
  describeResidenceControls, residenceControlAvailability,
  type ResidenceControlCategory, type ResidenceControlSection,
} from '../ResidenceControlTypes';
import { createResidenceControlPlan } from '../ResidenceControlPlan';
import { RESIDENCE_ROOMS, type ResidenceControlLocation } from '../world/residence/residencePlan';
import { cinemaLightingModes, describeCinemaOperations, type CinemaControls } from '../world/cinema/CinemaControls';
import {
  CINEMA_SCREEN_LIGHT_STRENGTH_DEFAULT, CINEMA_SCREEN_LIGHT_STRENGTH_MIN,
  CINEMA_SCREEN_LIGHT_STRENGTH_MAX, CINEMA_SCREEN_LIGHT_STRENGTH_STEP,
} from '../world/cinema/cinemaScreenLightStrength';
import { lakeAngleControls, lakeToggleControls, type LakeSettings } from '../world/lake/lakeSettings';
import type { createLakeKotoTransport } from '../lakeKotoTransport';
import type { WorldLightingControl } from '../WorldLightingControl';
import { createMonitorCommands, monitorOperationDescriptors } from '../../monitor/monitorCommands';
import type { MonitorView } from '../../monitor/monitorView';
import type { XRInteractionSettingsPort } from '../../xr/ImmersivePreferences';
import { ExplorationRegistry } from './ExplorationRegistry';
import type { ExplorationUIHost, UIExtension } from './ExplorationUIHost';
import type {
  UIAvailability, UICommand, UICommandState, UIControlSemantics,
  UICatalogEntry, UIFeatureBinding, UIOperationDescriptor, UIRoute, UIValue, UIViewModel,
} from './ExplorationCommands';
import '../residenceControlPanel.css';

const available: UIAvailability = { enabled: true };
const unavailable = (code: string, message: string, recoveryCommandId?: string): UIAvailability => ({
  enabled: false, reason: { code, message, ...(recoveryCommandId ? { recoveryCommandId } : {}) },
});
const categoryLabels: Record<ResidenceControlCategory, string> = { lighting: '照明', curtains: 'カーテン', appliances: '家電・水栓' };
const cinemaScreenLightControls = ['cinema.screen-light.strength', 'cinema.screen-light.reset'] as const;
const cinemaScreenLightHint = '映像の明るさ・音量は変わりません。非常・清掃中は効果を休止します。';
type Posture = 'standing' | 'crouch';
type WatchPage = Extract<UIRoute, { kind: 'watch' }>['page'];
const watchControls = {
  source: ['monitor.connect.local', 'monitor.sender.link', 'monitor.connect.code', 'monitor.connect.cancel', 'nav.watch.display', 'nav.watch.sound', 'xr.session.entry'],
  session: ['monitor.video.retry', 'monitor.audio.toggle', 'monitor.connection.verification', 'nav.watch.display', 'nav.watch.sound', 'watch.close', 'monitor.video.measure', 'monitor.disconnect', 'xr.session.entry'],
  display: ['monitor.display.target', 'monitor.display.visibility', 'monitor.display.edit', 'monitor.display.reset'],
  sound: ['monitor.audio.toggle', 'monitor.audio.volume', 'monitor.audio.mode', 'settings.sound.master'],
  placement: ['monitor.placement.mode', 'monitor.placement.turn-left', 'monitor.placement.turn-right', 'monitor.placement.tilt-up', 'monitor.placement.tilt-down',
    'monitor.placement.roll-left', 'monitor.placement.roll-right', 'monitor.placement.larger', 'monitor.placement.smaller', 'monitor.placement.left', 'monitor.placement.right',
    'monitor.placement.up', 'monitor.placement.down', 'monitor.placement.near', 'monitor.placement.far', 'monitor.display.reset', 'monitor.placement.done'],
  screening: ['cinema.mode', ...cinemaScreenLightControls, 'cinema.sample', 'cinema.files.open', 'cinema.playback', 'cinema.seek', 'cinema.files.close', 'cinema.error.detail'],
} as const satisfies Record<WatchPage, readonly string[]>;
const overviewControls = ['settings.sound.environment', 'settings.sound.master', 'settings.time'] as const;
const preferencePages = ['display', 'controls', 'xr'] as const;
const watchRoutes = (Object.keys(watchControls) as WatchPage[]).map(page => ({ kind: 'watch', page }) as const);
const preparationRoutes: readonly UIRoute[] = ['capture', 'screening-files', 'connection-code'].map(task => ({
  kind: 'browser-preparation', task: task as Extract<UIRoute, { kind: 'browser-preparation' }>['task'], resume: 'watch',
}));

function watchRoutesFor(id: string): UIRoute[] {
  return (Object.entries(watchControls) as [WatchPage, readonly string[]][]).filter(([, ids]) => ids.includes(id))
    .map(([page]) => ({ kind: 'watch', page }));
}

export interface ExplorationViewContext {
  readonly worldId: ExplorationWorldId;
  readonly world: WorldLightingControl;
  readonly sound: ExplorationSoundController;
  readonly sections: readonly ResidenceControlSection[];
  readonly cinema?: CinemaControls;
  readonly lake?: LakeSettings;
  readonly koto?: ReturnType<typeof createLakeKotoTransport>;
  readonly sceneOperations?: readonly UICatalogEntry[];
  time(): CoastTimeOfDay;
  setTime(time: CoastTimeOfDay): void;
  quality(): CoastQuality;
  qualityRequested?(): CoastQuality | undefined;
  qualityPending(): boolean;
  setQuality(quality: CoastQuality): Promise<void>;
  fieldOfView(): number;
  setFieldOfView(value: number | null): void;
  canFly(): boolean;
  flightUnavailable?(): string | undefined;
  flying(): boolean;
  toggleFlight(): void;
  posture(): Posture;
  postureAvailability(value: Posture): UIAvailability;
  setPosture(value: Posture): void;
  travel(world: string, place: string): void;
  lastPlace(): string;
  monitor(): MonitorView | undefined;
  monitorLoading(): boolean;
  monitorFailed(): boolean;
  reloadMonitor(): void;
  immersive(): boolean;
  readonly xrInteraction: Pick<XRInteractionSettingsPort,
    'readInteractionPreferences' | 'readInteractionRuntime' | 'setMenuHand' | 'setMenuMotion' | 'setVignette'>;
  xrState(): { readonly label: string; readonly availability: UIAvailability; readonly status: string; readonly busy: boolean };
  toggleXR(): Promise<void>;
  status(): string;
}

/** Task views share live domain commands; this object owns only navigation context. */
export class ExplorationViews {
  readonly registry = new ExplorationRegistry();
  private host!: ExplorationUIHost;
  private remoteRoom = '';
  private category: ResidenceControlCategory = 'lighting';
  private expandedPlan = false;
  private planTarget: ResidenceControlLocation | undefined;
  private planLabel = '';
  private plan: ReturnType<typeof createResidenceControlPlan> | undefined;
  private monitorBound: MonitorView | undefined;
  // A cold task keeps its presented targets until an explicit ready action.
  private monitorPreparationPending = false;
  private scale = 100;
  private route: UIRoute | undefined;

  constructor(private readonly context: ExplorationViewContext, options: {
    readonly restoreUiScale?: boolean; readonly sceneOperations?: readonly UICatalogEntry[];
  } = {}) {
    try { if (options.restoreUiScale !== false) {
      const saved = Number(localStorage.getItem('lumen-pilgrimage:ui-scale'));
      if ([100, 125, 150, 200].includes(saved)) this.scale = saved;
    } } catch { /* The current page remains adjustable without persistence. */ }
    this.defineCommon();
    this.defineResidence();
    this.defineCinema();
    this.defineLake();
    this.defineNavigation();
    this.describeContainingRoutes();
    this.defineSceneOperations(options.sceneOperations ?? context.sceneOperations ?? []);
  }

  build(route: UIRoute, host: ExplorationUIHost): UIViewModel {
    this.host = host;
    const enteredRoute = this.route !== route;
    this.route = route;
    host.element.style.setProperty('--ui-scale', String(this.scale / 100));
    this.bindMonitor();
    let title = '', id = '', controls: readonly UICommand[] = [], status: readonly string[] = [];
    const breadcrumb: string[] = ['メニュー'];
    let back: (() => void) | undefined;
    const select = (ids: readonly string[]) => this.registry.select(ids);
    if (route.kind === 'home') {
      title = 'メニュー'; id = 'home';
      breadcrumb.length = 0;
      controls = select(['nav.preferences.xr', 'nav.watch', ...(this.context.cinema ? ['nav.watch.screening'] : []),
        'nav.travel', 'nav.environment', 'nav.equipment', 'nav.preferences']);
      status = [this.context.status()].filter(Boolean);
    } else if (route.kind === 'travel') {
      title = '移動先'; id = 'travel'; breadcrumb.push(title);
      const world = EXPLORATION_WORLDS.find(item => item.id === route.worldId);
      if (world) {
        title = world.label; breadcrumb.push(world.label);
        controls = select(world.places.map(place => `travel.${world.id}.${place.id}`));
        status = ['到着する場所を選んでください。', this.context.status()].filter(Boolean);
      } else {
        controls = select(EXPLORATION_WORLDS.map(item => `nav.travel.world.${item.id}`));
        status = ['ワールドを選ぶと到着地点を表示します。この選択だけでは移動しません。', this.context.status()].filter(Boolean);
      }
    } else if (route.kind === 'environment') {
      title = '音・環境'; id = `environment.${route.page}`; breadcrumb.push(title);
      const sound = this.context.sound.read();
      if (route.page === 'overview') controls = [
        ...select(overviewControls),
        ...select(['nav.environment.sound']),
        ...select(['nav.environment.lighting']),
        ...select(this.context.lake ? ['nav.environment.sky', 'nav.environment.objects'] : []),
      ];
      else if (route.page === 'sound') controls = select(['settings.sound.master', 'settings.sound.environment', 'settings.sound.footsteps',
        ...(worldProfile(this.context.worldId).score === null ? [] : ['settings.sound.music']),
        ...explorationSoundChannels(this.context.worldId).map(channel => `settings.sound.level.${channel.kind}`), 'settings.sound.resume']);
      else if (route.page === 'lighting') controls = select([...(this.context.cinema ? ['cinema.mode', ...cinemaScreenLightControls] : []),
        'settings.lighting.on', 'settings.lighting.off', 'settings.lighting.auto']);
      else if (route.page === 'sky') controls = select([...lakeAngleControls.map(axis => `lake.setting.${axis.key}`), 'lake.setting.moonVisible', 'lake.sky.reset']);
      else controls = select(['lake.setting.futon', 'lake.setting.lanterns', 'lake.koto']);
      status = [sound.status, route.page === 'sky' ? '方位は広間の正面が0°、右が90°です。' : '',
        route.page === 'lighting' && this.context.cinema ? cinemaScreenLightHint : ''].filter(Boolean);
    } else if (route.kind === 'preferences') {
      title = '表示・操作'; id = `preferences.${route.page}`; breadcrumb.push(title);
      const navigation = select(preferencePages.map(page => `nav.preferences.${page}`));
      if (route.page === 'xr') {
        title = 'VR'; breadcrumb.push(title);
        controls = [...select(['xr.session.entry', 'xr.comfort.vignette', 'xr.menu.hand', 'xr.menu.motion', 'xr.input.guide']), ...navigation];
      } else controls = [...navigation, ...select(route.page === 'display' ? ['settings.quality', 'settings.fov', 'settings.fov.reset', 'settings.uiScale']
        : ['exploration.flight', 'exploration.posture', 'help.exploration'])];
    } else if (route.kind === 'watch' || route.kind === 'browser-preparation') {
      title = '画面共有'; breadcrumb.push(title);
      const page = route.kind === 'watch' ? route.page : route.task === 'screening-files' ? 'screening' : 'source';
      const monitor = this.context.monitor();
      if (enteredRoute) this.monitorPreparationPending = !monitor;
      const connected = monitor?.read().connection.active === true;
      const shown = page === 'source' && connected ? 'session' : page;
      id = `watch.${shown}`;
      if (shown === 'screening') {
        title = '上映・場内設定'; breadcrumb[breadcrumb.length - 1] = title;
        controls = select(watchControls.screening.filter(id => id !== 'cinema.error.detail'
          || ['cinema.material-open-failed', 'cinema.playback-failed'].includes(this.context.cinema?.readScreening().status.code ?? '')));
        if (this.context.cinema) status = [this.context.cinema.readScreening().status.message, cinemaScreenLightHint];
      } else if (!monitor || this.monitorPreparationPending) {
        controls = select(['monitor.prepare']);
      } else {
        const state = monitor.read();
        if (shown === 'source') controls = select(watchControls.source);
        else if (shown === 'session') controls = [
          ...select(state.connection.phase === 'connected' ? ['monitor.video.retry', 'monitor.audio.toggle'] : ['monitor.connection.verification']),
          ...select(['nav.watch.display']),
          ...select(['nav.watch.sound']),
          ...select(this.context.cinema ? ['nav.watch.screening'] : []),
          ...select(['watch.close']),
          ...select(['monitor.video.measure', 'monitor.disconnect']),
        ];
        else if (shown === 'display') controls = select(watchControls.display);
        else if (shown === 'sound') controls = select(watchControls.sound);
        else if (shown === 'placement') controls = select(['monitor.placement.mode',
          ...(state.display.placementMode === 'rotate' ? ['monitor.placement.turn-left', 'monitor.placement.turn-right', 'monitor.placement.tilt-up', 'monitor.placement.tilt-down', 'monitor.placement.roll-left', 'monitor.placement.roll-right']
            : state.display.placementMode === 'scale' ? ['monitor.placement.larger', 'monitor.placement.smaller']
              : ['monitor.placement.left', 'monitor.placement.right', 'monitor.placement.up', 'monitor.placement.down', 'monitor.placement.near', 'monitor.placement.far']),
          'monitor.display.reset', 'monitor.placement.done']);
        status = [state.connection.detail, state.connection.localPairingDetail,
          shown === 'session' ? state.audio.statusLabel : '',
          shown === 'sound' ? state.audio.detail : '', shown === 'placement' ? '映像面をドラッグするか、方向ボタンで調整します。完了すると視聴操作へ戻ります。' : ''].filter(Boolean);
      }
      if (this.context.cinema && shown !== 'screening' && !controls.some(command => command.id === 'nav.watch.screening')) {
        controls = [...controls, ...select(['nav.watch.screening'])];
      }
      if ((shown === 'source' || shown === 'session') && !controls.some(command => command.id === 'xr.session.entry')) controls = [...controls, ...select(['xr.session.entry'])];
    } else if (route.kind === 'equipment') {
      title = '設備'; id = `equipment.${route.page}`; breadcrumb.push(title);
      if (route.roomId !== undefined) this.remoteRoom = route.roomId;
      controls = this.context.sections.length ? [
        ...select(['residence.remote.room', 'residence.remote.category', 'residence.remote.plan']),
        ...select(this.context.sections.filter(section => (!this.remoteRoom || section.location.roomId === this.remoteRoom) && section.category === this.category)
          .map(section => `nav.device.${section.id}`)),
      ] : select(['nav.travel.world.residence']);
      if (!this.context.sections.length) status = ['この場所には遠隔操作できる住戸設備がありません。'];
      else if (!this.context.sections.some(section => (!this.remoteRoom || section.location.roomId === this.remoteRoom) && section.category === this.category)) {
        status = ['この部屋に選択中の種類の設備はありません。種類か部屋を選び直してください。'];
      }
    } else if (route.kind === 'device') {
      const section = this.context.sections.find(item => item.id === route.sectionId);
      title = section?.title ?? '設備'; id = `device:${route.sectionId}:${route.entry}`;
      breadcrumb.push(route.entry === 'local' ? '近くの設備' : '設備を使う', title);
      controls = section ? [...(route.entry === 'remote' ? select(['residence.remote.plan']) : []),
        ...select(section.controls.map(control => `residence.control.${section.id}.${control.id}`))] : [];
      status = section ? [route.entry === 'local' ? 'この設備だけを操作します。閉じると探索へ戻ります。'
        : `${RESIDENCE_ROOMS.find(room => room.id === section.location.roomId)?.label ?? ''}の遠隔操作`] : ['この設備を操作できません。閉じて選び直してください。'];
    }
    if (this.expandedPlan && (route.kind === 'equipment' || (route.kind === 'device' && route.entry === 'remote'))) {
      title = '平面図'; controls = []; back = () => { this.expandedPlan = false; host.refresh(); host.focusControl('residence.remote.plan'); };
    }
    return { id, title, controls, status, breadcrumb, revision: host.revision, worldRevision: host.worldRevision, back, close: () => host.close() };
  }

  extension(route: UIRoute, host: ExplorationUIHost): UIExtension | undefined {
    if (route.kind !== 'equipment' && !(route.kind === 'device' && route.entry === 'remote')) return undefined;
    if (!this.context.sections.length) return undefined;
    const roomIds = [...new Set(this.context.sections.map(section => section.location.roomId))];
    const plan = createResidenceControlPlan(roomIds, roomId => {
      this.remoteRoom = roomId; this.expandedPlan = false;
      host.replace({ kind: 'equipment', page: 'devices', roomId });
    });
    this.plan = plan;
    if (route.kind === 'device') {
      const section = this.context.sections.find(item => item.id === route.sectionId);
      this.planTarget = section?.location; this.planLabel = section?.title ?? '';
    } else { this.planTarget = this.remoteRoom ? { roomId: this.remoteRoom, markers: [] } : undefined; this.planLabel = ''; }
    plan.element.classList.add('exploration-residence-plan');
    plan.element.classList.toggle('is-expanded', this.expandedPlan);
    if (route.kind === 'device') { plan.element.dataset.residenceSection = route.sectionId; plan.element.dataset.residenceRoom = this.planTarget?.roomId; }
    return { element: plan.element, sync: () => plan.select(this.planTarget, this.planLabel), dispose: () => { if (this.plan === plan) this.plan = undefined; } };
  }

  focusControl(id: string): void {
    if (!id.startsWith('residence.control.')) return;
    for (const section of this.context.sections) for (const control of section.controls) {
      if (id !== `residence.control.${section.id}.${control.id}`) continue;
      this.planTarget = control.location ?? section.location;
      this.planLabel = control.label;
      this.plan?.select(this.planTarget, this.planLabel);
    }
  }

  routeChanged(route: UIRoute): void {
    if (route.kind === 'watch' && route.page === 'placement') return;
    const monitor = this.context.monitor();
    if (monitor && monitor.read().display.placementMode !== null) monitor.setPlacementMode(null);
  }

  finishPlacement(): void {
    this.context.monitor()?.setPlacementMode(null);
    this.returnFromPlacement();
  }

  routeForCommand(id: string): UIRoute | undefined {
    if (!this.registry.get(id)) return undefined;
    return this.registry.catalog().find(entry => entry.id === id)?.routes[0];
  }

  decorate(route: UIRoute, body: HTMLElement): void {
    delete body.dataset.residenceSection;
    delete body.dataset.residenceRoom;
    if (route.kind === 'device') {
      const section = this.context.sections.find(item => item.id === route.sectionId);
      body.dataset.residenceSection = route.sectionId;
      body.dataset.uiDeviceContext = route.entry;
      if (section) body.dataset.residenceRoom = section.location.roomId;
    } else delete body.dataset.uiDeviceContext;
    const statistics = body.querySelector<HTMLElement>('[data-ui-command-status="monitor.video.measure"]');
    if (statistics) {
      statistics.dataset.monitorVideoStatistics = '';
      const result = this.context.monitor()?.read().video.measurement.result;
      if (result) statistics.dataset.monitorVideoMeasurement = JSON.stringify(result);
      else delete statistics.dataset.monitorVideoMeasurement;
    }
  }

  private defineNavigation(): void {
    const c = this.context;
    const home: UIRoute[] = [{ kind: 'home' }];
    this.nav('nav.travel', '移動先', { kind: 'travel' }, ['travel.directory'], undefined, home);
    this.nav('nav.watch', '画面共有', () => ({ kind: 'watch', page: c.monitor()?.hasActiveConnection ? 'session' : 'source' }), ['monitor.panel'], undefined, home);
    this.nav('nav.environment', '音・環境', { kind: 'environment', page: 'overview' }, [], undefined, home);
    this.nav('nav.equipment', '設備', () => ({ kind: 'equipment', page: this.remoteRoom ? 'devices' : 'rooms', roomId: this.remoteRoom }), ['residence.remote.open'],
      () => c.sections.length ? available : unavailable('equipment.world-unavailable', 'この場所には遠隔操作できる住戸設備がありません。', 'nav.travel.world.residence'), home);
    this.nav('nav.preferences', '表示・操作', { kind: 'preferences', page: 'display' }, [], undefined, home);
    const travelRoutes: UIRoute[] = [{ kind: 'travel' }];
    for (const world of EXPLORATION_WORLDS) {
      this.nav(`nav.travel.world.${world.id}`, world.label, { kind: 'travel', worldId: world.id }, [], undefined,
        [...travelRoutes, ...(world.equipment ? [{ kind: 'equipment' as const, page: 'rooms' as const }, { kind: 'equipment' as const, page: 'devices' as const }] : [])]);
      for (const place of world.places) this.action(`travel.${world.id}.${place.id}`, `${place.label}へ移動`,
        () => { c.travel(world.id, place.id); this.host.close(); }, () => ({
          status: world.id === c.worldId && place.id === c.lastPlace() ? '直近の移動先' : undefined,
        }), [{ kind: 'travel', worldId: world.id }], world.additionalTravel ? [] : undefined);
    }
    const overview: UIRoute[] = [{ kind: 'environment', page: 'overview' }];
    this.nav('nav.environment.sound', '種類別の音量', { kind: 'environment', page: 'sound' }, ['help.sound.channels'], undefined, overview);
    this.nav('nav.environment.lighting', 'ワールド照明', { kind: 'environment', page: 'lighting' }, [], undefined, overview);
    if (c.lake) {
      this.nav('nav.environment.sky', '太陽と月', { kind: 'environment', page: 'sky' }, ['lake.panel'], undefined, overview);
      this.nav('nav.environment.objects', '湖畔の設置物と演奏', { kind: 'environment', page: 'objects' }, [], undefined, overview);
    }
    for (const [page, label] of [['display', '描画と表示'], ['controls', '移動と操作方法'], ['xr', 'VR設定']] as const) {
      this.nav(`nav.preferences.${page}`, label, { kind: 'preferences', page }, [], undefined,
        [...(page === 'xr' ? home : []), ...preferencePages.map(candidate => ({ kind: 'preferences' as const, page: candidate }))]);
    }
    this.nav('nav.watch.display', '表示先・配置', { kind: 'watch', page: 'display' }, [], undefined, watchRoutesFor('nav.watch.display'));
    this.nav('nav.watch.sound', '共有音声', { kind: 'watch', page: 'sound' }, [], undefined, watchRoutesFor('nav.watch.sound'));
    if (c.cinema) this.nav('nav.watch.screening', '上映・場内設定', { kind: 'watch', page: 'screening' }, ['cinema.panel'], undefined,
      [...home, ...watchRoutes.filter(route => route.page !== 'screening')]);
    this.action('watch.close', '探索へ戻る', () => this.host.close(), () => ({}), watchRoutesFor('watch.close'), []);
    this.action('monitor.prepare', '視聴操作を準備しています', () => {
      if (c.monitor() && this.monitorPreparationPending) {
        this.monitorPreparationPending = false;
        this.host.refresh();
      } else c.reloadMonitor();
    }, () => ({
      label: c.monitor() && this.monitorPreparationPending ? '共有操作を開く'
        : c.monitorFailed() ? '視聴操作を再読み込み' : '視聴操作を準備しています',
      availability: c.monitorLoading() ? unavailable('monitor.loading', '視聴操作を準備しています。') : available,
      busy: c.monitorLoading(),
    }), [...watchRoutes, ...preparationRoutes], []);
    if (!c.sections.length) return;
    const roomIds = new Set(c.sections.map(section => section.location.roomId));
    const roomOptions = [{ value: '', label: 'すべての部屋' }, ...RESIDENCE_ROOMS.filter(room => roomIds.has(room.id)).map(room => ({ value: room.id, label: room.label }))];
    const equipmentRoutes: UIRoute[] = ['rooms', 'devices'].flatMap(page => roomOptions.map(({ value }) => ({ kind: 'equipment', page, roomId: value }) as UIRoute));
    equipmentRoutes.push({ kind: 'equipment', page: 'rooms' }, { kind: 'equipment', page: 'devices' });
    this.choice('residence.remote.room', '部屋', roomOptions, () => this.remoteRoom, value => {
      this.remoteRoom = value; this.expandedPlan = false;
      const next = { kind: 'equipment', page: 'devices', roomId: value } as const;
      if (this.route?.kind === 'equipment' && this.route.page === 'rooms') this.host.push(next); else this.host.replace(next);
    }, equipmentRoutes);
    this.choice('residence.remote.category', '設備の種類', Object.entries(categoryLabels).map(([value, label]) => ({ value, label })),
      () => this.category, value => { if (value in categoryLabels) this.category = value as ResidenceControlCategory; this.host.refresh(); }, equipmentRoutes);
    this.action('residence.remote.plan', '図を拡大', () => { this.expandedPlan = true; this.host.refresh(); }, () => ({}), [
      ...equipmentRoutes, ...c.sections.map(section => ({ kind: 'device' as const, sectionId: section.id, entry: 'remote' as const })),
    ]);
    for (const section of c.sections) this.nav(`nav.device.${section.id}`, section.title,
      { kind: 'device', sectionId: section.id, entry: 'remote' }, [], undefined,
      equipmentRoutes.filter(route => route.kind === 'equipment' && (!route.roomId || route.roomId === section.location.roomId)));
  }

  private defineCommon(): void {
    const c = this.context, soundRoute: UIRoute = { kind: 'environment', page: 'sound' };
    this.choice('settings.time', '時間帯', [{ value: 'day', label: '昼' }, { value: 'night', label: '夜' }], c.time,
      value => c.setTime(value === 'night' ? 'night' : 'day'), [{ kind: 'environment', page: 'overview' }]);
    for (const [mode, label] of [['on', '一括点灯'], ['off', '一括消灯'], ['auto', '既定']] as const) this.action(`settings.lighting.${mode}`, label,
      () => c.world.setArtificialLightingMode(mode), () => ({ availability: c.world.artificialLightingUnavailableReason
        ? unavailable('lighting.unavailable', c.world.artificialLightingUnavailableReason) : available,
      status: c.world.artificialLightingMode === mode ? '選択中' : undefined }), [{ kind: 'environment', page: 'lighting' }]);
    const soundDescriptions = describeExplorationSoundOperations(c.worldId);
    this.toggle('settings.sound.environment', '環境音', () => c.sound.read().environmentOn, () => c.sound.toggleEnvironment(), [soundRoute]);
    this.toggle('settings.sound.footsteps', '歩行音', () => c.sound.read().footstepsOn, () => c.sound.toggleFootsteps(), [soundRoute]);
    if (worldProfile(c.worldId).score !== null) this.toggle('settings.sound.music', '劇伴', () => c.sound.read().musicOn, () => c.sound.toggleMusic(), [soundRoute]);
    this.range('settings.sound.master', '全体音量', 0, 300, 1, '%', () => c.sound.read().master * 100, value => c.sound.setMaster(value / 100), [soundRoute]);
    for (const channel of explorationSoundChannels(c.worldId)) this.range(`settings.sound.level.${channel.kind}`, channel.label, 0, 100, 1, '%',
      () => (c.sound.read().channels.find(item => item.kind === channel.kind)?.gain ?? 1) * 100, value => c.sound.setLevel(channel.kind, value / 100), [soundRoute]);
    this.action('settings.sound.resume', '音声を再開', () => c.sound.resume(), () => ({ availability: c.sound.read().resumeAvailability,
      busy: c.sound.read().pending, status: c.sound.read().status }), [soundRoute], undefined, 'transient-user');
    for (const descriptor of soundDescriptions) this.registry.describe(descriptor, [soundRoute]);
    const displayRoute: UIRoute = { kind: 'preferences', page: 'display' };
    this.choice('settings.quality', '描画品質', [{ value: 'light', label: '軽量' }, { value: 'high', label: '高品質' }],
      () => c.qualityRequested?.() ?? c.quality(), value => c.setQuality(value === 'high' ? 'high' : 'light'), [displayRoute],
      () => available, () => ({ busy: c.qualityPending(), status: c.qualityPending() ? '描画品質を切り替えています。続けて別の品質を選べます。' : undefined }));
    const fovAvailability = () => c.immersive() ? unavailable('display.headset-fov', 'VRの視野はヘッドセットで決まります。通常画面で調整できます。') : available;
    this.range('settings.fov', '通常画面の視野角', 40, 95, 1, '°', c.fieldOfView, value => c.setFieldOfView(value), [displayRoute], fovAvailability);
    this.action('settings.fov.reset', '通常画面の視野角を既定に戻す', () => c.setFieldOfView(null), () => ({ availability: fovAvailability() }), [displayRoute], []);
    this.choice('settings.uiScale', '通常画面のUIの大きさ', [100, 125, 150, 200].map(value => ({ value: String(value), label: `${value}%` })), () => String(this.scale), value => {
      this.scale = Number(value); this.host.element.style.setProperty('--ui-scale', String(this.scale / 100));
      try { localStorage.setItem('lumen-pilgrimage:ui-scale', value); } catch { /* This page retains the value. */ }
    }, [displayRoute], () => c.immersive() ? unavailable('display.desktop-ui-scale', 'この倍率は通常画面のUIに適用します。VRの操作パネルには適用されません。') : available, undefined, []);
    this.toggle('exploration.flight', '自由飛行', c.flying, c.toggleFlight, [{ kind: 'preferences', page: 'controls' }],
      () => c.canFly() ? available : unavailable('movement.flight-unavailable',
        c.flightUnavailable?.() ?? 'このワールドでは自由飛行を使えません。'), [{ featureId: 'exploration.flight', option: 'workspace' }]);
    const posture: UICommand = { id: 'exploration.posture', activation: 'none',
      get semantics() { return { kind: 'choice' as const, options: [{ value: 'standing', label: '標準の視点', availability: c.postureAvailability('standing') },
        { value: 'crouch', label: '低い視点', availability: c.postureAvailability('crouch') }] }; },
      read: () => ({ label: '探索視点の高さ', value: c.posture(), availability: available,
        status: c.immersive() ? '仮想視点の高さを変えます。ヘッドセットの追跡はそのまま反映します。' : undefined }),
      invoke: (value: UIValue | undefined) => { if (value === 'standing' || value === 'crouch') c.setPosture(value); } };
    this.register(posture, [{ kind: 'preferences', page: 'controls' }], undefined, 'choice',
      [{ value: 'standing', label: '標準の視点' }, { value: 'crouch', label: '低い視点' }]);
    this.output('help.exploration', '操作方法', () => 'W A S D 移動 · マウス 視点 · Esc 操作へ · Space ジャンプ · C 低い視点/水中下降 · F 掴む/置く（対象がなければ飛行） · E 近くの設備 · T 移動先。ゲームパッド: 左/右スティック、A ジャンプ、B 水中下降、Y 飛行。', [{ kind: 'preferences', page: 'controls' }]);
    const xrRoute: UIRoute = { kind: 'preferences', page: 'xr' };
    this.choice('xr.menu.hand', 'メニューと移動に使う手', [
      { value: 'left', label: '左手（選択・旋回は右手）' }, { value: 'right', label: '右手（選択・旋回は左手）' },
    ], () => c.xrInteraction.readInteractionPreferences().menuHand, value => {
      if (value !== 'left' && value !== 'right') return;
      c.xrInteraction.setMenuHand(value); this.host.refresh();
    }, [xrRoute], () => available, undefined, []);
    this.choice('xr.menu.motion', 'メニューの出現演出', [
      { value: 'system', label: '端末設定に合わせる' }, { value: 'reduced', label: '演出を省く' },
    ], () => c.xrInteraction.readInteractionPreferences().menuMotion, value => {
      if (value !== 'system' && value !== 'reduced') return;
      c.xrInteraction.setMenuMotion(value); this.host.refresh();
    }, [xrRoute], () => available, () => ({ status: '演出を省いても、メニューの固定位置と選択の反応は保ちます。' }), []);
    this.register({ id: 'xr.comfort.vignette', activation: 'none', semantics: { kind: 'toggle' },
      read: () => ({ label: '移動時の視野制限（ビネット）', value: c.xrInteraction.readInteractionPreferences().vignette,
        status: '移動中だけ視野の周辺を暗くします。初期設定はオフです。', availability: available }),
      invoke: () => { c.xrInteraction.setVignette(!c.xrInteraction.readInteractionPreferences().vignette); this.host.refresh(); } }, [xrRoute], []);
    this.register({ id: 'xr.input.guide', activation: 'none', semantics: { kind: 'output' }, read: () => {
      const runtime = c.xrInteraction.readInteractionRuntime();
      return { label: 'いまの操作方法', value: runtime.guide, availability: runtime.availability, busy: runtime.rearming };
    } }, [xrRoute], []);
    this.action('xr.session.entry', 'VRを開始', () => c.toggleXR(), () => {
      const state = c.xrState();
      return { label: state.label, availability: state.availability, busy: state.busy,
        status: !state.availability.enabled && state.status === state.availability.reason.message ? undefined : state.status };
    }, [xrRoute], ['xr.session.entry', 'monitor.xr.entry'], 'transient-user');
  }

  private defineResidence(): void {
    for (const section of this.context.sections) for (const control of section.controls) {
      const route: UIRoute = { kind: 'device', sectionId: section.id, entry: 'remote' };
      const id = `residence.control.${section.id}.${control.id}`;
      const availability = () => residenceControlAvailability(control);
      if (control.kind === 'output') this.output(id, control.label, control.read, [route]);
      else if (control.kind === 'toggle') this.toggle(id, control.label, control.get, () => control.set(!control.get()), [route], availability);
      else if (control.kind === 'button') this.action(id, control.label, control.invoke, () => ({ availability: availability() }), [route]);
      else if (control.kind === 'select') this.choice(id, control.label, control.options, control.get, control.set, [route], availability);
      else this.register({ id, activation: 'none', semantics: { kind: 'color' }, read: () => ({ label: control.label, value: control.get(), availability: available }),
        invoke: (value: UIValue | undefined) => { if (typeof value === 'string') control.set(value); } }, [route]);
    }
    for (const descriptor of describeResidenceControls(this.context.sections)) this.registry.describe(descriptor,
      [{ kind: 'device', sectionId: descriptor.id.split('.')[2], entry: 'remote' }]);
  }

  private defineCinema(): void {
    const cinema = this.context.cinema;
    if (!cinema) return;
    const routes: readonly UIRoute[] = [{ kind: 'watch', page: 'screening' }];
    this.choice('cinema.mode', '館内の状態', cinemaLightingModes.map(([value, label]) => ({ value, label })), () => cinema.mode,
      value => { const mode = cinemaLightingModes.find(([id]) => id === value)?.[0]; if (mode) cinema.setMode(mode); }, routes);
    const lightingRoutes: readonly UIRoute[] = [...routes, { kind: 'environment', page: 'lighting' }];
    this.range('cinema.screen-light.strength', '映像に連動する場内光', CINEMA_SCREEN_LIGHT_STRENGTH_MIN * 100,
      CINEMA_SCREEN_LIGHT_STRENGTH_MAX * 100, CINEMA_SCREEN_LIGHT_STRENGTH_STEP * 100, '%',
      () => Math.round(cinema.screenLightStrength * 100), value => cinema.setScreenLightStrength(value / 100), lightingRoutes);
    this.action('cinema.screen-light.reset', '場内光を既定（100%）に戻す',
      () => cinema.setScreenLightStrength(CINEMA_SCREEN_LIGHT_STRENGTH_DEFAULT), () => ({}), lightingRoutes, []);
    this.action('cinema.sample', '試映を再生', () => { cinema.toggleSample(); if (cinema.samplePlaying) { void this.context.sound.startForPreview(); this.host.close(); } },
      () => ({ label: cinema.samplePlaying ? '試映を停止' : '試映を再生', availability: cinema.availability('sample-toggle') }), routes, undefined, 'transient-user');
    this.action('cinema.files.open', '上映素材を開く', () => {
      if (this.context.immersive()) { this.host.prepareBrowser('screening-files'); return; }
      this.host.openFiles('.json,.mp4,.wav,.wave,.rf64,.bw64,application/json,video/*,audio/*', files => { void cinema.openScreening(files).finally(() => this.host.refresh()); });
    }, () => ({ label: this.context.immersive() ? '通常画面で上映素材を準備' : '上映素材を開く', availability: cinema.availability('files-open') }), routes, undefined, 'transient-user');
    this.action('cinema.playback', '本編を再生', () => cinema.toggleScreening(), () => ({ label: cinema.readScreening().playing ? '本編を一時停止' : '本編を再生',
      availability: cinema.availability('main-toggle'), status: cinema.readScreening().status.message }), routes, undefined, 'transient-user');
    this.range('cinema.seek', '上映位置', 0, () => cinema.readScreening().duration, 1, '秒', () => cinema.readScreening().position,
      value => cinema.seekScreening(value), routes, () => cinema.availability('seek'));
    this.action('cinema.files.close', '上映素材を閉じる', () => cinema.closeScreening(), () => ({ availability: cinema.availability('files-close') }), routes);
    this.registry.define({ id: 'cinema.error.detail', activation: 'none',
      semantics: { kind: 'text', sensitive: true, readOnly: true, autocomplete: 'off' },
      read: () => ({ label: '上映素材のエラー詳細', availability: available }),
      readSensitiveForUI: () => cinema.readErrorDetailForUI(),
    }, { id: 'cinema.error.detail', kind: 'text', surface: 'sensitive-readout', sensitive: true, invokes: false,
      featureBindings: [], adapter: 'CinemaControls', source: 'src/coast/world/cinema/CinemaControls.ts#readErrorDetailForUI' }, routes);
    for (const descriptor of describeCinemaOperations()) this.registry.describe(descriptor, routes);
    const fileDescriptor = describeCinemaOperations().find(descriptor => descriptor.id === 'cinema.files.open');
    if (fileDescriptor) this.registry.describe({ ...fileDescriptor, browserPreparation: 'screening-files',
      source: 'src/coast/ui/ExplorationViews.ts#ExplorationViews' }, [...routes, { kind: 'browser-preparation', task: 'screening-files', resume: 'watch' }]);
  }

  private defineLake(): void {
    const settings = this.context.lake;
    if (!settings) return;
    for (const control of lakeToggleControls) this.toggle(`lake.setting.${control.key}`, control.label, () => settings.state[control.key],
      () => settings.update({ [control.key]: !settings.state[control.key] }), [{ kind: 'environment', page: control.key === 'moonVisible' ? 'sky' : 'objects' }]);
    for (const axis of lakeAngleControls) this.range(`lake.setting.${axis.key}`, axis.label, axis.min, axis.max, .1, '°', () => settings.state[axis.key],
      value => settings.update({ [axis.key]: value }), [{ kind: 'environment', page: 'sky' }]);
    this.action('lake.sky.reset', '太陽と月を既定に戻す', () => settings.resetSky(), () => ({}), [{ kind: 'environment', page: 'sky' }]);
    const koto = this.context.koto;
    if (koto) this.register({ id: 'lake.koto', activation: 'none', semantics: { kind: 'toggle' },
      read: () => ({ label: koto.pending ? '琴の準備を中止' : koto.playing ? '琴を停止' : koto.failed ? '琴を再生（再試行）' : '琴を再生',
        value: koto.playing, availability: available, busy: koto.pending,
        status: koto.failed ? '再生できませんでした。もう一度試してください。' : undefined }),
      invoke: () => koto.toggle() }, [{ kind: 'environment', page: 'objects' }]);
  }

  private defineSceneOperations(operations: readonly UICatalogEntry[]): void {
    for (const operation of operations) {
      this.registry.describe(operation, operation.routes);
      const effect = operation.sceneInteraction?.effect;
      if (effect?.kind !== 'opens-section') continue;
      const section = this.context.sections.find(section => section.id === effect.sectionId);
      if (!section) continue;
      const descriptors = this.registry.catalog();
      for (const control of section.controls) {
        const descriptor = descriptors.find(item => item.id === `residence.control.${section.id}.${control.id}`);
        if (descriptor) this.registry.describe(descriptor, [{ kind: 'device', sectionId: section.id, entry: 'local' }]);
      }
    }
  }

  private describeContainingRoutes(): void {
    const entries = this.registry.catalog();
    for (const entry of entries) {
      const routes = watchRoutesFor(entry.id);
      if ((overviewControls as readonly string[]).includes(entry.id)) routes.push({ kind: 'environment', page: 'overview' });
      if (entry.id === 'cinema.mode') routes.push({ kind: 'environment', page: 'lighting' });
      if (routes.length) this.registry.describe(entry, routes);
    }
  }

  private bindMonitor(): void {
    const monitor = this.context.monitor();
    if (!monitor || this.monitorBound === monitor) return;
    this.bindMonitorController(monitor);
  }

  bindMonitorController(monitor: MonitorView): void {
    this.monitorBound = monitor;
    const commands = createMonitorCommands(monitor, { prepareBrowser: task => this.host.prepareBrowser(task), placementChanged: () => {
      if (monitor.read().display.placementMode !== null) this.host.push({ kind: 'watch', page: 'placement' });
      else this.returnFromPlacement();
    } });
    for (const command of commands) {
      const descriptor = monitorOperationDescriptors.find(item => item.id === command.id);
      if (descriptor) this.registry.define(command, descriptor, [...watchRoutesFor(command.id),
        ...(descriptor.browserPreparation ? [{ kind: 'browser-preparation' as const, task: descriptor.browserPreparation, resume: 'watch' as const }] : [])]);
    }
    for (const descriptor of monitorOperationDescriptors.filter(item => !commands.some(command => command.id === item.id))) this.registry.describe(descriptor);
  }

  private returnFromPlacement(): void {
    if (this.host.currentRoute?.kind === 'watch' && this.host.currentRoute.page === 'placement') this.host.back();
    if (this.host.currentRoute?.kind !== 'watch' || this.host.currentRoute.page !== 'display') this.host.replace({ kind: 'watch', page: 'display' });
    this.host.focusControl('monitor.display.edit');
  }

  private nav(id: string, label: string, route: UIRoute | (() => UIRoute), features: readonly string[] = [],
    availability: () => UIAvailability = () => available, containingRoutes: readonly UIRoute[] = []): UICommand {
    return this.action(id, label, () => { this.expandedPlan = false; this.host.push(typeof route === 'function' ? route() : route); },
      () => ({ availability: availability() }), containingRoutes, features);
  }

  private action(id: string, label: string, invoke: () => void | Promise<void>, state: () => Partial<UICommandState>, routes: readonly UIRoute[], features?: readonly string[], activation: 'none' | 'transient-user' = 'none'): UICommand {
    return this.register({ id, activation, semantics: { kind: 'action' }, read: () => ({ label, availability: available, ...state() }), invoke }, routes, features);
  }

  private toggle(id: string, label: string, get: () => boolean, invoke: () => void, routes: readonly UIRoute[], availability: () => UIAvailability = () => available,
    features?: readonly (string | UIFeatureBinding)[]): UICommand {
    return this.register({ id, activation: id.startsWith('settings.sound.') ? 'transient-user' : 'none', semantics: { kind: 'toggle' },
      read: () => ({ label, value: get(), status: get() ? 'オン' : 'オフ', availability: availability() }), invoke }, routes, features);
  }

  private choice(id: string, label: string, options: readonly { readonly value: string; readonly label: string }[], get: () => string,
    set: (value: string) => void | Promise<void>, routes: readonly UIRoute[], availability: () => UIAvailability = () => available,
    state: () => Partial<UICommandState> = () => ({}), features?: readonly string[]): UICommand {
    return this.register({ id, activation: 'none', semantics: { kind: 'choice', options }, read: () => ({ label, value: get(), availability: availability(), ...state() }),
      invoke: (value: UIValue | undefined) => { if (typeof value === 'string') return set(value); } }, routes, features, 'choice', options);
  }

  private range(id: string, label: string, min: number, max: number | (() => number), step: number, unit: string, get: () => number,
    set: (value: number) => void, routes: readonly UIRoute[], availability: () => UIAvailability = () => available): UICommand {
    return this.register({ id, activation: 'none', get semantics() { return { kind: 'range' as const, min, max: typeof max === 'number' ? max : max(), step, unit }; },
      read: () => ({ label, value: get(), availability: availability() }), invoke: (value: UIValue | undefined) => { if (typeof value === 'number') set(value); } }, routes, undefined, 'range');
  }

  private output(id: string, label: string, read: () => string, routes: readonly UIRoute[]): UICommand {
    return this.register({ id, activation: 'none', semantics: { kind: 'output' }, read: () => ({ label, value: read(), availability: available }) }, routes);
  }

  private register(command: UICommand, routes: readonly UIRoute[], features: readonly (string | UIFeatureBinding)[] = [command.id], semanticKind?: UIControlSemantics['kind'],
    options?: readonly { readonly value: string; readonly label: string }[]): UICommand {
    const kind: UIControlSemantics['kind'] = semanticKind ?? command.semantics.kind;
    const descriptor: UIOperationDescriptor = { id: command.id, kind, surface: kind === 'output' ? 'readout' : 'command', invokes: kind !== 'output',
      featureBindings: features.map(feature => typeof feature === 'string' ? { featureId: feature } : feature), adapter: 'ExplorationViews', source: 'src/coast/ui/ExplorationViews.ts#ExplorationViews', ...(options ? { options } : {}) };
    return this.registry.define(command, descriptor, routes);
  }
}

/** Register the production definitions without reading domain state, UI storage,
 * sensitive readers or DOM. Supplied ports are captured by handlers only. */
export function createExplorationOperationCatalog(context: ExplorationViewContext, options: {
  readonly monitor?: MonitorView;
  readonly sceneOperations?: readonly UICatalogEntry[];
} = {}): { readonly entries: readonly UICatalogEntry[]; readonly registeredCommandIds: readonly string[] } {
  const views = new ExplorationViews(context, { restoreUiScale: false, sceneOperations: options.sceneOperations });
  if (options.monitor) views.bindMonitorController(options.monitor);
  return { entries: views.registry.catalog(), registeredCommandIds: views.registry.registeredCommandIds() };
}
