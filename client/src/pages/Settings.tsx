import { useCallback, useEffect, useState, type FormEvent } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { AppShell } from '../components/AppShell';
import { RecoveryKeyDialog } from '../components/RecoveryKeyDialog';
import {
  changeAccountPassword,
  deleteOwnDevice,
  getCryptoSecuritySummary,
  listOwnDevices,
  restoreWithRecoveryKey,
  type CryptoSecuritySummary,
  type DeviceEntry,
  type RestoreResult,
} from '../matrix/crypto';
import {
  disablePush,
  enablePush,
  getPushStatus,
  sendTestNotification,
  type PushStatus,
} from '../matrix/push';

export interface SettingsViewData {
  userId: string;
  deviceId: string;
  push: PushStatus;
  security: CryptoSecuritySummary;
  devices: DeviceEntry[];
}

export interface SettingsPageProps {
  client: MatrixClient | null;
  onBack: () => void;
  onLogout: () => Promise<void>;
  /** Optional static data for dev preview harness */
  previewData?: SettingsViewData;
  initialRecoveryOpen?: boolean;
}

function formatLastSeen(ts: number | null): string {
  if (!ts) return 'время неизвестно';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(ts));
}

export function SettingsPage({
  client,
  onBack,
  onLogout,
  previewData,
  initialRecoveryOpen = false,
}: SettingsPageProps) {
  const [push, setPush] = useState<PushStatus>(
    previewData?.push ?? {
      supported: true,
      iosNeedsStandalone: false,
      permission: 'default',
      enabled: false,
      vapidConfigured: true,
    },
  );
  const [security, setSecurity] = useState<CryptoSecuritySummary>(
    previewData?.security ?? {
      crossSigningReady: false,
      secretStorageReady: false,
      deviceVerified: false,
      activeBackupVersion: null,
      backupInfo: null,
      crossSigningStatus: null,
    },
  );
  const [devices, setDevices] = useState<DeviceEntry[]>(previewData?.devices ?? []);
  const [loading, setLoading] = useState(!previewData);

  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);

  const [recoveryOpen, setRecoveryOpen] = useState(initialRecoveryOpen);

  // Device deletion UIA flow
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Password change flow
  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [passwordSuccess, setPasswordSuccess] = useState(false);

  // Logout confirmation
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const loadAll = useCallback(async () => {
    if (!client) return;
    setLoading(true);
    try {
      const [pushState, secState, devList] = await Promise.all([
        getPushStatus(client),
        getCryptoSecuritySummary(client),
        listOwnDevices(client).catch(() => []),
      ]);
      setPush(pushState);
      setSecurity(secState);
      setDevices(devList);
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (previewData) return;
    void loadAll();
  }, [loadAll, previewData]);

  const handleTogglePush = async () => {
    if (!client || pushBusy) return;
    setPushBusy(true);
    setPushError(null);
    setPushFeedback(null);
    try {
      if (push.enabled) {
        await disablePush(client);
        setPushFeedback('Уведомления отключены');
      } else {
        await enablePush(client);
        setPushFeedback('Уведомления включены');
      }
      const next = await getPushStatus(client);
      setPush(next);
    } catch (err) {
      setPushError(
        err instanceof Error ? err.message : 'Не удалось изменить настройки уведомлений',
      );
    } finally {
      setPushBusy(false);
    }
  };

  const handleTestPush = async () => {
    setPushError(null);
    setPushFeedback(null);
    try {
      await sendTestNotification();
      setPushFeedback('Тестовое уведомление отправлено');
    } catch (err) {
      setPushError(
        err instanceof Error ? err.message : 'Не удалось показать уведомление',
      );
    }
  };

  const handleDeleteDevice = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || !deletingDeviceId || !deletePassword || deleteBusy) return;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await deleteOwnDevice(client, deletingDeviceId, deletePassword);
      setDeletingDeviceId(null);
      setDeletePassword('');
      const updated = await listOwnDevices(client);
      setDevices(updated);
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : 'Не удалось завершить сессию устройства',
      );
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || passwordBusy) return;
    setPasswordError(null);
    setPasswordSuccess(false);

    if (newPassword !== confirmPassword) {
      setPasswordError('Новые пароли не совпадают');
      return;
    }

    setPasswordBusy(true);
    try {
      await changeAccountPassword(client, currentPassword, newPassword);
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordSuccess(true);
    } catch (err) {
      setPasswordError(
        err instanceof Error ? err.message : 'Не удалось изменить пароль',
      );
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleConfirmLogout = async () => {
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  const handleRestoreKey = async (key: string): Promise<RestoreResult> => {
    if (!client) {
      return { imported: 0, total: 0 };
    }
    const res = await restoreWithRecoveryKey(client, key);
    await loadAll();
    return res;
  };

  const userId = previewData?.userId ?? client?.getUserId() ?? '';
  const deviceId = previewData?.deviceId ?? client?.getDeviceId() ?? '';

  return (
    <AppShell variant="chat">
      <header className="shrink-0 pt-safe bg-canvas border-b border-border-subtle">
        <div className="h-14 px-2 flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            aria-label="Вернуться в чат"
            className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <svg
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="15 18 9 12 15 6" />
            </svg>
          </button>
          <h1 className="text-[16px] leading-[20px] font-semibold text-text-primary">
            Настройки
          </h1>
        </div>
      </header>

      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-4 pb-safe space-y-4">
        {/* Notifications */}
        <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
                Уведомления
              </h2>
              <p className="text-[12px] leading-[16px] text-text-secondary">
                В пуш попадает только «Gaziva — Новое сообщение», без текста переписки
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={push.enabled}
              aria-label="Включить уведомления"
              disabled={pushBusy || !push.supported || push.iosNeedsStandalone}
              onClick={() => void handleTogglePush()}
              className={`shrink-0 relative w-12 h-7 rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
                push.enabled ? 'bg-accent-solid' : 'bg-surface-elevated border border-border-default'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-text-primary transition-transform ${
                  push.enabled ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {push.iosNeedsStandalone && (
            <p className="p-2.5 rounded-xl bg-warning-bg border border-warning-border text-warning-text text-[12px] leading-[17px]">
              На iPhone уведомления работают только в установленном приложении: нажмите
              «Поделиться» → «На экран «Домой»» и откройте Gaziva с домашнего экрана.
            </p>
          )}

          {!push.supported && (
            <p className="text-[12px] leading-[16px] text-text-muted">
              Этот браузер не поддерживает Web Push уведомления.
            </p>
          )}

          {pushFeedback && (
            <p className="text-[12px] leading-[16px] text-online">{pushFeedback}</p>
          )}
          {pushError && (
            <p role="alert" className="text-[12px] leading-[16px] text-danger-text">
              {pushError}
            </p>
          )}

          <button
            type="button"
            disabled={!push.enabled}
            onClick={() => void handleTestPush()}
            className="w-full min-h-11 px-4 rounded-xl bg-surface-elevated border border-border-default text-[14px] font-medium text-text-primary hover:bg-canvas disabled:opacity-50 transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            Отправить тестовое уведомление
          </button>
        </section>

        {/* Security / E2EE */}
        <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
          <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
            Безопасность и шифрование
          </h2>

          <div className="space-y-2 text-[13px] leading-[18px]">
            <div className="flex items-center justify-between gap-2">
              <span className="text-text-secondary">Cross-signing</span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[12px] font-medium ${
                  security.crossSigningReady
                    ? 'bg-online/15 text-online'
                    : 'bg-warning-bg text-warning-text'
                }`}
              >
                {security.crossSigningReady ? 'Активен' : 'Требуется ключ'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-text-secondary">Резервная копия ключей</span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[12px] font-medium ${
                  security.activeBackupVersion
                    ? 'bg-online/15 text-online'
                    : 'bg-warning-bg text-warning-text'
                }`}
              >
                {security.activeBackupVersion
                  ? `Включена (v${security.activeBackupVersion})`
                  : 'Не подключена'}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <span className="text-text-secondary">Текущее устройство</span>
              <span
                className={`px-2.5 py-0.5 rounded-full text-[12px] font-medium ${
                  security.deviceVerified
                    ? 'bg-online/15 text-online'
                    : 'bg-warning-bg text-warning-text'
                }`}
              >
                {security.deviceVerified ? 'Подтверждено' : 'Не подтверждено'}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setRecoveryOpen(true)}
            className="w-full min-h-11 px-4 rounded-xl bg-surface-elevated border border-border-default text-[14px] font-medium text-accent-text hover:text-text-primary hover:bg-canvas transition-colors cursor-pointer"
          >
            Ввести ключ восстановления
          </button>
        </section>

        {/* Devices */}
        <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Устройства
            </h2>
            <span className="text-[12px] leading-[16px] text-text-muted tabular-nums">
              {devices.length}
            </span>
          </div>

          {loading ? (
            <p className="text-[13px] text-text-secondary">Загрузка списка устройств…</p>
          ) : devices.length === 0 ? (
            <p className="text-[13px] text-text-secondary">Нет данных об устройствах</p>
          ) : (
            <ul className="divide-y divide-border-subtle">
              {devices.map((dev) => (
                <li key={dev.deviceId} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] leading-[20px] font-medium text-text-primary truncate">
                          {dev.displayName}
                        </span>
                        {dev.isCurrent && (
                          <span className="px-2 py-0.5 rounded-full bg-accent-solid/25 text-accent-text text-[11px] font-semibold">
                            Это устройство
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-[12px] leading-[16px] text-text-muted font-mono truncate">
                        {dev.deviceId} · {formatLastSeen(dev.lastSeenTs)}
                      </p>
                    </div>

                    {!dev.isCurrent && (
                      <button
                        type="button"
                        onClick={() => {
                          setDeletingDeviceId(
                            deletingDeviceId === dev.deviceId ? null : dev.deviceId,
                          );
                          setDeletePassword('');
                          setDeleteError(null);
                        }}
                        className="shrink-0 min-h-11 px-3 rounded-xl text-[13px] font-medium text-danger-text hover:bg-danger-bg transition-colors cursor-pointer"
                      >
                        Выйти
                      </button>
                    )}
                  </div>

                  {deletingDeviceId === dev.deviceId && (
                    <form
                      onSubmit={(e) => void handleDeleteDevice(e)}
                      className="mt-3 p-3 rounded-xl bg-canvas border border-border-default space-y-2.5"
                    >
                      <p className="text-[12px] leading-[16px] text-text-secondary">
                        Введите пароль для завершения сессии на устройстве{' '}
                        <span className="font-mono text-text-primary">{dev.deviceId}</span>
                      </p>
                      <input
                        type="password"
                        value={deletePassword}
                        onChange={(e) => setDeletePassword(e.target.value)}
                        placeholder="Пароль аккаунта"
                        autoComplete="current-password"
                        className="w-full h-11 px-3 rounded-xl bg-surface border border-border-default text-[16px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
                      />
                      {deleteError && (
                        <p role="alert" className="text-[12px] text-danger-text">
                          {deleteError}
                        </p>
                      )}
                      <div className="flex gap-2">
                        <button
                          type="button"
                          onClick={() => setDeletingDeviceId(null)}
                          className="flex-1 min-h-11 rounded-xl bg-surface-elevated text-text-secondary text-[13px] font-medium cursor-pointer"
                        >
                          Отмена
                        </button>
                        <button
                          type="submit"
                          disabled={deleteBusy || !deletePassword}
                          className="flex-1 min-h-11 rounded-xl bg-danger-solid text-text-primary text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
                        >
                          {deleteBusy ? 'Удаляем…' : 'Завершить'}
                        </button>
                      </div>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>

        {/* Account */}
        <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
          <div>
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Аккаунт
            </h2>
            <p className="mt-0.5 text-[12px] leading-[16px] text-text-muted font-mono truncate">
              {userId} · {deviceId}
            </p>
          </div>

          <button
            type="button"
            onClick={() => {
              setShowPasswordForm((prev) => !prev);
              setPasswordError(null);
              setPasswordSuccess(false);
            }}
            className="w-full min-h-11 px-4 rounded-xl bg-surface-elevated border border-border-default text-[14px] font-medium text-text-primary hover:bg-canvas transition-colors cursor-pointer"
          >
            {showPasswordForm ? 'Скрыть смену пароля' : 'Сменить пароль'}
          </button>

          {showPasswordForm && (
            <form
              onSubmit={(e) => void handleChangePassword(e)}
              className="p-3 rounded-xl bg-canvas border border-border-default space-y-2.5"
            >
              <input
                type="password"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Текущий пароль"
                autoComplete="current-password"
                className="w-full h-11 px-3 rounded-xl bg-surface border border-border-default text-[16px] text-text-primary placeholder:text-text-muted"
              />
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Новый пароль (от 8 символов)"
                autoComplete="new-password"
                className="w-full h-11 px-3 rounded-xl bg-surface border border-border-default text-[16px] text-text-primary placeholder:text-text-muted"
              />
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Повторите новый пароль"
                autoComplete="new-password"
                className="w-full h-11 px-3 rounded-xl bg-surface border border-border-default text-[16px] text-text-primary placeholder:text-text-muted"
              />
              {passwordError && (
                <p role="alert" className="text-[12px] text-danger-text">
                  {passwordError}
                </p>
              )}
              {passwordSuccess && (
                <p className="text-[12px] text-online">Пароль успешно обновлён</p>
              )}
              <button
                type="submit"
                disabled={passwordBusy || !currentPassword || !newPassword}
                className="w-full h-11 rounded-xl bg-accent-solid hover:bg-accent-hover text-text-primary text-[14px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                {passwordBusy ? 'Сохраняем…' : 'Обновить пароль'}
              </button>
            </form>
          )}

          {!confirmLogout ? (
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="w-full min-h-11 px-4 rounded-xl bg-danger-bg border border-danger-border text-[14px] font-semibold text-danger-text hover:bg-danger-solid hover:text-text-primary transition-colors cursor-pointer"
            >
              Выйти из аккаунта
            </button>
          ) : (
            <div className="p-3.5 rounded-xl bg-danger-bg border border-danger-border space-y-3">
              <p className="text-[13px] leading-[18px] text-danger-text font-medium">
                Ключи шифрования на этом устройстве будут удалены. Убедитесь, что у вас
                сохранён ключ восстановления — без него старые сообщения не откроются.
              </p>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => setConfirmLogout(false)}
                  className="flex-1 min-h-11 rounded-xl bg-surface text-text-primary text-[14px] font-medium cursor-pointer"
                >
                  Отмена
                </button>
                <button
                  type="button"
                  disabled={loggingOut}
                  onClick={() => void handleConfirmLogout()}
                  className="flex-1 min-h-11 rounded-xl bg-danger-solid text-text-primary text-[14px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {loggingOut ? 'Выходим…' : 'Выйти'}
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      <RecoveryKeyDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        onRestore={handleRestoreKey}
      />
    </AppShell>
  );
}
