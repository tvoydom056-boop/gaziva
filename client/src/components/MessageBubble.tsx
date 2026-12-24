import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type TouchEvent as ReactTouchEvent,
} from 'react';
import { createPortal } from 'react-dom';
import type { MatrixClient } from 'matrix-js-sdk';
import type { TranscribeState } from '../hooks/useTimeline';
import { getGroupSenderColor } from '../lib/avatars';
import { countEmojiOnly } from '../lib/emoji';
import { formatMessageTime } from '../lib/groupByDate';
import { splitLinks } from '../lib/linkify';
import {
  QUICK_REACTIONS,
  splitHighlightParts,
  type TimelineMessage,
} from '../lib/timelineAggregator';
import { vibrateOnce } from '../lib/vibration';
import { downloadAndDecryptBlobUrl } from '../matrix/media';
import { Avatar } from './Avatar';
import { CallRecordBubble } from './call/CallRecordBubble';
import { EncryptedImage } from './EncryptedImage';
import {
  CheckSquareIcon,
  CopyIcon,
  EditIcon,
  ForwardIcon,
  PinIcon,
  QuoteIcon,
  ReplyIcon,
  TrashIcon,
} from './icons';
import type { LightboxImageData } from './Lightbox';
import { VoicePlayer } from './VoicePlayer';

const EXTRA_REACTIONS = ['🔥', '😂', '🗿', '👀', '👏', '🤯'] as const;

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
  autoPlayVoice?: boolean;
  isPinned?: boolean;
  selectionMode?: boolean;
  isSelected?: boolean;
  onToggleSelect?: (messageId: string) => void;
  onStartSelect?: (message: TimelineMessage) => void;
  onForward?: (message: TimelineMessage) => void;
  onTogglePin?: (eventId: string) => void;
  onReplyWithQuote?: (message: TimelineMessage, quoteText: string) => void;
  onVoiceEnded?: (messageId: string) => void;
  onCallBack?: () => void;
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

