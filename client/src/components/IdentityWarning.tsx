import { useState } from 'react';

interface IdentityWarningProps {
  partnerName: string;
  onApprove: () => Promise<void>;
}

export function IdentityWarning({ partnerName, onApprove }: IdentityWarningProps) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConfirm = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await onApprove();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось подтвердить новые ключи',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="alert"
      className="shrink-0 bg-danger-bg border-b border-danger-border px-3 py-2.5 flex flex-col gap-2"
    >
      <div className="flex items-start gap-2.5">
        <svg
          className="shrink-0 w-5 h-5 text-danger-text mt-0.5"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
          <line x1="12" y1="8" x2="12" y2="12" />
          <line x1="12" y1="16" x2="12.01" y2="16" />
        </svg>
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-[18px] font-medium text-danger-text">
            Ключи собеседника ({partnerName}) изменились. Убедитесь по другому каналу,
            что это действительно он. Отправка сообщений приостановлена.
          </p>
          {error && (
            <p className="mt-1 text-[12px] leading-[16px] text-danger-text">{error}</p>
          )}
        </div>
      </div>
      <div className="flex justify-end">
        <button
          type="button"
          disabled={submitting}
          onClick={() => void handleConfirm()}
          className="min-h-11 px-4 rounded-xl bg-danger-solid text-text-primary text-[13px] leading-[18px] font-semibold hover:brightness-110 active:brightness-95 disabled:opacity-50 transition cursor-pointer"
        >
          {submitting ? 'Подтверждаем…' : 'Подтвердить'}
        </button>
      </div>
    </div>
  );
}
