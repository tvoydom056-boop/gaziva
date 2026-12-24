import { formatMessageTime } from '../../lib/groupByDate';
import {
  formatCallRecordDuration,
  formatCallRecordLabel,
  type TimelineMessage,
} from '../../lib/timelineAggregator';
import { PhoneIcon } from './CallIcons';

interface CallRecordBubbleProps {
  message: TimelineMessage;
  onCallBack?: () => void;
}

export function CallRecordBubble({
  message,
  onCallBack,
}: CallRecordBubbleProps) {
  const call = message.call;
  if (!call) return null;

  const isAlertOutcome =
    call.outcome === 'missed' ||
    call.outcome === 'declined' ||
    call.outcome === 'busy' ||
    call.outcome === 'failed';
  const label = formatCallRecordLabel(call);
  const durationLabel = formatCallRecordDuration(call.durationMs);
  const timeLabel = formatMessageTime(message.timestamp);
  const rowJustify = message.isOwn ? 'justify-end' : 'justify-start';
  const bubbleBg = message.isOwn
    ? 'bubble-out-surface text-bubble-out-text'
    : 'bg-bubble-in text-text-primary';

  return (
    <div
      id={`msg-${message.id}`}
      className={`flex ${rowJustify} mt-[8px] px-3 sm:px-5`}
      data-testid="call-record-bubble"
      data-outcome={call.outcome}
      data-direction={call.direction}
    >
      <div
        className={`max-w-[min(85%,340px)] px-3.5 py-2.5 rounded-[14px] ${bubbleBg} flex items-center gap-3 animate-msg-in`}
      >
        <div
          className={`shrink-0 w-10 h-10 rounded-full flex items-center justify-center ${
            isAlertOutcome
              ? 'bg-danger-solid/20 text-danger-text'
              : message.isOwn
                ? 'bg-white/14 text-white'
                : 'bg-accent-soft text-accent-text'
          }`}
        >
          <PhoneIcon className="w-5 h-5" />
        </div>

        <div className="min-w-0 flex-1">
          <p
            className={`text-[14px] leading-[19px] font-semibold truncate ${
              isAlertOutcome ? 'text-danger-text' : ''
            }`}
          >
            {label}
          </p>
          <div
            className={`mt-0.5 flex items-center gap-1.5 text-[12px] leading-[16px] tabular-nums ${
              message.isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
            }`}
          >
            <span aria-hidden="true">
              {call.direction === 'incoming' ? '↙' : '↗'}
            </span>
            <span>
              {durationLabel ? `${durationLabel} · ${timeLabel}` : timeLabel}
            </span>
          </div>
        </div>

        {onCallBack && (
          <button
            type="button"
            onClick={onCallBack}
            aria-label="Перезвонить"
            title="Перезвонить"
            className={`shrink-0 h-9 px-2.5 rounded-xl text-[12px] font-semibold transition-colors cursor-pointer ${
              message.isOwn
                ? 'bg-white/15 hover:bg-white/25 text-white'
                : 'bg-accent-soft hover:bg-accent-solid/30 text-accent-text'
            }`}
          >
            Перезвонить
          </button>
        )}
      </div>
    </div>
  );
}
