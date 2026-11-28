import type { UIAvailability, UICommand, UICommandState, UIInvocation, UIOperationDescriptor, UIValue } from '../coast/ui/ExplorationCommands';
import { monitorAvailable, monitorUnavailable, type MonitorPlacementAdjustment } from './monitorControllerTypes';
import type { MonitorAudioMode } from './monitorAudio';
import type { MonitorDragMode } from './monitorDesktop';
import type { MonitorView } from './monitorView';
import type { MonitorSenderController } from './monitorSenderController';
import type { MonitorOutput } from './monitorSession';

interface Definition<Controller> {
  readonly descriptor: UIOperationDescriptor;
  create(controller: Controller): UICommand;
}
export interface MonitorCommandHooks {
  placementChanged?(): void;
  prepareBrowser?(task: 'capture' | 'screening-files' | 'connection-code'): void | Promise<void>;
}
interface MonitorCommandsContext { readonly monitor: MonitorView; readonly hooks: MonitorCommandHooks }
const modes = [
  ['stereo', 'ヘッドホンのステレオ'], ['spatial', 'モニター左右から'], ['television', 'リビングのテレビから'],
  ['surround', 'リビングの5.1chスピーカー'], ['cinema', '映画館の空間音響'], ['atrium', '館内スピーカー'], ['cafe', 'カフェのスピーカー'],
] as const;
const outputs = [{ value: 'pc', label: '配信元のみ' }, { value: 'viewer', label: '視聴先のみ' }, { value: 'both', label: '両方' }] as const;
function descriptor(id: string, kind: UIOperationDescriptor['kind'], adapter: string, invokes: boolean,
  featureBindings: UIOperationDescriptor['featureBindings'] = [{ featureId: id }],
  extra: Partial<Pick<UIOperationDescriptor, 'surface' | 'sensitive' | 'options' | 'browserPreparation'>> = {}): UIOperationDescriptor {
  return { id, kind, surface: adapter === 'monitor-sender' ? 'sender' : 'command', featureBindings,
    adapter, source: `src/monitor/monitorCommands.ts#${adapter === 'monitor-sender' ? 'senderDefinitions' : 'monitorDefinitions'}`, invokes, ...extra };
}
function action<Controller>(id: string, adapter: string, read: (controller: Controller) => UICommandState,
  invoke: (controller: Controller, value: UIValue | undefined, invocation: UIInvocation) => void | Promise<void>,
  activation: 'none' | 'transient-user' = 'none', featureBindings?: UIOperationDescriptor['featureBindings'],
  browserPreparation?: UIOperationDescriptor['browserPreparation']): Definition<Controller> {
  return { descriptor: descriptor(id, 'action', adapter, true, featureBindings, browserPreparation ? { browserPreparation } : {}),
    create: controller => ({ id, semantics: { kind: 'action' }, activation, read: () => read(controller),
      invoke: (value: UIValue | undefined, invocation: UIInvocation) => invoke(controller, value, invocation) }) };
}
const connectionAvailability = (monitor: MonitorView): UIAvailability => monitor.read().connection.active
  ? monitorUnavailable('monitor-active', '接続中です。共有を切断すると新しい接続を開始できます。', 'monitor.disconnect') : monitorAvailable;
