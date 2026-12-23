import { useState, type FormEvent } from 'react';
import { config } from '../config';
import { AppShell } from '../components/AppShell';
import { LogoMark } from '../components/LogoMark';

interface LoginPageProps {
  onLogin: (username: string, password: string) => Promise<void>;
  initialError?: string | null;
}

export function LoginPage({ onLogin, initialError = null }: LoginPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (!username.trim() || !password) {
      setError('Введите логин и пароль');
      return;
    }

    setSubmitting(true);
    try {
      await onLogin(username.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось выполнить вход');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <AppShell variant="centered">
      <div className="flex flex-col items-center text-center">
        <LogoMark size={48} />
        <h1 className="mt-4 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
          Gaziva
        </h1>
        <p className="mt-1 text-[13px] leading-[18px] text-text-secondary">
          Личный зашифрованный чат
        </p>
      </div>

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-7 space-y-4" noValidate>
        <div>
          <label
            htmlFor="login-username"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Логин
          </label>
          <input
            id="login-username"
            name="username"
            type="text"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            placeholder={`@user:${config.serverName}`}
            data-testid="login-username"
            className="w-full h-12 px-3.5 rounded-xl bg-canvas md:bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
          />
          <p className="mt-1 text-[12px] leading-[16px] text-text-muted">
            Имя пользователя или полный ID вида @user:{config.serverName}
          </p>
        </div>

        <div>
          <label
            htmlFor="login-password"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Пароль
          </label>
          <div className="relative flex items-center">
            <input
              id="login-password"
              name="password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="Введите пароль"
              data-testid="login-password"
              className="w-full h-12 pl-3.5 pr-12 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
            <button
              type="button"
              onClick={() => setShowPassword((prev) => !prev)}
              aria-label={showPassword ? 'Скрыть пароль' : 'Показать пароль'}
              className="absolute right-0.5 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary cursor-pointer"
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

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-[13px] leading-[18px] font-medium"
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting}
          data-testid="login-submit"
          className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
        >
          {submitting ? 'Входим…' : 'Войти'}
        </button>
      </form>
    </AppShell>
  );
}
