import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ClientEvent,
  HttpApiEvent,
  SyncState,
  type MatrixClient,
} from 'matrix-js-sdk';
import type { GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api';
import { AppShell } from './components/AppShell';
import { ChatList } from './components/ChatList';
import { LogoMark } from './components/LogoMark';
import { NewChatModal } from './components/NewChatModal';
import { usePwaInstall } from './hooks/usePwaInstall';
import { usePwaUpdate } from './hooks/usePwaUpdate';
import { useRooms } from './hooks/useRooms';
import { startMatrixClient } from './matrix/client';
import {
  clearCryptoMemoryCache,
  completeFirstDeviceSetup,
  detectCryptoSetupMode,
  generateNewRecoveryKey,
  restoreWithRecoveryKey,
  type CryptoSetupMode,
} from './matrix/crypto';
import { revokeAllCachedMxcUrls } from './matrix/media';
import { disablePush } from './matrix/push';
import { getServerNameForClient } from './matrix/rooms';
import {
  loadStoredSession,
  loginWithMatrixPassword,
  performFullLogout,
  type StoredSession,
} from './matrix/session';
import { acquireTabLock, type TabLockHandle } from './matrix/tabLock';
import { ChatPage } from './pages/Chat';
import { LoginPage } from './pages/Login';
import { OtherTabPage } from './pages/OtherTab';
import { SettingsPage } from './pages/Settings';
import { SetupPage } from './pages/Setup';

type AppScreen =
  | 'checking-lock'
  | 'other-tab'
  | 'login'
  | 'booting'
  | 'setup'
  | 'workspace';

function waitForInitialSync(
  client: MatrixClient,
  timeoutMs = 12_000,
): Promise<void> {
  const current = client.getSyncState();
  if (current === SyncState.Prepared || current === SyncState.Syncing) {
    return Promise.resolve();
  }

  return new Promise<void>((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      client.off(ClientEvent.Sync, onSync);
      resolve();
    };

    const onSync = (state: SyncState) => {
      if (
        state === SyncState.Prepared ||
        state === SyncState.Syncing ||
        state === SyncState.Error
      ) {
        finish();
      }
    };

    const timer = window.setTimeout(finish, timeoutMs);
    client.on(ClientEvent.Sync, onSync);
  });
}

function EmptyChatState({ onOpenNewChat }: { onOpenNewChat: () => void }) {
  return (
    <div className="flex-1 min-w-0 h-full chat-canvas-bg flex flex-col items-center justify-center px-6 text-center">
      <LogoMark size={52} />
      <h2 className="mt-4 text-[18px] leading-[24px] font-semibold text-text-primary">
        Выберите чат слева
      </h2>
      <p className="mt-1.5 text-[13px] leading-[19px] text-text-secondary max-w-[300px]">
        Все личные чаты, группы и «Избранное» защищены сквозным шифрованием
        Megolm.
      </p>
      <button
        type="button"
        onClick={onOpenNewChat}
        className="mt-5 min-h-11 px-5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold transition-colors cursor-pointer"
      >
        Новый чат
      </button>
    </div>
  );
}

