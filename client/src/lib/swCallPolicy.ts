/**
 * Pure Service Worker call push & notification click policy.
 * Must NOT reference `window`, `document`, `self`, or DOM APIs so it can be
 * imported in `sw.ts` (`tsconfig.sw.json`) and unit-tested under Vitest.
 */

import { isDndActiveAt, type SwPrefsSnapshot } from './swBridge';

export const CALL_RING_TYPE = 'ru.gaziva.call.ring';
export const CALL_RING_END_TYPE = 'ru.gaziva.call.ring_end';

/**
 * ~5.4s continuous phone-ring vibration pattern bridging Sygnal's 6s repeat pulses.
 */
export const CALL_RING_VIBRATION: readonly number[] = [
  900, 350, 900, 350, 900, 350, 900, 350, 600,
];

export const MAX_SW_EVENT_CACHE_SIZE = 32;
const MAX_TRACKED_ENDED_IDS = 128;

export type SwPushSound = 'ring' | 'ring_end' | null;

export interface ParsedPushPayload {
  roomId: string | null;
  eventId: string | null;
  unread: number | null;
  sound: SwPushSound;
  ringSeq: number;
  pushedAtMs: number | null;
}

export type SwPushPayload = ParsedPushPayload;

export interface SwNotificationAction {
  action: string;
  title: string;
}

export interface SwNotificationData {
  url?: string;
  roomId?: string | null;
  callId?: string | null;
  eventId?: string | null;
  isCall?: boolean;
}

export interface SwNotificationOptions {
  body?: string;
  tag?: string;
  renotify?: boolean;
  requireInteraction?: boolean;
  silent?: boolean;
  icon?: string;
  badge?: string;
  vibrate?: number[];
  data?: SwNotificationData;
  actions?: SwNotificationAction[];
}

export interface SwNotificationLike {
  readonly tag: string;
  readonly data: unknown;
  close(): void;
}

export interface SwRegistrationLike {
  getNotifications(filter?: { tag?: string }): Promise<readonly SwNotificationLike[]>;
  showNotification(title: string, options?: SwNotificationOptions): Promise<void>;
}

export interface SwWindowClientLike {
  focus(): Promise<unknown>;
  postMessage(message: unknown): void;
}

export interface SwFetchedMatrixEvent {
  type: string;
  sender?: string;
  origin_server_ts?: number;
  content?: Record<string, unknown>;
}

export interface SwCallState {
  /** Track recent room notifications to coalesce rapid E2EE bursts (e.g. m.call.* events). */
  lastRoomPushAt: Map<string, number>;
  /** Suppress redundant "Новое сообщение" pushes while a room is actively ringing (m.call.candidates burst). */
  activeRingUntilByRoom: Map<string, number>;
  /** Active incoming call ring Matrix event ID per room (so ring_end / click marks it ended). */
  activeRingEventIdByRoom: Map<string, string>;
  /** Active incoming call_id per room (once resolved from Matrix event). */
  activeRingCallIdByRoom: Map<string, string>;
  /** Ended call_ids so late/reordered ring pulses do not vibrate or show call actions again. */
  endedCallIds: Set<string>;
  /** Ended ru.gaziva.call.ring event_ids so late repeat pulses (ring_seq > 0) are suppressed. */
  endedEventIds: Set<string>;
  /** Rooms whose latest call ring has ended (cleared as soon as a new call arrives). */
  endedRingRooms: Set<string>;
  /** Timestamp of latest ring_end / user answer-reject per room. */
  lastRingEndAtByRoom: Map<string, number>;
  /** Reason of latest ring_end / user answer-reject per room ('answered' | 'declined' | 'ended' | ...). */
  lastRingEndReasonByRoom: Map<string, string>;
}

export type SwCallPolicyState = SwCallState;

export const CALL_NOTIFICATION_ACTIONS: readonly SwNotificationAction[] = [
  { action: 'answer', title: 'Ответить' },
  { action: 'reject', title: 'Отклонить' },
];

