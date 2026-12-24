import type { MatrixClient } from 'matrix-js-sdk';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NotificationSettingsPanel } from '../../src/components/NotificationSettingsPanel';
import {
  dismissPushPrompt,
  isPushPromptDismissed,
  PUSH_PROMPT_DISMISSED_KEY,
  PushPromptBanner,
} from '../../src/components/PushPromptBanner';
import { config } from '../../src/config';
import {
  ensurePushSubscribedIfGranted,
  triggerServerCallPushTest,
  type PushStatus,
} from '../../src/matrix/push';
import { SettingsPage } from '../../src/pages/Settings';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

const TEST_VAPID_PUBLIC_KEY =
  'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U';

function makePush(overrides: Partial<PushStatus> = {}): PushStatus {
  return {
    supported: true,
    iosNeedsStandalone: false,
    permission: 'default',
    enabled: false,
    vapidConfigured: true,
    ...overrides,
  };
}

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('PushPromptBanner & push helpers', () => {
  let rootEl: HTMLDivElement;
  let root: Root;
  const origVapidKey = config.vapidPublicKey;

  beforeEach(() => {
    rootEl = document.createElement('div');
    document.body.appendChild(rootEl);
    root = createRoot(rootEl);
  });

  afterEach(() => {
    (config as { vapidPublicKey: string }).vapidPublicKey = origVapidKey;
    vi.restoreAllMocks();
    vi.useRealTimers();
    act(() => {
      root.unmount();
    });
    rootEl.remove();
  });

  it('renders nothing when push is already enabled', () => {
    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({ enabled: true, permission: 'granted' }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });

    expect(rootEl.querySelector('[data-testid="push-prompt-banner"]')).toBeNull();
  });

  it('shows browser-unblock warning without Enable button when permission is denied, and supports dismiss', () => {
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({ permission: 'denied', enabled: false }),
          busy: false,
          error: null,
          canInstallPwa: true,
          onEnable: vi.fn(),
          onInstallPwa: vi.fn(),
          onDismiss,
        }),
      );
    });

    const banner = rootEl.querySelector('[data-testid="push-prompt-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain(
      'Уведомления заблокированы в браузере — входящие звонки при закрытом приложении не будут видны. Откройте настройки сайта (значок слева от адреса) → Уведомления → Разрешить',
    );
    expect(rootEl.querySelector('[data-testid="push-prompt-enable"]')).toBeNull();
    expect(rootEl.querySelector('[data-testid="push-prompt-install"]')).toBeNull();

    const dismissBtn = rootEl.querySelector(
      '[data-testid="push-prompt-dismiss"]',
    ) as HTMLButtonElement | null;
    expect(dismissBtn).not.toBeNull();
    act(() => {
      dismissBtn?.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('renders nothing when push is unsupported without iOS standalone hint, or when vapid is not configured', () => {
    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({ supported: false, iosNeedsStandalone: false }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });
    expect(rootEl.querySelector('[data-testid="push-prompt-banner"]')).toBeNull();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({ vapidConfigured: false, iosNeedsStandalone: false }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });
    expect(rootEl.querySelector('[data-testid="push-prompt-banner"]')).toBeNull();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({
            supported: false,
            iosNeedsStandalone: true,
            vapidConfigured: false,
            permission: 'unsupported',
          }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });
    expect(rootEl.querySelector('[data-testid="push-prompt-banner"]')).toBeNull();
  });

  it('shows enable CTA when supported and vapid configured, calls onEnable, and disables while busy', () => {
    const onEnable = vi.fn();
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush(),
          busy: false,
          error: null,
          onEnable,
          onDismiss,
        }),
      );
    });

    const banner = rootEl.querySelector('[data-testid="push-prompt-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain(
      'Включите фоновые звонки, чтобы телефон звонил и вибрировал, даже когда Gaziva закрыта',
    );

    const enableBtn = rootEl.querySelector(
      '[data-testid="push-prompt-enable"]',
    ) as HTMLButtonElement | null;
    expect(enableBtn).not.toBeNull();
    expect(enableBtn?.textContent).toBe('Включить звонки');
    expect(enableBtn?.disabled).toBe(false);

    act(() => {
      enableBtn?.click();
    });
    expect(onEnable).toHaveBeenCalledTimes(1);

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush(),
          busy: true,
          error: null,
          onEnable,
          onDismiss,
        }),
      );
    });

    const busyBtn = rootEl.querySelector(
      '[data-testid="push-prompt-enable"]',
    ) as HTMLButtonElement | null;
    expect(busyBtn?.disabled).toBe(true);
  });

  it('renders PWA install secondary button when canInstallPwa is true and calls onInstallPwa', () => {
    const onInstallPwa = vi.fn();
    const onEnable = vi.fn();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush(),
          busy: false,
          error: null,
          canInstallPwa: true,
          onEnable,
          onInstallPwa,
          onDismiss: vi.fn(),
        }),
      );
    });

    const installBtn = rootEl.querySelector(
      '[data-testid="push-prompt-install"]',
    ) as HTMLButtonElement | null;
    expect(installBtn).not.toBeNull();
    expect(installBtn?.textContent).toBe('На главный экран');

    act(() => {
      installBtn?.click();
    });
    expect(onInstallPwa).toHaveBeenCalledTimes(1);
    expect(onEnable).not.toHaveBeenCalled();
  });

  it('shows iPhone standalone hint when iosNeedsStandalone is true even when supported is false (real iOS Safari)', () => {
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({
            supported: false,
            iosNeedsStandalone: true,
            vapidConfigured: true,
            permission: 'unsupported',
            enabled: false,
          }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss,
        }),
      );
    });

    const banner = rootEl.querySelector('[data-testid="push-prompt-banner"]');
    expect(banner).not.toBeNull();
    expect(banner?.textContent).toContain(
      'На iPhone добавьте Gaziva на экран «Домой», чтобы получать звонки при закрытом приложении',
    );
    expect(rootEl.querySelector('[data-testid="push-prompt-enable"]')).toBeNull();

    const dismissBtn = rootEl.querySelector(
      '[data-testid="push-prompt-dismiss"]',
    ) as HTMLButtonElement | null;
    expect(dismissBtn).not.toBeNull();
    act(() => {
      dismissBtn?.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('calls onDismiss when dismiss button is clicked and displays inline error', () => {
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush(),
          busy: false,
          error: 'Доступ к уведомлениям запрещён',
          onEnable: vi.fn(),
          onDismiss,
        }),
      );
    });

    const errEl = rootEl.querySelector('[data-testid="push-prompt-error"]');
    expect(errEl).not.toBeNull();
    expect(errEl?.getAttribute('role')).toBe('alert');
    expect(errEl?.textContent).toBe('Доступ к уведомлениям запрещён');

    const dismissBtn = rootEl.querySelector(
      '[data-testid="push-prompt-dismiss"]',
    ) as HTMLButtonElement | null;
    act(() => {
      dismissBtn?.click();
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('persists dismissal flag via storage helpers', () => {
    const storage = makeMemoryStorage();
    expect(PUSH_PROMPT_DISMISSED_KEY).toBe('gaziva:push-prompt-dismissed');
    expect(isPushPromptDismissed(storage)).toBe(false);

    dismissPushPrompt(storage);
    expect(storage.getItem(PUSH_PROMPT_DISMISSED_KEY)).toBe('1');
    expect(isPushPromptDismissed(storage)).toBe(true);
  });

  it('ensurePushSubscribedIfGranted auto-registers pusher when permission is granted and skips when default or denied', async () => {
    (config as { vapidPublicKey: string }).vapidPublicKey = TEST_VAPID_PUBLIC_KEY;

    const fakeSubscription = {
      toJSON: () => ({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc123',
        keys: { p256dh: 'p256dh_test_key', auth: 'auth_test_key' },
      }),
    };
    let currentSub: typeof fakeSubscription | null = null;
    const subscribeMock = vi.fn(async () => {
      currentSub = fakeSubscription;
      return fakeSubscription;
    });
    const fakeRegistration = {
      pushManager: {
        getSubscription: vi.fn(async () => currentSub),
        subscribe: subscribeMock,
      },
    };

    Object.defineProperty(window, 'PushManager', {
      configurable: true,
      writable: true,
      value: function PushManager() {},
    });
    Object.defineProperty(navigator, 'serviceWorker', {
      configurable: true,
      value: {
        getRegistration: vi.fn(async () => fakeRegistration),
        ready: Promise.resolve(fakeRegistration),
      },
    });

    const requestPermissionSpy = vi.fn();
    let currentPermission: NotificationPermission = 'default';
    Object.defineProperty(window, 'Notification', {
      configurable: true,
      writable: true,
      value: {
        get permission() {
          return currentPermission;
        },
        requestPermission: requestPermissionSpy,
      },
    });

    let serverPushers: Array<{ app_id: string; pushkey: string }> = [];
    const setPusherMock = vi.fn(async (p: { app_id: string; pushkey: string }) => {
      serverPushers = [{ app_id: p.app_id, pushkey: p.pushkey }];
    });
    const fakeClient = {
      getPushers: vi.fn(async () => ({ pushers: serverPushers })),
      setPusher: setPusherMock,
    } as unknown as MatrixClient;

    // 1. Skips when permission is 'default'
    expect(await ensurePushSubscribedIfGranted(fakeClient)).toBe(false);
    expect(setPusherMock).not.toHaveBeenCalled();

    // 2. Skips when permission is 'denied'
    currentPermission = 'denied';
    expect(await ensurePushSubscribedIfGranted(fakeClient)).toBe(false);
    expect(setPusherMock).not.toHaveBeenCalled();

    // 3. Auto-subscribes and registers pusher when permission is 'granted' and not enabled
    currentPermission = 'granted';
    expect(await ensurePushSubscribedIfGranted(fakeClient)).toBe(true);
    expect(requestPermissionSpy).not.toHaveBeenCalled();
    expect(subscribeMock).toHaveBeenCalledTimes(1);
    expect(setPusherMock).toHaveBeenCalledTimes(1);
    expect(setPusherMock).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'http',
        app_id: 'ru.gaziva.web',
        pushkey: 'p256dh_test_key',
      }),
    );

    // 4. No-op (returns true without re-registering) once already enabled on server
    expect(await ensurePushSubscribedIfGranted(fakeClient)).toBe(true);
    expect(setPusherMock).toHaveBeenCalledTimes(1);
  });

  it('triggerServerCallPushTest posts /api/push-test start, stop on cancel, and surfaces 400 detail error', async () => {
    vi.useFakeTimers();
    const fetchCalls: Array<{
      url: string;
      headers: Record<string, string>;
      body: Record<string, unknown>;
    }> = [];
    let nextResponse: { status: number; body: Record<string, unknown> } = {
      status: 200,
      body: { ok: true, devices: 1, delay_sec: 5, duration_sec: 12 },
    };

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        fetchCalls.push({
          url,
          headers: (init?.headers ?? {}) as Record<string, string>,
          body: JSON.parse((init?.body as string) ?? '{}') as Record<string, unknown>,
        });
        const snap = nextResponse;
        return {
          ok: snap.status >= 200 && snap.status < 300,
          status: snap.status,
          json: async () => snap.body,
        } as Response;
      }),
    );

    const fakeClient = {
      getAccessToken: () => 'tok_secret_123',
      getHomeserverUrl: () => 'https://chat.gaziva.ru/',
    } as unknown as MatrixClient;

    // 1. Successful start + full completion
    const handle = triggerServerCallPushTest(fakeClient, '!saved:chat.gaziva.ru', {
      delaySec: 5,
      durationSec: 12,
    });
    const startedInfo = await handle.started;
    expect(startedInfo).toEqual({ devices: 1, delaySec: 5, durationSec: 12 });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe('https://chat.gaziva.ru/api/push-test');
    expect(fetchCalls[0]?.headers.Authorization).toBe('Bearer tok_secret_123');
    expect(fetchCalls[0]?.body).toEqual({
      action: 'start',
      room_id: '!saved:chat.gaziva.ru',
      delay_sec: 5,
      duration_sec: 12,
    });

    await vi.advanceTimersByTimeAsync(17_000);
    await handle.done;
    expect(fetchCalls).toHaveLength(1);

    // 2. Early cancel posts action: 'stop'
    const cancelHandle = triggerServerCallPushTest(
      fakeClient,
      '!saved:chat.gaziva.ru',
      { delaySec: 5, durationSec: 12 },
    );
    await cancelHandle.started;
    await cancelHandle.cancel();
    await cancelHandle.done;
    expect(fetchCalls).toHaveLength(3);
    expect(fetchCalls[2]?.body).toEqual({
      action: 'stop',
      room_id: '!saved:chat.gaziva.ru',
    });

    // 3. HTTP 400 error surfaces backend detail message
    nextResponse = {
      status: 400,
      body: {
        detail:
          'На сервере нет активной Web Push подписки для этого аккаунта',
      },
    };
    const errHandle = triggerServerCallPushTest(fakeClient, '!saved:chat.gaziva.ru');
    await expect(errHandle.started).rejects.toThrow(
      'На сервере нет активной Web Push подписки для этого аккаунта',
    );
  });

  it('SettingsPage immediately fires /api/push-test on click, transitions countdown -> ringing, stops on cancel, and shows 400 error', async () => {
    vi.useFakeTimers();
    const fetchCalls: Array<Record<string, unknown>> = [];
    let shouldFail = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init?: RequestInit) => {
        const body = JSON.parse((init?.body as string) ?? '{}') as Record<
          string,
          unknown
        >;
        fetchCalls.push(body);
        if (shouldFail) {
          return {
            ok: false,
            status: 400,
            json: async () => ({
              detail:
                'На сервере нет активной Web Push подписки для этого аккаунта',
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            devices: 1,
            delay_sec: 5,
            duration_sec: 12,
          }),
        } as Response;
      }),
    );

    const fakeClient = {
      getUserId: () => '@stefan:chat.gaziva.ru',
      getDeviceId: () => 'DEV1',
      getAccessToken: () => 'tok_abc',
      getHomeserverUrl: () => 'https://chat.gaziva.ru',
      getAccountData: () => ({
        getContent: () => ({ room_id: '!saved:chat.gaziva.ru' }),
      }),
      getRooms: () => [],
    } as unknown as MatrixClient;

    const previewData = {
      userId: '@stefan:chat.gaziva.ru',
      deviceId: 'DEV1',
      displayName: 'Stefan',
      push: makePush({ enabled: true, permission: 'granted' }),
      security: {
        crossSigningReady: true,
        secretStorageReady: true,
        deviceVerified: true,
        activeBackupVersion: '1',
        backupInfo: null,
        crossSigningStatus: null,
      },
      devices: [],
    };

    await act(async () => {
      root.render(
        createElement(SettingsPage, {
          client: fakeClient,
          embedded: true,
          previewData,
          onBack: vi.fn(),
          onLogout: vi.fn(async () => {}),
        }),
      );
      await Promise.resolve();
    });

    const btn = rootEl.querySelector(
      '[data-testid="server-call-push-test"]',
    ) as HTMLButtonElement;
    expect(btn.textContent).toBe('Проверить фоновый звонок (через 5 с)');

    // Click starts server call immediately + shows 5s countdown
    await act(async () => {
      btn.click();
      await Promise.resolve();
    });
    expect(fetchCalls[0]).toEqual({
      action: 'start',
      room_id: '!saved:chat.gaziva.ru',
      delay_sec: 5,
      duration_sec: 12,
    });
    expect(btn.textContent).toBe('Остановить проверку');
    expect(
      rootEl.querySelector('[data-testid="server-call-test-status"]')?.textContent,
    ).toContain('Сверните Gaziva или заблокируйте телефон');

    // Advance 5s -> ringing phase
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });
    expect(
      rootEl.querySelector('[data-testid="server-call-test-status"]')?.textContent,
    ).toContain('Идёт тестовый звонок с сервера');

    // Click while ringing cancels via POST /api/push-test { action: 'stop' }
    await act(async () => {
      btn.click();
      await Promise.resolve();
    });
    expect(fetchCalls[1]).toEqual({
      action: 'stop',
      room_id: '!saved:chat.gaziva.ru',
    });
    expect(btn.textContent).toBe('Проверить фоновый звонок (через 5 с)');

    // Server 400 error surfaces in pushError alert
    shouldFail = true;
    await act(async () => {
      btn.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(rootEl.textContent).toContain(
      'На сервере нет активной Web Push подписки для этого аккаунта',
    );
  });

  it('shows VAPID warning, disables push toggle, and includes Android & desktop hints in NotificationSettingsPanel', async () => {
    await act(async () => {
      root.render(
        createElement(NotificationSettingsPanel, {
          push: makePush({ vapidConfigured: false }),
          pushBusy: false,
          pushFeedback: null,
          pushError: null,
          onTogglePush: vi.fn(),
          onTestPush: vi.fn(),
        }),
      );
      await Promise.resolve();
    });

    const warning = rootEl.querySelector('[data-testid="push-vapid-warning"]');
    expect(warning).not.toBeNull();
    expect(warning?.textContent).toContain('VITE_VAPID_PUBLIC_KEY');

    const pushSwitch = rootEl.querySelector(
      'button[role="switch"][aria-label="Push-уведомления на этом устройстве"]',
    ) as HTMLButtonElement | null;
    expect(pushSwitch).not.toBeNull();
    expect(pushSwitch?.disabled).toBe(true);

    expect(rootEl.textContent).toContain(
      'На Android (Xiaomi, Samsung, Honor): удерживайте уведомление Gaziva',
    );
    expect(rootEl.textContent).toContain(
      'На компьютере (Windows/macOS) для звонков при закрытом окне включите в Chrome/Edge работу фоновых сервисов в настройках системы браузера',
    );
  });

  it('renders and triggers server background call test button when push.enabled is true', async () => {
    const onServerCallTest = vi.fn();

    await act(async () => {
      root.render(
        createElement(NotificationSettingsPanel, {
          push: makePush({ enabled: true, permission: 'granted' }),
          pushBusy: false,
          pushFeedback: null,
          pushError: null,
          onTogglePush: vi.fn(),
          onTestPush: vi.fn(),
          onServerCallTest,
          serverCallTestPhase: 'idle',
        }),
      );
      await Promise.resolve();
    });

    const btn = rootEl.querySelector(
      '[data-testid="server-call-push-test"]',
    ) as HTMLButtonElement | null;
    expect(btn).not.toBeNull();
    expect(btn?.disabled).toBe(false);
    expect(btn?.textContent).toBe('Проверить фоновый звонок (через 5 с)');

    act(() => {
      btn?.click();
    });
    expect(onServerCallTest).toHaveBeenCalledTimes(1);

    await act(async () => {
      root.render(
        createElement(NotificationSettingsPanel, {
          push: makePush({ enabled: true, permission: 'granted' }),
          pushBusy: false,
          pushFeedback: null,
          pushError: null,
          onTogglePush: vi.fn(),
          onTestPush: vi.fn(),
          onServerCallTest,
          serverCallTestPhase: 'countdown',
          serverCallTestSecLeft: 4,
        }),
      );
      await Promise.resolve();
    });

    expect(
      rootEl.querySelector('[data-testid="server-call-test-status"]')?.textContent,
    ).toContain('Сверните Gaziva или заблокируйте телефон — тестовый звонок через 4 с…');

    await act(async () => {
      root.render(
        createElement(NotificationSettingsPanel, {
          push: makePush({ enabled: true, permission: 'granted' }),
          pushBusy: false,
          pushFeedback: null,
          pushError: null,
          onTogglePush: vi.fn(),
          onTestPush: vi.fn(),
          onServerCallTest,
          serverCallTestPhase: 'ringing',
          serverCallTestSecLeft: 12,
        }),
      );
      await Promise.resolve();
    });

    expect(
      rootEl.querySelector('[data-testid="server-call-test-status"]')?.textContent,
    ).toContain('Идёт тестовый звонок с сервера (12 с)…');
  });

  it('shows iPhone standalone hint without unsupported-browser message on non-standalone iOS Safari', async () => {
    await act(async () => {
      root.render(
        createElement(NotificationSettingsPanel, {
          push: makePush({
            supported: false,
            iosNeedsStandalone: true,
            vapidConfigured: true,
            permission: 'unsupported',
            enabled: false,
          }),
          pushBusy: false,
          pushFeedback: null,
          pushError: null,
          onTogglePush: vi.fn(),
          onTestPush: vi.fn(),
        }),
      );
      await Promise.resolve();
    });

    expect(rootEl.textContent).toContain(
      'На iPhone уведомления работают только в установленном приложении',
    );
    expect(rootEl.textContent).not.toContain(
      'Этот браузер не поддерживает Web Push уведомления',
    );
  });
});
