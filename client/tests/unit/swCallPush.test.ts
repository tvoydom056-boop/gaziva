import { describe, expect, it, vi } from 'vitest';
import { PushRuleActionName, TweakName, type MatrixClient } from 'matrix-js-sdk';
import { DEFAULT_SW_PREFS, type SwPrefsSnapshot } from '../../src/lib/swBridge';
import {
  CALL_RING_END_RULE_ID,
  CALL_RING_RULE_ID,
  ensureCallPushRules,
  setServerRoomMute,
} from '../../src/matrix/pushRules';
import {
  CALL_RING_END_TYPE,
  CALL_RING_TYPE,
  CALL_RING_VIBRATION,
  createSwCallState,
  createSwEventCache,
  getCachedOrFetchEvent,
  parsePushPayloadData,
  processNotificationClick,
  processPushNotification,
  type ParsedPushPayload,
  type SwNotificationLike,
  type SwNotificationOptions,
  type SwRegistrationLike,
  type SwWindowClientLike,
} from '../../src/lib/swCallPolicy';

interface RecordedNotification {
  title: string;
  options: SwNotificationOptions;
  closed: boolean;
}

function createFakeRegistration() {
  const activeByTag = new Map<string, RecordedNotification>();
  const shownHistory: Array<{ title: string; options: SwNotificationOptions }> = [];
  const closedTags: string[] = [];

  const registration: SwRegistrationLike = {
    async getNotifications(filter?: { tag?: string }): Promise<readonly SwNotificationLike[]> {
      const entries = [...activeByTag.entries()].filter(
        ([tag, rec]) => !rec.closed && (!filter?.tag || filter.tag === tag),
      );

      return entries.map(([tag, rec]) => ({
        tag,
        data: rec.options.data,
        close: () => {
          rec.closed = true;
          activeByTag.delete(tag);
          closedTags.push(tag);
        },
      }));
    },

    async showNotification(title: string, options: SwNotificationOptions = {}): Promise<void> {
      const tag = options.tag ?? `untagged-${shownHistory.length}`;
      const record: RecordedNotification = { title, options, closed: false };
      activeByTag.set(tag, record);
      shownHistory.push({ title, options });
    },
  };

  return {
    registration,
    activeByTag,
    shownHistory,
    closedTags,
  };
}

function makePrefs(overrides: Partial<SwPrefsSnapshot> = {}): SwPrefsSnapshot {
  return { ...DEFAULT_SW_PREFS, ...overrides };
}

function makePayload(
  overrides: Partial<ParsedPushPayload> & Pick<ParsedPushPayload, 'roomId'>,
): ParsedPushPayload {
  return {
    roomId: overrides.roomId,
    eventId: overrides.eventId ?? null,
    unread: overrides.unread ?? null,
    sound: overrides.sound ?? null,
    ringSeq: overrides.ringSeq ?? 0,
    pushedAtMs: overrides.pushedAtMs ?? null,
  };
}

