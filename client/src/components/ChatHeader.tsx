import { useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { Avatar } from './Avatar';
import { PhoneIcon } from './call/CallIcons';

export interface GroupMemberEntry {
  userId: string;
  displayName: string;
  avatarMxc?: string | null;
}

interface ChatHeaderProps {
  client?: MatrixClient | null;
  roomId?: string;
  avatarId?: string;
  partnerName: string;
  partnerAvatarMxc?: string | null;
  isSaved?: boolean;
  isGroup?: boolean;
  groupMembers?: GroupMemberEntry[];
  isOnline: boolean;
  statusText: string;
  isEncrypted?: boolean;
  showBackButton?: boolean;
  onBack?: () => void;
  onOpenSettings?: () => void;
  onOpenChatInfo?: () => void;
  chatInfoOpen?: boolean;
  /** Аудиозвонок (только личные чаты) */
  onStartCall?: () => void;
  callBusy?: boolean;
  callActiveInThisRoom?: boolean;
  callDisabledReason?: string;
  // In-chat search
  searchOpen?: boolean;
  searchQuery?: string;
  searchMatchIndex?: number;
  searchMatchTotal?: number;
  onToggleSearch?: () => void;
  onSearchQueryChange?: (q: string) => void;
  onSearchPrev?: () => void;
  onSearchNext?: () => void;
  onCloseSearch?: () => void;
}

export function ChatHeader({
  client,
  roomId = '',
  avatarId,
  partnerName,
  partnerAvatarMxc,
  isSaved = false,
  isGroup = false,
  groupMembers = [],
  isOnline,
  statusText,
  isEncrypted = true,
  showBackButton = false,
  onBack,
  onOpenSettings,
  onOpenChatInfo,
  chatInfoOpen = false,
  onStartCall,
  callBusy = false,
  callActiveInThisRoom = false,
  callDisabledReason,
  searchOpen = false,
  searchQuery = '',
  searchMatchIndex = 0,
  searchMatchTotal = 0,
  onToggleSearch,
  onSearchQueryChange,
  onSearchPrev,
  onSearchNext,
  onCloseSearch,
}: ChatHeaderProps) {
  const [membersOpen, setMembersOpen] = useState(false);

  return (
    <header className="relative shrink-0 pt-safe bg-sidebar/95 backdrop-blur-md border-b border-border-subtle z-20">
      <div className="h-14 px-2 sm:px-3 flex items-center justify-between gap-1.5">
        <div className="min-w-0 flex items-center gap-2">
          {showBackButton && onBack && (
            <button
              type="button"
              onClick={onBack}
              aria-label="К списку чатов"
              className="md:hidden shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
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
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
          )}

          <button
            type="button"
            onClick={onOpenChatInfo}
            disabled={!onOpenChatInfo}
            aria-label={`Информация о чате ${partnerName}`}
            data-testid="chat-header-profile-button"
            className={`min-w-0 flex items-center gap-2.5 text-left rounded-xl py-1 pr-2 transition-colors ${
              onOpenChatInfo
                ? 'hover:bg-surface-elevated/70 cursor-pointer'
                : 'cursor-default'
            }`}
          >
            <Avatar
              id={avatarId || roomId || partnerName}
              name={partnerName}
              client={client}
              avatarMxc={partnerAvatarMxc}
              size="md"
              isSaved={isSaved}
              isOnline={isOnline}
              showPresence={!isGroup && !isSaved}
              presenceRingClass="border-sidebar"
            />

            <div className="min-w-0 flex flex-col">
              <div className="flex items-center gap-1.5 min-w-0">
                <h1 className="text-[16px] leading-[20px] font-semibold text-text-primary truncate">
                  {partnerName}
                </h1>
                {isEncrypted && (
                  <svg
                    className="shrink-0 w-3.5 h-3.5 text-accent-text"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-label="Сквозное шифрование включено"
                  >
                    <rect x="4" y="11" width="16" height="10" rx="2" />
                    <path d="M8 11V7a4 4 0 0 1 8 0v4" />
                  </svg>
                )}
              </div>
              <p
                className={`text-[12px] leading-[16px] font-normal truncate ${
                  isOnline && !isGroup && !isSaved
                    ? 'text-online'
                    : 'text-text-secondary'
                }`}
              >
                {statusText}
              </p>
            </div>
          </button>
        </div>

        <div className="shrink-0 flex items-center gap-0.5">
          {onStartCall && !isSaved && !isGroup && (
            <button
              type="button"
              onClick={onStartCall}
              disabled={callBusy && !callActiveInThisRoom}
              title={
                callActiveInThisRoom
                  ? 'Вернуться в звонок'
                  : callBusy
                    ? (callDisabledReason ?? 'Идёт другой звонок')
                    : undefined
              }
              aria-label={callActiveInThisRoom ? 'Вернуться в звонок' : 'Аудиозвонок'}
              data-testid="start-call-button"
              className={`min-w-11 min-h-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                callActiveInThisRoom
                  ? 'bg-online/15 text-online hover:bg-online/25'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-elevated active:bg-surface'
              }`}
            >
              <PhoneIcon className="w-5 h-5" />
            </button>
          )}

          {onToggleSearch && (
            <button
              type="button"
              onClick={onToggleSearch}
              aria-label="Поиск по чату"
              aria-pressed={searchOpen}
              data-testid="toggle-search-button"
              className={`min-w-11 min-h-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                searchOpen
                  ? 'bg-accent-soft text-accent-text'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-elevated'
              }`}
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
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </button>
          )}

          {onOpenChatInfo && (
            <button
              type="button"
              onClick={onOpenChatInfo}
              aria-label="Открыть панель информации о чате"
              aria-pressed={chatInfoOpen}
              data-testid="toggle-chat-info-button"
              className={`min-w-11 min-h-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                chatInfoOpen
                  ? 'bg-accent-soft text-accent-text'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-elevated'
              }`}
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
                <rect x="3" y="3" width="18" height="18" rx="3" />
                <line x1="15" y1="3" x2="15" y2="21" />
              </svg>
            </button>
          )}

          {isGroup && !onOpenChatInfo && (
            <button
              type="button"
              onClick={() => setMembersOpen((prev) => !prev)}
              aria-label="Участники группы"
              aria-expanded={membersOpen}
              className={`min-w-11 min-h-11 rounded-xl flex items-center justify-center transition-colors cursor-pointer ${
                membersOpen
                  ? 'bg-accent-soft text-accent-text'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-elevated'
              }`}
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
                <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
                <path d="M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
            </button>
          )}

          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              aria-label="Настройки"
              className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated active:bg-surface transition-colors cursor-pointer"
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
          )}
        </div>
      </div>

      {/* Expandable in-chat search bar */}
      {searchOpen && (
        <div className="px-3 pb-2.5 pt-1 flex items-center gap-1.5 border-t border-border-subtle/70 animate-pop-in">
          <div className="flex-1 min-w-0 relative">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => onSearchQueryChange?.(e.target.value)}
              placeholder="Найти в переписке…"
              aria-label="Поиск по переписке"
              autoFocus
              className="w-full h-11 px-3.5 rounded-xl bg-surface border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
          </div>

          {searchQuery.trim().length > 0 && (
            <span className="shrink-0 px-1.5 text-[12px] text-text-secondary tabular-nums">
              {searchMatchTotal > 0
                ? `${searchMatchIndex + 1} / ${searchMatchTotal}`
                : '0 / 0'}
            </span>
          )}

          <button
            type="button"
            disabled={searchMatchTotal === 0}
            onClick={onSearchPrev}
            aria-label="Предыдущее совпадение"
            className="shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated disabled:opacity-40 cursor-pointer"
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
              <polyline points="18 15 12 9 6 15" />
            </svg>
          </button>

          <button
            type="button"
            disabled={searchMatchTotal === 0}
            onClick={onSearchNext}
            aria-label="Следующее совпадение"
            className="shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated disabled:opacity-40 cursor-pointer"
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
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          <button
            type="button"
            onClick={onCloseSearch}
            aria-label="Закрыть поиск"
            className="shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
        </div>
      )}

      {/* Group members popover */}
      {isGroup && membersOpen && (
        <div className="absolute right-3 top-full mt-1.5 w-[260px] max-h-[300px] overflow-y-auto rounded-2xl bg-surface border border-border-default shadow-[0_12px_36px_rgba(0,0,0,0.6)] p-2 space-y-1 z-30 animate-pop-in">
          <div className="px-2.5 py-1.5 flex items-center justify-between border-b border-border-subtle">
            <span className="text-[12px] font-semibold text-text-secondary">
              Участники ({groupMembers.length})
            </span>
            <button
              type="button"
              onClick={() => setMembersOpen(false)}
              className="text-[12px] text-accent-text hover:underline cursor-pointer"
            >
              Закрыть
            </button>
          </div>
          {groupMembers.map((m) => (
            <div
              key={m.userId}
              className="px-2 py-1.5 rounded-xl flex items-center gap-2.5"
            >
              <Avatar
                id={m.userId}
                name={m.displayName}
                client={client}
                avatarMxc={m.avatarMxc}
                size="sm"
              />
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-text-primary truncate">
                  {m.displayName}
                </p>
                <p className="text-[11px] text-text-muted font-mono truncate">
                  {m.userId}
                </p>
              </div>
            </div>
          ))}
        </div>
      )}
    </header>
  );
}
