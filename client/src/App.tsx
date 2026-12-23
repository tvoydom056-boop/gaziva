import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ClientEvent,
  HttpApiEvent,
  SyncState,
  type MatrixClient,
} from 'matrix-js-sdk';
import type { GeneratedSecretStorageKey } from 'matrix-js-sdk/lib/crypto-api';
import { AppShell } from './components/AppShell';
import { CallLayer } from './components/call/CallLayer';
import { CallMiniBar } from './components/call/CallMiniBar';
import { ChatList } from './components/ChatList';
import { LogoMark } from './components/LogoMark';
import { NavigationDrawer } from './components/NavigationDrawer';
import { SidebarResizeHandle } from './components/SidebarResizeHandle';
import { config } from './config';
import { useCall } from './hooks/useCall';
import { usePwaInstall } from './hooks/usePwaInstall';
import { usePwaUpdate } from './hooks/usePwaUpdate';
import { useRooms } from './hooks/useRooms';
import { useSidebarResize } from './hooks/useSidebarResize';
import {
  isRoomMuted,
  loadChatPrefs,
  saveChatPrefs,
  toggleMutedRoom,
  togglePinnedRoom,
  type ChatPrefs,
} from './lib/chatPrefs';
import { parseChatParam, parseInviteParam } from './lib/inviteLinks';
import { startMatrixClient } from './matrix/client';
import {
  clearCryptoMemoryCache,
  completeFirstDeviceSetup,
  detectCryptoSetupMode,
  generateNewRecoveryKey,
  restoreWithRecoveryKey,
  type CryptoSetupMode,
} from './matrix/crypto';
import { revokeAllCachedMediaUrls } from './matrix/media';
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
import {
  InviteRegisterPage,
  type InviteRegisteredPayload,
} from './pages/InviteRegister';
import { LoginPage } from './pages/Login';
import { OtherTabPage } from './pages/OtherTab';
import { SetupPage } from './pages/Setup';

const LazySettingsPage = lazy(() => import('./pages/Settings'));
const LazyNewChatModal = lazy(() => import('./components/NewChatModal'));
const LazyInviteModal = lazy(() => import('./components/InviteModal'));

type AppScreen =
  | 'checking-lock'
  | 'other-tab'
  | 'invite-register'
  | 'login'
  | 'booting'
  | 'setup'
  | 'workspace';

function clearUrlSearchParams(): void {
  if (typeof window === 'undefined') return;
  if (window.location.search) {
    window.history.replaceState({}, '', window.location.pathname);
  }
}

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

function LazyPanelFallback() {
  return (
    <div className="flex-1 min-w-0 h-full bg-canvas flex items-center justify-center">
      <span className="text-[13px] text-text-secondary">Загрузка…</span>
    </div>
  );
}

