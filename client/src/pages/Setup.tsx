import { useEffect, useState, type FormEvent } from 'react';
import type { GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api';
import { AppShell } from '../components/AppShell';
import { LogoMark } from '../components/LogoMark';
import { verifyRecoveryKeyLast4 } from '../lib/recoveryKey';
import type { RestoreResult } from '../matrix/crypto';

export interface SetupPageProps {
  mode: 'first-device' | 'new-device';
  hasInMemoryPassword: boolean;
  onGenerateKey?: () => Promise<GeneratedSecretStorageKey>;
  onCompleteFirstDevice?: (
    generatedKey: GeneratedSecretStorageKey,
    overridePassword?: string,
  ) => Promise<void>;
  onRestoreNewDevice?: (recoveryKey: string) => Promise<RestoreResult>;
  onSkipNewDevice?: () => void;
  /** Optional pre-populated key used in dev preview harness */
  initialGeneratedKey?: GeneratedSecretStorageKey | null;
}

export function SetupPage({
  mode,
  hasInMemoryPassword,
  onGenerateKey,
  onCompleteFirstDevice,
  onRestoreNewDevice,
  onSkipNewDevice,
  initialGeneratedKey = null,
}: SetupPageProps) {
  // Mode A state (first device)
  const [generatedKey, setGeneratedKey] = useState<GeneratedSecretStorageKey | null>(
    initialGeneratedKey,
  );
  const [generating, setGenerating] = useState(
    mode === 'first-device' && !initialGeneratedKey,
  );
  const [copied, setCopied] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [confirmedSaved, setConfirmedSaved] = useState(false);
  const [last4Input, setLast4Input] = useState('');
  const [uiaPassword, setUiaPassword] = useState('');

  // Mode B state (new device)
  const [recoveryInput, setRecoveryInput] = useState('');

  // Shared state
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (mode !== 'first-device' || initialGeneratedKey || !onGenerateKey) return;
    let active = true;
    setGenerating(true);
    setError(null);

    onGenerateKey()
      .then((key) => {
        if (active) {
          setGeneratedKey(key);
        }
      })
      .catch((err) => {
        if (active) {
          setError(
            err instanceof Error
              ? err.message
              : 'Не удалось сгенерировать ключ восстановления',
          );
        }
      })
      .finally(() => {
        if (active) setGenerating(false);
      });

    return () => {
      active = false;
    };
  }, [mode, initialGeneratedKey, onGenerateKey]);

  const encodedKey = generatedKey?.encodedPrivateKey ?? '';
  const last4Valid = verifyRecoveryKeyLast4(encodedKey, last4Input);
  const needsPasswordField = !hasInMemoryPassword;
  const canFinishFirstDevice =
    Boolean(generatedKey) &&
    confirmedSaved &&
    last4Valid &&
    (!needsPasswordField || uiaPassword.length > 0) &&
    !submitting;

  const handleCopy = async () => {
    if (!encodedKey) return;
    try {
      await navigator.clipboard.writeText(encodedKey);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      setError('Не удалось скопировать в буфер — выделите и скопируйте ключ вручную');
    }
  };

  const handleDownloadTxt = () => {
    if (!encodedKey) return;
    const textContent = [
      'Gaziva — Ключ восстановления шифрования (E2EE)',
      '================================================',
      '',
      encodedKey,
      '',
      'Храните этот файл в надёжном месте (менеджер паролей, флешка или облако с паролем).',
      'Без этого ключа вы не сможете прочитать историю переписки на новом устройстве.',
    ].join('\n');

    const blob = new Blob([textContent], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    try {
      const link = document.createElement('a');
      link.href = url;
      link.download = 'gaziva-recovery-key.txt';
      document.body.appendChild(link);
      link.click();
      link.remove();
      setDownloaded(true);
      window.setTimeout(() => setDownloaded(false), 2500);
    } finally {
      // Immediately revoke temporary Object URL
      URL.revokeObjectURL(url);
    }
  };

  const handleFirstDeviceSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!generatedKey || !onCompleteFirstDevice || !canFinishFirstDevice) return;

    setSubmitting(true);
    setError(null);
    try {
      await onCompleteFirstDevice(
        generatedKey,
        needsPasswordField ? uiaPassword : undefined,
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось завершить настройку шифрования',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestoreSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!onRestoreNewDevice || !recoveryInput.trim() || submitting) return;

    setSubmitting(true);
    setError(null);
    try {
      await onRestoreNewDevice(recoveryInput);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Неверный ключ восстановления',
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (mode === 'first-device') {
    return (
      <AppShell variant="centered">
        <div className="flex flex-col items-center text-center">
          <LogoMark size={44} />
          <h1 className="mt-3.5 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
            Ключ восстановления
          </h1>
          <p className="mt-1.5 text-[13px] leading-[19px] text-text-secondary">
            Это ваш личный ключ от зашифрованной переписки. Сохраните его в
            надёжном месте или скачайте текстовый файл — он понадобится, если вы
            войдёте в Gaziva с нового телефона или браузера.
          </p>
        </div>

        <form onSubmit={(e) => void handleFirstDeviceSubmit(e)} className="mt-5 space-y-4">
          <div className="p-3.5 rounded-xl bg-canvas border border-border-default">
            {generating ? (
              <p className="text-[13px] leading-[18px] text-text-secondary text-center py-4">
                Генерируем ключ шифрования…
              </p>
            ) : (
              <>
                <p
                  data-testid="generated-recovery-key"
                  className="font-mono text-sm leading-[22px] tracking-[0.04em] text-text-primary break-all select-all"
                >
                  {encodedKey}
                </p>
                <div className="mt-3 grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopy()}
                    disabled={!encodedKey}
                    data-testid="copy-recovery-key-button"
                    className="min-h-11 px-3 rounded-xl bg-surface-elevated border border-border-default text-[13px] font-medium text-accent-text hover:text-text-primary hover:bg-surface transition-colors cursor-pointer"
                  >
                    {copied ? 'Скопировано ✓' : 'Скопировать ключ'}
                  </button>
                  <button
                    type="button"
                    onClick={handleDownloadTxt}
                    disabled={!encodedKey}
                    data-testid="download-recovery-key-button"
                    className="min-h-11 px-3 rounded-xl bg-accent-soft border border-accent-solid/45 text-[13px] font-semibold text-text-primary hover:bg-accent-solid transition-colors cursor-pointer"
                  >
                    {downloaded ? 'Файл сохранён ✓' : 'Скачать файл (.txt)'}
                  </button>
                </div>
              </>
            )}
          </div>

          <label className="min-h-11 flex items-center gap-3 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={confirmedSaved}
              onChange={(e) => setConfirmedSaved(e.target.checked)}
              className="w-5 h-5 rounded accent-accent-solid shrink-0 cursor-pointer"
            />
            <span className="text-[14px] leading-[20px] text-text-primary">
              Я сохранил ключ восстановления
            </span>
          </label>

          <div>
            <label
              htmlFor="setup-last4"
              className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
            >
              Подтверждение: последние 4 символа ключа
            </label>
            <input
              id="setup-last4"
              type="text"
              value={last4Input}
              onChange={(e) => setLast4Input(e.target.value)}
              maxLength={8}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Например, Wx7Z"
              className="w-full h-12 px-3.5 rounded-xl bg-canvas border border-border-default font-mono text-[16px] leading-[22px] tracking-[0.08em] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
            {last4Input.trim().length > 0 && !last4Valid && (
              <p className="mt-1 text-[12px] leading-[16px] text-warning-text">
                Введите последние 4 символа точно с учётом регистра
              </p>
            )}
          </div>

          {needsPasswordField && (
            <div>
              <label
                htmlFor="setup-uia-password"
                className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
              >
                Пароль аккаунта (для подписи ключей)
              </label>
              <input
                id="setup-uia-password"
                type="password"
                value={uiaPassword}
                onChange={(e) => setUiaPassword(e.target.value)}
                autoComplete="current-password"
                placeholder="Введите пароль"
                className="w-full h-12 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
              />
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="p-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-[13px] leading-[18px]"
            >
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={!canFinishFirstDevice}
            className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            {submitting ? 'Настраиваем шифрование…' : 'Завершить настройку'}
          </button>
        </form>
      </AppShell>
    );
  }

  // Mode B: New device restore
  return (
    <AppShell variant="centered">
      <div className="flex flex-col items-center text-center">
        <LogoMark size={44} />
        <h1 className="mt-3.5 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
          Новое устройство
        </h1>
        <p className="mt-1.5 text-[13px] leading-[18px] text-text-secondary">
          Введите ключ восстановления, чтобы подтвердить это устройство и расшифровать
          историю переписки.
        </p>
      </div>

      <form onSubmit={(e) => void handleRestoreSubmit(e)} className="mt-6 space-y-4">
        <div>
          <label
            htmlFor="setup-restore-key"
            className="block text-[13px] leading-[18px] font-medium text-text-secondary mb-1.5"
          >
            Ключ восстановления
          </label>
          <textarea
            id="setup-restore-key"
            rows={3}
            value={recoveryInput}
            onChange={(e) => setRecoveryInput(e.target.value)}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            placeholder="EsTc 5n2B 9xKp …"
            className="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-border-default font-mono text-[16px] leading-[22px] tracking-[0.04em] text-text-primary placeholder:text-text-muted resize-none focus:border-border-focus"
          />
        </div>

        {error && (
          <div
            role="alert"
            className="p-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text text-[13px] leading-[18px]"
          >
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={submitting || !recoveryInput.trim()}
          className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          {submitting ? 'Восстанавливаем историю…' : 'Восстановить'}
        </button>

        {onSkipNewDevice && (
          <button
            type="button"
            disabled={submitting}
            onClick={onSkipNewDevice}
            className="w-full min-h-11 px-3 py-2 rounded-xl text-[13px] leading-[18px] font-medium text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            Пропустить (старые сообщения не откроются)
          </button>
        )}
      </form>
    </AppShell>
  );
}
