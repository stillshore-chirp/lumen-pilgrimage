/** Ordered construction checkpoints; synchronous and cooperative callers share the same work. */
export type BuildSteps<T> = Generator<void, T, void>;

export function drainBuild<T>(steps: BuildSteps<T>): T {
  let completed = false;
  try {
    while (true) {
      const step = steps.next();
      if (step.done) { completed = true; return step.value; }
    }
  } finally {
    if (!completed) steps.return(undefined as T);
  }
}

interface BuildOptions {
  readonly signal?: AbortSignal;
  readonly yieldTask?: () => Promise<void>;
  /** Soft CPU budget between generator checkpoints, not a frame-time guarantee. */
  readonly budgetMs?: number;
}

type SchedulingHost = typeof globalThis & { scheduler?: { yield(): Promise<void> } };

function yieldToBrowser(): Promise<void> {
  const scheduler = (globalThis as SchedulingHost).scheduler;
  return scheduler?.yield ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0));
}

async function waitForTurn(yieldTask: () => Promise<void>, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  if (!signal) return yieldTask();
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try { await Promise.race([yieldTask(), aborted]); }
  finally { signal.removeEventListener('abort', onAbort); }
  signal.throwIfAborted();
}

/** Return to browser tasks between bounded pieces; no Window/XR RAF or extra render loop. */
export async function runCooperativeBuild<T>(steps: BuildSteps<T>, options: BuildOptions = {}): Promise<T> {
  const { signal, yieldTask = yieldToBrowser } = options;
  const budget = Number.isFinite(options.budgetMs) && options.budgetMs! > 0 ? options.budgetMs! : 2;
  let started = performance.now(), completed = false;
  try {
    while (true) {
      signal?.throwIfAborted();
      const step = steps.next();
      if (step.done) { completed = true; return step.value; }
      if (performance.now() - started >= budget) {
        await waitForTurn(yieldTask, signal);
        started = performance.now();
      }
    }
  } finally {
    if (!completed) steps.return(undefined as T);
  }
}
