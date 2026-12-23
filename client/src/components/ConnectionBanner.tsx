import type { ConnectionStatus } from '../hooks/useConnection';

interface ConnectionBannerProps {
  status: ConnectionStatus;
}

export function ConnectionBanner({ status }: ConnectionBannerProps) {
  if (status === 'connected' || status === 'connecting') {
    return null;
  }

  const label =
    status === 'offline'
      ? 'Нет соединения. Сообщения отправятся при подключении'
      : 'Нет соединения. Переподключаемся…';

  return (
    <div
      role="status"
      aria-live="polite"
      className="shrink-0 bg-warning-bg border-b border-warning-border px-3 py-2 flex items-center gap-2 text-warning-text"
    >
      <svg
        className="shrink-0 w-4 h-4"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
      <span className="text-[13px] leading-[18px] font-medium">{label}</span>
    </div>
  );
}
