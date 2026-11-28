import {
  CanvasTexture, Euler, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, Ray, SRGBColorSpace, Vector3,
  type PerspectiveCamera,
} from 'three';
import type { UICommand, UIViewModel } from '../coast/ui/ExplorationCommands';
import {
  channelColor, clampRange, colorChannels, IMMERSIVE_LAYOUT, immersiveInvocation, projectImmersiveView,
  type ImmersiveProjection, type ImmersiveTarget, type ImmersiveUIHost,
} from './ImmersiveProjection';
import { ImmersiveTextInput } from './ImmersiveTextInput';

// Compatibility for callers being migrated to the common UI host.
export interface ImmersiveMenuItem {
  readonly label: string | (() => string);
  readonly invoke?: () => void;
  readonly enabled?: () => boolean;
}
interface Hit { readonly id: string; readonly fraction: number; readonly distance: number }
interface Capture { readonly id: string; readonly epoch: number; invoked: boolean }
const { width: WIDTH, height: HEIGHT } = IMMERSIVE_LAYOUT;
const WHITE = '#f4faf8', MUTED = '#bdd5d0', INK = '#102728';

function makePanel(name: string, width: number, height: number, meters: number) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d')!;
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const mesh = new Mesh(new PlaneGeometry(meters, meters * height / width), new MeshBasicMaterial({
    map: texture, transparent: true, depthTest: false, depthWrite: false, toneMapped: false,
  }));
  mesh.name = name; mesh.renderOrder = 9000; mesh.visible = false;
  return { mesh, context, texture, canvas, dispose() {
    mesh.removeFromParent(); mesh.geometry.dispose(); mesh.material.dispose(); texture.dispose();
  } };
}
function background(context: CanvasRenderingContext2D, width: number, height: number): void {
  context.clearRect(0, 0, width, height);
  context.beginPath(); context.roundRect(2, 2, width - 4, height - 4, 28);
  context.fillStyle = INK; context.fill(); context.strokeStyle = '#83aba5'; context.lineWidth = 3; context.stroke();
}
/** Wrap actual glyphs instead of condensing Canvas text with maxWidth. */
export function wrapImmersiveText(context: Pick<CanvasRenderingContext2D, 'measureText'>, text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const character of Array.from(paragraph)) {
      if (line && context.measureText(line + character).width > width) { lines.push(line); line = ''; }
      line += character;
    }
    lines.push(line);
  }
  return lines;
}
function text(context: CanvasRenderingContext2D, value: string, x: number, y: number, width: number,
  font: number, maxLines = 2, color = WHITE): void {
  context.font = `600 ${font}px sans-serif`; context.fillStyle = color; context.textBaseline = 'middle';
  const lines = wrapImmersiveText(context, value, width);
  for (const [index, line] of lines.slice(0, maxLines).entries()) context.fillText(line, x, y + index * (font + 4));
}
function projectionChanged(a: ImmersiveProjection | undefined, b: ImmersiveProjection): boolean {
  if (!a || a.viewId !== b.viewId || a.viewRevision !== b.viewRevision || a.worldRevision !== b.worldRevision
    || a.title !== b.title || a.status !== b.status || a.page !== b.page || a.pages !== b.pages
    || a.rows.length !== b.rows.length || a.targets.length !== b.targets.length) return true;
  if (a.breadcrumb.join(' › ') !== b.breadcrumb.join(' › ')) return true;
  for (let i = 0; i < b.rows.length; ++i) {
    const left = a.rows[i], right = b.rows[i];
    if (left.id !== right.id || left.label !== right.label || left.detail !== right.detail || left.rangeFraction !== right.rangeFraction) return true;
  }
  for (let i = 0; i < b.targets.length; ++i) {
    const left = a.targets[i], right = b.targets[i];
    if (left.id !== right.id || left.label !== right.label || left.selected !== right.selected || left.busy !== right.busy
      || left.availability.enabled !== right.availability.enabled) return true;
    if (!left.availability.enabled && !right.availability.enabled
      && (left.availability.reason.message !== right.availability.reason.message
        || left.availability.reason.recoveryCommandId !== right.availability.reason.recoveryCommandId)) return true;
  }
  return false;
}

