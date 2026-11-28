/** Focuses the existing live field; no additional code/token value is retained. */
export class ImmersiveTextInput {
  private cleanup?: () => void;

  open(session: XRSession, input: HTMLInputElement, invalidate: () => void): boolean {
    if (!('isSystemKeyboardSupported' in session) || session.isSystemKeyboardSupported !== true || !input.isConnected) return false;
    this.close();
    const parent = input.parentNode;
    const next = input.nextSibling;
    const style = input.getAttribute('style');
    const hidden = input.hidden;
    // A hidden ancestor cannot receive focus. Move the same field temporarily;
    // its domain input handler remains attached and remains the sole writer.
    input.hidden = false;
    input.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none;';
    document.body.append(input);
    const onEnd = () => this.close();
    const onBlur = () => { invalidate(); this.close(); };
    input.addEventListener('input', invalidate);
    input.addEventListener('blur', onBlur);
    session.addEventListener('end', onEnd);
    this.cleanup = () => {
      input.removeEventListener('input', invalidate);
      input.removeEventListener('blur', onBlur);
      session.removeEventListener('end', onEnd);
      input.hidden = hidden;
      if (style === null) input.removeAttribute('style'); else input.setAttribute('style', style);
      if (parent?.isConnected) parent.insertBefore(input, next?.parentNode === parent ? next : null);
      else input.remove();
    };
    input.focus({ preventScroll: true });
    const focused = document.activeElement === input;
    if (!focused) this.close();
    return focused;
  }

  close(): void {
    const cleanup = this.cleanup;
    this.cleanup = undefined;
    cleanup?.();
  }
}
