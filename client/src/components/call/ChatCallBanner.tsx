import type { ActiveCallView } from '../../hooks/useCall';
import { PhoneIcon } from './CallIcons';

interface ChatCallBannerProps {
  call: ActiveCallView;
  onAccept: () => void;
  onReject: () => void;
  onExpand: () => void;
}

/**
 * Живой индикатор входящего или активного звонка прямо в чате.
 */
export function ChatCallBanner({
  call,
  onAccept,
  onReject,
  onExpand,
}: ChatCallBannerProps) {
  if (call.phase === 'ended') return null;

  if (call.phase === 'incoming') {
    return (
      <div
        data-testid="chat-incoming-call-banner"
        className="shrink-0 px-3 py-2 bg-call-accept/15 border-b border-call-accept/35 flex items-center justify-between gap-2 animate-pop-in"
      >
        <button
          type="button"
          onClick={onExpand}
          className="min-w-0 flex items-center gap-2 text-left cursor-pointer"
        >
          <span className="shrink-0 w-7 h-7 rounded-full bg-call-accept text-white flex items-center justify-center animate-pulse">
            <PhoneIcon className="w-4 h-4" filled />
          </span>
          <span className="text-[13.5px] font-semibold text-text-primary truncate">
            Входящий звонок от {call.partnerName}…
          </span>
        </button>

        <div className="shrink-0 flex items-center gap-1.5">
          <button
            type="button"
            onClick={onAccept}
            className="h-9 px-3 rounded-xl bg-call-accept hover:bg-call-accept-hover text-white text-[13px] font-semibold transition-colors cursor-pointer"
          >
            Ответить
          </button>
          <button
            type="button"
            onClick={onReject}
            className="h-9 px-3 rounded-xl bg-danger-solid hover:bg-danger-hover text-white text-[13px] font-semibold transition-colors cursor-pointer"
          >
            Отклонить
          </button>
        </div>
      </div>
    );
  }

  return null;
}