export class ImmersiveMenu {
  private readonly panel = makePanel('vr-exploration-menu', WIDTH, HEIGHT, IMMERSIVE_LAYOUT.worldWidth);
  private readonly notice = makePanel('vr-exploration-status', WIDTH, 144, 1.5);
  private readonly launcher = makePanel('vr-exploration-launcher', 384, 112, .55);
  private readonly rotation = new Euler(0, 0, 0, 'YXZ');
  private readonly offset = new Vector3();
  private readonly inverse = new Matrix4();
  private readonly localRay = new Ray();
  private readonly localPoint = new Vector3();
  private readonly worldPoint = new Vector3();
  private readonly captures = new Map<XRInputSource, Capture>();
  private readonly keyboard = new ImmersiveTextInput();
  private readonly remembered = new Map<string, { page: number; focus?: string }>();
  // This fingerprint stays inside the rendering sink; it is never diagnostic state.
  private readonly privateTextFingerprints = new Map<string, string>();
  private host?: ImmersiveUIHost;
  private session?: XRSession;
  private exit?: () => void;
  private view?: UIViewModel;
  private projection?: ImmersiveProjection;
  private legacyItems: readonly ImmersiveMenuItem[] = [];
  private legacyTitle = '';
  private focusId?: string;
  private pointerId?: string;
  private focusMode: 'pointer' | 'stick' = 'pointer';
  private editorId?: string;
  private detailId?: string;
  private page = 0;
  private epoch = 0;
  private dirty = true;
  private hint = '';
  private feedback = '';
  private drawCount = 0;
  private drawMs = 0;
  private lastDrawTick = 0;
  private mainDraws = 0;
  private readonly mainEyeDraws: number[] = [];
  private uploadSubmittedAt = 0;
  private uploadedVersion = -1;

  constructor() {
    this.panel.texture.onUpdate = texture => { this.uploadSubmittedAt = performance.now(); this.uploadedVersion = texture.version; };
    background(this.launcher.context, 384, 112);
    text(this.launcher.context, '操作メニュー', 28, 56, 328, 42, 1);
    this.launcher.texture.needsUpdate = true;
    this.panel.mesh.onAfterRender = (renderer, _scene, camera) => {
      if (!renderer.xr.isPresenting) return;
      const destination = renderer.getRenderTarget();
      if (destination && (!('isXRRenderTarget' in destination) || destination.isXRRenderTarget !== true)) return;
      const eyes = renderer.xr.getCamera().cameras;
      const eye = eyes.indexOf(camera as typeof eyes[number]);
      if (eye < 0) return;
      this.mainEyeDraws[eye] = (this.mainEyeDraws[eye] ?? 0) + 1;
      if (eye === 0) { this.lastDrawTick = performance.now(); ++this.mainDraws; }
      this.observe('draw');
    };
  }
  get elements() { return [this.panel.mesh, this.notice.mesh, this.launcher.mesh] as const; }
  get open(): boolean { return this.panel.mesh.visible; }
  get usesHost(): boolean { return this.host !== undefined; }

