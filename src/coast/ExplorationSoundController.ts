import type { ExplorationWorldId } from './coastDestinations';
import type { UIOperationDescriptor, UIAvailability } from './ui/ExplorationCommands';
import {
  readExplorationSoundSettings, saveExplorationSoundSettings,
  type ExplorationMix, type ExplorationSound, type ExplorationSoundSettings,
} from './explorationSound';
import { WorldScore } from './worldScore';

const worldSounds: Record<ExplorationWorldId, readonly ExplorationSound[]> = {
  coast: ['water', 'birds', 'insects'],
  overlook: ['birds', 'insects', 'traffic'],
  residence: ['traffic', 'wind', 'doors', 'appliances'],
  cinema: ['preview', 'wind'],
  atrium: ['crowd', 'appliances'],
  lake: ['water', 'birds'],
  sidereal: ['wind', 'water'],
  kasumi: ['water', 'wind'],
};
const soundLabels: Record<ExplorationSound, string> = {
  music: '劇伴の音量', koto: '箏の音量', water: '水音', birds: '鳥の声', insects: '虫の声', wind: '風音', traffic: '交通音',
  doors: '戸の開閉音', appliances: '設備音', preview: '上映音', footsteps: '歩行音', crowd: '館内のざわめき',
};

export function explorationSoundChannels(world: ExplorationWorldId) {
  const labels: Partial<Record<ExplorationSound, string>> = world === 'cinema' ? { wind: '換気音' }
    : world === 'kasumi' ? { water: '水路の流れ', wind: '樹々と鐘の音' }
    : world === 'sidereal' ? { wind: '渦の響き', water: '流体のうねり' }
    : world === 'atrium' ? { crowd: '店舗の設備音', appliances: '共用部の換気音' } : {};
  const channels: ExplorationSound[] = ['footsteps', ...worldSounds[world]];
  channels.unshift(world === 'lake' ? 'koto' : 'music');
  return channels.map(kind => ({ kind, label: labels[kind] ?? soundLabels[kind] }));
}

/** Safe catalog uses the same world channel definition as the controller. */
export function describeExplorationSoundOperations(world: ExplorationWorldId): readonly UIOperationDescriptor[] {
  const definitions = [
    { id: 'settings.sound.environment', kind: 'toggle' as const },
    { id: 'settings.sound.footsteps', kind: 'toggle' as const },
    ...(world === 'lake' ? [] : [{ id: 'settings.sound.music', kind: 'toggle' as const }]),
    { id: 'settings.sound.resume', kind: 'action' as const },
    { id: 'settings.sound.master', kind: 'range' as const },
    ...explorationSoundChannels(world).map(({ kind }) => ({ id: `settings.sound.level.${kind}`, kind: 'range' as const })),
  ];
  return definitions.map(({ id, kind }) => ({
    id, kind, surface: 'command', invokes: true, featureBindings: id.endsWith('.music') || id.endsWith('.koto') ? [] : [{ featureId: id }],
    adapter: 'ExplorationSoundController',
    source: 'src/coast/ExplorationSoundController.ts#describeExplorationSoundOperations',
  }));
}

export interface ExplorationSoundAudio {
  start(): Promise<void>;
  isRunning(): boolean;
  setMix(mix: ExplorationMix): void;
}
export interface ExplorationSoundSnapshot {
  readonly worldId: ExplorationWorldId;
  readonly master: number;
  readonly environmentOn: boolean;
  readonly musicOn: boolean;
  readonly footstepsOn: boolean;
  readonly environmentConfigured: boolean;
  readonly footstepsConfigured: boolean;
  readonly environmentLabel: string;
  readonly footstepsLabel: string;
  readonly channels: readonly { readonly kind: ExplorationSound; readonly label: string; readonly gain: number }[];
  readonly pending: boolean;
  readonly running: boolean;
  readonly resumeNeeded: boolean;
  readonly status: string;
  readonly resumeAvailability: UIAvailability;
}
export interface ExplorationSoundControllerOptions {
  readonly worldId: ExplorationWorldId;
  readonly audio: ExplorationSoundAudio;
  readonly screening?: () => boolean;
  readonly onMasterVolume: (gain: number) => void;
  readonly storage?: {
    read(fallback?: ExplorationSoundSettings): ExplorationSoundSettings;
    write(settings: ExplorationSoundSettings): void;
  };
}

