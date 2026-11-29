'use client';

/**
 * In-app confirm and notice dialogs: the replacement for the browser's confirm() and alert() in customer
 * flows (Agent 4, 2026-11-29). Native pop-ups block automated tests, cannot be styled and read like an error.
 *
 *   if (!(await confirmDialog({ title: 'Archive this capability?', confirmLabel: 'Archive', danger: true }))) return;
 *   await noticeDialog({ title: "Couldn't save", message: err.message });
 *
 * Imperative on purpose: each call mounts its own small React root on document.body, so it works on every
 * page that uses these components (/app, /mcp/account, /briefings, the planner) without a provider in each
 * page tree. Inside /app, prefer the existing toast (useToast) for errors that need no answer; use
 * noticeDialog where there is no toast host.
 *
 * Accessible: role="alertdialog", aria-modal, labelled and described. Focus moves in, is trapped
 * (Tab / Shift+Tab), and returns to the element that opened it. Esc cancels. A DESTRUCTIVE dialog (danger)
 * starts on the safe button, so an early Enter never deletes; other dialogs start on the primary button.
 */
import { useEffect, useId, useRef } from 'react';
import { createRoot } from 'react-dom/client';

export interface ConfirmOptions {
  title: string;
  message?: string;
  /** Primary button. Default "OK". Name the action: "Archive", "Remove", "Revoke key". */
  confirmLabel?: string;
  /** Default "Cancel". Prefer a plain "Keep it" style label on destructive dialogs. */
  cancelLabel?: string;
  /** Destructive: red primary button and focus on the safe button. */
  danger?: boolean;
  /** One button only (a notice). */
  hideCancel?: boolean;
}

export function ConfirmDialog({ title, message, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false, hideCancel = false, onClose }: ConfirmOptions & { onClose: (ok: boolean) => void }) {
  const id = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const okRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    (danger && cancelRef.current ? cancelRef.current : okRef.current)?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(false); return; }
      if (e.key !== 'Tab' || !boxRef.current) return;
      const f = Array.from(boxRef.current.querySelectorAll<HTMLElement>('button'));
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1], a = document.activeElement;
      if (e.shiftKey && (a === first || !boxRef.current.contains(a))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (a === last || !boxRef.current.contains(a))) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      try { opener?.focus?.(); } catch { /* opener gone */ }
    };
  }, [danger, onClose]);

  return (
    <div
      className="fixed inset-0 z-[2147483000] flex items-center justify-center bg-black/60 p-4"
      onMouseDown={(e) => { if (e.target === e.currentTarget && !hideCancel) onClose(false); }}
      data-testid="confirm-dialog-overlay"
    >
      <div
        ref={boxRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-t`}
        aria-describedby={message ? `${id}-m` : undefined}
        className="w-full max-w-sm rounded-2xl border border-hairline bg-ground p-5 shadow-2xl"
      >
        <h2 id={`${id}-t`} className="text-base font-semibold text-ink">{title}</h2>
        {message ? <p id={`${id}-m`} className="mt-2 whitespace-pre-line text-sm leading-relaxed text-ink-soft">{message}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          {!hideCancel && (
            <button
              ref={cancelRef}
              type="button"
              onClick={() => onClose(false)}
              className="min-h-[40px] rounded-lg border border-hairline px-4 text-sm font-medium text-ink hover:bg-surface focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {cancelLabel}
            </button>
          )}
          <button
            ref={okRef}
            type="button"
            onClick={() => onClose(true)}
            className={`min-h-[40px] rounded-lg px-4 text-sm font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${danger ? 'bg-crit hover:brightness-110' : 'bg-accent hover:bg-accent-hover'}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Mounts one dialog on document.body and resolves when it closes. Server-side (no document) resolves `fallback`. */
function mount(opts: ConfirmOptions, fallback: boolean): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(fallback);
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.setAttribute('data-confirm-dialog-host', '');
    document.body.appendChild(host);
    const root = createRoot(host);
    let done = false;
    const close = (ok: boolean) => {
      if (done) return;
      done = true;
      root.unmount();
      host.remove();
      resolve(ok);
    };
    root.render(<ConfirmDialog {...opts} onClose={close} />);
  });
}

/** Ask a yes/no question in-page. Resolves true only when the primary button is chosen. */
export function confirmDialog(opts: ConfirmOptions): Promise<boolean> {
  return mount(opts, false);
}

/** Tell the person something that needs no answer (one OK button). */
export async function noticeDialog(opts: Omit<ConfirmOptions, 'hideCancel' | 'danger' | 'cancelLabel'>): Promise<void> {
  await mount({ confirmLabel: 'OK', ...opts, hideCancel: true }, true);
}
