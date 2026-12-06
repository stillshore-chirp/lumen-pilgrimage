import { dispatchUICommand, resolveUIRecoveryTarget } from './ExplorationDispatch';
import { ExplorationRouteStack } from './ExplorationRouteStack';
import type {
  UICommand, UIDispatchResult, UIHostPort, UIInvocation, UIRecoveryResult, UIRoute, UIValue, UIViewModel,
} from './ExplorationCommands';

export interface UIExtension {
  readonly element: HTMLElement;
  sync?(): void;
  dispose?(): void;
}

export interface ExplorationUIHostOptions {
  readonly canvas: HTMLCanvasElement;
  buildView(route: UIRoute, host: ExplorationUIHost): UIViewModel;
  buildExtension?(route: UIRoute, host: ExplorationUIHost): UIExtension | undefined;
  beforeOpen(): void;
  beforeClose(): void;
  onRoute?(route: UIRoute): void;
  onControlFocus?(id: string): void;
  decorateView?(route: UIRoute, body: HTMLElement): void;
  recoveryRouteFor?(commandId: string): UIRoute | undefined;
  worldLabel(): string;
  movementLabel(): string;
  isImmersive(): boolean;
  isEditing(): boolean;
  summary(): string;
  appliedQuality(): string;
  pendingQuality(): string | undefined;
  lockView(): void;
  prepareBrowser(task: 'capture' | 'screening-files' | 'connection-code'): void;
}

interface RenderedControl {
  readonly element: HTMLElement;
  readonly native: HTMLElement;
  readonly input?: HTMLInputElement;
  readonly output?: HTMLOutputElement;
  update(command: UICommand): void;
}

/** Consume the key before returning from the nonmodal editor, so the same
 * Escape cannot also cancel the dialog that is opened by finish(). */
export function handleSceneEditingEscape(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'preventDefault' | 'stopPropagation'>,
  active: boolean, finish: () => void): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented || !active) return false;
  event.preventDefault();
  event.stopPropagation();
  finish();
  return true;
}

function button(text: string): HTMLButtonElement {
  const element = document.createElement('button');
  element.type = 'button';
  element.textContent = text;
  return element;
}

function controlKey(command: UICommand): string {
  const semantics = command.semantics;
  return `${command.id}:${semantics.kind}${semantics.kind === 'choice'
    ? `:${semantics.options.map(option => option.value).join('|')}` : ''}`;
}

/** Owns the one workspace, focus, route context and DOM projection. */
export class ExplorationUIHost implements UIHostPort {
  readonly element = document.createElement('div');
  private readonly stack = new ExplorationRouteStack();
  private readonly dialog = document.createElement('dialog');
  private readonly heading = document.createElement('h2');
  private readonly backButton = button('戻る');
  private readonly closeButton = button('閉じる');
  private readonly body = document.createElement('div');
  private readonly controlGrid = document.createElement('div');
  private readonly viewStatus = document.createElement('p');
  private readonly breadcrumb = document.createElement('p');
  private readonly context = document.createElement('div');
  private readonly navigation = document.createElement('div');
  private readonly location = document.createElement('span');
  private readonly mode = document.createElement('span');
  private readonly entry = button('メニュー Esc');
  private readonly resumeLook = button('探索を再開');
  private readonly sessionBar = document.createElement('div');
  private readonly sessionSummary = document.createElement('span');
  private readonly sceneDock = document.createElement('div');
  private readonly editBar = document.createElement('section');
  private readonly controls = new Map<string, RenderedControl>();
  private equipmentList: HTMLElement | undefined;
  private readonly events = new AbortController();
  private currentModel: UIViewModel | undefined;
  private extension: UIExtension | undefined;
  private structure = '';
  private closing = false;
  private disposed = false;
  private nextTick = 0;
  private readonly fileInput = document.createElement('input');
  private selectFiles: ((files: readonly File[]) => void) | undefined;