const monitorDefinitions: readonly Definition<MonitorCommandsContext>[] = [
  action('monitor.connect.local', 'monitor', ({ monitor }) => ({ label: 'この端末の画面を共有',
    availability: monitor.read().connection.localPairingPending ? monitorUnavailable('monitor-pairing-pending', '配信画面で共有対象を選んでください。') : connectionAvailability(monitor) }),
  ({ monitor, hooks }, _value, invocation) => invocation.source === 'xr' ? hooks.prepareBrowser?.('capture') : monitor.openLocalShare(), 'transient-user', undefined, 'capture'),
  action('monitor.connect.cancel', 'monitor', ({ monitor }) => ({ label: '自動接続の待機を取り消す',
    availability: monitor.read().connection.localPairingPending ? monitorAvailable : monitorUnavailable('monitor-pairing-inactive', '自動接続の待機はありません。') }),
  ({ monitor }) => monitor.cancelLocalShare(), 'none', []),
  action('monitor.sender.link', 'monitor', () => ({ label: '配信画面を開く', availability: monitorAvailable }),
  ({ monitor, hooks }, _value, invocation) => invocation.source === 'xr' ? hooks.prepareBrowser?.('capture') : monitor.openSenderPage(), 'transient-user', undefined, 'capture'),
  { descriptor: descriptor('monitor.connect.code', 'text', 'monitor', true, undefined, { sensitive: true, browserPreparation: 'connection-code' }),
    create: ({ monitor }) => ({ id: 'monitor.connect.code', activation: 'none',
      semantics: { kind: 'text', sensitive: true, autocomplete: 'off', inputMode: 'text', submitLabel: '接続' },
      read: () => ({ label: '接続コード', availability: connectionAvailability(monitor) }),
      invoke: (code: string) => monitor.connectCode(code) }) },
  { descriptor: descriptor('monitor.connection.verification', 'text', 'monitor', false, [], { surface: 'sensitive-readout', sensitive: true }),
    create: ({ monitor }) => ({ id: 'monitor.connection.verification', activation: 'none',
      semantics: { kind: 'text', sensitive: true, readOnly: true, autocomplete: 'off', inputMode: 'numeric' },
      read: () => ({ label: '配信元と照合する確認番号', availability: monitorAvailable }),
      readSensitiveForUI: () => monitor.readPairingDisplay().verification ?? '' }) },
  action('monitor.disconnect', 'monitor', ({ monitor }) => ({ label: '共有を切断', availability: monitor.read().connection.active
    ? monitorAvailable : monitorUnavailable('monitor-not-connected', '共有映像には接続していません。') }), ({ monitor }) => monitor.disconnect()),
  action('monitor.video.retry', 'monitor', ({ monitor }) => ({ label: '映像を再生', availability: monitor.read().video.needsPlayGesture
    ? monitorAvailable : monitorUnavailable('monitor-video-playing', '映像の再生操作は必要ありません。') }), ({ monitor }) => monitor.playVideo(), 'transient-user'),
  { descriptor: descriptor('monitor.display.target', 'choice', 'monitor', true, undefined, { options: [{ value: 'floating', label: '浮遊モニター' }, { value: 'world-screen', label: 'ワールドの画面' }] }),
    create: ({ monitor }) => ({ id: 'monitor.display.target', activation: 'none',
      get semantics() { return { kind: 'choice' as const, options: monitor.read().display.targets.map(target => ({ value: target.id, label: target.label, availability: target.availability })) }; },
      read: () => ({ label: '映像の表示先', value: monitor.read().display.target, availability: monitorAvailable }),
      invoke: (value: UIValue | undefined) => { if (value === 'floating' || value === 'world-screen') monitor.setDisplayTarget(value); } }) },
  { descriptor: descriptor('monitor.display.visibility', 'toggle', 'monitor', true),
    create: ({ monitor }) => ({ id: 'monitor.display.visibility', activation: 'none', semantics: { kind: 'toggle' },
      read: () => ({ label: monitor.read().display.visibilityLabel, value: monitor.read().display.visible, availability: monitorAvailable }),
      invoke: (_value: UIValue | undefined, invocation: UIInvocation) => { if (invocation.source === 'xr') monitor.toggleDisplayInXR(); else monitor.setVisible(!monitor.read().display.visible); } }) },
  { descriptor: descriptor('monitor.display.edit', 'toggle', 'monitor', true),
    create: ({ monitor, hooks }) => ({ id: 'monitor.display.edit', activation: 'none', semantics: { kind: 'toggle' },
      read: () => ({ label: '配置を調整', value: monitor.read().display.placementMode !== null, availability: monitor.read().display.editAvailability }),
      invoke: () => { monitor.setPlacementMode(monitor.read().display.placementMode === null ? 'move' : null); hooks.placementChanged?.(); } }) },
  action('monitor.display.reset', 'monitor', ({ monitor }) => ({ label: '視界の前に置き直す', availability: monitor.read().display.resetAvailability }),
    ({ monitor }, _value, invocation) => { if (invocation.source === 'xr') monitor.resetDisplayInXR(); else monitor.resetDisplay(); }),
  { descriptor: descriptor('monitor.placement.mode', 'choice', 'monitor', true, []),
    create: ({ monitor }) => ({ id: 'monitor.placement.mode', activation: 'none', semantics: { kind: 'choice', options: [
      { value: 'move', label: '位置' }, { value: 'rotate', label: '向き' }, { value: 'scale', label: '大きさ' }] },
      read: () => ({ label: 'ドラッグする操作', value: monitor.read().display.placementMode ?? 'move', availability: monitor.read().display.editAvailability }),
      invoke: (value: UIValue | undefined) => { if (value === 'move' || value === 'rotate' || value === 'scale') monitor.setPlacementMode(value as MonitorDragMode); } }) },
  ...([
    ['left', '左へ', { kind: 'translate', axis: 'right', meters: -0.1 }], ['right', '右へ', { kind: 'translate', axis: 'right', meters: 0.1 }],
    ['up', '上へ', { kind: 'translate', axis: 'up', meters: 0.1 }], ['down', '下へ', { kind: 'translate', axis: 'up', meters: -0.1 }],
    ['near', '近くへ', { kind: 'translate', axis: 'forward', meters: -0.1 }], ['far', '遠くへ', { kind: 'translate', axis: 'forward', meters: 0.1 }],
    ['turn-left', '左へ向ける', { kind: 'rotate', axis: 'yaw', radians: -Math.PI / 36 }], ['turn-right', '右へ向ける', { kind: 'rotate', axis: 'yaw', radians: Math.PI / 36 }],
    ['tilt-up', '上へ向ける', { kind: 'rotate', axis: 'pitch', radians: -Math.PI / 36 }], ['tilt-down', '下へ向ける', { kind: 'rotate', axis: 'pitch', radians: Math.PI / 36 }],
    ['roll-left', '左へ傾ける', { kind: 'rotate', axis: 'roll', radians: Math.PI / 36 }], ['roll-right', '右へ傾ける', { kind: 'rotate', axis: 'roll', radians: -Math.PI / 36 }],
    ['larger', '大きく', { kind: 'scale', factor: 1.1 }], ['smaller', '小さく', { kind: 'scale', factor: 1 / 1.1 }],
  ] satisfies readonly (readonly [string, string, MonitorPlacementAdjustment])[]).map(([id, label, adjustment]) => action<MonitorCommandsContext>(
    `monitor.placement.${id}`, 'monitor', ({ monitor }) => ({ label, availability: monitor.read().display.placementMode !== null
      ? monitor.read().display.editAvailability : monitorUnavailable('monitor-placement-inactive', '配置の調整を開始してください。', 'monitor.display.edit') }),
    ({ monitor }) => monitor.adjustPlacement(adjustment), 'none', [])),
  action('monitor.placement.done', 'monitor', ({ monitor }) => ({ label: '配置を確定して戻る', availability: monitor.read().display.placementMode !== null
    ? monitorAvailable : monitorUnavailable('monitor-placement-inactive', '配置の調整は終了しています。') }),
    ({ monitor, hooks }) => { monitor.setPlacementMode(null); hooks.placementChanged?.(); }, 'none', []),
  { descriptor: descriptor('monitor.audio.toggle', 'toggle', 'monitor', true),
    create: ({ monitor }) => ({ id: 'monitor.audio.toggle', activation: 'transient-user', semantics: { kind: 'toggle' },
      read: () => {
        const audio = monitor.read().audio;
        return { label: monitor.audioActionLabel, value: audio.playback === 'on' || audio.playback === 'starting',
          availability: audio.toggleAvailability, status: audio.detail, busy: audio.playback === 'starting' };
      }, invoke: () => monitor.toggleAudio() }) },
  { descriptor: descriptor('monitor.audio.volume', 'range', 'monitor', true),
    create: ({ monitor }) => ({ id: 'monitor.audio.volume', activation: 'none', semantics: { kind: 'range', min: 0, max: 100, step: 1, unit: '%' },
      read: () => ({ label: 'モニター音量', value: Math.round(monitor.read().audio.volume * 100), availability: monitorAvailable }),
      invoke: (value: UIValue | undefined) => { if (typeof value === 'number') monitor.setVolume(value / 100); } }) },
  { descriptor: descriptor('monitor.audio.mode', 'choice', 'monitor', true, modes.map(([id]) => ({ featureId: `monitor.audio.mode.${id}`, option: id })),
      { options: modes.map(([value, label]) => ({ value, label })) }),
    create: ({ monitor }) => ({ id: 'monitor.audio.mode', activation: 'none',
      get semantics() { return { kind: 'choice' as const, options: monitor.read().audio.modes.map(mode => ({ value: mode.id, label: mode.label, availability: mode.availability })) }; },
      read: () => ({ label: 'モニターの音響', value: monitor.read().audio.mode, availability: monitorAvailable }),
      invoke: (value: UIValue | undefined) => { if (typeof value === 'string' && modes.some(([id]) => id === value)) monitor.setAudioMode(value as MonitorAudioMode); } }) },
  action('monitor.video.measure', 'monitor', ({ monitor }) => ({ label: monitor.read().video.measurement.pending ? '3秒間計測しています…' : '映像の滑らかさを計測',
    availability: monitor.read().video.measurement.availability, status: monitor.read().video.measurement.text, busy: monitor.read().video.measurement.pending }),
    ({ monitor }) => monitor.measureVideo()),
];
export function createMonitorCommands(monitor: MonitorView, hooks: MonitorCommandHooks = {}): readonly UICommand[] {
  return monitorDefinitions.map(definition => definition.create({ monitor, hooks }));
}
export const monitorOperationDescriptors: readonly UIOperationDescriptor[] = [
  ...monitorDefinitions.map(definition => definition.descriptor),
  descriptor('monitor.display.grab', 'scene-input', 'monitor', true, undefined,
    { surface: 'scene-input' }),
].map(item => item.id === 'monitor.display.grab' ? { ...item, source: 'src/monitor/monitorView.ts#grabTarget' } : item);

