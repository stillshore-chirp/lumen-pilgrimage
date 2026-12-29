import { Color, Scene, type Texture } from 'three';
import type { ExplorationScene } from '../../ExplorationScene';
import type { CoastQuality } from '../../sceneQuality';
import { CinemaAmbience } from './cinemaAmbience';
import { createCinemaAuditorium } from './cinemaAuditorium';
import { createCinemaDemo } from './cinemaDemo';
import { createCinemaLighting, type CinemaLightingMode } from './cinemaLighting';
import { cinemaOperationAvailability, type CinemaControls, type CinemaOperation, type CinemaScreeningPublicState } from './CinemaControls';
import { openCinemaMovieVideo } from './cinemaMovieVideo';
import { createCinemaPlayback } from './cinemaPlayback';
import { createCinemaPreview } from './cinemaPreview';
import { cinemaNavigation } from './cinemaNavigation';
import { CINEMA_SAMPLE_RATE, type CinemaScreeningAsset } from './cinemaProgram';
import { CinemaScreeningPlayer } from './cinemaScreening';
import { openCinemaScreening } from './cinemaSource';
import {
  normalizeCinemaScreenLightStrength, readCinemaScreenLightStrength, saveCinemaScreenLightStrength,
} from './cinemaScreenLightStrength';

interface ScreeningBookmark { asset: CinemaScreeningAsset; seconds: number }

// Keep the chosen files and position during travel within this page. A new world opens its own decoder.
let bookmark: ScreeningBookmark | undefined;

function screeningFormat(asset: CinemaScreeningAsset | undefined): string {
  if (!asset) return '';
  const count = asset.program.bed.length;
  const arrangement = { 1: 'モノラル', 2: 'ステレオ', 6: '5.1', 8: '7.1', 12: '7.1.4' }[count];
  const bed = arrangement ?? `${count}チャンネル`;
  return asset.program.objects.length ? `${bed}＋位置付き音源 ${asset.program.objects.length}本` : bed;
}

