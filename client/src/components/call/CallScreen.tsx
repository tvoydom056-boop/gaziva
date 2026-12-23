import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { ActiveCallView } from '../../hooks/useCall';
import { useCallDuration } from '../../hooks/useCallDuration';
import { describeCallPhase } from '../../lib/callUtils';
import { Avatar } from '../Avatar';
import { CallSettingsModal, type CallSettingsPreview } from './CallSettingsModal';
import {
  BackArrowIcon,
  ChatBubbleIcon,
  GearIcon,
  MicIcon,
  MicOffIcon,
  PhoneIcon,
} from './CallIcons';

export interface CallSelfInfo {
  userId: string;
  name: string;
  avatarMxc: string | null;
  previewAvatarUrl?: string | null;
}

interface CallScreenProps {
  client: MatrixClient | null;
  call: ActiveCallView;
  self: CallSelfInfo;
  onToggleMic: () => void;
  onHangup: () => void;
  /** Свернуть звонок и вернуться к списку чатов / прежнему экрану (разговор продолжается) */
  onMinimizeToChats?: () => void;
  /** Свернуть звонок и открыть чат именно с собеседником звонка (разговор продолжается) */
  onOpenCallChat?: () => void;
  partnerPreviewAvatarUrl?: string | null;
  /** Для dev-превью: зафиксированное время разговора */
  previewNow?: number;
  initialSettingsOpen?: boolean;
  settingsPreview?: CallSettingsPreview;
}

function RingPulse() {
  return (
    <>
      <span aria-hidden="true" className="absolute inset-0 rounded-full bg-accent-solid/40 -z-10 animate-call-ring" />
      <span aria-hidden="true" className="absolute inset-0 rounded-full bg-accent-solid/40 -z-10 animate-call-ring-delayed" />
      <span aria-hidden="true" className="call-ring-static absolute inset-0 rounded-full ring-4 ring-accent-soft" />
    </>
  );
}

export function RingingAvatar({ children, ringing }: { children: ReactNode; ringing: boolean }) {
  return (
    <div className="relative isolate rounded-full">
      {ringing && <RingPulse />}
      {children}
    </div>
  );
}

function CallTile({
  testId,
  avatarId,
  name,
  label,
  client,
  avatarMxc,
  previewAvatarUrl,
  speaking,
  micMuted,
  ringing,
  dimmed,
}: {
  testId: string;
  avatarId: string;
  name: string;
  label: string;
  client: MatrixClient | null;
  avatarMxc: string | null;
  previewAvatarUrl?: string | null;
  speaking: boolean;
  micMuted: boolean;
  ringing: boolean;
  dimmed: boolean;
}) {
  const highlighted = speaking && !micMuted && !ringing;
  return (
    <div
      data-testid={testId}
      data-speaking={highlighted ? 'true' : 'false'}
      aria-label={micMuted ? `${label}, микрофон выключен` : label}
      role="group"
      className={`relative overflow-hidden rounded-2xl bg-surface border-2 flex items-center justify-center transition-[border-color] duration-150 ease-out flex-1 min-h-0 w-full md:max-w-[520px] md:h-full md:max-h-[400px] md:min-h-[240px] ${
        highlighted ? 'border-online' : 'border-transparent'
      }`}
    >
      <div className={`transition-opacity duration-150 ${dimmed ? 'opacity-50' : 'opacity-100'}`}>
        <RingingAvatar ringing={ringing}>
          <Avatar
            id={avatarId}
            name={name}
            client={client}
            avatarMxc={avatarMxc}
            previewAvatarUrl={previewAvatarUrl}
            size="call"
          />
        </RingingAvatar>
      </div>
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 h-7 px-2.5 rounded-full bg-black/55 backdrop-blur-sm flex items-center gap-1.5 max-w-[calc(100%-24px)]">
        {micMuted && <MicOffIcon className="shrink-0 w-3.5 h-3.5 text-danger-text" strokeWidth={2.2} />}
        <span className="text-[13px] leading-[16px] font-medium text-text-primary truncate">{label}</span>
      </div>
    </div>
  );
}

function BarButton({
  label,
  ariaLabel,
  className,
  onClick,
  children,
  buttonRef,
  extra,
  testId,
  disabled = false,
}: {
  label: string;
  ariaLabel: string;
  className: string;
  onClick: () => void;
  children: ReactNode;
  buttonRef?: Ref<HTMLButtonElement>;
  extra?: Record<string, string | boolean>;
  testId: string;
  disabled?: boolean;
}) {
  return (
    <div className="w-[72px] flex flex-col items-center gap-1.5">
      <button
        ref={buttonRef}
        type="button"
        onClick={onClick}
        disabled={disabled}
        aria-label={ariaLabel}
        data-testid={testId}
        className={`w-14 h-14 rounded-full flex items-center justify-center border transition-[background-color,color,transform] duration-150 active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100 ${className}`}
        {...extra}
      >
        {children}
      </button>
      <span aria-hidden="true" className="text-[12px] leading-[16px] text-text-secondary">
        {label}
      </span>
    </div>
  );
}

const NEUTRAL_BTN = 'bg-surface-elevated border-border-strong text-text-primary hover:bg-border-default';

