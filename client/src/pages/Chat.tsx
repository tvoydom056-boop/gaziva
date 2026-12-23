import { useCallback, useState } from 'react';
import type { MatrixClient, Room } from 'matrix-js-sdk';
import { AppShell } from '../components/AppShell';
import { ChatHeader } from '../components/ChatHeader';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { IdentityWarning } from '../components/IdentityWarning';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { PwaUpdateBanner } from '../components/PwaUpdateBanner';
import { RecoveryKeyDialog } from '../components/RecoveryKeyDialog';
import { useConnection } from '../hooks/useConnection';
import { usePartner } from '../hooks/usePartner';
import { useTimeline } from '../hooks/useTimeline';
import { useTyping } from '../hooks/useTyping';
import { useVisualViewport } from '../hooks/useVisualViewport';
import { restoreWithRecoveryKey } from '../matrix/crypto';

interface ChatPageProps {
  client: MatrixClient;
  room: Room | null;
  partnerUserId: string | null;
  updateAvailable: boolean;
  onApplyUpdate: () => void;
  onDismissUpdate: () => void;
  onOpenSettings: () => void;
  onRetryFindRoom: () => Promise<void>;
}

export function ChatPage({
  client,
  room,
  partnerUserId,
  updateAvailable,
  onApplyUpdate,
  onDismissUpdate,
  onOpenSettings,
  onRetryFindRoom,
}: ChatPageProps) {
  const { isKeyboardOpen } = useVisualViewport();
  const connectionStatus = useConnection(client);
  const partner = usePartner(client, room, partnerUserId);
  const { isPartnerTyping, notifyTyping, stopTyping } = useTyping(
    client,
    room,
    partnerUserId,
  );
  const {
    messages,
    hasMoreHistory,
    isLoadingHistory,
    unreadCount,
    loadOlder,
    sendMessage,
    retryMessage,
    markAsRead,
  } = useTimeline(client, room, partnerUserId);

  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [checkingRoom, setCheckingRoom] = useState(false);

  const handleBottomStateChange = useCallback(
    (isAtBottom: boolean) => {
      markAsRead(isAtBottom);
    },
    [markAsRead],
  );

  const handleCheckRoom = async () => {
    setCheckingRoom(true);
    try {
      await onRetryFindRoom();
    } finally {
      setCheckingRoom(false);
    }
  };

  if (!room) {
    return (
      <AppShell variant="chat">
        <ChatHeader
          partnerName={partner.displayName}
          isOnline={false}
          statusText="ожидание комнаты"
          isEncrypted
          onOpenSettings={onOpenSettings}
        />
        {updateAvailable && (
          <PwaUpdateBanner onUpdate={onApplyUpdate} onDismiss={onDismissUpdate} />
        )}
        <ConnectionBanner status={connectionStatus} />
        <div className="flex-1 flex flex-col items-center justify-center px-6 text-center">
          <p className="text-[16px] leading-[22px] font-semibold text-text-primary">
            Комната чата пока не найдена
          </p>
          <p className="mt-1.5 text-[13px] leading-[18px] text-text-secondary max-w-[300px]">
            Убедитесь, что зашифрованная комната создана на сервере и оба участника
            приглашены.
          </p>
          <button
            type="button"
            disabled={checkingRoom}
            onClick={() => void handleCheckRoom()}
            className="mt-5 h-12 px-5 rounded-xl bg-accent-solid hover:bg-accent-hover text-text-primary text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
          >
            {checkingRoom ? 'Проверяем…' : 'Проверить снова'}
          </button>
        </div>
      </AppShell>
    );
  }

  return (
    <AppShell variant="chat">
      <ChatHeader
        partnerName={partner.displayName}
        isOnline={partner.isOnline}
        statusText={partner.statusText}
        isEncrypted
        onOpenSettings={onOpenSettings}
      />

      {updateAvailable && (
        <PwaUpdateBanner onUpdate={onApplyUpdate} onDismiss={onDismissUpdate} />
      )}
      <ConnectionBanner status={connectionStatus} />
      {partner.identity.needsApproval && (
        <IdentityWarning
          partnerName={partner.displayName}
          onApprove={partner.approveIdentity}
        />
      )}

      <MessageList
        messages={messages}
        hasMoreHistory={hasMoreHistory}
        isLoadingHistory={isLoadingHistory}
        isPartnerTyping={isPartnerTyping}
        unreadCount={unreadCount}
        onLoadOlder={loadOlder}
        onRetryMessage={(msg) => void retryMessage(msg)}
        onOpenRecovery={() => setRecoveryOpen(true)}
        onBottomStateChange={handleBottomStateChange}
      />

      {/* Input is blocked ONLY on IdentityWarning, NEVER on offline */}
      <MessageInput
        roomId={room.roomId}
        disabled={partner.identity.needsApproval}
        disabledReason="Подтвердите ключи выше"
        isKeyboardOpen={isKeyboardOpen}
        onSend={sendMessage}
        onTyping={notifyTyping}
        onStopTyping={stopTyping}
      />

      <RecoveryKeyDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        onRestore={(key) => restoreWithRecoveryKey(client, key)}
      />
    </AppShell>
  );
}