  bindHost(host: ImmersiveUIHost | undefined, session: XRSession | undefined, exit: () => void): void {
    if (this.host !== host) { this.cancelPresses(); this.editorId = this.detailId = undefined; this.view = undefined; }
    this.host = host; this.session = session; this.exit = exit;
  }
  showView(viewer: PerspectiveCamera): void {
    if (!this.open) this.place(viewer);
    this.legacyItems = [];
    this.panel.mesh.visible = true; this.notice.mesh.visible = this.launcher.mesh.visible = false;
    this.refresh();
  }
  show(viewer: PerspectiveCamera, title: string, items: readonly ImmersiveMenuItem[]): void {
    if (!this.open) this.place(viewer);
    this.legacyTitle = title; this.legacyItems = items; this.view = undefined;
    this.page = 0; this.focusId = undefined; this.panel.mesh.visible = true;
    this.notice.mesh.visible = this.launcher.mesh.visible = false;
    ++this.epoch; this.dirty = true; this.refresh();
  }
  bringInFront(viewer: PerspectiveCamera): void { this.place(viewer); this.cancelPresses(); }
  close(): void {
    this.remember(); this.panel.mesh.visible = false; this.notice.mesh.visible = false;
    this.legacyItems = []; this.cancelPresses(); this.keyboard.close();
    this.editorId = this.detailId = undefined; this.privateTextFingerprints.clear();
  }
  cancelPresses(): void { this.captures.clear(); this.pointerId = undefined; this.dirty = true; }
  removeSource(source: XRInputSource): void { if (this.captures.delete(source)) this.dirty = true; }

  refresh(): void {
    if (!this.open) return;
    let next: ImmersiveProjection;
    if (this.host && !this.legacyItems.length) {
      const view = this.host.readView();
      if (!view) { this.close(); return; }
      if (!this.view || this.view.id !== view.id || this.view.revision !== view.revision || this.view.worldRevision !== view.worldRevision) {
        this.keyboard.close(); this.privateTextFingerprints.clear();
        this.remember(); this.cancelPresses(); ++this.epoch;
        this.editorId = this.detailId = undefined;
        const cached = this.remembered.get(view.id); this.page = cached?.page ?? 0; this.focusId = cached?.focus;
      }
      this.view = view;
      next = projectImmersiveView(view, this.page, this.editorId, this.detailId);
    } else next = this.projectLegacy();
    this.page = next.page;
    this.dirty ||= projectionChanged(this.projection, next);
    this.projection = next;
    if (!this.focusId || !next.targets.some(target => target.id === this.focusId)) this.focusId = next.targets[0]?.id;
    this.checkPrivateText();
    if (this.dirty) this.draw();
  }
  handle(step: number, confirm: boolean): void {
    if (!this.open) return;
    this.refresh();
    const targets = this.projection?.targets ?? [];
    if (step && targets.length) {
      this.focusMode = 'stick'; this.pointerId = undefined;
      const index = targets.findIndex(target => target.id === this.focusId);
      this.focusId = targets[Math.max(0, Math.min(targets.length - 1, index + step))].id;
      this.dirty = true;
    }
    if (confirm && this.focusId) this.activate(this.focusId, .5);
    this.refresh();
  }
  testRay(ray: Ray): Hit | undefined { return this.hitTest(ray); }
  point(ray: Ray): Hit | undefined {
    const hit = this.hitTest(ray);
    if (this.open && !hit && this.pointerId) { this.pointerId = undefined; this.dirty = true; }
    if (this.open && hit) {
      if (this.pointerId !== hit.id) this.dirty = true;
      this.pointerId = hit.id; this.focusId = hit.id; this.focusMode = 'pointer';
    }
    return hit;
  }
  start(source: XRInputSource, ray: Ray): void {
    this.refresh();
    const hit = this.hitTest(ray);
    const id = hit?.id ?? (this.open && this.focusMode === 'stick' ? this.focusId : undefined);
    if (id) { this.captures.set(source, { id, epoch: this.epoch, invoked: false }); this.dirty = true; }
  }
  select(source: XRInputSource, ray: Ray): boolean {
    this.refresh();
    const captured = this.captures.get(source);
    const hit = this.hitTest(ray);
    const id = hit?.id ?? (this.open && this.focusMode === 'stick' ? this.focusId : undefined);
    if (!captured || captured.invoked || captured.epoch !== this.epoch || id !== captured.id) return false;
    captured.invoked = true;
    if (id === 'ui.open') return true;
    if (id) this.activate(id, hit?.fraction ?? .5);
    this.refresh();
    return false;
  }
  end(source: XRInputSource): void { this.removeSource(source); }

