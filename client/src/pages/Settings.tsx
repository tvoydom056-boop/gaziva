import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { AppShell } from '../components/AppShell';
import { Avatar } from '../components/Avatar';
import { CallSettingsModal } from '../components/call/CallSettingsModal';
import { NotificationSettingsPanel } from '../components/NotificationSettingsPanel';
import { RecoveryKeyDialog } from '../components/RecoveryKeyDialog';
import { buildProfileLink } from '../lib/inviteLinks';
import {
  isAutoTranscribeEnabled,
  setAutoTranscribeEnabled,
} from '../lib/sound';
import {
  getStoredTheme,
  setTheme,
  THEMES,
  type ThemeId,
} from '../lib/theme';
import {
  getStoredWallpaperId,
  saveCustomWallpaper,
  setWallpaperPreset,
  WALLPAPER_PRESETS,
  type WallpaperPresetId,
} from '../lib/wallpaper';
import {
  getNotificationPrefs,
  isMuteTimestampActive,
} from '../lib/notificationPrefs';
import { setServerRoomMute } from '../matrix/pushRules';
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
import { uploadProfileAvatar } from '../matrix/media';
import {
  disablePush,
  enablePush,
  getPushStatus,
  sendTestNotification,
  triggerServerCallPushTest,
  type PushStatus,
} from '../matrix/push';
import { SAVED_MESSAGES_EVENT_TYPE } from '../matrix/rooms';

export interface SettingsViewData {
  userId: string;
  deviceId: string;
  displayName?: string;
  avatarMxc?: string | null;
  canInstallPwa?: boolean;
  push: PushStatus;
  security: CryptoSecuritySummary;
  devices: DeviceEntry[];
}

