import { useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { ChatHeader } from '../components/ChatHeader';
import { ChatList } from '../components/ChatList';
import { Lightbox, type LightboxImageData } from '../components/Lightbox';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { applyTheme, isValidTheme, type ThemeId } from '../lib/theme';
import type { TimelineMessage } from '../lib/timelineAggregator';
import type { ChatListItem, InviteListItem } from '../matrix/rooms';
import { LoginPage } from '../pages/Login';
import { OtherTabPage } from '../pages/OtherTab';
import { SettingsPage, type SettingsViewData } from '../pages/Settings';
import { SetupPage } from '../pages/Setup';

const NOW = Date.now();

// Local deterministic SVG photo preview (no network dependency)
const SAMPLE_PHOTO_SVG = encodeURIComponent(`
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
  <circle cx="145" cy="96" r="2.2" fill="#e2e8f0" opacity="0.85"/>
  <circle cx="240" cy="64" r="1.8" fill="#e2e8f0" opacity="0.7"/>
  <circle cx="670" cy="82" r="2.4" fill="#fef08a" opacity="0.8"/>
  <circle cx="580" cy="134" r="1.6" fill="#e2e8f0" opacity="0.65"/>
</svg>
`);
const SAMPLE_PHOTO_URL = `data:image/svg+xml;charset=utf-8,${SAMPLE_PHOTO_SVG}`;

const SAMPLE_WAVEFORM = [
  240, 420, 680, 520, 890, 960, 720, 440, 310, 620, 840, 980, 760, 540, 380,
  710, 920, 810, 490, 340, 660, 880, 740, 510, 390, 580, 420, 260,
];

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
};

const SAMPLE_CHATS: ChatListItem[] = [
  {
    roomId: '!dm-petr:chat.gaziva.ru',
    name: 'Пётр',
    avatarMxc: null,
    lastMessagePreview: '🎤 Заскочу к восьми, захвати кофе!',
    lastMessageTs: NOW - 2 * 60 * 1000,
    unreadCount: 2,
    isSaved: false,
    isDirect: true,
    partnerUserId: '@petr:chat.gaziva.ru',
    memberCount: 2,
    isOnline: true,
    isTyping: false,
    isEncrypted: true,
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
  },
  {
    roomId: '!dm-anna:chat.gaziva.ru',
    name: 'Анна',
    avatarMxc: null,
    lastMessagePreview: 'Печатает…',
    lastMessageTs: NOW - 3 * 60 * 60 * 1000,
    unreadCount: 0,
    isSaved: false,
    isDirect: true,
    partnerUserId: '@anna:chat.gaziva.ru',
    memberCount: 2,
    isOnline: true,
    isTyping: true,
    isEncrypted: true,
  },
];

const SAMPLE_INVITES: InviteListItem[] = [
  {
    roomId: '!invite-trip:chat.gaziva.ru',
    name: 'Поездка на Алтай',
    inviterId: '@max:chat.gaziva.ru',
    inviterName: 'Максим',
    isDirect: false,
    avatarMxc: null,
  },
];

const SAMPLE_MESSAGES_V2: TimelineMessage[] = [
  {
    id: 'v2-photo',
    senderId: '@petr:chat.gaziva.ru',
    senderName: 'Пётр',
    kind: 'image',
    body: 'Закат с балкона, фото зашифровано AES-CTR',
    timestamp: NOW - 14 * 60 * 1000,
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
    id: 'v2-voice',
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
    id: 'v2-reply-edited',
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
      eventId: 'v2-voice',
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
}: {
  showBackButton: boolean;
  initialLightbox?: boolean;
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

  return (
    <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden bg-canvas">
      <ChatHeader
        roomId="!dm-petr:chat.gaziva.ru"
        avatarId="@petr:chat.gaziva.ru"
        partnerName="Пётр"
        isOnline
        statusText="в сети"
        isEncrypted
        showBackButton={showBackButton}
        onBack={() => {}}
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
        messages={SAMPLE_MESSAGES_V2}
        hasMoreHistory={false}
        isLoadingHistory={false}
        isPartnerTyping={false}
        unreadCount={0}
        searchQuery={searchOpen ? searchQuery : ''}
        previewVoiceRateById={{ 'v2-voice': 1.5 }}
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
        roomId="preview-room-v2"
        onSend={() => {}}
        onSendImage={() => {}}
        onSendFile={() => {}}
        onSendVoice={() => {}}
        onTyping={() => {}}
        onStopTyping={() => {}}
      />
      <Lightbox image={lightboxImage} onClose={() => setLightboxImage(null)} />
    </div>
  );
}

export function PreviewHarness() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('preview') ?? 'workspace';
  const themeParam = params.get('theme');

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

  if (view === 'chat-list') {
    return (
      <AppShell variant="workspace">
        <ChatList
          myUserId="@ivan:chat.gaziva.ru"
          myDisplayName="Иван"
          savedRoom={SAMPLE_SAVED_ROOM}
          chats={SAMPLE_CHATS}
          invites={SAMPLE_INVITES}
          activeRoomId={null}
          canInstallPwa
          onInstallPwa={() => {}}
          onSelectRoom={() => {}}
          onAcceptInvite={() => {}}
          onDeclineInvite={() => {}}
          onOpenNewChat={() => {}}
          onOpenSettings={() => {}}
        />
      </AppShell>
    );
  }

  if (view === 'chat') {
    return (
      <AppShell variant="chat">
        <ChatPanePreview showBackButton />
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

  // Default: 2-column desktop workspace
  return (
    <AppShell variant="workspace">
      <ChatList
        myUserId="@ivan:chat.gaziva.ru"
        myDisplayName="Иван"
        savedRoom={SAMPLE_SAVED_ROOM}
        chats={SAMPLE_CHATS}
        invites={SAMPLE_INVITES}
        activeRoomId="!dm-petr:chat.gaziva.ru"
        canInstallPwa
        onInstallPwa={() => {}}
        onSelectRoom={() => {}}
        onAcceptInvite={() => {}}
        onDeclineInvite={() => {}}
        onOpenNewChat={() => {}}
        onOpenSettings={() => {}}
      />
      <ChatPanePreview showBackButton={false} />
    </AppShell>
  );
}