  showHint(viewer: PerspectiveCamera, hint: string): void {
    this.launcher.mesh.visible = !this.open;
    if (!this.open) { this.placeFacing(this.launcher.mesh, viewer, -.69); this.observe('update'); }
    this.notice.mesh.visible = Boolean(hint && !this.open);
    if (!this.notice.mesh.visible) return;
    this.placeFacing(this.notice.mesh, viewer, -.49);
    if (hint === this.hint) return;
    this.hint = hint; background(this.notice.context, WIDTH, 144);
    text(this.notice.context, hint, 30, 43, WIDTH - 60, 38, 2);
    this.notice.texture.needsUpdate = true;
  }
  /** Safe geometry/timing only. No labels, values, sensitive text, or fingerprints. */
  diagnostics() {
    return { open: this.open, viewId: this.projection?.viewId, viewRevision: this.projection?.viewRevision,
      worldRevision: this.projection?.worldRevision, page: this.page, pages: this.projection?.pages ?? 1,
      focusId: this.focusId, epoch: this.epoch, drawCount: this.drawCount, drawMs: this.drawMs,
      textureVersion: this.panel.texture.version, uploadedVersion: this.uploadedVersion, uploadSubmittedAt: this.uploadSubmittedAt, mainDraws: this.mainDraws, mainEyeDraws: [...this.mainEyeDraws], lastDrawAt: this.lastDrawTick,
      panel: { width: IMMERSIVE_LAYOUT.worldWidth, height: IMMERSIVE_LAYOUT.worldWidth * HEIGHT / WIDTH,
        matrix: [...this.panel.mesh.matrixWorld.elements] },
      launcher: { matrix: [...this.launcher.mesh.matrixWorld.elements], width: .55, height: .55 * 112 / 384 },
      targets: this.projection?.targets.map(target => ({ id: target.id, rect: target.rect,
        enabled: target.availability.enabled, reasonCode: !target.availability.enabled ? target.availability.reason.code : undefined,
        selected: target.selected, busy: target.busy })) ?? [] };
  }
  dispose(): void { this.close(); this.keyboard.close(); this.panel.dispose(); this.notice.dispose(); this.launcher.dispose(); }

