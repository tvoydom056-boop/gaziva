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
import type { PushStatus } from '../../src/matrix/push';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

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

describe('PushPromptBanner', () => {
  let rootEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    rootEl = document.createElement('div');
    document.body.appendChild(rootEl);
    root = createRoot(rootEl);
  });

  afterEach(() => {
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

  it('renders nothing when notification permission is denied', () => {
    act(() => {
      root.render(
        createElement(PushPromptBanner, {
          push: makePush({ permission: 'denied' }),
          busy: false,
          error: null,
          onEnable: vi.fn(),
          onDismiss: vi.fn(),
        }),
      );
    });

    expect(rootEl.querySelector('[data-testid="push-prompt-banner"]')).toBeNull();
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
      'Включите уведомления, чтобы видеть входящие звонки, когда Gaziva закрыта',
    );

    const enableBtn = rootEl.querySelector(
      '[data-testid="push-prompt-enable"]',
    ) as HTMLButtonElement | null;
    expect(enableBtn).not.toBeNull();
    expect(enableBtn?.textContent).toBe('Включить');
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

  it('shows VAPID warning, disables push toggle, and includes desktop background hint in NotificationSettingsPanel', async () => {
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
      'На компьютере (Windows/macOS) для звонков при закрытом окне включите в Chrome/Edge работу фоновых сервисов в настройках системы браузера',
    );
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