export function loadCinemaScene(): ExplorationScene {
  const scene = new Scene();
  scene.background = new Color(0x090d0d);
  const auditorium = createCinemaAuditorium();
  scene.add(auditorium.group);
  const lighting = createCinemaLighting(scene, auditorium.group);
  let screenLightStrength = readCinemaScreenLightStrength();
  lighting.setScreenLightStrength(screenLightStrength);
  const audio = new CinemaAmbience();
  const simplePreview = createCinemaPreview();
  let demo: ReturnType<typeof createCinemaDemo> | undefined;
  let preview: CinemaScreeningPlayer | undefined;
  let local: CinemaScreeningPlayer | undefined;
  let selection = bookmark;
  let context: AudioContext | undefined;
  let request = 0;
  let loading = false;
  let fileError = '';
  let failure: 'material-open' | 'playback-start' | null = null;
  let disposed = false;
  const observers = new Set<() => void>();
  let publishedState = '';
  let elapsed = 0;
  let mode: CinemaLightingMode = 'arrival';
  let quality: CoastQuality = 'light';
  let sharedTexture: Texture | null = null;
  let sharedAspect: number | undefined;
  const projectionPaused = () => mode === 'service' || mode === 'emergency';
  const blocked = () => Boolean(sharedTexture) || projectionPaused();

  function operationContext() {
    const asset = selection?.asset;
    return {
      mode, samplePlaying: Boolean(preview?.playing || simplePreview.playing), mainPlaying: local?.playing ?? false,
      loading, materialAvailable: Boolean(asset), duration: asset ? asset.durationSamples / CINEMA_SAMPLE_RATE : 0,
      sharedProjection: Boolean(sharedTexture), hasError: Boolean(fileError || local?.error),
    };
  }

  function availability(operation: CinemaOperation) {
    return disposed ? { enabled: false as const, reason: {
      code: 'cinema.scene-retired', message: 'この映画館の操作は終了しています。映画館へ移動してください。',
      recoveryCommandId: 'travel.cinema.center',
    } } : cinemaOperationAvailability(operationContext(), operation);
  }

  function readScreening(): CinemaScreeningPublicState {
    const state = operationContext();
    let status: CinemaScreeningPublicState['status'];
    if (loading) status = { code: 'cinema.material-loading', message: '上映素材を読み込んでいます。' };
    else if (state.mode === 'emergency' || state.mode === 'service' || state.sharedProjection) {
      const permission = availability('seek');
      status = permission.enabled ? { code: 'cinema.ready', message: '上映できます。' } : permission.reason;
    } else if (failure || local?.error) status = {
      code: failure === 'material-open' ? 'cinema.material-open-failed' : 'cinema.playback-failed',
      message: failure === 'material-open' ? '上映素材を開けませんでした。素材の形式と組合せを確認してください。'
        : '上映を再生できませんでした。素材と再生状態を確認してください。',
    };
    else if (!state.materialAvailable) status = { code: 'cinema.material-not-loaded', message: '上映素材が未準備です。JSONと映像・音声の素材を選択してください。' };
    else status = state.mainPlaying ? { code: 'cinema.playing', message: '本編を再生中です。' }
      : { code: 'cinema.ready', message: '上映素材を読み込みました。本編を再生できます。' };
    return {
      loading, available: state.materialAvailable, playing: state.mainPlaying, duration: state.duration,
      position: local?.position ?? selection?.seconds ?? 0, format: screeningFormat(selection?.asset), blocked: blocked(), status,
    };
  }

  function notify(): void {
    if (disposed) return;
    const state = readScreening();
    const signature = `${mode}:${screenLightStrength}:${Boolean(preview?.playing || simplePreview.playing)}:${state.loading}:${state.available}:${state.playing}:${Math.floor(state.position)}:${state.duration}:${state.blocked}:${state.status.code}`;
    if (signature === publishedState) return;
    publishedState = signature;
    for (const observer of observers) observer();
  }

  function screeningContext(): AudioContext {
    return context ??= new AudioContext({ latencyHint: 'interactive', sampleRate: CINEMA_SAMPLE_RATE });
  }

  function stopPreview(): void {
    preview?.dispose();
    preview = undefined;
    demo?.dispose();
    demo = undefined;
    simplePreview.stop();
    audio.stopDemoCue();
  }

  function applyProjection(): void {
    if (projectionPaused()) lighting.setFrame(null);
    else if (sharedTexture) lighting.setFrame(sharedTexture, sharedAspect);
    else if (preview?.playing) lighting.setFrame(preview.texture, preview.aspect);
    else if (simplePreview.playing) lighting.setFrame(simplePreview.texture, simplePreview.aspect);
    else if (local) lighting.setFrame(local.texture, local.aspect);
    else lighting.setFrame(null);
  }

  function project(texture: Texture | null, aspect?: number): void {
    if (sharedTexture === texture && sharedAspect === aspect) return;
    sharedTexture = texture;
    sharedAspect = aspect;
    if (texture) {
      stopPreview();
      local?.pause();
    }
    local?.setBlocked(blocked());
    applyProjection();
    notify();
  }

  async function loadPlayer(asset: CinemaScreeningAsset, seconds: number, token: number): Promise<CinemaScreeningPlayer | undefined> {
    const video = await openCinemaMovieVideo(asset.video);
    if (token !== request) {
      video.dispose();
      return undefined;
    }
    const player = new CinemaScreeningPlayer(asset, video, asset.videoStartSample);
    player.seek(seconds);
    player.setBlocked(blocked());
    return player;
  }

  function startSimplePreview(): void {
    simplePreview.start(elapsed);
    simplePreview.update(elapsed, cue => audio.playDemoCue(cue));
  }

  const cinemaControls: CinemaControls = {
    get mode() { return mode; },
    get screenLightStrength() { return screenLightStrength; },
    get samplePlaying() { return Boolean(preview?.playing || simplePreview.playing); },
    get canStartSample() { return !blocked() && !local?.playing && !loading; },
    readScreening, availability,
    readErrorDetailForUI: () => fileError || local?.error || '',
    subscribe(changed) {
      if (disposed) return () => {};
      observers.add(changed);
      return () => { observers.delete(changed); };
    },
    get localScreening() {
      const asset = selection?.asset;
      return {
        loading, available: Boolean(asset), playing: local?.playing ?? false,
        duration: asset ? asset.durationSamples / CINEMA_SAMPLE_RATE : 0,
        position: local?.position ?? selection?.seconds ?? 0,
        format: screeningFormat(asset), error: fileError || local?.error || '', blocked: blocked(),
      };
    },
    setMode(next) {
      if (disposed || next === mode) return;
      mode = next;
      if (projectionPaused()) stopPreview();
      local?.setBlocked(blocked());
      lighting.setMode(mode);
      applyProjection();
      notify();
    },
    setScreenLightStrength(value) {
      if (disposed) return;
      const next = normalizeCinemaScreenLightStrength(value, screenLightStrength);
      if (next === screenLightStrength) return;
      screenLightStrength = next;
      lighting.setScreenLightStrength(next);
      saveCinemaScreenLightStrength(next);
      notify();
    },
    toggleSample() {
      if (!availability('sample-toggle').enabled) return;
      if (this.samplePlaying) {
        stopPreview();
      } else if (this.canStartSample) {
        try {
          const activeContext = screeningContext();
          if (!activeContext.audioWorklet || /OculusBrowser|Quest/i.test(navigator.userAgent)) startSimplePreview();
          else {
            demo ??= createCinemaDemo(activeContext);
            preview = new CinemaScreeningPlayer(demo, createCinemaPreview());
            preview.seek(0);
            void preview.play(activeContext);
          }
        } catch {
          startSimplePreview();
        }
      }
      applyProjection();
      notify();
    },
    async openScreening(files) {
      if (!availability('files-open').enabled) return;
      const token = ++request;
      loading = true;
      fileError = '';
      failure = null;
      notify();
      try {
        const asset = await openCinemaScreening(files);
        if (token !== request) return;
        const player = await loadPlayer(asset, 0, token);
        if (!player) return;
        stopPreview();
        local?.dispose();
        local = player;
        bookmark = selection = { asset, seconds: 0 };
        applyProjection();
      } catch (error) {
        if (token === request) {
          failure = 'material-open';
          fileError = error instanceof Error ? error.message : '上映素材を開けませんでした。';
        }
      } finally {
        if (token === request) { loading = false; notify(); }
      }
    },
    async toggleScreening() {
      if (!availability('main-toggle').enabled) return;
      if (local?.playing) { local.pause(); notify(); return; }
      if (!selection || blocked() || loading) return;
      fileError = '';
      failure = null;
      stopPreview();
      const token = request;
      try {
        const activeContext = screeningContext();
        // A returning visitor can reopen the decoder after unlocking audio on this gesture.
        if (!local) {
          loading = true;
          notify();
          if (activeContext.state !== 'running') void activeContext.resume().catch(() => undefined);
          const player = await loadPlayer(selection.asset, selection.seconds, token);
          if (!player) return;
          local = player;
        }
        await local.play(activeContext);
        if (token === request) applyProjection();
      } catch (error) {
        if (token === request) {
          failure = 'playback-start';
          fileError = error instanceof Error ? error.message : '上映を再開できませんでした。';
        }
      } finally {
        if (token === request) { loading = false; notify(); }
      }
    },
    seekScreening(seconds) {
      if (!availability('seek').enabled || !selection || loading || !Number.isFinite(seconds)) return;
      selection.seconds = Math.min(selection.asset.durationSamples / CINEMA_SAMPLE_RATE, Math.max(0, seconds));
      local?.seek(selection.seconds);
      notify();
    },
    closeScreening() {
      if (!availability('files-close').enabled) return;
      ++request;
      loading = false;
      fileError = '';
      failure = null;
      local?.dispose();
      local = undefined;
      if (bookmark === selection) bookmark = undefined;
      selection = undefined;
      applyProjection();
      notify();
    },
  };

  return {
    id: 'cinema',
    navigation: cinemaNavigation,
    audio,
    cinemaControls,
    world: {
      scene,
      get artificialLightingMode() { return lighting.artificialLightingMode; },
      get artificialLightingUnavailableReason() { return lighting.artificialLightingUnavailableReason; },
      setArtificialLightingMode: lighting.setArtificialLightingMode,
      theater: {
        screen: lighting.screen,
        speakers: [],
        cinema: { project, createAudio: createCinemaPlayback, quality: () => quality, paused: projectionPaused },
      },
      setTimeOfDay() {},
      setQuality(next) {
        quality = next;
        auditorium.setQuality(next);
        lighting.setQuality(next);
      },
      update(now, camera) {
        elapsed = now;
        if (preview) {
          preview.update(camera, audio.screeningGain(true));
          if (!preview.playing) {
            const failed = Boolean(preview.error);
            stopPreview();
            if (failed && !blocked()) startSimplePreview();
            applyProjection();
          }
        }
        if (simplePreview.playing) {
          simplePreview.update(now, cue => audio.playDemoCue(cue));
          if (!simplePreview.playing) {
            audio.stopDemoCue();
            applyProjection();
          }
        }
        local?.update(camera, audio.screeningGain(false));
        if (selection && local) selection.seconds = local.position;
        lighting.update(now, camera);
        notify();
        return [];
      },
      prepareRender: lighting.prepareRender,
      dispose() {
        disposed = true;
        observers.clear();
        ++request;
        stopPreview();
        local?.dispose();
        void context?.close().catch(() => undefined);
        lighting.dispose();
        auditorium.dispose();
        simplePreview.dispose();
        scene.clear();
      },
    },
  };
}
