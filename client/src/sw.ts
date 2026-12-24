/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';
import {
  readSwAuthSnapshot,
  readSwPrefsSnapshot,
  type SwAuthSnapshot,
} from './lib/swBridge';
import {
  CALL_RING_END_TYPE,
  CALL_RING_TYPE,
  createSwCallState,
  createSwEventCache,
  getCachedOrFetchEvent,
  parsePushPayloadData,
  processNotificationClick,
  processPushNotification,
  type ParsedPushPayload,
  type SwFetchedMatrixEvent,
  type SwNotificationAction,
  type SwNotificationData,
} from './lib/swCallPolicy';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

interface GazivaNotificationOptions extends NotificationOptions {
  renotify?: boolean;
  vibrate?: number[];
  actions?: SwNotificationAction[];
}

const CALL_FETCH_TIMEOUT_MS = 1800;
const DEFAULT_FETCH_TIMEOUT_MS = 4000;

const swCallState = createSwCallState();
const swEventCache = createSwEventCache();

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
    return parsePushPayloadData(event.data?.json());
  } catch {
    return parsePushPayloadData(null);
  }
}

async function fetchMatrixEvent(
  auth: SwAuthSnapshot,
  roomId: string,
  eventId: string,
  timeoutMs = DEFAULT_FETCH_TIMEOUT_MS,
): Promise<SwFetchedMatrixEvent | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const base = auth.baseUrl.replace(/\/+$/, '');
    const url = `${base}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/event/${encodeURIComponent(eventId)}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${auth.accessToken}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = (await res.json()) as SwFetchedMatrixEvent;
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

  // Inspect event type via Matrix API (cached across repeat ring pulses)
  let matrixEvent: SwFetchedMatrixEvent | null = null;
  const { roomId, eventId } = payload;
  if (auth && roomId && eventId) {
    const timeoutMs =
      payload.sound === 'ring' || payload.sound === 'ring_end'
        ? CALL_FETCH_TIMEOUT_MS
        : DEFAULT_FETCH_TIMEOUT_MS;
    matrixEvent = await getCachedOrFetchEvent(
      swEventCache,
      roomId,
      eventId,
      () => fetchMatrixEvent(auth, roomId, eventId, timeoutMs),
    );
  }

  // Skip app badge updates during incoming call ring pulses so badge numbers don't flash
  if (payload.sound !== 'ring' && matrixEvent?.type !== CALL_RING_TYPE) {
    await updateAppBadgeFromPush(payload.unread);
  }

  await processPushNotification(
    {
      payload,
      matrixEvent,
      prefs,
      now: Date.now(),
    },
    {
      state: swCallState,
      registration: {
        getNotifications: (filter) => self.registration.getNotifications(filter),
        showNotification: (title, options) =>
          self.registration.showNotification(title, options as GazivaNotificationOptions | undefined),
      },
    },
  );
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
  const notifData = event.notification.data as SwNotificationData | undefined;

  event.waitUntil(
    processNotificationClick(
      {
        action: event.action,
        notifData,
      },
      {
        state: swCallState,
        getWindowClients: () =>
          self.clients.matchAll({
            type: 'window',
            includeUncontrolled: true,
          }),
        openWindow: (url) => self.clients.openWindow(url),
        sendRingEnd: async (roomId, callId, reason, eventId) => {
          const auth = await readSwAuthSnapshot();
          if (!auth) return;
          let resolvedCallId = callId;
          if (resolvedCallId === '*' && eventId) {
            const fetched = await getCachedOrFetchEvent(
              swEventCache,
              roomId,
              eventId,
              () => fetchMatrixEvent(auth, roomId, eventId, CALL_FETCH_TIMEOUT_MS),
            );
            const cid = fetched?.content?.call_id;
            if (typeof cid === 'string' && cid) {
              resolvedCallId = cid;
            }
          }
          await sendSwCallRingEnd(auth, roomId, resolvedCallId, reason);
        },
      },
    ),
  );
});
