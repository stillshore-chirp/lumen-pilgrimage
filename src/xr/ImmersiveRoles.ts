import type { XRMenuHand } from './ImmersivePreferences';

export const IMMERSIVE_INPUT = {
  deadzone: .18, stickAction: .65, stickNeutral: .35, neutralButton: .1,
  neutralFrames: 2, snapRadians: Math.PI / 6, fallbackDelayMs: 300, preferredRecoveryMs: 600,
  trigger: 0, squeeze: 1, thumbstick: 3, primaryFace: 4, secondaryFace: 5,
} as const;
const TOUCH_PROFILES = new Set([
  'meta-quest-touch-plus-v2', 'meta-quest-touch-plus', 'meta-quest-touch-pro',
  'oculus-touch-v3', 'oculus-touch-v2', 'oculus-touch',
]);
export function oppositeHand(hand: XRMenuHand): XRMenuHand { return hand === 'left' ? 'right' : 'left'; }
export function hasTouchLayout(source: XRInputSource): boolean {
  return source.gamepad?.mapping === 'xr-standard' && source.profiles.some(profile => TOUCH_PROFILES.has(profile));
}
export function faceLabel(hand: XRMenuHand, secondary = false): string {
  return hand === 'left' ? secondary ? 'Y' : 'X' : secondary ? 'B' : 'A';
}
export function menuButton(source: XRInputSource): number | undefined {
  if (source.gamepad?.mapping !== 'xr-standard') return;
  const index = hasTouchLayout(source) ? IMMERSIVE_INPUT.primaryFace : IMMERSIVE_INPUT.thumbstick;
  return source.gamepad.buttons[index] ? index : undefined;
}
/** Thumbrests, unknown face buttons and system buttons do not block rearm. */
export function neutralButtonIndices(source: XRInputSource): readonly number[] {
  if (source.gamepad?.mapping !== 'xr-standard') return [];
  return hasTouchLayout(source) ? [0, 1, 3, 4, 5] : [0, 1, 3];
}

export const IMMERSIVE_GUIDE_MEANINGS = [
  'menu-toggle', 'planar-move', 'snap-turn', 'jump', 'swim-ascent', 'swim-descent',
  'flight-toggle', 'flight-ascent', 'flight-descent', 'both-hand-grip', 'release-neutral',
  'temporary-pointer-fallback', 'saved-role-unchanged',
] as const;
export type ImmersiveGuideMeaning = typeof IMMERSIVE_GUIDE_MEANINGS[number];
export interface ImmersiveGuideCapabilities {
  readonly menuHand: XRMenuHand;
  readonly menuSource?: XRInputSource;
  readonly pointSource?: XRInputSource;
  readonly effectivePointHand?: XRMenuHand;
  readonly temporaryPointer: boolean;
  readonly inputMode: 'configured-controller' | 'single-controller-fallback' | 'hand' | 'gaze' | 'unavailable';
  readonly modelNotice?: string;
}

/** These IDs and role bindings are shared by sampling, guide and verification. */
export function describeImmersiveGuide(capabilities: ImmersiveGuideCapabilities): Readonly<Record<ImmersiveGuideMeaning, string>> {
  const menuHand = capabilities.menuHand, pointHand = oppositeHand(menuHand);
  const menuName = menuHand === 'left' ? '左' : '右', pointName = pointHand === 'left' ? '左' : '右';
  const menu = capabilities.menuSource, point = capabilities.pointSource;
  const menuTouch = menu && hasTouchLayout(menu), pointTouch = point && hasTouchLayout(point);
  const primary = pointTouch && point.gamepad?.buttons[4] ? faceLabel(pointHand) : undefined;
  const secondary = pointTouch && point.gamepad?.buttons[5] ? faceLabel(pointHand, true) : undefined;
  const flight = menuTouch && menu.gamepad?.buttons[5] ? faceLabel(menuHand, true) : undefined;
  const menuControl = menu && menuButton(menu) !== undefined
    ? menuTouch ? faceLabel(menuHand) : `${menuName}スティック押し込み` : undefined;
  const pointerName = capabilities.inputMode === 'gaze' ? '視線'
    : capabilities.effectivePointHand === 'left' ? '左手' : capabilities.effectivePointHand === 'right' ? '右手' : '対応する入力源';
  const menuDescription = menuControl ? `${menuControl}で操作メニューを開閉します。${pointerName}のポインターと決定操作で項目を選びます。`
    : '視界内の「操作メニュー」をポインターと決定操作で開きます。物理ボタンがなくても設定・閉じる・VR終了へ進めます。';
  return {
    'menu-toggle': menuDescription + (capabilities.modelNotice ? `\n${capabilities.modelNotice}` : ''),
    'planar-move': `${menuName}スティックがある場合は移動に使います。操作メニューを開いている間は移動を止めます。`,
    'snap-turn': `${pointName}スティックがある場合、左右で30度ずつ旋回します。メニュー中は上下に倒すと本文をスクロールし、中央へ戻すと止まります。項目はポインターと決定操作で選びます。`,
    'jump': primary ? `${primary}でジャンプします。` : 'ジャンプの物理ボタンは、対応するコントローラーで使えます。現在の入力源にないボタンは割り当てません。',
    'swim-ascent': primary ? `水中では${primary}を押して上昇します。` : '水中の上昇には、選択側の対応ボタンを使います。手・視線の決定操作を上昇ボタンへ置き換えません。',
    'swim-descent': secondary ? `水中では${secondary}で潜り、押し続けると下降します。` : '水中の下降には、選択側の対応ボタンを使います。現在の入力源にないボタンは割り当てません。',
    'flight-toggle': flight ? `${flight}で自由飛行を切り替えます。ワールドの利用条件に従います。` : '自由飛行は「移動と操作方法」から切り替えられます。物理ショートカットは対応するコントローラーで使えます。',
    'flight-ascent': primary ? `飛行中は${primary}を押している間、上昇します。` : '飛行中の上昇には、選択側の対応ボタンを使います。',
    'flight-descent': secondary ? `飛行中は${secondary}を押している間、下降します。` : '飛行中の下降には、選択側の対応ボタンを使います。',
    'both-hand-grip': '対応する左右のグリップで物を掴み、離すと置きます。メニュー中や操作の再開を待つ間は新しく掴みません。',
    'release-neutral': '役割変更・追跡復帰・メニューを閉じた後は、トリガーとグリップ、操作ボタンを離し、スティックを中央へ戻してから操作します。',
    'temporary-pointer-fallback': capabilities.temporaryPointer
      ? `${pointerName}で一時的に選択しています。正面の同じメニューから設定、戻る、閉じる、VR終了へ進めます。`
      : `${pointerName}で選択します。片側が使えない場合は、利用できる手または視線の決定操作から正面のメニューへ戻れます。`,
    'saved-role-unchanged': `保存した設定はメニュー・移動が${menuName}手、選択・旋回が${pointName}手です。一時代行中も移動やボタンの役割は変更しません。`,
  };
}
export function immersiveGuide(capabilities: ImmersiveGuideCapabilities): string {
  const meanings = describeImmersiveGuide(capabilities);
  return IMMERSIVE_GUIDE_MEANINGS.map(id => meanings[id]).join('\n\n');
}
