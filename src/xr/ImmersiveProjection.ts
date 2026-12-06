import type {
  UIAvailability, UICommand, UIHostPort, UIInvocation, UIValue, UIViewModel,
} from '../coast/ui/ExplorationCommands';

export interface ImmersiveUIHost extends UIHostPort {
  readView(): UIViewModel | undefined;
  openHome(): void;
  back(): void;
  close(): void;
  prepareBrowser?(task: 'capture' | 'screening-files' | 'connection-code'): void;
  textInputForCommand?(id: string): HTMLInputElement | undefined;
}

export interface ImmersiveRect { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
export type ImmersiveAction =
  | { readonly kind: 'command'; readonly commandId: string; readonly value?: UIValue }
  | { readonly kind: 'edit'; readonly commandId: string }
  | { readonly kind: 'range'; readonly commandId: string; readonly delta?: number; readonly channel?: 0 | 1 | 2 }
  | { readonly kind: 'text' | 'text-submit'; readonly commandId: string }
  | { readonly kind: 'detail'; readonly commandId: string }
  | { readonly kind: 'recovery'; readonly commandId: string }
  | { readonly kind: 'back' | 'close' | 'exit' | 'scroll-track' | 'scroll-thumb' };
export interface ImmersiveTarget {
  readonly id: string;
  readonly label: string;
  readonly detail?: string;
  readonly rect: ImmersiveRect;
  readonly paintRect?: ImmersiveRect;
  readonly availability: UIAvailability;
  readonly selected?: boolean;
  readonly busy?: boolean;
  readonly action: ImmersiveAction;
}
export interface ImmersiveRow {
  readonly id: string;
  readonly label: string;
  readonly detail: string;
  readonly output: boolean;
  readonly sensitive: boolean;
  readonly rangeFraction?: number;
  readonly affordance?: 'navigation' | 'toggle' | 'edit' | 'action';
  readonly rect: ImmersiveRect;
}
export interface ImmersiveProjection {
  readonly viewId: string;
  readonly viewRevision: number;
  readonly worldRevision: number;
  readonly title: string;
  readonly breadcrumb: readonly string[];
  readonly rows: readonly ImmersiveRow[];
  readonly targets: readonly ImmersiveTarget[];
  readonly status: string;
  readonly viewport: ImmersiveRect;
  readonly scrollOffset: number;
  readonly contentHeight: number;
  readonly maxScroll: number;
  readonly scrollbar?: { readonly track: ImmersiveRect; readonly thumb: ImmersiveRect };
}
export const IMMERSIVE_LAYOUT = {
  width: 1280, height: 960, worldWidth: 1.5, distance: 1.5,
  bodyTop: 168, bodyHeight: 576, rowHeight: 136, rowGap: 8, rowWidth: 1136,
} as const;
const AVAILABLE: UIAvailability = { enabled: true };
const rect = (y: number, x = 32, width: number = IMMERSIVE_LAYOUT.rowWidth, height: number = IMMERSIVE_LAYOUT.rowHeight): ImmersiveRect => ({ x, y, width, height });
const rowY = (index: number) => IMMERSIVE_LAYOUT.bodyTop + index * (IMMERSIVE_LAYOUT.rowHeight + IMMERSIVE_LAYOUT.rowGap);
export const immersiveContentHeight = (count: number): number => Math.max(0, count * (IMMERSIVE_LAYOUT.rowHeight + IMMERSIVE_LAYOUT.rowGap) - IMMERSIVE_LAYOUT.rowGap);
export function clipImmersiveRect(value: ImmersiveRect, viewport: ImmersiveRect): ImmersiveRect | undefined {
  const x = Math.max(value.x, viewport.x), y = Math.max(value.y, viewport.y);
  const width = Math.min(value.x + value.width, viewport.x + viewport.width) - x;
  const height = Math.min(value.y + value.height, viewport.y + viewport.height) - y;
  return width > 0 && height > 0 ? { x, y, width, height } : undefined;
}
export function commandValueText(command: UICommand, value: UIValue | undefined): string {
  if (command.semantics.kind === 'text' && command.semantics.sensitive) return '';
  if (command.semantics.kind === 'toggle') return command.semantics.stateText === 'none' ? '' : value ? 'オン' : 'オフ';
  if (command.semantics.kind === 'choice') return command.semantics.options.find(option => option.value === value)?.label ?? '';
  if (command.semantics.kind === 'range') return `${value ?? ''}${command.semantics.unit}`;
  return value === undefined ? '' : String(value);
}
export function clampRange(value: number, min: number, max: number, step: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(step) || step <= 0) return min;
  return Number(Math.max(min, Math.min(max, min + Math.round((value - min) / step) * step)).toFixed(8));
}
export function colorChannels(value: UIValue | undefined): readonly [number, number, number] {
  const hex = typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.slice(1) : 'ffffff';
  return [0, 2, 4].map(start => parseInt(hex.slice(start, start + 2), 16)) as [number, number, number];
}
export function channelColor(value: UIValue | undefined, channel: 0 | 1 | 2, next: number): string {
  const channels = [...colorChannels(value)];
  channels[channel] = Math.round(Math.max(0, Math.min(255, next)));
  return `#${channels.map(component => component.toString(16).padStart(2, '0')).join('')}`;
}

