import { render } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { Button } from './button.js';

export interface ConfirmOptions {
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
}

interface ConfirmDialogProps extends ConfirmOptions {
  // Called once, with true for the confirm button. Escape, Cancel and
  // closing the dialog any other way give false.
  onDone(confirmed: boolean): void;
}

// A styled replacement for window.confirm() on a native <dialog>, open as
// soon as it is on the page.
export function ConfirmDialog({
  message,
  confirmLabel,
  cancelLabel = 'Cancel',
  onDone,
}: ConfirmDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const confirmed = useRef(false);
  useLayoutEffect(() => {
    dialog.current?.showModal();
    // The safe choice has focus, so Enter doesn't delete anything.
    cancel.current?.focus();
  }, []);
  const close = (yes: boolean) => {
    confirmed.current = yes;
    dialog.current?.close();
  };
  return (
    <dialog
      ref={dialog}
      class="confirm-dialog"
      onClose={() => onDone(confirmed.current)}
    >
      <p class="confirm-dialog__message">{message}</p>
      <div class="confirm-dialog__actions">
        <Button ref={cancel} onClick={() => close(false)}>
          {cancelLabel}
        </Button>
        <Button variant="danger" onClick={() => close(true)}>
          {confirmLabel}
        </Button>
      </div>
    </dialog>
  );
}

// Shows a ConfirmDialog in parent until it is answered, then removes it.
// Resolves true when confirmed.
export function confirmDialog(
  parent: HTMLElement,
  options: ConfirmOptions,
): Promise<boolean> {
  return new Promise((resolve) => {
    // A modal dialog is drawn in the top layer, so its host takes no space.
    const host = document.createElement('div');
    parent.append(host);
    const onDone = (confirmed: boolean) => {
      render(null, host);
      host.remove();
      resolve(confirmed);
    };
    render(<ConfirmDialog {...options} onDone={onDone} />, host);
  });
}