/** Owns settings and requests; the world retains ownership of its audio graph. */
export function createExplorationSoundController(options: ExplorationSoundControllerOptions) {
  const { worldId, audio, onMasterVolume } = options;
  const storage = options.storage ?? { read: readExplorationSoundSettings, write: saveExplorationSoundSettings };
  const channels = explorationSoundChannels(worldId);
  const score = new WorldScore(worldId);
  const observers = new Set<() => void>();
  let settings = storage.read();
  let pendingStart: Promise<void> | undefined;
  let startRequested = false;
  let showStartStatus = false;
  let startFailed = false;
  let disposed = false;
  let previousRuntime = '';

  const wantsFootsteps = () => settings.footstepsOn ?? settings.environmentOn === true;
  const wantsEffects = () => settings.environmentOn === true || wantsFootsteps();
  const wantsMusic = () => score.available && settings.musicOn === true;
  const wantsAudio = () => wantsEffects() || wantsMusic();
  const ready = () => (!wantsEffects() || audio.isRunning()) && (!wantsMusic() || score.running);
  function mixScore(): void {
    if (wantsMusic()) score.mix(settings.master * settings.levels.music * 0.52, options.screening?.() ?? false);
    else score.stop();
  }
  function applyMix(): void {
    mixScore();
    audio.setMix({ ...settings, environmentOn: settings.environmentOn === true, footstepsOn: wantsFootsteps() });
  }
  function notify(): void {
    if (!disposed) for (const observer of observers) observer();
  }
  function applySettings(next: ExplorationSoundSettings): void {
    if (disposed) return;
    settings = next;
    applyMix();
    storage.write(settings);
    if (!wantsAudio()) { showStartStatus = false; startFailed = false; }
    notify();
  }
  function read(): ExplorationSoundSnapshot {
    const running = wantsAudio() ? ready() : audio.isRunning();
    const resumeNeeded = wantsAudio() && !running;
    return {
      worldId, musicOn: wantsMusic(), master: settings.master, environmentOn: settings.environmentOn === true, footstepsOn: wantsFootsteps(),
      environmentConfigured: settings.environmentOn !== null, footstepsConfigured: settings.footstepsOn !== null,
      environmentLabel: settings.environmentOn ? '環境音をオフ' : '環境音をオン',
      footstepsLabel: wantsFootsteps() ? '歩行音をオフ' : '歩行音をオン',
      channels: channels.map(channel => ({ ...channel, gain: settings.levels[channel.kind] })),
      pending: startRequested && resumeNeeded, running, resumeNeeded,
      status: !resumeNeeded ? '' : showStartStatus && startRequested ? '音声を準備しています。'
        : startFailed ? '音声を開始できませんでした。「音声を再開」を押してください。' : '',
      resumeAvailability: resumeNeeded ? { enabled: true } : {
        enabled: false, reason: { code: 'sound.resume-not-needed', message: wantsAudio()
          ? '音声は再生中です。' : '再生する音をオンにしてください。',
        recoveryCommandId: 'settings.sound.environment' },
      },
    };
  }
  function resume(origin: 'explicit' | 'restore' | 'gesture-restore' = 'explicit'): Promise<void> {
    if (disposed || !wantsAudio() || ready()) return Promise.resolve();
    if (origin === 'explicit') { showStartStatus = true; startFailed = false; }
    startRequested = true;
    notify();
    if (disposed || !wantsAudio()) { startRequested = false; return Promise.resolve(); }
    let request: Promise<void>;
    try {
      const effects = wantsEffects() && !audio.isRunning() ? audio.start() : Promise.resolve();
      request = wantsMusic() && !score.running
        ? Promise.all([effects, score.start()]).then(() => undefined) : effects;
    } catch { request = Promise.reject(); }
    if (request === pendingStart) { notify(); return request; }
    pendingStart = request;
    notify();
    const finish = (running: boolean) => {
      if (disposed || request !== pendingStart) return;
      pendingStart = undefined;
      startRequested = false;
      startFailed = !running && showStartStatus && wantsAudio();
      showStartStatus = false;
      notify();
    };
    void request.then(() => finish(ready()), () => finish(false));
    return request;
  }
  function refreshRuntime(): void {
    if (disposed) return;
    if (wantsMusic()) mixScore();
    const next = `${ready()}:${wantsAudio()}:${startRequested}`;
    if (next === previousRuntime) return;
    previousRuntime = next;
    if (ready()) { showStartStatus = false; startFailed = false; }
    notify();
  }
  applyMix();
  return {
    read,
    subscribe(changed: () => void) {
      if (disposed) return () => {};
      observers.add(changed);
      return () => { observers.delete(changed); };
    },
    setMaster(master: number): void {
      if (disposed || !Number.isFinite(master) || master < 0 || master > 3) return;
      applySettings({ ...settings, master });
      onMasterVolume(master);
    },
    setLevel(kind: ExplorationSound, gain: number): void {
      if (disposed || !Number.isFinite(gain) || gain < 0 || gain > 1 || !channels.some(channel => channel.kind === kind)) return;
      applySettings({ ...settings, levels: { ...settings.levels, [kind]: gain } });
    },
    toggleEnvironment(): void {
      if (disposed) return;
      const next = settings.environmentOn !== true;
      applySettings({ ...settings, environmentOn: next, footstepsOn: settings.footstepsOn ?? true });
      if (next) void resume().catch(() => undefined);
    },
    toggleMusic(): void {
      if (disposed || !score.available) return;
      applySettings({ ...settings, musicOn: !wantsMusic() });
      if (wantsMusic()) void resume().catch(() => undefined);
    },
    toggleFootsteps(): void {
      if (disposed) return;
      const next = !wantsFootsteps();
      applySettings({ ...settings, footstepsOn: next });
      if (next) void resume().catch(() => undefined);
    },
    resume,
    async startForPreview(): Promise<void> {
      if (disposed) return;
      if (settings.environmentOn === null) applySettings({ ...settings, environmentOn: true, footstepsOn: settings.footstepsOn ?? true });
      if (wantsAudio()) await resume().catch(() => undefined);
    },
    refreshStored(): void {
      if (disposed) return;
      const previous = settings;
      settings = storage.read(previous);
      const masterChanged = previous.master !== settings.master;
      const levelsChanged = Object.entries(settings.levels).some(([kind, gain]) =>
        previous.levels[kind as ExplorationSound] !== gain);
      if (masterChanged || levelsChanged || previous.musicOn !== settings.musicOn || previous.environmentOn !== settings.environmentOn
        || previous.footstepsOn !== settings.footstepsOn) applyMix();
      if (masterChanged) onMasterVolume(settings.master);
      notify();
    },
    refreshRuntime,
    dispose(): void { disposed = true; score.stop(); observers.clear(); pendingStart = undefined; startRequested = false; },
  };
}
export type ExplorationSoundController = ReturnType<typeof createExplorationSoundController>;
