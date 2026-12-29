import type { ExplorationScene } from './ExplorationScene';

interface Destination {
  prepare(signal: AbortSignal): Promise<void>;
  publish(): void;
  dispose(): void;
}

interface Travel<Preparation> {
  build: AbortController;
  lifetime: AbortSignal;
  current(): boolean;
  yieldFrame(signal: AbortSignal): Promise<void>;
  load(signal: AbortSignal): Promise<ExplorationScene>;
  waitForScenery?(scene: ExplorationScene, signal: AbortSignal): Promise<void>;
  begin(scene: ExplorationScene, signal: AbortSignal): Preparation;
  settle(record: Preparation): Promise<void>;
  ready(record?: Preparation): boolean;
  release(record: Preparation): void;
  prepareAudio(scene: ExplorationScene, signal: AbortSignal): Promise<() => void> | undefined;
  create(scene: ExplorationScene): Destination;
  discard(scene: ExplorationScene): void;
  failed(): void;
  detach(): void;
}

// One request owns the scene until create succeeds. After that only the
// candidate may dispose it. Never publish a stale candidate or retire the
// displayed world while an asynchronous preparation is still outstanding.
export async function travel<Preparation>(request: Travel<Preparation>): Promise<void> {
  const { build, lifetime } = request;
  const { signal } = build;
  const abort = () => build.abort();
  lifetime.addEventListener('abort', abort, { once: true });
  if (lifetime.aborted) abort();
  let scene: ExplorationScene | undefined;
  let candidate: Destination | undefined;
  let preparation: Preparation | undefined;
  let finishAudio: (() => void) | undefined;
  let prepared = false;
  let failed = false;
  const current = () => request.current() && !signal.aborted;
  const checkPreparation = () => {
    if (!request.ready(preparation)) throw new Error('Destination preparation invalidated');
  };
  try {
    await request.yieldFrame(signal);
    if (!current()) return;
    scene = await request.load(signal);
    if (!current()) return;
    if (request.waitForScenery) {
      await request.waitForScenery(scene, signal);
      if (!current()) return;
      preparation = request.begin(scene, signal);
      await request.settle(preparation);
      if (!current()) return;
      checkPreparation();
    }
    const handoff = request.prepareAudio(scene, signal);
    if (handoff) finishAudio = await handoff;
    if (!current()) return;
    checkPreparation();
    candidate = request.create(scene);
    await candidate.prepare(signal);
    if (!current()) return;
    checkPreparation();
    prepared = true;
  } catch {
    failed = true;
    return;
  } finally {
    try {
      if (!prepared) {
        try { finishAudio?.(); }
        finally {
          if (candidate) candidate.dispose();
          else if (scene) request.discard(scene);
        }
        if (failed && request.current()) request.failed();
      }
    } finally {
      try { if (preparation !== undefined) request.release(preparation); }
      finally {
        lifetime.removeEventListener('abort', abort);
        request.detach();
      }
    }
  }
  // Publishing transfers ownership, including the active XR session. Do not
  // run candidate cleanup if the displayed world has already changed hands.
  try { candidate.publish(); }
  finally { finishAudio?.(); }
}
