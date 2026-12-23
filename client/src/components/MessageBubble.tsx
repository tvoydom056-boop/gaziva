import { memo, useRef, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { TranscribeState } from '../hooks/useTimeline';
import { getGroupSenderColor } from '../lib/avatars';
import { formatMessageTime } from '../lib/groupByDate';
import {
  QUICK_REACTIONS,
  splitHighlightParts,
  type TimelineMessage,
} from '../lib/timelineAggregator';
import { downloadAndDecryptBlobUrl } from '../matrix/media';
import { Avatar } from './Avatar';
import { EncryptedImage } from './EncryptedImage';
import type { LightboxImageData } from './Lightbox';
import { VoicePlayer } from './VoicePlayer';

interface MessageBubbleProps {
  client?: MatrixClient | null;
  message: TimelineMessage;
  isFirstInSeries: boolean;
  isLastInSeries: boolean;
  isGroupChat?: boolean;
  senderAvatarMxc?: string | null;
  searchQuery?: string;
  isHighlighted?: boolean;
  isActiveSearchMatch?: boolean;
  transcribeState?: TranscribeState;
  transcribeError?: string;
  initialVoiceRate?: 1 | 1.5 | 2;
  onRetry?: (message: TimelineMessage) => void;
  onOpenRecovery?: () => void;
  onReply?: (message: TimelineMessage) => void;
  onEdit?: (message: TimelineMessage) => void;
  onDelete?: (message: TimelineMessage) => void;
  onToggleReaction?: (eventId: string, emoji: string) => void;
  onJumpToMessage?: (eventId: string) => void;
  onOpenLightbox?: (data: LightboxImageData) => void;
  onRequestTranscribe?: (message: TimelineMessage) => void;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function StatusGlyph({ status }: { status: TimelineMessage['status'] }) {
  if (!status) return null;

  if (status === 'sending') {
    return (
      <svg
        className="w-3.5 h-3.5 text-bubble-out-meta"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.1"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Отправляется"
      >
        <circle cx="12" cy="12" r="9" />
        <polyline points="12 7 12 12 15.5 14" />
      </svg>
    );
  }

  if (status === 'sent') {
    return (
      <svg
        className="w-3.5 h-3.5 text-bubble-out-meta"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Отправлено"
      >
        <polyline points="20 6 9 17 4 12" />
      </svg>
    );
  }

  if (status === 'read') {
    return (
      <svg
        className="w-4 h-3.5 text-bubble-out-read"
        viewBox="0 0 28 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-label="Прочитано"
      >
        <polyline points="18 6 7 17 2 12" />
        <polyline points="26 6 15 17 12.5 14.5" />
      </svg>
    );
  }

  return (
    <svg
      className="w-3.5 h-3.5 text-danger-text"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-label="Ошибка отправки"
    >
      <circle cx="12" cy="12" r="9" />
      <line x1="12" y1="8" x2="12" y2="12.5" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

function HighlightedText({
  text,
  query,
  isOwn,
}: {
  text: string;
  query: string;
  isOwn: boolean;
}) {
  const parts = splitHighlightParts(text, query);
  return (
    <>
      {parts.map((part, idx) =>
        part.match ? (
          <mark
            key={idx}
            className={`rounded px-0.5 ${
              isOwn
                ? 'bg-amber-300/90 text-slate-950'
                : 'bg-accent-solid/55 text-white'
            }`}
          >
            {part.text}
          </mark>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  );
}

export const MessageBubble = memo(function MessageBubble({
  client,
  message,
  isFirstInSeries,
  isLastInSeries,
  isGroupChat = false,
  senderAvatarMxc = null,
  searchQuery = '',
  isHighlighted = false,
  isActiveSearchMatch = false,
  transcribeState,
  transcribeError,
  initialVoiceRate,
  onRetry,
  onOpenRecovery,
  onReply,
  onEdit,
  onDelete,
  onToggleReaction,
  onJumpToMessage,
  onOpenLightbox,
  onRequestTranscribe,
}: MessageBubbleProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [downloadingFile, setDownloadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const longPressTimerRef = useRef<number | null>(null);

  const timeLabel = formatMessageTime(message.timestamp);
  const topSpacing = isFirstInSeries ? 'mt-[10px]' : 'mt-[3px]';
  const alignClass = message.isOwn ? 'items-end' : 'items-start';
  const rowJustify = message.isOwn ? 'justify-end' : 'justify-start';
  const tailClass = isLastInSeries
    ? message.isOwn
      ? 'rounded-br-[4px]'
      : 'rounded-bl-[4px]'
    : '';

  const widthLimit = 'max-w-[min(84%,460px)] md:max-w-[min(74%,520px)]';

  const handleTouchStart = () => {
    if (message.isDeleted || message.isUndecryptable) return;
    longPressTimerRef.current = window.setTimeout(() => {
      setMenuOpen(true);
    }, 420);
  };

  const handleTouchEnd = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  const handleCopy = () => {
    const textToCopy =
      message.kind === 'voice'
        ? message.transcript?.text || ''
        : message.body;
    if (textToCopy && navigator.clipboard) {
      void navigator.clipboard.writeText(textToCopy).catch(() => {});
    }
    setMenuOpen(false);
  };

  const handleDownloadEncryptedFile = async () => {
    if (!client || !message.media?.file || downloadingFile) return;
    setDownloadingFile(true);
    setFileError(null);
    let handle: { url: string; revoke: () => void } | null = null;
    try {
      handle = await downloadAndDecryptBlobUrl(
        client,
        message.media.file,
        message.media.mimeType,
      );
      const a = document.createElement('a');
      a.href = handle.url;
      a.download = message.media.filename || message.body || 'file';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => handle?.revoke(), 15_000);
    } catch (err) {
      handle?.revoke();
      setFileError(
        err instanceof Error ? err.message : 'Не удалось скачать файл',
      );
    } finally {
      setDownloadingFile(false);
    }
  };

  if (message.isDeleted || message.kind === 'deleted') {
    return (
      <div
        id={`msg-${message.id}`}
        className={`flex ${rowJustify} ${topSpacing} px-3 ${
          isHighlighted ? 'animate-highlight-flash' : ''
        }`}
      >
        <div
          className={`${widthLimit} px-3.5 py-2 rounded-[18px] ${tailClass} bg-surface/65 border border-border-subtle text-text-muted italic text-[14px] leading-[20px] flex items-center gap-2`}
          data-testid="message-bubble"
          data-status="deleted"
        >
          <span>Сообщение удалено</span>
          <time className="text-[11px] leading-[14px] tabular-nums not-italic text-text-muted">
            {timeLabel}
          </time>
        </div>
      </div>
    );
  }

  if (message.isUndecryptable || message.kind === 'undecryptable') {
    return (
      <div
        id={`msg-${message.id}`}
        className={`flex ${rowJustify} ${topSpacing} px-3`}
      >
        <div
          className={`${widthLimit} px-3.5 py-2.5 rounded-[18px] ${tailClass} bg-bubble-undecrypt border border-border-default text-text-secondary`}
          data-testid="message-bubble"
          data-status="undecryptable"
        >
          <div className="flex items-start gap-2">
            <svg
              className="shrink-0 w-4 h-4 text-text-muted mt-0.5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <rect x="4" y="11" width="16" height="10" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
            <div className="min-w-0">
              <p className="text-[14px] leading-[20px] text-text-secondary">
                Не удалось расшифровать сообщение
              </p>
              {onOpenRecovery && (
                <button
                  type="button"
                  onClick={onOpenRecovery}
                  className="mt-1 inline-flex items-center text-[13px] leading-[18px] font-medium text-accent-text hover:underline cursor-pointer"
                >
                  Ввести ключ восстановления в настройках
                </button>
              )}
            </div>
          </div>
          <div className="mt-1 flex items-center justify-end gap-1">
            <time className="text-[11px] leading-[14px] tabular-nums text-text-muted">
              {timeLabel}
            </time>
          </div>
        </div>
      </div>
    );
  }

  const isFailed = message.isOwn && message.status === 'failed';
  const bubbleSurface = message.isOwn
    ? 'bubble-out-surface text-bubble-out-text shadow-[0_2px_12px_rgba(0,0,0,0.28)]'
    : 'bg-bubble-in text-text-primary border border-border-subtle/90 shadow-[0_2px_10px_rgba(0,0,0,0.22)]';

  const canAct = Boolean(onReply || onEdit || onDelete || onToggleReaction);
  const reactions = message.reactions ?? [];

  return (
    <div
      id={`msg-${message.id}`}
      className={`group flex flex-col ${alignClass} ${topSpacing} px-3 rounded-xl transition-colors ${
        isHighlighted ? 'animate-highlight-flash' : ''
      } ${isActiveSearchMatch ? 'ring-1 ring-accent-text/60 bg-accent-soft/20' : ''}`}
      onContextMenu={(e) => {
        if (!canAct) return;
        e.preventDefault();
        setMenuOpen((prev) => !prev);
      }}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      onTouchMove={handleTouchEnd}
    >
      <div className={`w-full flex items-end gap-1.5 ${rowJustify}`}>
        {isGroupChat && !message.isOwn && (
          isLastInSeries ? (
            <div className="shrink-0 mb-0.5" data-testid="group-series-avatar">
              <Avatar
                id={message.senderId}
                name={message.senderName || message.senderId}
                client={client}
                avatarMxc={senderAvatarMxc}
                size="xs"
              />
            </div>
          ) : (
            <span className="w-7 shrink-0" aria-hidden="true" />
          )
        )}

        {isFailed && onRetry && (
          <button
            type="button"
            onClick={() => onRetry(message)}
            aria-label="Отправить повторно"
            title="Отправить повторно"
            className="shrink-0 min-w-11 min-h-11 rounded-full bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-white transition-colors flex items-center justify-center cursor-pointer"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" />
              <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
            </svg>
          </button>
        )}

        {/* Quick menu trigger on hover (desktop) for own messages on left */}
        {canAct && message.isOwn && (
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label="Действия с сообщением"
            className="hidden md:flex opacity-0 group-hover:opacity-100 focus-visible:opacity-100 shrink-0 w-8 h-8 rounded-full bg-surface/90 border border-border-subtle text-text-secondary hover:text-text-primary items-center justify-center transition-opacity cursor-pointer"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
        )}

        <div
          onDoubleClick={() => {
            if (onReply && !message.isDeleted && !message.isUndecryptable) {
              onReply(message);
            }
          }}
          className={`${widthLimit} px-3.5 py-2.5 rounded-[18px] ${tailClass} ${bubbleSurface} animate-msg-in`}
          data-testid="message-bubble"
          data-own={message.isOwn ? 'true' : 'false'}
          data-kind={message.kind}
          data-status={message.status ?? 'incoming'}
        >
          {/* Group sender name */}
          {isGroupChat && !message.isOwn && isFirstInSeries && message.senderName && (
            <p
              className="mb-1 text-[12px] leading-[16px] font-semibold truncate"
              style={{ color: getGroupSenderColor(message.senderId) }}
            >
              {message.senderName}
            </p>
          )}

          {/* Reply quote */}
          {message.replyTo && (
            <button
              type="button"
              onClick={() => onJumpToMessage?.(message.replyTo!.eventId)}
              className={`w-full mb-2 px-2.5 py-1.5 rounded-xl border-l-[3px] text-left transition-colors cursor-pointer ${
                message.isOwn
                  ? 'bg-black/20 hover:bg-black/30 border-white/75'
                  : 'bg-surface-elevated/85 hover:bg-surface-elevated border-accent-text'
              }`}
              data-testid="reply-quote"
            >
              <p
                className={`text-[12px] leading-[16px] font-semibold truncate ${
                  message.isOwn ? 'text-white' : 'text-accent-text'
                }`}
              >
                {message.replyTo.senderName}
              </p>
              <p
                className={`text-[12px] leading-[16px] truncate ${
                  message.isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
                }`}
              >
                {message.replyTo.body}
              </p>
            </button>
          )}

          {/* Body by message kind */}
          {message.kind === 'image' && message.media ? (
            <div className="space-y-1.5">
              <EncryptedImage
                client={client}
                media={message.media}
                caption={message.body}
                onOpenLightbox={onOpenLightbox}
              />
              {message.body && message.body !== message.media.filename && (
                <p className="text-[14px] leading-[20px] whitespace-pre-wrap break-words select-text">
                  <HighlightedText
                    text={message.body}
                    query={searchQuery}
                    isOwn={message.isOwn}
                  />
                </p>
              )}
            </div>
          ) : message.kind === 'voice' && message.media ? (
            <VoicePlayer
              client={client}
              media={message.media}
              isOwn={message.isOwn}
              transcript={message.transcript}
              transcribeState={transcribeState}
              transcribeError={transcribeError}
              initialPlaybackRate={initialVoiceRate}
              onRequestTranscribe={
                onRequestTranscribe
                  ? () => onRequestTranscribe(message)
                  : undefined
              }
            />
          ) : message.kind === 'file' && message.media ? (
            <div className="space-y-1.5 min-w-[210px]">
              <button
                type="button"
                disabled={downloadingFile}
                onClick={() => void handleDownloadEncryptedFile()}
                className={`w-full p-2.5 rounded-xl flex items-center gap-3 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                  message.isOwn
                    ? 'bg-black/20 hover:bg-black/30'
                    : 'bg-surface-elevated hover:bg-border-default/60'
                }`}
              >
                <span
                  className={`shrink-0 w-10 h-10 rounded-xl flex items-center justify-center ${
                    message.isOwn
                      ? 'bg-white/20 text-white'
                      : 'bg-accent-soft text-accent-text'
                  }`}
                >
                  <svg
                    className="w-5 h-5"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                    <polyline points="14 2 14 8 20 8" />
                  </svg>
                </span>
                <div className="min-w-0 flex-1">
                  <p className="text-[14px] leading-[19px] font-medium truncate">
                    {message.media.filename || message.body || 'Файл'}
                  </p>
                  <p
                    className={`text-[12px] leading-[16px] tabular-nums ${
                      message.isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
                    }`}
                  >
                    {downloadingFile
                      ? 'Расшифровка…'
                      : formatFileSize(message.media.size) || 'Скачать файл'}
                  </p>
                </div>
              </button>
              {fileError && (
                <p className="text-[12px] text-danger-text">{fileError}</p>
              )}
            </div>
          ) : (
            <p className="text-[15px] leading-[21px] font-normal whitespace-pre-wrap break-words select-text">
              <HighlightedText
                text={message.body}
                query={searchQuery}
                isOwn={message.isOwn}
              />
            </p>
          )}

          {/* Meta row: edited + failed + time + status */}
          <div className="mt-1 flex items-center justify-end gap-1.5">
            {message.edited && (
              <span
                className={`text-[11px] leading-[14px] ${
                  message.isOwn ? 'text-bubble-out-meta/90' : 'text-text-muted'
                }`}
              >
                изм.
              </span>
            )}
            {isFailed && (
              <span className="text-[11px] leading-[14px] font-medium text-danger-text">
                Не отправлено
              </span>
            )}
            <time
              className={`text-[11px] leading-[14px] tabular-nums ${
                message.isOwn ? 'text-bubble-out-meta' : 'text-text-secondary'
              }`}
            >
              {timeLabel}
            </time>
            {message.isOwn && <StatusGlyph status={message.status} />}
          </div>
        </div>

        {/* Quick menu trigger on hover (desktop) for incoming messages on right */}
        {canAct && !message.isOwn && (
          <button
            type="button"
            onClick={() => setMenuOpen((prev) => !prev)}
            aria-label="Действия с сообщением"
            className="hidden md:flex opacity-0 group-hover:opacity-100 focus-visible:opacity-100 shrink-0 w-8 h-8 rounded-full bg-surface/90 border border-border-subtle text-text-secondary hover:text-text-primary items-center justify-center transition-opacity cursor-pointer"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="1.7" />
              <circle cx="12" cy="12" r="1.7" />
              <circle cx="19" cy="12" r="1.7" />
            </svg>
          </button>
        )}
      </div>

      {/* Reactions bar under bubble */}
      {reactions.length > 0 && (
        <div
          className={`mt-1 flex flex-wrap gap-1 ${
            message.isOwn ? 'justify-end' : 'justify-start'
          }`}
          data-testid="reactions-row"
        >
          {reactions.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => onToggleReaction?.(message.id, r.key)}
              aria-pressed={r.reactedByMe}
              className={`h-7 px-2 rounded-full text-[12px] leading-none flex items-center gap-1 transition-colors cursor-pointer ${
                r.reactedByMe
                  ? 'bg-accent-soft border border-accent-solid text-text-primary'
                  : 'bg-surface border border-border-subtle text-text-secondary hover:bg-surface-elevated'
              }`}
            >
              <span>{r.key}</span>
              <span className="tabular-nums font-medium">{r.count}</span>
            </button>
          ))}
        </div>
      )}

      {/* Context menu + quick reactions */}
      {menuOpen && canAct && (
        <div
          className={`mt-1.5 z-30 rounded-2xl bg-surface-elevated border border-border-default shadow-[0_12px_32px_rgba(0,0,0,0.65)] p-2 space-y-2 animate-pop-in ${
            message.isOwn ? 'self-end' : 'self-start'
          }`}
          role="menu"
        >
          {onToggleReaction && (
            <div className="flex items-center gap-1 pb-1.5 border-b border-border-subtle">
              {QUICK_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  onClick={() => {
                    onToggleReaction(message.id, emoji);
                    setMenuOpen(false);
                  }}
                  className="w-9 h-9 rounded-xl hover:bg-surface flex items-center justify-center text-[18px] transition-transform hover:scale-110 cursor-pointer"
                  aria-label={`Реакция ${emoji}`}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-wrap gap-1">
            {onReply && (
              <button
                type="button"
                onClick={() => {
                  onReply(message);
                  setMenuOpen(false);
                }}
                className="min-h-10 px-3 rounded-xl text-[13px] font-medium text-text-primary hover:bg-surface cursor-pointer"
              >
                Ответить
              </button>
            )}
            {onEdit && message.isOwn && message.kind === 'text' && (
              <button
                type="button"
                onClick={() => {
                  onEdit(message);
                  setMenuOpen(false);
                }}
                className="min-h-10 px-3 rounded-xl text-[13px] font-medium text-text-primary hover:bg-surface cursor-pointer"
              >
                Изменить
              </button>
            )}
            {(message.kind === 'text' || Boolean(message.transcript?.text)) && (
              <button
                type="button"
                onClick={handleCopy}
                className="min-h-10 px-3 rounded-xl text-[13px] font-medium text-text-primary hover:bg-surface cursor-pointer"
              >
                Копировать
              </button>
            )}
            {onDelete && message.isOwn && (
              <button
                type="button"
                onClick={() => {
                  onDelete(message);
                  setMenuOpen(false);
                }}
                className="min-h-10 px-3 rounded-xl text-[13px] font-medium text-danger-text hover:bg-danger-bg cursor-pointer"
              >
                Удалить
              </button>
            )}
            <button
              type="button"
              onClick={() => setMenuOpen(false)}
              className="min-h-10 px-3 rounded-xl text-[13px] text-text-secondary hover:bg-surface cursor-pointer"
            >
              Закрыть
            </button>
          </div>
        </div>
      )}
    </div>
  );
});
