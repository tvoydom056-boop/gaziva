import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { MatrixClient } from 'matrix-js-sdk';
import type { ChatListItem } from '../matrix/rooms';
import { Avatar } from './Avatar';
import { CloseIcon } from './icons';

interface ForwardModalProps {
  open: boolean;
  client?: MatrixClient | null;
  chats: readonly ChatListItem[];
  savedRoom: ChatListItem | null;
  messageCount: number;
  onSelectTarget: (roomId: string) => Promise<void> | void;
  onClose: () => void;
}

export function ForwardModal({
  open,
  client,
  chats,
  savedRoom,
  messageCount,
  onSelectTarget,
  onClose,
}: ForwardModalProps) {
  const [query, setQuery] = useState('');
  const [busyRoomId, setBusyRoomId] = useState<string | null>(null);

  const allTargets = useMemo(() => {
    const list: ChatListItem[] = [];
    if (savedRoom) list.push(savedRoom);
    for (const c of chats) {
      if (!c.isSaved) list.push(c);
    }
    const q = query.trim().toLowerCase();
    if (!q) return list;
    return list.filter((c) => c.name.toLowerCase().includes(q));
  }, [savedRoom, chats, query]);

  if (!open || typeof document === 'undefined') return null;

  const handlePick = async (roomId: string) => {
    if (busyRoomId) return;
    setBusyRoomId(roomId);
    try {
      await onSelectTarget(roomId);
      setQuery('');
      onClose();
    } finally {
      setBusyRoomId(null);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[75] bg-black/70 backdrop-blur-xs flex items-end md:items-center justify-center md:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Переслать сообщения"
        data-testid="forward-modal"
        className="w-full md:max-w-[400px] bg-surface border border-border-default rounded-t-3xl md:rounded-2xl shadow-[0_16px_48px_rgba(0,0,0,0.65)] overflow-hidden flex flex-col max-h-[80dvh] animate-sheet-up md:animate-pop-in"
      >
        <div className="px-4 py-3 border-b border-border-subtle flex items-center justify-between gap-2">
          <h2 className="text-[15px] font-semibold text-text-primary">
            Переслать ({messageCount})
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="w-9 h-9 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
          >
            <CloseIcon className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 border-b border-border-subtle">
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск чата…"
            aria-label="Поиск чата для пересылки"
            autoFocus
            className="w-full h-10 px-3 rounded-xl bg-canvas border border-border-default text-[14px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
          />
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-2 space-y-0.5">
          {allTargets.length === 0 ? (
            <p className="py-8 text-center text-[13px] text-text-muted">
              Чаты не найдены
            </p>
          ) : (
            allTargets.map((item) => (
              <button
                key={item.roomId}
                type="button"
                disabled={busyRoomId !== null}
                onClick={() => void handlePick(item.roomId)}
                className="w-full px-2.5 py-2 rounded-xl hover:bg-surface-elevated flex items-center gap-3 text-left transition-colors cursor-pointer disabled:opacity-50"
              >
                <Avatar
                  id={item.partnerUserId || item.roomId}
                  name={item.name}
                  client={client}
                  avatarMxc={item.avatarMxc}
                  size="sm"
                  isSaved={item.isSaved}
                />
                <span className="flex-1 min-w-0 text-[14px] font-medium text-text-primary truncate">
                  {item.name}
                </span>
                {busyRoomId === item.roomId && (
                  <span className="text-[12px] text-accent-text">Отправка…</span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
