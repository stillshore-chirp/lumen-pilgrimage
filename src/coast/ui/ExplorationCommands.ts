export type UIValue = string | number | boolean;
// recoveryCommandId identifies a control to open, never an implicit value or action.
export type UIAvailability =
  | { readonly enabled: true }
  | { readonly enabled: false; readonly reason: { readonly code: string; readonly message: string; readonly recoveryCommandId?: string } };
export interface UIInvocation {
  readonly source: 'dom' | 'xr';
  readonly gesture: 'trusted-dom' | 'xr-select' | 'none';
  readonly at: number;
  readonly viewId: string;
  readonly viewRevision: number;
  readonly worldRevision: number;
  readonly commandId: string;
}
// Invocation is observation, not delegated permission or proof of browser activation.
export type UIRoute =
  | { readonly kind: 'home' }
  | { readonly kind: 'travel'; readonly worldId?: string }
  | { readonly kind: 'watch'; readonly page: 'source' | 'session' | 'display' | 'sound' | 'placement' | 'screening' }
  | { readonly kind: 'environment'; readonly page: 'overview' | 'sound' | 'lighting' | 'sky' | 'objects' }
  | { readonly kind: 'equipment'; readonly page: 'rooms' | 'devices'; readonly roomId?: string }
  | { readonly kind: 'device'; readonly sectionId: string; readonly entry: 'local' | 'remote' }
  | { readonly kind: 'preferences'; readonly page: 'display' | 'controls' | 'xr' }
  | { readonly kind: 'browser-preparation'; readonly task: 'capture' | 'screening-files' | 'connection-code'; readonly resume: 'watch' };
export type UIControlSemantics =
  | { readonly kind: 'action' }
  | { readonly kind: 'toggle'; readonly stateText?: 'on-off' | 'none' }
  | { readonly kind: 'choice'; readonly options: readonly { readonly value: string; readonly label: string; readonly availability?: UIAvailability }[] }
  | { readonly kind: 'range'; readonly min: number; readonly max: number; readonly step: number; readonly unit: string }
  | { readonly kind: 'color' }
  | { readonly kind: 'text'; readonly sensitive: boolean; readonly readOnly?: boolean; readonly submitLabel?: string; readonly inputMode?: 'text' | 'numeric'; readonly autocomplete?: 'off' }
  | { readonly kind: 'output' };
export interface UICommandState<T extends UIValue = UIValue> {
  readonly label: string;
  readonly value?: T;
  readonly status?: string;
  readonly availability: UIAvailability;
  readonly busy?: boolean;
}
interface UICommandIdentity {
  readonly id: string;
  readonly activation: 'none' | 'transient-user';
}
export type UICommand =
  | (UICommandIdentity & {
      readonly semantics: Exclude<UIControlSemantics, { readonly kind: 'output' | 'text' }>;
      read(): UICommandState;
      invoke(value: UIValue | undefined, invocation: UIInvocation): void | Promise<void>;
    })
  | (UICommandIdentity & {
      readonly semantics: { readonly kind: 'output' };
      read(): UICommandState;
      readonly invoke?: never;
    })
  | (UICommandIdentity & {
      readonly semantics: { readonly kind: 'text'; readonly sensitive: false; readonly readOnly?: boolean; readonly submitLabel?: string; readonly inputMode?: 'text' | 'numeric'; readonly autocomplete?: 'off' };
      read(): UICommandState<string>;
      invoke?(value: string, invocation: UIInvocation): void | Promise<void>;
    })
  | (UICommandIdentity & {
      readonly semantics: { readonly kind: 'text'; readonly sensitive: true; readonly readOnly?: boolean; readonly submitLabel?: string; readonly inputMode?: 'text' | 'numeric'; readonly autocomplete: 'off' };
      // Public UI state, XR snapshots, diagnostics/catalogs must never contain a code/token.
      read(): UICommandState<never>;
      // Private UI sink only, e.g. pairing code / confirmation number text field.
      // Do not call from diagnostics, catalog generation, model/context or persisted state.
      readSensitiveForUI?(): string;
      clearSensitive?(): void;
      invoke?(value: string, invocation: UIInvocation): void | Promise<void>;
    });