export function createSwCallState(): SwCallState {
  return {
    lastRoomPushAt: new Map<string, number>(),
    activeRingUntilByRoom: new Map<string, number>(),
    activeRingEventIdByRoom: new Map<string, string>(),
    activeRingCallIdByRoom: new Map<string, string>(),
    endedCallIds: new Set<string>(),
    endedEventIds: new Set<string>(),
    endedRingRooms: new Set<string>(),
    lastRingEndAtByRoom: new Map<string, number>(),
    lastRingEndReasonByRoom: new Map<string, string>(),
  };
}

function rememberBounded(set: Set<string>, value: string, maxEntries = MAX_TRACKED_ENDED_IDS): void {
  if (set.has(value)) {
    set.delete(value);
  } else if (set.size >= maxEntries) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) {
      set.delete(oldest);
    }
  }
  set.add(value);
}

export type SwEventCache = Map<string, SwFetchedMatrixEvent>;

export function createSwEventCache(): SwEventCache {
  return new Map<string, SwFetchedMatrixEvent>();
}

/**
 * Bounded LRU cache for fetched Matrix events keyed by `${roomId}:${eventId}`.
 * Repeat call pulses (`ringSeq > 0`) reuse the cached event without hitting Synapse again.
 * `null` fetch failures (e.g. Doze radio wake-up timeout on pulse 0) are NOT cached so pulse 1 retries.
 */
export async function getCachedOrFetchEvent(
  cache: SwEventCache,
  roomId: string,
  eventId: string,
  fetchFn: () => Promise<SwFetchedMatrixEvent | null>,
  maxEntries = MAX_SW_EVENT_CACHE_SIZE,
): Promise<SwFetchedMatrixEvent | null> {
  const key = `${roomId}:${eventId}`;
  const cached = cache.get(key);
  if (cached) {
    cache.delete(key);
    cache.set(key, cached);
    return cached;
  }
  const fetched = await fetchFn();
  if (fetched) {
    if (cache.size >= maxEntries) {
      const oldestKey = cache.keys().next().value;
      if (oldestKey !== undefined) {
        cache.delete(oldestKey);
      }
    }
    cache.set(key, fetched);
  }
  return fetched;
}

function normalizePushSound(value: unknown): SwPushSound {
  if (value === 'ring' || value === 'ring_end') {
    return value;
  }
  return null;
}

/**
 * Pure parser for Web Push JSON payloads produced by Sygnal (flat or nested under `notification`).
 */
export function parsePushPayloadData(raw: unknown): ParsedPushPayload {
  const empty: ParsedPushPayload = {
    roomId: null,
    eventId: null,
    unread: null,
    sound: null,
    ringSeq: 0,
    pushedAtMs: null,
  };
  if (!raw || typeof raw !== 'object') {
    return empty;
  }
  const top = raw as Record<string, unknown>;
  const notif =
    typeof top.notification === 'object' && top.notification !== null
      ? (top.notification as Record<string, unknown>)
      : top;

  const rawRoomId =
    typeof notif.room_id === 'string' && notif.room_id.length > 0
      ? notif.room_id
      : typeof top.room_id === 'string' && top.room_id.length > 0
        ? top.room_id
        : null;

  const rawEventId =
    typeof notif.event_id === 'string' && notif.event_id.length > 0
      ? notif.event_id
      : typeof top.event_id === 'string' && top.event_id.length > 0
        ? top.event_id
        : null;

  let unread: number | null = null;
  const counts =
    typeof notif.counts === 'object' && notif.counts !== null
      ? (notif.counts as Record<string, unknown>)
      : typeof top.counts === 'object' && top.counts !== null
        ? (top.counts as Record<string, unknown>)
        : null;
  if (counts && typeof counts.unread === 'number' && Number.isFinite(counts.unread)) {
    unread = Math.max(0, Math.floor(counts.unread));
  } else if (typeof notif.unread === 'number' && Number.isFinite(notif.unread)) {
    unread = Math.max(0, Math.floor(notif.unread));
  } else if (typeof top.unread === 'number' && Number.isFinite(top.unread)) {
    unread = Math.max(0, Math.floor(top.unread));
  }

  const topTweaks =
    typeof top.tweaks === 'object' && top.tweaks !== null
      ? (top.tweaks as Record<string, unknown>)
      : null;
  const notifTweaks =
    typeof notif.tweaks === 'object' && notif.tweaks !== null
      ? (notif.tweaks as Record<string, unknown>)
      : null;

  const sound =
    normalizePushSound(top.sound) ??
    normalizePushSound(notif.sound) ??
    normalizePushSound(topTweaks?.sound) ??
    normalizePushSound(notifTweaks?.sound);

  const rawRingSeq =
    typeof top.ring_seq === 'number' && Number.isFinite(top.ring_seq)
      ? top.ring_seq
      : typeof notif.ring_seq === 'number' && Number.isFinite(notif.ring_seq)
        ? notif.ring_seq
        : 0;
  const ringSeq = rawRingSeq >= 0 ? Math.floor(rawRingSeq) : 0;

  const rawPushedAt =
    typeof top.pushed_at_ms === 'number' && Number.isFinite(top.pushed_at_ms)
      ? top.pushed_at_ms
      : typeof notif.pushed_at_ms === 'number' && Number.isFinite(notif.pushed_at_ms)
        ? notif.pushed_at_ms
        : null;
  const pushedAtMs = rawPushedAt !== null && rawPushedAt > 0 ? Math.floor(rawPushedAt) : null;

  return {
    roomId: rawRoomId,
    eventId: rawEventId,
    unread,
    sound,
    ringSeq,
    pushedAtMs,
  };
}

