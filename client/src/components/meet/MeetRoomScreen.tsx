import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useCallDuration } from '../../hooks/useCallDuration';
import type { MeetRecording } from '../../hooks/useMeetRecording';
import type { MeetPeerView } from '../../hooks/useMeetRoom';
import type { MeetChatMessage } from '../../lib/meetApi';
import { buildMeetLink } from '../../lib/meetLinks';
import { isScreenShareSupported } from '../../lib/screenShare';
import {
  ChatBubbleIcon,
  GearIcon,
  MicIcon,
  MicOffIcon,
  PhoneIcon,
  ScreenShareIcon,
  StopScreenShareIcon,
} from '../call/CallIcons';
import { CallSettingsModal, type CallSettingsPreview } from '../call/CallSettingsModal';
import { ScreenShareStage } from '../call/ScreenShareStage';
import { MeetChatPanel } from './MeetChatPanel';
import {
  CheckIcon,
  CopyIcon,
  CrownIcon,
  InfinityIcon,
  MeetAvatar,
  MinimizeIcon,
  UsersIcon,
  VideoIcon,
  VideoOffIcon,
} from './MeetIcons';

export interface MeetRoomScreenProps {
  recording?: MeetRecording;
  code: string;
  phase: string;
  roomTitle: string;
  hostName: string;
  selfId: string;
  selfName: string;
  isHost: boolean;
  connectedAt: number | null;
  micMuted: boolean;
  micAvailable: boolean;
  micWarning: string | null;
  cameraOn: boolean;
  screenOn: boolean;
  localSpeaking: boolean;
  localAudioStream: MediaStream | null;
  localCameraStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  peers: MeetPeerView[];
  messages: MeetChatMessage[];
  unreadChatCount: number;
  chatOpen: boolean;
  endReason: string | null;
  error: string | null;
  onToggleMic: () => void;
  onToggleCamera: () => void;
  onToggleScreenshare: () => void;
  onSetChatOpen: (open: boolean) => void;
  onSendChat: (text: string) => void;
  onLeave: () => void;
  onEndRoomForAll: () => void;
  onMinimize?: () => void;
  onReconnect?: () => void;
  onExit?: () => void;
  screenShareSupported?: boolean;
  previewNow?: number;
  initialSettingsOpen?: boolean;
  settingsPreview?: CallSettingsPreview;
}

function VideoElement({
  stream,
  mirrored = false,
  label,
  className = '',
}: {
  stream: MediaStream;
  mirrored?: boolean;
  label: string;
  className?: string;
}) {
  const ref = useRef<HTMLVideoElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    void el.play().catch(() => {});
  }, [stream]);

  return (
    <video
      ref={ref}
      autoPlay
      playsInline
      muted
      aria-label={label}
      className={`w-full h-full object-cover ${mirrored ? '-scale-x-100' : ''} ${className}`}
    />
  );
}

