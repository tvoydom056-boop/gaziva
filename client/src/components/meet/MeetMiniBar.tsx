import { useCallDuration } from '../../hooks/useCallDuration';
import { MicIcon, MicOffIcon, PhoneIcon } from '../call/CallIcons';
import { UsersIcon } from './MeetIcons';

export interface MeetMiniBarProps {
  recording?: boolean;
  roomTitle: string;
  participantCount: number;
  connectedAt: number | null;
  micMuted: boolean;
  phase?: string;
  onExpand: () => void;
  onToggleMic: () => void;
  onHangup: () => void;
  previewNow?: number;
}

/**
 * Компактная верхняя плашка активной видеовстречи, когда организатор свернул
 * экран встречи и пользуется чатами.
 */
export function MeetMiniBar({
  recording = false,
  roomTitle,
  participantCount,
  connectedAt,
  micMuted,
  phase = 'connected',
  onExpand,
  onToggleMic,
  onHangup,
  previewNow,
}: MeetMiniBarProps) {
  const duration = useCallDuration(connectedAt, previewNow);
  const ended = phase === 'ended';
  const isWarning = phase === 'reconnecting';

  const statusText = ended
    ? 'Завершено'
    : isWarning
      ? 'Переподключение…'
      : duration ?? '00:00';

  const barBg = isWarning
    ? 'bg-warning-bg border-warning-border'
    : 'bg-[#10261d] border-online/30';

  const dotClass = isWarning
    ? 'bg-warning-text animate-rec-pulse'
    : ended
      ? 'bg-text-muted'
      : 'bg-online animate-rec-pulse';

  const statusColor = isWarning
    ? 'text-warning-text'
    : ended
      ? 'text-text-secondary'
      : 'text-online';

  return (
    <div
      role="region"
      aria-label="Активная видеовстреча"
      data-testid="meet-minibar"
      data-phase={phase}
      className={`shrink-0 pt-safe border-b z-30 ${barBg}`}
    >
      <div className="h-12 px-2 sm:px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onExpand}
          data-testid="meet-minibar-expand"
          aria-label={`Вернуться во встречу ${roomTitle}${recording ? ', идёт запись' : ''}`}
          className="flex-1 min-w-0 min-h-11 px-2 rounded-xl flex items-center gap-2.5 text-left hover:bg-white/5 active:bg-white/10 transition-colors cursor-pointer"
        >
          {recording ? (
            <span className="shrink-0 text-danger-text text-[12px] font-medium">● Запись</span>
          ) : (
            <span className="shrink-0 relative flex items-center justify-center w-6 h-6 rounded-full bg-black/25">
              <span className={`w-2.5 h-2.5 rounded-full ${dotClass}`} aria-hidden="true" />
            </span>
          )}

          <span className="min-w-0 flex items-center gap-2 truncate">
            <span className="text-[14px] leading-[18px] font-semibold text-text-primary truncate">
              {roomTitle}
            </span>
            <span aria-hidden="true" className="text-text-muted text-[12px] shrink-0">
              ·
            </span>
            <span className="shrink-0 inline-flex items-center gap-1 text-[12px] leading-[16px] text-text-secondary tabular-nums">
              <UsersIcon className="w-3.5 h-3.5" />
              {participantCount}
            </span>
            <span aria-hidden="true" className="text-text-muted text-[12px] shrink-0">
              ·
            </span>
            <span
              className={`shrink-0 text-[13px] leading-[18px] font-medium tabular-nums ${statusColor}`}
            >
              {statusText}
            </span>
          </span>

          <span className="hidden sm:inline shrink-0 ml-auto text-[12px] text-text-secondary">
            Вернуться
          </span>
        </button>

        <div className="shrink-0 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onToggleMic}
            disabled={ended}
            data-testid="meet-minibar-mic"
            aria-label={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
            className={`w-9 h-9 rounded-full flex items-center justify-center border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              micMuted
                ? 'bg-text-primary text-canvas border-transparent hover:bg-white'
                : 'bg-surface-elevated/90 text-text-primary border-border-strong hover:bg-border-default'
            }`}
          >
            {micMuted ? <MicOffIcon className="w-4 h-4" /> : <MicIcon className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={onHangup}
            data-testid="meet-minibar-hangup"
            aria-label={ended ? 'Закрыть' : 'Покинуть встречу'}
            className="w-9 h-9 rounded-full flex items-center justify-center bg-danger-solid hover:bg-danger-hover active:bg-danger-active text-white transition-colors cursor-pointer"
          >
            <PhoneIcon className="w-4 h-4 rotate-[135deg]" filled strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  );
}

export default MeetMiniBar;
