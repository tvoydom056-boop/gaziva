/// <reference lib="webworker" />

import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, precacheAndRoute, type PrecacheEntry } from 'workbox-precaching';
import { registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: Array<PrecacheEntry | string>;
};

interface GazivaNotificationOptions extends NotificationOptions {
  renotify?: boolean;
}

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

self.addEventListener('push', (event: PushEvent) => {
  // iOS Safari requirement: EVERY push event MUST display a visible notification,
  // otherwise Safari revokes the push subscription. Never put message text here.
  const options: GazivaNotificationOptions = {
    body: 'Новое сообщение',
    tag: 'gaziva-new',
    renotify: true,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    data: { url: '/' },
  };
  event.waitUntil(self.registration.showNotification('Gaziva', options));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const notifData = event.notification.data as { url?: string } | undefined;
  const targetUrl = notifData?.url ?? '/';

  event.waitUntil(
    (async () => {
      const windowClients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      const existing = windowClients[0];
      if (existing) {
        await existing.focus();
        return;
      }
      await self.clients.openWindow(targetUrl);
    })(),
  );
});
