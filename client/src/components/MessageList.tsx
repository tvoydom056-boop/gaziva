import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { TranscribeState } from '../hooks/useTimeline';
import { groupByDate, isSameMessageSeries } from '../lib/groupByDate';
import type { TimelineMessage } from '../lib/timelineAggregator';
import { useChatWallpaperStyle } from '../lib/wallpaper';
import { DateSeparator } from './DateSeparator';
import type { LightboxImageData } from './Lightbox';
import { MessageBubble } from './MessageBubble';
import { ScrollToBottom } from './ScrollToBottom';
import { TypingIndicator } from './TypingIndicator';

interface MessageListProps {
  client?: MatrixClient | null;
  roomId?: string;
  messages: TimelineMessage[];
  isGroupChat?: boolean;
  senderAvatarsById?: Record<string, string | null>;
  hasMoreHistory: boolean;
  isLoadingHistory: boolean;
  isPartnerTyping: boolean;
  unreadCount: number;
  firstUnreadId?: string | null;
  searchQuery?: string;
  activeSearchMessageId?: string | null;
  jumpToMessageId?: string | null;
  pinnedEventIds?: readonly string[];
  selectionMode?: boolean;
  selectedIds?: ReadonlySet<string>;
  transcribeStates?: Record<string, TranscribeState>;
  transcribeErrors?: Record<string, string>;
  previewVoiceRateById?: Record<string, 1 | 1.5 | 2>;
  forceShowScrollToBottom?: boolean;
  onLoadOlder: () => Promise<boolean>;
  onRetryMessage: (message: TimelineMessage) => void;
  onOpenRecovery: () => void;
  onReply?: (message: TimelineMessage) => void;
  onReplyWithQuote?: (message: TimelineMessage, quoteText: string) => void;
  onEdit?: (message: TimelineMessage) => void;
  onDelete?: (message: TimelineMessage) => void;
  onToggleReaction?: (eventId: string, emoji: string) => void;
  onForward?: (message: TimelineMessage) => void;
  onTogglePin?: (eventId: string) => void;
  onStartSelect?: (message: TimelineMessage) => void;
  onToggleSelect?: (messageId: string) => void;
  onCallBack?: () => void;
  onOpenLightbox?: (data: LightboxImageData) => void;
  onRequestTranscribe?: (message: TimelineMessage) => void;
  onDropFile?: (file: File) => void;
  onBottomStateChange?: (isAtBottom: boolean) => void;
}

const SCROLL_BOTTOM_THRESHOLD = 48;
const FAB_SHOW_THRESHOLD = 160;
const TOP_LOAD_THRESHOLD = 80;

