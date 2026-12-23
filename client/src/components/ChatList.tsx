import { useMemo, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { formatDateLabel, formatMessageTime } from '../lib/groupByDate';
import type { ChatListItem, InviteListItem } from '../matrix/rooms';
import { Avatar } from './Avatar';

interface ChatListProps {
  client?: MatrixClient | null;
  myUserId: string;
  myDisplayName: string;
  myAvatarMxc?: string | null;
  savedRoom: ChatListItem | null;
  chats: ChatListItem[];
  invites: InviteListItem[];
  activeRoomId: string | null;
  canInstallPwa?: boolean;
  onInstallPwa?: () => void;
  onSelectRoom: (roomId: string) => void;
  onAcceptInvite: (roomId: string) => Promise<void> | void;
  onDeclineInvite: (roomId: string) => Promise<void> | void;
  onOpenNewChat: () => void;
  onOpenSettings: () => void;
}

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

export function ChatList({
  client,
  myUserId,
  myDisplayName,
  myAvatarMxc,
  savedRoom,
  chats,
  invites,
  activeRoomId,
  canInstallPwa = false,
  onInstallPwa,
  onSelectRoom,
  onAcceptInvite,
  onDeclineInvite,
  onOpenNewChat,
  onOpenSettings,
}: ChatListProps) {
  const [search, setSearch] = useState('');
  const [busyInviteId, setBusyInviteId] = useState<string | null>(null);

  const normalizedSearch = search.trim().toLowerCase();

  const filteredChats = useMemo(() => {
    if (!normalizedSearch) return chats;
    return chats.filter(
      (chat) =>
        chat.name.toLowerCase().includes(normalizedSearch) ||
        chat.lastMessagePreview.toLowerCase().includes(normalizedSearch),
    );
  }, [chats, normalizedSearch]);

  const showSaved =
    savedRoom &&
    (!normalizedSearch ||
      savedRoom.name.toLowerCase().includes(normalizedSearch) ||
      savedRoom.lastMessagePreview.toLowerCase().includes(normalizedSearch));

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

  const renderRow = (item: ChatListItem) => {
    const isActive = item.roomId === activeRoomId;
    return (
      <button
        key={item.roomId}
        type="button"
        onClick={() => onSelectRoom(item.roomId)}
        data-testid={`chat-row-${item.roomId}`}
        className={`w-full px-3 py-2.5 flex items-center gap-3 text-left transition-colors cursor-pointer rounded-2xl ${
          isActive
            ? 'bg-accent-soft border border-accent-solid/40'
            : 'hover:bg-surface border border-transparent'
        }`}
      >
        <Avatar
          id={item.partnerUserId || item.roomId}
          name={item.name}
          client={client}
          avatarMxc={item.avatarMxc}
          size="lg"
          isSaved={item.isSaved}
          isOnline={item.isOnline}
          showPresence={item.isDirect}
          presenceRingClass="border-sidebar"
        />

        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0 flex items-center gap-1.5">
              <span className="text-[15px] leading-[20px] font-semibold text-text-primary truncate">
                {item.name}
              </span>
              {!item.isDirect && !item.isSaved && (
                <span className="shrink-0 text-[11px] text-text-muted tabular-nums">
                  · {item.memberCount}
                </span>
              )}
            </div>
            {item.lastMessageTs > 0 && (
              <span className="shrink-0 text-[11px] leading-[14px] text-text-muted tabular-nums">
                {formatChatTime(item.lastMessageTs)}
              </span>
            )}
          </div>

          <div className="mt-1 flex items-center justify-between gap-2">
            <p
              className={`text-[13px] leading-[18px] truncate ${
                item.isTyping ? 'text-accent-text font-medium' : 'text-text-secondary'
              }`}
            >
              {item.lastMessagePreview || 'Нет сообщений'}
            </p>

            {item.unreadCount > 0 && (
              <span className="shrink-0 min-w-[20px] h-5 px-1.5 rounded-full bg-accent-solid text-white text-[11px] leading-5 font-semibold tabular-nums text-center">
                {item.unreadCount > 99 ? '99+' : item.unreadCount}
              </span>
            )}
          </div>
        </div>
      </button>
    );
  };

  return (
    <aside className="w-full md:w-[320px] shrink-0 h-full bg-sidebar md:border-r md:border-border-subtle flex flex-col overflow-hidden">
      {/* Header */}
      <header className="shrink-0 pt-safe px-3 border-b border-border-subtle">
        <div className="h-14 flex items-center justify-between gap-2">
          <div className="min-w-0 flex items-center gap-2.5">
            <Avatar
              id={myUserId}
              name={myDisplayName}
              client={client}
              avatarMxc={myAvatarMxc}
              size="sm"
            />
            <span className="text-[18px] leading-[22px] font-bold tracking-[-0.02em] text-text-primary truncate">
              Gaziva
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={onOpenNewChat}
              aria-label="Новый чат"
              data-testid="new-chat-button"
              className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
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
                <line x1="12" y1="5" x2="12" y2="19" />
                <line x1="5" y1="12" x2="19" y2="12" />
              </svg>
            </button>

            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Настройки"
              data-testid="open-settings-button"
              className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
              </svg>
            </button>
          </div>
        </div>
      </header>

      {/* Android PWA Install Banner */}
      {canInstallPwa && onInstallPwa && (
        <div className="shrink-0 mx-3 mt-3 p-3 rounded-2xl bg-accent-soft border border-accent-solid/40 flex items-center justify-between gap-2.5">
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
            className="shrink-0 min-h-11 px-3.5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold transition-colors cursor-pointer"
          >
            Установить
          </button>
        </div>
      )}

      {/* Search chats */}
      <div className="shrink-0 px-3 pt-3 pb-2">
        <div className="relative">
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
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Поиск чатов…"
            aria-label="Поиск по списку чатов"
            className="w-full h-11 pl-10 pr-3 rounded-xl bg-surface border border-border-subtle text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
          />
        </div>
      </div>

      {/* Scrollable list */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 pb-safe space-y-2">
        {/* Invites section */}
        {invites.length > 0 && (
          <section className="px-1 pt-1 space-y-2" aria-label="Приглашения">
            <h2 className="px-2 text-[11px] font-semibold uppercase tracking-wider text-accent-text">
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

        {/* Saved messages + chats */}
        <div className="space-y-0.5">
          {showSaved && savedRoom && renderRow(savedRoom)}
          {filteredChats.map(renderRow)}
        </div>

        {!showSaved && filteredChats.length === 0 && invites.length === 0 && (
          <div className="py-10 px-4 text-center">
            <p className="text-[14px] font-medium text-text-secondary">
              {normalizedSearch ? 'Ничего не найдено' : 'Чатов пока нет'}
            </p>
            {!normalizedSearch && (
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
    </aside>
  );
}
