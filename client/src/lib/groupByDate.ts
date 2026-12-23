export interface TimestampedItem {
  id: string;
  senderId: string;
  timestamp: number;
}

export interface DateGroup<T extends TimestampedItem> {
  dateKey: string;
  label: string;
  items: T[];
}

export interface GroupByDateOptions {
  now?: Date;
  timeZone?: string;
}

const SERIES_GAP_MS = 5 * 60 * 1000;

interface DateParts {
  year: number;
  month: number;
  day: number;
}

function getDateParts(date: Date, timeZone?: string): DateParts {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  });
  const parts = formatter.formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year')?.value ?? date.getFullYear());
  const month = Number(parts.find((p) => p.type === 'month')?.value ?? date.getMonth() + 1);
  const day = Number(parts.find((p) => p.type === 'day')?.value ?? date.getDate());
  return { year, month, day };
}

export function toDateKey(timestamp: number, timeZone?: string): string {
  const { year, month, day } = getDateParts(new Date(timestamp), timeZone);
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function dayOrdinal(parts: DateParts): number {
  return Math.floor(Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000);
}

export function formatDateLabel(
  timestamp: number,
  options: GroupByDateOptions = {},
): string {
  const now = options.now ?? new Date();
  const timeZone = options.timeZone;

  const targetDate = new Date(timestamp);
  const targetParts = getDateParts(targetDate, timeZone);
  const nowParts = getDateParts(now, timeZone);

  const diffDays = dayOrdinal(nowParts) - dayOrdinal(targetParts);
  if (diffDays === 0) {
    return 'Сегодня';
  }
  if (diffDays === 1) {
    return 'Вчера';
  }

  const sameYear = targetParts.year === nowParts.year;
  const formatted = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' }),
    ...(timeZone ? { timeZone } : {}),
  }).format(targetDate);

  // Remove trailing " г." that some ICU locales append to Russian dates with year
  return formatted.replace(/\s*г\.?$/, '');
}

export function formatMessageTime(timestamp: number, timeZone?: string): string {
  return new Intl.DateTimeFormat('ru-RU', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    ...(timeZone ? { timeZone } : {}),
  }).format(new Date(timestamp));
}

export function groupByDate<T extends TimestampedItem>(
  items: readonly T[],
  options: GroupByDateOptions = {},
): DateGroup<T>[] {
  const groups: DateGroup<T>[] = [];
  const byKey = new Map<string, DateGroup<T>>();

  for (const item of items) {
    const key = toDateKey(item.timestamp, options.timeZone);
    let group = byKey.get(key);
    if (!group) {
      group = {
        dateKey: key,
        label: formatDateLabel(item.timestamp, options),
        items: [],
      };
      byKey.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}

export function isSameMessageSeries(
  prev: TimestampedItem | undefined,
  curr: TimestampedItem,
  timeZone?: string,
): boolean {
  if (!prev) return false;
  if (prev.senderId !== curr.senderId) return false;
  if (curr.timestamp - prev.timestamp >= SERIES_GAP_MS) return false;
  return toDateKey(prev.timestamp, timeZone) === toDateKey(curr.timestamp, timeZone);
}
