import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import {
  computeFolderBadges,
  EMPTY_CHAT_PREFS,
  filterChatsByFolder,
  isRoomMuted,
  isRoomPinned,
  sortChatsWithPrefs,
  type ChatFolder,
  type ChatPrefs,
} from '../lib/chatPrefs';
import { DRAFT_CHANGED_EVENT, loadDraft } from '../lib/draft';
import { formatDateLabel, formatMessageTime } from '../lib/groupByDate';
import {
  formatMuteRemaining,
  isRoomMutedNow,
  MUTE_FOREVER,
  type NotificationPrefs,
} from '../lib/notificationPrefs';
import type { ChatListItem, InviteListItem } from '../matrix/rooms';
import { Avatar } from './Avatar';
import {
  BellIcon,
  BellOffIcon,
  ClockIcon,
  LogOutIcon,
  MarkReadIcon,
  MarkUnreadIcon,
  PinIcon,
  TrashIcon,
} from './icons';

interface ChatListProps {
  client?: MatrixClient | null;
  savedRoom: ChatListItem | null;
  chats: ChatListItem[];
  invites: InviteListItem[];
  activeRoomId: string | null;
  chatPrefs?: ChatPrefs;
  notifPrefs?: NotificationPrefs;
  callingRoomId?: string | null;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onSelectRoom: (roomId: string) => void;
  onAcceptInvite: (roomId: string) => Promise<void> | void;
  onDeclineInvite: (roomId: string) => Promise<void> | void;
  onOpenNewChat: () => void;
  onOpenDrawer?: () => void;
  onOpenMeet?: () => void;
  onTogglePin?: (roomId: string) => void;
  onToggleMute?: (roomId: string) => void;
  onSetRoomMute?: (roomId: string, muteUntil: number | null) => void;
  onMarkRead?: (roomId: string) => void;
  onMarkUnread?: (roomId: string) => void;
  onRequestLeave?: (roomId: string) => void;
  /** Backwards-compatible fallback if drawer is not provided */
  onOpenSettings?: () => void;
  /** Компактный режим (только аватарки) при сужении сайдбара на десктопе */
  compact?: boolean;
}

const FOLDERS: ReadonlyArray<{ id: ChatFolder; label: string; ariaLabel?: string }> = [
  { id: 'all', label: 'Все' },
  { id: 'direct', label: 'Личные' },
  { id: 'groups', label: 'Группы' },
  { id: 'unread', label: 'Новые', ariaLabel: 'Непрочитанные' },
];

function formatChatTime(ts: number): string {
  if (!ts) return '';
  const day = formatDateLabel(ts);
  if (day === 'Сегодня') {
    return formatMessageTime(ts);
  }
  if (day === 'Вчера') {
    return 'Вчера';
  }
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
  }).format(new Date(ts));
}

