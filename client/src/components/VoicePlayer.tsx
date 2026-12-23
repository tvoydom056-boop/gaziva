import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { TranscribeState } from '../hooks/useTimeline';
import type {
  MediaAttachmentMeta,
  TranscriptData,
} from '../lib/timelineAggregator';
import { WAVEFORM_BAR_COUNT } from '../lib/voiceRecorder';
import { downloadAndDecryptBlobUrl } from '../matrix/media';

// Global coordinator: starting any VoicePlayer pauses the previously active one.
let activeAudioPauseFn: (() => void) | null = null;

function registerActivePlayer(pauseFn: () => void): void {
  if (activeAudioPauseFn && activeAudioPauseFn !== pauseFn) {
    activeAudioPauseFn();
  }
  activeAudioPauseFn = pauseFn;
}

function unregisterActivePlayer(pauseFn: () => void): void {
  if (activeAudioPauseFn === pauseFn) {
    activeAudioPauseFn = null;
  }
}

function formatDurationSeconds(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

const PLAYBACK_RATES = [1, 1.5, 2] as const;

interface VoicePlayerProps {
  client?: MatrixClient | null;
  media: MediaAttachmentMeta;
  isOwn: boolean;
  transcript?: TranscriptData | null;
  transcribeState?: TranscribeState;
  transcribeError?: string;
  initialPlaybackRate?: 1 | 1.5 | 2;
  onRequestTranscribe?: () => void;
}

export function VoicePlayer({
  client,
  media,
  isOwn,
  transcript,
  transcribeState = 'idle',
  transcribeError,
  initialPlaybackRate = 1,
  onRequestTranscribe,
}: VoicePlayerProps) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [currentMs, setCurrentMs] = useState(0);
  const [durationMs, setDurationMs] = useState(media.durationMs ?? 0);
  const [rateIndex, setRateIndex] = useState<number>(() => {
    const idx = PLAYBACK_RATES.indexOf(initialPlaybackRate);
    return idx >= 0 ? idx : 0;
  });
  const [transcriptExpanded, setTranscriptExpanded] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const revokeUrlRef = useRef<(() => void) | null>(null);
  const audioUrlRef = useRef<string | null>(media.previewUrl ?? null);

  const playbackRate = PLAYBACK_RATES[rateIndex] ?? 1;

  const waveformBars = useMemo(() => {
    const src = media.waveform;
    if (!src || src.length === 0) {
      return Array.from({ length: WAVEFORM_BAR_COUNT }, (_, i) => {
        const wave = Math.sin((i / WAVEFORM_BAR_COUNT) * Math.PI * 3.5);
        return Math.round(280 + Math.abs(wave) * 580);
      });
    }
    if (src.length === WAVEFORM_BAR_COUNT) {
      return src;
    }
    const out: number[] = [];
    for (let i = 0; i < WAVEFORM_BAR_COUNT; i += 1) {
      const idx = Math.min(
        src.length - 1,
        Math.floor((i / WAVEFORM_BAR_COUNT) * src.length),
      );
      out.push(src[idx] ?? 200);
    }
    return out;
  }, [media.waveform]);

  const pauseSelf = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) {
      audio.pause();
    }
    setIsPlaying(false);
  }, []);

  useEffect(() => {
    return () => {
      unregisterActivePlayer(pauseSelf);
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current.src = '';
        audioRef.current = null;
      }
      revokeUrlRef.current?.();
      revokeUrlRef.current = null;
    };
  }, [pauseSelf]);

  const ensureAudioElement = useCallback(async (): Promise<HTMLAudioElement> => {
    if (audioRef.current && audioUrlRef.current) {
      return audioRef.current;
    }

    let url = audioUrlRef.current;
    if (!url) {
      if (!client || !media.file) {
        throw new Error('Голосовое недоступно');
      }
      setLoadingAudio(true);
      const handle = await downloadAndDecryptBlobUrl(
        client,
        media.file,
        media.mimeType,
      );
      url = handle.url;
      audioUrlRef.current = handle.url;
      revokeUrlRef.current = handle.revoke;
    }

    const audio = new Audio(url);
    audio.playbackRate = playbackRate;
    audio.onloadedmetadata = () => {
      if (Number.isFinite(audio.duration) && audio.duration > 0) {
        setDurationMs(Math.round(audio.duration * 1000));
      }
    };
    audio.ontimeupdate = () => {
      setCurrentMs(Math.round(audio.currentTime * 1000));
    };
    audio.onended = () => {
      setIsPlaying(false);
      setCurrentMs(0);
      unregisterActivePlayer(pauseSelf);
    };
    audio.onerror = () => {
      setIsPlaying(false);
      setAudioError('Не удалось воспроизвести аудио');
    };

    audioRef.current = audio;
    setLoadingAudio(false);
    return audio;
  }, [client, media.file, media.mimeType, playbackRate, pauseSelf]);

  const handleTogglePlay = async () => {
    setAudioError(null);
    if (isPlaying) {
      pauseSelf();
      unregisterActivePlayer(pauseSelf);
      return;
    }

    try {
      const audio = await ensureAudioElement();
      registerActivePlayer(pauseSelf);
      audio.playbackRate = playbackRate;
      await audio.play();
      setIsPlaying(true);
    } catch (err) {
      setLoadingAudio(false);
      setIsPlaying(false);
      setAudioError(
        err instanceof Error ? err.message : 'Ошибка воспроизведения',
      );
    }
  };

  const handleSeek = async (barIndex: number) => {
    const ratio = barIndex / Math.max(1, WAVEFORM_BAR_COUNT - 1);
    try {
      const audio = await ensureAudioElement();
      const totalSec =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : durationMs / 1000;
      if (totalSec > 0) {
        audio.currentTime = totalSec * ratio;
        setCurrentMs(Math.round(audio.currentTime * 1000));
      }
    } catch {
      // ignore seek errors before load
    }
  };

  const handleCycleRate = () => {
    const nextIdx = (rateIndex + 1) % PLAYBACK_RATES.length;
    setRateIndex(nextIdx);
    const nextRate = PLAYBACK_RATES[nextIdx] ?? 1;
    if (audioRef.current) {
      audioRef.current.playbackRate = nextRate;
    }
  };

  const progress =
    durationMs > 0 ? Math.min(1, Math.max(0, currentMs / durationMs)) : 0;
  const displayMs = isPlaying || currentMs > 0 ? currentMs : durationMs;

  const transcriptText = transcript?.text ?? '';
  const isLongTranscript = transcriptText.length > 160;
  const visibleTranscript =
    isLongTranscript && !transcriptExpanded
      ? `${transcriptText.slice(0, 160).trimEnd()}…`
      : transcriptText;

  return (
    <div className="min-w-[252px] max-w-[320px] space-y-2" data-testid="voice-player">
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          disabled={loadingAudio}
          aria-label={isPlaying ? 'Пауза' : 'Воспроизвести голосовое'}
          className={`shrink-0 w-10 h-10 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-60 ${
            isOwn
              ? 'bg-white/20 hover:bg-white/30 text-white'
              : 'bg-accent-solid hover:bg-accent-hover text-white'
          }`}
        >
          {loadingAudio ? (
            <span className="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin" />
          ) : isPlaying ? (
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <rect x="6" y="4" width="4" height="16" rx="1" />
              <rect x="14" y="4" width="4" height="16" rx="1" />
            </svg>
          ) : (
            <svg
              className="w-4 h-4 translate-x-[1px]"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <polygon points="6 4 20 12 6 20 6 4" />
            </svg>
          )}
        </button>

        <div className="flex-1 min-w-0 space-y-1">
          <div
            className="h-7 flex items-center gap-[2px]"
            role="group"
            aria-label="Волна голосового сообщения"
          >
            {waveformBars.map((val, idx) => {
              const barProgress = idx / Math.max(1, WAVEFORM_BAR_COUNT - 1);
              const filled = barProgress <= progress && (isPlaying || currentMs > 0);
              const heightPct = Math.max(18, Math.min(100, Math.round((val / 1024) * 100)));
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => void handleSeek(idx)}
                  aria-label={`Перемотать к ${Math.round(barProgress * 100)}%`}
                  className="flex-1 h-full flex items-center justify-center p-0 border-0 bg-transparent cursor-pointer group"
                >
                  <span
                    className={`block w-[3px] rounded-full transition-colors ${
                      filled
                        ? isOwn
                          ? 'bg-white'
                          : 'bg-accent-text'
                        : isOwn
                          ? 'bg-white/40 group-hover:bg-white/70'
                          : 'bg-text-muted/65 group-hover:bg-text-secondary'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2">
            <span
              className={`text-[11px] leading-[14px] tabular-nums ${
                isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
              }`}
            >
              {formatDurationSeconds(displayMs)}
            </span>

            <button
              type="button"
              onClick={handleCycleRate}
              aria-label={`Скорость воспроизведения ${playbackRate}x`}
              className={`px-2 py-0.5 rounded-full text-[11px] leading-[14px] font-semibold tabular-nums transition-colors cursor-pointer ${
                isOwn
                  ? 'bg-white/18 hover:bg-white/28 text-white'
                  : 'bg-surface-elevated hover:bg-border-default text-accent-text'
              }`}
            >
              {playbackRate}×
            </button>
          </div>
        </div>
      </div>

      {audioError && (
        <p className="text-[12px] leading-[16px] text-danger-text">{audioError}</p>
      )}

      {/* Whisper STT transcript block */}
      <div
        className={`pt-2 border-t ${
          isOwn ? 'border-white/18' : 'border-border-subtle'
        }`}
      >
        {transcribeState === 'loading' ? (
          <div className="flex items-center gap-2 text-[12px] leading-[17px]">
            <span
              className={`w-3.5 h-3.5 rounded-full border-2 animate-spin ${
                isOwn
                  ? 'border-white/35 border-t-white'
                  : 'border-accent-text/35 border-t-accent-text'
              }`}
            />
            <span className={isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'}>
              Расшифровываю…
            </span>
          </div>
        ) : transcriptText ? (
          <div className="space-y-1">
            <p
              className={`text-[13px] leading-[18px] break-words select-text ${
                isOwn ? 'text-bubble-out-text/95' : 'text-text-primary/95'
              }`}
              data-testid="voice-transcript"
            >
              {visibleTranscript}
            </p>
            {isLongTranscript && (
              <button
                type="button"
                onClick={() => setTranscriptExpanded((v) => !v)}
                className={`text-[12px] font-medium hover:underline cursor-pointer ${
                  isOwn ? 'text-bubble-out-meta' : 'text-accent-text'
                }`}
              >
                {transcriptExpanded ? 'Свернуть' : 'Развернуть'}
              </button>
            )}
          </div>
        ) : transcribeState === 'error' ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] leading-[16px] text-danger-text truncate">
              {transcribeError || 'Не удалось расшифровать'}
            </span>
            {onRequestTranscribe && (
              <button
                type="button"
                onClick={onRequestTranscribe}
                className={`shrink-0 text-[12px] font-semibold hover:underline cursor-pointer ${
                  isOwn ? 'text-white' : 'text-accent-text'
                }`}
              >
                Повторить
              </button>
            )}
          </div>
        ) : (
          onRequestTranscribe && (
            <button
              type="button"
              onClick={onRequestTranscribe}
              className={`inline-flex items-center gap-1.5 text-[12px] leading-[16px] font-medium transition-opacity hover:opacity-90 cursor-pointer ${
                isOwn ? 'text-bubble-out-meta' : 'text-accent-text'
              }`}
            >
              <span
                className={`px-1.5 py-0.5 rounded text-[11px] font-semibold ${
                  isOwn ? 'bg-white/18 text-white' : 'bg-accent-soft text-accent-text'
                }`}
              >
                Аа
              </span>
              <span>Расшифровать</span>
            </button>
          )
        )}
      </div>
    </div>
  );
}
