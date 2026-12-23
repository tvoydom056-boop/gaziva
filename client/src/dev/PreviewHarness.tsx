import { useState } from 'react';
import { AppShell } from '../components/AppShell';
import { ChatHeader } from '../components/ChatHeader';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { IdentityWarning } from '../components/IdentityWarning';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { PwaUpdateBanner } from '../components/PwaUpdateBanner';
import type { TimelineMessage } from '../hooks/useTimeline';
import { LoginPage } from '../pages/Login';
import { OtherTabPage } from '../pages/OtherTab';
import { SettingsPage, type SettingsViewData } from '../pages/Settings';
import { SetupPage } from '../pages/Setup';

const NOW = Date.now();
const DAY_MS = 24 * 60 * 60 * 1000;

const SAMPLE_MESSAGES: TimelineMessage[] = [
  {
    id: 'm3',
    senderId: '@petr:chat.gaziva.ru',
    body: '',
    timestamp: NOW - DAY_MS - 35 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: true,
  },
  {
    id: 'm4',
    senderId: '@petr:chat.gaziva.ru',
    body: 'Привет! Пуш на экран дошёл за секунду.',
    timestamp: NOW - DAY_MS - 8 * 60 * 1000,
    isOwn: false,
    status: null,
    isUndecryptable: false,
  },
  {
    id: 'm5',
    senderId: '@ivan:chat.gaziva.ru',
    body: 'Отлично, прочитано!',
    timestamp: NOW - 6 * 60 * 1000,
    isOwn: true,
    status: 'read',
    isUndecryptable: false,
  },
  {
    id: 'm6',
    senderId: '@ivan:chat.gaziva.ru',
    body: 'Принято сервером.',
    timestamp: NOW - 5 * 60 * 1000,
    isOwn: true,
    status: 'sent',
    isUndecryptable: false,
  },
  {
    id: 'm7',
    senderId: '@ivan:chat.gaziva.ru',
    body: 'Отправляется сейчас…',
    timestamp: NOW - 2 * 60 * 1000,
    isOwn: true,
    status: 'sending',
    isUndecryptable: false,
  },
  {
    id: 'm8',
    senderId: '@ivan:chat.gaziva.ru',
    body: 'Ошибка отправки — повторить ↻',
    timestamp: NOW - 60 * 1000,
    isOwn: true,
    status: 'failed',
    isUndecryptable: false,
  },
];

const SAMPLE_SETTINGS: SettingsViewData = {
  userId: '@ivan:chat.gaziva.ru',
  deviceId: 'GZVA7K2P9Q',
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
      deviceId: 'IPHONE15PRO',
      displayName: 'Gaziva iPhone',
      lastSeenIp: '10.0.0.2',
      lastSeenTs: NOW - 3 * 60 * 60 * 1000,
      isCurrent: false,
      verified: true,
    },
  ],
};

function ChatPreview() {
  const [identityBlocked, setIdentityBlocked] = useState(true);
  const [showUpdate, setShowUpdate] = useState(true);

  return (
    <AppShell variant="chat">
      <ChatHeader
        partnerName="Пётр"
        isOnline
        statusText="в сети"
        isEncrypted
        onOpenSettings={() => {}}
      />
      {showUpdate && (
        <PwaUpdateBanner
          onUpdate={() => setShowUpdate(false)}
          onDismiss={() => setShowUpdate(false)}
        />
      )}
      <ConnectionBanner status="reconnecting" />
      {identityBlocked && (
        <IdentityWarning
          partnerName="Пётр"
          onApprove={async () => setIdentityBlocked(false)}
        />
      )}
      <MessageList
        messages={SAMPLE_MESSAGES}
        hasMoreHistory={false}
        isLoadingHistory={false}
        isPartnerTyping
        unreadCount={2}
        forceShowScrollToBottom
        onLoadOlder={async () => false}
        onRetryMessage={() => {}}
        onOpenRecovery={() => {}}
      />
      <MessageInput
        roomId="preview-room"
        disabled={identityBlocked}
        disabledReason="Подтвердите ключи выше"
        onSend={() => {}}
        onTyping={() => {}}
        onStopTyping={() => {}}
      />
    </AppShell>
  );
}

export function PreviewHarness() {
  const params = new URLSearchParams(window.location.search);
  const view = params.get('preview') ?? 'chat';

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

  return <ChatPreview />;
}