interface MenuCoords {
  x: number;
  y: number;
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
        className="w-3.5 h-3 text-bubble-out-meta"
        viewBox="0 0 14 11"
        fill="none"
        aria-label="Отправлено"
      >
        <path
          d="M1.5 5.5L5 9L12.5 1.5"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  if (status === 'read') {
    return (
      <svg
        className="w-4 h-3 text-bubble-out-read"
        viewBox="0 0 16 11"
        fill="none"
        aria-label="Прочитано"
      >
        <path
          d="M1 5.5L4.5 9L11 1.5"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <path
          d="M5.5 5.5L9 9L15.5 1.5"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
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

const MENTION_TOKEN_REGEX = /(@[\p{L}\p{N}._-]+)/gu;

function HighlightedText({
  text,
  query,
  isOwn,
}: {
  text: string;
  query: string;
  isOwn: boolean;
}) {
  const renderWithMentions = (segment: string, keyPrefix: string) => {
    if (!segment.includes('@')) return segment;
    const tokens = segment.split(MENTION_TOKEN_REGEX);
    return tokens.map((tok, i) =>
      tok.startsWith('@') && tok.length > 1 ? (
        <span
          key={`${keyPrefix}-m-${i}`}
          className={`font-semibold rounded px-0.5 ${
            isOwn
              ? 'bg-white/15 text-white'
              : 'bg-accent-soft text-accent-text'
          }`}
        >
          {tok}
        </span>
      ) : (
        <span key={`${keyPrefix}-t-${i}`}>{tok}</span>
      ),
    );
  };

  const renderWithSearch = (segment: string, keyPrefix: string) => {
    const parts = splitHighlightParts(segment, query);
    return parts.map((part, idx) =>
      part.match ? (
        <mark
          key={`${keyPrefix}-s-${idx}`}
          className={`rounded px-0.5 ${
            isOwn
              ? 'bg-amber-300/90 text-slate-950'
              : 'bg-accent-solid/55 text-white'
          }`}
        >
          {part.text}
        </mark>
      ) : (
        <span key={`${keyPrefix}-p-${idx}`}>
          {renderWithMentions(part.text, `${keyPrefix}-${idx}`)}
        </span>
      ),
    );
  };

  const linkParts = splitLinks(text);
  return (
    <>
      {linkParts.map((part, idx) =>
        part.kind === 'link' ? (
          <a
            key={`l-${idx}`}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className={`underline underline-offset-2 break-all ${
              isOwn
                ? 'text-white decoration-white/70 hover:decoration-white'
                : 'text-accent-text decoration-accent-text/70 hover:decoration-accent-text'
            }`}
          >
            {part.text}
          </a>
        ) : (
          <span key={`txt-${idx}`}>{renderWithSearch(part.text, `txt-${idx}`)}</span>
        ),
      )}
    </>
  );
}

function computeSeriesCorners(
  isOwn: boolean,
  isFirst: boolean,
  isLast: boolean,
): string {
  const classes = ['rounded-[14px]'];
  if (isOwn) {
    if (!isFirst) classes.push('rounded-tr-[5px]');
    if (!isLast) classes.push('rounded-br-[5px]');
    else classes.push('rounded-br-[4px]');
  } else {
    if (!isFirst) classes.push('rounded-tl-[5px]');
    if (!isLast) classes.push('rounded-bl-[5px]');
    else classes.push('rounded-bl-[4px]');
  }
  return classes.join(' ');
}

function clampMenuCoords(x: number, y: number): MenuCoords {
  if (typeof window === 'undefined') return { x, y };
  const menuW = 246;
  const menuH = 290;
  const pad = 12;
  const clampedX = Math.max(pad, Math.min(x, window.innerWidth - menuW - pad));
  const clampedY = Math.max(pad, Math.min(y, window.innerHeight - menuH - pad));
  return { x: clampedX, y: clampedY };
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
  autoPlayVoice = false,
  isPinned = false,
  selectionMode = false,
  isSelected = false,
  onToggleSelect,
  onStartSelect,
  onForward,
  onTogglePin,
  onReplyWithQuote,
  onVoiceEnded,
  onCallBack,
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
  const [menuPos, setMenuPos] = useState<MenuCoords | null>(null);
  const [selectedQuote, setSelectedQuote] = useState<string>('');
  const [showMoreReactions, setShowMoreReactions] = useState(false);
  const [downloadingFile, setDownloadingFile] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [swipeDx, setSwipeDx] = useState(0);
  const longPressTimerRef = useRef<number | null>(null);
  const touchStartRef = useRef<{ x: number; y: number; swiping: boolean } | null>(null);
  const lastTapAtRef = useRef<number>(0);
  const lastTouchEndAtRef = useRef<number>(0);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  const timeLabel = formatMessageTime(message.timestamp);
  const topSpacing = isFirstInSeries ? 'mt-[8px]' : 'mt-[2px]';
  const alignClass = message.isOwn ? 'items-end' : 'items-start';
  const rowJustify = message.isOwn ? 'justify-end' : 'justify-start';
  const cornersClass = computeSeriesCorners(
    message.isOwn,
    isFirstInSeries,
    isLastInSeries,
  );
  const widthLimit = 'max-w-[min(85%,460px)] md:max-w-[min(72%,490px)]';

  const closeMenu = useCallback(() => {
    setMenuPos(null);
    setShowMoreReactions(false);
  }, []);

  useEffect(() => {
    if (!menuPos) return;
    const openedAt = performance.now();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    const onScroll = () => {
      if (performance.now() - openedAt < 150) return;
      closeMenu();
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('scroll', onScroll, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('scroll', onScroll, true);
    };
  }, [menuPos, closeMenu]);

  // Measure actual rendered context menu + reaction pill and clamp inside viewport
  useLayoutEffect(() => {
    if (!menuPos || !menuContainerRef.current || typeof window === 'undefined') return;
    const rect = menuContainerRef.current.getBoundingClientRect();
    const pad = 12;
    let nextX = menuPos.x;
    let nextY = menuPos.y;
    if (rect.right > window.innerWidth - pad) {
      nextX = Math.max(pad, menuPos.x - (rect.right - (window.innerWidth - pad)));
    }
    if (rect.bottom > window.innerHeight - pad) {
      nextY = Math.max(pad, menuPos.y - (rect.bottom - (window.innerHeight - pad)));
    }
    if (Math.abs(nextX - menuPos.x) > 1 || Math.abs(nextY - menuPos.y) > 1) {
      setMenuPos({ x: nextX, y: nextY });
    }
  }, [menuPos, showMoreReactions]);

  const openMenuAt = (clientX: number, clientY: number) => {
    const sel =
      typeof window !== 'undefined'
        ? window.getSelection()?.toString().trim() ?? ''
        : '';
    setSelectedQuote(
      sel.length > 0 && message.body.includes(sel) ? sel.slice(0, 280) : '',
    );
    setShowMoreReactions(false);
    setMenuPos(clampMenuCoords(clientX, clientY));
  };

  const openMenuNearBubble = () => {
    const rect = bubbleRef.current?.getBoundingClientRect();
    if (!rect) {
      openMenuAt(120, 200);
      return;
    }
    const anchorX = message.isOwn ? rect.left - 20 : rect.right - 180;
    const anchorY = rect.top - 52;
    openMenuAt(anchorX, anchorY);
  };

  const handleContextMenu = (e: ReactMouseEvent) => {
    if (!canAct) return;
    e.preventDefault();
    openMenuAt(e.clientX, e.clientY - 48);
  };

  const handleTouchStart = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (message.isDeleted || message.isUndecryptable || message.kind === 'call') return;
    const t = e.touches[0];
    if (t) {
      touchStartRef.current = { x: t.clientX, y: t.clientY, swiping: false };
    }
    if (!canAct || selectionMode) return;
    longPressTimerRef.current = window.setTimeout(() => {
      openMenuNearBubble();
    }, 420);
  };

  const handleTouchMove = (e: ReactTouchEvent<HTMLDivElement>) => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    const start = touchStartRef.current;
    const t = e.touches[0];
    if (!start || !t || !onReply || selectionMode) return;
    const dx = t.clientX - start.x;
    const dy = t.clientY - start.y;
    if (!start.swiping) {
      if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        start.swiping = true;
      } else if (Math.abs(dy) > 12) {
        touchStartRef.current = null;
        setSwipeDx(0);
        return;
      }
    }
    if (start.swiping) {
      setSwipeDx(Math.max(-64, Math.min(0, dx)));
    }
  };

  const handleTouchEnd = () => {
    lastTouchEndAtRef.current = Date.now();
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    const start = touchStartRef.current;
    touchStartRef.current = null;
    if (start?.swiping && swipeDx <= -44 && onReply) {
      vibrateOnce([10]);
      onReply(message);
    } else if (!start?.swiping && !selectionMode && onToggleReaction) {
      const now = Date.now();
      if (now - lastTapAtRef.current < 280) {
        lastTapAtRef.current = 0;
        vibrateOnce([10]);
        onToggleReaction(message.id, '❤️');
      } else {
        lastTapAtRef.current = now;
      }
    }
    setSwipeDx(0);
  };

  const handleCopy = () => {
    const textToCopy =
      message.kind === 'voice'
        ? message.transcript?.text || ''
        : message.body;
    if (textToCopy && navigator.clipboard) {
      void navigator.clipboard.writeText(textToCopy).catch(() => {});
    }
    closeMenu();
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

  const canAct = Boolean(
    onReply || onEdit || onDelete || onToggleReaction || onForward || onTogglePin,
  );

  if (message.kind === 'call' && message.call) {
    return <CallRecordBubble message={message} onCallBack={onCallBack} />;
  }

  if (message.isDeleted || message.kind === 'deleted') {
    return (
      <div
        id={`msg-${message.id}`}
        className={`flex ${rowJustify} ${topSpacing} px-3 sm:px-5 ${
          isHighlighted ? 'animate-highlight-flash' : ''
        }`}
      >
        <div
          className={`${widthLimit} px-3 py-1.5 ${cornersClass} bg-bubble-in/75 text-text-muted italic text-[13.5px] leading-[19px] flex items-center gap-2`}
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
        className={`flex ${rowJustify} ${topSpacing} px-3 sm:px-5`}
      >
        <div
          className={`${widthLimit} px-3 py-2 ${cornersClass} bg-bubble-undecrypt border border-border-default text-text-secondary`}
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
    ? 'bubble-out-surface text-bubble-out-text'
    : 'bg-bubble-in text-text-primary';
  const isImageKind = message.kind === 'image' && Boolean(message.media);
  const isTextKind = message.kind === 'text';
  const reactions = message.reactions ?? [];

  const metaInline = (
    <span className="inline-flex items-center gap-1 ml-2.5 mt-[3px] float-right select-none">
      {message.isSilent && (
        <span
          className="text-[11px] leading-[14px] opacity-80"
          title="Отправлено без звука"
          aria-label="Без звука"
        >
          🔕
        </span>
      )}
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
          message.isOwn ? 'text-bubble-out-meta' : 'text-text-muted'
        }`}
      >
        {timeLabel}
      </time>
      {message.isOwn && <StatusGlyph status={message.status} />}
    </span>
  );

  const metaBlock = (
    <div className="mt-1 flex items-center justify-end gap-1 select-none">
      {message.isSilent && (
        <span
          className="text-[11px] leading-[14px] opacity-80"
          title="Отправлено без звука"
          aria-label="Без звука"
        >
          🔕
        </span>
      )}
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
          message.isOwn ? 'text-bubble-out-meta' : 'text-text-muted'
        }`}
      >
        {timeLabel}
      </time>
      {message.isOwn && <StatusGlyph status={message.status} />}
    </div>
  );

  const allQuickEmojis = showMoreReactions
    ? Array.from(new Set([...QUICK_REACTIONS, ...EXTRA_REACTIONS]))
    : QUICK_REACTIONS;

  return (
    <div
      id={`msg-${message.id}`}
      className={`group flex flex-col ${alignClass} ${topSpacing} px-3 sm:px-5 transition-colors ${
        isHighlighted ? 'animate-highlight-flash' : ''
      } ${isActiveSearchMatch || isSelected ? 'bg-accent-soft/25' : ''} ${
        selectionMode ? 'cursor-pointer select-none' : ''
      }`}
      onClick={
        selectionMode && onToggleSelect
          ? () => onToggleSelect(message.id)
          : undefined
      }
      onContextMenu={handleContextMenu}
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div
        className={`w-full flex items-end gap-1.5 ${rowJustify} transition-transform duration-100`}
        style={swipeDx !== 0 ? { transform: `translateX(${swipeDx}px)` } : undefined}
      >
        {selectionMode && (
          <span
            aria-hidden="true"
            className={`shrink-0 mb-1.5 w-5 h-5 rounded-full border flex items-center justify-center text-[11px] ${
              isSelected
                ? 'bg-accent-solid border-accent-solid text-white'
                : 'border-text-muted bg-transparent'
            }`}
          >
            {isSelected ? '✓' : ''}
          </span>
        )}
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
            className="shrink-0 min-w-10 min-h-10 rounded-full bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-white transition-colors flex items-center justify-center cursor-pointer"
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

        {/* Subtle hover trigger on desktop (left of own messages) */}
        {canAct && message.isOwn && (
          <button
            type="button"
            onClick={openMenuNearBubble}
            aria-label="Действия с сообщением"
            className="hidden md:flex opacity-0 group-hover:opacity-100 focus-visible:opacity-100 shrink-0 w-7 h-7 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-elevated items-center justify-center transition-opacity cursor-pointer"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="19" cy="12" r="1.6" />
            </svg>
          </button>
        )}

        <div
          ref={bubbleRef}
          onDoubleClick={() => {
            if (Date.now() - lastTouchEndAtRef.current < 800) return;
            if (selectionMode || message.isDeleted || message.isUndecryptable) return;
            if (onToggleReaction) {
              vibrateOnce([10]);
              onToggleReaction(message.id, '❤️');
            } else if (onReply) {
              onReply(message);
            }
          }}
          className={`${widthLimit} ${
            isImageKind ? 'p-1' : 'px-3 py-[7px]'
          } ${cornersClass} ${bubbleSurface} animate-msg-in`}
          data-testid="message-bubble"
          data-own={message.isOwn ? 'true' : 'false'}
          data-kind={message.kind}
          data-status={message.status ?? 'incoming'}
        >
          {/* Forwarded badge */}
          {message.isForwarded && (
            <p
              className={`mb-0.5 text-[11.5px] leading-[15px] italic truncate ${
                isImageKind ? 'px-2 pt-1' : ''
              } ${message.isOwn ? 'text-bubble-out-meta' : 'text-accent-text'}`}
            >
              ↪ Переслано{message.forwardedFrom ? ` от ${message.forwardedFrom}` : ''}
            </p>
          )}

          {/* Group sender name */}
          {isGroupChat && !message.isOwn && isFirstInSeries && message.senderName && (
            <p
              className={`mb-0.5 text-[12.5px] leading-[17px] font-semibold truncate ${
                isImageKind ? 'px-2 pt-1' : ''
              }`}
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
              className={`w-full mb-1.5 px-2.5 py-1 rounded-lg border-l-[2.5px] text-left transition-colors cursor-pointer ${
                isImageKind ? 'mx-1 w-[calc(100%-8px)]' : ''
              } ${
                message.isOwn
                  ? 'bg-black/18 hover:bg-black/26 border-[#7ec0f7]'
                  : 'bg-surface-elevated/80 hover:bg-surface-elevated border-accent-text'
              }`}
              data-testid="reply-quote"
            >
              <p
                className={`text-[12px] leading-[16px] font-semibold truncate ${
                  message.isOwn ? 'text-[#8ac8fa]' : 'text-accent-text'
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
          {isImageKind && message.media ? (
            <div>
              <EncryptedImage
                client={client}
                media={message.media}
                caption={message.body}
                onOpenLightbox={onOpenLightbox}
              />
              {message.body && message.body !== message.media.filename ? (
                <div className="px-2 pt-1.5 pb-1 text-[14px] leading-[20px] whitespace-pre-wrap break-words select-text after:content-[''] after:block after:clear-both">
                  <HighlightedText
                    text={message.body}
                    query={searchQuery}
                    isOwn={message.isOwn}
                  />
                  {metaInline}
                </div>
              ) : (
                <div className="px-2 pb-1">{metaBlock}</div>
              )}
            </div>
          ) : message.kind === 'voice' && message.media ? (
            <div>
              <VoicePlayer
                client={client}
                messageId={message.id}
                media={message.media}
                isOwn={message.isOwn}
                transcript={message.transcript}
                transcribeState={transcribeState}
                transcribeError={transcribeError}
                initialPlaybackRate={initialVoiceRate}
                autoPlay={autoPlayVoice}
                onPlaybackEnded={
                  onVoiceEnded ? () => onVoiceEnded(message.id) : undefined
                }
                onRequestTranscribe={
                  onRequestTranscribe
                    ? () => onRequestTranscribe(message)
                    : undefined
                }
              />
              {metaBlock}
            </div>
          ) : message.kind === 'file' && message.media ? (
            <div className="min-w-[220px]">
              <button
                type="button"
                disabled={downloadingFile}
                onClick={() => void handleDownloadEncryptedFile()}
                className={`w-full p-2 rounded-xl flex items-center gap-2.5 text-left transition-colors cursor-pointer disabled:opacity-60 ${
                  message.isOwn
                    ? 'bg-black/18 hover:bg-black/28'
                    : 'bg-surface-elevated hover:bg-border-default/60'
                }`}
              >
                <span className="shrink-0 w-10 h-10 rounded-full bg-accent-solid text-white flex items-center justify-center">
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
                <p className="mt-1 text-[12px] text-danger-text">{fileError}</p>
              )}
              {message.body && message.body !== message.media.filename ? (
                <div className="mt-1.5 text-[14px] leading-[20px] whitespace-pre-wrap break-words select-text after:content-[''] after:block after:clear-both">
                  <HighlightedText
                    text={message.body}
                    query={searchQuery}
                    isOwn={message.isOwn}
                  />
                  {metaInline}
                </div>
              ) : (
                metaBlock
              )}
            </div>
          ) : isTextKind ? (() => {
            const emojiCount =
              !message.replyTo && !message.isForwarded
                ? countEmojiOnly(message.body)
                : 0;
            const emojiSizeClass =
              emojiCount === 1
                ? 'text-[40px] leading-[48px]'
                : emojiCount >= 2 && emojiCount <= 3
                  ? 'text-[32px] leading-[40px]'
                  : 'text-[14.5px] leading-[20.5px]';
            return (
              <div
                className={`${emojiSizeClass} font-normal whitespace-pre-wrap break-words select-text after:content-[''] after:block after:clear-both`}
              >
                <HighlightedText
                  text={message.body}
                  query={searchQuery}
                  isOwn={message.isOwn}
                />
                {metaInline}
              </div>
            );
          })() : (
            metaBlock
          )}

          {/* Reactions neatly inside bottom of bubble (like Telegram Night) */}
          {reactions.length > 0 && (
            <div
              className={`mt-1.5 flex flex-wrap gap-1 ${
                isImageKind ? 'px-1.5 pb-1' : ''
              }`}
              data-testid="reactions-row"
            >
              {reactions.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => onToggleReaction?.(message.id, r.key)}
                  aria-pressed={r.reactedByMe}
                  className={`h-6 px-2 rounded-full text-[12px] leading-none flex items-center gap-1 transition-colors cursor-pointer ${
                    r.reactedByMe
                      ? 'bg-accent-solid/35 text-white'
                      : message.isOwn
                        ? 'bg-black/20 hover:bg-black/30 text-bubble-out-meta'
                        : 'bg-accent-soft/80 hover:bg-accent-soft text-accent-text'
                  }`}
                >
                  <span>{r.key}</span>
                  <span className="tabular-nums font-semibold">{r.count}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Subtle hover trigger on desktop (right of incoming messages) */}
        {canAct && !message.isOwn && (
          <button
            type="button"
            onClick={openMenuNearBubble}
            aria-label="Действия с сообщением"
            className="hidden md:flex opacity-0 group-hover:opacity-100 focus-visible:opacity-100 shrink-0 w-7 h-7 rounded-full text-text-muted hover:text-text-primary hover:bg-surface-elevated items-center justify-center transition-opacity cursor-pointer"
          >
            <svg
              className="w-4 h-4"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <circle cx="5" cy="12" r="1.6" />
              <circle cx="12" cy="12" r="1.6" />
              <circle cx="19" cy="12" r="1.6" />
            </svg>
          </button>
        )}
      </div>

      {/* Telegram-style floating reaction pill + vertical context menu */}
      {menuPos &&
        canAct &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-50"
            onMouseDown={closeMenu}
            onContextMenu={(e) => {
              e.preventDefault();
              closeMenu();
            }}
          >
            <div
              ref={menuContainerRef}
              style={{ left: menuPos.x, top: menuPos.y }}
              className="fixed flex flex-col items-start gap-1.5 animate-pop-in"
              onMouseDown={(e) => e.stopPropagation()}
            >
              {onToggleReaction && (
                <div
                  className="flex flex-wrap items-center gap-0.5 max-w-[272px] px-2 py-1 rounded-full bg-[#1f2c3a] border border-white/[0.09] shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
                  data-testid="reaction-pill"
                >
                  {allQuickEmojis.map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => {
                        onToggleReaction(message.id, emoji);
                        closeMenu();
                      }}
                      className="w-8 h-8 rounded-full hover:bg-white/10 flex items-center justify-center text-[18px] transition-transform hover:scale-115 cursor-pointer"
                      aria-label={`Реакция ${emoji}`}
                    >
                      {emoji}
                    </button>
                  ))}
                  {!showMoreReactions && (
                    <button
                      type="button"
                      onClick={() => setShowMoreReactions(true)}
                      aria-label="Больше реакций"
                      className="w-7 h-7 rounded-full bg-white/8 hover:bg-white/15 text-text-secondary flex items-center justify-center transition-colors cursor-pointer"
                    >
                      <svg
                        className="w-3.5 h-3.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.4"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </button>
                  )}
                </div>
              )}

              <div
                role="menu"
                data-testid="message-context-menu"
                className="w-[206px] p-1.5 rounded-xl bg-sidebar border border-white/[0.09] shadow-[0_16px_42px_rgba(0,0,0,0.68)] flex flex-col gap-0.5"
              >
                {onReply && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onReply(message);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <ReplyIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Ответить</span>
                  </button>
                )}

                {onReplyWithQuote && selectedQuote && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onReplyWithQuote(message, selectedQuote);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <QuoteIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Ответить с цитатой</span>
                  </button>
                )}

                {onForward && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onForward(message);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <ForwardIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Переслать</span>
                  </button>
                )}

                {onTogglePin && !message.id.startsWith('~') && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onTogglePin(message.id);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <PinIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>{isPinned ? 'Открепить' : 'Закрепить'}</span>
                  </button>
                )}

                {onStartSelect && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onStartSelect(message);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <CheckSquareIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Выбрать</span>
                  </button>
                )}

                {onEdit && message.isOwn && message.kind === 'text' && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      onEdit(message);
                      closeMenu();
                    }}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <EditIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Изменить</span>
                  </button>
                )}

                {(message.kind === 'text' || Boolean(message.transcript?.text)) && (
                  <button
                    type="button"
                    role="menuitem"
                    onClick={handleCopy}
                    className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-text-primary hover:bg-white/[0.07] transition-colors cursor-pointer"
                  >
                    <CopyIcon className="w-4 h-4 text-text-secondary shrink-0" />
                    <span>Копировать текст</span>
                  </button>
                )}

                {onDelete && message.isOwn && (
                  <>
                    <div className="h-px bg-white/[0.06] my-1 mx-1.5" />
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onDelete(message);
                        closeMenu();
                      }}
                      className="w-full h-9 px-2.5 rounded-lg flex items-center gap-3 text-left text-[13.5px] text-danger-text hover:bg-danger-bg transition-colors cursor-pointer"
                    >
                      <TrashIcon className="w-4 h-4 shrink-0" />
                      <span>Удалить</span>
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
});