  constructor(private readonly options: ExplorationUIHostOptions) {
    this.element.className = 'coast-ui';
    const hud = document.createElement('div');
    hud.className = 'exploration-hud';
    hud.dataset.uiHud = '';
    this.location.className = 'exploration-world';
    this.mode.className = 'exploration-movement';
    this.mode.dataset.uiMovement = '';
    this.entry.dataset.uiEntry = '';
    this.entry.setAttribute('aria-haspopup', 'dialog');
    this.entry.setAttribute('aria-controls', 'exploration-ui-dialog');
    this.entry.addEventListener('click', () => this.openHome(), { signal: this.events.signal });
    hud.append(this.entry);
    this.sessionBar.className = 'exploration-session-summary';
    this.sessionBar.append(this.sessionSummary);
    this.dialog.id = 'exploration-ui-dialog';
    this.dialog.className = 'exploration-workspace';
    this.dialog.setAttribute('aria-labelledby', 'exploration-ui-heading');
    this.heading.id = 'exploration-ui-heading';
    this.heading.tabIndex = -1;
    this.backButton.dataset.uiBack = '';
    this.closeButton.dataset.uiClose = '';
    this.closeButton.setAttribute('aria-keyshortcuts', 'Escape');
    const closeHint = document.createElement('span');
    closeHint.className = 'exploration-key-hint';
    closeHint.textContent = ' Esc';
    closeHint.setAttribute('aria-hidden', 'true');
    this.closeButton.append(closeHint);
    this.backButton.addEventListener('click', () => this.back(), { signal: this.events.signal });
    this.closeButton.addEventListener('click', () => this.close(), { signal: this.events.signal });
    const header = document.createElement('header');
    header.className = 'exploration-workspace-header';
    const titleRow = document.createElement('div');
    titleRow.className = 'exploration-workspace-title';
    titleRow.append(this.heading, this.closeButton);
    this.navigation.className = 'exploration-workspace-navigation';
    this.navigation.append(this.backButton, this.breadcrumb);
    header.append(titleRow, this.navigation);
    this.body.className = 'exploration-workspace-body';
    this.controlGrid.className = 'exploration-controls';
    this.viewStatus.dataset.uiStatus = '';
    this.viewStatus.setAttribute('role', 'status');
    this.viewStatus.setAttribute('aria-live', 'polite');
    this.viewStatus.setAttribute('aria-atomic', 'true');
    this.resumeLook.dataset.uiLook = '';
    this.resumeLook.hidden = true;
    this.resumeLook.addEventListener('click', () => {
      if (!this.active || this.currentRoute?.kind !== 'home' || this.options.isImmersive()) return;
      // This explicit user action, unlike Close/Escape, requests pointer lock.
      this.close();
      this.options.lockView();
    }, { signal: this.events.signal });
    this.context.className = 'exploration-context';
    this.context.dataset.uiContext = '';
    this.context.append(this.location, this.mode, this.sessionBar, this.resumeLook);
    this.body.append(this.context, this.viewStatus, this.controlGrid);
    this.dialog.append(header, this.body);
    this.editBar.className = 'exploration-edit-bar';
    this.editBar.dataset.uiEditBar = '';
    this.editBar.dataset.uiEditScroll = '';
    this.editBar.tabIndex = -1;
    this.editBar.setAttribute('aria-label', 'モニターの配置編集');
    this.editBar.hidden = true;
    this.fileInput.type = 'file';
    this.fileInput.dataset.uiFiles = 'cinema';
    this.fileInput.setAttribute('aria-label', '上映素材');
    this.fileInput.multiple = true;
    this.fileInput.hidden = true;
    this.fileInput.addEventListener('change', () => {
      const files = Array.from(this.fileInput.files ?? []);
      this.fileInput.value = '';
      if (files.length) this.selectFiles?.(files);
      this.refresh();
    }, { signal: this.events.signal });
    this.sceneDock.className = 'exploration-scene-dock';
    this.sceneDock.dataset.uiSceneDock = '';
    this.sceneDock.append(this.editBar, hud);
    this.element.append(this.sceneDock, this.dialog, this.fileInput);
    this.dialog.addEventListener('cancel', event => { event.preventDefault(); this.close(); }, { signal: this.events.signal });
    this.dialog.addEventListener('keydown', event => this.trapFocus(event), { signal: this.events.signal });
    this.refreshHud();
  }

  get currentView(): UIHostPort['currentView'] { return this.currentModel; }
  get currentRoute(): UIRoute | undefined { return this.stack.current?.route; }
  get revision(): number { return this.stack.revision; }
  get worldRevision(): number { return this.stack.worldRevision; }
  get active(): boolean { return Boolean(this.stack.current); }
  get modalOpen(): boolean { return this.dialog.open; }
  readView(): UIViewModel | undefined { return this.currentModel; }