export interface SettingsPageProps {
  client: MatrixClient | null;
  onBack: () => void;
  onLogout: () => Promise<void>;
  embedded?: boolean;
  canInstallPwa?: boolean;
  isStandalonePwa?: boolean;
  onInstallPwa?: () => Promise<void> | void;
  onProfileUpdated?: () => void;
  onOpenInviteModal?: () => void;
  onOpenMeetModal?: () => void;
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
  embedded = false,
  canInstallPwa = false,
  isStandalonePwa = false,
  onInstallPwa,
  onProfileUpdated,
  onOpenInviteModal,
  onOpenMeetModal,
  previewData,
  initialRecoveryOpen = false,
}: SettingsPageProps) {
  const userId = previewData?.userId ?? client?.getUserId() ?? '';
  const deviceId = previewData?.deviceId ?? client?.getDeviceId() ?? '';
  const defaultDisplayName =
    previewData?.displayName ??
    (userId ? userId.replace(/^@/, '').split(':')[0] || userId : 'Пользователь');

  // Profile state
  const [displayName, setDisplayName] = useState(defaultDisplayName);
  const [avatarMxc, setAvatarMxc] = useState<string | null>(
    previewData?.avatarMxc ?? null,
  );
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileFeedback, setProfileFeedback] = useState<string | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [copiedMyLink, setCopiedMyLink] = useState(false);
  const avatarInputRef = useRef<HTMLInputElement | null>(null);

  // Appearance & Chat preferences
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() => getStoredTheme());
  const [activeWallpaper, setActiveWallpaper] = useState<WallpaperPresetId>(() =>
    getStoredWallpaperId(),
  );
  const [wallpaperError, setWallpaperError] = useState<string | null>(null);
  const wallpaperInputRef = useRef<HTMLInputElement | null>(null);
  const [autoTranscribeOn, setAutoTranscribeOn] = useState<boolean>(() =>
    isAutoTranscribeEnabled(),
  );
  const [callSettingsOpen, setCallSettingsOpen] = useState(false);
  const callSettingsBtnRef = useRef<HTMLButtonElement | null>(null);

  // Notifications, E2EE & Devices (v1)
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
  const [devices, setDevices] = useState<DeviceEntry[]>(
    previewData?.devices ?? [],
  );
  const [loading, setLoading] = useState(!previewData);

  const [pushBusy, setPushBusy] = useState(false);
  const [pushFeedback, setPushFeedback] = useState<string | null>(null);
  const [pushError, setPushError] = useState<string | null>(null);
  const [serverCallTestPhase, setServerCallTestPhase] = useState<
    'idle' | 'countdown' | 'ringing'
  >('idle');
  const [serverCallTestSecLeft, setServerCallTestSecLeft] = useState<number>(0);
  const serverCallTestCleanupRef = useRef<(() => void) | null>(null);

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
      const uid = client.getUserId();
      const [pushState, secState, devList, profile] = await Promise.all([
        getPushStatus(client),
        getCryptoSecuritySummary(client),
        listOwnDevices(client).catch(() => []),
        uid ? client.getProfileInfo(uid).catch(() => null) : Promise.resolve(null),
      ]);
      setPush(pushState);
      setSecurity(secState);
      setDevices(devList);
      if (profile?.displayname) {
        setDisplayName(profile.displayname);
      }
      if (profile?.avatar_url) {
        setAvatarMxc(profile.avatar_url);
      }
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    if (previewData) return;
    void loadAll();
  }, [loadAll, previewData]);

  const handleSaveProfileName = async (e: FormEvent) => {
    e.preventDefault();
    if (!client || profileBusy) return;
    const trimmed = displayName.trim();
    if (!trimmed) {
      setProfileError('Имя не может быть пустым');
      return;
    }
    setProfileBusy(true);
    setProfileError(null);
    setProfileFeedback(null);
    try {
      await client.setDisplayName(trimmed);
      setProfileFeedback('Имя обновлено');
      onProfileUpdated?.();
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Не удалось обновить имя',
      );
    } finally {
      setProfileBusy(false);
    }
  };

  const handleAvatarFileChange = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !client || profileBusy) return;
    setProfileBusy(true);
    setProfileError(null);
    setProfileFeedback(null);
    try {
      const mxc = await uploadProfileAvatar(client, file);
      setAvatarMxc(mxc);
      setProfileFeedback('Аватар обновлён');
      onProfileUpdated?.();
    } catch (err) {
      setProfileError(
        err instanceof Error ? err.message : 'Не удалось загрузить аватар',
      );
    } finally {
      setProfileBusy(false);
    }
  };

  const handleSelectTheme = (themeId: ThemeId) => {
    const applied = setTheme(themeId);
    setActiveTheme(applied);
  };

  const handleToggleAutoTranscribe = () => {
    const next = !autoTranscribeOn;
    setAutoTranscribeOn(next);
    setAutoTranscribeEnabled(next);
  };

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
        err instanceof Error
          ? err.message
          : 'Не удалось изменить настройки уведомлений',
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

  useEffect(() => {
    return () => {
      serverCallTestCleanupRef.current?.();
      serverCallTestCleanupRef.current = null;
    };
  }, []);

  const handleServerCallTest = () => {
    if (serverCallTestPhase !== 'idle') {
      serverCallTestCleanupRef.current?.();
      serverCallTestCleanupRef.current = null;
      setServerCallTestPhase('idle');
      setServerCallTestSecLeft(0);
      setPushFeedback('Проверка фонового звонка остановлена');
      return;
    }
    if (!client) return;

    const pickTargetRoomId = (): string | undefined => {
      const savedEv = client.getAccountData?.(SAVED_MESSAGES_EVENT_TYPE);
      const savedId = (
        savedEv?.getContent?.() as { room_id?: unknown } | undefined
      )?.room_id;
      if (typeof savedId === 'string' && savedId.length > 0) {
        return savedId;
      }
      const rooms = client.getRooms?.() ?? [];
      const joined =
        rooms.find((r) => r.getMyMembership?.() === 'join') ?? rooms[0];
      return joined?.roomId;
    };

    const delaySec = 5;
    const durationSec = 12;
    const targetRoomId = pickTargetRoomId();

    setPushError(null);
    setPushFeedback(null);
    setServerCallTestPhase('countdown');
    setServerCallTestSecLeft(delaySec);

    // Immediately trigger the server-side timer before the user locks their phone screen
    const testHandle = triggerServerCallPushTest(client, targetRoomId, {
      delaySec,
      durationSec,
    });

    let stopped = false;
    let tickInterval: number | null = null;
    const startedAt = Date.now();
    let ringStartsAt = startedAt + delaySec * 1000;
    let endsAt = ringStartsAt + durationSec * 1000;

    const syncPhaseFromClock = () => {
      if (stopped) return;
      const now = Date.now();
      if (now >= endsAt) {
        cleanup(false);
        serverCallTestCleanupRef.current = null;
        setServerCallTestPhase('idle');
        setServerCallTestSecLeft(0);
        setPushFeedback('Тестовый звонок с сервера завершён');
        return;
      }
      if (now >= ringStartsAt) {
        setServerCallTestPhase('ringing');
        setServerCallTestSecLeft(Math.max(1, Math.ceil((endsAt - now) / 1000)));
      } else {
        setServerCallTestPhase('countdown');
        setServerCallTestSecLeft(
          Math.max(1, Math.ceil((ringStartsAt - now) / 1000)),
        );
      }
    };

    const onVisibilityChange = () => {
      if (!document.hidden) {
        syncPhaseFromClock();
      }
    };

    const cleanup = (cancelServer = true) => {
      if (stopped) return;
      stopped = true;
      if (tickInterval !== null) {
        window.clearInterval(tickInterval);
        tickInterval = null;
      }
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (cancelServer) {
        void testHandle.cancel();
      }
    };
    serverCallTestCleanupRef.current = () => cleanup(true);

    document.addEventListener('visibilitychange', onVisibilityChange);
    tickInterval = window.setInterval(syncPhaseFromClock, 500);

    void testHandle.started
      .then((info) => {
        if (stopped) return;
        ringStartsAt = startedAt + info.delaySec * 1000;
        endsAt = ringStartsAt + info.durationSec * 1000;
        syncPhaseFromClock();
      })
      .catch((err) => {
        if (stopped) return;
        cleanup(false);
        serverCallTestCleanupRef.current = null;
        setServerCallTestPhase('idle');
        setServerCallTestSecLeft(0);
        setPushError(
          err instanceof Error
            ? err.message
            : 'Не удалось запустить проверку фонового звонка',
        );
      });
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
        err instanceof Error
          ? err.message
          : 'Не удалось завершить сессию устройства',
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

  const effectiveCanInstall = previewData?.canInstallPwa ?? canInstallPwa;

  const content = (
    <div className="flex-1 min-h-0 flex flex-col bg-canvas overflow-hidden">
      <header className="shrink-0 pt-safe bg-sidebar/95 backdrop-blur-md border-b border-border-subtle">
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
        {/* Profile */}
        <section
          className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3"
          data-testid="settings-profile"
        >
          <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
            Профиль
          </h2>

          <div className="flex items-center gap-3.5">
            <div className="relative">
              <Avatar
                id={userId || displayName}
                name={displayName}
                client={client}
                avatarMxc={avatarMxc}
                size="xl"
              />
              <input
                ref={avatarInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => void handleAvatarFileChange(e)}
                className="hidden"
              />
              <button
                type="button"
                disabled={profileBusy}
                onClick={() => avatarInputRef.current?.click()}
                aria-label="Сменить аватар"
                className="absolute -bottom-1 -right-1 w-8 h-8 rounded-full bg-accent-solid hover:bg-accent-hover text-white border-2 border-surface flex items-center justify-center shadow cursor-pointer disabled:opacity-50"
              >
                <svg
                  className="w-3.5 h-3.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
                  <circle cx="12" cy="13" r="4" />
                </svg>
              </button>
            </div>

            <div className="min-w-0 flex-1">
              <p className="text-[16px] leading-[21px] font-semibold text-text-primary truncate">
                {displayName}
              </p>
              <p className="text-[12px] leading-[16px] text-text-muted font-mono truncate">
                {userId}
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => void handleSaveProfileName(e)}
            className="flex gap-2"
          >
            <input
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Отображаемое имя"
              aria-label="Отображаемое имя"
              className="flex-1 min-w-0 h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
            <button
              type="submit"
              disabled={profileBusy || !displayName.trim()}
              className="shrink-0 min-h-11 px-4 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              Сохранить
            </button>
          </form>

          {profileFeedback && (
            <p className="text-[12px] text-online">{profileFeedback}</p>
          )}
          {profileError && (
            <p role="alert" className="text-[12px] text-danger-text">
              {profileError}
            </p>
          )}

          {/* Share profile link & invite friend */}
          <div className="pt-2 border-t border-border-subtle grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => {
                if (!userId) return;
                const link = buildProfileLink(window.location.origin, userId);
                void navigator.clipboard
                  ?.writeText(link)
                  .then(() => {
                    setCopiedMyLink(true);
                    window.setTimeout(() => setCopiedMyLink(false), 2000);
                  })
                  .catch(() => {});
              }}
              data-testid="settings-copy-profile-link"
              className="min-h-11 px-3.5 rounded-xl bg-surface-elevated border border-border-default text-[13px] font-medium text-text-primary hover:bg-canvas transition-colors cursor-pointer"
            >
              {copiedMyLink ? 'Ссылка скопирована ✓' : '🔗 Скопировать мою ссылку'}
            </button>

            {onOpenInviteModal && (
              <button
                type="button"
                onClick={onOpenInviteModal}
                data-testid="settings-open-invite-modal"
                className="min-h-11 px-3.5 rounded-xl bg-accent-soft border border-accent-solid/45 text-[13px] font-semibold text-accent-text hover:text-text-primary transition-colors cursor-pointer"
              >
                🤝 Пригласить друга
              </button>
            )}

            {onOpenMeetModal && (
              <button
                type="button"
                onClick={onOpenMeetModal}
                data-testid="settings-open-meet-modal"
                className="sm:col-span-2 min-h-11 px-3.5 rounded-xl bg-surface-elevated border border-border-default text-[13px] font-semibold text-text-primary hover:bg-canvas transition-colors cursor-pointer"
              >
                📹 Создать звонок по ссылке
              </button>
            )}
          </div>
        </section>

        {/* Appearance: 4 themes */}
        <section
          className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3"
          data-testid="settings-themes"
        >
          <div>
            <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
              Оформление
            </h2>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Акцентный цвет пузырей и подсветки интерфейса
            </p>
          </div>

          <div className="grid grid-cols-4 gap-2">
            {THEMES.map((theme) => {
              const selected = theme.id === activeTheme;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => handleSelectTheme(theme.id)}
                  aria-pressed={selected}
                  data-testid={`theme-option-${theme.id}`}
                  className={`py-2.5 px-1.5 rounded-2xl border flex flex-col items-center gap-2 transition-colors cursor-pointer ${
                    selected
                      ? 'bg-accent-soft border-accent-solid text-text-primary'
                      : 'bg-canvas border-border-subtle text-text-secondary hover:border-border-default'
                  }`}
                >
                  <span
                    className="w-9 h-9 rounded-full flex items-center justify-center shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
                    style={{ backgroundImage: theme.swatchGradient }}
                  >
                    {selected && (
                      <svg
                        className="w-4 h-4 text-white"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.8"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </span>
                  <span className="text-[12px] leading-[15px] font-medium">
                    {theme.label}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Chat Wallpapers */}
          <div className="pt-3 border-t border-border-subtle space-y-2">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[13px] font-medium text-text-primary">
                Обои чата
              </p>
              <input
                ref={wallpaperInputRef}
                type="file"
                accept="image/*"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (!file) return;
                  setWallpaperError(null);
                  void saveCustomWallpaper(file)
                    .then(() => setActiveWallpaper('custom'))
                    .catch((err) =>
                      setWallpaperError(
                        err instanceof Error
                          ? err.message
                          : 'Не удалось сохранить фон',
                      ),
                    );
                }}
                className="hidden"
              />
              <button
                type="button"
                onClick={() => wallpaperInputRef.current?.click()}
                className="h-8 px-2.5 rounded-lg bg-surface-elevated border border-border-default text-[12px] font-medium text-text-primary hover:bg-canvas cursor-pointer"
              >
                Свой фон
              </button>
            </div>
            <div className="grid grid-cols-3 sm:grid-cols-6 gap-1.5">
              {WALLPAPER_PRESETS.map((wp) => {
                const selected = wp.id === activeWallpaper;
                return (
                  <button
                    key={wp.id}
                    type="button"
                    onClick={() => {
                      setWallpaperPreset(wp.id);
                      setActiveWallpaper(wp.id);
                    }}
                    aria-pressed={selected}
                    className={`h-12 rounded-xl border text-[11px] font-medium text-white/90 flex items-end justify-center pb-1 transition-all cursor-pointer ${
                      selected
                        ? 'border-accent-solid ring-2 ring-accent-solid/50'
                        : 'border-border-default hover:border-text-muted'
                    }`}
                    style={{
                      backgroundColor: wp.backgroundColor,
                      backgroundImage: wp.backgroundImage,
                      backgroundSize: wp.backgroundSize ?? 'cover',
                    }}
                  >
                    {wp.label}
                  </button>
                );
              })}
            </div>
            {activeWallpaper === 'custom' && (
              <p className="text-[11.5px] text-online">
                Установлен свой фон (хранится локально на этом устройстве)
              </p>
            )}
            {wallpaperError && (
              <p role="alert" className="text-[12px] text-danger-text">
                {wallpaperError}
              </p>
            )}
          </div>
        </section>

        {/* Chat & Voice preferences */}
        <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3.5">
          <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
            Чат и голос
          </h2>

          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-[14px] leading-[20px] font-medium text-text-primary">
                Авто-расшифровка голосовых
              </p>
              <p className="text-[12px] leading-[16px] text-text-secondary">
                Локальный Whisper переводит голосовые в текст и шифрует результат
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={autoTranscribeOn}
              aria-label="Авто-расшифровка голосовых"
              onClick={handleToggleAutoTranscribe}
              className={`shrink-0 relative w-12 h-7 rounded-full transition-colors cursor-pointer ${
                autoTranscribeOn
                  ? 'bg-accent-solid'
                  : 'bg-surface-elevated border border-border-default'
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-text-primary transition-transform ${
                  autoTranscribeOn ? 'translate-x-6' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          <div className="pt-3 border-t border-border-subtle">
            <button
              ref={callSettingsBtnRef}
              type="button"
              onClick={() => setCallSettingsOpen(true)}
              aria-haspopup="dialog"
              data-testid="open-call-settings"
              className="w-full min-h-11 flex items-center justify-between gap-3 text-left cursor-pointer group"
            >
              <span className="min-w-0">
                <span className="block text-[14px] leading-[20px] font-medium text-text-primary">
                  Устройства звука и звонков
                </span>
                <span className="block text-[12px] leading-[16px] text-text-secondary">
                  Микрофон, динамик, шумоподавление и тест звука
                </span>
              </span>
              <svg
                className="shrink-0 w-4 h-4 text-text-secondary group-hover:text-text-primary"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          </div>

          <CallSettingsModal
            open={callSettingsOpen}
            onClose={() => setCallSettingsOpen(false)}
            returnFocusRef={callSettingsBtnRef}
          />
        </section>

        {/* Notifications, Sounds, Calls, Custom Sounds & Web Push */}
        <NotificationSettingsPanel
          push={push}
          pushBusy={pushBusy}
          pushFeedback={pushFeedback}
          pushError={pushError}
          onTogglePush={() => void handleTogglePush()}
          onTestPush={() => void handleTestPush()}
          onServerCallTest={handleServerCallTest}
          serverCallTestPhase={serverCallTestPhase}
          serverCallTestSecLeft={serverCallTestSecLeft}
          onOpenCallDevices={() => setCallSettingsOpen(true)}
          onCallsInMutedChanged={(allowCalls) => {
            if (!client) return;
            const current = getNotificationPrefs();
            for (const [rid, ov] of Object.entries(current.rooms)) {
              if (isMuteTimestampActive(ov.muteUntil)) {
                void setServerRoomMute(client, rid, ov.muteUntil, allowCalls);
              }
            }
          }}
        />

        {/* PWA install for Android */}
        {(effectiveCanInstall || isStandalonePwa) && (
          <section className="bg-surface border border-border-subtle rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-[15px] leading-[21px] font-semibold text-text-primary">
                  Приложение на телефоне
                </h2>
                <p className="text-[12px] leading-[16px] text-text-secondary">
                  {isStandalonePwa
                    ? 'Gaziva уже установлена как приложение'
                    : 'Установите Gaziva на главный экран Android в один тап'}
                </p>
              </div>
              {effectiveCanInstall && onInstallPwa && (
                <button
                  type="button"
                  onClick={() => void onInstallPwa()}
                  className="shrink-0 min-h-11 px-4 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold transition-colors cursor-pointer"
                >
                  Установить
                </button>
              )}
            </div>
          </section>
        )}

        {/* Security / E2EE (v1 preserved) */}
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
              <span className="text-text-secondary">
                Резервная копия ключей
              </span>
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

        {/* Devices (v1 preserved) */}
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
            <p className="text-[13px] text-text-secondary">
              Загрузка списка устройств…
            </p>
          ) : devices.length === 0 ? (
            <p className="text-[13px] text-text-secondary">
              Нет данных об устройствах
            </p>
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
                            deletingDeviceId === dev.deviceId
                              ? null
                              : dev.deviceId,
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
                        <span className="font-mono text-text-primary">
                          {dev.deviceId}
                        </span>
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
                          className="flex-1 min-h-11 rounded-xl bg-danger-solid text-white text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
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

        {/* Account (v1 preserved) */}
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
                className="w-full h-11 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                {passwordBusy ? 'Сохраняем…' : 'Обновить пароль'}
              </button>
            </form>
          )}

          {!confirmLogout ? (
            <button
              type="button"
              onClick={() => setConfirmLogout(true)}
              className="w-full min-h-11 px-4 rounded-xl bg-danger-bg border border-danger-border text-[14px] font-semibold text-danger-text hover:bg-danger-solid hover:text-white transition-colors cursor-pointer"
            >
              Выйти из аккаунта
            </button>
          ) : (
            <div className="p-3.5 rounded-xl bg-danger-bg border border-danger-border space-y-3">
              <p className="text-[13px] leading-[18px] text-danger-text font-medium">
                Ключи шифрования на этом устройстве будут удалены. Убедитесь, что
                у вас сохранён ключ восстановления — без него старые сообщения
                не откроются.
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
                  className="flex-1 min-h-11 rounded-xl bg-danger-solid text-white text-[14px] font-semibold disabled:opacity-50 cursor-pointer"
                >
                  {loggingOut ? 'Выходим…' : 'Выйти'}
                </button>
              </div>
            </div>
          )}
        </section>

        {/* Горячие клавиши */}
        <section
          aria-labelledby="settings-shortcuts-heading"
          className="p-4 rounded-2xl bg-surface border border-border-default space-y-2.5"
        >
          <h2
            id="settings-shortcuts-heading"
            className="text-[14px] font-semibold text-text-primary"
          >
            Горячие клавиши
          </h2>
          <dl className="divide-y divide-border-subtle text-[13px]">
            {[
              { keys: 'Ctrl + K', label: 'Поиск по списку чатов' },
              { keys: 'Ctrl + F', label: 'Поиск внутри открытого чата' },
              { keys: 'Alt + ↑ / ↓', label: 'Предыдущий / следующий чат' },
              { keys: 'Esc', label: 'Закрыть меню, поиск или чат' },
              { keys: '↑', label: 'Изменить последнее сообщение' },
              { keys: 'Shift + Enter', label: 'Новая строка' },
            ].map((item) => (
              <div
                key={item.keys}
                className="py-2 flex items-center justify-between gap-3"
              >
                <dt className="text-text-secondary">{item.label}</dt>
                <dd className="shrink-0 px-2 py-0.5 rounded-md bg-surface-elevated border border-border-default font-mono text-[11.5px] text-text-primary">
                  {item.keys}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>

      <RecoveryKeyDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        onRestore={handleRestoreKey}
      />
    </div>
  );

  if (embedded) {
    return content;
  }

  return <AppShell variant="chat">{content}</AppShell>;
}

export default SettingsPage;
