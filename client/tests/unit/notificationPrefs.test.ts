import { describe, expect, it, vi } from 'vitest';
import {
  computeUntilMorningTs,
  DEFAULT_NOTIFICATION_PREFS,
  formatMuteRemaining,
  isDndNow,
  isRoomMutedNow,
  loadNotificationPrefs,
  MUTE_FOREVER,
  NOTIFICATION_PREFS_STORAGE_KEY,
  parseNotificationPrefs,
  shouldRingForCall,
} from '../../src/lib/notificationPrefs';
import {
  decideNotification,
  type NotificationEventInput,
} from '../../src/hooks/useMessageNotifier';
import {
  buildMuteRuleId,
  parseMuteRuleId,
} from '../../src/matrix/pushRules';

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

describe('notificationPrefs', () => {
  it('handles broken JSON and out-of-range values gracefully', () => {
    const broken = parseNotificationPrefs('{not valid json');
    expect(broken.volume).toBe(DEFAULT_NOTIFICATION_PREFS.volume);
    expect(broken.calls.ringtoneId).toBe('classic');

    const clamped = parseNotificationPrefs(
      JSON.stringify({
        volume: 99,
        calls: { ringVolume: -5, vibrationPatternId: 'invalid' },
        dnd: { from: 'bad', to: '07:30', enabled: true },
      }),
    );
    expect(clamped.volume).toBe(1);
    expect(clamped.calls.ringVolume).toBe(0);
    expect(clamped.calls.vibrationPatternId).toBe('pulse');
    expect(clamped.dnd.from).toBe('23:00');
    expect(clamped.dnd.to).toBe('07:30');
  });

  it('migrates legacy sound-enabled, mutedRoomIds and ringtoneDeviceId on first load', () => {
    const storage = makeMemoryStorage({
      'gaziva:sound-enabled': '0',
      'gaziva:chat-prefs': JSON.stringify({
        pinnedRoomIds: ['!a:s'],
        mutedRoomIds: ['!muted1:s', '!muted2:s'],
      }),
      'gaziva:call-prefs': JSON.stringify({
        ringtoneDeviceId: 'dev-ring-1',
      }),
    });

    const prefs = loadNotificationPrefs(storage);
    expect(prefs.inAppSound).toBe(false);
    expect(prefs.inChatSound).toBe(false);
    expect(prefs.rooms['!muted1:s']?.muteUntil).toBe(MUTE_FOREVER);
    expect(prefs.rooms['!muted2:s']?.muteUntil).toBe(MUTE_FOREVER);
    expect(prefs.calls.ringtoneDeviceId).toBe('dev-ring-1');
    expect(storage.getItem(NOTIFICATION_PREFS_STORAGE_KEY)).toBeTruthy();
  });

  it('handles room mute expiration and remaining label', () => {
    const now = 1_700_000_000_000;
    const prefs = parseNotificationPrefs(
      JSON.stringify({
        rooms: {
          '!forever:s': { muteUntil: MUTE_FOREVER },
          '!active:s': { muteUntil: now + 3_600_000 },
          '!expired:s': { muteUntil: now - 1000 },
        },
      }),
    );

    expect(isRoomMutedNow(prefs, '!forever:s', now)).toBe(true);
    expect(isRoomMutedNow(prefs, '!active:s', now)).toBe(true);
    expect(isRoomMutedNow(prefs, '!expired:s', now)).toBe(false);
    expect(formatMuteRemaining(MUTE_FOREVER, now)).toBe('навсегда');
    expect(formatMuteRemaining(now + 3_600_000, now)).toBe('1 ч');
    expect(formatMuteRemaining(now + 25 * 60_000, now)).toBe('25 мин');
    expect(formatMuteRemaining(now - 500, now)).toBeNull();
  });

  it('evaluates overnight DND schedule and quick "until morning"', () => {
    const prefs = parseNotificationPrefs(
      JSON.stringify({
        dnd: { enabled: true, from: '23:00', to: '08:00', until: null },
      }),
    );

    const lateNight = new Date(2026, 5, 10, 23, 30).getTime();
    const earlyMorning = new Date(2026, 5, 11, 6, 15).getTime();
    const afternoon = new Date(2026, 5, 11, 14, 0).getTime();

    expect(isDndNow(prefs, lateNight)).toBe(true);
    expect(isDndNow(prefs, earlyMorning)).toBe(true);
    expect(isDndNow(prefs, afternoon)).toBe(false);

    const untilMorning = computeUntilMorningTs(lateNight);
    expect(new Date(untilMorning).getHours()).toBe(8);
    expect(untilMorning).toBeGreaterThan(lateNight);
  });

  it('evaluates shouldRingForCall with DND and muted room flags', () => {
    const lateNight = new Date(2026, 5, 10, 23, 30).getTime();
    const prefs = parseNotificationPrefs(
      JSON.stringify({
        dnd: { enabled: true, from: '23:00', to: '08:00', until: null },
        calls: { callsBypassDnd: true, callsInMutedChats: true },
        rooms: { '!r1:s': { muteUntil: MUTE_FOREVER } },
      }),
    );

    expect(shouldRingForCall(prefs, '!r1:s', lateNight)).toBe(true);

    prefs.calls.callsBypassDnd = false;
    expect(shouldRingForCall(prefs, '!r2:s', lateNight)).toBe(false);

    prefs.calls.callsBypassDnd = true;
    prefs.calls.callsInMutedChats = false;
    expect(shouldRingForCall(prefs, '!r1:s', lateNight)).toBe(false);
    expect(shouldRingForCall(prefs, '!r2:s', lateNight)).toBe(true);
  });
});