const senderDefinitions: readonly Definition<MonitorSenderController>[] = [
  action('sender.capture', 'monitor-sender', sender => ({ label: '共有する画面を選ぶ', availability: sender.read().captureAvailability }), sender => sender.start(), 'transient-user'),
  action('sender.stop', 'monitor-sender', sender => ({ label: '共有を停止', availability: sender.read().active || sender.read().choosing
    ? monitorAvailable : monitorUnavailable('sender-inactive', '共有は停止しています。') }), sender => sender.stop()),
  action('sender.restart', 'monitor-sender', sender => ({ label: '共有対象を選び直す', availability: sender.read().restartAvailability }), sender => sender.restart(), 'transient-user'),
  ...([['allow', 'この視聴先を許可', true], ['reject', '接続を拒否して終了', false]] as const).map(([id, label, accepted]) => action<MonitorSenderController>(
    `sender.approval.${id}`, 'monitor-sender', sender => ({ label, busy: sender.read().deciding,
      availability: sender.read().phase === 'approval' && !sender.read().deciding ? monitorAvailable : monitorUnavailable('sender-approval-unavailable', '接続の確認待ちではありません。') }),
    sender => sender.decide(accepted), 'none', [{ featureId: 'sender.approval', option: id }])),
  { descriptor: descriptor('sender.audio.output', 'choice', 'monitor-sender', true, outputs.map(option => ({ featureId: `sender.audio.output.${option.value}`, option: option.value })), { options: outputs }),
    create: sender => ({ id: 'sender.audio.output', activation: 'none', semantics: { kind: 'choice', options: outputs },
      read: () => ({ label: '音声の出力先', value: sender.read().audio.requestedOutput, availability: sender.read().audio.outputAvailability,
        status: sender.read().audio.detail, busy: sender.read().audio.pending }),
      invoke: (value: UIValue | undefined) => { if (value === 'pc' || value === 'viewer' || value === 'both') sender.setOutput(value as MonitorOutput); } }) },
  { descriptor: descriptor('sender.pairing.code', 'text', 'monitor-sender', false, undefined, { surface: 'sensitive-readout', sensitive: true }),
    create: sender => ({ id: 'sender.pairing.code', activation: 'none', semantics: { kind: 'text', sensitive: true, readOnly: true, autocomplete: 'off' },
      read: () => ({ label: '接続コード', availability: monitorAvailable }), readSensitiveForUI: () => sender.readPairingDisplay().code ?? '' }) },
  { descriptor: descriptor('sender.approval.verification', 'text', 'monitor-sender', false, [{ featureId: 'sender.approval', option: 'verification' }], { surface: 'sensitive-readout', sensitive: true }),
    create: sender => ({ id: 'sender.approval.verification', activation: 'none', semantics: { kind: 'text', sensitive: true, readOnly: true, autocomplete: 'off' },
      read: () => ({ label: '視聴先と照合する確認番号', availability: monitorAvailable }), readSensitiveForUI: () => sender.readPairingDisplay().verification ?? '' }) },
  action('sender.viewer.link', 'monitor-sender', () => ({ label: '視聴画面を開く', availability: monitorAvailable }), sender => sender.openViewer(), 'transient-user'),
  action('sender.video.measure', 'monitor-sender', sender => ({ label: sender.read().measurement.pending ? '3秒間計測しています…' : '映像の滑らかさを計測',
    availability: sender.read().measurement.availability, busy: sender.read().measurement.pending, status: sender.read().measurement.text }), sender => sender.measureVideo()),
];
export function createMonitorSenderCommands(sender: MonitorSenderController): readonly UICommand[] {
  return senderDefinitions.map(definition => definition.create(sender));
}
export const monitorSenderOperationDescriptors: readonly UIOperationDescriptor[] = senderDefinitions.map(definition => definition.descriptor);
// Static options are shared with the sender projection; no getter is read here.
export const monitorSenderOutputOptions = outputs;