export function App() {
  const pwaUpdate = usePwaUpdate();
  const pwaInstall = usePwaInstall();

  const [screen, setScreen] = useState<AppScreen>('checking-lock');
  const [inviteCode, setInviteCode] = useState<string | null>(() =>
    typeof window !== 'undefined'
      ? parseInviteParam(window.location.search)
      : null,
  );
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
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const [newChatInitialTab, setNewChatInitialTab] = useState<
    'direct' | 'group'
  >('direct');
  const [inviteModalOpen, setInviteModalOpen] = useState(false);
  const [callMinimized, setCallMinimized] = useState(false);
  const [chatPrefs, setChatPrefs] = useState<ChatPrefs>(() => loadChatPrefs());
  const [myDisplayName, setMyDisplayName] = useState('');
  const [myAvatarMxc, setMyAvatarMxc] = useState<string | null>(null);

  const tabLockRef = useRef<TabLockHandle | null>(null);
  const clientRef = useRef<MatrixClient | null>(null);
  // Kept strictly in memory for first-device cross-signing UIA, cleared right after setup/logout.
  const inMemoryPasswordRef = useRef<string | null>(null);
  // Pending DM target from ?chat=<login> or inviter_id after invite registration.
  const pendingChatTargetRef = useRef<string | null>(
    typeof window !== 'undefined'
      ? (parseChatParam(window.location.search, config.serverName)?.username ??
          null)
      : null,
  );
  const pendingDisplayNameRef = useRef<string | null>(null);

  const roomsState = useRooms(screen === 'workspace' ? client : null);
  const calls = useCall(screen === 'workspace' ? client : null);
  const sidebar = useSidebarResize();
  const activeCallId = calls.activeCall?.callId ?? null;

  // Новый звонок всегда открывается развёрнутым; после завершения флаг сбрасывается
  useEffect(() => {
    setCallMinimized(false);
  }, [activeCallId]);

  const handleMinimizeToChats = useCallback(() => {
    setCallMinimized(true);
    setSettingsOpen(false);
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      setActiveRoomId(null);
    }
  }, []);

  const handleOpenCallChat = useCallback(() => {
    setCallMinimized(true);
    setSettingsOpen(false);
    const callRoomId = calls.activeCall?.roomId;
    if (callRoomId) {
      setActiveRoomId(callRoomId);
    }
  }, [calls.activeCall?.roomId]);

  const handleExpandCall = useCallback(() => {
    setCallMinimized(false);
  }, []);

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
    pendingChatTargetRef.current = null;
    pendingDisplayNameRef.current = null;
    clearCryptoMemoryCache();
    revokeAllCachedMediaUrls();
    setClient(null);
    setActiveRoomId(null);
    setSettingsOpen(false);
    setDrawerOpen(false);
    setNewChatOpen(false);
    setInviteModalOpen(false);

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

        // Apply display name chosen during invite registration if needed
        const pendingName = pendingDisplayNameRef.current;
        if (pendingName) {
          pendingDisplayNameRef.current = null;
          await startedClient.setDisplayName(pendingName).catch(() => {});
        }

        // Re-validate ?chat=<login> strictly against the authenticated client's serverName
        if (typeof window !== 'undefined' && !pendingChatTargetRef.current) {
          const parsedChat = parseChatParam(
            window.location.search,
            getServerNameForClient(startedClient),
          );
          if (parsedChat) {
            pendingChatTargetRef.current = parsedChat.username;
          }
        }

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
        const urlInvite =
          typeof window !== 'undefined'
            ? parseInviteParam(window.location.search)
            : null;
        if (urlInvite) {
          setInviteCode(urlInvite);
          setScreen('invite-register');
        } else {
          setScreen('login');
        }
        return;
      }

      // Already logged in: strip stale ?invite=... if present
      if (
        typeof window !== 'undefined' &&
        parseInviteParam(window.location.search)
      ) {
        clearUrlSearchParams();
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

  // Auto-open pending DM from ?chat=<login> or inviter_id once workspace is ready
  useEffect(() => {
    if (screen !== 'workspace' || !client) return;
    const target = pendingChatTargetRef.current;
    if (!target) return;

    pendingChatTargetRef.current = null;
    clearUrlSearchParams();

    const myUserId = client.getUserId();
    const serverName = getServerNameForClient(client);
    const normalizedTarget = target.startsWith('@')
      ? target
      : `@${target}:${serverName}`;

    if (normalizedTarget === myUserId) {
      if (roomsState.savedRoom) {
        setActiveRoomId(roomsState.savedRoom.roomId);
      }
      return;
    }

    if (!normalizedTarget.endsWith(`:${serverName}`)) {
      return;
    }

    void roomsState
      .startDirectChat(normalizedTarget)
      .then((rid) => {
        setSettingsOpen(false);
        setActiveRoomId(rid);
      })
      .catch(() => {
        // Ignore invalid/non-existent user targets silently
      });
  }, [screen, client, roomsState]);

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

  const handleTogglePin = useCallback((roomId: string) => {
    setChatPrefs((prev) => {
      const next = togglePinnedRoom(prev, roomId);
      saveChatPrefs(next);
      return next;
    });
  }, []);

  const handleToggleMute = useCallback((roomId: string) => {
    setChatPrefs((prev) => {
      const next = toggleMutedRoom(prev, roomId);
      saveChatPrefs(next);
      return next;
    });
  }, []);

  const handleSelectRoom = useCallback((rid: string) => {
    setSettingsOpen(false);
    setActiveRoomId(rid);
  }, []);

  const handleOpenNewDirectChat = useCallback(() => {
    setNewChatInitialTab('direct');
    setNewChatOpen(true);
  }, []);

  const handleOpenDrawer = useCallback(() => {
    setDrawerOpen(true);
  }, []);

  const handleOpenSettings = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handleAcceptInvite = useCallback(
    async (rid: string) => {
      const joined = await roomsState.acceptInvite(rid);
      if (joined) {
        setSettingsOpen(false);
        setActiveRoomId(joined.roomId);
      }
    },
    [roomsState],
  );

  const handleDeclineInvite = useCallback(
    async (rid: string) => {
      await roomsState.declineInvite(rid);
    },
    [roomsState],
  );

  const handleBackToChatList = useCallback(() => {
    setActiveRoomId(null);
  }, []);

  const handleToggleActiveRoomMute = useCallback(() => {
    if (!activeRoomId) return;
    handleToggleMute(activeRoomId);
  }, [activeRoomId, handleToggleMute]);

  const handleLogin = useCallback(
    async (username: string, password: string) => {
      setLoginError(null);
      const session = await loginWithMatrixPassword(username, password);
      inMemoryPasswordRef.current = password;
      await bootSession(session);
    },
    [bootSession],
  );

  const handleInviteRegistered = useCallback(
    async (payload: InviteRegisteredPayload) => {
      setLoginError(null);
      // Password is NEVER persisted in Storage — kept only in memory for first-device setup UIA
      const session = await loginWithMatrixPassword(
        payload.username,
        payload.password,
      );
      inMemoryPasswordRef.current = payload.password;
      pendingDisplayNameRef.current = payload.displayName;
      if (payload.inviterId) {
        pendingChatTargetRef.current = payload.inviterId;
      }
      setInviteCode(null);
      clearUrlSearchParams();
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

  if (screen === 'invite-register' && inviteCode) {
    return (
      <InviteRegisterPage
        inviteCode={inviteCode}
        onRegistered={handleInviteRegistered}
        onGoToLogin={() => {
          setInviteCode(null);
          clearUrlSearchParams();
          setScreen('login');
        }}
      />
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
  const showCallMiniBar =
    calls.activeCall !== null &&
    calls.activeCall.phase !== 'incoming' &&
    callMinimized;

  return (
    <AppShell
      variant="workspace"
      topBanner={
        showCallMiniBar && calls.activeCall ? (
          <CallMiniBar
            call={calls.activeCall}
            onExpand={handleExpandCall}
            onToggleMic={() => void calls.toggleMic()}
            onStopScreenshare={() => void calls.toggleScreenshare()}
            onHangup={calls.hangup}
          />
        ) : undefined
      }
    >
      {/* Left column: ChatList + Telegram-style resizable edge on desktop */}
      <div
        data-testid="sidebar-pane"
        style={sidebar.isDesktop ? { width: `${sidebar.width}px` } : undefined}
        className={`${
          showRightPaneOnMobile ? 'hidden md:flex' : 'flex'
        } relative w-full shrink-0 h-full`}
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
          chatPrefs={chatPrefs}
          canInstallPwa={pwaInstall.canInstall}
          compact={sidebar.isDesktop && sidebar.isCompact}
          onInstallPwa={() => void pwaInstall.promptInstall()}
          onSelectRoom={handleSelectRoom}
          onAcceptInvite={handleAcceptInvite}
          onDeclineInvite={handleDeclineInvite}
          onOpenNewChat={handleOpenNewDirectChat}
          onOpenDrawer={handleOpenDrawer}
          onTogglePin={handleTogglePin}
          onToggleMute={handleToggleMute}
          onOpenSettings={handleOpenSettings}
        />
        <SidebarResizeHandle
          width={sidebar.width}
          maxWidth={sidebar.maxWidth}
          isResizing={sidebar.isResizing}
          onPointerDown={sidebar.onPointerDown}
          onDoubleClick={sidebar.resetWidth}
          onStep={sidebar.stepWidth}
        />
      </div>

      {/* Right column: Settings OR active Chat (+ ChatInfoDrawer) OR EmptyChatState */}
      <div
        className={`${
          showRightPaneOnMobile ? 'flex' : 'hidden md:flex'
        } flex-1 min-w-0 h-full overflow-hidden`}
      >
        {settingsOpen ? (
          <Suspense fallback={<LazyPanelFallback />}>
            <LazySettingsPage
              client={client}
              embedded
              canInstallPwa={pwaInstall.canInstall}
              isStandalonePwa={pwaInstall.isStandalone}
              onInstallPwa={async () => {
                await pwaInstall.promptInstall();
              }}
              onProfileUpdated={() => void loadMyProfile(client)}
              onOpenInviteModal={() => setInviteModalOpen(true)}
              onBack={() => setSettingsOpen(false)}
              onLogout={() => teardownToLogin(null)}
            />
          </Suspense>
        ) : activeRoom ? (
          <ChatPage
            client={client}
            room={activeRoom}
            chatMeta={activeChatMeta}
            partnerUserId={activeChatMeta?.partnerUserId ?? null}
            isMuted={isRoomMuted(chatPrefs, activeRoom.roomId)}
            updateAvailable={pwaUpdate.needRefresh}
            onApplyUpdate={pwaUpdate.updateNow}
            onDismissUpdate={pwaUpdate.dismiss}
            onToggleMute={handleToggleActiveRoomMute}
            onMemberInvited={roomsState.refresh}
            onBack={handleBackToChatList}
            onStartCall={(rid, partnerId) => void calls.startCall(rid, partnerId)}
            onExpandCall={handleExpandCall}
            activeCallRoomId={calls.activeCall?.roomId ?? null}
            callBusy={calls.activeCall !== null}
          />
        ) : (
          <EmptyChatState onOpenNewChat={handleOpenNewDirectChat} />
        )}
      </div>

      <NavigationDrawer
        open={drawerOpen}
        client={client}
        myUserId={client.getUserId() ?? ''}
        myDisplayName={myDisplayName || 'Gaziva'}
        myAvatarMxc={myAvatarMxc}
        onClose={() => setDrawerOpen(false)}
        onOpenSaved={() => {
          if (roomsState.savedRoom) {
            setSettingsOpen(false);
            setActiveRoomId(roomsState.savedRoom.roomId);
          }
        }}
        onOpenNewGroup={() => {
          setNewChatInitialTab('group');
          setNewChatOpen(true);
        }}
        onOpenInviteFriend={() => setInviteModalOpen(true)}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <Suspense fallback={null}>
        {newChatOpen && (
          <LazyNewChatModal
            open={newChatOpen}
            client={client}
            serverName={getServerNameForClient(client)}
            initialTab={newChatInitialTab}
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
            onOpenInviteModal={() => setInviteModalOpen(true)}
          />
        )}
      </Suspense>

      <Suspense fallback={null}>
        {inviteModalOpen && (
          <LazyInviteModal
            open={inviteModalOpen}
            client={client}
            onClose={() => setInviteModalOpen(false)}
          />
        )}
      </Suspense>

      <CallLayer
        client={client}
        calls={calls}
        minimized={callMinimized}
        onMinimizeToChats={handleMinimizeToChats}
        onOpenCallChat={handleOpenCallChat}
        self={{
          userId: client.getUserId() ?? '',
          name: myDisplayName || 'Gaziva',
          avatarMxc: myAvatarMxc,
        }}
      />
    </AppShell>
  );
}
