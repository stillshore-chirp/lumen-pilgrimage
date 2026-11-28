import type { UICatalogEntry, UICommand, UIOperationDescriptor, UIRoute } from './ExplorationCommands';

function copyRoute(route: UIRoute): UIRoute {
  switch (route.kind) {
    case 'home': return { kind: route.kind };
    case 'travel': return { kind: route.kind, ...(route.worldId === undefined ? {} : { worldId: route.worldId }) };
    case 'watch': case 'environment': case 'preferences': return { kind: route.kind, page: route.page } as UIRoute;
    case 'equipment': return { kind: route.kind, page: route.page, ...(route.roomId === undefined ? {} : { roomId: route.roomId }) };
    case 'device': return { kind: route.kind, sectionId: route.sectionId, entry: route.entry };
    case 'browser-preparation': return { kind: route.kind, task: route.task, resume: route.resume };
  }
}

/** Definitions and their real destinations, without evaluating domain state. */
export class ExplorationRegistry {
  private readonly commands = new Map<string, UICommand>();
  private readonly definitions = new Map<string, UIOperationDescriptor>();
  private readonly destinations = new Map<string, Map<string, UIRoute>>();

  define(command: UICommand, descriptor: UIOperationDescriptor, routes: readonly UIRoute[]): UICommand {
    if (command.id !== descriptor.id) throw new Error('UI operation identity mismatch');
    this.commands.set(command.id, command);
    this.describe(descriptor, routes);
    return command;
  }

  describe(descriptor: UIOperationDescriptor, routes: readonly UIRoute[] = []): void {
    this.definitions.set(descriptor.id, descriptor);
    const destinations = this.destinations.get(descriptor.id) ?? new Map<string, UIRoute>();
    for (const route of routes) {
      const copy = copyRoute(route);
      destinations.set(JSON.stringify(copy), copy);
    }
    this.destinations.set(descriptor.id, destinations);
  }

  get(id: string): UICommand | undefined { return this.commands.get(id); }
  registeredCommandIds(): readonly string[] { return [...this.commands.keys()]; }

  select(ids: readonly string[]): readonly UICommand[] {
    return ids.flatMap(id => {
      const command = this.commands.get(id);
      return command ? [command] : [];
    });
  }

  catalog(): readonly UICatalogEntry[] {
    // Do not spread commands, read(), semantic getters or UI-only sensitive readers.
    return [...this.definitions.values()].map(definition => ({
      id: definition.id,
      kind: definition.kind,
      surface: definition.surface,
      featureBindings: definition.featureBindings.map(binding => ({
        featureId: binding.featureId, ...(binding.option === undefined ? {} : { option: binding.option }),
      })),
      adapter: definition.adapter,
      source: definition.source,
      invokes: definition.invokes,
      ...(definition.sensitive ? { sensitive: true as const } : {}),
      ...(definition.options ? { options: definition.options.map(option => ({ value: option.value, label: option.label })) } : {}),
      ...(definition.browserPreparation ? { browserPreparation: definition.browserPreparation } : {}),
      ...(definition.sceneInteraction ? { sceneInteraction: {
        targetId: definition.sceneInteraction.targetId,
        trigger: definition.sceneInteraction.trigger,
        effect: definition.sceneInteraction.effect.kind === 'direct' ? { kind: 'direct' as const }
          : { kind: 'opens-section' as const, sectionId: definition.sceneInteraction.effect.sectionId },
        reach: { metric: definition.sceneInteraction.reach.metric, maxDistance: definition.sceneInteraction.reach.maxDistance,
          ...(definition.sceneInteraction.reach.roomIds ? { roomIds: [...definition.sceneInteraction.reach.roomIds] } : {}),
          conditions: [...definition.sceneInteraction.reach.conditions] },
        ...(definition.sceneInteraction.selection ? { selection: { scope: definition.sceneInteraction.selection.scope, policy: definition.sceneInteraction.selection.policy } } : {}),
      } } : {}),
      routes: [...(this.destinations.get(definition.id)?.values() ?? [])].map(copyRoute),
    }));
  }
}
