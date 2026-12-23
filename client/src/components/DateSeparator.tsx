interface DateSeparatorProps {
  label: string;
}

export function DateSeparator({ label }: DateSeparatorProps) {
  return (
    <div
      className="sticky top-2 z-10 mt-4 mb-3 flex justify-center select-none pointer-events-none"
      role="separator"
    >
      <span className="px-3 py-1 rounded-full bg-surface/90 backdrop-blur-md border border-border-subtle text-text-secondary text-[12px] leading-[16px] font-medium tabular-nums shadow-sm">
        {label}
      </span>
    </div>
  );
}