/** Derived display data only. Sensitive readers are deliberately never called here. */
export function projectImmersiveView(view: UIViewModel, requestedOffset: number, editorId?: string, detailId?: string,
  measuredDetailRows?: readonly string[]): ImmersiveProjection {
  const editor = view.controls.find(command => command.id === editorId);
  const detail = view.controls.find(command => command.id === detailId);
  const editorState = editor?.read();
  const detailState = detail?.read();
  const items: { row: Omit<ImmersiveRow, 'rect'>; actions: Omit<ImmersiveTarget, 'rect'>[] }[] = [];
  if (detail && detailState) {
    const message = [detailState.label, commandValueText(detail, detailState.value), detailState.status,
      !detailState.availability.enabled ? detailState.availability.reason.message : ''].filter(Boolean).join('\n');
    // Long details share the continuous content viewport, never a page switch.
    const paragraphs = measuredDetailRows ?? message.match(/[^\n]{1,48}|\n/g)?.filter(text => text !== '\n') ?? [];
    for (const [index, text] of paragraphs.entries()) items.push({ row: { id: `detail-${index}`, label: text, detail: '', output: true, sensitive: false }, actions: [] });
    if (!detailState.availability.enabled && detailState.availability.reason.recoveryCommandId) {
      const id = detailState.availability.reason.recoveryCommandId;
      items.push({ row: { id: `recovery-${id}`, label: '利用できる方法を開く', detail: '', output: false, sensitive: false },
        actions: [{ id: `recovery-${id}`, label: '利用できる方法を開く', availability: AVAILABLE,
          action: { kind: 'recovery', commandId: detail.id } }] });
    }
  } else if (editor && editorState && editor.semantics.kind === 'choice') {
    for (const option of editor.semantics.options) {
      const availability = editorState.availability.enabled ? option.availability ?? AVAILABLE : editorState.availability;
      items.push({ row: { id: `${editor.id}:${option.value}`, label: option.label, detail: editorState.value === option.value ? '選択中' : '', output: false, sensitive: false },
        actions: [{ id: `${editor.id}:${option.value}`, label: option.label, availability, selected: editorState.value === option.value,
          action: { kind: 'command', commandId: editor.id, value: option.value } }] });
    }
  } else if (editor && editorState && (editor.semantics.kind === 'range' || editor.semantics.kind === 'color')) {
    const channels = editor.semantics.kind === 'color' ? colorChannels(editorState.value) : undefined;
    for (let index = 0; index < (channels ? 3 : 1); index++) {
      const channel = channels ? index as 0 | 1 | 2 : undefined;
      const value = channels ? channels[index] : Number(editorState.value ?? 0);
      const label = channels ? ['赤', '緑', '青'][index] : editorState.label;
      const min = editor.semantics.kind === 'range' ? editor.semantics.min : 0;
      const max = editor.semantics.kind === 'range' ? editor.semantics.max : 255;
      const step = editor.semantics.kind === 'range' ? editor.semantics.step : 1;
      const unit = editor.semantics.kind === 'range' ? editor.semantics.unit : '';
      items.push({ row: { id: `${editor.id}:range:${index}`, label: `${label}  ${value}${unit}`, detail: `${min}〜${max}${unit}  ／  1段階 ${step}${unit}`, output: false, sensitive: false, rangeFraction: max > min ? (value - min) / (max - min) : 0 },
        actions: [
          { id: `${editor.id}:decrease:${index}`, label: '−', availability: editorState.availability, action: { kind: 'range', commandId: editor.id, delta: -step, channel } },
          { id: `${editor.id}:range:${index}`, label: `${label}を調整`, availability: editorState.availability, action: { kind: 'range', commandId: editor.id, channel } },
          { id: `${editor.id}:increase:${index}`, label: '＋', availability: editorState.availability, action: { kind: 'range', commandId: editor.id, delta: step, channel } },
        ] });
    }
  } else {
    const visibleOffset = Math.max(0, Math.min(Math.max(0, immersiveContentHeight(view.controls.length) - IMMERSIVE_LAYOUT.bodyHeight), Number.isFinite(requestedOffset) ? requestedOffset : 0));
    for (const [index, command] of view.controls.entries()) {
      const y = index * (IMMERSIVE_LAYOUT.rowHeight + IMMERSIVE_LAYOUT.rowGap) - visibleOffset;
      if (y + IMMERSIVE_LAYOUT.rowHeight <= 0 || y >= IMMERSIVE_LAYOUT.bodyHeight) {
        items.push({ row: { id: command.id, label: '', detail: '', output: true, sensitive: false }, actions: [] });
        continue;
      }
      const state = command.read();
      const sensitive = command.semantics.kind === 'text' && command.semantics.sensitive;
      const output = command.semantics.kind === 'output' || (command.semantics.kind === 'text' && command.semantics.readOnly === true);
      const action: ImmersiveAction = !state.availability.enabled ? { kind: 'detail', commandId: command.id }
        : command.semantics.kind === 'range' || command.semantics.kind === 'choice' || command.semantics.kind === 'color'
          ? { kind: 'edit', commandId: command.id }
          : command.semantics.kind === 'text' ? { kind: 'text', commandId: command.id }
            : { kind: 'command', commandId: command.id, value: command.semantics.kind === 'toggle' ? !state.value : undefined };
      items.push({ row: { id: command.id, label: state.label,
        detail: sensitive ? '入力内容はこの画面だけに表示します' : [commandValueText(command, state.value), state.busy ? '処理中' : '',
          !state.availability.enabled ? state.availability.reason.message : state.status].filter(Boolean).join('  '), output, sensitive,
        affordance: command.id.startsWith('nav.') ? 'navigation' : command.semantics.kind === 'toggle' && command.semantics.stateText !== 'none' ? 'toggle'
          : action.kind === 'edit' ? 'edit' : output ? undefined : 'action' },
        actions: output && !sensitive ? [{ id: command.id, label: state.label, availability: AVAILABLE, action: { kind: 'detail', commandId: command.id } }]
          : output ? [] : command.semantics.kind === 'text' && command.invoke
          ? [{ id: command.id, label: '入力する', availability: state.availability, action },
            { id: `${command.id}:submit`, label: command.semantics.submitLabel ?? '入力を確定', availability: state.availability,
              action: { kind: 'text-submit', commandId: command.id } }]
          : [{ id: command.id, label: state.label, availability: state.availability, busy: state.busy,
            selected: command.semantics.kind === 'toggle' && command.semantics.stateText !== 'none' ? state.value === true : undefined, action }] });
    }
  }
  const contentHeight = immersiveContentHeight(items.length);
  const maxScroll = Math.max(0, contentHeight - IMMERSIVE_LAYOUT.bodyHeight);
  const scrollOffset = Math.max(0, Math.min(maxScroll, Number.isFinite(requestedOffset) ? requestedOffset : 0));
  const viewport = rect(IMMERSIVE_LAYOUT.bodyTop, 32, IMMERSIVE_LAYOUT.rowWidth, IMMERSIVE_LAYOUT.bodyHeight);
  const rows: ImmersiveRow[] = [], targets: ImmersiveTarget[] = [];
  for (const [index, item] of items.entries()) {
    const y = rowY(index) - scrollOffset;
    if (!clipImmersiveRect(rect(y), viewport)) continue;
    rows.push({ ...item.row, rect: rect(y) });
    for (const [part, action] of item.actions.entries()) {
      const area = item.actions.length === 2 ? rect(y, part === 0 ? 32 : 928, part === 0 ? 880 : 240)
        : item.actions.length === 3 ? rect(y + 12, part === 0 ? 32 : part === 1 ? 160 : 1056, part === 1 ? 880 : 112, 112) : rect(y);
      const clipped = clipImmersiveRect(area, viewport);
      if (clipped) targets.push({ ...action, rect: clipped, paintRect: area });
    }
  }
  let scrollbar: ImmersiveProjection['scrollbar'];
  if (maxScroll > 0) {
    const track = rect(IMMERSIVE_LAYOUT.bodyTop, 1200, 48, IMMERSIVE_LAYOUT.bodyHeight);
    const thumbHeight = Math.max(64, track.height * IMMERSIVE_LAYOUT.bodyHeight / contentHeight);
    const thumb = rect(track.y + scrollOffset / maxScroll * (track.height - thumbHeight), track.x, track.width, thumbHeight);
    scrollbar = { track, thumb };
    targets.push({ id: 'ui.scroll-thumb', label: 'スクロール位置', rect: thumb, availability: AVAILABLE, action: { kind: 'scroll-thumb' } },
      { id: 'ui.scroll-track', label: 'スクロール位置を選択', rect: track, availability: AVAILABLE, action: { kind: 'scroll-track' } });
  }
  const backAvailable = Boolean(editorId || detailId || view.back || view.canGoBack);
  for (const [index, [kind, label, enabled]] of ([
    ['back', '戻る', backAvailable],
    ['close', '探索へ戻る', true], ['exit', 'VRを終了', true],
  ] as const).entries()) targets.push({ id: `ui.${kind}`, label,
    availability: enabled ? AVAILABLE : { enabled: false, reason: { code: 'UI_BOUNDARY', message: '最初の画面です。' } },
    rect: rect(836, 32 + index * 416, 384, 92), action: { kind } });
  return { viewId: view.id, viewRevision: view.revision, worldRevision: view.worldRevision,
    title: detailState?.label ?? editorState?.label ?? view.title, breadcrumb: view.breadcrumb, rows, targets,
    status: view.status.join('  '), viewport, contentHeight, scrollOffset, maxScroll, scrollbar };
}
export function immersiveInvocation(view: Pick<UIViewModel, 'id' | 'revision' | 'worldRevision'>, commandId: string): UIInvocation {
  return { source: 'xr', gesture: 'xr-select', at: performance.now(), viewId: view.id,
    viewRevision: view.revision, worldRevision: view.worldRevision, commandId };
}
