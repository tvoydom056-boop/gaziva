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
import { ChatCallBanner } from '../components/call/ChatCallBanner';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { ConnectionBanner } from '../components/ConnectionBanner';
import { ForwardModal } from '../components/ForwardModal';
import { CloseIcon } from '../components/icons';
import { IdentityWarning } from '../components/IdentityWarning';
import type { LightboxImageData } from '../components/Lightbox';
import { MessageInput } from '../components/MessageInput';
import { MessageList } from '../components/MessageList';
import { PwaUpdateBanner } from '../components/PwaUpdateBanner';
import { RecoveryKeyDialog } from '../components/RecoveryKeyDialog';
import type { ActiveCallView } from '../hooks/useCall';
import { useConnection } from '../hooks/useConnection';
import { usePartner } from '../hooks/usePartner';
import { useTimeline } from '../hooks/useTimeline';
import { useTyping } from '../hooks/useTyping';
import { useVisualViewport } from '../hooks/useVisualViewport';
import { formatTypingLabel, pluralRu } from '../lib/plural';
import {
  findMatchingMessageIds,
  type TimelineMessage,
} from '../lib/timelineAggregator';
import { restoreWithRecoveryKey } from '../matrix/crypto';
import { forwardMessagesToRoom } from '../matrix/forward';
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
  onSetRoomMute?: (muteUntil: number | null) => void;
  onRequestLeave?: () => void;
  onMemberInvited?: () => void;
  onBack?: () => void;
  onStartCall?: (roomId: string, partnerUserId: string) => void;
  onExpandCall?: () => void;
  onAcceptCall?: () => void;
  onRejectCall?: () => void;
  activeCall?: ActiveCallView | null;
  activeCallRoomId?: string | null;
  callBusy?: boolean;
  allChats?: readonly ChatListItem[];
  savedRoom?: ChatListItem | null;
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
  onSetRoomMute,
  onRequestLeave,
  onMemberInvited,
  onBack,
  onStartCall,
  onExpandCall,
  onAcceptCall,
  onRejectCall,
  activeCall = null,
  activeCallRoomId = null,
  callBusy = false,
  allChats = [],
  savedRoom = null,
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
  const { isPartnerTyping, typingUserIds, notifyTyping, stopTyping } = useTyping(
    client,
    room,
    !isSaved && !isGroup ? partnerUserId : null,
    !isSaved,
  );

  const {
    messages,
    pinnedEventIds,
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
    togglePinMessage,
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
  const [replyQuoteText, setReplyQuoteText] = useState<string | null>(null);
  const [editingMessage, setEditingMessage] = useState<TimelineMessage | null>(
    null,
  );
  const [lightboxImage, setLightboxImage] = useState<LightboxImageData | null>(
    null,
  );
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [chatInfoOpen, setChatInfoOpen] = useState(false);

  // Telegram features: multi-select, forwarding, pinned jump
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [forwardTargets, setForwardTargets] = useState<TimelineMessage[] | null>(
    null,
  );
  const [pendingDeleteIds, setPendingDeleteIds] = useState<string[] | null>(null);
  const [pinnedIndex, setPinnedIndex] = useState(0);
  const [jumpMessageId, setJumpMessageId] = useState<string | null>(null);

  const selectionMode = selectedIds.size > 0;

  // In-chat search state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchIndex, setSearchIndex] = useState(0);

  // Cleanly reset UI state on room switch
  useEffect(() => {
    setReplyTo(null);
    setReplyQuoteText(null);
    setEditingMessage(null);
    setSearchOpen(false);
    setSearchQuery('');
    setSearchIndex(0);
    setDroppedFile(null);
    setLightboxImage(null);
    setSelectedIds(new Set());
    setForwardTargets(null);
    setPendingDeleteIds(null);
    setPinnedIndex(0);
    setJumpMessageId(null);
    if (typeof window !== 'undefined' && window.innerWidth < 1200) {
      setChatInfoOpen(false);
    }
  }, [room.roomId]);

  // Ctrl/Cmd+F opens in-chat search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Anchor for "Непрочитанные сообщения" separator captured when entering the room
  const firstUnreadAnchor = useMemo(() => {
    const myId = client.getUserId();
    if (!myId || isSaved || typeof room.getEventReadUpTo !== 'function') return null;
    try {
      return room.getEventReadUpTo(myId) ?? null;
    } catch {
      return null;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.roomId]);

  const firstUnreadId = useMemo(() => {
    if (!firstUnreadAnchor || messages.length === 0) return null;
    const anchorIdx = messages.findIndex((m) => m.id === firstUnreadAnchor);
    if (anchorIdx === -1) return null;
    for (let i = anchorIdx + 1; i < messages.length; i += 1) {
      const m = messages[i];
      if (m && !m.isOwn && !m.isDeleted) return m.id;
    }
    return null;
  }, [firstUnreadAnchor, messages]);

  const pinnedMessages = useMemo(() => {
    if (pinnedEventIds.length === 0) return [];
    const byId = new Map(messages.map((m) => [m.id, m]));
    return pinnedEventIds
      .map((id) => byId.get(id))
      .filter((m): m is TimelineMessage => Boolean(m && !m.isDeleted));
  }, [pinnedEventIds, messages]);

  const currentPinned =
    pinnedMessages.length > 0
      ? pinnedMessages[pinnedIndex % pinnedMessages.length]
      : null;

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
    setReplyQuoteText(null);
    setReplyTo(msg);
  }, []);

  const handleReplyWithQuote = useCallback(
    (msg: TimelineMessage, quote: string) => {
      setEditingMessage(null);
      setReplyTo(msg);
      setReplyQuoteText(quote);
    },
    [],
  );

  const handleStartSelect = useCallback((msg: TimelineMessage) => {
    setSelectedIds(new Set([msg.id]));
  }, []);

  const handleToggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const handleForwardSingle = useCallback((msg: TimelineMessage) => {
    setForwardTargets([msg]);
  }, []);

  const handleTogglePin = useCallback(
    (eventId: string) => {
      void togglePinMessage(eventId);
    },
    [togglePinMessage],
  );

  const handleBulkCopy = useCallback(() => {
    const selected = messages.filter((m) => selectedIds.has(m.id));
    const text = selected
      .map((m) => (m.kind === 'voice' ? m.transcript?.text || '' : m.body))
      .filter(Boolean)
      .join('\n');
    if (text && navigator.clipboard) {
      void navigator.clipboard.writeText(text).catch(() => {});
    }
    setSelectedIds(new Set());
  }, [messages, selectedIds]);

  const handleBulkDelete = useCallback(() => {
    const ownIds = messages
      .filter((m) => selectedIds.has(m.id) && m.isOwn && !m.isDeleted)
      .map((m) => m.id);
    if (ownIds.length > 0) {
      setPendingDeleteIds(ownIds);
    }
  }, [messages, selectedIds]);

  const handleBulkForward = useCallback(() => {
    const selected = messages.filter((m) => selectedIds.has(m.id));
    if (selected.length > 0) {
      setForwardTargets(selected);
    }
  }, [messages, selectedIds]);

  const handleEditMessage = useCallback((msg: TimelineMessage) => {
    setReplyTo(null);
    setEditingMessage(msg);
  }, []);

  const handleDeleteMessage = useCallback((msg: TimelineMessage) => {
    setPendingDeleteIds([msg.id]);
  }, []);

  const handleConfirmDelete = useCallback(async () => {
    if (!pendingDeleteIds || pendingDeleteIds.length === 0) return;
    const ids = pendingDeleteIds;
    setPendingDeleteIds(null);
    setSelectedIds(new Set());
    for (const id of ids) {
      await deleteMessage(id).catch(() => {});
    }
  }, [pendingDeleteIds, deleteMessage]);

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

  const typingNames = useMemo(() => {
    if (typingUserIds.length === 0) return [];
    const byId = new Map(groupMembers.map((m) => [m.userId, m.displayName]));
    return typingUserIds.map((id) => {
      const full = byId.get(id) ?? id.replace(/^@/, '').split(':')[0] ?? id;
      const spaceIdx = full.indexOf(' ');
      return spaceIdx > 0 ? full.slice(0, spaceIdx) : full;
    });
  }, [typingUserIds, groupMembers]);

  const isSomeoneTyping = !isSaved && isPartnerTyping;
  const headerStatus = isSaved
    ? 'личные заметки · E2EE'
    : isSomeoneTyping
      ? formatTypingLabel(typingNames, !isGroup)
      : isGroup
        ? (() => {
            const count = Math.max(1, groupMembers.length);
            return `${count} ${pluralRu(count, ['участник', 'участника', 'участников'])}`;
          })()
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
          isOnline={!isSaved && !isGroup && partner.isOnline}
          isTyping={isSomeoneTyping}
          isMuted={isMuted}
          statusText={headerStatus}
          isEncrypted={chatMeta?.isEncrypted ?? true}
          showBackButton={Boolean(onBack)}
          onBack={onBack}
          onOpenChatInfo={() => setChatInfoOpen((v) => !v)}
          onToggleMute={!isSaved ? onToggleMute : undefined}
          onRequestLeave={!isSaved ? onRequestLeave : undefined}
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

        {activeCall &&
          activeCall.roomId === room.roomId &&
          activeCall.phase === 'incoming' &&
          onAcceptCall &&
          onRejectCall && (
            <ChatCallBanner
              call={activeCall}
              onAccept={onAcceptCall}
              onReject={onRejectCall}
              onExpand={() => onExpandCall?.()}
            />
          )}

        {currentPinned && (
          <div
            data-testid="pinned-message-bar"
            className="shrink-0 px-3 py-1.5 bg-sidebar/95 border-b border-border-subtle flex items-center justify-between gap-2"
          >
            <button
              type="button"
              onClick={() => {
                setJumpMessageId(null);
                requestAnimationFrame(() => setJumpMessageId(currentPinned.id));
                if (pinnedMessages.length > 1) {
                  setPinnedIndex((i) => (i + 1) % pinnedMessages.length);
                }
              }}
              className="min-w-0 flex-1 flex items-center gap-2 text-left border-l-[2.5px] border-accent-solid pl-2.5 cursor-pointer"
            >
              <div className="min-w-0">
                <p className="text-[11.5px] leading-[15px] font-semibold text-accent-text">
                  Закреплённое сообщение
                  {pinnedMessages.length > 1
                    ? ` (${(pinnedIndex % pinnedMessages.length) + 1}/${pinnedMessages.length})`
                    : ''}
                </p>
                <p className="text-[12.5px] leading-[17px] text-text-secondary truncate">
                  {currentPinned.body || 'Вложение'}
                </p>
              </div>
            </button>
            <button
              type="button"
              onClick={() => void togglePinMessage(currentPinned.id)}
              aria-label="Открепить сообщение"
              title="Открепить"
              className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
            >
              <CloseIcon className="w-4 h-4" />
            </button>
          </div>
        )}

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
          isPartnerTyping={isSomeoneTyping}
          unreadCount={unreadCount}
          firstUnreadId={firstUnreadId}
          searchQuery={searchOpen ? searchQuery : ''}
          activeSearchMessageId={activeSearchMessageId}
          jumpToMessageId={jumpMessageId}
          pinnedEventIds={pinnedEventIds}
          selectionMode={selectionMode}
          selectedIds={selectedIds}
          transcribeStates={transcribeStates}
          transcribeErrors={transcribeErrors}
          onLoadOlder={loadOlder}
          onRetryMessage={handleRetryMessage}
          onOpenRecovery={handleOpenRecovery}
          onReply={handleReplyMessage}
          onReplyWithQuote={handleReplyWithQuote}
          onEdit={handleEditMessage}
          onDelete={handleDeleteMessage}
          onToggleReaction={handleToggleReaction}
          onForward={handleForwardSingle}
          onTogglePin={handleTogglePin}
          onStartSelect={handleStartSelect}
          onToggleSelect={handleToggleSelect}
          onCallBack={
            !isSaved && !isGroup && partnerUserId && onStartCall
              ? () => onStartCall(room.roomId, partnerUserId)
              : undefined
          }
          onOpenLightbox={setLightboxImage}
          onRequestTranscribe={handleRequestTranscribe}
          onDropFile={setDroppedFile}
          onBottomStateChange={handleBottomStateChange}
        />

        {/* Multi-select action bar OR normal MessageInput */}
        {selectionMode ? (
          <div
            data-testid="multi-select-bar"
            className="shrink-0 bg-sidebar border-t border-border-subtle px-3 py-2.5 pb-safe animate-pop-in"
          >
            <div className="mx-auto w-full max-w-[860px] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  aria-label="Отменить выбор"
                  className="w-9 h-9 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
                >
                  <CloseIcon className="w-4 h-4" />
                </button>
                <span className="text-[14px] font-semibold text-text-primary">
                  Выбрано: {selectedIds.size}
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={handleBulkCopy}
                  className="h-9 px-3 rounded-xl bg-surface-elevated hover:bg-canvas border border-border-default text-[13px] font-medium text-text-primary cursor-pointer"
                >
                  Копировать
                </button>
                <button
                  type="button"
                  onClick={handleBulkForward}
                  className="h-9 px-3 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold cursor-pointer"
                >
                  Переслать
                </button>
                {messages.some((m) => selectedIds.has(m.id) && m.isOwn) && (
                  <button
                    type="button"
                    onClick={handleBulkDelete}
                    className="h-9 px-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-white text-[13px] font-semibold cursor-pointer"
                  >
                    Удалить
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : (
          <MessageInput
            roomId={room.roomId}
            disabled={needsIdentityApproval}
            disabledReason="Подтвердите ключи выше"
            isKeyboardOpen={isKeyboardOpen}
            replyTo={replyTo}
            replyQuoteText={replyQuoteText}
            editingMessage={editingMessage}
            groupMembers={isGroup ? groupMembers : []}
            externalDroppedFile={droppedFile}
            onConsumeDroppedFile={() => setDroppedFile(null)}
            onCancelReplyOrEdit={() => {
              setReplyTo(null);
              setReplyQuoteText(null);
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
        )}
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
            onSetRoomMute={onSetRoomMute}
            onRequestLeave={!isSaved ? onRequestLeave : undefined}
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

      <ForwardModal
        open={Boolean(forwardTargets && forwardTargets.length > 0)}
        client={client}
        chats={allChats}
        savedRoom={savedRoom}
        messageCount={forwardTargets?.length ?? 0}
        onSelectTarget={async (targetRoomId) => {
          if (!forwardTargets) return;
          await forwardMessagesToRoom(client, targetRoomId, forwardTargets);
          setSelectedIds(new Set());
        }}
        onClose={() => setForwardTargets(null)}
      />
      <ConfirmDialog
        open={Boolean(pendingDeleteIds && pendingDeleteIds.length > 0)}
        title={
          pendingDeleteIds && pendingDeleteIds.length > 1
            ? `Удалить ${pendingDeleteIds.length} ${pluralRu(pendingDeleteIds.length, ['сообщение', 'сообщения', 'сообщений'])}?`
            : 'Удалить сообщение?'
        }
        message={
          pendingDeleteIds && pendingDeleteIds.length > 1
            ? 'Выбранные сообщения будут удалены у всех участников чата.'
            : 'Сообщение будет удалено у всех участников чата.'
        }
        confirmLabel="Удалить"
        danger
        onConfirm={handleConfirmDelete}
        onClose={() => setPendingDeleteIds(null)}
      />
    </div>
  );
}
