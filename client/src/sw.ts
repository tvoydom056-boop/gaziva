/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import {
  getVibrationSequence,
  isDndActiveAt,
  readSwAuthSnapshot,
  readSwPrefsSnapshot,
  type SwAuthSnapshot,
} from './lib/swBridge';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

interface GazivaNotificationAction {
  action: string;
  title: string;
}

interface GazivaNotificationOptions extends NotificationOptions {
  renotify?: boolean;
  vibrate?: number[];
  actions?: GazivaNotificationAction[];
}

interface ParsedPushPayload {
  roomId: string | null;
  eventId: string | null;
  unread: number | null;
}

interface FetchedMatrixEvent {
  type: string;
  sender?: string;
  origin_server_ts?: number;
  content?: Record<string, unknown>;
}

const CALL_RING_TYPE = 'ru.gaziva.call.ring';
const CALL_RING_END_TYPE = 'ru.gaziva.call.ring_end';

// Track recent room notifications to coalesce rapid E2EE bursts (e.g. m.call.* events)
const lastRoomPushAt = new Map<string, number>();
// Suppress redundant "Новое сообщение" pushes while a room is actively ringing (m.call.candidates burst)
const activeRingUntilByRoom = new Map<string, number>();
// Track active call rings so ring_end stops re-notifying immediately
const endedCallIds = new Set<string>();

self.addEventListener('install', () => {
  void self.skipWaiting();
});
clientsClaim();

cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);

// Explicitly bypass cache for all Matrix, Synapse, and Gaziva API (/api/*) endpoints —
// never cache messages, keys, media, or Whisper STT audio/transcripts.
registerRoute(
  ({ url }) =>
    url.pathname.startsWith('/_matrix/') ||
    url.pathname.startsWith('/_synapse/') ||
    url.pathname.startsWith('/api/'),
  ({ request }) => fetch(request),
);

self.addEventListener('message', (event: ExtendableMessageEvent) => {
  const data = event.data as { type?: string } | undefined;
  if (data?.type === 'SKIP_WAITING') {
    void self.skipWaiting();
  }
});

function parsePushPayload(event: PushEvent): ParsedPushPayload {
  try {
    const raw = event.data?.json() as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== 'object') {
      return { roomId: null, eventId: null, unread: null };
    }
    const notif =
      typeof raw.notification === 'object' && raw.notification !== null
        ? (raw.notification as Record<string, unknown>)
        : raw;

    const roomId =
      typeof notif.room_id === 'string' && notif.room_id.length > 0
        ? notif.room_id
        : null;
    const eventId =
      typeof notif.event_id === 'string' && notif.event_id.length > 0
        ? notif.event_id
        : null;

    let unread: number | null = null;
    const counts =
      typeof notif.counts === 'object' && notif.counts !== null
        ? (notif.counts as Record<string, unknown>)
        : null;
    if (counts && typeof counts.unread === 'number' && Number.isFinite(counts.unread)) {
      unread = Math.max(0, Math.floor(counts.unread));
    } else if (typeof notif.unread === 'number' && Number.isFinite(notif.unread)) {
      unread = Math.max(0, Math.floor(notif.unread));
    }

    return { roomId, eventId, unread };
  } catch {
    return { roomId: null, eventId: null, unread: null };
  }
}

async function fetchMatrixEvent(
  auth: SwAuthSnapshot,
  roomId: string,
  eventId: string,
): Promise<FetchedMatrixEvent | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const base = auth.baseUrl.replace(/\/+$/, '');
    const url = `${base}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as FetchedMatrixEvent;
    return data && typeof data.type === 'string' ? data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function sendSwCallRingEnd(
  auth: SwAuthSnapshot,
  roomId: string,
  callId: string,
  reason: string,
): Promise<void> {
  try {
    const base = auth.baseUrl.replace(/\/+$/, '');
    const txnId = `sw${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const url = `${base}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(CALL_RING_END_TYPE)}/${encodeURIComponent(txnId)}`;
    await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${auth.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ call_id: callId, reason }),
    });
  } catch {
    // ignore network failures
  }
}