function ParticipantTile({
  testId,
  id,
  name,
  displayLabel,
  isSelf = false,
  isHost = false,
  micMuted,
  cameraOn,
  cameraStream,
  speaking,
  connectionState,
  compact = false,
  avatarSize = 'call',
  screenPreviewStream = null,
}: {
  testId: string;
  id: string;
  name: string;
  displayLabel: string;
  isSelf?: boolean;
  isHost?: boolean;
  micMuted: boolean;
  cameraOn: boolean;
  cameraStream: MediaStream | null;
  speaking: boolean;
  connectionState?: string;
  compact?: boolean;
  avatarSize?: 'md' | 'xl' | 'call';
  screenPreviewStream?: MediaStream | null;
}) {
  const highlighted = speaking && !micMuted;
  const showCamera = cameraOn && Boolean(cameraStream);
  const showLocalScreen = !showCamera && isSelf && Boolean(screenPreviewStream);
  const isConnecting =
    !isSelf &&
    (connectionState === 'new' ||
      connectionState === 'connecting' ||
      connectionState === 'checking');
  const isDisconnected =
    !isSelf &&
    (connectionState === 'reconnecting' ||
      connectionState === 'disconnected' ||
      connectionState === 'failed');

  return (
    <div
      data-testid={testId}
      data-speaking={highlighted ? 'true' : 'false'}
      data-muted={micMuted ? 'true' : 'false'}
      role="group"
      aria-label={micMuted ? `${displayLabel}, микрофон выключен` : displayLabel}
      className={`relative overflow-hidden rounded-2xl bg-gradient-to-br from-surface-elevated via-surface to-canvas border-2 flex items-center justify-center transition-[border-color] duration-150 ease-out select-none ${
        compact
          ? 'shrink-0 w-[144px] h-[96px] md:w-full md:h-[116px]'
          : 'w-full h-full min-h-[160px]'
      } ${highlighted ? 'border-online' : 'border-border-default'}`}
    >
      {showCamera && cameraStream ? (
        <VideoElement
          stream={cameraStream}
          mirrored={isSelf}
          label={isSelf ? 'Ваша камера' : `Камера ${name}`}
        />
      ) : showLocalScreen && screenPreviewStream ? (
        <>
          <VideoElement
            stream={screenPreviewStream}
            label="Предпросмотр вашего экрана"
            className="opacity-55"
          />
          <div
            aria-hidden="true"
            className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/25 to-black/45 pointer-events-none"
          />
          <div className="relative z-10 flex flex-col items-center gap-2">
            <MeetAvatar id={id} name={name} size={compact ? 'md' : avatarSize} />
            {!compact && (
              <span className="h-6 px-2.5 rounded-full bg-black/60 border border-accent-solid/50 text-[11px] font-medium text-accent-text inline-flex items-center gap-1">
                <ScreenShareIcon className="w-3 h-3" />
                Вы показываете экран
              </span>
            )}
          </div>
        </>
      ) : (
        <div
          className={`flex flex-col items-center gap-2 transition-opacity ${
            isDisconnected ? 'opacity-50' : 'opacity-100'
          }`}
        >
          <MeetAvatar id={id} name={name} size={compact ? 'md' : avatarSize} />
        </div>
      )}

      {(isConnecting || isDisconnected) && !compact && (
        <div className="absolute top-3 left-3 h-7 px-2.5 rounded-full bg-black/60 backdrop-blur-sm border border-white/10 flex items-center gap-1.5 text-[12px] text-text-secondary">
          {isConnecting && (
            <span
              aria-hidden="true"
              className="w-3 h-3 rounded-full border-2 border-accent-solid/30 border-t-accent-solid animate-spin"
            />
          )}
          <span className={isDisconnected ? 'text-warning-text' : 'text-text-secondary'}>
            {isDisconnected ? 'Слабый сигнал…' : 'Подключение…'}
          </span>
        </div>
      )}

      <div
        data-muted={micMuted ? 'true' : 'false'}
        className={`absolute z-10 left-2.5 rounded-full bg-black/60 backdrop-blur-sm border border-white/10 flex items-center gap-1.5 max-w-[calc(100%-20px)] ${
          compact ? 'bottom-1.5 h-6 px-2' : 'bottom-2.5 h-7 px-2.5'
        }`}
      >
        {micMuted && (
          <span
            aria-label="Микрофон выключен"
            className="inline-flex items-center shrink-0"
          >
            <MicOffIcon
              className={`text-danger-text ${compact ? 'w-3 h-3' : 'w-3.5 h-3.5'}`}
              strokeWidth={2.2}
            />
          </span>
        )}
        <span
          className={`font-medium text-text-primary truncate ${
            compact ? 'text-[11px] leading-[14px]' : 'text-[13px] leading-[16px]'
          }`}
        >
          {displayLabel}
        </span>
        {isHost && (
          <span
            title="Организатор"
            aria-label="Организатор"
            className="inline-flex items-center shrink-0 text-warning-text"
          >
            <CrownIcon className={compact ? 'w-3 h-3' : 'w-3.5 h-3.5'} />
          </span>
        )}
      </div>
    </div>
  );
}

function ControlButton({
  testId,
  label,
  ariaLabel,
  onClick,
  disabled = false,
  className,
  badge,
  buttonRef,
  ariaPressed,
  children,
}: {
  testId: string;
  label: string;
  ariaLabel: string;
  onClick: () => void;
  disabled?: boolean;
  className: string;
  badge?: ReactNode;
  buttonRef?: Ref<HTMLButtonElement>;
  ariaPressed?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="w-[62px] sm:w-[70px] flex flex-col items-center gap-1">
      <div className="relative">
        <button
          ref={buttonRef}
          type="button"
          onClick={onClick}
          disabled={disabled}
          aria-label={ariaLabel}
          aria-pressed={ariaPressed}
          data-testid={testId}
          className={`w-12 h-12 sm:w-14 sm:h-14 rounded-full flex items-center justify-center border transition-[background-color,color,transform] duration-150 active:scale-95 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100 ${className}`}
        >
          {children}
        </button>
        {badge}
      </div>
      <span
        aria-hidden="true"
        className="text-[11px] sm:text-[12px] leading-[14px] text-text-secondary whitespace-nowrap"
      >
        {label}
      </span>
    </div>
  );
}

