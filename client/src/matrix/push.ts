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

export const PUSH_DISABLED_STORAGE_KEY = 'gaziva:push-disabled';

function isPushExplicitlyDisabled(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage?.getItem(PUSH_DISABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

function setPushExplicitlyDisabled(disabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    if (disabled) {
      window.localStorage?.setItem(PUSH_DISABLED_STORAGE_KEY, '1');
    } else {
      window.localStorage?.removeItem(PUSH_DISABLED_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors in private mode / tests
  }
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

function buildPusherFromSubscription(
  subscription: PushSubscription,
): IPusherRequest {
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

  return {
    kind: 'http',
    app_id: config.pushAppId,
    pushkey: p256dh,
    app_display_name: 'Gaziva',
    device_display_name: getDeviceDisplayLabel(),
    lang: 'ru',
    data,
    append: false,
  };
}

async function subscribeAndRegisterPusher(client: MatrixClient): Promise<void> {
  const registration = await navigator.serviceWorker.ready;
  const applicationServerKey = base64UrlToUint8Array(config.vapidPublicKey);

  let subscription = await registration.pushManager.getSubscription();
  if (!subscription) {
    subscription = await registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey,
    });
  }

  const pusher = buildPusherFromSubscription(subscription);
  await client.setPusher(pusher);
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

  await subscribeAndRegisterPusher(client);
  setPushExplicitlyDisabled(false);
}

/**
 * Automatically subscribes and registers the Matrix HTTP pusher when the browser
 * already has `Notification.permission === 'granted'` (unless the user explicitly
 * turned push off in Settings). Never prompts `requestPermission()`.
 */
export async function ensurePushSubscribedIfGranted(
  client: MatrixClient,
): Promise<boolean> {
  if (
    !isPushSupported() ||
    isIosNonStandalone() ||
    !config.vapidPublicKey ||
    Notification.permission !== 'granted' ||
    isPushExplicitlyDisabled()
  ) {
    return false;
  }

  try {
    const status = await getPushStatus(client);
    if (status.enabled) {
      return true;
    }
    await subscribeAndRegisterPusher(client);
    return true;
  } catch {
    return false;
  }
}

export async function disablePush(client: MatrixClient): Promise<void> {
  setPushExplicitlyDisabled(true);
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

export interface ServerCallPushTestOptions {
  delaySec?: number;
  durationSec?: number;
}

export interface ServerCallPushTestResult {
  devices?: number;
  delaySec: number;
  durationSec: number;
}

export interface ServerCallPushTestHandle {
  started: Promise<ServerCallPushTestResult>;
  done: Promise<void>;
  cancel: () => Promise<void>;
}

/**
 * Triggers a real server-side background call push test via `POST /api/push-test`.
 * The backend runs the `delaySec` wait + `Urgency: high` Sygnal ring loop + `ring_end`
 * server-side so the phone wakes up even when locked immediately (when mobile Chrome
 * freezes client-side JS timers).
 */
export function triggerServerCallPushTest(
  client: MatrixClient,
  roomId?: string | null,
  opts?: ServerCallPushTestOptions,
): ServerCallPushTestHandle {
  const delaySec = opts?.delaySec ?? 5;
  const durationSec = opts?.durationSec ?? 12;
  const token = client.getAccessToken?.();
  const rawBase = client.getHomeserverUrl?.() || config.baseUrl;
  const cleanBase = rawBase.replace(/\/+$/, '');
  const endpointUrl = `${cleanBase}/api/push-test`;

  let cancelled = false;
  let startCompleted = false;
  let stopSent = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let resolveSleep: (() => void) | null = null;

  const sendStop = async (): Promise<void> => {
    if (stopSent || !token || typeof fetch !== 'function') return;
    stopSent = true;
    try {
      await fetch(endpointUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          action: 'stop',
          ...(roomId ? { room_id: roomId } : {}),
        }),
      });
    } catch {
      // Non-fatal on teardown / offline cancel
    }
  };

  const cancel = async (): Promise<void> => {
    cancelled = true;
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
    resolveSleep?.();
    await sendStop();
  };

  const started = (async (): Promise<ServerCallPushTestResult> => {
    if (!token || typeof fetch !== 'function') {
      throw new Error('Сессия не авторизована для проверки уведомлений');
    }

    const res = await fetch(endpointUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        action: 'start',
        ...(roomId ? { room_id: roomId } : {}),
        delay_sec: delaySec,
        duration_sec: durationSec,
      }),
    });

    const data = (await res.json().catch(() => null)) as
      | {
          ok?: boolean;
          detail?: unknown;
          error?: unknown;
          devices?: unknown;
          delay_sec?: unknown;
          duration_sec?: unknown;
        }
      | null;

    if (!res.ok) {
      const detail =
        typeof data?.detail === 'string' && data.detail.trim()
          ? data.detail
          : typeof data?.error === 'string' && data.error.trim()
            ? data.error
            : `Не удалось запустить проверку звонка (${res.status})`;
      throw new Error(detail);
    }

    startCompleted = true;
    if (cancelled) {
      await sendStop();
    }

    return {
      devices: typeof data?.devices === 'number' ? data.devices : undefined,
      delaySec:
        typeof data?.delay_sec === 'number' ? data.delay_sec : delaySec,
      durationSec:
        typeof data?.duration_sec === 'number'
          ? data.duration_sec
          : durationSec,
    };
  })();

  const done = (async (): Promise<void> => {
    const info = await started;
    if (cancelled) return;
    const totalMs = Math.max(0, (info.delaySec + info.durationSec) * 1000);
    if (totalMs > 0) {
      await new Promise<void>((resolve) => {
        resolveSleep = resolve;
        timerId = setTimeout(() => {
          timerId = null;
          resolve();
        }, totalMs);
      });
    }
    if (cancelled && startCompleted) {
      await sendStop();
    }
  })();

  // Prevent unhandled rejection warning if caller only awaits `started` or `done`
  void done.catch(() => {});

  return { started, done, cancel };
}