  openHome(): void { this.open({ kind: 'home' }); }

  open(route: UIRoute, _returnFocus?: HTMLElement): void {
    this.options.beforeOpen();
    this.stack.open(route);
    this.options.onRoute?.(route);
    this.renderRoute();
    this.focusHeading();
  }

  push(route: UIRoute): void {
    if (!this.active) { this.open(route); return; }
    // Re-selecting the visible route must not create an invisible history step.
    if (JSON.stringify(this.currentRoute) === JSON.stringify(route)) return;
    const focused = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.uiControl : undefined;
    this.stack.push(route, focused, this.body.scrollTop, this.equipmentList?.scrollTop);
    this.options.onRoute?.(route);
    this.renderRoute();
    this.focusHeading();
  }

  replace(route: UIRoute): void {
    this.stack.replace(route);
    this.options.onRoute?.(route);
    this.renderRoute();
    this.focusHeading();
  }

  back(): void {
    if (this.currentModel?.back) { this.currentModel.back(); return; }
    const frame = this.stack.back();
    if (!frame) return;
    this.options.onRoute?.(frame.route);
    this.renderRoute();
    this.body.scrollTop = frame.scrollTop;
    if (this.equipmentList) this.equipmentList.scrollTop = frame.equipmentScrollTop ?? 0;
    this.restoreControlFocus(frame.focusId);
  }

  close(): void {
    if (this.closing) return;
    // Relocation also closes an inactive host, which must not claim focus.
    const restoreFocus = this.active || this.dialog.open || !this.editBar.hidden;
    this.closing = true;
    this.stack.close();
    this.clearSensitive();
    this.currentModel = undefined;
    this.options.beforeClose();
    if (this.dialog.open) this.dialog.close();
    this.editBar.hidden = true;
    this.entry.setAttribute('aria-expanded', 'false');
    this.resumeLook.hidden = true;
    this.removeExtension();
    this.structure = '';
    this.refreshHud();
    if (restoreFocus && !this.options.isImmersive() && this.options.canvas.isConnected) {
      this.options.canvas.focus({ preventScroll: true });
    }
    this.closing = false;
  }

  prepareBrowser(task: 'capture' | 'screening-files' | 'connection-code'): void { this.options.prepareBrowser(task); }

  textInputForCommand(id: string): HTMLInputElement | undefined { return this.controls.get(id)?.input; }
  focusControl(id: string): void { this.restoreControlFocus(id); }

  openFiles(accept: string, selected: (files: readonly File[]) => void): void {
    this.selectFiles = selected;
    this.fileInput.accept = accept;
    this.fileInput.value = '';
    this.fileInput.click();
  }

  invoke(id: string, value: UIValue | undefined, invocation: UIInvocation): UIDispatchResult {
    let result: UIDispatchResult;
    try { result = dispatchUICommand(this.currentModel, id, value, invocation); }
    catch { result = { kind: 'blocked', reason: { code: 'ui.operation-failed', message: '操作を完了できませんでした。もう一度試してください。' } }; }
    if (result.kind === 'invoked') this.options.onControlFocus?.(id);
    this.refresh();
    if (result.kind === 'blocked') this.showMessage(result.reason.message);
    else if (result.completion) void result.completion.then(() => this.refresh(), () => {
      this.refresh();
      this.showMessage('操作を完了できませんでした。状態を確認して、もう一度試してください。');
    });
    return result;
  }

  recover(sourceCommandId: string, invocation: UIInvocation): UIRecoveryResult {
    const failure = (code: string, message: string): UIRecoveryResult => {
      this.showMessage(message);
      return { kind: 'blocked', reason: { code, message } };
    };
    try {
      const target = resolveUIRecoveryTarget(this.currentModel, sourceCommandId, invocation);
      if (target.kind === 'blocked') { this.showMessage(target.reason.message); return target; }
      if (!this.currentModel?.controls.some(command => command.id === target.commandId)) {
        const route = this.options.recoveryRouteFor?.(target.commandId);
        if (!route) return failure('ui.recovery-unavailable', 'メニューから利用する方法を選び直してください。');
        this.push(route);
      }
      if (!this.currentModel?.controls.some(command => command.id === target.commandId)) {
        return failure('ui.recovery-unavailable', '現在の画面で利用する方法を選び直してください。');
      }
      this.focusControl(target.commandId);
      return { kind: 'opened', commandId: target.commandId };
    } catch { return failure('ui.recovery-failed', '操作方法を開けませんでした。メニューから選び直してください。'); }
  }

