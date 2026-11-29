export type ControllerAssetHand = 'left' | 'right';
export interface ControllerVisualResponse {
  readonly component: string;
  readonly response: string;
  readonly gamepadIndices: Readonly<{ button?: number; xAxis?: number; yAxis?: number; zAxis?: number }>;
  readonly componentProperty: 'button' | 'xAxis' | 'yAxis' | 'state';
  readonly states: readonly ('default' | 'touched' | 'pressed')[];
  readonly valueNodeProperty: 'transform' | 'visibility';
  readonly valueNodeName: string;
  readonly minNodeName?: string;
  readonly maxNodeName?: string;
}
export interface ControllerLayoutAsset {
  readonly assetPath: string;
  readonly rawBytes: number;
  readonly sha256: string;
  readonly attachObject: 'GLTF.scene';
  readonly authoredTransform: 'preserve';
  readonly advisoryRootNamesRead: false;
  readonly animationPlan: readonly ControllerVisualResponse[];
}
export interface ControllerProfileAsset {
  readonly profileId: string;
  readonly representation: 'device-model' | 'generic-proxy';
  readonly profilePath: string;
  readonly layouts: Readonly<Record<ControllerAssetHand, ControllerLayoutAsset>>;
}
export interface ControllerAssetManifest {
  readonly schemaVersion: 1;
  readonly defaultUnknownProfile: string;
  readonly profiles: readonly ControllerProfileAsset[];
  readonly verifiedReportedFallbacks: readonly { readonly reportedProfileId: string; readonly fallbackProfileIds: readonly string[] }[];
}
export const CONTROLLER_ASSET_MANIFEST_URL = '/xr-controllers/manifest.json';
const fail = (): never => { throw new Error('Invalid controller asset descriptor'); };
function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : fail();
}
function string(value: unknown): string { return typeof value === 'string' && value.length > 0 && value.length <= 256 ? value : fail(); }
function list(value: unknown, maximum: number): readonly unknown[] { return Array.isArray(value) && value.length <= maximum ? value : fail(); }
function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  return typeof value === 'string' && choices.includes(value as T) ? value as T : fail();
}
function index(value: unknown, max: number): number | undefined {
  return value === undefined ? undefined : typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : fail();
}
function path(value: unknown, suffix: '.json' | '.glb'): string {
  const result = string(value);
  return /^[a-z0-9_./-]+$/i.test(result) && !result.startsWith('/') && result.endsWith(suffix)
    && result.split('/').every(part => part !== '..' && part !== '.' && part !== '') ? result : fail();
}
function response(value: unknown): ControllerVisualResponse {
  const item = record(value), indices = record(item.gamepadIndices);
  const valueNodeProperty = oneOf(item.valueNodeProperty, ['transform', 'visibility']);
  return { component: string(item.component), response: string(item.response),
    gamepadIndices: { button: index(indices.button, 16), xAxis: index(indices.xAxis, 3), yAxis: index(indices.yAxis, 3), zAxis: index(indices.zAxis, 3) },
    componentProperty: oneOf(item.componentProperty, ['button', 'xAxis', 'yAxis', 'state']),
    states: list(item.states, 3).map(state => oneOf(state, ['default', 'touched', 'pressed'])),
    valueNodeProperty, valueNodeName: string(item.valueNodeName),
    minNodeName: valueNodeProperty === 'transform' ? string(item.minNodeName) : undefined,
    maxNodeName: valueNodeProperty === 'transform' ? string(item.maxNodeName) : undefined };
}
function layout(value: unknown): ControllerLayoutAsset {
  const item = record(value);
  if (item.attachObject !== 'GLTF.scene' || item.authoredTransform !== 'preserve' || item.advisoryRootNamesRead !== false
    || typeof item.rawBytes !== 'number' || !Number.isInteger(item.rawBytes) || item.rawBytes <= 0 || item.rawBytes > 16 * 1024 * 1024
    || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) fail();
  return { assetPath: path(item.assetPath, '.glb'), rawBytes: item.rawBytes as number, sha256: item.sha256 as string,
    attachObject: 'GLTF.scene', authoredTransform: 'preserve', advisoryRootNamesRead: false,
    animationPlan: list(item.animationPlan, 64).map(response) };
}

/** Validates consumed wire fields; unconsumed upstream advisory names never select nodes. */
export function validateControllerAssetManifest(value: unknown): ControllerAssetManifest {
  const item = record(value);
  if (item.schemaVersion !== 1 || item.modelAssetBytes !== 'unchanged' || item.unsupportedHandednessPolicy !== 'none-no-model'
    || JSON.stringify(item.supportedHandedness) !== '["left","right"]') fail();
  const profiles = list(item.profiles, 32).map(value => {
    const profile = record(value), layouts = record(profile.layouts);
    return { profileId: string(profile.profileId), profilePath: path(profile.profilePath, '.json'),
      representation: oneOf(profile.representation, ['device-model', 'generic-proxy']),
      layouts: { left: layout(layouts.left), right: layout(layouts.right) } };
  });
  if (!profiles.length || new Set(profiles.map(profile => profile.profileId)).size !== profiles.length) fail();
  const defaultUnknownProfile = string(item.defaultUnknownProfile);
  if (!profiles.some(profile => profile.profileId === defaultUnknownProfile && profile.representation === 'generic-proxy')) fail();
  return { schemaVersion: 1, profiles, defaultUnknownProfile,
    verifiedReportedFallbacks: list(item.verifiedReportedFallbacks, 32).map(value => {
      const fallback = record(value);
      return { reportedProfileId: string(fallback.reportedProfileId), fallbackProfileIds: list(fallback.fallbackProfileIds, 32).map(string) };
    }) };
}

/** Visual selection never grants buttons, axes, handedness, or scene action capabilities. */
export function resolveControllerAsset(manifest: ControllerAssetManifest, source: Pick<XRInputSource, 'hand' | 'handedness' | 'targetRayMode' | 'profiles'>): ControllerProfileAsset | undefined {
  if (source.hand || source.targetRayMode !== 'tracked-pointer' || (source.handedness !== 'left' && source.handedness !== 'right')) return;
  for (const reported of source.profiles) {
    const direct = manifest.profiles.find(profile => profile.profileId === reported);
    if (direct) return direct;
    const chain = manifest.verifiedReportedFallbacks.find(fallback => fallback.reportedProfileId === reported);
    for (const id of chain?.fallbackProfileIds ?? []) {
      const fallback = manifest.profiles.find(profile => profile.profileId === id);
      if (fallback) return fallback;
    }
  }
  return manifest.profiles.find(profile => profile.profileId === manifest.defaultUnknownProfile);
}

/** Profile JSON assetPath is profile-relative; the manifest path is manifest-relative. */
export function validateControllerProfile(value: unknown, descriptor: ControllerProfileAsset): void {
  const profile = record(value), layouts = record(profile.layouts);
  if (profile.profileId !== descriptor.profileId) fail();
  for (const side of ['left', 'right'] as const) {
    const local = path(record(layouts[side]).assetPath, '.glb');
    const resolved = descriptor.profilePath.slice(0, descriptor.profilePath.lastIndexOf('/') + 1) + local;
    if (resolved !== descriptor.layouts[side].assetPath) fail();
  }
}
