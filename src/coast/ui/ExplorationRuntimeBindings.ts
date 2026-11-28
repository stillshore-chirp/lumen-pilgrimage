import type { UICatalogEntry, UIOperationDescriptor } from './ExplorationCommands';

const runtimeDefinitions = [
  { key: 'start', id: 'entry.exploration', kind: 'startup', surface: 'startup', source: 'src/coast/CoastApp.ts#startRuntime' },
  { key: 'look', id: 'exploration.look', kind: 'scene-input', surface: 'scene-input', source: 'src/coast/CoastApp.ts#lockView' },
  { key: 'grab', id: 'exploration.grab', kind: 'scene-input', surface: 'scene-input', source: 'src/coast/CoastApp.ts#desktopGrab' },
  { key: 'interact', id: 'exploration.interact', kind: 'scene-input', surface: 'scene-input', source: 'src/coast/CoastApp.ts#invokeInteraction' },
  { key: 'history', id: 'travel.history', kind: 'navigation', surface: 'history', source: 'src/coast/CoastApp.ts#onPopState' },
  { key: 'viewport', id: 'display.viewport', kind: 'layout', surface: 'layout', source: 'src/coast/CoastApp.ts#resizeViewport' },
] as const satisfies readonly { readonly key: string; readonly id: string; readonly kind: UIOperationDescriptor['kind'];
  readonly surface: UIOperationDescriptor['surface']; readonly source: string }[];

/** Native scene/lifecycle bindings share their identity with catalog metadata.
 * They are not dialog commands and their callbacks are never read by a catalog. */
export function createExplorationRuntimeBindings<Previous, Viewer>(ports: {
  start(previous?: Previous): Promise<void>;
  look(): void;
  grab(): boolean;
  interact(viewer?: Viewer): boolean;
  history(): void;
  viewport(): void;
}) {
  const bindings = runtimeDefinitions.map(definition => ({ definition, run: ports[definition.key] }));
  return {
    ...Object.fromEntries(bindings.map(({ definition, run }) => [definition.key, run])) as typeof ports,
    operations: describeExplorationRuntimeOperations(),
  };
}

export function describeExplorationRuntimeOperations(): readonly UICatalogEntry[] {
  return runtimeDefinitions.map(({ id, kind, surface, source }) => ({ id, kind, surface, source,
    featureBindings: [{ featureId: id }], adapter: 'CoastApp', invokes: true, routes: [] }));
}
