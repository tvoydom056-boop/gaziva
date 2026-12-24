import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { ActiveCallView } from '../../hooks/useCall';
import { useCallDuration } from '../../hooks/useCallDuration';
import { describeCallPhase } from '../../lib/callUtils';
import { isScreenShareSupported } from '../../lib/screenShare';
import { Avatar } from '../Avatar';
import { CallSettingsModal, type CallSettingsPreview } from './CallSettingsModal';
import {
  BackArrowIcon,
  ChatBubbleIcon,
  GearIcon,
  MicIcon,
  MicOffIcon,
  PhoneIcon,
  ScreenShareIcon,
  StopScreenShareIcon,
} from './CallIcons';
import { ScreenShareStage } from './ScreenShareStage';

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
  onToggleScreenshare?: () => void;
  onHangup: () => void;
  /** Свернуть звонок и вернуться к списку чатов / прежнему экрану (разговор продолжается) */
  onMinimizeToChats?: () => void;
  /** Свернуть звонок и открыть чат именно с собеседником звонка (разговор продолжается) */
  onOpenCallChat?: () => void;
  /** Переопределение проверки поддержки показа экрана (для превью и тестов) */
  screenShareSupported?: boolean;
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

function LocalScreenPreview({ stream }: { stream: MediaStream }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }
    void video.play().catch(() => {});
  }, [stream]);

  return (
    <>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        data-testid="call-local-screen-preview"
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover opacity-60 pointer-events-none"
      />
      <div
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-t from-black/65 via-black/25 to-black/45 pointer-events-none"
      />
    </>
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
  compact = false,
  screenPreviewStream = null,
  screenBadge,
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
  compact?: boolean;
  screenPreviewStream?: MediaStream | null;
  screenBadge?: string;
}) {
  const highlighted = speaking && !micMuted && !ringing;
  const sizeClass = compact
    ? 'flex-1 h-[96px] pb-5 md:flex-none md:w-[168px] md:h-[108px] md:pb-5'
    : 'flex-1 min-h-0 w-full md:max-w-[520px] md:h-full md:max-h-[400px] md:min-h-[240px]';

  return (
    <div
      data-testid={testId}
      data-speaking={highlighted ? 'true' : 'false'}
      aria-label={micMuted ? `${label}, микрофон выключен` : label}
      role="group"
      className={`relative overflow-hidden rounded-2xl bg-surface border-2 flex items-center justify-center transition-[border-color] duration-150 ease-out ${sizeClass} ${
        highlighted ? 'border-online' : 'border-transparent'
      }`}
    >
      {screenPreviewStream && <LocalScreenPreview stream={screenPreviewStream} />}

      {screenBadge && !compact && (
        <div
          data-testid="call-local-screen-badge"
          className="absolute top-3 left-3 h-7 px-2.5 rounded-full bg-black/60 backdrop-blur-sm border border-accent-solid/50 flex items-center gap-1.5 max-w-[calc(100%-24px)]"
        >
          <ScreenShareIcon className="w-3.5 h-3.5 text-accent-text shrink-0" />
          <span className="text-[12px] leading-[16px] font-medium text-text-primary truncate">
            {screenBadge}
          </span>
        </div>
      )}

      <div
        className={`relative z-10 transition-opacity duration-150 ${dimmed ? 'opacity-50' : 'opacity-100'}`}
      >
        <RingingAvatar ringing={ringing}>
          <Avatar
            id={avatarId}
            name={name}
            client={client}
            avatarMxc={avatarMxc}
            previewAvatarUrl={previewAvatarUrl}
            size={compact ? 'md' : 'call'}
          />
        </RingingAvatar>
      </div>
      <div
        className={`absolute z-10 left-1/2 -translate-x-1/2 rounded-full bg-black/55 backdrop-blur-sm flex items-center gap-1.5 max-w-[calc(100%-16px)] ${
          compact ? 'bottom-2 h-6 px-2' : 'bottom-3 h-7 px-2.5'
        }`}
      >
        {micMuted && (
          <MicOffIcon
            className={`shrink-0 text-danger-text ${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'}`}
            strokeWidth={2.2}
          />
        )}
        <span
          className={`font-medium text-text-primary truncate ${
            compact ? 'text-[12px] leading-[15px]' : 'text-[13px] leading-[16px]'
          }`}
        >
          {label}
        </span>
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
    <div className="w-[74px] flex flex-col items-center gap-1.5">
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
      <span aria-hidden="true" className="text-[12px] leading-[16px] text-text-secondary whitespace-nowrap">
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
  onToggleScreenshare,
  onHangup,
  onMinimizeToChats,
  onOpenCallChat,
  screenShareSupported,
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
  const canShareScreen =
    (screenShareSupported ?? isScreenShareSupported()) && Boolean(onToggleScreenshare);
  const hasRemoteScreen = Boolean(call.remoteScreenStream) && !ended;
  const isLocalSharing = call.isScreensharing && !ended;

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
      className="fixed inset-x-0 bottom-0 top-[var(--titlebar-h)] z-[70] bg-canvas flex flex-col animate-msg-in focus:outline-none"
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

      {ended && call.endInfo?.hint && (
        <div className="shrink-0 flex justify-center px-4 pt-1">
          <p
            role="alert"
            data-testid="call-error-hint"
            className="max-w-[520px] rounded-xl bg-danger-bg/90 border border-danger-border px-3.5 py-2 text-center text-[13px] leading-[18px] text-danger-text"
          >
            {call.endInfo.hint}
          </p>
        </div>
      )}

      {isLocalSharing && onToggleScreenshare && (
        <div className="shrink-0 flex justify-center px-3 pt-1">
          <div
            data-testid="call-sharing-banner"
            className="h-8 pl-3 pr-1.5 rounded-full bg-accent-soft/85 border border-accent-solid/50 flex items-center gap-2 text-[13px] leading-[18px]"
          >
            <ScreenShareIcon className="w-4 h-4 text-accent-text shrink-0" />
            <span className="text-text-primary font-medium">Идёт показ экрана</span>
            <button
              type="button"
              onClick={onToggleScreenshare}
              data-testid="call-stop-screenshare-banner"
              className="h-6 px-2.5 rounded-full bg-danger-bg/90 hover:bg-danger-solid/30 border border-danger-border text-danger-text text-[12px] font-medium transition-colors cursor-pointer"
            >
              Остановить
            </button>
          </div>
        </div>
      )}

      {hasRemoteScreen && call.remoteScreenStream ? (
        <div className="flex-1 min-h-0 flex flex-col gap-2.5 px-3 pt-2 md:flex-row md:items-stretch md:gap-4 md:px-6">
          <ScreenShareStage
            stream={call.remoteScreenStream}
            sharerName={call.partnerName}
          />
          <div className="shrink-0 flex flex-row gap-2 md:flex-col md:justify-center md:gap-3">
            <CallTile
              compact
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
              compact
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
              screenPreviewStream={isLocalSharing ? call.localScreenStream : null}
            />
          </div>
        </div>
      ) : (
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
            screenPreviewStream={isLocalSharing ? call.localScreenStream : null}
            screenBadge={isLocalSharing ? 'Вы показываете экран' : undefined}
          />
        </div>
      )}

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

        {canShareScreen && onToggleScreenshare && (
          <BarButton
            testId="call-screenshare-button"
            label={isLocalSharing ? 'Стоп показ' : 'Экран'}
            ariaLabel={
              isLocalSharing ? 'Остановить демонстрацию экрана' : 'Показать экран'
            }
            onClick={onToggleScreenshare}
            disabled={call.phase !== 'connected'}
            className={
              isLocalSharing
                ? 'bg-accent-soft text-accent-text border-accent-solid hover:bg-accent-soft/80'
                : NEUTRAL_BTN
            }
            extra={{ 'aria-pressed': isLocalSharing }}
          >
            {isLocalSharing ? <StopScreenShareIcon /> : <ScreenShareIcon />}
          </BarButton>
        )}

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
