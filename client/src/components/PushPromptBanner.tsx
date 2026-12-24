import type { PushStatus } from '../matrix/push';
import { BellIcon, BellOffIcon, CloseIcon } from './icons';

export const PUSH_PROMPT_DISMISSED_KEY = 'gaziva:push-prompt-dismissed';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

export function isPushPromptDismissed(storage?: StorageLike | null): boolean {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return false;
  try {
    return store.getItem(PUSH_PROMPT_DISMISSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function dismissPushPrompt(storage?: StorageLike | null): void {
  const store = storage === undefined ? getDefaultStorage() : storage;
  if (!store) return;
  try {
    store.setItem(PUSH_PROMPT_DISMISSED_KEY, '1');
  } catch {
    // Ignore storage quota / private mode errors
  }
}

export function shouldShowPushPrompt(push: PushStatus | null): boolean {
  if (!push || push.enabled || !push.vapidConfigured) {
    return false;
  }
  return push.iosNeedsStandalone || push.supported;
}

export interface PushPromptBannerProps {
  push: PushStatus;
  busy: boolean;
  error: string | null;
  canInstallPwa?: boolean;
  onEnable: () => void;
  onInstallPwa?: () => void;
  onDismiss: () => void;
}

export function PushPromptBanner({
  push,
  busy,
  error,
  canInstallPwa = false,
  onEnable,
  onInstallPwa,
  onDismiss,
}: PushPromptBannerProps) {
  if (!shouldShowPushPrompt(push)) {
    return null;
  }

  const isDenied = !push.iosNeedsStandalone && push.permission === 'denied';
  const showInstallPwa =
    !push.iosNeedsStandalone && !isDenied && canInstallPwa && Boolean(onInstallPwa);

  return (
    <div
      role="status"
      data-testid="push-prompt-banner"
      className={`shrink-0 pt-safe border-b px-3 py-2 z-20 ${
        isDenied
          ? 'bg-warning-bg/30 border-warning-border'
          : 'bg-surface border-border-subtle'
      }`}
    >
      <div className="flex items-center justify-between gap-2.5 flex-wrap sm:flex-nowrap">
        <div className="min-w-0 flex-1 flex items-center gap-2">
          <span
            aria-hidden="true"
            className={`shrink-0 w-7 h-7 rounded-lg flex items-center justify-center ${
              isDenied
                ? 'bg-warning-bg text-warning-text border border-warning-border'
                : 'bg-accent-soft text-accent-text'
            }`}
          >
            {isDenied ? (
              <BellOffIcon className="w-4 h-4" />
            ) : (
              <BellIcon className="w-4 h-4" />
            )}
          </span>
          <p
            className={`text-[13px] leading-[18px] min-w-0 ${
              isDenied ? 'text-warning-text' : 'text-text-primary'
            }`}
          >
            {push.iosNeedsStandalone
              ? 'На iPhone добавьте Gaziva на экран «Домой», чтобы получать звонки при закрытом приложении'
              : isDenied
                ? 'Уведомления заблокированы в браузере — входящие звонки при закрытом приложении не будут видны. Откройте настройки сайта (значок слева от адреса) → Уведомления → Разрешить'
                : 'Включите фоновые звонки, чтобы телефон звонил и вибрировал, даже когда Gaziva закрыта'}
          </p>
        </div>

        <div className="shrink-0 flex items-center gap-1.5 ml-auto">
          {showInstallPwa && (
            <button
              type="button"
              onClick={onInstallPwa}
              data-testid="push-prompt-install"
              className="h-8 px-2.5 rounded-lg bg-surface-elevated border border-border-default hover:bg-canvas text-text-primary text-[12px] leading-[16px] font-medium transition-colors cursor-pointer"
            >
              На главный экран
            </button>
          )}
          {!push.iosNeedsStandalone && !isDenied && (
            <button
              type="button"
              disabled={busy}
              onClick={onEnable}
              data-testid="push-prompt-enable"
              className="h-8 px-3 rounded-lg bg-accent-solid hover:bg-accent-hover text-white text-[12.5px] leading-[16px] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? 'Включаем…' : 'Включить звонки'}
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            data-testid="push-prompt-dismiss"
            aria-label="Скрыть уведомление о включении push"
            className="w-8 h-8 rounded-lg flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          data-testid="push-prompt-error"
          className="mt-1.5 text-[12px] leading-[16px] text-danger-text"
        >
          {error}
        </p>
      )}
    </div>
  );
}
