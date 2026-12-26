import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { useCallPrefs } from '../../hooks/useCallPrefs';
import {
  getMicrophoneStream,
  startLevelMeter,
  type LevelMeterHandle,
} from '../../lib/audioDevices';
import { levelToActiveSegments } from '../../lib/callUtils';
import type { MeetRoomPreview } from '../../lib/meetApi';
import { loadStoredMeetName, validateMeetDisplayName } from '../../lib/meetLinks';
import { GearIcon, MicIcon, MicOffIcon } from '../call/CallIcons';
import { CallSettingsModal } from '../call/CallSettingsModal';
import { LogoMark } from '../LogoMark';
import { InfinityIcon, MeetAvatar, UsersIcon, VideoIcon, VideoOffIcon } from './MeetIcons';

export interface MeetLobbyJoinOptions {
  displayName: string;
  micMuted: boolean;
  cameraOn: boolean;
}

export interface MeetLobbyProps {
  code: string;
  preview: MeetRoomPreview | null;
  loading: boolean;
  errorStatus?: number | null;
  errorMessage?: string | null;
  defaultName?: string;
  onJoin: (opts: MeetLobbyJoinOptions) => void;
  onRetry?: () => void;
  onBackHome?: () => void;
  /** Для PreviewHarness — отключает реальный getUserMedia */
  previewMode?: boolean;
  previewMicLevel?: number;
}

const SEGMENTS = 8;

function stopStream(stream: MediaStream | null) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // ignore
    }
  }
}

