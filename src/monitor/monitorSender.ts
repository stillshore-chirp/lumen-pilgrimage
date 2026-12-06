import { MonitorSenderController } from './monitorSenderController';
import { createMonitorSenderCommands, monitorSenderOutputOptions } from './monitorCommands';
import type { UICommand, UIInvocation, UIOperationDescriptor } from '../coast/ui/ExplorationCommands';
import './monitorSender.css';

export const monitorSenderEntryDescriptor: UIOperationDescriptor = Object.freeze({
  id: 'entry.sender', kind: 'startup', surface: 'startup',
  featureBindings: [{ featureId: 'entry.sender' }], adapter: 'monitor-sender',
  source: 'src/monitor/monitorSender.ts#mountMonitorSender', invokes: true,
});

/** A dedicated single-task projection of the capture controller. */
export function mountMonitorSender(mount: HTMLElement): () => void {
  const sender = new MonitorSenderController();
  const commands = createMonitorSenderCommands(sender);
  const commandMap = new Map(commands.map(command => [command.id, command]));
  const events = new AbortController();
  const view = document.createElement('main');
  view.className = 'monitor-sender';
  view.dataset.monitorSender = monitorSenderEntryDescriptor.id;
  view.innerHTML = `
    <div class="monitor-sender__content">
      <header class="monitor-sender__header">
        <p class="monitor-sender__eyebrow">配信側の画面</p>
        <h1>画面を共有する</h1>
        <p>共有対象を選び、視聴先を確認してから接続を許可します。</p>
        <button type="button" data-command="sender.viewer.link" data-viewer-link>視聴画面を開く</button>
      </header>
      <ol class="monitor-sender__steps" aria-label="画面共有の手順">
        <li data-stage="capture">1 画面を選ぶ</li>
        <li data-stage="waiting">2 視聴先を待つ</li>
        <li data-stage="approval">3 接続を確認</li>
        <li data-stage="connected">4 共有中</li>
      </ol>
      <div class="monitor-sender__panel">
        <p class="monitor-sender__status" role="status" aria-live="polite" aria-atomic="true"></p>
        <div class="monitor-sender__actions">
          <button type="button" data-command="sender.capture" data-share-button>共有する画面を選ぶ</button>
          <button type="button" data-command="sender.restart" data-restart-button hidden>共有対象を選び直す</button>
          <button type="button" data-command="sender.stop" data-stop-button hidden>共有を停止</button>
        </div>
        <p class="monitor-sender__hint" data-source-help>視聴画面から開いた場合は、元の視聴画面へ戻れます。新しい視聴画面を開く操作とは別です。</p>
        <section data-pairing hidden>
          <h2>視聴先を待っています</h2>
          <p>この端末の元の視聴画面にはコードを自動で渡します。別端末では、次のコードを入力してください。</p>
          <code data-monitor-pair-code aria-label="接続コード"></code>
          <p>コードは一回だけ使え、発行から2分で失効します。自動接続が進まない場合も、有効なコードを入力できます。</p>
        </section>
        <section data-approval hidden>
          <h2>視聴先を確認してください</h2>
          <p>視聴先の確認番号と一致することを確かめてから許可します。許可するまで映像と音声は送りません。</p>
          <code data-monitor-verification aria-label="視聴先と照合する確認番号"></code>
          <div class="monitor-sender__actions">
            <button type="button" data-command="sender.approval.allow" data-approve>この視聴先を許可</button>
            <button type="button" data-command="sender.approval.reject" data-reject>接続を拒否して終了</button>
          </div>
        </section>
        <section aria-label="共有音声">
          <h2>音声の出力先</h2>
          <label for="monitor-sender-output">共有する音声</label>
          <select id="monitor-sender-output" data-command="sender.audio.output" aria-describedby="monitor-sender-audio-help monitor-sender-audio-detail"></select>
          <p id="monitor-sender-audio-help">共有する音は、ブラウザーの画面選択で音声共有をオンにして取得します。「共有先のみ」は対応する音声付きタブの元の再生を抑えます。共有先では「共有映像の音を再生」を押してください。ヘッドセットなどの出力機器は各端末のOS設定に従います。</p>
          <p data-monitor-capture-audio id="monitor-sender-audio-detail" aria-live="polite" hidden></p>
          <p data-monitor-effective-output hidden></p>
        </section>
        <details class="monitor-sender__diagnostics">
          <summary>映像の滑らかさを確認</summary>
          <p>取得時は最大60fpsを要求します。実際のfpsは取得元、通信、処理負荷、表示環境で変わります。</p>
          <button type="button" data-command="sender.video.measure" data-monitor-measure-video aria-describedby="sender-measure-help" disabled>映像の滑らかさを計測</button>
          <p id="sender-measure-help"></p>
          <p data-monitor-video-statistics role="status"></p>
        </details>
      </div>
    </div>`;
  mount.replaceChildren(view);
  const query = <T extends HTMLElement>(selector: string) => view.querySelector<T>(selector)!;
  const status = query<HTMLElement>('.monitor-sender__status');
  const output = query<HTMLSelectElement>('#monitor-sender-output');
  for (const option of monitorSenderOutputOptions) {
    const element = document.createElement('option');
    element.value = option.value;
    element.textContent = option.label;
    output.append(element);
  }
  const pairing = query<HTMLElement>('[data-pairing]');
  const pairCode = query<HTMLElement>('[data-monitor-pair-code]');
  const approval = query<HTMLElement>('[data-approval]');
  const verification = query<HTMLElement>('[data-monitor-verification]');
  const audioDetail = query<HTMLElement>('[data-monitor-capture-audio]');
  const effectiveOutput = query<HTMLElement>('[data-monitor-effective-output]');
  const statistics = query<HTMLElement>('[data-monitor-video-statistics]');
  const share = query<HTMLButtonElement>('[data-share-button]');
  const restart = query<HTMLButtonElement>('[data-restart-button]');
  const stop = query<HTMLButtonElement>('[data-stop-button]');
  const measure = query<HTMLButtonElement>('[data-monitor-measure-video]');
  const measureHelp = query<HTMLElement>('#sender-measure-help');
  const buttons = [...view.querySelectorAll<HTMLButtonElement>('button[data-command]')];
  const setText = (element: HTMLElement, text: string) => { if (element.textContent !== text) element.textContent = text; };

  function render() {
    const state = sender.read();
    setText(status, state.detail);
    status.dataset.active = String(state.active);
    share.hidden = state.active || state.choosing;
    restart.hidden = !state.active;
    stop.hidden = !state.active && !state.choosing;
    for (const button of buttons) {
      const command = commandMap.get(button.dataset.command!);
      if (!command) continue;
      const current = command.read();
      setText(button, current.label);
      button.disabled = !current.availability.enabled;
      button.setAttribute('aria-busy', String(Boolean(current.busy)));
      button.title = current.availability.enabled ? '' : current.availability.reason.message;
    }
    output.disabled = !state.audio.outputAvailability.enabled;
    if (output.value !== state.audio.requestedOutput) output.value = state.audio.requestedOutput;
    setText(audioDetail, state.audio.detail);
    audioDetail.hidden = !state.audio.detail;
    effectiveOutput.hidden = !state.active || !state.audio.needsReselection;
    const effectiveLabel = monitorSenderOutputOptions.find(option => option.value === state.audio.effectiveOutput)?.label ?? '';
    setText(effectiveOutput, `現在の出力先: ${effectiveLabel}。変更には共有対象の選び直しが必要です。`);
    // Sensitive readers are used only at these two UI sinks.
    const privateDisplay = sender.readPairingDisplay();
    setText(pairCode, privateDisplay.code ?? '');
    pairing.hidden = !privateDisplay.code;
    const restoreFocus = approval.contains(document.activeElement);
    setText(verification, privateDisplay.verification ?? '');
    approval.hidden = !privateDisplay.verification;
    if (restoreFocus && approval.hidden) (stop.hidden ? share : stop).focus();
    setText(statistics, state.measurement.text);
    if (state.measurement.result) statistics.dataset.monitorVideoMeasurement = JSON.stringify(state.measurement.result);
    else delete statistics.dataset.monitorVideoMeasurement;
    measure.disabled = !state.measurement.availability.enabled;
    setText(measureHelp, state.measurement.availability.enabled ? '' : state.measurement.availability.reason.message);
    const stage = state.phase === 'approval' ? 'approval' : state.phase === 'connecting' || state.phase === 'connected' ? 'connected'
      : state.active ? 'waiting' : 'capture';
    for (const step of view.querySelectorAll<HTMLElement>('[data-stage]')) {
      if (step.dataset.stage === 'connected') setText(step, state.phase === 'connecting' ? '4 接続中' : '4 共有中');
      if (step.dataset.stage === stage) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    }
  }
  function invoke(command: UICommand, event: Event, value?: string) {
    const state = command.read();
    if (!state.availability.enabled || !command.invoke) return;
    const invocation: UIInvocation = { source: 'dom', gesture: event.isTrusted ? 'trusted-dom' : 'none', at: performance.now(),
      viewId: 'sender', viewRevision: 1, worldRevision: 0, commandId: command.id };
    // All sender invocations are actions or a string choice; never defer capture.
    const completion = command.invoke(value ?? '', invocation);
    if (completion) void completion.catch(() => setText(status, '操作を完了できませんでした。状態を確認して再試行してください。'));
  }
  for (const button of buttons) button.addEventListener('click', event => {
    const command = commandMap.get(button.dataset.command!);
    if (command) invoke(command, event);
  }, { signal: events.signal });
  output.addEventListener('change', event => {
    const command = commandMap.get('sender.audio.output');
    if (command) invoke(command, event, output.value);
  }, { signal: events.signal });
  const unsubscribe = sender.subscribe(render);
  render();
  return () => {
    events.abort();
    unsubscribe();
    sender.dispose();
    pairCode.textContent = verification.textContent = '';
    view.remove();
  };
}
