import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SW_PREFS, type SwPrefsSnapshot } from '../../src/lib/swBridge';
import {
  CALL_RING_END_TYPE,
  CALL_RING_TYPE,
  createSwCallState,
  processNotificationClick,
  processPushNotification,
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
      const entries = [...activeByTag.entries()]
        .filter(([tag, rec]) => !rec.closed && (!filter?.tag || filter.tag === tag));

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

describe('swCallPolicy — push handling', () => {
  it('ru.gaziva.call.ring closes stale room:<roomId> notification and shows incoming call with actions & requireInteraction', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, closedTags, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // 1. Encrypted m.call.invite arrives first and shows generic "Новое сообщение"
    await processPushNotification(
      {
        payload: { roomId, eventId: '$enc-invite', unread: 1 },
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
        payload: { roomId, eventId: '$ring-1', unread: 1 },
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

    const callNotif = activeByTag.get('call:call-42');
    expect(callNotif).toBeDefined();
    expect(callNotif?.options.body).toBe('Входящий звонок');
    expect(callNotif?.options.tag).toBe('call:call-42');
    expect(callNotif?.options.requireInteraction).toBe(true);
    expect(callNotif?.options.renotify).toBe(true);
    expect(callNotif?.options.silent).toBe(false);
    expect(callNotif?.options.actions).toEqual([
      { action: 'answer', title: 'Ответить' },
      { action: 'reject', title: 'Отклонить' },
    ]);
    expect(callNotif?.options.data).toEqual({
      url: `/?room=${encodeURIComponent(roomId)}&call=call-42`,
      roomId,
      callId: 'call-42',
      isCall: true,
    });
  });

  it('subsequent m.room.encrypted pushes during active ring silently refresh incoming call without showing "Новое сообщение"', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    await processPushNotification(
      {
        payload: { roomId, eventId: '$ring-1', unread: 1 },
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
        payload: { roomId, eventId: '$cand-1', unread: 1 },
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
    expect(refreshed?.tag).toBe('call:call-ice');
    expect(refreshed?.requireInteraction).toBe(true);
    expect(refreshed?.silent).toBe(true);
    expect(refreshed?.renotify).toBe(false);
    expect(refreshed?.actions).toEqual([
      { action: 'answer', title: 'Ответить' },
      { action: 'reject', title: 'Отклонить' },
    ]);
    expect(refreshed?.data).toEqual({
      url: `/?room=${encodeURIComponent(roomId)}&call=call-ice`,
      roomId,
      callId: 'call-ice',
      isCall: true,
    });

    // Meanwhile, an encrypted message in a DIFFERENT room still shows "Новое сообщение"
    const otherRoom = '!other:gaziva.ru';
    await processPushNotification(
      {
        payload: { roomId: otherRoom, eventId: '$msg-other', unread: 2 },
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 500 },
        prefs: makePrefs(),
        now: now + 500,
      },
      { state, registration },
    );
    expect(activeByTag.get(`room:${otherRoom}`)?.options.body).toBe('Новое сообщение');
  });

  it('ru.gaziva.call.ring_end clears active ring state, replaces call notification, and lets later messages show "Новое сообщение"', async () => {
    const state = createSwCallState();
    const { registration, activeByTag, closedTags, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_000_000;

    // Start ring
    await processPushNotification(
      {
        payload: { roomId, eventId: '$ring-1', unread: 1 },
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

    // End ring
    await processPushNotification(
      {
        payload: { roomId, eventId: '$ring-end-1', unread: 1 },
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
    expect(closedTags).toContain('call:call-99');

    const endNotif = activeByTag.get('call:call-99');
    expect(endNotif?.options.body).toBe('Пропущенный звонок');
    expect(endNotif?.options.silent).toBe(true);
    expect(endNotif?.options.actions).toBeUndefined();
    expect(endNotif?.options.data?.isCall).toBeUndefined();

    // Later encrypted message in the same room shows "Новое сообщение" again
    await processPushNotification(
      {
        payload: { roomId, eventId: '$msg-after', unread: 2 },
        matrixEvent: { type: 'm.room.encrypted', origin_server_ts: now + 15_000 },
        prefs: makePrefs(),
        now: now + 15_000,
      },
      { state, registration },
    );

    const msgNotif = shownHistory[shownHistory.length - 1]?.options;
    expect(msgNotif?.body).toBe('Новое сообщение');
    expect(msgNotif?.tag).toBe(`room:${roomId}`);
  });

  it('shows "Пропущенный звонок" for stale ring pushes without recording active ring', async () => {
    const state = createSwCallState();
    const { registration, shownHistory } = createFakeRegistration();
    const roomId = '!dm-room:gaziva.ru';
    const now = 1_700_000_120_000;

    await processPushNotification(
      {
        payload: { roomId, eventId: '$ring-old', unread: 1 },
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
        payload: { roomId, eventId: '$ring-exp', unread: 1 },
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
        payload: { roomId, eventId: '$msg-later', unread: 2 },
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

  it('clicking "answer" and "reject" actions posts expected CALL_ACTION or triggers closed-app behavior', async () => {
    const state = createSwCallState();
    const roomId = '!dm-room:gaziva.ru';
    state.activeRingUntilByRoom.set(roomId, Date.now() + 60_000);

    const focus = vi.fn(async () => undefined);
    const postMessage = vi.fn();
    const openWindow = vi.fn(async () => undefined);
    const sendRingEnd = vi.fn(async () => undefined);

    // Answer with existing window
    await processNotificationClick(
      {
        action: 'answer',
        notifData: { roomId, callId: 'call-ans', isCall: true },
      },
      {
        state,
        getWindowClients: async () => [{ focus, postMessage }],
        openWindow,
        sendRingEnd,
      },
    );
    expect(state.endedCallIds.has('call-ans')).toBe(true);
    expect(state.activeRingUntilByRoom.has(roomId)).toBe(false);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(postMessage).toHaveBeenCalledWith({ type: 'OPEN_ROOM', roomId });
    expect(postMessage).toHaveBeenCalledWith({
      type: 'CALL_ACTION',
      action: 'answer',
      callId: 'call-ans',
      roomId,
    });

    // Reject with closed app sends ring_end declined
    await processNotificationClick(
      {
        action: 'reject',
        notifData: { roomId, callId: 'call-rej', isCall: true },
      },
      {
        state,
        getWindowClients: async () => [],
        openWindow,
        sendRingEnd,
      },
    );
    expect(state.endedCallIds.has('call-rej')).toBe(true);
    expect(sendRingEnd).toHaveBeenCalledWith(roomId, 'call-rej', 'declined');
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