export function buildCallUrl(roomId: string | null, callId: string, answer = false): string {
  const params: string[] = [];
  if (roomId) {
    params.push(`room=${encodeURIComponent(roomId)}`);
  }
  params.push(`call=${encodeURIComponent(callId)}`);
  if (answer) {
    params.push('answer=1');
  }
  return `/?${params.join('&')}`;
}

function formatRingEndBody(reason: string): string {
  if (reason === 'answered') return 'Звонок принят';
  if (reason === 'declined') return 'Звонок отклонён';
  return 'Пропущенный звонок';
}

export interface ProcessPushInput {
  payload: ParsedPushPayload;
  matrixEvent: SwFetchedMatrixEvent | null;
  prefs: SwPrefsSnapshot;
  now: number;
}

export interface ProcessPushDeps {
  state: SwCallState;
  registration: SwRegistrationLike;
}

/**
 * Decides and executes notification side-effects for a decoded push event.
 */
export async function processPushNotification(
  input: ProcessPushInput,
  deps: ProcessPushDeps,
): Promise<void> {
  const { payload: rawPayload, matrixEvent, prefs, now } = input;
  // Normalize partial test payloads that omit optional metadata fields
  const payload: ParsedPushPayload = {
    roomId: rawPayload.roomId,
    eventId: rawPayload.eventId,
    unread: rawPayload.unread,
    sound: rawPayload.sound ?? null,
    ringSeq: typeof rawPayload.ringSeq === 'number' ? rawPayload.ringSeq : 0,
    pushedAtMs: rawPayload.pushedAtMs ?? null,
  };
  const { state, registration } = deps;

  const dnd = isDndActiveAt(
    {
      enabled: prefs.dndEnabled,
      from: prefs.dndFrom,
      to: prefs.dndTo,
      until: prefs.dndUntil,
    },
    now,
  );

  const isCallRing = Boolean(
    payload.roomId &&
      (matrixEvent?.type === CALL_RING_TYPE ||
        (matrixEvent === null && payload.sound === 'ring')),
  );

  const isCallRingEnd = Boolean(
    payload.roomId &&
      (matrixEvent?.type === CALL_RING_END_TYPE ||
        (matrixEvent === null && payload.sound === 'ring_end')),
  );

  // 1. Incoming call wake-up / continuous ringer pulse (`ru.gaziva.call.ring` or Doze fast-path `sound === 'ring'`)
  if (isCallRing && payload.roomId) {
    const roomId = payload.roomId;
    const content = matrixEvent?.content ?? {};
    const resolvedCallId =
      matrixEvent === null
        ? '*'
        : typeof content.call_id === 'string' && content.call_id
          ? content.call_id
          : payload.eventId ?? '*';

    const lifetime =
      typeof content.lifetime === 'number' && content.lifetime > 0
        ? content.lifetime
        : 60_000;
    const originTs =
      typeof matrixEvent?.origin_server_ts === 'number'
        ? matrixEvent.origin_server_ts
        : now;
    const ageMs = Math.max(0, now - originTs);

    const isEndedByEvent = Boolean(payload.eventId && state.endedEventIds.has(payload.eventId));
    const isEndedByCall = Boolean(
      resolvedCallId !== '*' && state.endedCallIds.has(resolvedCallId),
    );
    const isEndedFallbackRepeat = Boolean(
      resolvedCallId === '*' &&
        payload.ringSeq > 0 &&
        state.endedRingRooms.has(roomId) &&
        now - (state.lastRingEndAtByRoom.get(roomId) ?? 0) < 65_000,
    );

    if (isEndedByEvent || isEndedByCall || isEndedFallbackRepeat) {
      // Late out-of-order repeat pulse after ring_end / answer / reject:
      // show a quiet status update (for iOS Safari compliance) with NO vibration or call actions.
      const lastReason = state.lastRingEndReasonByRoom.get(roomId) ?? 'ended';
      await registration.showNotification('Gaziva', {
        body: formatRingEndBody(lastReason),
        tag: `call:${roomId}`,
        silent: true,
        renotify: false,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: {
          url: `/?room=${encodeURIComponent(roomId)}`,
          roomId,
        },
      });
      return;
    }

    if (ageMs > lifetime) {
      // Stale/delayed push -> show "Пропущенный звонок"
      await registration.showNotification('Gaziva', {
        body: 'Пропущенный звонок',
        tag: `call:${roomId}`,
        silent: dnd,
        renotify: false,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: {
          url: `/?room=${encodeURIComponent(roomId)}`,
          roomId,
        },
      });
      return;
    }

    // Active incoming call (or new call in the same room) -> clear ended room marker
    state.endedRingRooms.delete(roomId);
    state.lastRingEndReasonByRoom.delete(roomId);

    // If an earlier pulse in the same active ring already resolved callId, keep it;
    // if pulse 0 used fallback '*' and pulse 1 resolved real callId, upgrade to real callId!
    const prevActiveEventId = state.activeRingEventIdByRoom.get(roomId);
    const sameActiveEvent =
      !prevActiveEventId || !payload.eventId || prevActiveEventId === payload.eventId;
    const effectiveCallId =
      resolvedCallId !== '*'
        ? resolvedCallId
        : sameActiveEvent
          ? (state.activeRingCallIdByRoom.get(roomId) ?? '*')
          : '*';

    const silent = dnd && !prefs.callsBypassDnd;
    const callUrl = buildCallUrl(roomId, effectiveCallId);

    // Close any stale "Новое сообщение" that arrived from the encrypted m.call.invite,
    // and suppress duplicates from subsequent m.call.candidates while ringing.
    state.activeRingUntilByRoom.set(roomId, now + Math.min(lifetime, 65_000));
    if (payload.eventId) {
      state.activeRingEventIdByRoom.set(roomId, payload.eventId);
    }
    if (effectiveCallId !== '*') {
      state.activeRingCallIdByRoom.set(roomId, effectiveCallId);
    } else if (!sameActiveEvent) {
      state.activeRingCallIdByRoom.delete(roomId);
    }

    const roomNotifs = await registration
      .getNotifications({ tag: `room:${roomId}` })
      .catch(() => []);
    roomNotifs.forEach((n) => n.close());

    const callOptions: SwNotificationOptions = {
      body: 'Входящий звонок',
      tag: `call:${roomId}`,
      renotify: true,
      requireInteraction: true,
      silent,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge.png',
      data: {
        url: callUrl,
        roomId,
        callId: effectiveCallId,
        ...(payload.eventId ? { eventId: payload.eventId } : {}),
        isCall: true,
      },
      actions: CALL_NOTIFICATION_ACTIONS.map((a) => ({ ...a })),
    };
    if (!silent && prefs.vibrationPatternId !== 'off') {
      callOptions.vibrate = [...CALL_RING_VIBRATION];
    }

    await registration.showNotification('Gaziva', callOptions);
    return;
  }

  // 2. Call ring ended signal (`ru.gaziva.call.ring_end` or Doze fast-path `sound === 'ring_end'`)
  if (isCallRingEnd && payload.roomId) {
    const roomId = payload.roomId;
    const prevRingEventId = state.activeRingEventIdByRoom.get(roomId);
    const prevCallId = state.activeRingCallIdByRoom.get(roomId);

    state.activeRingUntilByRoom.delete(roomId);
    state.activeRingEventIdByRoom.delete(roomId);
    state.activeRingCallIdByRoom.delete(roomId);

    const content = matrixEvent?.content ?? {};
    const rawCallId =
      typeof content.call_id === 'string' && content.call_id
        ? content.call_id
        : '';
    const effectiveCallId = rawCallId || prevCallId || '';
    const reason = typeof content.reason === 'string' ? content.reason : 'ended';

    if (prevRingEventId) {
      rememberBounded(state.endedEventIds, prevRingEventId);
    }
    if (effectiveCallId && effectiveCallId !== '*') {
      rememberBounded(state.endedCallIds, effectiveCallId);
    }
    state.endedRingRooms.add(roomId);
    state.lastRingEndAtByRoom.set(roomId, now);
    state.lastRingEndReasonByRoom.set(roomId, reason);

    // Close both room-scoped `call:${roomId}` and call-scoped `call:${callId}` for safety
    const tagsToClose = new Set<string>([`call:${roomId}`]);
    if (effectiveCallId && effectiveCallId !== '*') {
      tagsToClose.add(`call:${effectiveCallId}`);
    }
    for (const tag of tagsToClose) {
      const existing = await registration.getNotifications({ tag }).catch(() => []);
      existing.forEach((n) => n.close());
    }

    // iOS Safari requirement: every push event MUST show a visible notification.
    await registration.showNotification('Gaziva', {
      body: formatRingEndBody(reason),
      tag: `call:${roomId}`,
      silent: true,
      renotify: false,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge.png',
      data: {
        url: `/?room=${encodeURIComponent(roomId)}`,
        roomId,
      },
    });
    return;
  }

  // 3. Regular message push (strictly "Новое сообщение" on lock screen — zero plaintext or room names)
  const roomId = payload.roomId;
  // While this room is actively ringing, silently refresh the active call notification on
  // subsequent encrypted events (e.g. m.call.candidates) so iOS gets a notification per push
  // without overwriting the call banner with "Новое сообщение".
  const ringUntil = roomId ? (state.activeRingUntilByRoom.get(roomId) ?? 0) : 0;
  if (roomId && ringUntil > 0 && ringUntil <= now) {
    state.activeRingUntilByRoom.delete(roomId);
    state.activeRingEventIdByRoom.delete(roomId);
    state.activeRingCallIdByRoom.delete(roomId);
  }
  if (
    roomId &&
    ringUntil > now &&
    (matrixEvent === null || matrixEvent.type === 'm.room.encrypted')
  ) {
    const existingCalls = await registration.getNotifications().catch(() => []);
    const activeCallNotif = existingCalls.find((n) => {
      const d = n.data as SwNotificationData | undefined;
      return Boolean(d?.isCall && d.roomId === roomId);
    });
    if (activeCallNotif) {
      const silentUpdate: SwNotificationOptions = {
        body: 'Входящий звонок',
        tag: activeCallNotif.tag,
        renotify: false,
        requireInteraction: true,
        silent: true,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: activeCallNotif.data as SwNotificationData | undefined,
        actions: CALL_NOTIFICATION_ACTIONS.map((a) => ({ ...a })),
      };
      await registration.showNotification('Gaziva', silentUpdate);
      return;
    }
  }

  const tag = roomId ? `room:${roomId}` : 'gaziva-new';
  const prevPushTs = roomId ? (state.lastRoomPushAt.get(roomId) ?? 0) : 0;
  const isBurst = Boolean(roomId && now - prevPushTs < 10_000);
  if (roomId) {
    state.lastRoomPushAt.set(roomId, now);
  }

  const targetUrl = roomId ? `/?room=${encodeURIComponent(roomId)}` : '/';
  const options: SwNotificationOptions = {
    body: 'Новое сообщение',
    tag,
    renotify: !isBurst,
    silent: dnd || isBurst,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    data: { url: targetUrl, roomId },
  };
  if (prefs.vibrate && !dnd && !isBurst) {
    options.vibrate = [120];
  }

  await registration.showNotification('Gaziva', options);
}