export function CallScreen({
  client,
  call,
  self,
  onToggleMic,
  onHangup,
  onMinimizeToChats,
  onOpenCallChat,
  partnerPreviewAvatarUrl,
  previewNow,
  initialSettingsOpen = false,
  settingsPreview,
}: CallScreenProps) {
  const [settingsOpen, setSettingsOpen] = useState(initialSettingsOpen);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const hangupBtnRef = useRef<HTMLButtonElement | null>(null);
  const duration = useCallDuration(call.connectedAt, previewNow);
  const ended = call.phase === 'ended';

  // Фокус на контейнер диалога, чтобы случайный Enter/Space не сбросил звонок
  useEffect(() => {
    if (!initialSettingsOpen) dialogRef.current?.focus({ preventScroll: true });
  }, [initialSettingsOpen]);

  // На экране финального статуса настройки уже не нужны
  useEffect(() => {
    if (ended) setSettingsOpen(false);
  }, [ended]);

  const statusText =
    call.phase === 'ended' && call.endInfo ? call.endInfo.text : describeCallPhase(call.phase, duration);
  const statusTone =
    call.phase === 'reconnecting'
      ? 'text-warning-text'
      : call.phase === 'ended' && call.endInfo?.tone === 'danger'
        ? 'text-danger-text'
        : 'text-text-secondary';

  // Для скринридера озвучиваем смену состояния, а не каждую секунду таймера
  const srStatus =
    call.phase === 'connected' ? 'Звонок начался' : call.phase === 'ended' ? statusText : describeCallPhase(call.phase, null);

  const ringing = call.phase === 'calling';

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      role="dialog"
      aria-modal="true"
      aria-labelledby="call-title"
      data-testid="call-screen"
      data-phase={call.phase}
      className="fixed inset-0 z-[70] bg-canvas flex flex-col animate-msg-in focus:outline-none"
    >
      <div className="pt-safe shrink-0">
        <div className="relative h-14 px-24 flex flex-col items-center justify-center">
          {onMinimizeToChats && !ended && (
            <button
              type="button"
              onClick={onMinimizeToChats}
              data-testid="call-minimize-button"
              aria-label="Свернуть звонок и вернуться к чатам"
              className="absolute left-2 sm:left-3 top-1/2 -translate-y-1/2 min-h-11 px-2.5 sm:px-3 rounded-xl flex items-center gap-1 text-[14px] font-medium text-text-secondary hover:text-text-primary hover:bg-surface-elevated active:bg-surface transition-colors cursor-pointer"
            >
              <BackArrowIcon className="w-5 h-5" />
              <span>Чаты</span>
            </button>
          )}
          <h2 id="call-title" className="max-w-full text-[17px] leading-[22px] font-semibold text-text-primary truncate">
            {call.partnerName}
          </h2>
          <p
            data-testid="call-status"
            aria-hidden="true"
            className={`text-[13px] leading-[18px] tabular-nums ${statusTone}`}
          >
            {statusText}
          </p>
          <span className="sr-only" aria-live="polite">
            {srStatus}
          </span>
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col gap-2 px-3 pt-2 md:flex-row md:items-center md:justify-center md:gap-4 md:px-6">
        <CallTile
          testId="call-tile-partner"
          avatarId={call.partnerUserId || call.roomId}
          name={call.partnerName}
          label={call.partnerName}
          client={client}
          avatarMxc={call.partnerAvatarMxc}
          previewAvatarUrl={partnerPreviewAvatarUrl}
          speaking={call.remoteSpeaking}
          micMuted={call.remoteMicMuted && call.phase === 'connected'}
          ringing={ringing}
          dimmed={call.phase === 'reconnecting'}
        />
        <CallTile
          testId="call-tile-self"
          avatarId={self.userId}
          name={self.name}
          label="Вы"
          client={client}
          avatarMxc={self.avatarMxc}
          previewAvatarUrl={self.previewAvatarUrl}
          speaking={call.localSpeaking}
          micMuted={call.micMuted}
          ringing={false}
          dimmed={false}
        />
      </div>

      <div className="shrink-0 pt-4 call-bar-pb flex justify-center gap-3 sm:gap-6 md:gap-8">
        {onOpenCallChat && (
          <BarButton
            testId="call-chat-button"
            label="Чат"
            ariaLabel={`Открыть чат с ${call.partnerName}`}
            onClick={onOpenCallChat}
            disabled={ended}
            className={NEUTRAL_BTN}
          >
            <ChatBubbleIcon />
          </BarButton>
        )}

        <BarButton
          testId="call-mic-button"
          label="Микрофон"
          ariaLabel={call.micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
          onClick={onToggleMic}
          disabled={ended}
          className={
            call.micMuted
              ? 'bg-text-primary text-canvas border-transparent hover:bg-white'
              : NEUTRAL_BTN
          }
        >
          {call.micMuted ? <MicOffIcon /> : <MicIcon />}
        </BarButton>

        <BarButton
          testId="call-settings-button"
          label="Настройки"
          ariaLabel="Настройки звука"
          buttonRef={settingsBtnRef}
          onClick={() => setSettingsOpen(true)}
          disabled={ended}
          className={
            settingsOpen ? 'bg-accent-soft text-accent-text border-accent-solid' : NEUTRAL_BTN
          }
          extra={{ 'aria-haspopup': 'dialog', 'aria-expanded': settingsOpen }}
        >
          <GearIcon />
        </BarButton>

        <BarButton
          testId="call-hangup-button"
          label="Завершить"
          ariaLabel={ended ? 'Закрыть' : 'Завершить звонок'}
          buttonRef={hangupBtnRef}
          onClick={onHangup}
          className="bg-danger-solid border-transparent text-white hover:bg-danger-hover active:bg-danger-active"
        >
          <PhoneIcon className="w-6 h-6 rotate-[135deg]" filled strokeWidth={2} />
        </BarButton>
      </div>

      <CallSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        inCall={!ended}
        liveStream={call.localStream}
        returnFocusRef={ended ? hangupBtnRef : settingsBtnRef}
        preview={settingsPreview}
      />
    </div>
  );
}
