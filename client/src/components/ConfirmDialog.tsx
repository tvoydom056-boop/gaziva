import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  danger?: boolean;
  errorText?: string | null;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Отмена',
  danger = false,
  errorText = null,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const confirmRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) {
      setBusy(false);
      return;
    }
    const timer = window.setTimeout(() => confirmRef.current?.focus(), 0);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, busy, onClose]);

  if (!open || typeof document === 'undefined') return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[80] bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4 animate-pop-in"
      onMouseDown={() => {
        if (!busy) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby="confirm-dialog-desc"
        data-testid="confirm-dialog"
        onMouseDown={(e) => e.stopPropagation()}
        className="w-full max-w-[380px] rounded-2xl bg-surface border border-border-default shadow-[0_18px_48px_rgba(0,0,0,0.65)] p-5"
      >
        <h2
          id="confirm-dialog-title"
          className="text-[16px] leading-[22px] font-semibold text-text-primary"
        >
          {title}
        </h2>
        <p
          id="confirm-dialog-desc"
          className="mt-2 text-[14px] leading-[20px] text-text-secondary"
        >
          {message}
        </p>
        {errorText && (
          <p role="alert" className="mt-2.5 text-[13px] text-danger-text">
            {errorText}
          </p>
        )}
        <div className="mt-5 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="min-h-10 px-4 rounded-xl bg-surface-elevated hover:bg-canvas border border-border-default text-[14px] font-medium text-text-primary disabled:opacity-50 transition-colors cursor-pointer"
          >
            {cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            disabled={busy}
            onClick={() => void handleConfirm()}
            data-testid="confirm-dialog-accept"
            className={`min-h-10 px-4 rounded-xl text-[14px] font-semibold text-white disabled:opacity-50 transition-colors cursor-pointer ${
              danger
                ? 'bg-danger-solid hover:opacity-90'
                : 'bg-accent-solid hover:bg-accent-hover'
            }`}
          >
            {busy ? 'Подождите…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
