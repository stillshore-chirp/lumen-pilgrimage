import type { UIOperationDescriptor, UIAvailability } from './ui/ExplorationCommands';
import type { ResidenceControlLocation } from './world/residence/residencePlan';

export type ResidenceControlCategory = 'lighting' | 'curtains' | 'appliances';
type Identity = { readonly id: string; readonly label: string; readonly location?: ResidenceControlLocation };
type Availability = {
  availability?(): UIAvailability;
  /** Compatibility projection for the retiring panel; derive from availability(). */
  disabled?(): boolean;
};
export type ResidenceControl = Identity & (
  | ({ readonly kind: 'toggle'; get(): boolean; set(value: boolean): void } & Availability)
  | ({ readonly kind: 'button'; invoke(): void } & Availability)
  | ({ readonly kind: 'select'; readonly options: readonly { readonly value: string; readonly label: string }[];
      get(): string; set(value: string): void } & Availability)
  | { readonly kind: 'color'; get(): string; set(value: string): void }
  | { readonly kind: 'output'; read(): string; readonly invoke?: never }
);
export interface ResidenceControlSection {
  readonly id: string;
  readonly title: string;
  readonly category: ResidenceControlCategory;
  readonly location: ResidenceControlLocation;
  readonly controls: readonly ResidenceControl[];
}

export function residenceControlAvailability(control: ResidenceControl): UIAvailability {
  return 'availability' in control && control.availability ? control.availability() : { enabled: true };
}

export function describeResidenceSections(sections: readonly ResidenceControlSection[]) {
  return sections.map(section => ({
    id: section.id, title: section.title, category: section.category, roomId: section.location.roomId,
    controlIds: section.controls.map(control => control.id),
  }));
}

/** Enumerates definitions only: never call state, availability or private readers. */
export function describeResidenceControls(sections: readonly ResidenceControlSection[]): readonly UIOperationDescriptor[] {
  return sections.flatMap(section => section.controls.map(control => {
    const id = `residence.control.${section.id}.${control.id}`;
    return {
      id,
      kind: control.kind === 'button' ? 'action' : control.kind === 'select' ? 'choice' : control.kind,
      surface: control.kind === 'output' ? 'readout' : 'command',
      invokes: control.kind !== 'output',
      featureBindings: [{ featureId: id }],
      adapter: 'ResidenceControl',
      source: 'src/coast/ResidenceControlTypes.ts#describeResidenceControls',
      ...(control.kind === 'select' ? { options: control.options.map(({ value, label }) => ({ value, label })) } : {}),
    } satisfies UIOperationDescriptor;
  }));
}
