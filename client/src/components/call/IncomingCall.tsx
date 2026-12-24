import { useEffect, useId, useRef, type Ref } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { ActiveCallView } from '../../hooks/useCall';
import { Avatar } from '../Avatar';
import { PhoneIcon } from './CallIcons';
import { RingingAvatar } from './CallScreen';

interface IncomingCallProps {
  client: MatrixClient | null;
  call: ActiveCallView;
  onAccept: () => void;
  onReject: () => void;
  partnerPreviewAvatarUrl?: string | null;
}

function RoundAction({
  label,
  ariaLabel,
  className,
  onClick,
  rotate,
  buttonRef,
  testId,
}: {
  label: string;
  ariaLabel: string;
  className: string;
  onClick: () => void;
  rotate: boolean;
  buttonRef?: Ref<HTMLButtonElement>;
  testId: string;
}) {
  return (
    <div className="flex flex-col items-center gap-2">
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        aria-label={ariaLabel}
        data-testid={testId}
        className={`w-16 h-16 md:w-14 md:h-14 rounded-full flex items-center justify-center text-white transition-[background-color,transform] duration-150 active:scale-95 cursor-pointer ${className}`}
      >
        <PhoneIcon
          className={`w-7 h-7 md:w-6 md:h-6 ${rotate ? 'rotate-[135deg]' : ''}`}
          filled
          strokeWidth={2}
        />
      </button>
      <span aria-hidden="true" className="text-[13px] leading-[18px] text-text-secondary">
        {label}
      </span>
    </div>
  );
}

export function IncomingCall({
  client,
  call,
  onAccept,
  onReject,
  partnerPreviewAvatarUrl,
}: IncomingCallProps) {
  const titleId = useId();
  const descId = useId();
  const acceptRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    acceptRef.current?.focus();
  }, []);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
      data-testid="incoming-call"
      className="fixed inset-x-0 bottom-0 top-[var(--titlebar-h)] z-[70] flex items-center justify-center bg-canvas md:bg-black/75 md:backdrop-blur-sm"
    >
      <div className="w-full h-full flex flex-col items-center justify-between call-incoming-pt call-incoming-pb px-6 md:h-auto md:w-[360px] md:rounded-3xl md:bg-surface md:border md:border-border-default md:p-8 md:shadow-[0_16px_48px_rgba(0,0,0,0.65)] md:justify-start md:animate-pop-in">
        <div className="w-full flex flex-col items-center text-center">
          <RingingAvatar ringing>
            <Avatar
              id={call.partnerUserId || call.roomId}
              name={call.partnerName}
              client={client}
              avatarMxc={call.partnerAvatarMxc}
              previewAvatarUrl={partnerPreviewAvatarUrl}
              size="incoming"
            />
          </RingingAvatar>
          <h2
            id={titleId}
            className="mt-6 max-w-full text-[24px] leading-[30px] md:text-[20px] md:leading-[26px] font-semibold text-text-primary truncate"
          >
            {call.partnerName}
          </h2>
          <p id={descId} className="mt-2 text-[15px] leading-[20px] md:text-[14px] text-text-secondary">
            Входящий аудиозвонок
          </p>
        </div>

        <div className="flex justify-center gap-24 md:gap-12 md:mt-8">
          <RoundAction
            testId="incoming-reject-button"
            label="Отклонить"
            ariaLabel="Отклонить звонок"
            onClick={onReject}
            rotate
            className="bg-danger-solid hover:bg-danger-hover active:bg-danger-active"
          />
          <RoundAction
            testId="incoming-accept-button"
            label="Принять"
            ariaLabel="Принять звонок"
            onClick={onAccept}
            rotate={false}
            buttonRef={acceptRef}
            className="bg-call-accept hover:bg-call-accept-hover active:bg-call-accept-active"
          />
        </div>
      </div>
    </div>
  );
}
