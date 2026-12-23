interface TypingIndicatorProps {
  visible: boolean;
}

export function TypingIndicator({ visible }: TypingIndicatorProps) {
  if (!visible) return null;

  return (
    <div
      className="px-3 pt-2 pb-1 flex items-center gap-2 text-text-secondary"
      aria-live="polite"
      data-testid="typing-indicator"
    >
      <div className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-full bg-surface border border-border-subtle">
        <span className="w-1.5 h-1.5 rounded-full bg-text-secondary animate-typing-dot" />
        <span className="w-1.5 h-1.5 rounded-full bg-text-secondary animate-typing-dot-2" />
        <span className="w-1.5 h-1.5 rounded-full bg-text-secondary animate-typing-dot-3" />
      </div>
      <span className="text-[12px] leading-[16px]">Печатает…</span>
    </div>
  );
}