export function App() {
  const pwaUpdate = usePwaUpdate();
  const pwaInstall = usePwaInstall();

  const [screen, setScreen] = useState<AppScreen>('checking-lock');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [bootMessage, setBootMessage] = useState(
    'Запуск защищённого хранилища…',
  );
  const [setupMode, setSetupMode] = useState<CryptoSetupMode>('ready');
  const [client, setClient] = useState<MatrixClient | null>(null);
  const [lockAttempt, setLockAttempt] = useState(0);

  // Workspace navigation state
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [myDisplayName, setMyDisplayName] = useState('');
  const [myAvatarMxc, setMyAvatarMxc] = useState<string | null>(null);

  const tabLockRef = useRef<TabLockHandle | null>(null);
  const clientRef = useRef<MatrixClient | null>(null);
  // Kept strictly in memory for first-device cross-signing UIA, cleared right after setup/logout.
  const inMemoryPasswordRef = useRef<string | null>(null);

  const roomsState = useRooms(screen === 'workspace' ? client : null);

  const loadMyProfile = useCallback(async (activeClient: MatrixClient) => {
    const uid = activeClient.getUserId();
    if (!uid) return;
    try {
      const profile = await activeClient.getProfileInfo(uid);
      setMyDisplayName(
        profile.displayname || uid.replace(/^@/, '').split(':')[0] || uid,
      );
      setMyAvatarMxc(profile.avatar_url ?? null);
    } catch {
      setMyDisplayName(uid.replace(/^@/, '').split(':')[0] || uid);
    }
  }, []);

  const teardownToLogin = useCallback(async (reasonMessage: string | null) => {
    const active = clientRef.current;
    clientRef.current = null;
    inMemoryPasswordRef.current = null;
    clearCryptoMemoryCache();
    revokeAllCachedMxcUrls();
    setClient(null);
    setActiveRoomId(null);
    setSettingsOpen(false);
    setNewChatOpen(false);

    await performFullLogout(active, async () => {
      if (active) {
        await disablePush(active);
      }
    });

    setLoginError(reasonMessage);
    setScreen('login');
  }, []);

  const bootSession = useCallback(
    async (session: StoredSession) => {
      setScreen('booting');
      setBootMessage('Инициализация шифрования…');

      try {
        const startedClient = await startMatrixClient(session);
        clientRef.current = startedClient;
        setClient(startedClient);

        startedClient.on(HttpApiEvent.SessionLoggedOut, () => {
          void teardownToLogin(
            'Сессия на этом устройстве завершена. Войдите снова.',
          );
        });

        setBootMessage('Синхронизация переписки…');
        await waitForInitialSync(startedClient);
        void loadMyProfile(startedClient);

        const mode = await detectCryptoSetupMode(startedClient);
        setSetupMode(mode);
        if (mode === 'first-device' || mode === 'new-device') {
          setScreen('setup');
        } else {
          inMemoryPasswordRef.current = null;
          setScreen('workspace');
        }
      } catch (err) {
        await teardownToLogin(
          err instanceof Error
            ? `Ошибка запуска клиента: ${err.message}`
            : 'Не удалось инициализировать клиент',
        );
      }
    },
    [loadMyProfile, teardownToLogin],
  );

  // Step 1: Acquire Web Lock BEFORE opening IndexedDBStore / MatrixClient
  useEffect(() => {
    let cancelled = false;

    const initLock = async () => {
      setScreen('checking-lock');
      const handle = await acquireTabLock();
      if (cancelled) {
        handle.release();
        return;
      }

      if (!handle.acquired) {
        setScreen('other-tab');
        return;
      }

      tabLockRef.current = handle;
      const stored = loadStoredSession();
      if (!stored) {
        setScreen('login');
        return;
      }

      await bootSession(stored);
    };

    void initLock();

    return () => {
      cancelled = true;
      tabLockRef.current?.release();
      tabLockRef.current = null;
      if (clientRef.current) {
        clientRef.current.stopClient();
        clientRef.current = null;
      }
    };
  }, [lockAttempt, bootSession]);

  // On desktop, auto-select the first available chat if none is selected yet
  useEffect(() => {
    if (screen !== 'workspace' || activeRoomId || settingsOpen) return;
    if (typeof window !== 'undefined' && window.innerWidth < 768) return;
    const first = roomsState.chats[0] ?? roomsState.savedRoom;
    if (first) {
      setActiveRoomId(first.roomId);
    }
  }, [
    screen,
    activeRoomId,
    settingsOpen,
    roomsState.chats,
    roomsState.savedRoom,
  ]);

  const handleLogin = useCallback(
    async (username: string, password: string) => {
      setLoginError(null);
      const session = await loginWithMatrixPassword(username, password);
      inMemoryPasswordRef.current = password;
      await bootSession(session);
    },
    [bootSession],
  );

  const handleGenerateKey = useCallback(
    async (): Promise<GeneratedSecretStorageKey> => {
      if (!clientRef.current) {
        throw new Error('Клиент не инициализирован');
      }
      return generateNewRecoveryKey(clientRef.current);
    },
    [],
  );

  const handleCompleteFirstDevice = useCallback(
    async (
      generatedKey: GeneratedSecretStorageKey,
      overridePassword?: string,
    ) => {
      const active = clientRef.current;
      if (!active) {
        throw new Error('Клиент не инициализирован');
      }
      const pwd = overridePassword ?? inMemoryPasswordRef.current ?? '';
      await completeFirstDeviceSetup(active, generatedKey, pwd);
      inMemoryPasswordRef.current = null;
      setSetupMode('ready');
      setScreen('workspace');
    },
    [],
  );

  const handleRestoreNewDevice = useCallback(async (recoveryKey: string) => {
    const active = clientRef.current;
    if (!active) {
      throw new Error('Клиент не инициализирован');
    }
    const result = await restoreWithRecoveryKey(active, recoveryKey);
    inMemoryPasswordRef.current = null;
    setSetupMode('ready');
    setScreen('workspace');
    return result;
  }, []);

  const handleSkipNewDevice = useCallback(() => {
    inMemoryPasswordRef.current = null;
    setScreen('workspace');
  }, []);

  const activeChatMeta = useMemo(() => {
    if (!activeRoomId) return null;
    if (roomsState.savedRoom?.roomId === activeRoomId) {
      return roomsState.savedRoom;
    }
    return roomsState.chats.find((c) => c.roomId === activeRoomId) ?? null;
  }, [activeRoomId, roomsState.savedRoom, roomsState.chats]);

  const activeRoom =
    client && activeRoomId ? client.getRoom(activeRoomId) : null;

  if (screen === 'other-tab') {
    return <OtherTabPage onRetry={() => setLockAttempt((n) => n + 1)} />;
  }

  if (screen === 'checking-lock' || screen === 'booting') {
    return (
      <AppShell variant="centered">
        <div className="flex flex-col items-center text-center py-6">
          <LogoMark size={48} />
          <h1 className="mt-4 text-[22px] leading-[28px] font-semibold tracking-[-0.015em] text-text-primary">
            Gaziva
          </h1>
          <p className="mt-2 text-[13px] leading-[18px] text-text-secondary">
            {screen === 'checking-lock'
              ? 'Проверка активной вкладки…'
              : bootMessage}
          </p>
        </div>
      </AppShell>
    );
  }

  if (screen === 'login' || !client) {
    return <LoginPage onLogin={handleLogin} initialError={loginError} />;
  }

  if (
    screen === 'setup' &&
    (setupMode === 'first-device' || setupMode === 'new-device')
  ) {
    return (
      <SetupPage
        mode={setupMode}
        hasInMemoryPassword={Boolean(inMemoryPasswordRef.current)}
        onGenerateKey={handleGenerateKey}
        onCompleteFirstDevice={handleCompleteFirstDevice}
        onRestoreNewDevice={handleRestoreNewDevice}
        onSkipNewDevice={handleSkipNewDevice}
      />
    );
  }

  const showRightPaneOnMobile = settingsOpen || Boolean(activeRoom);

  return (
    <AppShell variant="workspace">
      {/* Left column: ChatList (always visible on md+, hidden on mobile when viewing chat/settings) */}
      <div
        className={`${
          showRightPaneOnMobile ? 'hidden md:flex' : 'flex'
        } w-full md:w-[320px] shrink-0 h-full`}
      >
        <ChatList
          client={client}
          myUserId={client.getUserId() ?? ''}
          myDisplayName={myDisplayName || 'Gaziva'}
          myAvatarMxc={myAvatarMxc}
          savedRoom={roomsState.savedRoom}
          chats={roomsState.chats}
          invites={roomsState.invites}
          activeRoomId={settingsOpen ? null : activeRoomId}
          canInstallPwa={pwaInstall.canInstall}
          onInstallPwa={() => void pwaInstall.promptInstall()}
          onSelectRoom={(rid) => {
            setSettingsOpen(false);
            setActiveRoomId(rid);
          }}
          onAcceptInvite={async (rid) => {
            const joined = await roomsState.acceptInvite(rid);
            if (joined) {
              setSettingsOpen(false);
              setActiveRoomId(joined.roomId);
            }
          }}
          onDeclineInvite={async (rid) => {
            await roomsState.declineInvite(rid);
          }}
          onOpenNewChat={() => setNewChatOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      </div>

      {/* Right column: Settings OR active Chat OR EmptyChatState */}
      <div
        className={`${
          showRightPaneOnMobile ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 h-full overflow-hidden`}
      >
        {settingsOpen ? (
          <SettingsPage
            client={client}
            embedded
            canInstallPwa={pwaInstall.canInstall}
            isStandalonePwa={pwaInstall.isStandalone}
            onInstallPwa={async () => {
              await pwaInstall.promptInstall();
            }}
            onProfileUpdated={() => void loadMyProfile(client)}
            onBack={() => setSettingsOpen(false)}
            onLogout={() => teardownToLogin(null)}
          />
        ) : activeRoom ? (
          <ChatPage
            client={client}
            room={activeRoom}
            chatMeta={activeChatMeta}
            partnerUserId={activeChatMeta?.partnerUserId ?? null}
            updateAvailable={pwaUpdate.needRefresh}
            onApplyUpdate={pwaUpdate.updateNow}
            onDismissUpdate={pwaUpdate.dismiss}
            onBack={() => setActiveRoomId(null)}
          />
        ) : (
          <EmptyChatState onOpenNewChat={() => setNewChatOpen(true)} />
        )}
      </div>

      <NewChatModal
        open={newChatOpen}
        serverName={getServerNameForClient(client)}
        onClose={() => setNewChatOpen(false)}
        onCreateDirect={async (username) => {
          const rid = await roomsState.startDirectChat(username);
          setSettingsOpen(false);
          setActiveRoomId(rid);
        }}
        onCreateGroup={async (name, usernames) => {
          const rid = await roomsState.startGroupChat(name, usernames);
          setSettingsOpen(false);
          setActiveRoomId(rid);
        }}
      />
    </AppShell>
  );
}