  refresh(): void {
    if (this.disposed || this.closing) return;
    this.refreshHud();
    if (!this.stack.current) return;
    const focusId = document.activeElement instanceof HTMLElement ? document.activeElement.dataset.uiControl : undefined;
    this.renderRoute();
    if ((this.dialog.open || !this.editBar.hidden) && !this.body.contains(document.activeElement)
      && !this.dialog.querySelector('header')?.contains(document.activeElement)) this.restoreControlFocus(focusId);
  }

  tick(now: number): void {
    if (now < this.nextTick) return;
    this.nextTick = now + 100;
    this.refresh();
  }

  dispose(): void {
    if (this.disposed) return;
    this.close();
    this.disposed = true;
    this.events.abort();
    this.element.remove();
  }

  private refreshHud(): void {
    const world = this.options.worldLabel(), movement = this.options.movementLabel(), summary = this.options.summary();
    if (this.location.textContent !== world) this.location.textContent = world;
    if (this.mode.textContent !== movement) this.mode.textContent = movement;
    if (this.sessionSummary.textContent !== summary) this.sessionSummary.textContent = summary;
    this.sessionBar.hidden = !summary;
    this.element.dataset.uiAppliedQuality = this.options.appliedQuality();
    const pending = this.options.pendingQuality();
    if (pending) this.element.dataset.uiPendingQuality = pending;
    else delete this.element.dataset.uiPendingQuality;
  }

  private renderRoute(): void {
    const route = this.stack.current?.route;
    if (!route) return;
    const model = this.options.buildView(route, this);
    const nextStructure = `${model.id}:${model.controls.map(controlKey).join(',')}`;
    const changed = this.structure !== nextStructure;
    const equipmentDirectory = route.kind === 'equipment'
      && model.controls.some(command => command.id === 'residence.remote.category');
    const previousModel = this.currentModel;
    const retiring = previousModel && (changed || previousModel.revision !== this.stack.revision
      || previousModel.worldRevision !== this.stack.worldRevision);
    if (retiring) this.clearSensitive(previousModel);
    if (changed && this.structure) this.stack.invalidateView();
    if (changed) {
      this.controls.clear();
      this.equipmentList = undefined;
      this.controlGrid.replaceChildren();
      this.removeExtension();
    }
    this.currentModel = { ...model, revision: this.stack.revision, worldRevision: this.stack.worldRevision,
      canGoBack: this.stack.canGoBack || Boolean(model.back) };
    if (this.heading.textContent !== model.title) this.heading.textContent = model.title;
    const breadcrumb = model.breadcrumb.join(' / ');
    if (this.breadcrumb.textContent !== breadcrumb) this.breadcrumb.textContent = breadcrumb;
    this.backButton.hidden = !this.currentModel.canGoBack;
    this.body.dataset.uiView = model.id;
    this.body.dataset.uiTravelStage = route.kind === 'travel' ? (route.worldId ? 'places' : 'worlds') : '';
    this.context.hidden = route.kind !== 'home';
    this.resumeLook.hidden = route.kind !== 'home' || this.options.isImmersive();
    this.navigation.hidden = !this.currentModel.canGoBack && model.breadcrumb.length < 2;
    if (equipmentDirectory) this.body.dataset.uiEquipmentDirectory = '';
    else delete this.body.dataset.uiEquipmentDirectory;
    const viewStatus = model.status.join(' ');
    if (this.viewStatus.textContent !== viewStatus) this.viewStatus.textContent = viewStatus;
    this.viewStatus.hidden = model.status.length === 0;
    if (changed) {
      this.extension = this.options.buildExtension?.(route, this);
      if (this.extension) this.body.insertBefore(this.extension.element, this.controlGrid);
      let filters: HTMLElement | undefined;
      if (equipmentDirectory) {
        filters = document.createElement('div');
        filters.className = 'exploration-equipment-filters';
        filters.dataset.uiEquipmentFilters = '';
        filters.setAttribute('role', 'group');
        filters.setAttribute('aria-label', '部屋と設備の種類');
        this.equipmentList = document.createElement('div');
        this.equipmentList.className = 'exploration-equipment-list';
        this.equipmentList.dataset.uiEquipmentList = '';
        this.equipmentList.setAttribute('role', 'group');
        this.equipmentList.setAttribute('aria-label', '設備の一覧');
        this.controlGrid.append(filters, this.equipmentList);
      }
      for (const command of model.controls) {
        const rendered = this.renderControl(command);
        this.controls.set(command.id, rendered);
        const target = filters && (command.id === 'residence.remote.room' || command.id === 'residence.remote.category')
          ? filters : this.equipmentList ?? this.controlGrid;
        target.append(rendered.element);
      }
      this.structure = nextStructure;
    }
    for (const command of model.controls) this.controls.get(command.id)?.update(command);
    this.extension?.sync?.();
    this.options.decorateView?.(route, this.body);
    const editing = route.kind === 'watch' && route.page === 'placement' && this.options.isEditing();
    if (editing && !this.options.isImmersive()) {
      if (this.dialog.open) this.dialog.close();
      if (this.body.parentElement !== this.editBar) this.editBar.append(this.body);
      this.editBar.hidden = false;
    } else {
      this.editBar.hidden = true;
      if (this.body.parentElement !== this.dialog) this.dialog.append(this.body);
      if (!this.options.isImmersive() && !this.dialog.open) this.dialog.showModal();
    }
    this.entry.setAttribute('aria-expanded', 'true');
  }

