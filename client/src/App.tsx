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
import { ConfirmDialog } from './components/ConfirmDialog';
import { InAppNotificationToast } from './components/InAppNotificationToast';
import { LogoMark } from './components/LogoMark';
import { NavigationDrawer } from './components/NavigationDrawer';
import {
  dismissPushPrompt,
  isPushPromptDismissed,
  PushPromptBanner,
} from './components/PushPromptBanner';
import { SidebarResizeHandle } from './components/SidebarResizeHandle';
import { config } from './config';
import { useCall } from './hooks/useCall';
import { useMessageNotifier } from './hooks/useMessageNotifier';
import { useNotificationPrefs } from './hooks/useNotificationPrefs';
import { usePwaInstall } from './hooks/usePwaInstall';
import { usePwaUpdate } from './hooks/usePwaUpdate';
import { useRooms } from './hooks/useRooms';
import { useSidebarResize } from './hooks/useSidebarResize';
import {
  isRoomPinned,
  loadChatPrefs,
  saveChatPrefs,
  sortChatsWithPrefs,
  togglePinnedRoom,
  type ChatPrefs,
} from './lib/chatPrefs';
import { parseChatParam, parseInviteParam } from './lib/inviteLinks';
import {
  isRoomMutedNow,
  MUTE_FOREVER,
  setRoomMuteLocal,
  updateNotificationPrefs,
} from './lib/notificationPrefs';
import { writeSwAuthSnapshot } from './lib/swBridge';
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
import {
  disablePush,
  enablePush,
  ensurePushSubscribedIfGranted,
  getPushStatus,
  type PushStatus,
} from './matrix/push';
import {
  ensureCallPushRules,
  setServerRoomMute,
  syncAndCleanupMutePushRules,
} from './matrix/pushRules';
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