export interface UIViewModel {
  readonly id: string;
  readonly revision: number;
  readonly worldRevision: number;
  readonly title: string;
  readonly breadcrumb: readonly string[];
  readonly controls: readonly UICommand[];
  readonly status: readonly string[];
  /** Host projects route-stack and custom Back availability without an action. */
  readonly canGoBack?: boolean;
  readonly back?: () => void;
  readonly close: () => void;
}
// Executor records id/outcome/timing only. It never logs invocation values.
// Re-read availability immediately before invoking, and call activation-sensitive
// invoke synchronously inside the actual trusted handler, before any await/defer.

export type UIDispatchResult =
  | { readonly kind: 'invoked'; readonly completion?: Promise<void> }
  | { readonly kind: 'blocked'; readonly reason: { readonly code: string; readonly message: string; readonly recoveryCommandId?: string } };
export interface UIHostPort {
  readonly currentView: Pick<UIViewModel, 'id' | 'revision' | 'worldRevision'> | undefined;
  invoke(commandId: string, value: UIValue | undefined, invocation: UIInvocation): UIDispatchResult;
  /** Open the current reason's remedy for a new explicit action; never invoke it. */
  recover?(sourceCommandId: string, invocation: UIInvocation): UIRecoveryResult;
}

export type UIRecoveryResult =
  | { readonly kind: 'opened'; readonly commandId: string }
  | { readonly kind: 'blocked'; readonly reason: { readonly code: string; readonly message: string; readonly recoveryCommandId?: string } };

export interface UIFeatureBinding {
  readonly featureId: string;
  /** Static option or composed-part identity, never input or a media/session value. */
  readonly option?: string;
}

export interface UISceneInteraction {
  readonly targetId: string;
  readonly trigger: 'interact' | 'grab';
  readonly effect: { readonly kind: 'direct' } | { readonly kind: 'opens-section'; readonly sectionId: string };
  readonly reach: {
    readonly metric: 'horizontal-point' | 'horizontal-opening' | 'ray-distance';
    readonly maxDistance: number;
    readonly roomIds?: readonly string[];
    readonly conditions: readonly ('inside-room' | 'front-of-mount' | 'not-behind-view' | 'north-of-sliding-leaf' | 'not-opening-while-occupied')[];
  };
  readonly selection?: {
    readonly scope: 'source-group' | 'residence-world';
    readonly policy: 'nearest' | 'first-match' | 'residence-priority';
  };
}

/** Metadata from the same definitions that register actual operations. */
export interface UIOperationDescriptor {
  readonly id: string;
  readonly kind: UIControlSemantics['kind'] | 'scene-input' | 'layout' | 'navigation' | 'startup';
  readonly surface: 'command' | 'scene-input' | 'readout' | 'sensitive-readout' | 'sender' | 'layout' | 'startup' | 'history';
  readonly featureBindings: readonly UIFeatureBinding[];
  readonly adapter: string;
  /** Current repository-relative module and symbol; no historical line numbers. */
  readonly source: string;
  readonly invokes: boolean;
  readonly sensitive?: true;
  readonly options?: readonly { readonly value: string; readonly label: string }[];
  readonly browserPreparation?: 'capture' | 'screening-files' | 'connection-code';
  readonly sceneInteraction?: UISceneInteraction;
}

export interface UICatalogEntry extends UIOperationDescriptor {
  readonly routes: readonly UIRoute[];
}
// A world bind increments worldRevision; a structural view transition increments
// view revision. A captured press carries both. Re-read current command and its
// availability immediately before invoking; never invoke an old closure.
