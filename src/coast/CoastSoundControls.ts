import type { CoastAudio } from './CoastAudio';
import type { ExplorationWorldId } from './coastDestinations';
import { createExplorationSoundController, explorationSoundChannels } from './ExplorationSoundController';

function volumeRow(id: string, label: string, max: number, action = ''): string {
  return `<div class="coast-setting-row">
    <label class="coast-label" for="${id}">${label}</label>
    <input id="${id}" type="range" min="0" max="${max}" step="1">
    <span class="coast-setting-value" aria-hidden="true"></span>${action}
  </div>`;
}

/** Legacy DOM projection. Settings and audio requests belong to the controller. */
export function bindCoastSoundControls(
  panel: HTMLElement,
  world: ExplorationWorldId,
  audio: Pick<CoastAudio, 'start' | 'isRunning' | 'setMix'>,
  onMasterVolume: (volume: number) => void,
) {
  const channels = explorationSoundChannels(world);
  panel.insertAdjacentHTML('beforeend', `<div class="coast-sound">
    ${volumeRow('coast-volume', '全体音量', 300, '<button type="button" class="coast-audio"></button>')}
    <details class="coast-sound-details"><summary>種類別の音量</summary>
      ${channels.map(({ kind, label }) => volumeRow(`coast-sound-${kind}`, label, 100,
        kind === 'footsteps' ? '<button type="button" class="coast-footsteps-audio"></button>'
          : kind === 'music' ? '<button type="button" class="coast-music-audio"></button>' : '')).join('')}
    </details>
    <p class="coast-audio-message" role="status"></p>
    <button type="button" class="coast-audio-retry" hidden>音声を再開</button>
  </div>`);
  const environment = panel.querySelector<HTMLButtonElement>('.coast-audio')!;
  const footsteps = panel.querySelector<HTMLButtonElement>('.coast-footsteps-audio')!;
  const music = panel.querySelector<HTMLButtonElement>('.coast-music-audio');
  const message = panel.querySelector<HTMLElement>('.coast-audio-message')!;
  const retry = panel.querySelector<HTMLButtonElement>('.coast-audio-retry')!;
  const listeners = new AbortController();
  let restoreListeners: AbortController | undefined;
  const controller = createExplorationSoundController({ worldId: world, audio, onMasterVolume });

  function stopRestoreRetry(): void {
    restoreListeners?.abort();
    restoreListeners = undefined;
  }
  function showVolume(id: string, gain: number): void {
    const slider = panel.querySelector<HTMLInputElement>(`#${id}`)!;
    slider.valueAsNumber = Math.round(gain * 100);
    const text = `${slider.valueAsNumber}%`;
    slider.nextElementSibling!.textContent = text;
    slider.setAttribute('aria-valuetext', text);
  }
  function sync(): void {
    if (listeners.signal.aborted) return;
    const state = controller.read();
    environment.textContent = state.environmentLabel;
    footsteps.textContent = state.footstepsLabel;
    if (music) music.textContent = state.musicOn ? '劇伴をオフ' : '劇伴をオン';
    retry.hidden = !state.resumeNeeded;
    message.textContent = state.status;
    showVolume('coast-volume', state.master);
    for (const channel of state.channels) showVolume(`coast-sound-${channel.kind}`, channel.gain);
    if (!state.resumeNeeded || !state.pending) stopRestoreRetry();
  }
  const unsubscribe = controller.subscribe(sync);
  function retryRestoredSound(event: Event): void {
    if (!event.isTrusted || navigator.userActivation?.isActive === false
      || (event instanceof KeyboardEvent && event.repeat)) return;
    const activatesButton = event.type === 'click'
      || (event instanceof KeyboardEvent && (event.key === 'Enter' || event.key === ' '));
    if (activatesButton && event.target instanceof Element
      && event.target.closest('.coast-audio, .coast-footsteps-audio, .coast-music-audio, .coast-audio-retry')) return;
    stopRestoreRetry();
    void controller.resume('gesture-restore').catch(() => undefined);
  }
  function restoreSound(): void {
    stopRestoreRetry();
    if (!controller.read().resumeNeeded) return;
    restoreListeners = new AbortController();
    window.addEventListener('click', retryRestoredSound, { signal: restoreListeners.signal });
    window.addEventListener('keydown', retryRestoredSound, { signal: restoreListeners.signal });
    void controller.resume('restore').catch(() => undefined);
  }
  const listen = { signal: listeners.signal };
  const master = panel.querySelector<HTMLInputElement>('#coast-volume')!;
  master.addEventListener('input', () => controller.setMaster(master.valueAsNumber / 100), listen);
  for (const { kind } of channels) {
    const slider = panel.querySelector<HTMLInputElement>(`#coast-sound-${kind}`)!;
    slider.addEventListener('input', () => controller.setLevel(kind, slider.valueAsNumber / 100), listen);
  }
  environment.addEventListener('click', () => controller.toggleEnvironment(), listen);
  music?.addEventListener('click', () => controller.toggleMusic(), listen);
  footsteps.addEventListener('click', () => controller.toggleFootsteps(), listen);
  retry.addEventListener('click', () => { void controller.resume().catch(() => undefined); }, listen);
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    controller.refreshStored();
    restoreSound();
  }, listen);
  sync();
  restoreSound();
  return {
    controller,
    get masterVolume() { return controller.read().master; },
    get environmentLabel() { return controller.read().environmentLabel; },
    get footstepsLabel() { return controller.read().footstepsLabel; },
    toggleEnvironment: controller.toggleEnvironment,
    toggleFootsteps: controller.toggleFootsteps,
    startForPreview: controller.startForPreview,
    sync() { controller.refreshRuntime(); sync(); },
    dispose() {
      listeners.abort(null);
      unsubscribe();
      stopRestoreRetry();
      controller.dispose();
    },
  };
}
