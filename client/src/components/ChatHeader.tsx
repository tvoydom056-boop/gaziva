interface ChatHeaderProps {
  partnerName: string;
  isOnline: boolean;
  statusText: string;
  isEncrypted?: boolean;
  onOpenSettings: () => void;
}

export function ChatHeader({
  partnerName,
  isOnline,
  statusText,
  isEncrypted = true,
  onOpenSettings,
}: ChatHeaderProps) {
  return (
    <header className="shrink-0 pt-safe bg-canvas border-b border-border-subtle">
      <div className="h-14 px-3 flex items-center justify-between gap-2">
        <div className="min-w-0 flex items-center gap-3">
          <div className="relative shrink-0 w-9 h-9 rounded-full bg-surface-elevated border border-border-default flex items-center justify-center">
            <span className="text-[15px] font-semibold text-accent-text select-none">
              {(partnerName.trim()[0] ?? 'G').toUpperCase()}
            </span>
            <span
              className={`absolute -bottom-0.5 -right-0.5 w-3 h-3 rounded-full border-2 border-canvas ${
                isOnline ? 'bg-online' : 'bg-text-muted'
              }`}
              aria-hidden="true"
            />
          </div>

          <div className="min-w-0 flex flex-col">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="text-[16px] leading-[20px] font-semibold text-text-primary truncate">
                {partnerName}
              </h1>
              {isEncrypted && (
                <svg
                  className="shrink-0 w-3.5 h-3.5 text-accent-text"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-label="Сквозное шифрование включено"
                >
                  <rect x="4" y="11" width="16" height="10" rx="2" />
                  <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                </svg>
              )}
            </div>
            <p
              className={`text-[12px] leading-[16px] font-normal truncate ${
                isOnline ? 'text-online' : 'text-text-secondary'
              }`}
            >
              {statusText}
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Настройки"
          className="shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated active:bg-surface transition-colors cursor-pointer"
        >
          <svg
            className="w-5 h-5"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </header>
  );
}