import type { MeetEmbeddedState } from './pages/MeetPage';
const LazySettingsPage = lazy(() => import('./pages/Settings'));
const LazyNewChatModal = lazy(() => import('./components/NewChatModal'));
const LazyInviteModal = lazy(() => import('./components/InviteModal'));
const LazyMeetModal = lazy(() => import('./components/meet/MeetModal'));
const LazyMeetPage = lazy(() => import('./pages/MeetPage'));
const LazyMeetMiniBar = lazy(() => import('./components/meet/MeetMiniBar'));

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
  const [meetModalOpen, setMeetModalOpen] = useState(false);
  const [activeMeetRoom, setActiveMeetRoom] = useState<{
    code: string;
    title: string;
    minimized: boolean;
  } | null>(null);
  const [meetMiniState, setMeetMiniState] = useState<MeetEmbeddedState | null>(null);
  const [leaveTargetRoomId, setLeaveTargetRoomId] = useState<string | null>(null);
  const [leaveError, setLeaveError] = useState<string | null>(null);
  const [callMinimized, setCallMinimized] = useState(false);
  const [chatPrefs, setChatPrefs] = useState<ChatPrefs>(() => loadChatPrefs());
  const [myDisplayName, setMyDisplayName] = useState('');
  const [myAvatarMxc, setMyAvatarMxc] = useState<string | null>(null);
  const [pushStatus, setPushStatus] = useState<PushStatus | null>(null);
  const [pushPromptDismissed, setPushPromptDismissed] = useState<boolean>(() =>
    isPushPromptDismissed(),
  );
  const [pushPromptBusy, setPushPromptBusy] = useState(false);
  const [pushPromptError, setPushPromptError] = useState<string | null>(null);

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
  const pendingUrlRoomRef = useRef<string | null>(
    typeof window !== 'undefined'
      ? new URLSearchParams(window.location.search).get('room')
      : null,
  );
  const pendingUrlCallRef = useRef<{ callId: string; autoAnswer: boolean } | null>(
    (() => {
      if (typeof window === 'undefined') return null;
      const sp = new URLSearchParams(window.location.search);
      const callId = sp.get('call');
      if (!callId) return null;
      return { callId, autoAnswer: sp.get('answer') === '1' };
    })(),
  );

  const notifPrefs = useNotificationPrefs();
  const roomsState = useRooms(screen === 'workspace' ? client : null);
  const calls = useCall(screen === 'workspace' ? client : null);
  const notifier = useMessageNotifier(screen === 'workspace' ? client : null, {
    activeRoomId: settingsOpen ? null : activeRoomId,
    savedRoomId: roomsState.savedRoomId,
  });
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

  const handleOpenMeetModal = useCallback(() => {
    setMeetModalOpen(true);
  }, []);

  const handleJoinMeetRoom = useCallback((code: string, title: string) => {
    setMeetModalOpen(false);
    setMeetMiniState(null);
    setActiveMeetRoom({ code, title, minimized: false });
  }, []);

  const handleMinimizeMeet = useCallback(() => {
    setActiveMeetRoom((prev) => (prev ? { ...prev, minimized: true } : prev));
  }, []);

  const handleExpandMeet = useCallback(() => {
    setActiveMeetRoom((prev) => (prev ? { ...prev, minimized: false } : prev));
  }, []);

  const handleExitMeet = useCallback(() => {
    setActiveMeetRoom(null);
    setMeetMiniState(null);
  }, []);

  const handleMeetStateChange = useCallback((next: MeetEmbeddedState) => {
    setMeetMiniState(next);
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
    setMeetModalOpen(false);
    setActiveMeetRoom(null);
    setMeetMiniState(null);
    setPushStatus(null);
    setPushPromptBusy(false);
    setPushPromptError(null);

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
        void writeSwAuthSnapshot({
          baseUrl: config.baseUrl,
          accessToken: session.accessToken,
          userId: session.userId,
          deviceId: session.deviceId,
        }).catch(() => {});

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

  // Ensure server-side push rules (calls + timed mute sync/cleanup)
  useEffect(() => {
    if (screen !== 'workspace' || !client) return;
    let cancelled = false;

    const syncRules = async () => {
      await ensureCallPushRules(client);
      const serverMutes = await syncAndCleanupMutePushRules(client);
      if (cancelled) return;
      updateNotificationPrefs((prev) => {
        const nextRooms = { ...prev.rooms };
        for (const [rid, until] of Object.entries(serverMutes)) {
          nextRooms[rid] = { ...(nextRooms[rid] ?? { muteUntil: null }), muteUntil: until };
        }
        // Clear any local timed mutes that already expired
        const now = Date.now();
        for (const [rid, ov] of Object.entries(nextRooms)) {
          if (ov.muteUntil !== null && ov.muteUntil !== MUTE_FOREVER && ov.muteUntil <= now) {
            if (!ov.soundId && !ov.ringtoneId) delete nextRooms[rid];
            else nextRooms[rid] = { ...ov, muteUntil: null };
          }
        }
        return { ...prev, rooms: nextRooms };
      });
    };

    void syncRules();
    const timer = window.setInterval(() => {
      void syncAndCleanupMutePushRules(client).catch(() => {});
    }, 60_000);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [screen, client]);

  // Handle deep-link ?room= and ?call=&answer=1 from push notification cold start
  useEffect(() => {
    if (screen !== 'workspace' || !client) return;
    let consumed = false;
    if (pendingUrlRoomRef.current) {
      const rid = pendingUrlRoomRef.current;
      pendingUrlRoomRef.current = null;
      setSettingsOpen(false);
      setActiveRoomId(rid);
      consumed = true;
    }
    if (pendingUrlCallRef.current) {
      const { callId, autoAnswer } = pendingUrlCallRef.current;
      pendingUrlCallRef.current = null;
      if (autoAnswer) {
        calls.requestAutoAnswer?.(callId);
      }
      consumed = true;
    }
    if (consumed) {
      clearUrlSearchParams();
    }
  }, [screen, client, calls]);

  // Handle Service Worker postMessage events (OPEN_ROOM, CALL_ACTION)
  useEffect(() => {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as
        | { type?: string; roomId?: string; action?: string; callId?: string }
        | undefined;
      if (!data?.type) return;
      if (data.type === 'OPEN_ROOM' && data.roomId) {
        setSettingsOpen(false);
        setActiveRoomId(data.roomId);
      } else if (data.type === 'CALL_ACTION') {
        if (data.action === 'answer') {
          if (data.callId) calls.requestAutoAnswer?.(data.callId);
          else void calls.answer();
        } else if (data.action === 'reject') {
          calls.reject();
        } else if (data.action === 'focus') {
          setCallMinimized(false);
          if (data.roomId) {
            setSettingsOpen(false);
            setActiveRoomId(data.roomId);
          }
        }
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
    };
  }, [calls]);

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

  // Auto-register Web Push when browser permission is already 'granted', and refresh status
  useEffect(() => {
    if (screen !== 'workspace' || !client) return;
    let cancelled = false;
    void (async () => {
      await ensurePushSubscribedIfGranted(client);
      if (cancelled) return;
      const status = await getPushStatus(client);
      if (!cancelled) {
        setPushStatus(status);
      }
    })().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [screen, client, settingsOpen]);

  const handleEnablePushPrompt = useCallback(async () => {
    if (!client || pushPromptBusy) return;
    setPushPromptBusy(true);
    setPushPromptError(null);
    try {
      await enablePush(client);
    } catch (err) {
      setPushPromptError(
        err instanceof Error
          ? err.message
          : 'Не удалось включить уведомления',
      );
    } finally {
      try {
        const nextStatus = await getPushStatus(client);
        setPushStatus(nextStatus);
      } catch {
        // Keep previous push status if refresh fails
      }
      setPushPromptBusy(false);
    }
  }, [client, pushPromptBusy]);

  const handleDismissPushPrompt = useCallback(() => {
    dismissPushPrompt();
    setPushPromptDismissed(true);
    setPushPromptError(null);
  }, []);

  const handleTogglePin = useCallback((roomId: string) => {
    setChatPrefs((prev) => {
      const next = togglePinnedRoom(prev, roomId);
      saveChatPrefs(next);
      return next;
    });
  }, []);

  const handleSetRoomMute = useCallback(
    (roomId: string, muteUntil: number | null) => {
      setRoomMuteLocal(roomId, muteUntil);
      if (client) {
        void setServerRoomMute(
          client,
          roomId,
          muteUntil,
          notifPrefs.calls.callsInMutedChats,
        );
      }
      roomsState.refresh();
    },
    [client, notifPrefs.calls.callsInMutedChats, roomsState],
  );

  const handleToggleMute = useCallback(
    (roomId: string) => {
      const muted = isRoomMutedNow(notifPrefs, roomId);
      handleSetRoomMute(roomId, muted ? null : MUTE_FOREVER);
    },
    [notifPrefs, handleSetRoomMute],
  );

  const handleMarkRoomRead = useCallback(
    (roomId: string) => {
      if (!client) return;
      const room = client.getRoom(roomId);
      if (!room) return;
      const events = room.getLiveTimeline().getEvents();
      const lastEv = events.length > 0 ? events[events.length - 1] : null;
      if (lastEv && lastEv.getId() && !lastEv.getId()!.startsWith('~')) {
        void client.sendReadReceipt(lastEv).catch(() => {});
      }
      const markedEv =
        room.getAccountData('m.marked_unread') ??
        room.getAccountData('com.famedly.marked_unread');
      if ((markedEv?.getContent() as { unread?: unknown } | undefined)?.unread === true) {
        void client
          .setRoomAccountData(roomId, 'm.marked_unread', { unread: false })
          .catch(() => {});
      }
      roomsState.refresh();
    },
    [client, roomsState],
  );

  const handleMarkRoomUnread = useCallback(
    (roomId: string) => {
      if (!client) return;
      void client
        .setRoomAccountData(roomId, 'm.marked_unread', { unread: true })
        .catch(() => {});
      roomsState.refresh();
    },
    [client, roomsState],
  );

  const handleRequestLeaveRoom = useCallback((roomId: string) => {
    setLeaveError(null);
    setLeaveTargetRoomId(roomId);
  }, []);

  const handleConfirmLeaveRoom = useCallback(async () => {
    if (!client || !leaveTargetRoomId) return;
    const rid = leaveTargetRoomId;
    setLeaveError(null);
    try {
      await client.leave(rid);
      await client.forget(rid).catch(() => {});
      setChatPrefs((prev) => {
        if (!isRoomPinned(prev, rid)) return prev;
        const next = togglePinnedRoom(prev, rid);
        saveChatPrefs(next);
        return next;
      });
      setActiveRoomId((curr) => (curr === rid ? null : curr));
      setLeaveTargetRoomId(null);
      roomsState.refresh();
    } catch (err) {
      setLeaveError(
        err instanceof Error ? err.message : 'Не удалось выйти из чата',
      );
    }
  }, [client, leaveTargetRoomId, roomsState]);

  const handleSelectRoom = useCallback(
    (rid: string) => {
      setSettingsOpen(false);
      setActiveRoomId(rid);
      if (client) {
        const r = client.getRoom(rid);
        const markedEv =
          r?.getAccountData('m.marked_unread') ??
          r?.getAccountData('com.famedly.marked_unread');
        if ((markedEv?.getContent() as { unread?: unknown } | undefined)?.unread === true) {
          void client
            .setRoomAccountData(rid, 'm.marked_unread', { unread: false })
            .catch(() => {});
        }
      }
    },
    [client],
  );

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

  // Global keyboard shortcuts (Ctrl+K, Alt+ArrowUp/Down, Esc)
  useEffect(() => {
    if (screen !== 'workspace') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const searchInput = document.getElementById('chat-list-search');
        searchInput?.focus();
        return;
      }

      if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        const ordered = sortChatsWithPrefs(
          roomsState.savedRoom,
          roomsState.chats,
          chatPrefs,
        );
        if (ordered.length === 0) return;
        e.preventDefault();
        const idx = ordered.findIndex((c) => c.roomId === activeRoomId);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          idx === -1
            ? delta > 0
              ? 0
              : ordered.length - 1
            : (idx + delta + ordered.length) % ordered.length;
        const target = ordered[nextIdx];
        if (target) {
          handleSelectRoom(target.roomId);
        }
        return;
      }

      if (e.key === 'Escape') {
        if (e.defaultPrevented) return;
        if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]')) {
          return;
        }
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLInputElement || activeEl instanceof HTMLTextAreaElement) {
          if (activeEl.id === 'chat-list-search' || activeEl.value.length > 0) {
            return;
          }
        }
        if (settingsOpen) {
          setSettingsOpen(false);
        } else if (activeRoomId) {
          setActiveRoomId(null);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    screen,
    roomsState.savedRoom,
    roomsState.chats,
    chatPrefs,
    activeRoomId,
    settingsOpen,
    handleSelectRoom,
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
  const showMeetMiniBar = Boolean(activeMeetRoom?.minimized && meetMiniState);

  return (
    <AppShell
      variant="workspace"
      unreadCount={roomsState.totalUnread}
      topBanner={
        showCallMiniBar || showMeetMiniBar ? (
          <div className="shrink-0 flex flex-col">
            {showCallMiniBar && calls.activeCall && (
              <CallMiniBar
                call={calls.activeCall}
                onExpand={handleExpandCall}
                onToggleMic={() => void calls.toggleMic()}
                onStopScreenshare={() => void calls.toggleScreenshare()}
                onHangup={calls.hangup}
              />
            )}
            {showMeetMiniBar && meetMiniState && activeMeetRoom && (
              <Suspense fallback={null}>
                <LazyMeetMiniBar
                  recording={meetMiniState.recording}
                  roomTitle={meetMiniState.roomTitle || activeMeetRoom.title}
                  participantCount={meetMiniState.participantCount}
                  connectedAt={meetMiniState.connectedAt}
                  micMuted={meetMiniState.micMuted}
                  phase={meetMiniState.phase}
                  onExpand={handleExpandMeet}
                  onToggleMic={meetMiniState.toggleMic}
                  onHangup={() => {
                    meetMiniState.leave();
                    handleExitMeet();
                  }}
                />
              </Suspense>
            )}
          </div>
        ) : !pushPromptDismissed && pushStatus ? (
          <PushPromptBanner
            push={pushStatus}
            busy={pushPromptBusy}
            error={pushPromptError}
            canInstallPwa={pwaInstall.canInstall}
            onEnable={() => void handleEnablePushPrompt()}
            onInstallPwa={() => void pwaInstall.promptInstall()}
            onDismiss={handleDismissPushPrompt}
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
          savedRoom={roomsState.savedRoom}
          chats={roomsState.chats}
          invites={roomsState.invites}
          activeRoomId={settingsOpen ? null : activeRoomId}
          chatPrefs={chatPrefs}
          notifPrefs={notifPrefs}
          callingRoomId={
            calls.activeCall?.phase === 'incoming'
              ? calls.activeCall.roomId
              : null
          }
          canInstallPwa={pwaInstall.canInstall}
          compact={sidebar.isDesktop && sidebar.isCompact}
          onInstallPwa={() => void pwaInstall.promptInstall()}
          onSelectRoom={handleSelectRoom}
          onAcceptInvite={handleAcceptInvite}
          onDeclineInvite={handleDeclineInvite}
          onOpenNewChat={handleOpenNewDirectChat}
          onOpenDrawer={handleOpenDrawer}
          onOpenMeet={handleOpenMeetModal}
          onTogglePin={handleTogglePin}
          onToggleMute={handleToggleMute}
          onSetRoomMute={handleSetRoomMute}
          onMarkRead={handleMarkRoomRead}
          onMarkUnread={handleMarkRoomUnread}
          onRequestLeave={handleRequestLeaveRoom}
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
              onOpenMeetModal={handleOpenMeetModal}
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
            isMuted={isRoomMutedNow(notifPrefs, activeRoom.roomId)}
            updateAvailable={pwaUpdate.needRefresh}
            onApplyUpdate={pwaUpdate.updateNow}
            onDismissUpdate={pwaUpdate.dismiss}
            onToggleMute={handleToggleActiveRoomMute}
            onSetRoomMute={(until) =>
              handleSetRoomMute(activeRoom.roomId, until)
            }
            onRequestLeave={() => handleRequestLeaveRoom(activeRoom.roomId)}
            onMemberInvited={roomsState.refresh}
            onBack={handleBackToChatList}
            onStartCall={(rid, partnerId) => void calls.startCall(rid, partnerId)}
            onExpandCall={handleExpandCall}
            onAcceptCall={() => void calls.answer()}
            onRejectCall={calls.reject}
            activeCall={calls.activeCall}
            activeCallRoomId={calls.activeCall?.roomId ?? null}
            callBusy={calls.activeCall !== null}
            allChats={roomsState.chats}
            savedRoom={roomsState.savedRoom}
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
        onOpenMeet={handleOpenMeetModal}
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

      <Suspense fallback={null}>
        {meetModalOpen && (
          <LazyMeetModal
            open={meetModalOpen}
            accessToken={client.getAccessToken() ?? null}
            onClose={() => setMeetModalOpen(false)}
            onJoinRoom={handleJoinMeetRoom}
          />
        )}
      </Suspense>

      <Suspense fallback={null}>
        {activeMeetRoom && (
          <LazyMeetPage
            code={activeMeetRoom.code}
            embeddedHost={{
              accessToken: client.getAccessToken() ?? '',
              displayName: myDisplayName || 'Gaziva',
              minimized: activeMeetRoom.minimized,
              onMinimize: handleMinimizeMeet,
              onExit: handleExitMeet,
              onStateChange: handleMeetStateChange,
            }}
          />
        )}
      </Suspense>

      <InAppNotificationToast
        client={client}
        banner={notifier.activeBanner}
        onOpenRoom={handleSelectRoom}
        onDismiss={notifier.dismissBanner}
      />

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

      {(() => {
        const target = leaveTargetRoomId
          ? roomsState.chats.find((c) => c.roomId === leaveTargetRoomId) ?? null
          : null;
        const isDirect = target ? target.isDirect : true;
        return (
          <ConfirmDialog
            open={Boolean(leaveTargetRoomId)}
            title={
              isDirect
                ? 'Удалить чат?'
                : `Покинуть группу «${target?.name ?? 'Группа'}»?`
            }
            message={
              isDirect
                ? 'Чат исчезнет из списка на всех ваших устройствах. Собеседник увидит, что вы вышли.'
                : 'Вы перестанете получать сообщения из этой группы.'
            }
            confirmLabel={isDirect ? 'Удалить' : 'Покинуть'}
            danger
            errorText={leaveError}
            onConfirm={handleConfirmLeaveRoom}
            onClose={() => {
              setLeaveError(null);
              setLeaveTargetRoomId(null);
            }}
          />
        );
      })()}
    </AppShell>
  );
}
