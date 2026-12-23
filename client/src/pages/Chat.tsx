import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { KnownMembership, type MatrixClient, type Room } from 'matrix-js-sdk';
import { ChatHeader, type GroupMemberEntry } from '../components/ChatHeader';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { IdentityWarning } from '../components/IdentityWarning';
import type { LightboxImageData } from '../components/Lightbox';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { PwaUpdateBanner } from '../components/PwaUpdateBanner';
import { RecoveryKeyDialog } from '../components/RecoveryKeyDialog';
import { useConnection } from '../hooks/useConnection';
import { usePartner } from '../hooks/usePartner';
import { useTimeline } from '../hooks/useTimeline';
import { useTyping } from '../hooks/useTyping';
import { useVisualViewport } from '../hooks/useVisualViewport';
import {
  findMatchingMessageIds,
  type TimelineMessage,
} from '../lib/timelineAggregator';
import { restoreWithRecoveryKey } from '../matrix/crypto';
import type { ChatListItem } from '../matrix/rooms';

const LazyLightbox = lazy(() => import('../components/Lightbox'));
const LazyChatInfoDrawer = lazy(() => import('../components/ChatInfoDrawer'));

interface ChatPageProps {
  client: MatrixClient;
  room: Room;
  chatMeta?: ChatListItem | null;
  partnerUserId: string | null;
  isMuted?: boolean;
  updateAvailable: boolean;
  onApplyUpdate: () => void;
  onDismissUpdate: () => void;
  onToggleMute?: () => void;
  onMemberInvited?: () => void;
  onBack?: () => void;
  onOpenSettings?: () => void;
  onStartCall?: (roomId: string, partnerUserId: string) => void;
  onExpandCall?: () => void;
  activeCallRoomId?: string | null;
  callBusy?: boolean;
}

