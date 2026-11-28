import type { UIRoute } from './ExplorationCommands';

// Hosts are replaced during an in-document world transition. Their input
// identities must remain distinct even when the next view has the same id.
let worldSequence = 0;

export interface UIRouteFrame {
  readonly route: UIRoute;
  readonly focusId?: string;
  readonly scrollTop: number;
  readonly equipmentScrollTop?: number;
}

/** Navigation state only. Media, audio, equipment and input state live in their owners. */
export class ExplorationRouteStack {
  private frames: UIRouteFrame[] = [];
  private viewRevision = 0;
  private boundWorldRevision = ++worldSequence;

  get current(): UIRouteFrame | undefined { return this.frames.at(-1); }
  get revision(): number { return this.viewRevision; }
  get worldRevision(): number { return this.boundWorldRevision; }
  get canGoBack(): boolean { return this.frames.length > 1; }

  open(route: UIRoute): void {
    this.frames = [{ route, scrollTop: 0 }];
    ++this.viewRevision;
  }

  push(route: UIRoute, focusId?: string, scrollTop = 0, equipmentScrollTop?: number): void {
    const current = this.current;
    if (current) this.frames[this.frames.length - 1] = { ...current, focusId, scrollTop, equipmentScrollTop };
    this.frames.push({ route, scrollTop: 0 });
    ++this.viewRevision;
  }

  replace(route: UIRoute): void {
    if (!this.current) this.open(route);
    else {
      this.frames[this.frames.length - 1] = { route, scrollTop: 0 };
      ++this.viewRevision;
    }
  }

  back(): UIRouteFrame | undefined {
    if (!this.canGoBack) return undefined;
    this.frames.pop();
    ++this.viewRevision;
    return this.current;
  }

  close(): void {
    if (!this.frames.length) return;
    this.frames = [];
    ++this.viewRevision;
  }

  bindWorld(): void {
    this.boundWorldRevision = ++worldSequence;
    ++this.viewRevision;
  }

  invalidateView(): void { ++this.viewRevision; }
}
