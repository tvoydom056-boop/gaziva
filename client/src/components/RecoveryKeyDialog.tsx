import { useState, type FormEvent } from 'react';
import type { RestoreResult } from '../matrix/crypto';

interface RecoveryKeyDialogProps {
  open: boolean;
  onClose: () => void;
  onRestore: (recoveryKey: string) => Promise<RestoreResult>;
}

export function RecoveryKeyDialog({
  open,
  onClose,
  onRestore,
}: RecoveryKeyDialogProps) {
  const [keyInput, setKeyInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RestoreResult | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim() || submitting) return;

    setSubmitting(true);
    setError(null);
    try {
      const res = await onRestore(keyInput);
      setResult(res);
      setKeyInput('');
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось проверить ключ восстановления',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-outer/80 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recovery-dialog-title"
    >
      <div className="w-full max-w-[400px] bg-surface border border-border-default rounded-2xl p-5 shadow-[0_16px_48px_rgba(0,0,0,0.65)]">
        <div className="flex items-center justify-between gap-2">
          <h2
            id="recovery-dialog-title"
            className="text-[18px] leading-[24px] font-semibold text-text-primary"
          >
            Ключ восстановления
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть окно"
            className="min-w-11 min-h-11 -mr-2 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
          >
            <svg
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              aria-hidden="true"
            >
              <path d="M18 6 6 18M6 6l12 12" />
            </svg>
          </button>
        </div>

        <p className="mt-2 text-[13px] leading-[18px] text-text-secondary">
          Введите ключ восстановления, чтобы подтвердить это устройство и расшифровать
          старые сообщения из резервной копии.
        </p>

        {result ? (
          <div className="mt-4 space-y-4">
            <div className="p-3.5 rounded-xl bg-surface-elevated border border-border-default">
              <p className="text-[14px] leading-[20px] font-medium text-online">
                Ключи успешно восстановлены
              </p>
              <p className="mt-1 text-[13px] leading-[18px] text-text-secondary">
                {result.total > 0
                  ? `Импортировано ключей сессий: ${result.imported} из ${result.total}.`
                  : 'Устройство подтверждено, резервная копия ключей активна.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setResult(null);
                onClose();
              }}
              className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold transition-colors cursor-pointer"
            >
              Готово
            </button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
            <div>
              <label
                htmlFor="recovery-dialog-input"
                className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
              >
                Ключ восстановления
              </label>
              <textarea
                id="recovery-dialog-input"
                rows={3}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="EsTc 5n2B 9xKp …"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-border-default font-mono text-[16px] leading-[22px] tracking-[0.04em] text-text-primary placeholder:text-text-muted resize-none focus:border-border-focus"
              />
            </div>

            {error && (
              <p
                role="alert"
                className="p-2.5 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-[13px] leading-[18px]"
              >
                {error}
              </p>
            )}

            <div className="flex gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="flex-1 h-12 rounded-xl bg-surface-elevated border border-border-default text-text-secondary hover:text-text-primary text-[15px] font-medium transition-colors cursor-pointer"
              >
                Отмена
              </button>
              <button
                type="submit"
                disabled={submitting || !keyInput.trim()}
                className="flex-1 h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
              >
                {submitting ? 'Проверяем…' : 'Восстановить'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