  private removeExtension(): void {
    const extension = this.extension;
    this.extension = undefined;
    extension?.dispose?.();
    extension?.element.remove();
  }

  private renderControl(initial: UICommand): RenderedControl {
    const wrapper = document.createElement('div');
    wrapper.className = 'exploration-control';
    wrapper.dataset.uiKind = initial.semantics.kind;
    if (initial.id === 'nav.preferences.xr' || initial.id === 'nav.watch') wrapper.dataset.uiPrimary = '';
    if (initial.id.startsWith('nav.')) wrapper.dataset.uiNavigation = '';
    const copy = document.createElement('div');
    copy.className = 'exploration-control-copy';
    const valueArea = document.createElement('div');
    valueArea.className = 'exploration-control-value';
    wrapper.append(copy, valueArea);
    let mountedView = this.currentModel;
    let press: UIInvocation | undefined;
    let editing: UIInvocation | undefined;
    const identity = (): UIInvocation | undefined => mountedView ? {
      source: 'dom', gesture: 'trusted-dom', at: performance.now(), commandId: initial.id,
      viewId: mountedView.id, viewRevision: mountedView.revision, worldRevision: mountedView.worldRevision,
    } : undefined;
    const begin = () => { press = identity(); };
    const invocation = () => press ?? editing ?? identity();
    const bindStart = (element: HTMLElement) => {
      element.addEventListener('pointerdown', begin);
      element.addEventListener('keydown', event => {
        if (!event.repeat && event.key !== 'Tab' && event.key !== 'Escape') begin();
      });
      element.addEventListener('pointercancel', () => { press = undefined; });
    };
    const caption = document.createElement('label');
    const reason = document.createElement('p');
    reason.dataset.uiReason = initial.id;
    reason.className = 'exploration-reason';
    reason.id = `ui-reason-${initial.id.replace(/[^a-z0-9_-]/gi, '-')}`;
    const status = document.createElement('p');
    status.className = 'exploration-control-status';
    status.dataset.uiCommandStatus = initial.id;
    status.id = `ui-status-${initial.id.replace(/[^a-z0-9_-]/gi, '-')}`;
    const recovery = button('利用できる方法を開く');
    recovery.dataset.uiRecovery = initial.id;
    recovery.hidden = true;
    bindStart(recovery);
    recovery.addEventListener('click', () => {
      const started = invocation();
      press = undefined;
      if (started) this.recover(initial.id, started);
    });
    const semantics = initial.semantics;
    let native: HTMLElement;
    let input: HTMLInputElement | undefined;
    let output: HTMLOutputElement | undefined;
    let textSubmit: HTMLButtonElement | undefined;
    const apply = (value: UIValue | undefined) => {
      const started = invocation();
      return this.invokeFromDOM(initial.id, value, started);
    };
    if (semantics.kind === 'action' || semantics.kind === 'toggle') {
      const action = button('');
      action.addEventListener('click', () => { apply(undefined); press = undefined; });
      native = action;
      valueArea.append(action);
      caption.hidden = true;
    } else if (semantics.kind === 'choice') {
      const select = document.createElement('select');
      for (const option of semantics.options) select.add(new Option(option.label, option.value));
      select.addEventListener('change', () => apply(select.value));
      native = select;
      valueArea.append(select);
    } else if (semantics.kind === 'output' || (semantics.kind === 'text' && semantics.readOnly)) {
      output = document.createElement('output');
      native = output;
      valueArea.append(output);
    } else {
      input = document.createElement('input');
      input.type = semantics.kind === 'range' ? 'range' : semantics.kind === 'color' ? 'color' : 'text';
      if (semantics.kind === 'range') {
        input.min = String(semantics.min); input.max = String(semantics.max); input.step = String(semantics.step);
        output = document.createElement('output');
        input.addEventListener('input', () => apply(input!.valueAsNumber));
      } else if (semantics.kind === 'color') input.addEventListener('input', () => apply(input!.value));
      else if (semantics.kind === 'text') {
        input.autocomplete = semantics.autocomplete ?? 'off';
        input.inputMode = semantics.inputMode ?? 'text';
        input.spellcheck = false;
        input.dataset.uiSensitive = String(semantics.sensitive);
        const form = document.createElement('form');
        textSubmit = button(semantics.submitLabel ?? '適用');
        textSubmit.type = 'submit';
        textSubmit.dataset.uiSubmit = initial.id;
        form.append(input, textSubmit);
        bindStart(textSubmit);
        form.addEventListener('submit', event => {
          event.preventDefault();
          const value = input!.value;
          const result = apply(value);
          press = undefined;
          if (result.kind === 'invoked') {
            input!.value = '';
            if ('clearSensitive' in initial) initial.clearSensitive?.();
          }
        });
        valueArea.append(form);
      }
      native = input;
      if (semantics.kind !== 'text') valueArea.append(input, ...(output ? [output] : []));
    }
    copy.append(caption);
    bindStart(native);
    native.addEventListener('focus', () => { editing = identity(); });
    native.addEventListener('blur', () => { editing = undefined; });
    native.dataset.uiControl = initial.id;
    native.id = `ui-control-${initial.id.replace(/[^a-z0-9_-]/gi, '-')}`;
    caption.htmlFor = native.id;
    native.setAttribute('aria-describedby', `${reason.id} ${status.id}`);
    native.addEventListener('focus', () => this.options.onControlFocus?.(initial.id));
    native.addEventListener('pointerenter', () => this.options.onControlFocus?.(initial.id));
    if (initial.id === 'xr.session.entry') {
      const messages = document.createElement('div');
      messages.setAttribute('role', 'status');
      messages.setAttribute('aria-live', 'polite');
      messages.setAttribute('aria-atomic', 'true');
      messages.append(reason, status);
      copy.append(messages);
      valueArea.append(recovery);
    } else { copy.append(status, reason); valueArea.append(recovery); }
    let preparationWasBusy = false;
    let preparationExtentHeld = false;
    return { element: wrapper, native, input, output, update: command => {
      mountedView = this.currentModel;
      const state = command.read();
      // Read once, before shortening the preparation label and hiding its reason.
      // Keep independent targets fixed until this cold task is explicitly left.
      if (initial.id === 'monitor.prepare' && preparationWasBusy && !state.busy && !preparationExtentHeld
        && wrapper.isConnected && wrapper.getClientRects().length) {
        const height = wrapper.getBoundingClientRect().height;
        if (height > 0) {
          wrapper.style.boxSizing = 'border-box';
          wrapper.style.minBlockSize = `${height}px`;
          preparationExtentHeld = true;
        }
      }
      preparationWasBusy = state.busy === true;
      const kind = command.semantics.kind;
      if (caption.textContent !== state.label) caption.textContent = state.label;
      if (native instanceof HTMLButtonElement) {
        const label = command.semantics.kind === 'toggle' && command.semantics.stateText !== 'none'
          ? `${state.label}　${state.value === true ? 'オン' : 'オフ'}` : state.label;
        if (native.textContent !== label) native.textContent = label;
        if (kind === 'toggle') native.setAttribute('aria-pressed', String(state.value === true));
      } else if (native instanceof HTMLSelectElement) {
        if (typeof state.value === 'string' && native.value !== state.value) native.value = state.value;
        if (command.semantics.kind === 'choice') for (const option of command.semantics.options) {
          const element = [...native.options].find(candidate => candidate.value === option.value);
          if (element) { element.disabled = option.availability?.enabled === false; if (element.textContent !== option.label) element.textContent = option.label; }
        }
      } else if (native instanceof HTMLInputElement && kind !== 'text') {
        if (state.value !== undefined && native.value !== String(state.value)) native.value = String(state.value);
        if (output) output.value = `${state.value ?? ''}${command.semantics.kind === 'range' ? command.semantics.unit : ''}`;
        if (command.semantics.kind === 'range') {
          native.min = String(command.semantics.min); native.max = String(command.semantics.max); native.step = String(command.semantics.step);
          native.setAttribute('aria-valuetext', output?.value ?? String(state.value));
        }
      } else if (output) {
        if (command.semantics.kind === 'text' && command.semantics.sensitive && 'readSensitiveForUI' in command) {
          output.dataset.uiSensitive = 'true';
          output.value = command.readSensitiveForUI?.() ?? '';
        } else output.value = String(state.value ?? '');
      }
      const disabled = !state.availability.enabled;
      if (native instanceof HTMLButtonElement || native instanceof HTMLInputElement || native instanceof HTMLSelectElement) native.disabled = disabled;
      if (textSubmit) textSubmit.disabled = disabled;
      native.setAttribute('aria-busy', String(state.busy === true));
      const optionReasons = command.semantics.kind === 'choice' ? command.semantics.options.flatMap(option =>
        option.availability?.enabled === false ? [`${option.label}: ${option.availability.reason.message}`] : []) : [];
      const reasonText = state.availability.enabled ? optionReasons.join(' ') : state.availability.reason.message;
      if (reason.textContent !== reasonText) reason.textContent = reasonText;
      const reasonHidden = state.availability.enabled && optionReasons.length === 0;
      if (reason.hidden !== reasonHidden) reason.hidden = reasonHidden;
      recovery.hidden = state.availability.enabled || !state.availability.reason.recoveryCommandId;
      recovery.setAttribute('aria-label', `${state.label}：利用できる方法を開く`);
      const statusText = state.status ?? '';
      if (status.textContent !== statusText) status.textContent = statusText;
      if (status.hidden !== !state.status) status.hidden = !state.status;
    } };
  }