export function MessageList({
  client,
  roomId = '',
  messages,
  isGroupChat = false,
  senderAvatarsById = {},
  hasMoreHistory,
  isLoadingHistory,
  isPartnerTyping,
  unreadCount,
  firstUnreadId = null,
  searchQuery = '',
  activeSearchMessageId = null,
  jumpToMessageId = null,
  pinnedEventIds = [],
  selectionMode = false,
  selectedIds,
  transcribeStates = {},
  transcribeErrors = {},
  previewVoiceRateById = {},
  forceShowScrollToBottom = false,
  onLoadOlder,
  onRetryMessage,
  onOpenRecovery,
  onReply,
  onReplyWithQuote,
  onEdit,
  onDelete,
  onToggleReaction,
  onForward,
  onTogglePin,
  onStartSelect,
  onToggleSelect,
  onCallBack,
  onOpenLightbox,
  onRequestTranscribe,
  onDropFile,
  onBottomStateChange,
}: MessageListProps) {
  const wallpaperStyle = useChatWallpaperStyle();
  const [autoPlayVoiceId, setAutoPlayVoiceId] = useState<string | null>(null);
  const pinnedSet = useMemo(() => new Set(pinnedEventIds), [pinnedEventIds]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const initialScrolledRef = useRef(false);
  const prevScrollMetricsRef = useRef<{
    scrollHeight: number;
    scrollTop: number;
  } | null>(null);
  const prevLastMessageIdRef = useRef<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);

  const [showFab, setShowFab] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const groups = useMemo(() => groupByDate(messages), [messages]);

  // Reset scroll tracking when switching rooms
  useEffect(() => {
    initialScrolledRef.current = false;
    isAtBottomRef.current = true;
    prevScrollMetricsRef.current = null;
    prevLastMessageIdRef.current = null;
    setShowFab(false);
    setHighlightedId(null);
  }, [roomId]);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
    };
  }, []);

  const jumpToMessage = useCallback((eventId: string) => {
    const el = document.getElementById(`msg-${eventId}`);
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    setHighlightedId(eventId);
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
    }
    highlightTimerRef.current = window.setTimeout(() => {
      setHighlightedId(null);
    }, 1500);
  }, []);

  useEffect(() => {
    if (activeSearchMessageId) {
      jumpToMessage(activeSearchMessageId);
    }
  }, [activeSearchMessageId, jumpToMessage]);

  useEffect(() => {
    if (jumpToMessageId) {
      jumpToMessage(jumpToMessageId);
    }
  }, [jumpToMessageId, jumpToMessage]);

  // Auto-play next consecutive voice message when one finishes
  const handleVoiceEnded = useCallback(
    (finishedId: string) => {
      const idx = messages.findIndex((m) => m.id === finishedId);
      if (idx === -1) {
        setAutoPlayVoiceId(null);
        return;
      }
      const next = messages[idx + 1];
      if (next && next.kind === 'voice' && !next.isDeleted && next.media) {
        setAutoPlayVoiceId(next.id);
      } else {
        setAutoPlayVoiceId(null);
      }
    },
    [messages],
  );

  const scrollToBottom = useCallback((smooth: boolean) => {
    const el = containerRef.current;
    if (!el) return;
    el.scrollTo({
      top: el.scrollHeight,
      behavior: smooth ? 'smooth' : 'auto',
    });
  }, []);

  const triggerLoadOlder = useCallback(async () => {
    const el = containerRef.current;
    if (!el || isLoadingHistory || !hasMoreHistory) return;
    prevScrollMetricsRef.current = {
      scrollHeight: el.scrollHeight,
      scrollTop: el.scrollTop,
    };
    await onLoadOlder();
  }, [hasMoreHistory, isLoadingHistory, onLoadOlder]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    const atBottom = distanceFromBottom <= SCROLL_BOTTOM_THRESHOLD;
    if (atBottom !== isAtBottomRef.current) {
      isAtBottomRef.current = atBottom;
      onBottomStateChange?.(atBottom);
    }

    setShowFab(distanceFromBottom > FAB_SHOW_THRESHOLD);

    if (
      el.scrollTop <= TOP_LOAD_THRESHOLD &&
      hasMoreHistory &&
      !isLoadingHistory
    ) {
      void triggerLoadOlder();
    }
  }, [hasMoreHistory, isLoadingHistory, onBottomStateChange, triggerLoadOlder]);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    if (prevScrollMetricsRef.current) {
      const { scrollHeight: prevHeight, scrollTop: prevTop } =
        prevScrollMetricsRef.current;
      const heightDiff = el.scrollHeight - prevHeight;
      if (heightDiff > 0) {
        el.scrollTop = prevTop + heightDiff;
      }
      prevScrollMetricsRef.current = null;
      return;
    }

    const lastMessage = messages[messages.length - 1];
    const lastId = lastMessage?.id ?? null;

    if (!initialScrolledRef.current && messages.length > 0) {
      initialScrolledRef.current = true;
      prevLastMessageIdRef.current = lastId;

      if (firstUnreadId) {
        const sep = document.getElementById('unread-separator');
        if (sep && el.scrollHeight - sep.offsetTop > el.clientHeight) {
          el.scrollTop = Math.max(0, sep.offsetTop - 8);
          const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
          const atBottom = dist <= SCROLL_BOTTOM_THRESHOLD;
          isAtBottomRef.current = atBottom;
          setShowFab(dist > FAB_SHOW_THRESHOLD);
          onBottomStateChange?.(atBottom);
          return;
        }
      }

      el.scrollTop = el.scrollHeight;
      onBottomStateChange?.(true);
      requestAnimationFrame(() => {
        if (containerRef.current) {
          containerRef.current.scrollTop = containerRef.current.scrollHeight;
          isAtBottomRef.current = true;
          setShowFab(false);
        }
      });
      return;
    }

    if (lastId !== prevLastMessageIdRef.current) {
      prevLastMessageIdRef.current = lastId;
      if (isAtBottomRef.current || lastMessage?.isOwn) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [messages, firstUnreadId, onBottomStateChange]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && isAtBottomRef.current) {
        onBottomStateChange?.(true);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [onBottomStateChange]);

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!onDropFile) return;
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      setIsDraggingFile(true);
    }
  };

  const handleDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setIsDraggingFile(false);
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    setIsDraggingFile(false);
    if (!onDropFile) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) {
      e.preventDefault();
      onDropFile(file);
    }
  };

  return (
    <div
      className="relative flex-1 min-h-0 flex flex-col chat-canvas-bg"
      style={wallpaperStyle}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${
          forceShowScrollToBottom || showFab ? 'pb-16' : 'pb-3'
        }`}
        data-testid="message-list"
      >
        <div className="mx-auto w-full max-w-[860px]">
          {hasMoreHistory && (
            <div className="pt-3 pb-1 flex justify-center">
              <button
                type="button"
                disabled={isLoadingHistory}
                onClick={() => void triggerLoadOlder()}
                className="min-h-11 px-4 rounded-xl text-[13px] leading-[18px] font-medium text-accent-text hover:bg-surface disabled:opacity-50 transition-colors cursor-pointer"
              >
                {isLoadingHistory
                  ? 'Загрузка истории…'
                  : 'Загрузить более ранние сообщения'}
              </button>
            </div>
          )}

          {messages.length === 0 ? (
            <div
              className="h-full min-h-[260px] flex flex-col items-center justify-center px-6 text-center"
              data-testid="empty-chat-welcome"
            >
              <div className="w-full max-w-[320px] p-5 rounded-2xl bg-surface/90 border border-border-subtle shadow-[0_8px_32px_rgba(0,0,0,0.35)] flex flex-col items-center">
                <div className="w-12 h-12 rounded-2xl bg-accent-soft border border-accent-solid/40 flex items-center justify-center mb-3 text-[22px]">
                  <span aria-hidden="true">🔒</span>
                </div>
                <p className="text-[15px] leading-[21px] font-semibold text-text-primary">
                  Напишите первое сообщение — всё защищено E2EE
                </p>
                <p className="mt-1.5 text-[13px] leading-[18px] text-text-secondary">
                  Сообщения, фото, файлы и голосовые шифруются на устройстве до
                  отправки на сервер.
                </p>
              </div>
            </div>
          ) : (
            groups.map((group) => (
              <section key={group.dateKey} aria-label={group.label}>
                <DateSeparator label={group.label} />
                {group.items.map((msg, idx) => {
                  const prev = group.items[idx - 1];
                  const next = group.items[idx + 1];
                  const isFirstInSeries = !isSameMessageSeries(prev, msg);
                  const isLastInSeries =
                    !next || !isSameMessageSeries(msg, next);

                  return (
                    <div key={msg.id}>
                      {firstUnreadId === msg.id && (
                        <div
                          id="unread-separator"
                          data-testid="unread-separator"
                          className="my-2 py-1 text-center text-[12.5px] font-medium text-accent-text bg-sidebar/70 rounded-lg"
                        >
                          Непрочитанные сообщения
                        </div>
                      )}
                      <MessageBubble
                        client={client}
                        message={msg}
                        isFirstInSeries={isFirstInSeries}
                        isLastInSeries={isLastInSeries}
                        isGroupChat={isGroupChat}
                        senderAvatarMxc={senderAvatarsById[msg.senderId] ?? null}
                        searchQuery={searchQuery}
                        isHighlighted={highlightedId === msg.id}
                        isActiveSearchMatch={activeSearchMessageId === msg.id}
                        transcribeState={transcribeStates[msg.id]}
                        transcribeError={transcribeErrors[msg.id]}
                        initialVoiceRate={previewVoiceRateById[msg.id]}
                        autoPlayVoice={autoPlayVoiceId === msg.id}
                        isPinned={pinnedSet.has(msg.id)}
                        selectionMode={selectionMode}
                        isSelected={Boolean(selectedIds?.has(msg.id))}
                        onToggleSelect={onToggleSelect}
                        onStartSelect={onStartSelect}
                        onForward={onForward}
                        onTogglePin={onTogglePin}
                        onReplyWithQuote={onReplyWithQuote}
                        onVoiceEnded={handleVoiceEnded}
                        onCallBack={onCallBack}
                        onRetry={onRetryMessage}
                        onOpenRecovery={onOpenRecovery}
                        onReply={onReply}
                        onEdit={onEdit}
                        onDelete={onDelete}
                        onToggleReaction={onToggleReaction}
                        onJumpToMessage={jumpToMessage}
                        onOpenLightbox={onOpenLightbox}
                        onRequestTranscribe={onRequestTranscribe}
                      />
                    </div>
                  );
                })}
              </section>
            ))
          )}

          <TypingIndicator visible={isPartnerTyping} />
        </div>
      </div>

      {/* Drag & drop overlay */}
      {isDraggingFile && (
        <div className="pointer-events-none absolute inset-3 z-30 rounded-2xl border-2 border-dashed border-accent-text bg-canvas/85 backdrop-blur-sm flex flex-col items-center justify-center text-center animate-pop-in">
          <p className="text-[16px] font-semibold text-text-primary">
            Отпустите файл для отправки
          </p>
          <p className="mt-1 text-[13px] text-text-secondary">
            Будет зашифрован E2EE до загрузки на сервер
          </p>
        </div>
      )}

      <ScrollToBottom
        visible={forceShowScrollToBottom || showFab}
        unreadCount={unreadCount}
        onClick={() => scrollToBottom(true)}
      />
    </div>
  );
}
