"use client";

import { X } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore, useId, type ReactNode } from "react";
import { Notice, type Tone } from "./ui";

/**
 * Modal and drawer share one native dialog: focus stays inside, Escape closes,
 * and focus returns to the control that opened it. Mount to open.
 */
export function Overlay({ kind = "modal", title, onClose, locked = false, children, alert, footer }: {
  kind?: "modal" | "drawer"; title: string; onClose: () => void;
  /** While a wallet request is open, closing would hide its outcome. */
  locked?: boolean; children: ReactNode;
  /** Stays in view above the buttons, however long the content is. */
  alert?: ReactNode; footer?: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  return (
    <dialog
      ref={dialog} className={kind} aria-labelledby={id} onClose={onClose}
      onCancel={(event) => locked && event.preventDefault()}
      onClick={(event) => event.target === event.currentTarget && !locked && dialog.current?.close()}
    >
      <div className="modal-head">
        <h2 id={id} className="surface-title">{title}</h2>
        <button type="button" className="icon-btn" disabled={locked} onClick={() => dialog.current?.close()}>
          <X aria-hidden /><span className="sr-only">Close</span>
        </button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot" aria-live="polite">{alert}<div className="modal-actions">{footer}</div></div>}
    </dialog>
  );
}

// --------------------------------------------------------------------- toasts

interface Toast {
  id: number;
  tone: Exclude<Tone, "neutral">;
  title: string;
  text?: string;
}
let toasts: Toast[] = [];
let count = 0;
const none: Toast[] = [];
const listeners = new Set<() => void>();
const publish = (next: Toast[]) => {
  toasts = next;
  listeners.forEach((notify) => notify());
};
const dismiss = (id: number) => publish(toasts.filter((toast) => toast.id !== id));

export function notify(toast: Omit<Toast, "id">) {
  const id = ++count;
  publish([...toasts, { ...toast, id }].slice(-3));
  setTimeout(() => dismiss(id), 6_000);
}

export function ToastNotifications() {
  const shown = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => toasts,
    () => none,
  );
  return (
    <div className="toasts" role="status" aria-live="polite">
      {shown.map(({ id, tone, title, text }) => (
        <div key={id} className="toast surface">
          <Notice
            tone={tone} title={title}
            action={<button type="button" className="copy" onClick={() => dismiss(id)}><X aria-hidden /><span className="sr-only">Dismiss</span></button>}
          >
            {text}
          </Notice>
        </div>
      ))}
    </div>
  );
}
