import { useEffect, useState, type FormEvent } from 'react';
import { AppShell } from '../components/AppShell';
import { LogoMark } from '../components/LogoMark';
import { validatePassword, validateUsername } from '../lib/inviteLinks';
import {
  fetchInvitePreview,
  registerWithInvite,
  type InvitePreview,
} from '../matrix/invites';

export interface InviteRegisteredPayload {
  username: string;
  password: string;
  displayName: string;
  inviterId: string | null;
}

export interface InviteRegisterPageProps {
  inviteCode: string;
  onRegistered: (payload: InviteRegisteredPayload) => Promise<void>;
  onGoToLogin: () => void;
  /** Optional static preview state for dev harness */
  previewMode?: {
    state: 'loading' | 'invalid' | 'ready';
    preview?: InvitePreview;
    error?: string;
  };
}

export function InviteRegisterPage({
  inviteCode,
  onRegistered,
  onGoToLogin,
  previewMode,
}: InviteRegisterPageProps) {
  const [status, setStatus] = useState<'loading' | 'invalid' | 'ready'>(
    previewMode?.state ?? 'loading',
  );
  const [preview, setPreview] = useState<InvitePreview | null>(
    previewMode?.preview ?? null,
  );
  const [invalidMessage, setInvalidMessage] = useState<string>(
    previewMode?.error ?? 'Ссылка-приглашение недействительна или истекла.',
  );

  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(
    previewMode?.state === 'ready' ? (previewMode.error ?? null) : null,
  );

  useEffect(() => {
    if (previewMode) return;
    let cancelled = false;
    setStatus('loading');

    void fetchInvitePreview(inviteCode)
      .then((data) => {
        if (cancelled) return;
        setPreview(data);
        setStatus('ready');
      })
      .catch((err) => {
        if (cancelled) return;
        setInvalidMessage(
          err instanceof Error
            ? err.message
            : 'Ссылка-приглашение недействительна или истекла.',
        );
        setStatus('invalid');
      });

    return () => {
      cancelled = true;
    };
  }, [inviteCode, previewMode]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || status !== 'ready') return;

    const normalizedLogin = username.trim().toLowerCase();
    const userCheck = validateUsername(normalizedLogin);
    if (!userCheck.valid) {
      setFormError(userCheck.error ?? 'Проверьте логин');
      return;
    }

    const passCheck = validatePassword(password);
    if (!passCheck.valid) {
      setFormError(passCheck.error ?? 'Проверьте пароль');
      return;
    }

    setFormError(null);
    setSubmitting(true);
    try {
      const cleanDisplayName = displayName.trim();
      const registered = await registerWithInvite({
        invite_code: inviteCode,
        username: normalizedLogin,
        password,
        display_name: cleanDisplayName || undefined,
      });

      await onRegistered({
        username: normalizedLogin,
        password,
        displayName: cleanDisplayName || normalizedLogin,
        inviterId: registered.inviterId,
      });
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Не удалось создать аккаунт',
      );
      setSubmitting(false);
    }
  };

  if (status === 'loading') {
    return (
      <AppShell variant="centered">
        <div className="flex flex-col items-center text-center py-6">
          <LogoMark size={48} />
          <h1 className="mt-4 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
            Gaziva
          </h1>
          <p className="mt-2 text-[13px] leading-[18px] text-text-secondary">
            Проверяем приглашение…
          </p>
        </div>
      </AppShell>
    );
  }

  if (status === 'invalid') {
    return (
      <AppShell variant="centered">
        <div
          className="flex flex-col items-center text-center py-4"
          data-testid="invite-invalid-state"
        >
          <LogoMark size={48} />
          <h1 className="mt-4 text-[21px] leading-[27px] font-semibold text-text-primary">
            Приглашение недоступно
          </h1>
          <p className="mt-2 text-[14px] leading-[20px] text-text-secondary max-w-[300px]">
            {invalidMessage}
          </p>
          <button
            type="button"
            onClick={onGoToLogin}
            className="mt-6 w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[15px] font-semibold transition-colors cursor-pointer"
          >
            Перейти ко входу
          </button>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell variant="centered">
      <div className="flex flex-col items-center text-center">
        <LogoMark size={48} />
        <h1 className="mt-3.5 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
          Добро пожаловать в Gaziva
        </h1>

        {/* Inviter badge */}
        <div
          className="mt-3 px-3.5 py-2 rounded-full bg-accent-soft border border-accent-solid/45 inline-flex items-center gap-2 text-[13px] leading-[18px] text-text-primary"
          data-testid="inviter-badge"
        >
          <span aria-hidden="true">🤝</span>
          <span>
            Тебя пригласил{' '}
            <strong className="font-semibold text-white">
              {preview?.inviterName || 'друг'}
            </strong>
          </span>
        </div>
      </div>

      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="mt-6 space-y-4"
        data-testid="invite-register-form"
      >
        <div>
          <label
            htmlFor="invite-username"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Логин
          </label>
          <input
            id="invite-username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder="например, alexey"
            className="w-full h-12 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
          />
          <p className="mt-1 text-[11px] leading-[15px] text-text-muted">
            Латиница в нижнем регистре, цифры, точка, дефис или подчёркивание (2–32 символа)
          </p>
        </div>

        <div>
          <label
            htmlFor="invite-display-name"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Имя (как увидят друзья)
          </label>
          <input
            id="invite-display-name"
            type="text"
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            maxLength={64}
            autoComplete="name"
            placeholder="Алексей"
            className="w-full h-12 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
          />
        </div>

        <div>
          <label
            htmlFor="invite-password"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Пароль
          </label>
          <div className="relative">
            <input
              id="invite-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
              placeholder="Минимум 8 символов"
              className="w-full h-12 pl-3.5 pr-12 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
              className="absolute right-0.5 top-1/2 -translate-y-1/2 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary cursor-pointer"
            >
              {showPassword ? (
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                  <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                  <line x1="1" y1="1" x2="23" y2="23" />
                </svg>
              ) : (
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                  <circle cx="12" cy="12" r="3" />
                </svg>
              )}
            </button>
          </div>
        </div>

        {formError && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-[13px] leading-[18px]"
          >
            {formError}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || !username.trim() || password.length < 8}
          className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-white text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          {submitting ? 'Создаём аккаунт…' : 'Создать аккаунт'}
        </button>

        <button
          type="button"
          onClick={onGoToLogin}
          disabled={submitting}
          className="w-full min-h-11 rounded-xl text-[13px] font-medium text-accent-text hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
        >
          Уже есть аккаунт? Войти
        </button>
      </form>
    </AppShell>
  );
}
