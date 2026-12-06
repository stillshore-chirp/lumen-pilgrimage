interface PresentationSource {
  readonly isPresenting: boolean;
  getSession(): XRSession | null;
}

interface PresentationEnvironment {
  requestWindowFrame(callback: FrameRequestCallback): number;
  cancelWindowFrame(handle: number): void;
  readonly document: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>;
}

/** Yield two presentation callbacks without owning or replacing the render loop.
 * Hidden desktop documents have no paint opportunity, so they do not wait for RAF.
 * Abort settles the yield; consumers must retain their lifetime/request guards. */
export function yieldPresentationFrames(
  xr: PresentationSource, signal: AbortSignal, suppliedEnvironment?: PresentationEnvironment,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  const environment = suppliedEnvironment ?? {
    requestWindowFrame: (callback: FrameRequestCallback) => requestAnimationFrame(callback),
    cancelWindowFrame: (handle: number) => cancelAnimationFrame(handle),
    document,
  };
  return new Promise<void>((resolve, reject) => {
    let session = xr.isPresenting ? xr.getSession() : null;
    let remaining = 2, settled = false, generation = 0;
    let pending: { cancel(handle: number): void; handle?: number } | undefined;
    const cancelPending = () => {
      ++generation;
      const previous = pending; pending = undefined;
      if (previous?.handle !== undefined) {
        try { previous.cancel(previous.handle); } catch { /* The source may already have ended. */ }
      }
    };
    const detachSession = () => {
      session?.removeEventListener('end', onEnd);
      session = null;
    };
    const cleanup = () => {
      cancelPending(); detachSession();
      signal.removeEventListener('abort', onAbort);
      environment.document.removeEventListener('visibilitychange', onVisibility);
    };
    const finish = () => {
      if (settled) return;
      settled = true; cleanup(); resolve();
    };
    const fail = (error: unknown) => {
      if (settled) return;
      settled = true; cleanup(); reject(error);
    };
    const useWindow = () => {
      cancelPending(); detachSession();
      schedule();
    };
    function onEnd(): void { if (!settled) useWindow(); }
    function onAbort(): void { finish(); }
    function onVisibility(): void {
      if (!session && environment.document.visibilityState === 'hidden') finish();
    }
    function schedule(): void {
      if (settled) return;
      if (signal.aborted || !session && environment.document.visibilityState === 'hidden') { finish(); return; }
      const source = session, token = ++generation;
      const slot = { cancel: (handle: number) => source ? source.cancelAnimationFrame(handle) : environment.cancelWindowFrame(handle),
        handle: undefined as number | undefined };
      pending = slot;
      const onFrame = () => {
        if (settled || token !== generation) return;
        pending = undefined;
        if (--remaining === 0) finish(); else schedule();
      };
      let handle: number;
      try { handle = source ? source.requestAnimationFrame(onFrame) : environment.requestWindowFrame(onFrame); }
      catch (error) {
        if (settled || pending !== slot) return;
        pending = undefined;
        if (source) useWindow(); else fail(error);
        return;
      }
      slot.handle = handle;
      // end/abort can happen during registration. Do not overwrite their fallback.
      if (settled || pending !== slot) {
        try { slot.cancel(handle); } catch { /* An ended source may reject cancellation. */ }
      } else if (source && handle === 0) {
        // WebXR returns zero for an ended session; no callback will arrive.
        useWindow();
      }
    }
    signal.addEventListener('abort', onAbort);
    environment.document.addEventListener('visibilitychange', onVisibility);
    session?.addEventListener('end', onEnd);
    if (!pending && !settled) schedule();
  });
}
