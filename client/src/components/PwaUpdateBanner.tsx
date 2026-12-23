interface PwaUpdateBannerProps {
  onUpdate: () => void;
  onDismiss: () => void;
}

export function PwaUpdateBanner({ onUpdate, onDismiss }: PwaUpdateBannerProps) {
  return (
    <div
      role="status"
      className="shrink-0 bg-surface-elevated border-b border-border-default px-3 py-1.5 flex items-center justify-between gap-2"
    >
      <p className="text-[13px] leading-[18px] font-medium text-text-primary min-w-0">
        Доступна новая версия Gaziva
      </p>
      <div className="shrink-0 flex items-center gap-1">
        <button
          type="button"
          onClick={onUpdate}
          className="min-h-11 px-3 rounded-lg text-[13px] leading-[18px] font-semibold text-accent-text hover:bg-surface active:bg-canvas transition-colors cursor-pointer"
        >
          Обновить
        </button>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Скрыть уведомление об обновлении"
          className="min-w-11 min-h-11 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface transition-colors cursor-pointer"
        >
          <svg
            className="w-4 h-4"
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
    </div>
  );
}