async function updateAppBadgeFromPush(unread: number | null): Promise<void> {
  if (unread === null) return;
  const nav = self.navigator as Navigator & {
    setAppBadge?: (count?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  try {
    if (unread > 0 && typeof nav.setAppBadge === 'function') {
      await nav.setAppBadge(unread);
    } else if (unread === 0 && typeof nav.clearAppBadge === 'function') {
      await nav.clearAppBadge();
    }
  } catch {
    // ignore unsupported badge APIs
  }
}

async function handlePushEvent(event: PushEvent): Promise<void> {
  const payload = parsePushPayload(event);
  const [prefs, auth] = await Promise.all([
    readSwPrefsSnapshot(),
    readSwAuthSnapshot(),
  ]);

  await updateAppBadgeFromPush(payload.unread);

  const now = Date.now();
  const dnd = isDndActiveAt(
    {
      enabled: prefs.dndEnabled,
      from: prefs.dndFrom,
      to: prefs.dndTo,
      until: prefs.dndUntil,
    },
    now,
  );

  // Inspect event type via Matrix API when event_id_only payload & auth are available
  let matrixEvent: FetchedMatrixEvent | null = null;
  if (auth && payload.roomId && payload.eventId) {
    matrixEvent = await fetchMatrixEvent(auth, payload.roomId, payload.eventId);
  }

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

    if (ageMs > lifetime || endedCallIds.has(callId)) {
      // Stale/delayed push -> show "Пропущенный звонок"
      await self.registration.showNotification('Gaziva', {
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
    const callUrl = `/?room=${encodeURIComponent(payload.roomId)}&call=${encodeURIComponent(callId)}`;

    // Закрываем возможный «Новое сообщение», который успел прийти от зашифрованного m.call.invite,
    // и не дублируем его на последующих m.call.candidates пока идёт дозвон.
    activeRingUntilByRoom.set(payload.roomId, now + Math.min(lifetime, 65_000));
    const roomNotifs = await self.registration
      .getNotifications({ tag: `room:${payload.roomId}` })
      .catch(() => []);
    roomNotifs.forEach((n) => n.close());

    const callOptions: GazivaNotificationOptions = {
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
      actions: [
        { action: 'answer', title: 'Ответить' },
        { action: 'reject', title: 'Отклонить' },
      ],
    };
    if (vibSeq.length > 0 && !silent) {
      callOptions.vibrate = vibSeq;
    }

    await self.registration.showNotification('Gaziva', callOptions);
    return;
  }

  // 2. Call ring ended signal (`ru.gaziva.call.ring_end`)
  if (matrixEvent?.type === CALL_RING_END_TYPE && payload.roomId) {
    activeRingUntilByRoom.delete(payload.roomId);
    const content = matrixEvent.content ?? {};
    const callId =
      typeof content.call_id === 'string' && content.call_id
        ? content.call_id
        : '';
    const reason = typeof content.reason === 'string' ? content.reason : 'ended';
    if (callId) {
      endedCallIds.add(callId);
      const existing = await self.registration
        .getNotifications({ tag: `call:${callId}` })
        .catch(() => []);
      existing.forEach((n) => n.close());
    }

    // iOS Safari requirement: every push event MUST show a visible notification.
    const body =
      reason === 'answered'
        ? 'Звонок принят'
        : reason === 'declined'
          ? 'Звонок отклонён'
          : 'Пропущенный звонок';

    await self.registration.showNotification('Gaziva', {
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
  // Если в этой комнате прямо сейчас идёт входящий звонок и прилетело ещё одно
  // зашифрованное событие (например m.call.candidates), обновляем call-уведомление тихо
  // (iOS требует показать уведомление на каждый push), не перебивая звонок баннером «Новое сообщение».
  const ringUntil = roomId ? (activeRingUntilByRoom.get(roomId) ?? 0) : 0;
  if (roomId && ringUntil > now && matrixEvent?.type === 'm.room.encrypted') {
    const existingCalls = await self.registration.getNotifications().catch(() => []);
    const activeCallNotif = existingCalls.find((n) => {
      const d = n.data as { roomId?: string; isCall?: boolean } | undefined;
      return d?.isCall && d.roomId === roomId;
    });
    if (activeCallNotif) {
      const silentUpdate: GazivaNotificationOptions = {
        body: 'Входящий звонок',
        tag: activeCallNotif.tag,
        renotify: false,
        requireInteraction: true,
        silent: true,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: activeCallNotif.data,
        actions: [
          { action: 'answer', title: 'Ответить' },
          { action: 'reject', title: 'Отклонить' },
        ],
      };
      await self.registration.showNotification('Gaziva', silentUpdate);
      return;
    }
  }
  const tag = roomId ? `room:${roomId}` : 'gaziva-new';
  const prevPushTs = roomId ? (lastRoomPushAt.get(roomId) ?? 0) : 0;
  const isBurst = Boolean(roomId && now - prevPushTs < 10_000);
  if (roomId) {
    lastRoomPushAt.set(roomId, now);
  }

  const targetUrl = roomId ? `/?room=${encodeURIComponent(roomId)}` : '/';
  const options: GazivaNotificationOptions = {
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

  await self.registration.showNotification('Gaziva', options);
}

self.addEventListener('push', (event: PushEvent) => {
  event.waitUntil(
    handlePushEvent(event).catch(() =>
      // Guaranteed fallback notification for iOS Safari subscription survival
      self.registration.showNotification('Gaziva', {
        body: 'Новое сообщение',
        tag: 'gaziva-new',
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: { url: '/' },
      }),
    ),
  );
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const action = event.action;
  const notifData = event.notification.data as
    | { url?: string; roomId?: string | null; callId?: string | null; isCall?: boolean }
    | undefined;
  const roomId = notifData?.roomId ?? null;
  const callId = notifData?.callId ?? null;
  const baseTargetUrl =
    notifData?.url ?? (roomId ? `/?room=${encodeURIComponent(roomId)}` : '/');

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      const existing = windowClients[0];

      // Handle call action buttons ("Ответить" / "Отклонить")
      if (action === 'reject' && callId) {
        endedCallIds.add(callId);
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
          const auth = await readSwAuthSnapshot();
          if (auth) {
            await sendSwCallRingEnd(auth, roomId, callId, 'declined');
          }
        }
        return;
      }

      if (action === 'answer' && callId) {
        endedCallIds.add(callId);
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
        const answerUrl = roomId
          ? `/?room=${encodeURIComponent(roomId)}&call=${encodeURIComponent(callId)}&answer=1`
          : `/?call=${encodeURIComponent(callId)}&answer=1`;
        await self.clients.openWindow(answerUrl);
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
      await self.clients.openWindow(baseTargetUrl);
    })(),
  );
});