describe('decideNotification', () => {
  const baseEvent: NotificationEventInput = {
    eventId: '$e1',
    roomId: '!roomB:s',
    roomName: 'Анна',
    senderId: '@anna:s',
    senderName: 'Анна',
    senderAvatarMxc: null,
    body: 'Привет!',
    isGroup: false,
    isSaved: false,
    isOwn: false,
    isRedacted: false,
    isEdit: false,
    isReaction: false,
    isCallEvent: false,
    isSilent: false,
    isMentioned: false,
    timestamp: 1_700_000_000_000,
  };

  it('plays quiet in-chat sound without banner for active visible room', () => {
    const prefs = parseNotificationPrefs(null);
    const res = decideNotification(baseEvent, {
      prefs,
      activeRoomId: '!roomB:s',
      isTabVisible: true,
    });
    expect(res).not.toBeNull();
    expect(res?.inChatQuiet).toBe(true);
    expect(res?.banner).toBeNull();
    expect(res?.system).toBeNull();
    expect(res?.volume).toBeLessThan(prefs.volume);
  });

  it('shows in-app banner + sound for background room when tab is visible', () => {
    const prefs = parseNotificationPrefs(null);
    const res = decideNotification(baseEvent, {
      prefs,
      activeRoomId: '!roomA:s',
      isTabVisible: true,
    });
    expect(res?.soundId).toBe('note');
    expect(res?.banner?.roomId).toBe('!roomB:s');
    expect(res?.banner?.preview).toBe('Привет!');
    expect(res?.system).toBeNull();
  });

  it('uses generic body on system notification when tab is hidden', () => {
    const prefs = parseNotificationPrefs(null);
    const res = decideNotification(baseEvent, {
      prefs,
      activeRoomId: '!roomB:s',
      isTabVisible: false,
    });
    expect(res?.banner).toBeNull();
    expect(res?.system?.body).toBe('Новое сообщение');
    expect(res?.system?.tag).toBe('room:!roomB:s');
  });

  it('silences muted room unless user is mentioned in group', () => {
    const prefs = parseNotificationPrefs(
      JSON.stringify({
        rooms: { '!grp:s': { muteUntil: MUTE_FOREVER } },
      }),
    );

    const mutedNormal = decideNotification(
      { ...baseEvent, roomId: '!grp:s', isGroup: true, isMentioned: false },
      { prefs, activeRoomId: '!other:s', isTabVisible: true },
    );
    expect(mutedNormal).toBeNull();

    const mutedMention = decideNotification(
      { ...baseEvent, roomId: '!grp:s', isGroup: true, isMentioned: true },
      { prefs, activeRoomId: '!other:s', isTabVisible: true },
    );
    expect(mutedMention?.soundId).toBe('note');
    expect(mutedMention?.banner?.isMention).toBe(true);
  });

  it('respects silent message flag (banner only, no sound/vibrate)', () => {
    const prefs = parseNotificationPrefs(null);
    const res = decideNotification(
      { ...baseEvent, isSilent: true },
      { prefs, activeRoomId: '!roomA:s', isTabVisible: true },
    );
    expect(res?.soundId).toBeNull();
    expect(res?.vibrate).toBe(false);
    expect(res?.banner).not.toBeNull();
  });

  it('ignores own, edited, redacted, reaction, and call events', () => {
    const prefs = parseNotificationPrefs(null);
    const ctx = { prefs, activeRoomId: '!roomA:s', isTabVisible: true };
    expect(decideNotification({ ...baseEvent, isOwn: true }, ctx)).toBeNull();
    expect(decideNotification({ ...baseEvent, isEdit: true }, ctx)).toBeNull();
    expect(decideNotification({ ...baseEvent, isRedacted: true }, ctx)).toBeNull();
    expect(decideNotification({ ...baseEvent, isReaction: true }, ctx)).toBeNull();
    expect(decideNotification({ ...baseEvent, isCallEvent: true }, ctx)).toBeNull();
  });
});

describe('pushRules mute rule_id codec', () => {
  it('encodes and decodes forever and timed mute rule IDs', () => {
    const foreverId = buildMuteRuleId('!abc.def:chat.gaziva.ru', MUTE_FOREVER);
    expect(parseMuteRuleId(foreverId)).toEqual({
      ruleId: foreverId,
      roomId: '!abc.def:chat.gaziva.ru',
      muteUntil: MUTE_FOREVER,
    });

    const timedId = buildMuteRuleId('!room:s', 1750000000000);
    expect(parseMuteRuleId(timedId)).toEqual({
      ruleId: timedId,
      roomId: '!room:s',
      muteUntil: 1750000000000,
    });

    expect(parseMuteRuleId('unrelated.rule')).toBeNull();
    expect(parseMuteRuleId('ru.gaziva.mute.bad.!room:s')).toBeNull();
  });

  it('keeps vi available', () => {
    expect(typeof vi.fn).toBe('function');
  });
});
