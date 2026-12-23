import { describe, expect, it } from 'vitest';
import {
  formatDateLabel,
  groupByDate,
  isSameMessageSeries,
  toDateKey,
} from '../../src/lib/groupByDate';

describe('groupByDate', () => {
  const tz = 'Europe/Moscow';
  const now = new Date('2026-03-15T12:00:00+03:00');

  it('separates messages across midnight in the configured timezone', () => {
    const items = [
      { id: '1', senderId: '@a:chat', timestamp: Date.parse('2026-03-14T23:58:00+03:00') },
      { id: '2', senderId: '@a:chat', timestamp: Date.parse('2026-03-15T00:01:00+03:00') },
    ];

    const groups = groupByDate(items, { now, timeZone: tz });
    expect(groups).toHaveLength(2);
    expect(groups[0]?.dateKey).toBe('2026-03-14');
    expect(groups[0]?.label).toBe('Вчера');
    expect(groups[1]?.dateKey).toBe('2026-03-15');
    expect(groups[1]?.label).toBe('Сегодня');
  });

  it('respects different timezones for the exact same UTC timestamp', () => {
    // 2026-03-14T22:30:00Z is 2026-03-15 01:30 in Moscow (+3), but 2026-03-14 18:30 in New York (-4)
    const utcTs = Date.parse('2026-03-14T22:30:00Z');
    expect(toDateKey(utcTs, 'Europe/Moscow')).toBe('2026-03-15');
    expect(toDateKey(utcTs, 'America/New_York')).toBe('2026-03-14');
  });

  it('formats dates from earlier this year without year and previous year with year', () => {
    const sameYearTs = Date.parse('2026-02-05T14:00:00+03:00');
    const prevYearTs = Date.parse('2025-11-20T14:00:00+03:00');

    expect(formatDateLabel(sameYearTs, { now, timeZone: tz })).toBe('5 февраля');
    expect(formatDateLabel(prevYearTs, { now, timeZone: tz })).toBe('20 ноября 2025');
  });

  it('detects message series within 5 minutes for the same sender and day', () => {
    const first = { id: '1', senderId: '@a:chat', timestamp: Date.parse('2026-03-15T10:00:00+03:00') };
    const second = { id: '2', senderId: '@a:chat', timestamp: Date.parse('2026-03-15T10:04:59+03:00') };
    const afterGap = { id: '3', senderId: '@a:chat', timestamp: Date.parse('2026-03-15T10:10:00+03:00') };
    const otherAuthor = { id: '4', senderId: '@b:chat', timestamp: Date.parse('2026-03-15T10:01:00+03:00') };

    expect(isSameMessageSeries(first, second, tz)).toBe(true);
    expect(isSameMessageSeries(second, afterGap, tz)).toBe(false);
    expect(isSameMessageSeries(first, otherAuthor, tz)).toBe(false);
    expect(isSameMessageSeries(undefined, first, tz)).toBe(false);
  });
});