  private invokeFromDOM(id: string, value: UIValue | undefined, invocation?: UIInvocation): UIDispatchResult {
    if (!invocation) return { kind: 'blocked', reason: { code: 'ui.no-view', message: '操作画面を開いてください。' } };
    return this.invoke(id, value, invocation);
  }

  private clearSensitive(model = this.currentModel): void {
    for (const command of model?.controls ?? []) {
      if (command.semantics.kind === 'text' && command.semantics.sensitive) {
        const rendered = this.controls.get(command.id);
        if (rendered?.input) rendered.input.value = '';
        if (rendered?.output) rendered.output.value = '';
        if ('clearSensitive' in command) command.clearSensitive?.();
      }
    }
  }

  private showMessage(message: string): void { this.viewStatus.hidden = false; this.viewStatus.textContent = message; }

  private focusHeading(): void {
    if (this.dialog.open) this.heading.focus({ preventScroll: true });
    else if (!this.editBar.hidden) this.editBar.focus({ preventScroll: true });
  }

  private restoreControlFocus(id?: string): void {
    const candidate = id ? this.controls.get(id)?.native : undefined;
    if (candidate && !candidate.matches(':disabled') && candidate.getClientRects().length) candidate.focus({ preventScroll: true });
    else this.focusHeading();
  }

  private trapFocus(event: KeyboardEvent): void {
    if (event.key !== 'Tab' || event.defaultPrevented) return;
    const targets = [...this.dialog.querySelectorAll<HTMLElement>('button,input,select,[tabindex="0"]')]
      .filter(target => !target.matches(':disabled') && target.getClientRects().length);
    const first = targets[0], last = targets.at(-1), active = document.activeElement;
    if (event.shiftKey && (active === first || active === this.heading)) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && active === last) { event.preventDefault(); first?.focus(); }
  }
}