export function MeetLobby({
  code,
  preview,
  loading,
  errorStatus = null,
  errorMessage = null,
  defaultName = '',
  onJoin,
  onRetry,
  onBackHome,
  previewMode = false,
  previewMicLevel = 0.45,
}: MeetLobbyProps) {
  const prefs = useCallPrefs();
  const [name, setName] = useState(() => loadStoredMeetName() || defaultName);
  const [nameError, setNameError] = useState<string | null>(null);
  const [micMuted, setMicMuted] = useState(() => prefs.joinMuted);
  const [cameraOn, setCameraOn] = useState(false);
  const [micLevel, setMicLevel] = useState(previewMode ? previewMicLevel : 0);
  const [mediaWarning, setMediaWarning] = useState<string | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const camStreamRef = useRef<MediaStream | null>(null);
  const meterRef = useRef<LevelMeterHandle | null>(null);
  const settingsBtnRef = useRef<HTMLButtonElement | null>(null);

  const cleanupMedia = useCallback(() => {
    meterRef.current?.stop();
    meterRef.current = null;
    stopStream(micStreamRef.current);
    micStreamRef.current = null;
    stopStream(camStreamRef.current);
    camStreamRef.current = null;
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  // Обновляем дефолтное имя, если оно пришло позже (например, встроенный хост)
  useEffect(() => {
    if (!name && defaultName) {
      setName(defaultName);
    }
  }, [defaultName, name]);

  // Гарантированная очистка треков при размонтировании
  useEffect(() => {
    return () => {
      cleanupMedia();
    };
  }, [cleanupMedia]);

  // Превью микрофона + индикатор уровня
  useEffect(() => {
    if (previewMode || loading || !preview?.valid) return;
    if (micMuted) {
      meterRef.current?.stop();
      meterRef.current = null;
      stopStream(micStreamRef.current);
      micStreamRef.current = null;
      setMicLevel(0);
      return;
    }

    let cancelled = false;
    void getMicrophoneStream(prefs.micDeviceId, prefs.noiseSuppression)
      .then((stream) => {
        if (cancelled) {
          stopStream(stream);
          return;
        }
        micStreamRef.current = stream;
        setMediaWarning(null);
        meterRef.current = startLevelMeter(stream, setMicLevel);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setMicMuted(true);
        setMicLevel(0);
        setMediaWarning(
          err instanceof Error
            ? `${err.message} — можно войти в режиме слушателя`
            : 'Микрофон недоступен — можно войти в режиме слушателя',
        );
      });

    return () => {
      cancelled = true;
      meterRef.current?.stop();
      meterRef.current = null;
      stopStream(micStreamRef.current);
      micStreamRef.current = null;
    };
  }, [previewMode, loading, preview?.valid, micMuted, prefs.micDeviceId, prefs.noiseSuppression]);

  // Превью камеры
  useEffect(() => {
    if (previewMode || loading || !preview?.valid) return;
    if (!cameraOn) {
      stopStream(camStreamRef.current);
      camStreamRef.current = null;
      if (videoRef.current) videoRef.current.srcObject = null;
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      setCameraOn(false);
      setMediaWarning('Камера недоступна в этом браузере');
      return;
    }

    let cancelled = false;
    const videoEl = videoRef.current;
    void navigator.mediaDevices
      .getUserMedia({
        video: {
          facingMode: 'user',
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      })
      .then((stream) => {
        if (cancelled) {
          stopStream(stream);
          return;
        }
        camStreamRef.current = stream;
        setMediaWarning(null);
        const target = videoRef.current ?? videoEl;
        if (target) {
          target.srcObject = stream;
          void target.play().catch(() => {});
        }
      })
      .catch(() => {
        if (cancelled) return;
        setCameraOn(false);
        setMediaWarning('Не удалось включить камеру — вы войдёте с аватаром');
      });

    return () => {
      cancelled = true;
      stopStream(camStreamRef.current);
      camStreamRef.current = null;
      if (videoEl) videoEl.srcObject = null;
    };
  }, [previewMode, loading, preview?.valid, cameraOn]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const check = validateMeetDisplayName(name);
    if (!check.valid) {
      setNameError(check.error ?? 'Введите имя от 2 до 48 символов');
      return;
    }
    setNameError(null);
    // Освобождаем превью-треки перед запуском основной сессии звонка
    cleanupMedia();
    onJoin({
      displayName: check.cleaned,
      micMuted,
      cameraOn,
    });
  };

  if (loading) {
    return (
      <div className="min-h-[var(--vvh,100dvh)] w-full bg-canvas md:bg-outer flex items-center justify-center p-4 pt-safe pb-safe">
        <div className="w-full max-w-[420px] rounded-2xl bg-surface border border-border-default p-8 flex flex-col items-center gap-4 text-center shadow-[0_16px_48px_rgba(0,0,0,0.5)]">
          <LogoMark size={44} />
          <span
            aria-hidden="true"
            className="w-7 h-7 rounded-full border-2 border-accent-solid/30 border-t-accent-solid animate-spin"
          />
          <p className="text-[14px] text-text-secondary">Загружаем встречу…</p>
        </div>
      </div>
    );
  }

  if (!preview || !preview.valid || errorStatus === 404 || errorStatus === 410) {
    const title =
      errorStatus === 410
        ? 'Встреча завершена'
        : errorStatus === 404
          ? 'Ссылка не найдена'
          : 'Не удалось открыть встречу';
    const description =
      errorMessage ||
      (errorStatus === 410
        ? 'Организатор закрыл эту встречу или срок действия ссылки истёк. Попросите новую ссылку.'
        : errorStatus === 404
          ? 'Проверьте, что ссылка скопирована полностью. Возможно, она была удалена.'
          : 'Проверьте соединение с интернетом и попробуйте снова.');

    return (
      <div
        data-testid="meet-invalid-state"
        className="min-h-[var(--vvh,100dvh)] w-full bg-canvas md:bg-outer flex items-center justify-center p-4 pt-safe pb-safe"
      >
        <div className="w-full max-w-[420px] rounded-2xl bg-surface border border-border-default p-7 space-y-5 text-center shadow-[0_16px_48px_rgba(0,0,0,0.5)] animate-pop-in">
          <div className="flex flex-col items-center gap-3">
            <LogoMark size={44} />
            <div className="space-y-1.5">
              <h1 className="text-[20px] leading-[26px] font-semibold text-text-primary">
                {title}
              </h1>
              <p className="text-[14px] leading-[20px] text-text-secondary">
                {description}
              </p>
            </div>
          </div>

          <div className="flex flex-col sm:flex-row gap-2 justify-center">
            {onRetry && errorStatus !== 404 && errorStatus !== 410 && (
              <button
                type="button"
                onClick={onRetry}
                className="min-h-11 px-5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold transition-colors cursor-pointer"
              >
                Попробовать снова
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                if (onBackHome) {
                  onBackHome();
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

  const displayNameForAvatar = name.trim() || 'Гость';
  const activeSegments = micMuted ? 0 : levelToActiveSegments(previewMode ? previewMicLevel : micLevel, SEGMENTS);
  const participantNames = preview.participants.map((p) => p.name).filter(Boolean);
  const roomTitle = preview.title || 'Видеовстреча Gaziva';

  return (
    <div
      data-testid="meet-lobby"
      className="min-h-[var(--vvh,100dvh)] w-full bg-canvas md:bg-outer flex items-center justify-center px-4 py-6 pt-[calc(var(--titlebar-h)+env(safe-area-inset-top)+16px)] pb-safe overflow-y-auto"
    >
      <div className="w-full max-w-[920px] md:bg-surface md:border md:border-border-default md:rounded-3xl md:p-6 lg:p-8 md:shadow-[0_24px_64px_rgba(0,0,0,0.55)] grid grid-cols-1 md:grid-cols-[1.2fr_1fr] gap-6 md:gap-8 items-center animate-msg-in">
        {/* Left: preview video/avatar + quick controls */}
        <div className="space-y-3.5">
          <div className="relative aspect-[16/10] w-full overflow-hidden rounded-2xl bg-gradient-to-br from-surface-elevated via-surface to-canvas border border-border-default flex items-center justify-center">
            {cameraOn && !previewMode && (
              <video
                ref={videoRef}
                autoPlay
                playsInline
                muted
                aria-label="Предпросмотр вашей камеры"
                className="w-full h-full object-cover -scale-x-100"
              />
            )}

            {(!cameraOn || previewMode) && (
              <div className="flex flex-col items-center gap-3 px-4 text-center">
                <MeetAvatar
                  id={`lobby-${code}-${displayNameForAvatar}`}
                  name={displayNameForAvatar}
                  size="call"
                />
                {cameraOn && previewMode && (
                  <span className="text-[12px] text-text-secondary">
                    Камера включена (предпросмотр)
                  </span>
                )}
              </div>
            )}

            {/* Status / level pill */}
            <div className="absolute bottom-3 left-1/2 -translate-x-1/2 h-8 px-3 rounded-full bg-black/60 backdrop-blur-sm border border-white/10 flex items-center gap-2">
              {micMuted ? (
                <>
                  <MicOffIcon className="w-3.5 h-3.5 text-danger-text shrink-0" />
                  <span className="text-[12px] font-medium text-text-primary whitespace-nowrap">
                    Микрофон выкл.
                  </span>
                </>
              ) : (
                <>
                  <MicIcon className="w-3.5 h-3.5 text-online shrink-0" />
                  <div
                    role="meter"
                    aria-valuemin={0}
                    aria-valuemax={SEGMENTS}
                    aria-valuenow={activeSegments}
                    aria-label="Уровень микрофона"
                    className="flex items-center gap-0.5"
                  >
                    {Array.from({ length: SEGMENTS }, (_, i) => (
                      <span
                        key={i}
                        className={`w-1 h-3 rounded-[2px] transition-colors duration-75 ${
                          i < activeSegments ? 'bg-online' : 'bg-white/20'
                        }`}
                      />
                    ))}
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => setMicMuted((v) => !v)}
              data-testid="meet-lobby-mic-toggle"
              aria-label={micMuted ? 'Включить микрофон' : 'Выключить микрофон'}
              aria-pressed={!micMuted}
              className={`min-h-12 h-12 px-4 rounded-2xl border inline-flex items-center gap-2 text-[14px] font-medium transition-colors cursor-pointer ${
                micMuted
                  ? 'bg-text-primary text-canvas border-transparent hover:bg-white'
                  : 'bg-surface-elevated border-border-default text-text-primary hover:bg-canvas'
              }`}
            >
              {micMuted ? <MicOffIcon className="w-5 h-5" /> : <MicIcon className="w-5 h-5" />}
              <span>{micMuted ? 'Вкл. микрофон' : 'Микрофон'}</span>
            </button>

            <button
              type="button"
              onClick={() => setCameraOn((v) => !v)}
              data-testid="meet-lobby-cam-toggle"
              aria-label={cameraOn ? 'Выключить камеру' : 'Включить камеру'}
              aria-pressed={cameraOn}
              className={`min-h-12 h-12 px-4 rounded-2xl border inline-flex items-center gap-2 text-[14px] font-medium transition-colors cursor-pointer ${
                cameraOn
                  ? 'bg-accent-soft border-accent-solid text-accent-text'
                  : 'bg-surface-elevated border-border-default text-text-primary hover:bg-canvas'
              }`}
            >
              {cameraOn ? (
                <VideoIcon className="w-5 h-5" />
              ) : (
                <VideoOffIcon className="w-5 h-5" />
              )}
              <span>Камера</span>
            </button>

            <button
              ref={settingsBtnRef}
              type="button"
              onClick={() => setSettingsOpen(true)}
              data-testid="meet-lobby-settings"
              aria-label="Настройки звука"
              className="min-w-12 w-12 min-h-12 h-12 rounded-2xl bg-surface-elevated border border-border-default text-text-primary hover:bg-canvas flex items-center justify-center transition-colors cursor-pointer"
            >
              <GearIcon className="w-5 h-5" />
            </button>
          </div>

          {mediaWarning && (
            <p
              role="status"
              className="rounded-xl bg-warning-bg border border-warning-border px-3 py-2 text-[12px] leading-[17px] text-warning-text text-center"
            >
              {mediaWarning}
            </p>
          )}
        </div>

        {/* Right: room info + join form */}
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="inline-flex items-center gap-2">
                <LogoMark size={32} />
                <span className="text-[14px] font-semibold text-text-secondary">
                  Gaziva Встреча
                </span>
              </div>
              <span className="inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-accent-soft border border-accent-solid/35 text-[12px] font-medium text-accent-text">
                <InfinityIcon className="w-3.5 h-3.5" />
                <span>Без ограничений</span>
              </span>
            </div>

            <div className="space-y-1">
              <h1 className="text-[22px] leading-[28px] font-bold text-text-primary break-words">
                {roomTitle}
              </h1>
              <p className="text-[14px] leading-[20px] text-text-secondary">
                Организатор: <span className="text-text-primary font-medium">{preview.hostName}</span>
              </p>
            </div>

            <div
              data-testid="meet-lobby-participants"
              className="rounded-2xl bg-canvas border border-border-subtle px-3.5 py-2.5 flex items-start gap-2.5"
            >
              <UsersIcon className="w-4 h-4 text-accent-text shrink-0 mt-0.5" />
              <div className="min-w-0 text-[13px] leading-[18px]">
                <p className="font-medium text-text-primary tabular-nums">
                  {preview.participants.length} / {preview.maxParticipants} в комнате
                </p>
                  {preview.participants.some((p) => p.media.recording) && (
                    <p className="text-danger-text font-medium">● Идёт запись разговора</p>
                  )}
                <p className="text-text-secondary truncate">
                  {participantNames.length > 0
                    ? participantNames.join(', ')
                    : 'Вы будете первым участником'}
                </p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <label className="block space-y-1.5">
              <span className="text-[13px] font-medium text-text-secondary">
                Ваше имя
              </span>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  if (nameError) setNameError(null);
                }}
                maxLength={48}
                placeholder="Как к вам обращаться"
                autoComplete="name"
                data-testid="meet-name-input"
                className="w-full h-12 px-4 rounded-xl bg-canvas border border-border-default text-[15px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
              />
            </label>
            {nameError && (
              <p role="alert" className="text-[12px] leading-[16px] text-danger-text">
                {nameError}
              </p>
            )}
          </div>

          <div className="space-y-2.5">
            <button
              type="submit"
              data-testid="meet-join-button"
              className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-white text-[15px] font-semibold transition-colors cursor-pointer"
            >
              Подключиться к звонку
            </button>
            <p className="text-[12px] leading-[16px] text-text-muted text-center">
              Без аккаунта · голос и видео идут напрямую (P2P DTLS-SRTP)
            </p>
          </div>
        </form>
      </div>

      <CallSettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        inCall={false}
        liveStream={micStreamRef.current}
        returnFocusRef={settingsBtnRef}
      />
    </div>
  );
}

export default MeetLobby;
