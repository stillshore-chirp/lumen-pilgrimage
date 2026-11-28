import type {
  UIAvailability, UICommand, UIDispatchResult, UIInvocation, UIValue, UIViewModel,
} from './ExplorationCommands';

type TextCommand = Extract<UICommand, { readonly semantics: { readonly kind: 'text' } }>;

function isTextCommand(command: UICommand): command is TextCommand {
  return command.semantics.kind === 'text';
}

function blocked(code: string, message: string): Extract<UIDispatchResult, { kind: 'blocked' }> {
  return { kind: 'blocked', reason: { code, message } };
}

function hasCurrentInvocation(view: UIViewModel | undefined, commandId: string, invocation: UIInvocation): view is UIViewModel {
  return Boolean(view && invocation.commandId === commandId && invocation.viewId === view.id
    && invocation.viewRevision === view.revision && invocation.worldRevision === view.worldRevision);
}

/** Resolve a current remedy reference without supplying values or invoking it. */
export function resolveUIRecoveryTarget(view: UIViewModel | undefined, sourceCommandId: string, invocation: UIInvocation):
  { readonly kind: 'target'; readonly commandId: string } | Extract<UIDispatchResult, { kind: 'blocked' }> {
  if (!hasCurrentInvocation(view, sourceCommandId, invocation)) return blocked('ui.stale-invocation', '現在の画面で操作を選び直してください。');
  const command = view.controls.find(candidate => candidate.id === sourceCommandId);
  if (!command) return blocked('ui.recovery-unavailable', '操作ホームから利用する方法を選び直してください。');
  const availability = command.read().availability;
  if (availability.enabled || !availability.reason.recoveryCommandId) return blocked('ui.recovery-unavailable', '現在の状態を確認し、操作を選び直してください。');
  return { kind: 'target', commandId: availability.reason.recoveryCommandId };
}

function valueAvailability(command: UICommand, value: UIValue | undefined): UIAvailability {
  const semantics = command.semantics;
  switch (semantics.kind) {
    case 'output': return { enabled: false, reason: { code: 'ui.read-only', message: 'この項目は状態の表示です。' } };
    case 'text': return typeof value === 'string' && !semantics.readOnly
      ? { enabled: true }
      : { enabled: false, reason: { code: 'ui.invalid-text', message: '入力内容を確認してください。' } };
    case 'action': return value === undefined
      ? { enabled: true }
      : { enabled: false, reason: { code: 'ui.invalid-value', message: '操作を選び直してください。' } };
    case 'toggle': return value === undefined || typeof value === 'boolean'
      ? { enabled: true }
      : { enabled: false, reason: { code: 'ui.invalid-value', message: '操作を選び直してください。' } };
    case 'choice': {
      const option = semantics.options.find(candidate => candidate.value === value);
      return option ? option.availability ?? { enabled: true }
        : { enabled: false, reason: { code: 'ui.invalid-choice', message: '選択肢を選び直してください。' } };
    }
    case 'range': return typeof value === 'number' && Number.isFinite(value)
      && value >= semantics.min && value <= semantics.max
      ? { enabled: true }
      : { enabled: false, reason: { code: 'ui.invalid-range', message: '設定できる範囲の値を選んでください。' } };
    case 'color': return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
      ? { enabled: true }
      : { enabled: false, reason: { code: 'ui.invalid-color', message: '色を選び直してください。' } };
  }
}

/** Calls the current domain operation in the actual input handler, before any await. */
export function dispatchUICommand(
  view: UIViewModel | undefined, commandId: string, value: UIValue | undefined, invocation: UIInvocation,
): UIDispatchResult {
  if (!hasCurrentInvocation(view, commandId, invocation)) {
    return blocked('ui.stale-invocation', '現在の画面で操作を選び直してください。');
  }
  const command = view.controls.find(candidate => candidate.id === commandId);
  if (!command?.invoke) {
    return blocked('ui.not-actionable', 'この項目は操作できません。');
  }
  const current = command.read();
  if (!current.availability.enabled) return { kind: 'blocked', reason: current.availability.reason };
  const validValue = valueAvailability(command, value);
  if (!validValue.enabled) return { kind: 'blocked', reason: validValue.reason };
  // This description does not confer browser activation. The API remains authoritative.
  if (command.activation === 'transient-user' && invocation.gesture === 'none') {
    return blocked('ui.gesture-required', '画面の操作からもう一度実行してください。');
  }
  const result = isTextCommand(command)
    ? command.invoke?.(String(value), invocation)
    : command.invoke(value, invocation);
  return { kind: 'invoked', completion: result instanceof Promise ? result : undefined };
}