function describeEndReason(reason: string | null, error: string | null): string {
  if (error) return error;
  switch (reason) {
    case 'host_ended':
    case 'room_closed':
    case 'revoked':
      return 'Организатор завершил встречу для всех участников';
    case 'expired':
      return 'Срок действия ссылки на встречу истёк';
    case 'room_full':
      return 'В комнате достигнут лимит участников (8 человек)';
    case 'user_left':
    case 'left':
      return 'Вы покинули встречу';
    default:
      return reason || 'Встреча завершена';
  }
}

const NEUTRAL_BTN =
  'bg-surface-elevated border-border-strong text-text-primary hover:bg-border-default';

export function MeetRoomScreen({
  recording,
  code,
  phase,
  roomTitle,
  hostName,
  selfId,
  selfName,
  isHost,
  connectedAt,
  micMuted,
  micAvailable,
  micWarning,
  cameraOn,
  screenOn,
  localSpeaking,
  localAudioStream,
  localCameraStream,
  localScreenStream,
  peers,
  messages,
  unreadChatCount,
  chatOpen,
  endReason,
  error,
  onToggleMic,
  onToggleCamera,
  onToggleScreenshare,
  onSetChatOpen,
  onSendChat,
  onLeave,
  onEndRoomForAll,
  onMinimize,
  onReconnect,
  onExit,
  screenShareSupported,
  previewNow,
  initialSettingsOpen = false,
  settingsPreview,
}: MeetRoomScreenProps) {
  const [settingsOpen, setSettingsOpen] = useState(initialSettingsOpen);
  const [copied, setCopied] = useState(false);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);
  const duration = useCallDuration(connectedAt, previewNow);
  const recordingTime = useCallDuration(recording?.startedAt ?? null, previewNow);
  const recorders = peers.filter((peer) => peer.recording).map((peer) => peer.name);
  if (recording?.active) recorders.unshift('Вы');
  const saving = recording?.status === 'saving';
  const starting = recording?.status === 'starting';
  const recordingNotice = saving || recording?.error || recording?.download ? (
    <div className="flex flex-wrap justify-center gap-2 text-[13px]">
      {saving && <span role="status" className="text-text-secondary">Сохраняем MP3…</span>}
      {recording?.error && <span role="alert" className="text-warning-text">{recording.error}</span>}
      {recording?.download && (
        <a
          href={recording.download.url}
          download={recording.download.name}
          className="text-accent-text font-medium hover:underline"
        >
          Скачать MP3 ещё раз
        </a>
      )}
    </div>
  ) : null;

  const ended = phase === 'ended';
  const canShareScreen = screenShareSupported ?? isScreenShareSupported();
  const origin =
    typeof window !== 'undefined' ? window.location.origin : 'https://chat.gaziva.ru';
  const inviteLink = buildMeetLink(origin, code);
  const totalParticipants = 1 + peers.length;
  const sharingPeer = peers.find((p) => Boolean(p.screenStream)) ?? null;
  const titleText = roomTitle || 'Видеовстреча';

  useEffect(() => {
    if (ended) setSettingsOpen(false);
  }, [ended]);

  const handleCopyLink = async () => {
    try {
      await navigator.clipboard.writeText(inviteLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  if (ended) {
    return (
      <div
        data-testid="meet-room-screen"
        data-phase="ended"
        className="fixed inset-x-0 bottom-0 top-[var(--titlebar-h)] z-[70] bg-canvas md:bg-outer flex items-center justify-center p-4 pt-safe pb-safe"
      >
        <div className="w-full max-w-[420px] rounded-2xl bg-surface border border-border-default p-7 text-center space-y-5 shadow-[0_16px_48px_rgba(0,0,0,0.55)] animate-pop-in">
          <div className="space-y-1.5">
            <h2 className="text-[20px] leading-[26px] font-semibold text-text-primary">
              {titleText}
            </h2>
            <p className="text-[14px] leading-[20px] text-text-secondary">
              {describeEndReason(endReason, error)}
            </p>
            {duration && (
              <p className="text-[13px] text-text-muted tabular-nums">
                Длительность: {duration}
              </p>
            )}
          </div>

          {recordingNotice}
          <div className="flex flex-col sm:flex-row gap-2 justify-center">
            {onReconnect && (
              <button
                type="button"
                onClick={onReconnect}
                className="min-h-11 px-5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold transition-colors cursor-pointer"
              >
                Подключиться снова
              </button>
            )}
            <button
              type="button"
              disabled={saving || recording?.active}
              onClick={() => {
                if (onExit) {
                  onExit();
                } else if (typeof window !== 'undefined') {
                  window.location.href = '/';
                }
              }}
              className="min-h-11 px-5 rounded-xl bg-surface-elevated border border-border-default hover:bg-canvas text-text-primary text-[14px] font-medium transition-colors cursor-pointer"
            >
              На главную
            </button>
          </div>
        </div>
      </div>
    );
  }

  const anyCameraActive =
    (cameraOn && Boolean(localCameraStream)) ||
    peers.some((p) => p.cameraOn && Boolean(p.cameraStream));

  const gridClass =
    totalParticipants <= 2
      ? 'grid-cols-1 md:grid-cols-2'
      : totalParticipants <= 4
        ? 'grid-cols-2 grid-rows-2'
        : totalParticipants <= 6
          ? 'grid-cols-2 md:grid-cols-3'
          : 'grid-cols-2 md:grid-cols-4';

  const gridBoundsClass =
    totalParticipants <= 2
      ? anyCameraActive
        ? 'max-w-[1040px] h-full max-h-[600px] md:h-[420px] md:max-h-[460px]'
        : 'max-w-[780px] h-full max-h-[540px] md:h-[320px] md:max-h-[340px]'
      : totalParticipants <= 4
        ? 'max-w-[920px] h-full md:max-h-[620px]'
        : 'max-w-[1160px] h-full md:max-h-[720px]';

  const avatarSize: 'md' | 'xl' | 'call' = totalParticipants > 4 ? 'xl' : 'call';

  return (
    <div
      data-testid="meet-room-screen"
      data-phase={phase}
      className="fixed inset-x-0 bottom-0 top-[var(--titlebar-h)] z-[70] bg-canvas flex flex-row overflow-hidden animate-msg-in"
    >
      {/* Main call column */}
      <div className="flex-1 min-w-0 min-h-0 flex flex-col">
        {/* Header */}
        <header className="shrink-0 pt-safe border-b border-border-subtle bg-sidebar/75 backdrop-blur-sm">
          <div className="h-14 px-2 sm:px-4 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              {onMinimize && (
                <button
                  type="button"
                  onClick={onMinimize}
                  aria-label="Свернуть встречу"
                  className="shrink-0 min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
                >
                  <MinimizeIcon className="w-5 h-5" />
                </button>
              )}

              <div className="min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-[16px] leading-[20px] font-semibold text-text-primary truncate">
                    {titleText}
                  </h2>
                  <span className="hidden sm:inline-flex shrink-0 items-center gap-1 h-5 px-2 rounded-full bg-accent-soft border border-accent-solid/35 text-[11px] font-medium text-accent-text">
                    <InfinityIcon className="w-3 h-3" />
                    <span>Без ограничений</span>
                  </span>
                </div>
                <div className="flex items-center gap-2 text-[12px] leading-[16px] text-text-secondary tabular-nums">
                  <span className="inline-flex items-center gap-1">
                    <UsersIcon className="w-3.5 h-3.5" />
                    {totalParticipants}
                  </span>
                  {duration && (
                    <>
                      <span aria-hidden="true" className="text-text-muted">
                        ·
                      </span>
                      <span>{duration}</span>
                    </>
                  )}
                  {hostName && (
                    <span className="hidden md:inline text-text-muted truncate">
                      · Организатор: {hostName}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {recorders.length > 0 && (
              <span
                role="status"
                data-testid="meet-recording-indicator"
                title={recorders.join(', ')}
                className="ml-auto shrink-0 inline-flex items-center gap-1.5 rounded-full bg-danger-bg border border-danger-border px-2.5 py-1 text-[12px] font-medium text-danger-text"
              >
                <span aria-hidden="true" className="h-2 w-2 rounded-full bg-danger-solid animate-rec-pulse" />
                Идёт запись
                <span className="sr-only">: {recorders.join(', ')}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              data-testid="meet-copy-link"
              aria-label="Скопировать ссылку на встречу"
              className="shrink-0 min-h-10 h-10 px-3 rounded-xl bg-surface-elevated border border-border-default hover:bg-surface text-[13px] font-medium text-text-primary inline-flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copied ? (
                <>
                  <CheckIcon className="w-4 h-4 text-online" />
                  <span className="hidden sm:inline">Скопировано</span>
                </>
              ) : (
                <>
                  <CopyIcon className="w-4 h-4 text-accent-text" />
                  <span className="hidden sm:inline">Ссылка</span>
                </>
              )}
            </button>
          </div>
        </header>

        {/* Status banners */}
        {recordingNotice && (
          <div className="shrink-0 px-3 pt-2 text-center">{recordingNotice}</div>
        )}
        {phase === 'reconnecting' && (
          <div
            role="status"
            className="shrink-0 px-3 pt-2 flex justify-center"
          >
            <div className="px-3.5 py-1.5 rounded-full bg-warning-bg border border-warning-border text-[13px] font-medium text-warning-text">
              Переподключение… проверяем связь с участниками
            </div>
          </div>
        )}

        {micWarning && (
          <div role="status" className="shrink-0 px-3 pt-2 flex justify-center">
            <div className="max-w-[600px] px-3.5 py-2 rounded-xl bg-warning-bg border border-warning-border text-[12px] leading-[17px] text-warning-text text-center">
              {micWarning}
            </div>
          </div>
        )}

        {screenOn && localScreenStream && (
          <div className="shrink-0 px-3 pt-2 flex justify-center">
            <div className="h-8 pl-3 pr-1.5 rounded-full bg-accent-soft/85 border border-accent-solid/50 flex items-center gap-2 text-[13px]">
              <ScreenShareIcon className="w-4 h-4 text-accent-text shrink-0" />
              <span className="text-text-primary font-medium">Вы показываете экран</span>
              <button
                type="button"
                onClick={onToggleScreenshare}
                className="h-6 px-2.5 rounded-full bg-danger-bg hover:bg-danger-solid/30 border border-danger-border text-danger-text text-[12px] font-medium transition-colors cursor-pointer"
              >
                Остановить
              </button>
            </div>
          </div>
        )}

        {/* Stage */}
        <main className="flex-1 min-h-0 p-3 md:p-4 overflow-hidden flex flex-col">
          {sharingPeer && sharingPeer.screenStream ? (
            <div className="flex-1 min-h-0 flex flex-col md:flex-row gap-3">
              <ScreenShareStage
                stream={sharingPeer.screenStream}
                sharerName={sharingPeer.name}
                testId="meet-screenshare-stage"
              />
              <div className="shrink-0 flex flex-row md:flex-col gap-2 overflow-x-auto md:overflow-y-auto md:w-[196px] no-scrollbar">
                <ParticipantTile
                  compact
                  testId="meet-tile-self"
                  id={selfId || 'self'}
                  name={selfName || 'Вы'}
                  displayLabel="Вы"
                  isSelf
                  isHost={isHost}
                  micMuted={micMuted}
                  cameraOn={cameraOn}
                  cameraStream={localCameraStream}
                  speaking={localSpeaking}
                  screenPreviewStream={screenOn ? localScreenStream : null}
                />
                {peers.map((peer) => (
                  <ParticipantTile
                    key={peer.id}
                    compact
                    testId={`meet-tile-${peer.id}`}
                    id={peer.id}
                    name={peer.name}
                    displayLabel={peer.name}
                    isHost={peer.isHost}
                    micMuted={peer.micMuted}
                    cameraOn={peer.cameraOn}
                    cameraStream={peer.cameraStream}
                    speaking={peer.speaking}
                    connectionState={peer.connectionState}
                  />
                ))}
              </div>
            </div>
          ) : peers.length === 0 ? (
            <div className="flex-1 min-h-0 flex flex-col md:flex-row items-center justify-center gap-4 max-w-[920px] w-full mx-auto">
              <div className="w-full md:flex-1 h-full max-h-[340px] min-h-[220px]">
                <ParticipantTile
                  testId="meet-tile-self"
                  id={selfId || 'self'}
                  name={selfName || 'Вы'}
                  displayLabel="Вы"
                  isSelf
                  isHost={isHost}
                  micMuted={micMuted}
                  cameraOn={cameraOn}
                  cameraStream={localCameraStream}
                  speaking={localSpeaking}
                  screenPreviewStream={screenOn ? localScreenStream : null}
                />
              </div>

              <div
                data-testid="meet-waiting-card"
                className="shrink-0 w-full md:w-[300px] rounded-2xl bg-surface border border-border-default p-5 space-y-3 text-center md:text-left"
              >
                <div className="space-y-1">
                  <h3 className="text-[16px] font-semibold text-text-primary">
                    Ждём собеседника
                  </h3>
                  <p className="text-[13px] leading-[18px] text-text-secondary">
                    Отправьте ссылку друзьям — вход без регистрации прямо в браузере
                  </p>
                </div>
                <p className="font-mono text-[12px] text-text-primary bg-canvas border border-border-subtle rounded-xl px-3 py-2 break-all select-all">
                  {inviteLink}
                </p>
                <button
                  type="button"
                  onClick={() => void handleCopyLink()}
                  className="w-full min-h-11 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold inline-flex items-center justify-center gap-2 transition-colors cursor-pointer"
                >
                  {copied ? (
                    <>
                      <CheckIcon className="w-4 h-4" />
                      <span>Скопировано</span>
                    </>
                  ) : (
                    <>
                      <CopyIcon className="w-4 h-4" />
                      <span>Скопировать ссылку</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 min-h-0 flex items-center justify-center">
              <div
                className={`grid ${gridClass} ${gridBoundsClass} gap-2.5 md:gap-4 w-full mx-auto`}
              >
                {peers.map((peer) => (
                  <ParticipantTile
                    key={peer.id}
                    testId={`meet-tile-${peer.id}`}
                    id={peer.id}
                    name={peer.name}
                    displayLabel={peer.name}
                    isHost={peer.isHost}
                    micMuted={peer.micMuted}
                    cameraOn={peer.cameraOn}
                    cameraStream={peer.cameraStream}
                    speaking={peer.speaking}
                    connectionState={peer.connectionState}
                    avatarSize={avatarSize}
                  />
                ))}
                <ParticipantTile
                  testId="meet-tile-self"
                  id={selfId || 'self'}
                  name={selfName || 'Вы'}
                  displayLabel="Вы"
                  isSelf
                  isHost={isHost}
                  micMuted={micMuted}
                  cameraOn={cameraOn}
                  cameraStream={localCameraStream}
                  speaking={localSpeaking}
                  avatarSize={avatarSize}
                  screenPreviewStream={screenOn ? localScreenStream : null}
                />
              </div>
            </div>
          )}
        </main>

        {/* Bottom control bar */}
        <footer className="shrink-0 pt-2.5 px-2 call-bar-pb border-t border-border-subtle bg-sidebar/60 backdrop-blur-sm">
          <div className="flex items-start justify-center gap-1.5 sm:gap-3 md:gap-5 flex-wrap">
            <ControlButton
              testId="meet-mic-button"
              label={micAvailable ? 'Микрофон' : 'Слушатель'}
              ariaLabel={
                !micAvailable
                  ? 'Микрофон недоступен'
                  : micMuted
                    ? 'Включить микрофон'
                    : 'Выключить микрофон'
              }
              onClick={onToggleMic}
              ariaPressed={!micMuted}
              className={
                micMuted
                  ? 'bg-text-primary text-canvas border-transparent hover:bg-white'
                  : NEUTRAL_BTN
              }
            >
              {micMuted ? <MicOffIcon className="w-5 h-5 sm:w-6 sm:h-6" /> : <MicIcon className="w-5 h-5 sm:w-6 sm:h-6" />}
            </ControlButton>

            <ControlButton
              testId="meet-camera-button"
              label="Камера"
              ariaLabel={cameraOn ? 'Выключить камеру' : 'Включить камеру'}
              onClick={onToggleCamera}
              ariaPressed={cameraOn}
              className={
                cameraOn
                  ? 'bg-accent-soft text-accent-text border-accent-solid hover:bg-accent-soft/80'
                  : NEUTRAL_BTN
              }
            >
              {cameraOn ? (
                <VideoIcon className="w-5 h-5 sm:w-6 sm:h-6" />
              ) : (
                <VideoOffIcon className="w-5 h-5 sm:w-6 sm:h-6" />
              )}
            </ControlButton>

            {canShareScreen && (
              <ControlButton
                testId="meet-screenshare-button"
                label={screenOn ? 'Стоп' : 'Экран'}
                ariaLabel={
                  screenOn ? 'Остановить демонстрацию экрана' : 'Показать экран'
                }
                onClick={onToggleScreenshare}
                ariaPressed={screenOn}
                className={
                  screenOn
                    ? 'bg-accent-soft text-accent-text border-accent-solid hover:bg-accent-soft/80'
                    : NEUTRAL_BTN
                }
              >
                {screenOn ? (
                  <StopScreenShareIcon className="w-5 h-5 sm:w-6 sm:h-6" />
                ) : (
                  <ScreenShareIcon className="w-5 h-5 sm:w-6 sm:h-6" />
                )}
              </ControlButton>
            )}

            <ControlButton
              testId="meet-chat-button"
              label="Чат"
              ariaLabel={chatOpen ? 'Закрыть чат встречи' : 'Открыть чат встречи'}
              onClick={() => onSetChatOpen(!chatOpen)}
              ariaPressed={chatOpen}
              className={
                chatOpen
                  ? 'bg-accent-soft text-accent-text border-accent-solid'
                  : NEUTRAL_BTN
              }
              badge={
                unreadChatCount > 0 && !chatOpen ? (
                  <span
                    data-testid="meet-chat-badge"
                    className="pointer-events-none absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-accent-solid text-white text-[11px] font-semibold flex items-center justify-center tabular-nums"
                  >
                    {unreadChatCount > 99 ? '99+' : unreadChatCount}
                  </span>
                ) : null
              }
            >
              <ChatBubbleIcon className="w-5 h-5 sm:w-6 sm:h-6" />
            </ControlButton>

            <ControlButton
              testId="meet-record-button"
              label={recordingTime ?? (saving ? 'Сохраняем…' : starting ? 'Запуск…' : 'Запись MP3')}
              ariaLabel={recording?.active ? 'Остановить запись и скачать MP3' : 'Записать разговор в MP3'}
              ariaPressed={recording?.active ?? false}
              disabled={!recording || starting || saving || (!recording.active && phase !== 'connected')}
              onClick={() => recording?.toggle()}
              className={recording?.active
                ? 'bg-danger-bg border-danger-text text-danger-text hover:bg-danger-solid/25'
                : NEUTRAL_BTN}
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="w-5 h-5 sm:w-6 sm:h-6" fill="currentColor">
                <circle cx="12" cy="12" r="9.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
                {recording?.active
                  ? <rect x="8" y="8" width="8" height="8" rx="1" />
                  : <circle cx="12" cy="12" r="5" className="text-danger-text" />}
              </svg>
            </ControlButton>

            <ControlButton
              testId="meet-settings-button"
              label="Настройки"
              ariaLabel="Настройки звука"
              buttonRef={settingsBtnRef}
              onClick={() => setSettingsOpen(true)}
              className={
                settingsOpen
                  ? 'bg-accent-soft text-accent-text border-accent-solid'
                  : NEUTRAL_BTN
              }
            >
              <GearIcon className="w-5 h-5 sm:w-6 sm:h-6" />
            </ControlButton>

            <ControlButton
              testId="meet-hangup-button"
              label="Выйти"
              ariaLabel="Покинуть встречу"
              onClick={onLeave}
              className="bg-danger-solid border-transparent text-white hover:bg-danger-hover active:bg-danger-active"
            >
              <PhoneIcon className="w-5 h-5 sm:w-6 sm:h-6 rotate-[135deg]" filled strokeWidth={2} />
            </ControlButton>

            {isHost && (
              <div className="flex h-12 sm:h-14 items-center sm:ml-1">
                <button
                  type="button"
                  onClick={onEndRoomForAll}
                  data-testid="meet-end-all-button"
                  className="min-h-10 h-10 px-3 rounded-xl bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-white text-[12px] font-medium transition-colors cursor-pointer whitespace-nowrap"
                >
                  Завершить для всех
                </button>
              </div>
            )}
          </div>
        </footer>
      </div>

      {/* Slide-over chat panel */}
      <MeetChatPanel
        open={chatOpen}
        messages={messages}
        selfId={selfId}
        onClose={() => onSetChatOpen(false)}
        onSend={onSendChat}
      />

      <CallSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        inCall
        liveStream={localAudioStream}
        returnFocusRef={settingsBtnRef}
        preview={settingsPreview}
      />
    </div>
  );
}

export default MeetRoomScreen;