export interface ProcessNotificationClickInput {
  action: string;
  notifData?: SwNotificationData;
  now?: number;
}

export interface ProcessNotificationClickDeps {
  state: SwCallState;
  getWindowClients: () => Promise<readonly SwWindowClientLike[]>;
  openWindow: (url: string) => Promise<unknown>;
  sendRingEnd: (
    roomId: string,
    callId: string,
    reason: string,
    eventId?: string | null,
  ) => Promise<void>;
}

function recordEndedFromClick(
  state: SwCallState,
  roomId: string | null,
  callId: string | null,
  eventId: string | null,
  reason: string,
  now: number,
): void {
  if (callId && callId !== '*') {
    rememberBounded(state.endedCallIds, callId);
  }
  if (eventId) {
    rememberBounded(state.endedEventIds, eventId);
  }
  if (roomId) {
    const prevRingEventId = state.activeRingEventIdByRoom.get(roomId);
    if (prevRingEventId) {
      rememberBounded(state.endedEventIds, prevRingEventId);
    }
    const prevCallId = state.activeRingCallIdByRoom.get(roomId);
    if (prevCallId && prevCallId !== '*') {
      rememberBounded(state.endedCallIds, prevCallId);
    }
    state.activeRingUntilByRoom.delete(roomId);
    state.activeRingEventIdByRoom.delete(roomId);
    state.activeRingCallIdByRoom.delete(roomId);
    state.endedRingRooms.add(roomId);
    state.lastRingEndAtByRoom.set(roomId, now);
    state.lastRingEndReasonByRoom.set(roomId, reason);
  }
}

