import type { ActiveCallView } from '../../hooks/useCall';
import { useCallDuration } from '../../hooks/useCallDuration';
import { describeCallPhase } from '../../lib/callUtils';
import {
  MicIcon,
  MicOffIcon,
  PhoneIcon,
  ScreenShareIcon,
  StopScreenShareIcon,
} from './CallIcons';

interface CallMiniBarProps {
  call: ActiveCallView;
  onExpand: () => void;
  onToggleMic: () => void;
  onStopScreenshare?: () => void;
  onHangup: () => void;
  previewNow?: number;
}

/**
 * Компактная верхняя плашка активного звонка, когда пользователь свернул экран
 * звонка и общается в чатах. Клик по плашке мгновенно возвращает в звонок.
 */
export function CallMiniBar({
  call,
  onExpand,
  onToggleMic,
  onStopScreenshare,
  onHangup,
  previewNow,
}: CallMiniBarProps) {
  const duration = useCallDuration(call.connectedAt, previewNow);
  const ended = call.phase === 'ended';
  const hasRemoteScreen = Boolean(call.remoteScreenStream) && !ended;
  const isLocalSharing = call.isScreensharing && !ended;
  const statusText =
    ended && call.endInfo
      ? call.endInfo.text
      : describeCallPhase(call.phase, duration);

  const isWarning = call.phase === 'reconnecting';
  const isDanger = ended && call.endInfo?.tone === 'danger';

  const barBg = isDanger
    ? 'bg-danger-bg border-danger-border'
    : isWarning
      ? 'bg-warning-bg border-warning-border'
      : 'bg-[#10261d] border-online/30';

  const dotClass = isDanger
    ? 'bg-danger-solid'
    : isWarning
      ? 'bg-warning-text animate-rec-pulse'
      : 'bg-online animate-rec-pulse';

  const statusColor = isDanger
    ? 'text-danger-text'
    : isWarning
      ? 'text-warning-text'
      : 'text-online';

  return (
    <div
      role="region"
      aria-label="Активный звонок"
      data-testid="call-minibar"
      data-phase={call.phase}
      className={`shrink-0 pt-safe border-b z-30 ${barBg}`}
    >
      <div className="h-12 px-2 sm:px-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onExpand}
          data-testid="call-minibar-expand"
          aria-label={`Вернуться в звонок с ${call.partnerName}`}
          className="flex-1 min-w-0 h-10 px-2 rounded-xl flex items-center gap-2.5 text-left hover:bg-white/5 active:bg-white/10 transition-colors cursor-pointer"
        >
          <span className="shrink-0 relative flex items-center justify-center w-6 h-6 rounded-full bg-black/25">
            <span className={`w-2.5 h-2.5 rounded-full ${dotClass}`} aria-hidden="true" />
          </span>

          <span className="min-w-0 flex items-center gap-2 truncate">
            <span className="text-[14px] leading-[18px] font-semibold text-text-primary truncate">
              {call.partnerName}
            </span>
            <span
              aria-hidden="true"
              className="text-text-muted text-[12px] shrink-0"
            >
              ·
            </span>
            <span
              data-testid="call-minibar-status"
              className={`shrink-0 text-[13px] leading-[18px] font-medium tabular-nums ${statusColor}`}
            >
              {statusText}
            </span>
          </span>

          {hasRemoteScreen ? (
            <span
              data-testid="call-minibar-remote-screen"
              className="shrink-0 ml-auto inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full bg-accent-soft border border-accent-solid/50 text-[12px] leading-[16px] font-medium text-accent-text"
            >
              <ScreenShareIcon className="w-3.5 h-3.5 shrink-0" />
              <span className="hidden sm:inline">показывает экран ·</span>
              <span>Смотреть</span>
            </span>
          ) : (
            <span className="hidden sm:inline shrink-0 ml-auto text-[12px] text-text-secondary">
              Вернуться в звонок
            </span>
          )}
        </button>

        <div className="shrink-0 flex items-center gap-1.5">
          {isLocalSharing && onStopScreenshare && (
            <button
              type="button"
              onClick={onStopScreenshare}
              data-testid="call-minibar-stop-screen"
              aria-label="Остановить демонстрацию экрана"
              className="h-9 px-2.5 sm:px-3 rounded-full flex items-center gap-1.5 bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid/25 text-[12px] font-medium transition-colors cursor-pointer shrink-0"
            >
              <StopScreenShareIcon className="w-4 h-4 shrink-0" />
              <span>Стоп показ</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleMic}
            disabled={ended}
            data-testid="call-minibar-mic"
            aria-label={call.micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
            className={`w-9 h-9 rounded-full flex items-center justify-center border transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              call.micMuted
                ? 'bg-text-primary text-canvas border-transparent hover:bg-white'
                : 'bg-surface-elevated/90 text-text-primary border-border-strong hover:bg-border-default'
            }`}
          >
            {call.micMuted ? (
              <MicOffIcon className="w-4 h-4" />
            ) : (
              <MicIcon className="w-4 h-4" />
            )}
          </button>

          <button
            type="button"
            onClick={onHangup}
            data-testid="call-minibar-hangup"
            aria-label={ended ? 'Закрыть' : 'Завершить звонок'}
            className="w-9 h-9 rounded-full flex items-center justify-center bg-danger-solid hover:bg-danger-hover active:bg-danger-active text-white transition-colors cursor-pointer"
          >
            <PhoneIcon className="w-4 h-4 rotate-[135deg]" filled strokeWidth={2} />
          </button>
        </div>
      </div>
    </div>
  );
}
