import { formatMessageTime } from '../lib/groupByDate';
import type { TimelineMessage } from '../hooks/useTimeline';

interface MessageBubbleProps {
  message: TimelineMessage;
  isFirstInSeries: boolean;
  isLastInSeries: boolean;
  onRetry?: (message: TimelineMessage) => void;
  onOpenRecovery?: () => void;
}

function StatusGlyph({ status }: { status: TimelineMessage['status'] }) {
  if (!status) return null;

  if (status === 'sending') {
    return (
      <svg
        className="w-3.5 h-3.5 text-bubble-out-meta"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Отправляется"
      >
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15.5 14" />
      </svg>
    );
  }

  if (status === 'sent') {
    return (
      <svg
        className="w-3.5 h-3.5 text-bubble-out-meta"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Отправлено"
      >
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }

  if (status === 'read') {
    return (
      <svg
        className="w-4 h-3.5 text-bubble-out-read"
        viewBox="0 0 28 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Прочитано"
      >
        <polyline points="18 6 7 17 2 12" />
        <polyline points="26 6 15 17 12.5 14.5" />
      </svg>
    );
  }

  return (
    <svg
      className="w-3.5 h-3.5 text-danger-text"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Ошибка отправки"
    >
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="8" x2="12" y2="12.5" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

export function MessageBubble({
  message,
  isFirstInSeries,
  isLastInSeries,
  onRetry,
  onOpenRecovery,
}: MessageBubbleProps) {
  const timeLabel = formatMessageTime(message.timestamp);
  const topSpacing = isFirstInSeries ? 'mt-[10px]' : 'mt-[2px]';
  const alignClass = message.isOwn ? 'justify-end' : 'justify-start';
  const tailClass = isLastInSeries
    ? message.isOwn
      ? 'rounded-br-[4px]'
      : 'rounded-bl-[4px]'
    : '';

  if (message.isUndecryptable) {
    return (
      <div className={`flex ${alignClass} ${topSpacing} px-3`}>
        <div
          className={`max-w-[min(82%,440px)] md:max-w-[78%] px-3 py-2 rounded-2xl ${tailClass} bg-bubble-undecrypt border border-border-default text-text-secondary`}
          data-testid="message-bubble"
          data-status="undecryptable"
        >
          <div className="flex items-start gap-2">
            <svg
              className="shrink-0 w-4 h-4 text-text-muted mt-0.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            <div className="min-w-0">
              <p className="text-[14px] leading-[20px] text-text-secondary">
                Не удалось расшифровать сообщение
              </p>
              {onOpenRecovery && (
                <button
                  type="button"
                  onClick={onOpenRecovery}
                  className="mt-1 inline-flex items-center text-[13px] leading-[18px] font-medium text-accent-text hover:underline cursor-pointer"
                >
                  Ввести ключ восстановления в настройках
                </button>
              )}
            </div>
          </div>
          <div className="mt-1 flex items-center justify-end gap-1">
            <time className="text-[11px] leading-[14px] tabular-nums text-text-muted">
              {timeLabel}
            </time>
          </div>
        </div>
      </div>
    );
  }

  const isFailed = message.isOwn && message.status === 'failed';
  const bubbleColor = message.isOwn
    ? 'bg-bubble-out text-bubble-out-text'
    : 'bg-bubble-in text-text-primary border border-border-subtle/70';

  return (
    <div className={`flex items-end gap-1.5 ${alignClass} ${topSpacing} px-3`}>
      {isFailed && onRetry && (
        <button
          type="button"
          onClick={() => onRetry(message)}
          aria-label="Отправить повторно"
          title="Отправить повторно"
          className="shrink-0 min-w-11 min-h-11 rounded-full bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-text-primary transition-colors flex items-center justify-center cursor-pointer"
        >
          <svg
            className="w-4 h-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="23 4 23 10 17 10" />
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
          </svg>
        </button>
      )}

      <div
        className={`max-w-[min(82%,440px)] md:max-w-[78%] px-3 py-2 rounded-2xl ${tailClass} ${bubbleColor}`}
        data-testid="message-bubble"
        data-own={message.isOwn ? 'true' : 'false'}
        data-status={message.status ?? 'incoming'}
      >
        <p className="text-[15px] leading-[21px] font-normal whitespace-pre-wrap break-words select-text">
          {message.body}
        </p>

        <div className="mt-1 flex items-center justify-end gap-1.5">
          {isFailed && (
            <span className="text-[11px] leading-[14px] font-medium text-danger-text">
              Не отправлено
            </span>
          )}
          <time
            className={`text-[11px] leading-[14px] tabular-nums ${
              message.isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
            }`}
          >
            {timeLabel}
          </time>
          {message.isOwn && <StatusGlyph status={message.status} />}
        </div>
      </div>
    </div>
  );
}