describe('ensureCallPushRules & payload parsing', () => {
  it('registers sound tweaks "ring" and "ring_end" on CALL_RING_RULE_ID and CALL_RING_END_RULE_ID', async () => {
    const addPushRule = vi.fn(async () => undefined);
    const client = {
      getAccessToken: () => null,
      getHomeserverUrl: () => null,
      addPushRule,
    } as unknown as MatrixClient;

    await ensureCallPushRules(client);

    expect(addPushRule).toHaveBeenCalledTimes(2);
    expect(addPushRule).toHaveBeenNthCalledWith(
      1,
      'global',
      expect.anything(),
      CALL_RING_RULE_ID,
      expect.objectContaining({
        actions: [
          PushRuleActionName.Notify,
          { set_tweak: TweakName.Sound, value: 'ring' },
        ],
      }),
    );
    expect(addPushRule).toHaveBeenNthCalledWith(
      2,
      'global',
      expect.anything(),
      CALL_RING_END_RULE_ID,
      expect.objectContaining({
        actions: [
          PushRuleActionName.Notify,
          { set_tweak: TweakName.Sound, value: 'ring_end' },
        ],
      }),
    );
  });

  it('positions room mute rule after CALL_RING_END_RULE_ID when callsInMutedChats is true', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
    } as Response);
    try {
      const client = {
        getAccessToken: () => 'tok-123',
        getHomeserverUrl: () => 'https://chat.gaziva.ru',
        getPushRules: vi.fn(async () => ({ global: { override: [] } })),
        deletePushRule: vi.fn(async () => undefined),
        addPushRule: vi.fn(async () => undefined),
      } as unknown as MatrixClient;

      await setServerRoomMute(client, '!muted:gaziva.ru', -1, true);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      const putUrlTrue = String(fetchSpy.mock.calls[0]?.[0] ?? '');
      expect(putUrlTrue).toContain(`after=${encodeURIComponent(CALL_RING_END_RULE_ID)}`);

      await setServerRoomMute(client, '!muted:gaziva.ru', -1, false);
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      const putUrlFalse = String(fetchSpy.mock.calls[1]?.[0] ?? '');
      expect(putUrlFalse).toContain(`before=${encodeURIComponent(CALL_RING_RULE_ID)}`);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('parses Sygnal call metadata (sound, ring_seq, pushed_at_ms) from flat and nested payloads', () => {
    const flat = parsePushPayloadData({
      room_id: '!r1:gaziva.ru',
      event_id: '$ev1',
      unread: 3,
      sound: 'ring',
      ring_seq: 4,
      pushed_at_ms: 1700000012345,
    });
    expect(flat).toEqual({
      roomId: '!r1:gaziva.ru',
      eventId: '$ev1',
      unread: 3,
      sound: 'ring',
      ringSeq: 4,
      pushedAtMs: 1700000012345,
    });

    const nestedTweaks = parsePushPayloadData({
      notification: {
        room_id: '!r2:gaziva.ru',
        event_id: '$ev2',
        counts: { unread: 0 },
        tweaks: { sound: 'ring_end' },
      },
    });
    expect(nestedTweaks.sound).toBe('ring_end');
    expect(nestedTweaks.ringSeq).toBe(0);
    expect(nestedTweaks.pushedAtMs).toBeNull();

    const unknownSound = parsePushPayloadData({
      room_id: '!r3:gaziva.ru',
      sound: 'default',
      ring_seq: -5,
    });
    expect(unknownSound.sound).toBeNull();
    expect(unknownSound.ringSeq).toBe(0);
  });

  it('caches fetched Matrix events across repeat pulses and does not cache null timeouts', async () => {
    const cache = createSwEventCache();
    let attempt = 0;
    const fetchFn = vi.fn(async () => {
      attempt += 1;
      if (attempt === 1) return null; // Pulse 0 radio wake-up timeout
      return { type: CALL_RING_TYPE, content: { call_id: 'call-cached' } };
    });

    // Pulse 0 -> returns null, not cached
    const first = await getCachedOrFetchEvent(cache, '!r:s', '$e1', fetchFn);
    expect(first).toBeNull();
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Pulse 1 -> succeeds and caches
    const second = await getCachedOrFetchEvent(cache, '!r:s', '$e1', fetchFn);
    expect(second?.content?.call_id).toBe('call-cached');
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Pulses 2 & 3 -> served from cache without calling fetchFn
    const third = await getCachedOrFetchEvent(cache, '!r:s', '$e1', fetchFn);
    const fourth = await getCachedOrFetchEvent(cache, '!r:s', '$e1', fetchFn);
    expect(third).toEqual(second);
    expect(fourth).toEqual(second);
    expect(fetchFn).toHaveBeenCalledTimes(2);

    // Evicts oldest beyond maxEntries
    for (let i = 0; i < 35; i += 1) {
      await getCachedOrFetchEvent(
        cache,
        '!r:s',
        `$extra-${i}`,
        async () => ({ type: 'm.room.encrypted' }),
        32,
      );
    }
    expect(cache.size).toBe(32);
  });
});

