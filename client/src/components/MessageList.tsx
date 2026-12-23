import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { groupByDate, isSameMessageSeries } from '../lib/groupByDate';
import type { TimelineMessage } from '../hooks/useTimeline';
import { DateSeparator } from './DateSeparator';
import { MessageBubble } from './MessageBubble';
import { ScrollToBottom } from './ScrollToBottom';
import { TypingIndicator } from './TypingIndicator';

interface MessageListProps {
  messages: TimelineMessage[];
  hasMoreHistory: boolean;
  isLoadingHistory: boolean;
  isPartnerTyping: boolean;
  unreadCount: number;
  forceShowScrollToBottom?: boolean;
  onLoadOlder: () => Promise<boolean>;
  onRetryMessage: (message: TimelineMessage) => void;
  onOpenRecovery: () => void;
  onBottomStateChange?: (isAtBottom: boolean) => void;
}

const SCROLL_BOTTOM_THRESHOLD = 48;
const FAB_SHOW_THRESHOLD = 160;
const TOP_LOAD_THRESHOLD = 80;

export function MessageList({
  messages,
  hasMoreHistory,
  isLoadingHistory,
  isPartnerTyping,
  unreadCount,
  forceShowScrollToBottom = false,
  onLoadOlder,
  onRetryMessage,
  onOpenRecovery,
  onBottomStateChange,
}: MessageListProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isAtBottomRef = useRef(true);
  const initialScrolledRef = useRef(false);
  const prevScrollMetricsRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(
    null,
  );
  const prevLastMessageIdRef = useRef<string | null>(null);
  const [showFab, setShowFab] = useState(false);

  const groups = useMemo(() => groupByDate(messages), [messages]);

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

    if (el.scrollTop <= TOP_LOAD_THRESHOLD && hasMoreHistory && !isLoadingHistory) {
      void triggerLoadOlder();
    }
  }, [hasMoreHistory, isLoadingHistory, onBottomStateChange, triggerLoadOlder]);

  // Preserve scroll position when older messages are prepended, or auto-scroll on new messages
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
      el.scrollTop = el.scrollHeight;
      prevLastMessageIdRef.current = lastId;
      onBottomStateChange?.(true);
      return;
    }

    if (lastId !== prevLastMessageIdRef.current) {
      prevLastMessageIdRef.current = lastId;
      if (isAtBottomRef.current || lastMessage?.isOwn) {
        el.scrollTop = el.scrollHeight;
      }
    }
  }, [messages, onBottomStateChange]);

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

  return (
    <div className="relative flex-1 min-h-0 flex flex-col">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${
          forceShowScrollToBottom || showFab ? 'pb-16' : 'pb-3'
        }`}
        data-testid="message-list"
      >
        {hasMoreHistory && (
          <div className="pt-3 pb-1 flex justify-center">
            <button
              type="button"
              disabled={isLoadingHistory}
              onClick={() => void triggerLoadOlder()}
              className="min-h-11 px-4 rounded-xl text-[13px] leading-[18px] font-medium text-accent-text hover:bg-surface disabled:opacity-50 transition-colors cursor-pointer"
            >
              {isLoadingHistory ? 'Загрузка истории…' : 'Загрузить более ранние сообщения'}
            </button>
          </div>
        )}

        {messages.length === 0 ? (
          <div className="h-full min-h-[240px] flex flex-col items-center justify-center px-6 text-center">
            <div className="w-12 h-12 rounded-2xl bg-surface border border-border-subtle flex items-center justify-center mb-3 text-accent-text">
              <svg
                className="w-6 h-6"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <rect x="4" y="11" width="16" height="10" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
            </div>
            <p className="text-[15px] leading-[21px] font-medium text-text-primary">
              Чат защищён сквозным шифрованием
            </p>
            <p className="mt-1 text-[13px] leading-[18px] text-text-secondary max-w-[280px]">
              Сообщения видны только вам и вашему собеседнику. Напишите первое сообщение ниже.
            </p>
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
                  <MessageBubble
                    key={msg.id}
                    message={msg}
                    isFirstInSeries={isFirstInSeries}
                    isLastInSeries={isLastInSeries}
                    onRetry={onRetryMessage}
                    onOpenRecovery={onOpenRecovery}
                  />
                );
              })}
            </section>
          ))
        )}

        <TypingIndicator visible={isPartnerTyping} />
      </div>

      <ScrollToBottom
        visible={forceShowScrollToBottom || showFab}
        unreadCount={unreadCount}
        onClick={() => scrollToBottom(true)}
      />
    </div>
  );
}