export function ChatPage({
  client,
  room,
  chatMeta,
  partnerUserId,
  isMuted = false,
  updateAvailable,
  onApplyUpdate,
  onDismissUpdate,
  onToggleMute,
  onMemberInvited,
  onBack,
  onOpenSettings,
  onStartCall,
  onExpandCall,
  activeCallRoomId = null,
  callBusy = false,
}: ChatPageProps) {
  const { isKeyboardOpen } = useVisualViewport();
  const connectionStatus = useConnection(client);
  const isSaved = Boolean(chatMeta?.isSaved);
  const isGroup = Boolean(chatMeta && !chatMeta.isDirect && !chatMeta.isSaved);

  const partner = usePartner(
    client,
    room,
    !isSaved && !isGroup ? partnerUserId : null,
  );
  const { isPartnerTyping, notifyTyping, stopTyping } = useTyping(
    client,
    room,
    !isSaved && !isGroup ? partnerUserId : null,
  );

  const {
    messages,
    hasMoreHistory,
    isLoadingHistory,
    unreadCount,
    transcribeStates,
    transcribeErrors,
    loadOlder,
    sendMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    sendImage,
    sendFile,
    sendVoice,
    transcribeVoiceMessage,
    retryMessage,
    markAsRead,
  } = useTimeline(client, room, partnerUserId, {
    isSavedRoom: isSaved,
    isMuted,
  });

  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [replyTo, setReplyTo] = useState<TimelineMessage | null>(null);
  const [editingMessage, setEditingMessage] = useState<TimelineMessage | null>(
    null,
  );
  const [lightboxImage, setLightboxImage] = useState<LightboxImageData | null>(
    null,
  );
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [chatInfoOpen, setChatInfoOpen] = useState(false);

  // In-chat search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);

  // Cleanly reset UI state on room switch
  useEffect(() => {
    setReplyTo(null);
    setEditingMessage(null);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchIndex(0);
    setDroppedFile(null);
    setLightboxImage(null);
    if (typeof window !== 'undefined' && window.innerWidth < 1200) {
      setChatInfoOpen(false);
    }
  }, [room.roomId]);

  const searchMatches = useMemo(
    () => findMatchingMessageIds(messages, searchQuery),
    [messages, searchQuery],
  );

  useEffect(() => {
    setSearchIndex(searchMatches.length > 0 ? searchMatches.length - 1 : 0);
  }, [searchQuery, searchMatches.length]);

  const activeSearchMessageId =
    searchOpen && searchMatches.length > 0
      ? (searchMatches[searchIndex] ?? null)
      : null;

  const groupMembers = useMemo((): GroupMemberEntry[] => {
    if (!isGroup) return [];
    return room
      .getMembers()
      .filter(
        (m) =>
          m.membership === KnownMembership.Join ||
          m.membership === KnownMembership.Invite,
      )
      .map((m) => ({
        userId: m.userId,
        displayName:
          m.rawDisplayName && m.rawDisplayName !== m.userId
            ? m.rawDisplayName
            : m.userId.replace(/^@/, '').split(':')[0] || m.userId,
        avatarMxc:
          typeof m.getMxcAvatarUrl === 'function' ? m.getMxcAvatarUrl() : null,
      }));
  }, [isGroup, room]);

  const senderAvatarsById = useMemo(() => {
    if (!isGroup) return {};
    const map: Record<string, string | null> = {};
    for (const m of groupMembers) {
      map[m.userId] = m.avatarMxc ?? null;
    }
    return map;
  }, [isGroup, groupMembers]);

  const handleBottomStateChange = useCallback(
    (isAtBottom: boolean) => {
      markAsRead(isAtBottom);
    },
    [markAsRead],
  );

  const handleRequestEditLastOwn = useCallback(() => {
    for (let i = messages.length - 1; i >= 0; i -= 1) {
      const m = messages[i];
      if (m && m.isOwn && m.kind === 'text' && !m.isDeleted) {
        setReplyTo(null);
        setEditingMessage(m);
        return;
      }
    }
  }, [messages]);

  const handleReplyMessage = useCallback((msg: TimelineMessage) => {
    setEditingMessage(null);
    setReplyTo(msg);
  }, []);

  const handleEditMessage = useCallback((msg: TimelineMessage) => {
    setReplyTo(null);
    setEditingMessage(msg);
  }, []);

  const handleDeleteMessage = useCallback(
    (msg: TimelineMessage) => {
      void deleteMessage(msg.id);
    },
    [deleteMessage],
  );

  const handleToggleReaction = useCallback(
    (eventId: string, emoji: string) => {
      void toggleReaction(eventId, emoji);
    },
    [toggleReaction],
  );

  const handleRetryMessage = useCallback(
    (msg: TimelineMessage) => {
      void retryMessage(msg);
    },
    [retryMessage],
  );

  const handleRequestTranscribe = useCallback(
    (msg: TimelineMessage) => {
      void transcribeVoiceMessage(msg);
    },
    [transcribeVoiceMessage],
  );

  const handleOpenRecovery = useCallback(() => {
    setRecoveryOpen(true);
  }, []);

  const headerTitle = isSaved
    ? 'Избранное'
    : isGroup
      ? chatMeta?.name || room.name || 'Группа'
      : partner.displayName;

  const headerStatus = isSaved
    ? 'личные заметки · E2EE'
    : isGroup
      ? `${Math.max(1, groupMembers.length)} участн.`
      : partner.statusText;

  const needsIdentityApproval =
    !isSaved && !isGroup && partner.identity.needsApproval;

  return (
    <div className="flex-1 min-w-0 h-full flex overflow-hidden bg-canvas">
      {/* Main chat column */}
      <div className="flex-1 min-w-0 min-[1200px]:min-w-[480px] h-full flex flex-col overflow-hidden bg-canvas">
        <ChatHeader
          client={client}
          roomId={room.roomId}
          avatarId={chatMeta?.partnerUserId || room.roomId}
          partnerName={headerTitle}
          partnerAvatarMxc={chatMeta?.avatarMxc}
          isSaved={isSaved}
          isGroup={isGroup}
          groupMembers={groupMembers}
          isOnline={!isSaved && !isGroup && partner.isOnline}
          statusText={headerStatus}
          isEncrypted={chatMeta?.isEncrypted ?? true}
          showBackButton={Boolean(onBack)}
          onBack={onBack}
          onOpenSettings={onOpenSettings}
          onOpenChatInfo={() => setChatInfoOpen((v) => !v)}
          chatInfoOpen={chatInfoOpen}
          onStartCall={
            !isSaved && !isGroup && partnerUserId
              ? activeCallRoomId === room.roomId && onExpandCall
                ? onExpandCall
                : onStartCall
                  ? () => onStartCall(room.roomId, partnerUserId)
                  : undefined
              : undefined
          }
          callActiveInThisRoom={activeCallRoomId === room.roomId}
          callBusy={callBusy || needsIdentityApproval}
          callDisabledReason={
            needsIdentityApproval ? 'Подтвердите ключи выше' : 'Идёт другой звонок'
          }
          searchOpen={searchOpen}
          searchQuery={searchQuery}
          searchMatchIndex={searchIndex}
          searchMatchTotal={searchMatches.length}
          onToggleSearch={() => {
            setSearchOpen((prev) => {
              if (prev) setSearchQuery('');
              return !prev;
            });
          }}
          onSearchQueryChange={setSearchQuery}
          onSearchPrev={() => {
            if (searchMatches.length === 0) return;
            setSearchIndex(
              (idx) => (idx - 1 + searchMatches.length) % searchMatches.length,
            );
          }}
          onSearchNext={() => {
            if (searchMatches.length === 0) return;
            setSearchIndex((idx) => (idx + 1) % searchMatches.length);
          }}
          onCloseSearch={() => {
            setSearchOpen(false);
            setSearchQuery('');
          }}
        />

        {updateAvailable && (
          <PwaUpdateBanner
            onUpdate={onApplyUpdate}
            onDismiss={onDismissUpdate}
          />
        )}
        <ConnectionBanner status={connectionStatus} />
        {needsIdentityApproval && (
          <IdentityWarning
            partnerName={partner.displayName}
            onApprove={partner.approveIdentity}
          />
        )}

        <MessageList
          client={client}
          roomId={room.roomId}
          messages={messages}
          isGroupChat={isGroup}
          senderAvatarsById={senderAvatarsById}
          hasMoreHistory={hasMoreHistory}
          isLoadingHistory={isLoadingHistory}
          isPartnerTyping={!isSaved && isPartnerTyping}
          unreadCount={unreadCount}
          searchQuery={searchOpen ? searchQuery : ''}
          activeSearchMessageId={activeSearchMessageId}
          transcribeStates={transcribeStates}
          transcribeErrors={transcribeErrors}
          onLoadOlder={loadOlder}
          onRetryMessage={handleRetryMessage}
          onOpenRecovery={handleOpenRecovery}
          onReply={handleReplyMessage}
          onEdit={handleEditMessage}
          onDelete={handleDeleteMessage}
          onToggleReaction={handleToggleReaction}
          onOpenLightbox={setLightboxImage}
          onRequestTranscribe={handleRequestTranscribe}
          onDropFile={setDroppedFile}
          onBottomStateChange={handleBottomStateChange}
        />

        {/* Input is blocked ONLY on IdentityWarning, NEVER on offline */}
        <MessageInput
          roomId={room.roomId}
          disabled={needsIdentityApproval}
          disabledReason="Подтвердите ключи выше"
          isKeyboardOpen={isKeyboardOpen}
          replyTo={replyTo}
          editingMessage={editingMessage}
          externalDroppedFile={droppedFile}
          onConsumeDroppedFile={() => setDroppedFile(null)}
          onCancelReplyOrEdit={() => {
            setReplyTo(null);
            setEditingMessage(null);
          }}
          onRequestEditLastOwn={handleRequestEditLastOwn}
          onSend={sendMessage}
          onEditSubmit={editMessage}
          onSendImage={sendImage}
          onSendFile={sendFile}
          onSendVoice={sendVoice}
          onTyping={notifyTyping}
          onStopTyping={stopTyping}
        />
      </div>

      {/* 3rd column (>=1200px) / overlay (<1200px): lazy-loaded ChatInfoDrawer */}
      <Suspense fallback={null}>
        {chatInfoOpen && (
          <LazyChatInfoDrawer
            open={chatInfoOpen}
            client={client}
            roomId={room.roomId}
            title={headerTitle}
            avatarId={chatMeta?.partnerUserId || room.roomId}
            avatarMxc={chatMeta?.avatarMxc}
            isSaved={isSaved}
            isGroup={isGroup}
            partnerUserId={partnerUserId}
            isOnline={!isSaved && !isGroup && partner.isOnline}
            statusText={headerStatus}
            isMuted={isMuted}
            messages={messages}
            groupMembers={groupMembers}
            onClose={() => setChatInfoOpen(false)}
            onOpenSearch={() => setSearchOpen(true)}
            onToggleMute={() => onToggleMute?.()}
            onOpenLightbox={setLightboxImage}
            onMemberInvited={onMemberInvited}
          />
        )}
      </Suspense>

      <RecoveryKeyDialog
        open={recoveryOpen}
        onClose={() => setRecoveryOpen(false)}
        onRestore={(key) => restoreWithRecoveryKey(client, key)}
      />

      <Suspense fallback={null}>
        {lightboxImage && (
          <LazyLightbox
            image={lightboxImage}
            onClose={() => setLightboxImage(null)}
          />
        )}
      </Suspense>
    </div>
  );
}
