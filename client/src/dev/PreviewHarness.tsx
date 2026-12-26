import { useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { CallMiniBar } from '../components/call/CallMiniBar';
import { CallScreen } from '../components/call/CallScreen';
import type { CallSettingsPreview } from '../components/call/CallSettingsModal';
import { IncomingCall } from '../components/call/IncomingCall';
import { ChatHeader, type GroupMemberEntry } from '../components/ChatHeader';
import { ChatInfoDrawer } from '../components/ChatInfoDrawer';
import { ChatList } from '../components/ChatList';
import { InviteModal } from '../components/InviteModal';
import { MeetLobby } from '../components/meet/MeetLobby';
import { MeetModal } from '../components/meet/MeetModal';
import { MeetRoomScreen } from '../components/meet/MeetRoomScreen';
import { Lightbox, type LightboxImageData } from '../components/Lightbox';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { NavigationDrawer } from '../components/NavigationDrawer';
import { SidebarResizeHandle } from '../components/SidebarResizeHandle';
import type { ChatPrefs } from '../lib/chatPrefs';
import type { ActiveCallView } from '../hooks/useCall';
import { useSidebarResize } from '../hooks/useSidebarResize';
import type { CallPhase } from '../lib/callUtils';
import { applyTheme, isValidTheme, type ThemeId } from '../lib/theme';
import type { TimelineMessage } from '../lib/timelineAggregator';
import type { MeetChatMessage, MeetRoomPreview, MeetRoomRecord } from '../lib/meetApi';
import type { MeetPeerView } from '../hooks/useMeetRoom';
import type { InviteRecord } from '../matrix/invites';
import type { ChatListItem, InviteListItem } from '../matrix/rooms';
import { InviteRegisterPage } from '../pages/InviteRegister';
import { LoginPage } from '../pages/Login';
import { OtherTabPage } from '../pages/OtherTab';
import { SettingsPage, type SettingsViewData } from '../pages/Settings';
import { SetupPage } from '../pages/Setup';

const NOW = Date.now();

const SAMPLE_CALL_SETTINGS: CallSettingsPreview = {
  devices: {
    inputs: [
      { deviceId: 'mic-webcam', label: 'Микрофон (Logi C270 HD WebCam)' },
      { deviceId: 'mic-headset', label: 'Гарнитура (1MORE HQ51)' },
    ],
    outputs: [
      { deviceId: 'out-headset', label: 'Наушники (1MORE HQ51) (Bluetooth)' },
      { deviceId: 'out-speakers', label: 'Динамики (Realtek High Definition Audio)' },
    ],
    labelsAvailable: true,
  },
  micLevel: 0.45,
  speakerLevel: 0,
  sinkSupported: true,
};

function makePreviewCall(phase: CallPhase, overrides: Partial<ActiveCallView> = {}): ActiveCallView {
  return {
    callId: 'preview-call',
    roomId: '!dm-petr:chat.gaziva.ru',
    partnerUserId: '@petr:chat.gaziva.ru',
    partnerName: 'Пётр',
    partnerAvatarMxc: null,
    direction: phase === 'incoming' ? 'incoming' : 'outgoing',
    phase,
    micMuted: false,
    remoteMicMuted: false,
    localSpeaking: false,
    remoteSpeaking: false,
    connectedAt: phase === 'connected' || phase === 'reconnecting' ? NOW - 83_000 : null,
    endInfo: null,
    remoteStream: null,
    localStream: null,
    remoteScreenStream: null,
    localScreenStream: null,
    isScreensharing: false,
    ...overrides,
  };
}

/**
 * Генерирует живой MediaStream фейкового окна редактора кода через offscreen canvas,
 * чтобы проверять ScreenShareStage и мини-превью локального экрана без второго пира.
 */
function useMockScreenStream(enabled: boolean): MediaStream | null {
  const [stream, setStream] = useState<MediaStream | null>(null);

  useEffect(() => {
    if (!enabled || typeof document === 'undefined') {
      setStream(null);
      return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const drawFrame = (tick: number) => {
      // Фон окна IDE
      ctx.fillStyle = '#0d1520';
      ctx.fillRect(0, 0, 1280, 720);

      // Верхняя панель заголовка
      ctx.fillStyle = '#15202e';
      ctx.fillRect(0, 0, 1280, 44);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(24, 22, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(44, 22, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#22c55e';
      ctx.beginPath();
      ctx.arc(64, 22, 6, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#94a3b8';
      ctx.font = '500 14px ui-monospace, Consolas, monospace';
      ctx.fillText('gaziva / client / src / hooks / useCall.ts — Visual Studio Code', 96, 27);

      // Левый сайдбар файлов
      ctx.fillStyle = '#111b27';
      ctx.fillRect(0, 44, 248, 676);
      ctx.fillStyle = '#23303e';
      ctx.fillRect(248, 44, 1, 676);

      ctx.fillStyle = '#64748b';
      ctx.font = '600 12px sans-serif';
      ctx.fillText('EXPLORER', 20, 76);

      const files = [
        'src/components/call/',
        '  CallScreen.tsx',
        '  ScreenShareStage.tsx',
        '  CallMiniBar.tsx',
        'src/hooks/',
        '  useCall.ts',
        'src/lib/',
        '  screenShare.ts',
      ];
      ctx.font = '14px ui-monospace, Consolas, monospace';
      files.forEach((f, idx) => {
        const y = 112 + idx * 30;
        if (f.trim() === 'useCall.ts') {
          ctx.fillStyle = '#1e3247';
          ctx.fillRect(8, y - 20, 232, 28);
          ctx.fillStyle = '#64b5f6';
        } else {
          ctx.fillStyle = f.endsWith('/') ? '#94a3b8' : '#cbd5e1';
        }
        ctx.fillText(f, 20, y);
      });

      // Редактор кода
      const lines: Array<[string, string]> = [
        ['1', 'export function useCall(client: MatrixClient | null): UseCallResult {'],
        ['2', '  const toggleScreenshare = useCallback(async () => {'],
        ['3', '    const call = callRef.current;'],
        ['4', '    if (!call || call.callHasEnded() || call.state !== CallState.Connected) return;'],
        ['5', '    const next = !call.isScreensharing();'],
        ['6', '    const enabled = await call.setScreensharingEnabled(next, { audio: false });'],
        ['7', '    if (next && enabled) {'],
        ['8', '      tuneScreenTrack(call.localScreensharingStream);'],
        ['9', '      bindScreenTrackEnded(call, call.callId, call.localScreensharingStream);'],
        ['10', '    }'],
        ['11', '  }, []);'],
        ['12', '}'],
      ];

      ctx.font = '17px ui-monospace, Consolas, monospace';
      lines.forEach(([num, code], idx) => {
        const y = 104 + idx * 34;
        ctx.fillStyle = '#475569';
        ctx.fillText(num.padStart(2, ' '), 276, y);
        ctx.fillStyle = idx === 5 ? '#7dd3fc' : idx === 7 || idx === 8 ? '#86efac' : '#e2e8f0';
        ctx.fillText(code, 318, y);
      });

      // Нижний терминал
      ctx.fillStyle = '#0a1018';
      ctx.fillRect(249, 540, 1031, 180);
      ctx.fillStyle = '#23303e';
      ctx.fillRect(249, 540, 1031, 1);
      ctx.fillStyle = '#4dcd5e';
      ctx.font = '15px ui-monospace, Consolas, monospace';
      ctx.fillText('✓ 84 tests passed (vitest)  ·  typecheck OK  ·  build ready', 278, 582);
      ctx.fillStyle = '#64b5f6';
      ctx.fillText(`● WebRTC E2EE screenshare live · 1280×720 · frame #${tick}`, 278, 616);
    };

    let tick = 1;
    drawFrame(tick);

    const capture = (
      canvas as HTMLCanvasElement & { captureStream?: (fps?: number) => MediaStream }
    ).captureStream;
    if (typeof capture !== 'function') {
      setStream(null);
      return;
    }

    const mediaStream = capture.call(canvas, 5);
    setStream(mediaStream);

    const timer = window.setInterval(() => {
      tick += 1;
      drawFrame(tick);
    }, 300);

    return () => {
      window.clearInterval(timer);
      mediaStream.getTracks().forEach((t) => t.stop());
    };
  }, [enabled]);

  return stream;
}

const PREVIEW_SELF = { userId: '@ivan:chat.gaziva.ru', name: 'Иван', avatarMxc: null };

function renderCallOverlay(view: string, mockScreenStream: MediaStream | null) {
  const screen = (
    call: ActiveCallView,
    opts: { settingsOpen?: boolean; screenShareSupported?: boolean } = {},
  ) => (
    <CallScreen
      client={null}
      call={call}
      self={PREVIEW_SELF}
      onToggleMic={() => {}}
      onToggleScreenshare={() => {}}
      onHangup={() => {}}
      onMinimizeToChats={() => {}}
      onOpenCallChat={() => {}}
      screenShareSupported={opts.screenShareSupported ?? true}
      previewNow={NOW}
      initialSettingsOpen={opts.settingsOpen ?? false}
      settingsPreview={SAMPLE_CALL_SETTINGS}
    />
  );
  switch (view) {
    case 'call-outgoing':
      return screen(makePreviewCall('calling'));
    case 'call-active':
      return screen(makePreviewCall('connected', { remoteSpeaking: true }));
    case 'call-muted':
      return screen(
        makePreviewCall('connected', { micMuted: true, remoteMicMuted: true }),
      );
    case 'call-reconnecting':
      return screen(makePreviewCall('reconnecting'));
    case 'call-ended':
      return screen(
        makePreviewCall('ended', {
          endInfo: { text: 'Нет доступа к микрофону', tone: 'danger' },
        }),
      );
    case 'call-settings':
      return screen(makePreviewCall('connected', { localSpeaking: true }), {
        settingsOpen: true,
      });
    case 'call-screenshare-remote':
      return screen(
        makePreviewCall('connected', {
          remoteSpeaking: true,
          remoteScreenStream: mockScreenStream,
        }),
      );
    case 'call-screenshare-remote-mobile':
      return screen(
        makePreviewCall('connected', {
          remoteSpeaking: true,
          remoteScreenStream: mockScreenStream,
        }),
        { screenShareSupported: false },
      );
    case 'call-screenshare-local':
      return screen(
        makePreviewCall('connected', {
          localSpeaking: true,
          isScreensharing: true,
          localScreenStream: mockScreenStream,
        }),
      );
    case 'call-incoming':
      return (
        <IncomingCall
          client={null}
          call={makePreviewCall('incoming')}
          onAccept={() => {}}
          onReject={() => {}}
        />
      );
    default:
      return null;
  }
}

function makeSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

const SAMPLE_PHOTO_URL = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 540" width="800" height="540">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="48%" stop-color="#312e81"/>
      <stop offset="78%" stop-color="#be185d"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>
    <radialGradient id="sun" cx="62%" cy="62%" r="24%">
      <stop offset="0%" stop-color="#fef08a"/>
      <stop offset="60%" stop-color="#fb923c" stop-opacity="0.8"/>
      <stop offset="100%" stop-color="#fb923c" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="800" height="540" fill="url(#sky)"/>
  <circle cx="496" cy="332" r="140" fill="url(#sun)"/>
  <circle cx="496" cy="332" r="44" fill="#fde68a"/>
  <path d="M0 370 L165 255 L325 352 L480 238 L660 342 L800 285 L800 540 L0 540 Z" fill="#1e1b4b"/>
  <path d="M0 415 L140 340 L290 405 L455 322 L630 398 L800 355 L800 540 L0 540 Z" fill="#0f172a"/>
  <path d="M0 468 Q200 442 400 468 T800 462 L800 540 L0 540 Z" fill="#090d16"/>
</svg>
`);

const SAMPLE_PHOTO_2 = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
  <defs>
    <linearGradient id="g2" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#064e3b"/>
      <stop offset="55%" stop-color="#0f766e"/>
      <stop offset="100%" stop-color="#38bdf8"/>
    </linearGradient>
  </defs>
  <rect width="600" height="600" fill="url(#g2)"/>
  <circle cx="430" cy="170" r="78" fill="#fef08a" opacity="0.85"/>
  <path d="M0 420 Q180 340 360 410 T600 385 L600 600 L0 600 Z" fill="#042f2e"/>
</svg>
`);

const SAMPLE_PHOTO_3 = makeSvgDataUrl(`
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 600 600" width="600" height="600">
  <defs>
    <linearGradient id="g3" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#3b0764"/>
      <stop offset="60%" stop-color="#7c3aed"/>
      <stop offset="100%" stop-color="#ec4899"/>
    </linearGradient>
  </defs>
  <rect width="600" height="600" fill="url(#g3)"/>
  <circle cx="190" cy="210" r="95" fill="#f5d0fe" opacity="0.35"/>
  <path d="M0 440 L180 310 L350 420 L500 290 L600 370 L600 600 L0 600 Z" fill="#1e1b4b"/>
</svg>
`);

const SAMPLE_WAVEFORM = [
  240, 420, 680, 520, 890, 960, 720, 440, 310, 620, 840, 980, 760, 540, 380,
  710, 920, 810, 490, 340, 660, 880, 740, 510, 390, 580, 420, 260,
];

const SAMPLE_CHAT_PREFS: ChatPrefs = {
  pinnedRoomIds: ['!dm-petr:chat.gaziva.ru'],
  mutedRoomIds: ['!group-family:chat.gaziva.ru'],
};

const SAMPLE_SAVED_ROOM: ChatListItem = {
  roomId: '!saved:chat.gaziva.ru',
  name: 'Избранное',
  avatarMxc: null,
  lastMessagePreview: '📎 Паспорт_скан.pdf',
  lastMessageTs: NOW - 45 * 60 * 1000,
  unreadCount: 0,
  isSaved: true,
  isDirect: false,
  partnerUserId: null,
  memberCount: 1,
  isOnline: false,
  isTyping: false,
  isEncrypted: true,
  lastMessageOwn: true,
  lastMessageStatus: null,
};

const SAMPLE_CHATS: ChatListItem[] = [
  {
    roomId: '!dm-petr:chat.gaziva.ru',
    name: 'Пётр',
    avatarMxc: null,
    lastMessagePreview: 'Договорились! Кофе уже заварил, жду к 20:00 ☕',
    lastMessageTs: NOW - 2 * 60 * 1000,
    unreadCount: 2,
    isSaved: false,
    isDirect: true,
    partnerUserId: '@petr:chat.gaziva.ru',
    memberCount: 2,
    isOnline: true,
    isTyping: false,
    isEncrypted: true,
    lastMessageOwn: true,
    lastMessageStatus: 'read',
  },
  {
    roomId: '!group-family:chat.gaziva.ru',
    name: 'Семья',
    avatarMxc: null,
    lastMessagePreview: '📷 Фото',
    lastMessageTs: NOW - 19 * 60 * 1000,
    unreadCount: 4,
    isSaved: false,
    isDirect: false,
    partnerUserId: null,
    memberCount: 4,
    isOnline: false,
    isTyping: false,
    isEncrypted: true,
    lastMessageOwn: false,
    lastMessageStatus: null,
  },
  {
    roomId: '!dm-anna:chat.gaziva.ru',
    name: 'Анна',
    avatarMxc: null,
    lastMessagePreview: 'Отправила билеты на поезд',
    lastMessageTs: NOW - 3 * 60 * 60 * 1000,
    unreadCount: 0,
    isSaved: false,
    isDirect: true,
    partnerUserId: '@anna:chat.gaziva.ru',
    memberCount: 2,
    isOnline: true,
    isTyping: false,
    isEncrypted: true,
    lastMessageOwn: true,
    lastMessageStatus: 'sent',
  },
  {
    roomId: '!group-dev:chat.gaziva.ru',
    name: 'Друзья · Алтай',
    avatarMxc: null,
    lastMessagePreview: 'Максим: Берём палатки и спальники',
    lastMessageTs: NOW - 26 * 60 * 60 * 1000,
    unreadCount: 0,
    isSaved: false,
    isDirect: false,
    partnerUserId: null,
    memberCount: 6,
    isOnline: false,
    isTyping: false,
    isEncrypted: true,
    lastMessageOwn: false,
    lastMessageStatus: null,
  },
];

const SAMPLE_INVITES: InviteListItem[] = [];

const SAMPLE_GROUP_MEMBERS: GroupMemberEntry[] = [
  { userId: '@ivan:chat.gaziva.ru', displayName: 'Иван', avatarMxc: null },
  { userId: '@petr:chat.gaziva.ru', displayName: 'Пётр', avatarMxc: null },
  { userId: '@anna:chat.gaziva.ru', displayName: 'Анна', avatarMxc: null },
  { userId: '@max:chat.gaziva.ru', displayName: 'Максим', avatarMxc: null },
];

const SAMPLE_MESSAGES_V3: TimelineMessage[] = [
  {
    id: 'v3-photo-1',
    senderId: '@petr:chat.gaziva.ru',
    senderName: 'Пётр',
    kind: 'image',
    body: 'Закат с балкона, фото зашифровано AES-CTR',
    timestamp: NOW - 16 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
    media: {
      previewUrl: SAMPLE_PHOTO_URL,
      mimeType: 'image/svg+xml',
      width: 800,
      height: 540,
      filename: 'sunset-view.jpg',
      size: 284_000,
    },
    reactions: [
      { key: '🔥', count: 2, reactedByMe: true, myReactionEventId: '$r1' },
      { key: '❤️', count: 1, reactedByMe: false, myReactionEventId: null },
    ],
  },
  {
    id: 'v3-photo-2',
    senderId: '@anna:chat.gaziva.ru',
    senderName: 'Анна',
    kind: 'image',
    body: 'Утро у озера',
    timestamp: NOW - 15 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
    media: {
      previewUrl: SAMPLE_PHOTO_2,
      mimeType: 'image/svg+xml',
      width: 600,
      height: 600,
      filename: 'lake-morning.jpg',
      size: 192_000,
    },
  },
  {
    id: 'v3-photo-3',
    senderId: '@anna:chat.gaziva.ru',
    senderName: 'Анна',
    kind: 'image',
    body: 'И вечер в горах',
    timestamp: NOW - 14 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
    media: {
      previewUrl: SAMPLE_PHOTO_3,
      mimeType: 'image/svg+xml',
      width: 600,
      height: 600,
      filename: 'mountains-dusk.jpg',
      size: 215_000,
    },
  },
  {
    id: 'v3-voice',
    senderId: '@petr:chat.gaziva.ru',
    senderName: 'Пётр',
    kind: 'voice',
    body: 'Голосовое сообщение',
    timestamp: NOW - 8 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
    media: {
      mimeType: 'audio/webm;codecs=opus',
      durationMs: 14_000,
      waveform: SAMPLE_WAVEFORM,
    },
    transcript: {
      text: 'Привет! Буду у тебя около восьми, захвати, пожалуйста, термос с кофе и зарядку.',
      language: 'ru',
    },
    reactions: [
      { key: '👍', count: 1, reactedByMe: true, myReactionEventId: '$r2' },
    ],
  },
  {
    id: 'v3-file',
    senderId: '@petr:chat.gaziva.ru',
    senderName: 'Пётр',
    kind: 'file',
    body: 'Маршрут_Алтай_2026.pdf',
    timestamp: NOW - 5 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
    media: {
      mimeType: 'application/pdf',
      filename: 'Маршрут_Алтай_2026.pdf',
      size: 1_420_000,
    },
  },
  {
    id: 'v3-reply-edited',
    senderId: '@ivan:chat.gaziva.ru',
    senderName: 'Иван',
    kind: 'text',
    body: 'Договорились! Кофе уже заварил, жду к 20:00 ☕',
    timestamp: NOW - 3 * 60 * 1000,
    isOwn: true,
    status: 'read',
    isUndecryptable: false,
    edited: true,
    replyTo: {
      eventId: 'v3-voice',
      senderId: '@petr:chat.gaziva.ru',
      senderName: 'Пётр',
      body: '🎤 Привет! Буду у тебя около восьми, захвати, пожалуйста, термос с кофе и зарядку.',
      kind: 'voice',
    },
    reactions: [
      { key: '❤️', count: 2, reactedByMe: true, myReactionEventId: '$r3' },
      { key: '🎉', count: 1, reactedByMe: false, myReactionEventId: null },
    ],
  },
];

const SAMPLE_INVITE_RECORDS: InviteRecord[] = [
  {
    code: 'gzv_7k9mP2xQ',
    maxUses: 5,
    usesCount: 1,
    expiresAt: new Date(NOW + 6 * 24 * 60 * 60 * 1000).toISOString(),
  },
  {
    code: 'gzv_3nVb8rLw',
    maxUses: 1,
    usesCount: 0,
    expiresAt: new Date(NOW + 3 * 24 * 60 * 60 * 1000).toISOString(),
  },
];

const SAMPLE_MEET_ROOMS: MeetRoomRecord[] = [
  {
    code: 'meet_9x4kP2m',
    url: 'https://chat.gaziva.ru/?meet=meet_9x4kP2m',
    title: 'Поболтать с друзьями',
    createdBy: '@ivan:chat.gaziva.ru',
    createdByName: 'Иван',
    createdAt: Math.floor((NOW - 10 * 60 * 1000) / 1000),
    expiresAt: 0,
    activeParticipants: 2,
    participantNames: ['Иван', 'Максим'],
    revoked: false,
  },
  {
    code: 'meet_3rTb8wQ',
    url: 'https://chat.gaziva.ru/?meet=meet_3rTb8wQ',
    title: 'Планирование поездки на Алтай',
    createdBy: '@ivan:chat.gaziva.ru',
    createdByName: 'Иван',
    createdAt: Math.floor((NOW - 2 * 60 * 60 * 1000) / 1000),
    expiresAt: Math.floor((NOW + 7 * 24 * 60 * 60 * 1000) / 1000),
    activeParticipants: 0,
    participantNames: [],
    revoked: false,
  },
];

const SAMPLE_MEET_PREVIEW: MeetRoomPreview = {
  valid: true,
  code: 'meet_9x4kP2m',
  title: 'Поболтать с друзьями',
  hostName: 'Иван',
  createdAt: Math.floor((NOW - 10 * 60 * 1000) / 1000),
  expiresAt: 0,
  maxParticipants: 8,
  participants: [
    {
      id: 'peer-ivan',
      name: 'Иван',
      isHost: true,
      joinedAt: Math.floor((NOW - 8 * 60 * 1000) / 1000),
      media: {
        recording: false,
        micMuted: false,
        cameraOn: false,
        screenOn: false,
        cameraStreamId: null,
        screenStreamId: null,
      },
    },
  ],
};

const SAMPLE_MEET_PEERS: MeetPeerView[] = [
  {
    id: 'peer-maxim',
    name: 'Максим',
    isHost: false,
    connectionState: 'connected',
    recording: false,
    micMuted: false,
    cameraOn: false,
    screenOn: false,
    speaking: true,
    audioStream: null,
    cameraStream: null,
    screenStream: null,
  },
];

const SAMPLE_MEET_MESSAGES: MeetChatMessage[] = [
  {
    id: 'm1',
    senderId: 'peer-maxim',
    senderName: 'Максим',
    text: 'Привет! Вот маршрут на выходные https://example.com/altai',
    ts: NOW - 3 * 60 * 1000,
  },
  {
    id: 'm2',
    senderId: 'self-ivan',
    senderName: 'Иван',
    text: 'Отлично, сейчас открою и гляну 👍',
    ts: NOW - 1 * 60 * 1000,
  },
];

const SAMPLE_SETTINGS: SettingsViewData = {
  userId: '@ivan:chat.gaziva.ru',
  deviceId: 'GZVA7K2P9Q',
  displayName: 'Иван',
  avatarMxc: null,
  canInstallPwa: true,
  push: {
    supported: true,
    iosNeedsStandalone: false,
    permission: 'granted',
    enabled: true,
    vapidConfigured: true,
  },
  security: {
    crossSigningReady: true,
    secretStorageReady: true,
    deviceVerified: true,
    activeBackupVersion: '1',
    backupInfo: null,
    crossSigningStatus: null,
  },
  devices: [
    {
      deviceId: 'GZVA7K2P9Q',
      displayName: 'Gaziva Desktop (Edge)',
      lastSeenIp: '10.0.0.1',
      lastSeenTs: NOW - 30_000,
      isCurrent: true,
      verified: true,
    },
    {
      deviceId: 'PIXEL9PRO',
      displayName: 'Gaziva Android',
      lastSeenIp: '10.0.0.2',
      lastSeenTs: NOW - 2 * 60 * 60 * 1000,
      isCurrent: false,
      verified: true,
    },
  ],
};

function ChatPanePreview({
  showBackButton,
  initialLightbox = false,
  initialChatInfoOpen = false,
  initialEmojiOpen = false,
  isGroupChat = false,
  callActiveInThisRoom = false,
}: {
  showBackButton: boolean;
  initialLightbox?: boolean;
  initialChatInfoOpen?: boolean;
  initialEmojiOpen?: boolean;
  isGroupChat?: boolean;
  callActiveInThisRoom?: boolean;
}) {
  const [lightboxImage, setLightboxImage] = useState<LightboxImageData | null>(
    initialLightbox
      ? {
          url: SAMPLE_PHOTO_URL,
          filename: 'sunset-view.jpg',
          caption: 'Закат с балкона, фото зашифровано AES-CTR',
        }
      : null,
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [chatInfoOpen, setChatInfoOpen] = useState(initialChatInfoOpen);
  const [muted, setMuted] = useState(false);

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden bg-canvas">
      <div className="flex-1 min-w-0 min-[1200px]:min-w-[480px] h-full flex flex-col overflow-hidden bg-canvas">
        <ChatHeader
          roomId="!dm-petr:chat.gaziva.ru"
          avatarId="@petr:chat.gaziva.ru"
          partnerName={isGroupChat ? 'Семья' : 'Пётр'}
          isGroup={isGroupChat}
          isOnline={!isGroupChat}
          isMuted={muted}
          statusText={isGroupChat ? '4 участника' : 'в сети'}
          isEncrypted
          showBackButton={showBackButton}
          onBack={() => {}}
          onOpenChatInfo={() => setChatInfoOpen((v) => !v)}
          onToggleMute={() => setMuted((m) => !m)}
          onRequestLeave={() => {}}
          chatInfoOpen={chatInfoOpen}
          onStartCall={isGroupChat ? undefined : () => {}}
          callActiveInThisRoom={callActiveInThisRoom}
          searchOpen={searchOpen}
          searchQuery={searchQuery}
          searchMatchIndex={0}
          searchMatchTotal={searchQuery ? 1 : 0}
          onToggleSearch={() => setSearchOpen((v) => !v)}
          onSearchQueryChange={setSearchQuery}
          onCloseSearch={() => {
            setSearchOpen(false);
            setSearchQuery('');
          }}
        />
        <MessageList
          roomId="!dm-petr:chat.gaziva.ru"
          messages={SAMPLE_MESSAGES_V3}
          isGroupChat={isGroupChat}
          hasMoreHistory={false}
          isLoadingHistory={false}
          isPartnerTyping={false}
          unreadCount={0}
          searchQuery={searchOpen ? searchQuery : ''}
          previewVoiceRateById={{ 'v3-voice': 1.5 }}
          onLoadOlder={async () => false}
          onRetryMessage={() => {}}
          onOpenRecovery={() => {}}
          onReply={() => {}}
          onEdit={() => {}}
          onDelete={() => {}}
          onToggleReaction={() => {}}
          onOpenLightbox={setLightboxImage}
        />
        <MessageInput
          roomId="preview-room-v3"
          initialEmojiOpen={initialEmojiOpen}
          onSend={() => {}}
          onSendImage={() => {}}
          onSendFile={() => {}}
          onSendVoice={() => {}}
          onTyping={() => {}}
          onStopTyping={() => {}}
        />
      </div>

      <ChatInfoDrawer
        open={chatInfoOpen}
        roomId="!dm-petr:chat.gaziva.ru"
        title={isGroupChat ? 'Семья' : 'Пётр'}
        avatarId="@petr:chat.gaziva.ru"
        isGroup={isGroupChat}
        partnerUserId={isGroupChat ? null : '@petr:chat.gaziva.ru'}
        isOnline={!isGroupChat}
        statusText={isGroupChat ? '4 участников' : 'в сети'}
        isMuted={muted}
        messages={SAMPLE_MESSAGES_V3}
        groupMembers={SAMPLE_GROUP_MEMBERS}
        onClose={() => setChatInfoOpen(false)}
        onOpenSearch={() => setSearchOpen(true)}
        onToggleMute={() => setMuted((v) => !v)}
        onOpenLightbox={setLightboxImage}
      />

      <Lightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}

export function PreviewHarness() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('preview') ?? 'workspace';
  const themeParam = params.get('theme');

  const [prefs, setPrefs] = useState<ChatPrefs>(SAMPLE_CHAT_PREFS);
  const [drawerOpen, setDrawerOpen] = useState(view === 'drawer');
  const [inviteOpen, setInviteOpen] = useState(view === 'invite-modal');
  const [meetModalOpen, setMeetModalOpen] = useState(view === 'meet-modal');
  const [meetChatOpen, setMeetChatOpen] = useState(view === 'meet-room-chat');
  const sidebar = useSidebarResize();
  const needsMockScreen =
    view === 'call-screenshare-remote' ||
    view === 'call-screenshare-remote-mobile' ||
    view === 'call-screenshare-local' ||
    view === 'call-minimized-screenshare' ||
    view === 'call-minimized-screenshare-local';
  const mockScreenStream = useMockScreenStream(needsMockScreen);

  useEffect(() => {
    const theme: ThemeId = isValidTheme(themeParam) ? themeParam : 'indigo';
    applyTheme(theme);
  }, [themeParam]);

  if (view === 'login') {
    return (
      <LoginPage
        onLogin={async () => {}}
        initialError={params.has('error') ? 'Неверный логин или пароль' : null}
      />
    );
  }

  if (view === 'invite-register') {
    return (
      <InviteRegisterPage
        inviteCode="gzv_7k9mP2xQ"
        onRegistered={async () => {}}
        onGoToLogin={() => {}}
        previewMode={{
          state: 'ready',
          preview: {
            code: 'gzv_7k9mP2xQ',
            valid: true,
            inviterName: 'Пётр',
            serverName: 'chat.gaziva.ru',
          },
        }}
      />
    );
  }

  if (view === 'setup-new') {
    return (
      <SetupPage
        mode="first-device"
        hasInMemoryPassword
        initialGeneratedKey={{
          privateKey: new Uint8Array(32),
          encodedPrivateKey:
            'EsTc 5n2B 9xKp 7mQr 4vWz 8jYh 3cDf 6gLn 2bXk 9pRs 5tUv Wx7Z',
        }}
        onCompleteFirstDevice={async () => {}}
      />
    );
  }

  if (view === 'setup-restore') {
    return (
      <SetupPage
        mode="new-device"
        hasInMemoryPassword
        onRestoreNewDevice={async () => ({ imported: 42, total: 42 })}
        onSkipNewDevice={() => {}}
      />
    );
  }

  if (view === 'settings') {
    return (
      <SettingsPage
        client={null}
        onBack={() => {}}
        onLogout={async () => {}}
        canInstallPwa
        onInstallPwa={() => {}}
        onOpenInviteModal={() => setInviteOpen(true)}
        previewData={SAMPLE_SETTINGS}
      />
    );
  }

  if (view === 'recovery-dialog') {
    return (
      <SettingsPage
        client={null}
        onBack={() => {}}
        onLogout={async () => {}}
        previewData={SAMPLE_SETTINGS}
        initialRecoveryOpen
      />
    );
  }

  if (view === 'other-tab') {
    return <OtherTabPage onRetry={() => {}} />;
  }

  if (view === 'meet-lobby') {
    return (
      <MeetLobby
        code="meet_9x4kP2m"
        preview={SAMPLE_MEET_PREVIEW}
        loading={false}
        defaultName="Максим"
        previewMode
        onJoin={() => {}}
      />
    );
  }

  if (view === 'meet-room' || view === 'meet-room-chat') {
    return (
      <MeetRoomScreen
        code="meet_9x4kP2m"
        phase="connected"
        roomTitle="Поболтать с друзьями"
        hostName="Иван"
        selfId="self-ivan"
        selfName="Иван"
        isHost
        connectedAt={NOW - 125_000}
        micMuted={false}
        micAvailable
        micWarning={null}
        cameraOn={false}
        screenOn={false}
        localSpeaking={false}
        localAudioStream={null}
        localCameraStream={null}
        localScreenStream={null}
        peers={SAMPLE_MEET_PEERS}
        messages={SAMPLE_MEET_MESSAGES}
        unreadChatCount={meetChatOpen ? 0 : 1}
        chatOpen={meetChatOpen}
        endReason={null}
        error={null}
        previewNow={NOW}
        screenShareSupported
        onToggleMic={() => {}}
        onToggleCamera={() => {}}
        onToggleScreenshare={() => {}}
        onSetChatOpen={setMeetChatOpen}
        onSendChat={() => {}}
        onLeave={() => {}}
        onEndRoomForAll={() => {}}
        onMinimize={() => {}}
      />
    );
  }

  if (view === 'chat-list') {
    return (
      <AppShell variant="workspace">
        <ChatList
          savedRoom={SAMPLE_SAVED_ROOM}
          chats={SAMPLE_CHATS}
          invites={SAMPLE_INVITES}
          activeRoomId={null}
          chatPrefs={prefs}
          canInstallPwa={false}
          onSelectRoom={() => {}}
          onAcceptInvite={() => {}}
          onDeclineInvite={() => {}}
          onOpenNewChat={() => {}}
          onOpenDrawer={() => setDrawerOpen(true)}
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
          onRequestLeave={() => {}}
          onTogglePin={(id) =>
            setPrefs((p) => ({
              ...p,
              pinnedRoomIds: p.pinnedRoomIds.includes(id)
                ? p.pinnedRoomIds.filter((x) => x !== id)
                : [...p.pinnedRoomIds, id],
            }))
          }
          onToggleMute={(id) =>
            setPrefs((p) => ({
              ...p,
              mutedRoomIds: p.mutedRoomIds.includes(id)
                ? p.mutedRoomIds.filter((x) => x !== id)
                : [...p.mutedRoomIds, id],
            }))
          }
        />
      </AppShell>
    );
  }

  if (view === 'chat' || view === 'chat-info-mobile' || view === 'call-minimized-mobile') {
    const miniBar =
      view === 'call-minimized-mobile' ? (
        <CallMiniBar
          call={makePreviewCall('connected', { remoteSpeaking: true })}
          onExpand={() => {}}
          onToggleMic={() => {}}
          onHangup={() => {}}
          previewNow={NOW}
        />
      ) : undefined;
    return (
      <AppShell variant="chat" topBanner={miniBar}>
        <ChatPanePreview
          showBackButton
          initialChatInfoOpen={view === 'chat-info-mobile'}
          callActiveInThisRoom={view === 'call-minimized-mobile'}
        />
      </AppShell>
    );
  }

  if (view === 'lightbox') {
    return (
      <AppShell variant="chat">
        <ChatPanePreview showBackButton initialLightbox />
      </AppShell>
    );
  }

  // Default & v3 desktop overlays: workspace / chat-info / drawer / invite-modal / emoji-picker / call-minimized*
  const isMinimizedPreview =
    view === 'call-minimized' ||
    view === 'call-minimized-screenshare' ||
    view === 'call-minimized-screenshare-local';
  const desktopMiniBar = isMinimizedPreview ? (
    <CallMiniBar
      call={makePreviewCall('connected', {
        remoteSpeaking: true,
        remoteScreenStream:
          view === 'call-minimized-screenshare' ? mockScreenStream : null,
        isScreensharing: view === 'call-minimized-screenshare-local',
        localScreenStream:
          view === 'call-minimized-screenshare-local' ? mockScreenStream : null,
      })}
      onExpand={() => {}}
      onToggleMic={() => {}}
      onStopScreenshare={() => {}}
      onHangup={() => {}}
      previewNow={NOW}
    />
  ) : undefined;

  return (
    <AppShell variant="workspace" topBanner={desktopMiniBar}>
      <div
        data-testid="sidebar-pane"
        style={{ width: `${sidebar.width}px` }}
        className="relative hidden md:flex shrink-0 h-full"
      >
        <ChatList
          savedRoom={SAMPLE_SAVED_ROOM}
          chats={SAMPLE_CHATS}
          invites={SAMPLE_INVITES}
          activeRoomId="!dm-petr:chat.gaziva.ru"
          chatPrefs={prefs}
          canInstallPwa={false}
          compact={sidebar.isCompact}
          onSelectRoom={() => {}}
          onAcceptInvite={() => {}}
          onDeclineInvite={() => {}}
          onOpenNewChat={() => {}}
          onOpenDrawer={() => setDrawerOpen(true)}
          onMarkRead={() => {}}
          onMarkUnread={() => {}}
          onRequestLeave={() => {}}
          onTogglePin={(id) =>
            setPrefs((p) => ({
              ...p,
              pinnedRoomIds: p.pinnedRoomIds.includes(id)
                ? p.pinnedRoomIds.filter((x) => x !== id)
                : [...p.pinnedRoomIds, id],
            }))
          }
          onToggleMute={(id) =>
            setPrefs((p) => ({
              ...p,
              mutedRoomIds: p.mutedRoomIds.includes(id)
                ? p.mutedRoomIds.filter((x) => x !== id)
                : [...p.mutedRoomIds, id],
            }))
          }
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

      {/* Mobile chat list behind mobile drawer */}
      <div className="flex md:hidden w-full h-full">
        <ChatList
          savedRoom={SAMPLE_SAVED_ROOM}
          chats={SAMPLE_CHATS}
          invites={SAMPLE_INVITES}
          activeRoomId={null}
          chatPrefs={prefs}
          canInstallPwa={false}
          onSelectRoom={() => {}}
          onAcceptInvite={() => {}}
          onDeclineInvite={() => {}}
          onOpenNewChat={() => {}}
          onOpenDrawer={() => setDrawerOpen(true)}
        />
      </div>

      <div className="hidden md:flex flex-1 min-w-0 h-full overflow-hidden">
        <ChatPanePreview
          showBackButton={false}
          initialChatInfoOpen={view === 'chat-info'}
          initialEmojiOpen={view === 'emoji-picker'}
          callActiveInThisRoom={isMinimizedPreview}
        />
      </div>

      <NavigationDrawer
        open={drawerOpen}
        myUserId="@ivan:chat.gaziva.ru"
        myDisplayName="Иван"
        onClose={() => setDrawerOpen(false)}
        onOpenSaved={() => {}}
        onOpenNewGroup={() => {}}
        onOpenInviteFriend={() => setInviteOpen(true)}
        onOpenSettings={() => {}}
      />

      <InviteModal
        open={inviteOpen}
        client={null}
        onClose={() => setInviteOpen(false)}
        previewInvites={SAMPLE_INVITE_RECORDS}
        previewCreatedCode="gzv_7k9mP2xQ"
      />
      <MeetModal
        open={meetModalOpen}
        accessToken={null}
        onClose={() => setMeetModalOpen(false)}
        previewRooms={SAMPLE_MEET_ROOMS}
        previewCreatedCode="meet_9x4kP2m"
      />
      {renderCallOverlay(view, mockScreenStream)}
    </AppShell>
  );
}
