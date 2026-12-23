interface ScrollToBottomProps {
  visible: boolean;
  unreadCount: number;
  onClick: () => void;
}

export function ScrollToBottom({
  visible,
  unreadCount,
  onClick,
}: ScrollToBottomProps) {
  if (!visible) return null;

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="К последним сообщениям"
      className="absolute right-3 bottom-3 z-10 min-w-11 min-h-11 rounded-full bg-surface-elevated border border-border-default text-text-primary shadow-[0_6px_20px_rgba(0,0,0,0.45)] hover:bg-surface active:scale-95 transition flex items-center justify-center cursor-pointer"
    >
      <svg
        className="w-5 h-5"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points="6 9 12 15 18 9" />
      </svg>
      {unreadCount > 0 && (
        <span className="absolute -top-1.5 -right-1 min-w-5 h-5 px-1.5 rounded-full bg-accent-solid text-text-primary text-[11px] leading-5 font-semibold tabular-nums text-center">
          {unreadCount > 99 ? '99+' : unreadCount}
        </span>
      )}
    </button>
  );
}
