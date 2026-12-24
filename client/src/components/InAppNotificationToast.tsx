import { useRef, useState, type PointerEvent } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { InAppBannerData } from '../hooks/useMessageNotifier';
import { Avatar } from './Avatar';

interface InAppNotificationToastProps {
  client?: MatrixClient | null;
  banner: InAppBannerData | null;
  onOpenRoom: (roomId: string) => void;
  onDismiss: () => void;
}

/**
 * Верхний баннер входящего сообщения из другого чата.
 * Свайп вверх скрывает, клик открывает чат.
 */
export function InAppNotificationToast({
  client,
  banner,
  onOpenRoom,
  onDismiss,
}: InAppNotificationToastProps) {
  const startYRef = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);

  if (!banner) return null;

  const handlePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    startYRef.current = e.clientY;
    setDragY(0);
  };

  const handlePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (startYRef.current === null) return;
    const dy = e.clientY - startYRef.current;
    if (dy < 0) {
      setDragY(Math.max(-72, dy));
    }
  };

  const handlePointerUp = () => {
    if (startYRef.current === null) return;
    startYRef.current = null;
    if (dragY <= -24) {
      setDragY(0);
      onDismiss();
    } else {
      setDragY(0);
    }
  };

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="in-app-notification-toast"
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      style={{ transform: dragY !== 0 ? `translateY(${dragY}px)` : undefined }}
      className="fixed top-3 left-1/2 -translate-x-1/2 z-[65] w-[min(calc(100vw-24px),400px)] pt-safe transition-transform duration-150 animate-pop-in"
    >
      <div className="rounded-2xl bg-surface-elevated/95 backdrop-blur-md border border-border-strong shadow-[0_12px_36px_rgba(0,0,0,0.55)] p-2.5 flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => {
            onOpenRoom(banner.roomId);
            onDismiss();
          }}
          className="flex-1 min-w-0 flex items-center gap-2.5 text-left cursor-pointer"
        >
          <Avatar
            id={banner.avatarId}
            name={banner.title}
            client={client}
            avatarMxc={banner.avatarMxc}
            size="sm"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <p className="text-[13.5px] leading-[18px] font-semibold text-text-primary truncate">
                {banner.title}
              </p>
              {banner.isMention && (
                <span className="shrink-0 px-1.5 py-0.2 rounded-full bg-accent-solid text-white text-[10px] font-bold">
                  @
                </span>
              )}
            </div>
            <p className="text-[12.5px] leading-[17px] text-text-secondary truncate">
              {banner.preview}
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={onDismiss}
          aria-label="Скрыть уведомление"
          className="shrink-0 w-8 h-8 rounded-lg flex items-center justify-center text-text-muted hover:text-text-primary hover:bg-surface transition-colors cursor-pointer"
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
    </div>
  );
}
