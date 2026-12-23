import type { IPusherRequest, MatrixClient } from 'matrix-js-sdk';
import { config } from '../config';
import { base64UrlToUint8Array } from '../lib/base64url';

export interface PushStatus {
  supported: boolean;
  iosNeedsStandalone: boolean;
  permission: NotificationPermission | 'unsupported';
  enabled: boolean;
  vapidConfigured: boolean;
}

interface WebPushPusherData {
  url: string;
  format: string;
  endpoint: string;
  auth: string;
}

interface IosNavigator extends Navigator {
  standalone?: boolean;
}

export function isPushSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  );
}

export function isIosNonStandalone(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent;
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  if (!isIos) return false;

  const nav = navigator as IosNavigator;
  const standaloneMedia = window.matchMedia('(display-mode: standalone)').matches;
  return !nav.standalone && !standaloneMedia;
}

function getDeviceDisplayLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return 'Gaziva iPhone';
  if (/iPad/i.test(ua)) return 'Gaziva iPad';
  if (/Android/i.test(ua)) return 'Gaziva Android';
  if (/Mac/i.test(ua)) return 'Gaziva macOS';
  if (/Windows/i.test(ua)) return 'Gaziva Windows';
  return 'Gaziva Web';
}

export async function getPushStatus(client: MatrixClient): Promise<PushStatus> {
  const supported = isPushSupported();
  const iosNeedsStandalone = isIosNonStandalone();
  const vapidConfigured = config.vapidPublicKey.length > 0;

  if (!supported) {
    return {
      supported: false,
      iosNeedsStandalone,
      permission: 'unsupported',
      enabled: false,
      vapidConfigured,
    };
  }

  let enabled = false;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const sub = await registration?.pushManager.getSubscription();
    const p256dh = sub?.toJSON().keys?.p256dh;
    if (sub && p256dh) {
      const { pushers } = await client.getPushers();
      enabled = pushers.some(
        (p) => p.app_id === config.pushAppId && p.pushkey === p256dh,
      );
    }
  } catch {
    enabled = false;
  }

  return {
    supported,
    iosNeedsStandalone,
    permission: Notification.permission,
    enabled,
    vapidConfigured,
  };
}

export async function enablePush(client: MatrixClient): Promise<void> {
  if (!isPushSupported()) {
    throw new Error('Уведомления не поддерживаются в этом браузере');
  }
  if (isIosNonStandalone()) {
    throw new Error(
      'На iPhone уведомления работают только после добавления на экран «Домой»',
    );
  }
  if (!config.vapidPublicKey) {
    throw new Error('VAPID-ключ не настроен в сборке клиента');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Доступ к уведомлениям запрещён');
  }

  const registration = await navigator.serviceWorker.ready;
  const applicationServerKey = base64UrlToUint8Array(config.vapidPublicKey);

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }

  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  const endpoint = json.endpoint;

  if (!p256dh || !auth || !endpoint) {
    throw new Error('Браузер вернул неполную Web Push подписку');
  }

  const data: WebPushPusherData = {
    url: config.pushGatewayUrl,
    format: 'event_id_only',
    endpoint,
    auth,
  };

  const pusher: IPusherRequest = {
    kind: 'http',
    app_id: config.pushAppId,
    pushkey: p256dh,
    app_display_name: 'Gaziva',
    device_display_name: getDeviceDisplayLabel(),
    lang: 'ru',
    data,
    append: false,
  };

  await client.setPusher(pusher);
}

export async function disablePush(client: MatrixClient): Promise<void> {
  if (!isPushSupported()) return;

  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) return;

  const p256dh = subscription.toJSON().keys?.p256dh;
  if (p256dh) {
    // removePusher sends POST /pushers/set with kind: null per Matrix spec
    await client.removePusher(p256dh, config.pushAppId);
  }

  await subscription.unsubscribe();
}

export async function sendTestNotification(): Promise<void> {
  if (!isPushSupported()) {
    throw new Error('Уведомления не поддерживаются');
  }
  if (Notification.permission !== 'granted') {
    throw new Error('Сначала включите уведомления');
  }
  const registration = await navigator.serviceWorker.ready;
  await registration.showNotification('Gaziva', {
    body: 'Новое сообщение (тест)',
    tag: 'gaziva-test',
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    data: { url: '/' },
  });
}
