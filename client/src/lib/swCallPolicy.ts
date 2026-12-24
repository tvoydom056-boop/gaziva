/**
 * Pure Service Worker call push & notification click policy.
 * Must NOT reference `window`, `document`, `self`, or DOM APIs so it can be
 * imported in `sw.ts` (`tsconfig.sw.json`) and unit-tested under Vitest.
 */

import {
  getVibrationSequence,
  isDndActiveAt,
  type SwPrefsSnapshot,
} from './swBridge';

export const CALL_RING_TYPE = 'ru.gaziva.call.ring';
export const CALL_RING_END_TYPE = 'ru.gaziva.call.ring_end';

export interface SwNotificationAction {
  action: string;
  title: string;
}

export interface SwNotificationData {
  url?: string;
  roomId?: string | null;
  callId?: string | null;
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

export interface SwPushPayload {
  roomId: string | null;
  eventId: string | null;
  unread: number | null;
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
  /** Track ended call IDs so delayed rings don't re-notify as active calls. */
  endedCallIds: Set<string>;
}

export const CALL_NOTIFICATION_ACTIONS: readonly SwNotificationAction[] = [
  { action: 'answer', title: 'Ответить' },
  { action: 'reject', title: 'Отклонить' },
];

export function createSwCallState(): SwCallState {
  return {
    lastRoomPushAt: new Map<string, number>(),
    activeRingUntilByRoom: new Map<string, number>(),
    endedCallIds: new Set<string>(),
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

export interface ProcessPushInput {
  payload: SwPushPayload;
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
  const { payload, matrixEvent, prefs, now } = input;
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

  // 1. Incoming call wake-up signal (`ru.gaziva.call.ring`)
  if (matrixEvent?.type === CALL_RING_TYPE && payload.roomId) {
    const content = matrixEvent.content ?? {};
    const callId =
      typeof content.call_id === 'string' && content.call_id
        ? content.call_id
        : payload.eventId ?? `call-${now}`;
    const lifetime =
      typeof content.lifetime === 'number' && content.lifetime > 0
        ? content.lifetime
        : 60_000;
    const originTs =
      typeof matrixEvent.origin_server_ts === 'number'
        ? matrixEvent.origin_server_ts
        : now;
    const ageMs = Math.max(0, now - originTs);

    if (ageMs > lifetime || state.endedCallIds.has(callId)) {
      // Stale/delayed push -> show "Пропущенный звонок"
      await registration.showNotification('Gaziva', {
        body: 'Пропущенный звонок',
        tag: `call:${callId}`,
        silent: dnd,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: {
          url: `/?room=${encodeURIComponent(payload.roomId)}`,
          roomId: payload.roomId,
        },
      });
      return;
    }

    const silent = dnd && !prefs.callsBypassDnd;
    const vibSeq = silent ? [] : getVibrationSequence(prefs.vibrationPatternId);
    const callUrl = buildCallUrl(payload.roomId, callId);

    // Close any stale "Новое сообщение" that arrived from the encrypted m.call.invite,
    // and suppress duplicates from subsequent m.call.candidates while ringing.
    state.activeRingUntilByRoom.set(payload.roomId, now + Math.min(lifetime, 65_000));
    const roomNotifs = await registration
      .getNotifications({ tag: `room:${payload.roomId}` })
      .catch(() => []);
    roomNotifs.forEach((n) => n.close());

    const callOptions: SwNotificationOptions = {
      body: 'Входящий звонок',
      tag: `call:${callId}`,
      renotify: true,
      requireInteraction: true,
      silent,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge.png',
      data: {
        url: callUrl,
        roomId: payload.roomId,
        callId,
        isCall: true,
      },
      actions: CALL_NOTIFICATION_ACTIONS.map((a) => ({ ...a })),
    };
    if (vibSeq.length > 0 && !silent) {
      callOptions.vibrate = vibSeq;
    }

    await registration.showNotification('Gaziva', callOptions);
    return;
  }

  // 2. Call ring ended signal (`ru.gaziva.call.ring_end`)
  if (matrixEvent?.type === CALL_RING_END_TYPE && payload.roomId) {
    state.activeRingUntilByRoom.delete(payload.roomId);
    const content = matrixEvent.content ?? {};
    const callId =
      typeof content.call_id === 'string' && content.call_id
        ? content.call_id
        : '';
    const reason = typeof content.reason === 'string' ? content.reason : 'ended';
    if (callId) {
      state.endedCallIds.add(callId);
      const existing = await registration
        .getNotifications({ tag: `call:${callId}` })
        .catch(() => []);
      existing.forEach((n) => n.close());
    } else {
      const existingAll = await registration.getNotifications().catch(() => []);
      existingAll.forEach((n) => {
        const d = n.data as SwNotificationData | undefined;
        if (d?.isCall && d.roomId === payload.roomId) {
          n.close();
        }
      });
    }

    // iOS Safari requirement: every push event MUST show a visible notification.
    const body =
      reason === 'answered'
        ? 'Звонок принят'
        : reason === 'declined'
          ? 'Звонок отклонён'
          : 'Пропущенный звонок';

    await registration.showNotification('Gaziva', {
      body,
      tag: callId ? `call:${callId}` : 'gaziva-call',
      silent: true,
      icon: '/icons/icon-192.png',
      badge: '/icons/badge.png',
      data: {
        url: `/?room=${encodeURIComponent(payload.roomId)}`,
        roomId: payload.roomId,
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
  }
  if (roomId && ringUntil > now && matrixEvent?.type === 'm.room.encrypted') {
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
}

export interface ProcessNotificationClickDeps {
  state: SwCallState;
  getWindowClients: () => Promise<readonly SwWindowClientLike[]>;
  openWindow: (url: string) => Promise<unknown>;
  sendRingEnd: (roomId: string, callId: string, reason: string) => Promise<void>;
}

/**
 * Handles notification clicks (call action buttons, call body tap, and regular room taps).
 */
export async function processNotificationClick(
  input: ProcessNotificationClickInput,
  deps: ProcessNotificationClickDeps,
): Promise<void> {
  const { action, notifData } = input;
  const { state, getWindowClients, openWindow, sendRingEnd } = deps;

  const roomId = notifData?.roomId ?? null;
  const callId = notifData?.callId ?? null;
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
    state.endedCallIds.add(callId);
    if (roomId) {
      state.activeRingUntilByRoom.delete(roomId);
    }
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
      await sendRingEnd(roomId, callId, 'declined');
    }
    return;
  }

  if (action === 'answer' && callId) {
    state.endedCallIds.add(callId);
    if (roomId) {
      state.activeRingUntilByRoom.delete(roomId);
    }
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