/**
 * Handles notification clicks (call action buttons, call body tap, and regular room taps).
 */
export async function processNotificationClick(
  input: ProcessNotificationClickInput,
  deps: ProcessNotificationClickDeps,
): Promise<void> {
  const { action, notifData, now = Date.now() } = input;
  const { state, getWindowClients, openWindow, sendRingEnd } = deps;

  const roomId = notifData?.roomId ?? null;
  const callId = notifData?.callId ?? null;
  const eventId = notifData?.eventId ?? null;
  const baseTargetUrl =
    notifData?.url ??
    (notifData?.isCall && callId
      ? buildCallUrl(roomId, callId)
      : roomId
        ? `/?room=${encodeURIComponent(roomId)}`
        : '/');

  const windowClients = await getWindowClients();
  const existing = windowClients[0];

  // Handle call action buttons ("Ответить" / "Отклонить")
  if (action === 'reject' && callId) {
    recordEndedFromClick(state, roomId, callId, eventId, 'declined', now);
    if (existing) {
      existing.postMessage({
        type: 'CALL_ACTION',
        action: 'reject',
        callId,
        roomId,
      });
      return;
    }
    // Closed app: send unencrypted ring_end { reason: 'declined' } so caller hangs up immediately
    if (roomId) {
      await sendRingEnd(roomId, callId, 'declined', eventId);
    }
    return;
  }

  if (action === 'answer' && callId) {
    recordEndedFromClick(state, roomId, callId, eventId, 'answered', now);
    if (existing) {
      await existing.focus();
      if (roomId) {
        existing.postMessage({ type: 'OPEN_ROOM', roomId });
      }
      existing.postMessage({
        type: 'CALL_ACTION',
        action: 'answer',
        callId,
        roomId,
      });
      return;
    }
    await openWindow(buildCallUrl(roomId, callId, true));
    return;
  }

  // Click on the body of a call notification -> focus window, open room, and un-minimize call UI
  if (!action && notifData?.isCall && callId) {
    if (existing) {
      await existing.focus();
      if (roomId) {
        existing.postMessage({ type: 'OPEN_ROOM', roomId });
      }
      existing.postMessage({
        type: 'CALL_ACTION',
        action: 'focus',
        callId,
        roomId,
      });
      return;
    }
    await openWindow(baseTargetUrl);
    return;
  }

  // Default notification tap -> focus & open the target room
  if (existing) {
    await existing.focus();
    if (roomId) {
      existing.postMessage({ type: 'OPEN_ROOM', roomId });
    }
    return;
  }
  await openWindow(baseTargetUrl);
}
