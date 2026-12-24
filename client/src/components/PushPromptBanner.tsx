import type { PushStatus } from '../matrix/push';
import { BellIcon, CloseIcon } from './icons';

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
  if (!push || push.enabled || push.permission === 'denied') {
    return false;
  }
  if (!push.vapidConfigured) {
    return false;
  }
  return push.iosNeedsStandalone || push.supported;
}

export interface PushPromptBannerProps {
  push: PushStatus;
  busy: boolean;
  error: string | null;
  onEnable: () => void;
  onDismiss: () => void;
}

export function PushPromptBanner({
  push,
  busy,
  error,
  onEnable,
  onDismiss,
}: PushPromptBannerProps) {
  if (!shouldShowPushPrompt(push)) {
    return null;
  }

  return (
    <div
      role="status"
      data-testid="push-prompt-banner"
      className="shrink-0 pt-safe bg-surface border-b border-border-subtle px-3 py-2 z-20"
    >
      <div className="flex items-center justify-between gap-2.5">
        <div className="min-w-0 flex items-center gap-2">
          <span
            aria-hidden="true"
            className="shrink-0 w-7 h-7 rounded-lg bg-accent-soft text-accent-text flex items-center justify-center"
          >
            <BellIcon className="w-4 h-4" />
          </span>
          <p className="text-[13px] leading-[18px] text-text-primary min-w-0">
            {push.iosNeedsStandalone
              ? 'На iPhone добавьте Gaziva на экран «Домой», чтобы получать звонки при закрытом приложении'
              : 'Включите уведомления, чтобы видеть входящие звонки, когда Gaziva закрыта'}
          </p>
        </div>

        <div className="shrink-0 flex items-center gap-1.5">
          {!push.iosNeedsStandalone && (
            <button
              type="button"
              disabled={busy}
              onClick={onEnable}
              data-testid="push-prompt-enable"
              className="h-8 px-3 rounded-lg bg-accent-solid hover:bg-accent-hover text-white text-[12.5px] leading-[16px] font-semibold transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {busy ? 'Включаем…' : 'Включить'}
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
