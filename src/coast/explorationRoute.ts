import type { CoastDestination } from './coastDestinations';
import { isWorldId, worldProfile, type ExplorationWorldId } from './worldProfiles';
import type { CoastTimeOfDay } from './world/coastAtmosphere';

export interface StartupRoute {
  readonly monitorSender: boolean;
  readonly worldId: ExplorationWorldId;
}

export interface InitialExplorationState {
  readonly placeId: string | null;
  readonly time: CoastTimeOfDay;
}

export type TravelDecision =
  | { readonly kind: 'invalid' }
  | {
    readonly kind: 'navigate';
    readonly url: URL;
    readonly destination: CoastDestination;
  }
  | {
    readonly kind: 'relocate';
    readonly url: URL;
    readonly destination: CoastDestination;
  };

export function parseStartupRoute(search: string): StartupRoute {
  const options = new URLSearchParams(search);
  const requestedWorld = options.get('world');
  const worldId = isWorldId(requestedWorld) ? requestedWorld : 'coast';
  return { monitorSender: options.get('monitor') === 'sender', worldId };
}

export function readInitialExplorationState(worldId: ExplorationWorldId, search: string): InitialExplorationState {
  const options = new URLSearchParams(search);
  return {
    placeId: options.get('place'),
    time: !options.has('time') ? worldProfile(worldId).time : options.get('time') === 'night' ? 'night' : 'day',
  };
}

export function decideTravel({ href, currentWorldId, targetWorldId, destination, time }: {
  readonly href: string;
  readonly currentWorldId: ExplorationWorldId;
  readonly targetWorldId: string;
  readonly destination: CoastDestination | undefined;
  readonly time: CoastTimeOfDay;
}): TravelDecision {
  if (!destination) return { kind: 'invalid' };
  const url = new URL(href);
  url.searchParams.set('world', targetWorldId);
  url.searchParams.set('place', destination.id);
  url.searchParams.set('time', time);
  if (targetWorldId === currentWorldId) return { kind: 'relocate', url, destination };
  return { kind: 'navigate', url, destination };
}

export function urlForTime(href: string, time: CoastTimeOfDay): URL {
  const url = new URL(href);
  url.searchParams.set('time', time);
  return url;
}
