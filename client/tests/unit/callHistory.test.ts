import { describe, expect, it } from 'vitest';
import {
  aggregateTimelineEvents,
  formatCallRecordDuration,
  formatCallRecordLabel,
  type TimelineEventLike,
} from '../../src/lib/timelineAggregator';

const ME = '@ivan:chat.gaziva.ru';
const PETR = '@petr:chat.gaziva.ru';

function makeEvent(
  partial: Partial<TimelineEventLike> & { id: string; type: string },
): TimelineEventLike {
  return {
    senderId: PETR,
    timestamp: 1_700_000_000_000,
    content: {},
    isRedacted: false,
    isDecryptionFailure: false,
    ...partial,
  };
}

describe('timelineAggregator call history', () => {
  it('aggregates answered incoming call with duration and ignores candidates', () => {
    const t0 = 1_700_000_000_000;
    const events: TimelineEventLike[] = [
      makeEvent({
        id: '$inv1',
        type: 'm.call.invite',
        senderId: PETR,
        timestamp: t0,
        content: { call_id: 'c1', lifetime: 60_000 },
      }),
      makeEvent({
        id: '$cand1',
        type: 'm.call.candidates',
        senderId: PETR,
        timestamp: t0 + 1_000,
        content: { call_id: 'c1', candidates: [] },
      }),
      makeEvent({
        id: '$ans1',
        type: 'm.call.answer',
        senderId: ME,
        timestamp: t0 + 5_000,
        content: { call_id: 'c1' },
      }),
      makeEvent({
        id: '$hang1',
        type: 'm.call.hangup',
        senderId: ME,
        timestamp: t0 + 139_000, // 2m 14s after answer
        content: { call_id: 'c1', reason: 'user_hangup' },
      }),
    ];

    const msgs = aggregateTimelineEvents(events, { myUserId: ME, now: t0 + 200_000 });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.kind).toBe('call');
    expect(msgs[0]?.call).toEqual({
      callId: 'c1',
      direction: 'incoming',
      outcome: 'answered',
      startedAt: t0,
      durationMs: 134_000,
    });
    expect(formatCallRecordLabel(msgs[0]!.call!)).toBe('Входящий звонок');
    expect(formatCallRecordDuration(134_000)).toBe('2 мин 14 с');
  });

  it('classifies missed, declined, cancelled, busy, no_answer, and answered_elsewhere', () => {
    const t0 = 1_700_000_000_000;
    const events: TimelineEventLike[] = [
      // Missed incoming (caller hung up before answer)
      makeEvent({
        id: '$i1',
        type: 'm.call.invite',
        senderId: PETR,
        timestamp: t0,
        content: { call_id: 'c-missed' },
      }),
      makeEvent({
        id: '$h1',
        type: 'm.call.hangup',
        senderId: PETR,
        timestamp: t0 + 10_000,
        content: { call_id: 'c-missed', reason: 'user_hangup' },
      }),

      // Declined incoming (callee rejected)
      makeEvent({
        id: '$i2',
        type: 'm.call.invite',
        senderId: PETR,
        timestamp: t0 + 20_000,
        content: { call_id: 'c-declined' },
      }),
      makeEvent({
        id: '$r2',
        type: 'm.call.reject',
        senderId: ME,
        timestamp: t0 + 25_000,
        content: { call_id: 'c-declined' },
      }),

      // Cancelled outgoing
      makeEvent({
        id: '$i3',
        type: 'm.call.invite',
        senderId: ME,
        timestamp: t0 + 30_000,
        content: { call_id: 'c-cancelled' },
      }),
      makeEvent({
        id: '$h3',
        type: 'm.call.hangup',
        senderId: ME,
        timestamp: t0 + 34_000,
        content: { call_id: 'c-cancelled', reason: 'user_hangup' },
      }),

      // Busy outgoing
      makeEvent({
        id: '$i4',
        type: 'm.call.invite',
        senderId: ME,
        timestamp: t0 + 40_000,
        content: { call_id: 'c-busy' },
      }),
      makeEvent({
        id: '$h4',
        type: 'm.call.hangup',
        senderId: PETR,
        timestamp: t0 + 41_000,
        content: { call_id: 'c-busy', reason: 'user_busy' },
      }),

      // Expired outgoing invite with no hangup -> no_answer
      makeEvent({
        id: '$i5',
        type: 'm.call.invite',
        senderId: ME,
        timestamp: t0 + 50_000,
        content: { call_id: 'c-timeout', lifetime: 60_000 },
      }),

      // Answered elsewhere
      makeEvent({
        id: '$i6',
        type: 'm.call.invite',
        senderId: PETR,
        timestamp: t0 + 60_000,
        content: { call_id: 'c-elsewhere' },
      }),
      makeEvent({
        id: '$h6',
        type: 'm.call.hangup',
        senderId: ME,
        timestamp: t0 + 62_000,
        content: { call_id: 'c-elsewhere', reason: 'answered_elsewhere' },
      }),
    ];

    const msgs = aggregateTimelineEvents(events, {
      myUserId: ME,
      now: t0 + 200_000,
    });
    expect(msgs.map((m) => [m.call?.callId, m.call?.direction, m.call?.outcome])).toEqual([
      ['c-missed', 'incoming', 'missed'],
      ['c-declined', 'incoming', 'declined'],
      ['c-cancelled', 'outgoing', 'cancelled'],
      ['c-busy', 'outgoing', 'busy'],
      ['c-timeout', 'outgoing', 'no_answer'],
      ['c-elsewhere', 'incoming', 'answered_elsewhere'],
    ]);
  });

  it('does not emit still-ringing call before lifetime expires', () => {
    const t0 = 1_700_000_000_000;
    const msgs = aggregateTimelineEvents(
      [
        makeEvent({
          id: '$i-live',
          type: 'm.call.invite',
          senderId: PETR,
          timestamp: t0,
          content: { call_id: 'c-live', lifetime: 60_000 },
        }),
      ],
      { myUserId: ME, now: t0 + 5_000 },
    );
    expect(msgs).toHaveLength(0);
  });
});