  private hitTest(ray: Ray): Hit | undefined {
    const surface = this.open ? this.panel : this.launcher;
    if (!surface.mesh.visible) return;
    surface.mesh.updateWorldMatrix(true, false);
    this.localRay.copy(ray).applyMatrix4(this.inverse.copy(surface.mesh.matrixWorld).invert());
    if (this.localRay.direction.z >= -0.000001) return;
    const t = -this.localRay.origin.z / this.localRay.direction.z;
    if (t < 0) return;
    this.localRay.at(t, this.localPoint);
    const worldWidth = surface.mesh.geometry.parameters.width, worldHeight = surface.mesh.geometry.parameters.height;
    const x = (this.localPoint.x / worldWidth + .5) * surface.canvas.width;
    const y = (.5 - this.localPoint.y / worldHeight) * surface.canvas.height;
    if (x < 0 || y < 0 || x > surface.canvas.width || y > surface.canvas.height) return;
    const target = this.open ? this.projection?.targets.find(({ rect }) => x >= rect.x && y >= rect.y && x <= rect.x + rect.width && y <= rect.y + rect.height) : undefined;
    if (this.open && !target) return;
    this.worldPoint.copy(this.localPoint).applyMatrix4(surface.mesh.matrixWorld);
    return { id: target?.id ?? 'ui.open', fraction: target ? (x - target.rect.x) / target.rect.width : .5,
      distance: ray.origin.distanceTo(this.worldPoint) };
  }
  private activate(id: string, fraction: number): void {
    const target = this.projection?.targets.find(item => item.id === id);
    if (!target) return;
    const action = target.action;
    if (!target.availability.enabled && action.kind !== 'detail') {
      this.feedback = target.availability.reason.message; this.dirty = true; return;
    }
    this.feedback = '';
    if (action.kind === 'back') {
      if (this.editorId || this.detailId) {
        this.editorId = this.detailId = undefined;
        const cached = this.view ? this.remembered.get(this.view.id) : undefined;
        this.page = cached?.page ?? 0; this.focusId = cached?.focus;
      }
      else this.host?.back();
    } else if (action.kind === 'close') { this.host?.close(); this.close(); }
    else if (action.kind === 'exit') this.exit?.();
    else if (action.kind === 'previous' || action.kind === 'next') this.page += action.kind === 'next' ? 1 : -1;
    else if (action.kind === 'edit' || action.kind === 'detail') {
      this.remember(); this.editorId = action.kind === 'edit' ? action.commandId : undefined;
      this.detailId = action.kind === 'detail' ? action.commandId : undefined; this.page = 0;
    } else if (action.kind === 'recovery' && this.host && this.view) {
      const result = this.host.recover?.(action.commandId, immersiveInvocation(this.view, action.commandId));
      if (!result) this.feedback = '利用方法を通常画面で確認してください。';
      else if (result.kind === 'blocked') this.feedback = result.reason.message;
      else {
        // The shared host owns target resolution and route/focus state. Recovery
        // opens a method; a later, separate select performs an action.
        this.refresh();
        const view = this.host.readView();
        const index = view?.controls.findIndex(command => command.id === result.commandId) ?? -1;
        const command = index >= 0 ? view?.controls[index] : undefined;
        if (command) {
          this.detailId = undefined;
          const kind = command.semantics.kind;
          this.editorId = kind === 'choice' || kind === 'range' || kind === 'color' ? command.id : undefined;
          this.page = this.editorId ? 0 : Math.floor(index / IMMERSIVE_LAYOUT.rowsPerPage);
          this.focusId = command.id;
        }
      }
    } else if (action.kind === 'text') {
      const input = this.host?.textInputForCommand?.(action.commandId);
      if (!input || !this.session || !this.keyboard.open(this.session, input, () => { this.dirty = true; })) {
        this.host?.prepareBrowser?.('connection-code');
        this.feedback = '通常画面で入力を準備し、同じ視聴操作へ戻れます。';
      }
    } else if (action.kind === 'text-submit' && this.host && this.view) {
      const input = this.host.textInputForCommand?.(action.commandId);
      if (!input) { this.feedback = '入力欄を通常画面で開いてください。'; this.dirty = true; return; }
      // The live field is the sole draft. Read it only in this explicit submit
      // handler, never in a target/snapshot/diagnostic object.
      const result = this.host.invoke(action.commandId, input.value, immersiveInvocation(this.view, action.commandId));
      if (result.kind === 'blocked') this.feedback = result.reason.message;
      else {
        input.value = '';
        const command = this.sensitiveCommand(action.commandId); command?.clearSensitive?.();
        if (result.completion) void result.completion.catch(() => { this.feedback = '入力を送信できませんでした。状態を確認してください。'; this.dirty = true; });
      }
    } else if ((action.kind === 'command' || action.kind === 'range') && this.host && this.view) {
      let value = action.kind === 'command' ? action.value : undefined;
      if (action.kind === 'range') {
        const command = this.view.controls.find(item => item.id === action.commandId);
        if (!command) return;
        const state = command.read();
        if (action.channel !== undefined) {
          const old = colorChannels(state.value)[action.channel];
          value = channelColor(state.value, action.channel, action.delta === undefined ? fraction * 255 : old + action.delta);
        } else if (command.semantics.kind === 'range') {
          const { min, max, step } = command.semantics;
          value = clampRange(action.delta === undefined ? min + fraction * (max - min) : Number(state.value ?? min) + action.delta, min, max, step);
        }
      }
      const result = this.host.invoke(action.commandId, value, immersiveInvocation(this.view, action.commandId));
      if (result.kind === 'blocked') this.feedback = result.reason.message;
      else if (result.completion) void result.completion.catch(() => {
        this.feedback = '操作を完了できませんでした。状態を確認して再試行してください。'; this.dirty = true;
      });
    } else if (action.kind === 'command' && action.commandId.startsWith('legacy.')) {
      const item = this.legacyItems[Number(action.commandId.slice(7))];
      if (item?.enabled?.() !== false) item?.invoke?.();
    }
    ++this.epoch; this.cancelPresses(); this.dirty = true;
  }
  private remember(): void {
    if (this.view && !this.editorId && !this.detailId) this.remembered.set(this.view.id, { page: this.page, focus: this.focusId });
  }
  private place(viewer: PerspectiveCamera): void { this.placeFacing(this.panel.mesh, viewer, -.12); }
  private placeFacing(mesh: Mesh, viewer: PerspectiveCamera, y: number): void {
    this.rotation.setFromQuaternion(viewer.quaternion, 'YXZ'); this.rotation.x = this.rotation.z = 0;
    mesh.rotation.copy(this.rotation); this.offset.set(0, y, -IMMERSIVE_LAYOUT.distance).applyEuler(this.rotation);
    mesh.position.copy(viewer.position).add(this.offset); mesh.updateMatrixWorld();
  }
  private projectLegacy(): ImmersiveProjection {
    const pages = Math.max(1, Math.ceil(this.legacyItems.length / 4)); this.page = Math.max(0, Math.min(pages - 1, this.page));
    const rows = this.legacyItems.slice(this.page * 4, this.page * 4 + 4).map((item, index) => ({
      id: `legacy.${this.page * 4 + index}`, label: typeof item.label === 'string' ? item.label : item.label(), detail: '', output: !item.invoke, sensitive: false,
      rect: { x: 32, y: 176 + index * 132, width: 1216, height: 120 },
    }));
    const targets: ImmersiveTarget[] = rows.filter(row => !row.output).map(row => ({ ...row,
      availability: this.legacyItems[Number(row.id.slice(7))].enabled?.() === false
        ? { enabled: false, reason: { code: 'UNAVAILABLE', message: 'この操作は現在利用できません。' } } : { enabled: true },
      action: { kind: 'command', commandId: row.id },
    }));
    targets.push(...(['previous', 'next', 'close', 'exit'] as const).map((kind, index): ImmersiveTarget => ({
      id: `ui.${kind}`, label: ['前のページ', '次のページ', '探索へ戻る', 'VRを終了'][index],
      availability: { enabled: true }, rect: { x: 32 + index * 308, y: 836, width: 292, height: 92 }, action: { kind },
    })));
    return { viewId: 'legacy', viewRevision: this.epoch, worldRevision: 0, title: this.legacyTitle,
      breadcrumb: [], rows, targets, status: '', page: this.page, pages };
  }
  private sensitiveCommand(rowId: string): Extract<UICommand, { semantics: { kind: 'text'; sensitive: true } }> | undefined {
    const command = this.view?.controls.find(item => item.id === rowId);
    return command?.semantics.kind === 'text' && command.semantics.sensitive ? command as Extract<UICommand, { semantics: { kind: 'text'; sensitive: true } }> : undefined;
  }
  private checkPrivateText(): void {
    for (const row of this.projection?.rows ?? []) {
      if (!row.sensitive) continue;
      const value = this.sensitiveCommand(row.id)?.readSensitiveForUI?.() ?? '';
      // UI-local change detection only; never exported by diagnostics/projection.
      let a = 2166136261, b = 5381;
      for (const point of value) { const code = point.codePointAt(0)!; a = Math.imul(a ^ code, 16777619); b = Math.imul(b, 33) ^ code; }
      const key = `${value.length}:${a}:${b}`;
      if (key !== this.privateTextFingerprints.get(row.id)) { this.privateTextFingerprints.set(row.id, key); this.dirty = true; }
    }
  }
  private observe(phase: 'update' | 'draw'): void {
    // Tests opt in on their canvas before construction. Normal rendering does
    // not allocate diagnostic snapshots or dispatch observation events.
    if (this.panel.canvas.hasAttribute('data-xr-observe')) this.panel.canvas.dispatchEvent(
      new CustomEvent('lumen-xr-menu-observation', { detail: { phase, ...this.diagnostics() } }));
  }
  private draw(): void {
    const projection = this.projection;
    if (!projection) return;
    const started = performance.now(), context = this.panel.context;
    background(context, WIDTH, HEIGHT);
    text(context, projection.title, 32, 52, 1050, 48, 1);
    text(context, `${projection.page + 1} / ${projection.pages}`, 1110, 52, 140, 30, 1, MUTED);
    text(context, projection.breadcrumb.join(' › '), 32, 112, 1216, 28, 2, MUTED);
    for (const row of projection.rows) {
      const target = projection.targets.find(item => item.id === row.id);
      const activeFocus = this.focusMode === 'pointer' ? this.pointerId : this.focusId;
      const focused = activeFocus === row.id;
      const pressed = [...this.captures.values()].some(capture => capture.id === row.id && !capture.invoked);
      context.fillStyle = row.output ? '#163233' : pressed ? '#e0f6ed' : focused ? '#c8eddf' : '#234344';
      context.beginPath(); context.roundRect(row.rect.x, row.rect.y, row.rect.width, row.rect.height, 14); context.fill();
      const color = focused && !row.output ? INK : target && !target.availability.enabled ? '#a4bbb4' : WHITE;
      const isRange = projection.targets.some(item => item.action.kind === 'range' && item.rect.y === row.rect.y + 12);
      if (isRange) {
        text(context, row.label, row.rect.x + 150, row.rect.y + 34, 900, 44, 1, color);
        text(context, row.detail, row.rect.x + 150, row.rect.y + 82, 900, 26, 1, focused ? INK : MUTED);
      } else {
        text(context, `${target?.selected ? '✓ ' : ''}${row.label}`, row.rect.x + 24, row.rect.y + 26, row.rect.width - 48, 48, 2, color);
        const value = row.sensitive ? this.sensitiveCommand(row.id)?.readSensitiveForUI?.() ?? '' : row.detail;
        text(context, value, row.rect.x + 24, row.rect.y + 118, row.rect.width - 48, 28, 1, focused ? INK : MUTED);
      }
    }
    for (const target of projection.targets) {
      if (target.rect.y < 800 && target.action.kind !== 'range' && target.action.kind !== 'text-submit') continue;
      const focused = target.id === (this.focusMode === 'pointer' ? this.pointerId : this.focusId);
      if (target.action.kind === 'range' && target.action.delta === undefined) {
        context.strokeStyle = focused ? '#c8eddf' : '#83aba5'; context.lineWidth = 6;
        const trackY = target.rect.y + 100;
        context.beginPath(); context.moveTo(target.rect.x + 24, trackY);
        context.lineTo(target.rect.x + target.rect.width - 24, trackY); context.stroke();
        const row = projection.rows.find(item => item.id === target.id);
        const fraction = Math.max(0, Math.min(1, row?.rangeFraction ?? 0));
        context.fillStyle = '#c8eddf'; context.beginPath();
        context.arc(target.rect.x + 24 + fraction * (target.rect.width - 48), trackY, 12, 0, Math.PI * 2); context.fill();
        continue;
      }
      context.fillStyle = focused ? '#c8eddf' : '#234344'; context.beginPath();
      context.roundRect(target.rect.x, target.rect.y, target.rect.width, target.rect.height, 12); context.fill();
      text(context, target.action.kind === 'range' && target.action.delta === undefined ? '位置で調整' : target.label,
        target.rect.x + 16, target.rect.y + 27, target.rect.width - 32, target.action.kind === 'range' ? 30 : 34, 2, focused ? INK : MUTED);
    }
    const focused = projection.targets.find(target => target.id === this.focusId);
    const status = this.feedback || (focused && !focused.availability.enabled ? focused.availability.reason.message : '') || projection.status;
    text(context, status || 'スティックで選択・トリガーで決定 ／ ポインターでも操作できます', 32, 764, 1216, 32, 2, MUTED);
    this.panel.texture.needsUpdate = true; this.dirty = false; ++this.drawCount; this.drawMs = performance.now() - started;
    this.observe('update');
  }
}