describe('swCallPolicy — push handling', () => {
  it('ru.gaziva.call.ring closes stale room:<roomId> notification and shows incoming call on unified call:<roomId> tag with CALL_RING_VIBRATION', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, closedTags, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // 1. Encrypted m.call.invite arrives first and shows generic "Новое сообщение"
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$enc-invite', unread: 1 }),
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now },
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );
    expect(activeByTag.has(`room:${roomId}`)).toBe(true);
    expect(shownHistory[0]?.options.body).toBe('Новое сообщение');

    // 2. Wake-up ru.gaziva.call.ring arrives 150ms later
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-1', unread: 1, sound: 'ring', ringSeq: 0 }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now + 100,
          content: { call_id: 'call-42', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now: now + 150,
      },
      { state, registration },
    );

    expect(closedTags).toContain(`room:${roomId}`);
    expect(activeByTag.has(`room:${roomId}`)).toBe(false);
    expect(state.activeRingUntilByRoom.get(roomId)).toBeGreaterThan(now + 150);

    const callNotif = activeByTag.get(`call:${roomId}`);
    expect(callNotif).toBeDefined();
    expect(callNotif?.options.body).toBe('Входящий звонок');
    expect(callNotif?.options.tag).toBe(`call:${roomId}`);
    expect(callNotif?.options.requireInteraction).toBe(true);
    expect(callNotif?.options.renotify).toBe(true);
    expect(callNotif?.options.silent).toBe(false);
    expect(callNotif?.options.vibrate).toEqual([...CALL_RING_VIBRATION]);
    expect(callNotif?.options.actions).toEqual([
      { action: 'answer', title: 'Ответить' },
      { action: 'reject', title: 'Отклонить' },
    ]);
    expect(callNotif?.options.data).toEqual({
      url: `/?room=${encodeURIComponent(roomId)}&call=call-42`,
      roomId,
      callId: 'call-42',
      eventId: '$ring-1',
      isCall: true,
    });
  });

  it('Android Doze fast-path: matrixEvent === null with payload.sound === "ring" rings immediately with callId="*" and upgrades smoothly on next pulse', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, shownHistory } = createFakeRegistration();
    const roomId = '!doze-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // Pulse 0: mobile LTE radio waking up, fetchMatrixEvent timed out (matrixEvent === null)
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$ring-doze',
          unread: 1,
          sound: 'ring',
          ringSeq: 0,
          pushedAtMs: now,
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );

    expect(shownHistory).toHaveLength(1);
    const pulse0 = activeByTag.get(`call:${roomId}`)?.options;
    expect(pulse0?.body).toBe('Входящий звонок');
    expect(pulse0?.tag).toBe(`call:${roomId}`);
    expect(pulse0?.renotify).toBe(true);
    expect(pulse0?.requireInteraction).toBe(true);
    expect(pulse0?.vibrate).toEqual([...CALL_RING_VIBRATION]);
    expect(pulse0?.actions).toEqual([
      { action: 'answer', title: 'Ответить' },
      { action: 'reject', title: 'Отклонить' },
    ]);
    expect(pulse0?.data).toEqual({
      url: `/?room=${encodeURIComponent(roomId)}&call=*`,
      roomId,
      callId: '*',
      eventId: '$ring-doze',
      isCall: true,
    });

    // Multi-pulse sequence (ring_seq = 1, 2): pulse 1 resolves real call_id on the SAME unified tag call:<roomId>
    for (const seq of [1, 2]) {
      await processPushNotification(
        {
          payload: makePayload({
            roomId,
            eventId: '$ring-doze',
            unread: 1,
            sound: 'ring',
            ringSeq: seq,
            pushedAtMs: now + seq * 6_000,
          }),
          matrixEvent: {
            type: CALL_RING_TYPE,
            origin_server_ts: now,
            content: { call_id: 'call-real-77', lifetime: 60_000 },
          },
          prefs: makePrefs(),
          now: now + seq * 6_000,
        },
        { state, registration },
      );
    }

    expect(shownHistory).toHaveLength(3);
    expect(activeByTag.size).toBe(1);
    for (const entry of shownHistory) {
      expect(entry.options.tag).toBe(`call:${roomId}`);
      expect(entry.options.renotify).toBe(true);
      expect(entry.options.requireInteraction).toBe(true);
      expect(entry.options.vibrate).toEqual([...CALL_RING_VIBRATION]);
    }
    expect(activeByTag.get(`call:${roomId}`)?.options.data?.callId).toBe('call-real-77');
  });

  it('subsequent m.room.encrypted pushes during active ring silently refresh incoming call without showing "Новое сообщение"', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-1', unread: 1, sound: 'ring' }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now,
          content: { call_id: 'call-ice', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );

    // ICE candidate arrives as encrypted event in the same room 400ms later
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$cand-1', unread: 1 }),
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 400 },
        prefs: makePrefs(),
        now: now + 400,
      },
      { state, registration },
    );

    expect(shownHistory).toHaveLength(2);
    expect(activeByTag.has(`room:${roomId}`)).toBe(false);

    const refreshed = shownHistory[1]?.options;
    expect(refreshed?.body).toBe('Входящий звонок');
    expect(refreshed?.tag).toBe(`call:${roomId}`);
    expect(refreshed?.requireInteraction).toBe(true);
    expect(refreshed?.silent).toBe(true);
    expect(refreshed?.renotify).toBe(false);
    expect(refreshed?.vibrate).toBeUndefined();
    expect(refreshed?.actions).toEqual([
      { action: 'answer', title: 'Ответить' },
      { action: 'reject', title: 'Отклонить' },
    ]);
    expect(refreshed?.data).toEqual({
      url: `/?room=${encodeURIComponent(roomId)}&call=call-ice`,
      roomId,
      callId: 'call-ice',
      eventId: '$ring-1',
      isCall: true,
    });

    // Meanwhile, an encrypted message in a DIFFERENT room still shows "Новое сообщение"
    const otherRoom = '!other:gaziva.ru';
    await processPushNotification(
      {
        payload: makePayload({ roomId: otherRoom, eventId: '$msg-other', unread: 2 }),
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 500 },
        prefs: makePrefs(),
        now: now + 500,
      },
      { state, registration },
    );
    expect(activeByTag.get(`room:${otherRoom}`)?.options.body).toBe('Новое сообщение');
  });

  it('ring_end (both with matrixEvent and fast-path matrixEvent === null + sound === "ring_end") stops ringing immediately and lets later messages show "Новое сообщение"', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, closedTags, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // 1. Start ring, then end with matrixEvent
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-1', unread: 1, sound: 'ring' }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now,
          content: { call_id: 'call-99', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );
    expect(state.activeRingUntilByRoom.has(roomId)).toBe(true);

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-end-1', unread: 1, sound: 'ring_end' }),
        matrixEvent: {
          type: CALL_RING_END_TYPE,
          origin_server_ts: now + 5_000,
          content: { call_id: 'call-99', reason: 'missed' },
        },
        prefs: makePrefs(),
        now: now + 5_000,
      },
      { state, registration },
    );

    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    expect(state.endedCallIds.has('call-99')).toBe(true);
    expect(state.endedEventIds.has('$ring-1')).toBe(true);
    expect(closedTags).toContain(`call:${roomId}`);

    const endNotif = activeByTag.get(`call:${roomId}`);
    expect(endNotif?.options.body).toBe('Пропущенный звонок');
    expect(endNotif?.options.silent).toBe(true);
    expect(endNotif?.options.vibrate).toBeUndefined();
    expect(endNotif?.options.actions).toBeUndefined();
    expect(endNotif?.options.data?.isCall).toBeUndefined();

    // 2. Fast-path ring_end when matrixEvent === null and payload.sound === 'ring_end'
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-2', unread: 1, sound: 'ring' }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 10_000,
      },
      { state, registration },
    );
    expect(state.activeRingUntilByRoom.has(roomId)).toBe(true);

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-end-2', unread: 1, sound: 'ring_end' }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 12_000,
      },
      { state, registration },
    );
    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    const fastEndNotif = activeByTag.get(`call:${roomId}`);
    expect(fastEndNotif?.options.body).toBe('Пропущенный звонок');
    expect(fastEndNotif?.options.silent).toBe(true);
    expect(fastEndNotif?.options.vibrate).toBeUndefined();
    expect(fastEndNotif?.options.actions).toBeUndefined();

    // 3. Later encrypted message in the same room shows "Новое сообщение" again
    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$msg-after', unread: 2 }),
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 20_000 },
        prefs: makePrefs(),
        now: now + 20_000,
      },
      { state, registration },
    );

    const msgNotif = shownHistory[shownHistory.length - 1]?.options;
    expect(msgNotif?.body).toBe('Новое сообщение');
    expect(msgNotif?.tag).toBe(`room:${roomId}`);
  });

  it('suppresses late out-of-order repeat pulse (ring_seq = 3) after ring_end or reject, while a subsequent NEW call rings normally', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // Scenario A: ring -> ring_end -> late pulse ring_seq = 3 for same eventId
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$call-ev-1',
          sound: 'ring',
          ringSeq: 0,
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );

    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$call-end-1',
          sound: 'ring_end',
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 4_000,
      },
      { state, registration },
    );

    // Late in-flight repeat pulse ring_seq = 3 for '$call-ev-1' arrives 500ms after ring_end
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$call-ev-1',
          sound: 'ring',
          ringSeq: 3,
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 4_500,
      },
      { state, registration },
    );

    const lateAfterEnd = shownHistory[shownHistory.length - 1]?.options;
    expect(lateAfterEnd?.silent).toBe(true);
    expect(lateAfterEnd?.renotify).toBe(false);
    expect(lateAfterEnd?.vibrate).toBeUndefined();
    expect(lateAfterEnd?.actions).toBeUndefined();
    expect(lateAfterEnd?.data?.isCall).toBeUndefined();

    // Scenario B: Subsequent NEW call (new eventId '$call-ev-2') in the same room rings normally!
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$call-ev-2',
          sound: 'ring',
          ringSeq: 0,
        }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now + 10_000,
          content: { call_id: 'call-new-2', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now: now + 10_000,
      },
      { state, registration },
    );

    const newCallNotif = activeByTag.get(`call:${roomId}`)?.options;
    expect(newCallNotif?.body).toBe('Входящий звонок');
    expect(newCallNotif?.silent).toBe(false);
    expect(newCallNotif?.renotify).toBe(true);
    expect(newCallNotif?.vibrate).toEqual([...CALL_RING_VIBRATION]);
    expect(newCallNotif?.actions).toHaveLength(2);

    // User clicks "reject" in notificationclick, then a late pulse ring_seq = 3 for '$call-ev-2' arrives
    await processNotificationClick(
      {
        action: 'reject',
        notifData: newCallNotif?.data,
        now: now + 12_000,
      },
      {
        state,
        getWindowClients: async () => [],
        openWindow: async () => undefined,
        sendRingEnd: async () => undefined,
      },
    );

    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$call-ev-2',
          sound: 'ring',
          ringSeq: 3,
        }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now + 10_000,
          content: { call_id: 'call-new-2', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now: now + 13_000,
      },
      { state, registration },
    );

    const lateAfterReject = shownHistory[shownHistory.length - 1]?.options;
    expect(lateAfterReject?.body).toBe('Звонок отклонён');
    expect(lateAfterReject?.silent).toBe(true);
    expect(lateAfterReject?.renotify).toBe(false);
    expect(lateAfterReject?.vibrate).toBeUndefined();
    expect(lateAfterReject?.actions).toBeUndefined();
  });

  it('suppresses late fast-path repeat pulse (eventId present, ringSeq: 2, matrixEvent: null) after SW isolate restart + fast-path ring_end', async () => {
    // Fresh state simulates SW process restart right before ring_end arrives
    const freshState = createSwCallState();
    const { registration, activeByTag, shownHistory } = createFakeRegistration();
    const roomId = '!sw-restart-room:gaziva.ru';
    const now = 1_700_000_050_000;

    // 1. Fast-path ring_end arrives on fresh SW state (activeRingEventIdByRoom was empty)
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$ring-end-fresh',
          sound: 'ring_end',
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now,
      },
      { state: freshState, registration },
    );

    // 2. Late in-flight fast-path repeat pulse (eventId present, ringSeq: 2, matrixEvent: null) arrives
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$ring-before-restart',
          sound: 'ring',
          ringSeq: 2,
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 300,
      },
      { state: freshState, registration },
    );

    const suppressed = shownHistory[shownHistory.length - 1]?.options;
    expect(suppressed?.silent).toBe(true);
    expect(suppressed?.renotify).toBe(false);
    expect(suppressed?.vibrate).toBeUndefined();
    expect(suppressed?.actions).toBeUndefined();
    expect(suppressed?.data?.isCall).toBeUndefined();

    // 3. A subsequent brand-new call (ringSeq: 0, even on fast-path) still rings normally
    await processPushNotification(
      {
        payload: makePayload({
          roomId,
          eventId: '$ring-brand-new',
          sound: 'ring',
          ringSeq: 0,
        }),
        matrixEvent: null,
        prefs: makePrefs(),
        now: now + 5_000,
      },
      { state: freshState, registration },
    );

    const newRing = activeByTag.get(`call:${roomId}`)?.options;
    expect(newRing?.body).toBe('Входящий звонок');
    expect(newRing?.silent).toBe(false);
    expect(newRing?.renotify).toBe(true);
    expect(newRing?.vibrate).toEqual([...CALL_RING_VIBRATION]);
    expect(newRing?.actions).toHaveLength(2);
  });

  it('shows "Пропущенный звонок" for stale ring pushes without recording active ring', async () => {
    const state = createSwCallState();
    const { registration, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_120_000;

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-old', unread: 1, sound: 'ring' }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now - 90_000,
          content: { call_id: 'call-stale', lifetime: 60_000 },
        },
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );

    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    expect(shownHistory[0]?.options.body).toBe('Пропущенный звонок');
    expect(shownHistory[0]?.options.actions).toBeUndefined();
  });

  it('shows "Новое сообщение" again once activeRingUntilByRoom expires', async () => {
    const state = createSwCallState();
    const { registration, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$ring-exp', unread: 1, sound: 'ring' }),
        matrixEvent: {
          type: CALL_RING_TYPE,
          origin_server_ts: now,
          content: { call_id: 'call-exp', lifetime: 30_000 },
        },
        prefs: makePrefs(),
        now,
      },
      { state, registration },
    );

    await processPushNotification(
      {
        payload: makePayload({ roomId, eventId: '$msg-later', unread: 2 }),
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 35_000 },
        prefs: makePrefs(),
        now: now + 35_000,
      },
      { state, registration },
    );

    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    expect(shownHistory[1]?.options.body).toBe('Новое сообщение');
    expect(shownHistory[1]?.options.tag).toBe(`room:${roomId}`);
  });
});

