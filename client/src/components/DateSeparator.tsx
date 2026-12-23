interface DateSeparatorProps {
  label: string;
}

export function DateSeparator({ label }: DateSeparatorProps) {
  return (
    <div className="mt-4 mb-3 flex justify-center select-none" role="separator">
      <span className="px-3 py-1 rounded-full bg-surface border border-border-subtle text-text-secondary text-[12px] leading-[16px] font-medium tabular-nums">
        {label}
      </span>
    </div>
  );
}
