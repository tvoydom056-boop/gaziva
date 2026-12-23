interface DateSeparatorProps {
  label: string;
}

export function DateSeparator({ label }: DateSeparatorProps) {
  return (
    <div
      className="sticky top-2 z-10 mt-4 mb-3 flex justify-center select-none pointer-events-none"
      role="separator"
    >
      <span className="px-3 py-0.5 rounded-full bg-[#0f1722]/80 border border-white/[0.06] text-text-secondary text-[12px] leading-[17px] font-medium tabular-nums">
        {label}
      </span>
    </div>
  );
}
