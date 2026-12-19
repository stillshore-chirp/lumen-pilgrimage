export interface Variant {
  v: string;
  f: string;
  attributes: string[];
  points: boolean;
}
export interface CompiledVariant {
  v: string;
  f: string;
  init: Map<string, number>;
  attrs: Map<string, number>;
  samplers: Map<string, number>;
  slots: number;
}