describe('swCallPolicy — notificationclick handling', () => {
  it('clicking call notification body focuses existing client, posts OPEN_ROOM and CALL_ACTION focus', async () => {
    const state = createSwCallState();
    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const openWindow = vi.fn(async () => undefined);
    const sendRingEnd = vi.fn(async () => undefined);
    const client: SwWindowClientLike = { focus, postMessage };

    const roomId = '!dm-room:gaziva.ru';
    const callId = 'call-focus-1';

    await processNotificationClick(
      {
        action: '',
        notifData: {
          url: `/?room=${encodeURIComponent(roomId)}&call=${encodeURIComponent(callId)}`,
          roomId,
          callId,
          isCall: true,
        },
      },
      {
        state,
        getWindowClients: async () => [client],
        openWindow,
        sendRingEnd,
      },
    );

    expect(focus).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenNthCalledWith(1, { type: 'OPEN_ROOM', roomId });
    expect(postMessage).toHaveBeenNthCalledWith(2, {
      type: 'CALL_ACTION',
      action: 'focus',
      callId,
      roomId,
    });
    expect(openWindow).not.toHaveBeenCalled();
    expect(sendRingEnd).not.toHaveBeenCalled();
  });

  it('clicking call notification body when app is closed opens baseTargetUrl (/?room=...&call=...)', async () => {
    const state = createSwCallState();
    const openWindow = vi.fn(async () => undefined);
    const sendRingEnd = vi.fn(async () => undefined);
    const roomId = '!dm-room:gaziva.ru';
    const callId = 'call-closed-1';
    const url = `/?room=${encodeURIComponent(roomId)}&call=${encodeURIComponent(callId)}`;

    await processNotificationClick(
      {
        action: '',
        notifData: { url, roomId, callId, isCall: true },
      },
      {
        state,
        getWindowClients: async () => [],
        openWindow,
        sendRingEnd,
      },
    );

    expect(openWindow).toHaveBeenCalledWith(url);
    expect(sendRingEnd).not.toHaveBeenCalled();
  });

  it('clicking "answer" and "reject" actions posts expected CALL_ACTION or triggers closed-app behavior (without poisoning endedCallIds on "*")', async () => {
    const state = createSwCallState();
    const roomId = '!dm-room:gaziva.ru';
    state.activeRingUntilByRoom.set(roomId, Date.now() + 60_000);

    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const openWindow = vi.fn(async () => undefined);
    const sendRingEnd = vi.fn(async () => undefined);

    // Answer with existing window on fast-path callId='*'
    await processNotificationClick(
      {
        action: 'answer',
        notifData: { roomId, callId: '*', eventId: '$ev-fast', isCall: true },
      },
      {
        state,
        getWindowClients: async () => [{ focus, postMessage }],
        openWindow,
        sendRingEnd,
      },
    );
    expect(state.endedCallIds.has('*')).toBe(false);
    expect(state.endedEventIds.has('$ev-fast')).toBe(true);
    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: 'OPEN_ROOM', roomId });
    expect(postMessage).toHaveBeenCalledWith({
      type: 'CALL_ACTION',
      action: 'answer',
      callId: '*',
      roomId,
    });

    // Reject with closed app sends ring_end declined
    await processNotificationClick(
      {
        action: 'reject',
        notifData: { roomId, callId: 'call-rej', eventId: '$ev-rej', isCall: true },
      },
      {
        state,
        getWindowClients: async () => [],
        openWindow,
        sendRingEnd,
      },
    );
    expect(state.endedCallIds.has('call-rej')).toBe(true);
    expect(state.endedEventIds.has('$ev-rej')).toBe(true);
    expect(sendRingEnd).toHaveBeenCalledWith(roomId, 'call-rej', 'declined', '$ev-rej');
    expect(openWindow).not.toHaveBeenCalled();
  });

  it('clicking regular message notification does NOT post CALL_ACTION', async () => {
    const state = createSwCallState();
    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const openWindow = vi.fn(async () => undefined);
    const sendRingEnd = vi.fn(async () => undefined);
    const roomId = '!chat:gaziva.ru';

    await processNotificationClick(
      {
        action: '',
        notifData: { url: `/?room=${encodeURIComponent(roomId)}`, roomId },
      },
      {
        state,
        getWindowClients: async () => [{ focus, postMessage }],
        openWindow,
        sendRingEnd,
      },
    );

    expect(focus).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: 'OPEN_ROOM', roomId });
  });
});