function OutgoingPreviewCheck({
  status,
  isActive = false,
}: {
  status: ChatListItem['lastMessageStatus'];
  isActive?: boolean;
}) {
  if (!status) return null;
  const checkColor = isActive ? 'text-[#c8dff5]' : 'text-accent-text';
  if (status === 'read') {
    return (
      <svg
        className={`shrink-0 w-4 h-3 ${checkColor}`}
        viewBox="0 0 16 11"
        fill="none"
        aria-label="Прочитано"
      >
        <path
          d="M1 5.5L4.5 9L11 1.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M5.5 5.5L9 9L15.5 1.5"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'sent') {
    return (
      <svg
        className={`shrink-0 w-3.5 h-3 ${checkColor}`}
        viewBox="0 0 14 11"
        fill="none"
        aria-label="Отправлено"
      >
        <path
          d="M1.5 5.5L5 9L12.5 1.5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }
  if (status === 'sending') {
    return (
      <span
        className={`shrink-0 ${isActive ? 'text-[#c8dff5]' : 'text-text-muted'}`}
        aria-label="Отправляется"
      >
        <ClockIcon className="w-3 h-3" />
      </span>
    );
  }
  return (
    <span
      className="shrink-0 w-3.5 h-3.5 rounded-full bg-danger-solid text-white text-[10px] leading-none font-bold inline-flex items-center justify-center"
      aria-label="Ошибка отправки"
    >
      !
    </span>
  );
}

interface ChatListItemRowProps {
  client?: MatrixClient | null;
  item: ChatListItem;
  draftText: string;
  isActive: boolean;
  isPinned: boolean;
  isMuted: boolean;
  muteRemainingLabel: string | null;
  isRinging: boolean;
  menuOpen: boolean;
  onSelect: (roomId: string) => void;
  onOpenMenu: (roomId: string | null) => void;
  onTogglePin?: (roomId: string) => void;
  onToggleMute?: (roomId: string) => void;
  onSetRoomMute?: (roomId: string, muteUntil: number | null) => void;
  onMarkRead?: (roomId: string) => void;
  onMarkUnread?: (roomId: string) => void;
  onRequestLeave?: (roomId: string) => void;
  compact?: boolean;
}

const ChatListItemRow = memo(function ChatListItemRow({
  client,
  item,
  draftText,
  isActive,
  isPinned,
  isMuted,
  muteRemainingLabel,
  isRinging,
  menuOpen,
  onSelect,
  onOpenMenu,
  onTogglePin,
  onToggleMute,
  onSetRoomMute,
  onMarkRead,
  onMarkUnread,
  onRequestLeave,
  compact = false,
}: ChatListItemRowProps) {
  const longPressRef = useRef<number | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [openMenuUpward, setOpenMenuUpward] = useState(false);
  const canCustomize =
    !item.isSaved &&
    Boolean(onTogglePin || onToggleMute || onSetRoomMute || onMarkRead || onMarkUnread || onRequestLeave);
  const isUnread = item.unreadCount > 0 || Boolean(item.markedUnread);
  const mentionCount = item.mentionCount ?? 0;

  useEffect(() => {
    if (!menuOpen || !rowRef.current || typeof window === 'undefined') {
      setOpenMenuUpward(false);
      return;
    }
    const rect = rowRef.current.getBoundingClientRect();
    setOpenMenuUpward(rect.bottom + 320 > window.innerHeight);
  }, [menuOpen]);

  if (compact) {
    return (
      <div
        role="button"
        tabIndex={0}
        title={item.name}
        aria-label={item.name}
        onClick={() => onSelect(item.roomId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(item.roomId);
          }
        }}
        data-testid={`chat-row-${item.roomId}`}
        className={`w-full h-[62px] flex items-center justify-center transition-colors cursor-pointer ${
          isActive ? 'bg-bubble-out' : 'hover:bg-surface-elevated'
        }`}
      >
        <div className="relative">
          <Avatar
            id={item.partnerUserId || item.roomId}
            name={item.name}
            client={client}
            avatarMxc={item.avatarMxc}
            size="md"
            isSaved={item.isSaved}
            isOnline={item.isOnline}
            showPresence={item.isDirect}
            presenceRingClass={isActive ? 'border-bubble-out' : 'border-sidebar'}
          />
          {item.unreadCount > 0 && (
            <span
              data-testid={`unread-badge-${item.roomId}`}
              className={`absolute -top-1 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full text-[10px] leading-[14px] font-semibold tabular-nums text-center border-2 ${
                isActive
                  ? 'bg-white text-bubble-out border-bubble-out'
                  : isMuted
                    ? 'bg-[#3b4754] text-[#d1d8e0] border-sidebar'
                    : 'bg-accent-solid text-white border-sidebar'
              }`}
            >
              {item.unreadCount > 99 ? '99+' : item.unreadCount}
            </span>
          )}
        </div>
      </div>
    );
  }

  const handleTouchStart = () => {
    if (!canCustomize) return;
    longPressRef.current = window.setTimeout(() => {
      onOpenMenu(item.roomId);
    }, 440);
  };

  const handleTouchEnd = () => {
    if (longPressRef.current !== null) {
      window.clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  return (
    <div
      ref={rowRef}
      className="relative"
      onContextMenu={(e) => {
        if (!canCustomize) return;
        e.preventDefault();
        onOpenMenu(menuOpen ? null : item.roomId);
      }}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchMove={handleTouchEnd}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => onSelect(item.roomId)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(item.roomId);
          }
        }}
        data-testid={`chat-row-${item.roomId}`}
        className={`group w-full h-[62px] px-3 flex items-center gap-3 text-left transition-colors cursor-pointer ${
          isActive
            ? 'bg-bubble-out'
            : 'hover:bg-surface-elevated'
        }`}
      >
        <Avatar
          id={item.partnerUserId || item.roomId}
          name={item.name}
          client={client}
          avatarMxc={item.avatarMxc}
          size="md"
          isSaved={item.isSaved}
          isOnline={item.isOnline}
          showPresence={item.isDirect}
          presenceRingClass={isActive ? 'border-bubble-out' : 'border-sidebar'}
        />

        <div className="flex-1 min-w-0">
          {/* Row 1: name + mute icon + checks + time */}
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-1.5">
              <span
                className={`text-[14px] leading-[19px] font-semibold truncate ${
                  isActive ? 'text-white' : 'text-text-primary'
                }`}
              >
                {item.name}
              </span>
              {!item.isDirect && !item.isSaved && (
                <span
                  className={`shrink-0 text-[11px] tabular-nums ${
                    isActive ? 'text-[#c8dff5]' : 'text-text-muted'
                  }`}
                >
                  · {item.memberCount}
                </span>
              )}
              {isMuted && (
                <span
                  className={`shrink-0 inline-flex items-center gap-0.5 text-[10.5px] ${
                    isActive ? 'text-[#c8dff5]' : 'text-text-muted'
                  }`}
                  data-testid={`muted-icon-${item.roomId}`}
                  title={
                    muteRemainingLabel
                      ? `Без звука (${muteRemainingLabel})`
                      : 'Без звука'
                  }
                >
                  <svg
                    className="w-3.5 h-3.5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-label="Без звука"
                  >
                    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                    <line x1="23" y1="9" x2="17" y2="15" />
                    <line x1="17" y1="9" x2="23" y2="15" />
                  </svg>
                  {muteRemainingLabel && muteRemainingLabel !== 'навсегда' && (
                    <span className="tabular-nums">{muteRemainingLabel}</span>
                  )}
                </span>
              )}
            </div>

            <div className="shrink-0 flex items-center gap-1">
              {!item.isTyping && item.lastMessageOwn && (
                <OutgoingPreviewCheck
                  status={item.lastMessageStatus}
                  isActive={isActive}
                />
              )}
              {item.lastMessageTs > 0 && (
                <span
                  className={`text-[11.5px] leading-[14px] tabular-nums ${
                    isActive ? 'text-[#c8dff5]' : 'text-text-muted'
                  }`}
                >
                  {formatChatTime(item.lastMessageTs)}
                </span>
              )}
              {canCustomize && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenMenu(menuOpen ? null : item.roomId);
                  }}
                  aria-label={`Меню чата ${item.name}`}
                  className={`opacity-70 md:opacity-0 md:group-hover:opacity-100 focus-visible:opacity-100 w-6 h-6 rounded-lg flex items-center justify-center transition-opacity cursor-pointer ${
                    isActive
                      ? 'text-[#c8dff5] hover:bg-white/15 hover:text-white'
                      : 'text-text-muted hover:bg-white/10 hover:text-text-primary'
                  }`}
                >
                  <svg
                    className="w-3.5 h-3.5"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    aria-hidden="true"
                  >
                    <circle cx="5" cy="12" r="2" />
                    <circle cx="12" cy="12" r="2" />
                    <circle cx="19" cy="12" r="2" />
                  </svg>
                </button>
              )}
            </div>
          </div>

          {/* Row 2: preview + pin + @ + unread badge */}
          <div className="mt-0.5 flex items-center justify-between gap-2">
            <p
              className={`min-w-0 text-[13px] leading-[18px] truncate ${
                isRinging
                  ? 'text-online font-semibold animate-pulse'
                  : item.isTyping
                    ? isActive
                      ? 'text-white font-medium'
                      : 'text-accent-text font-medium'
                    : isActive
                      ? 'text-[#c8dff5]'
                      : 'text-text-secondary'
              }`}
            >
              {isRinging ? (
                'Звонит…'
              ) : item.isTyping ? (
                item.lastMessagePreview || 'печатает…'
              ) : !isActive && draftText ? (
                <>
                  <span className="text-danger-text font-medium">Черновик: </span>
                  {draftText.replace(/\s+/g, ' ').trim()}
                </>
              ) : item.lastMessageSender ? (
                <>
                  <span className={isActive ? 'text-white font-medium' : 'text-text-primary'}>
                    {item.lastMessageSender}:{' '}
                  </span>
                  {item.lastMessagePreview || 'Нет сообщений'}
                </>
              ) : (
                item.lastMessagePreview || 'Нет сообщений'
              )}
            </p>

            <div className="shrink-0 flex items-center gap-1.5">
              {isPinned && !item.isSaved && (
                <span
                  aria-label="Закреплённый чат"
                  data-testid={`pinned-icon-${item.roomId}`}
                >
                  <PinIcon
                    className={`w-3.5 h-3.5 ${
                      isActive ? 'text-[#c8dff5]' : 'text-text-muted'
                    }`}
                  />
                </span>
              )}
              {mentionCount > 0 && (
                <span
                  data-testid={`mention-badge-${item.roomId}`}
                  aria-label={`Упоминаний: ${mentionCount}`}
                  className={`w-5 h-5 rounded-full text-[12px] leading-5 font-bold text-center ${
                    isActive
                      ? 'bg-white text-bubble-out'
                      : 'bg-accent-solid text-white'
                  }`}
                >
                  @
                </span>
              )}
              {item.unreadCount > 0 ? (
                <span
                  data-testid={`unread-badge-${item.roomId}`}
                  className={`min-w-[20px] h-5 px-1.5 rounded-full text-[11px] leading-5 font-semibold tabular-nums text-center ${
                    isActive
                      ? 'bg-white text-bubble-out'
                      : isMuted
                        ? 'bg-[#3b4754] text-[#d1d8e0]'
                        : 'bg-accent-solid text-white'
                  }`}
                >
                  {item.unreadCount > 99 ? '99+' : item.unreadCount}
                </span>
              ) : item.markedUnread ? (
                <span
                  data-testid={`marked-unread-dot-${item.roomId}`}
                  aria-label="Помечено как непрочитанное"
                  className={`w-3 h-3 rounded-full ${
                    isActive
                      ? 'bg-white'
                      : isMuted
                        ? 'bg-[#5b6978]'
                        : 'bg-accent-solid'
                  }`}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {/* Chat context menu */}
      {menuOpen && canCustomize && (
        <div
          role="menu"
          data-testid={`chat-context-menu-${item.roomId}`}
          className={`absolute right-2 ${
            openMenuUpward ? 'bottom-[60px]' : 'top-[60px]'
          } z-30 w-[228px] rounded-2xl bg-surface-elevated border border-border-strong shadow-[0_12px_32px_rgba(0,0,0,0.65)] p-1.5 space-y-0.5 animate-pop-in`}
          onClick={(e) => e.stopPropagation()}
        >
          {onTogglePin && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                onTogglePin(item.roomId);
                onOpenMenu(null);
              }}
              className="w-full min-h-10 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer"
            >
              <PinIcon className="w-4 h-4 text-text-secondary shrink-0" />
              <span>{isPinned ? 'Открепить' : 'Закрепить'}</span>
            </button>
          )}
          {(isUnread ? onMarkRead : onMarkUnread) && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                if (isUnread) {
                  onMarkRead?.(item.roomId);
                } else {
                  onMarkUnread?.(item.roomId);
                }
                onOpenMenu(null);
              }}
              className="w-full min-h-10 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer"
            >
              {isUnread ? (
                <MarkReadIcon className="w-4 h-4 text-text-secondary shrink-0" />
              ) : (
                <MarkUnreadIcon className="w-4 h-4 text-text-secondary shrink-0" />
              )}
              <span>
                {isUnread ? 'Пометить прочитанным' : 'Пометить непрочитанным'}
              </span>
            </button>
          )}
          {onSetRoomMute ? (
            isMuted ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onSetRoomMute(item.roomId, null);
                  onOpenMenu(null);
                }}
                className="w-full min-h-10 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer"
              >
                <BellIcon className="w-4 h-4 text-text-secondary shrink-0" />
                <span>Включить звук</span>
              </button>
            ) : (
              <div className="pt-1 border-t border-border-subtle space-y-0.5">
                <p className="px-3 py-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
                  Выключить звук
                </p>
                {[
                  { label: 'На 1 час', ms: 3_600_000 },
                  { label: 'На 8 часов', ms: 8 * 3_600_000 },
                  { label: 'На 2 дня', ms: 48 * 3_600_000 },
                  { label: 'Навсегда', ms: null },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onSetRoomMute(
                        item.roomId,
                        opt.ms === null ? MUTE_FOREVER : Date.now() + opt.ms,
                      );
                      onOpenMenu(null);
                    }}
                    className="w-full min-h-9 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer"
                  >
                    <BellOffIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>{opt.label}</span>
                  </button>
                ))}
              </div>
            )
          ) : (
            onToggleMute && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onToggleMute(item.roomId);
                  onOpenMenu(null);
                }}
                className="w-full min-h-10 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer"
              >
                {isMuted ? (
                  <BellIcon className="w-4 h-4 text-text-secondary shrink-0" />
                ) : (
                  <BellOffIcon className="w-4 h-4 text-text-secondary shrink-0" />
                )}
                <span>{isMuted ? 'Включить звук' : 'Выключить звук'}</span>
              </button>
            )
          )}
          {onRequestLeave && (
            <div className="pt-1 border-t border-border-subtle">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  onRequestLeave(item.roomId);
                  onOpenMenu(null);
                }}
                className="w-full min-h-10 px-3 rounded-xl flex items-center gap-2.5 text-left text-[13px] font-medium text-danger-text hover:bg-danger-bg transition-colors cursor-pointer"
              >
                {item.isDirect ? (
                  <TrashIcon className="w-4 h-4 shrink-0" />
                ) : (
                  <LogOutIcon className="w-4 h-4 shrink-0" />
                )}
                <span>{item.isDirect ? 'Удалить чат' : 'Покинуть группу'}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function ChatList({
  client,
  savedRoom,
  chats,
  invites,
  activeRoomId,
  chatPrefs = EMPTY_CHAT_PREFS,
  notifPrefs,
  callingRoomId = null,
  canInstallPwa = false,
  onInstallPwa,
  onSelectRoom,
  onAcceptInvite,
  onDeclineInvite,
  onOpenNewChat,
  onOpenDrawer,
  onOpenMeet,
  onTogglePin,
  onToggleMute,
  onSetRoomMute,
  onMarkRead,
  onMarkUnread,
  onRequestLeave,
  onOpenSettings,
  compact = false,
}: ChatListProps) {
  const [search, setSearch] = useState('');
  const [activeFolder, setActiveFolder] = useState<ChatFolder>('all');
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);
  const [openMenuRoomId, setOpenMenuRoomId] = useState<string | null>(null);
  const [draftVersion, setDraftVersion] = useState(0);

  useEffect(() => {
    const onDraftChanged = () => setDraftVersion((v) => v + 1);
    window.addEventListener(DRAFT_CHANGED_EVENT, onDraftChanged);
    window.addEventListener('storage', onDraftChanged);
    return () => {
      window.removeEventListener(DRAFT_CHANGED_EVENT, onDraftChanged);
      window.removeEventListener('storage', onDraftChanged);
    };
  }, []);

  useEffect(() => {
    if (!openMenuRoomId) return;
    const close = () => setOpenMenuRoomId(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [openMenuRoomId]);

  const sortedAll = useMemo(
    () => sortChatsWithPrefs(savedRoom, chats, chatPrefs),
    [savedRoom, chats, chatPrefs],
  );

  const checkMuted = useMemo(
    () => (roomId: string) =>
      notifPrefs ? isRoomMutedNow(notifPrefs, roomId) : isRoomMuted(chatPrefs, roomId),
    [notifPrefs, chatPrefs],
  );

  const folderBadges = useMemo(
    () => computeFolderBadges(sortedAll, checkMuted),
    [sortedAll, checkMuted],
  );

  const normalizedSearch = search.trim().toLowerCase();

  const visibleItems = useMemo(() => {
    const byFolder = filterChatsByFolder(sortedAll, activeFolder);
    if (!normalizedSearch) return byFolder;
    return byFolder.filter(
      (chat) =>
        chat.name.toLowerCase().includes(normalizedSearch) ||
        chat.lastMessagePreview.toLowerCase().includes(normalizedSearch),
    );
  }, [sortedAll, activeFolder, normalizedSearch]);

  const draftsByRoom = useMemo(() => {
    void draftVersion;
    const map: Record<string, string> = {};
    for (const item of visibleItems) {
      const text = loadDraft(item.roomId);
      if (text.trim()) map[item.roomId] = text;
    }
    return map;
  }, [visibleItems, draftVersion]);

  const handleAccept = async (roomId: string) => {
    setBusyInviteId(roomId);
    try {
      await onAcceptInvite(roomId);
    } finally {
      setBusyInviteId(null);
    }
  };

  const handleDecline = async (roomId: string) => {
    setBusyInviteId(roomId);
    try {
      await onDeclineInvite(roomId);
    } finally {
      setBusyInviteId(null);
    }
  };

  return (
    <aside
      data-compact={compact ? 'true' : 'false'}
      className="relative w-full h-full bg-sidebar md:border-r md:border-border-subtle flex flex-col overflow-hidden"
    >
      {/* Telegram Night Header: Menu ☰ + Search */}
      <header className={`shrink-0 pt-safe ${compact ? 'px-0' : 'px-2.5'}`}>
        <div
          className={`h-[54px] flex items-center ${compact ? 'justify-center' : 'gap-2'}`}
        >
          <button
            type="button"
            onClick={onOpenDrawer ?? onOpenSettings}
            aria-label="Открыть меню"
            data-testid="open-drawer-button"
            className="shrink-0 w-11 h-11 rounded-full flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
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
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="21" y2="12" />
              <line x1="3" y1="18" x2="21" y2="18" />
            </svg>
          </button>

          {!compact && (
            <div className="flex-1 min-w-0 relative">
              <svg
                className="w-4 h-4 text-text-muted absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              <input
                id="chat-list-search"
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Поиск"
                aria-label="Поиск по списку чатов"
                className="w-full h-9 pl-9 pr-9 rounded-full bg-search border border-transparent text-[14px] leading-[20px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
              />
              {search.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Очистить поиск"
                  className="absolute right-0.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-full flex items-center justify-center text-text-muted hover:text-text-primary cursor-pointer"
                >
                  <svg
                    className="w-4 h-4"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>
          )}

          {!compact && onOpenMeet && (
            <button
              type="button"
              onClick={onOpenMeet}
              aria-label="Звонок по ссылке"
              title="Звонок по ссылке"
              data-testid="chatlist-meet-button"
              className="shrink-0 w-10 h-10 rounded-full flex items-center justify-center text-text-secondary hover:text-accent-text hover:bg-surface-elevated transition-colors cursor-pointer"
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M23 7l-7 5 7 5V7z" />
                <rect x="1" y="5" width="15" height="14" rx="2" ry="2" />
              </svg>
            </button>
          )}
        </div>
      </header>

      {/* Folder tabs strip (h-10) */}
      {!compact && (
        <div
          className="shrink-0 h-10 px-1.5 border-b border-border-subtle flex items-center justify-between gap-0.5 overflow-x-auto no-scrollbar"
          role="tablist"
          aria-label="Папки чатов"
          data-testid="chat-folders-bar"
        >
          {FOLDERS.map((folder) => {
            const isActive = folder.id === activeFolder;
            const badge = folderBadges[folder.id];
            return (
              <button
                key={folder.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-label={folder.ariaLabel ?? folder.label}
                onClick={() => setActiveFolder(folder.id)}
                data-testid={`folder-tab-${folder.id}`}
                className={`relative shrink-0 h-full px-1.5 flex items-center gap-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'text-accent-text'
                    : 'text-text-secondary hover:text-text-primary'
                }`}
              >
                <span>{folder.label}</span>
                {badge.count > 0 && (
                  <span
                    className={`min-w-[16px] h-4 px-1 rounded-full text-[10px] leading-4 font-semibold tabular-nums text-center ${
                      badge.allMuted
                        ? 'bg-[#2a3044] text-[#cbd5e1]'
                        : 'bg-accent-solid text-white'
                    }`}
                  >
                    {badge.count > 99 ? '99+' : badge.count}
                  </span>
                )}
                {isActive && (
                  <span className="absolute inset-x-1 bottom-0 h-[2.5px] rounded-full bg-accent-solid" />
                )}
              </button>
            );
          })}
        </div>
      )}

      {/* Android PWA Install Banner */}
      {!compact && canInstallPwa && onInstallPwa && (
        <div className="shrink-0 mx-3 mt-2.5 p-2.5 rounded-2xl bg-accent-soft border border-accent-solid/40 flex items-center justify-between gap-2.5">
          <div className="min-w-0">
            <p className="text-[13px] leading-[17px] font-semibold text-text-primary">
              Установить на телефон
            </p>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Быстрый запуск и push-уведомления
            </p>
          </div>
          <button
            type="button"
            onClick={onInstallPwa}
            className="shrink-0 min-h-11 px-3 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold transition-colors cursor-pointer"
          >
            Установить
          </button>
        </div>
      )}

      {/* Scrollable list with pb-20 so FAB never overlaps the last item */}
      <div className="flex-1 min-h-0 overflow-y-auto pt-0.5 pb-20 space-y-1">
        {/* Invites section */}
        {!compact && invites.length > 0 && activeFolder === 'all' && (
          <section className="px-2.5 pt-1 space-y-2" aria-label="Приглашения">
            <h2 className="px-1.5 text-[11px] font-semibold uppercase tracking-wider text-accent-text">
              Приглашения ({invites.length})
            </h2>
            {invites.map((inv) => {
              const isBusy = busyInviteId === inv.roomId;
              return (
                <div
                  key={inv.roomId}
                  className="p-3 rounded-2xl bg-surface border border-border-default space-y-2.5"
                  data-testid={`invite-card-${inv.roomId}`}
                >
                  <div className="flex items-center gap-2.5">
                    <Avatar
                      id={inv.inviterId || inv.roomId}
                      name={inv.name}
                      client={client}
                      avatarMxc={inv.avatarMxc}
                      size="md"
                    />
                    <div className="min-w-0 flex-1">
                      <p className="text-[14px] leading-[19px] font-semibold text-text-primary truncate">
                        {inv.name}
                      </p>
                      <p className="text-[12px] leading-[16px] text-text-secondary truncate">
                        Пригласил: {inv.inviterName}
                      </p>
                    </div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleAccept(inv.roomId)}
                      className="flex-1 min-h-11 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Принять
                    </button>
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void handleDecline(inv.roomId)}
                      className="flex-1 min-h-11 rounded-xl bg-surface-elevated border border-border-default text-text-secondary hover:text-text-primary text-[13px] font-medium disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Отклонить
                    </button>
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* Chat rows */}
        <div>
          {visibleItems.map((item) => {
            const muteUntil = notifPrefs?.rooms[item.roomId]?.muteUntil;
            const remaining = formatMuteRemaining(muteUntil);
            const muted = checkMuted(item.roomId);
            return (
              <ChatListItemRow
                key={item.roomId}
                client={client}
                item={item}
                draftText={draftsByRoom[item.roomId] ?? ''}
                isActive={item.roomId === activeRoomId}
                isPinned={isRoomPinned(chatPrefs, item.roomId)}
                isMuted={muted}
                muteRemainingLabel={remaining}
                isRinging={callingRoomId === item.roomId}
                menuOpen={openMenuRoomId === item.roomId}
                onSelect={onSelectRoom}
                onOpenMenu={setOpenMenuRoomId}
                onTogglePin={onTogglePin}
                onToggleMute={onToggleMute}
                onSetRoomMute={onSetRoomMute}
                onMarkRead={onMarkRead}
                onMarkUnread={onMarkUnread}
                onRequestLeave={onRequestLeave}
                compact={compact}
              />
            );
          })}
        </div>

        {!compact &&
          visibleItems.length === 0 &&
          (invites.length === 0 || activeFolder !== 'all') && (
            <div className="py-10 px-4 text-center">
              <p className="text-[14px] font-medium text-text-secondary">
                {normalizedSearch
                  ? 'Ничего не найдено'
                  : activeFolder === 'unread'
                    ? 'Нет непрочитанных чатов'
                    : 'Чатов пока нет'}
              </p>
              {!normalizedSearch && activeFolder === 'all' && (
                <button
                  type="button"
                  onClick={onOpenNewChat}
                  className="mt-3 min-h-11 px-4 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold cursor-pointer"
                >
                  Начать переписку
                </button>
              )}
            </div>
          )}
      </div>

      {/* Telegram-style Pencil FAB */}
      <button
        type="button"
        onClick={onOpenNewChat}
        aria-label="Новый чат"
        data-testid="new-chat-fab"
        className={`absolute bottom-4 z-10 rounded-full bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-white shadow-lg shadow-black/45 flex items-center justify-center transition-transform hover:scale-105 cursor-pointer ${
          compact ? 'left-1/2 -translate-x-1/2 w-11 h-11' : 'right-4 w-[52px] h-[52px]'
        }`}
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
          <path d="M12 20h9" />
          <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
        </svg>
      </button>
    </aside>
  );
}
