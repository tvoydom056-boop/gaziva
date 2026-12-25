import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { MeetChatMessage } from '../../lib/meetApi';
import { splitLinks } from '../../lib/linkify';
import { CloseIcon } from '../call/CallIcons';
import { SendIcon } from './MeetIcons';

export interface MeetChatPanelProps {
  open: boolean;
  messages: MeetChatMessage[];
  selfId: string;
  onClose: () => void;
  onSend: (text: string) => void;
}

const TIME_FORMATTER = new Intl.DateTimeFormat('ru-RU', {
  hour: '2-digit',
  minute: '2-digit',
});

function formatMessageTime(ts: number): string {
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '';
  return TIME_FORMATTER.format(dt);
}

function MessageText({ text }: { text: string }) {
  const parts = splitLinks(text);
  return (
    <>
      {parts.map((part, idx) =>
        part.kind === 'link' ? (
          <a
            key={idx}
            href={part.href}
            target="_blank"
            rel="noopener noreferrer"
            className="underline underline-offset-2 hover:opacity-85 [overflow-wrap:anywhere]"
          >
            {part.text}
          </a>
        ) : (
          <span key={idx}>{part.text}</span>
        ),
      )}
    </>
  );
}

export function MeetChatPanel({
  open,
  messages,
  selfId,
  onClose,
  onSend,
}: MeetChatPanelProps) {
  const [draft, setDraft] = useState('');
  const listEndRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!open) return;
    listEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [open, messages.length]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const submit = () => {
    const cleaned = draft.trim();
    if (!cleaned) return;
    onSend(cleaned);
    setDraft('');
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    } else if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };

  return (
    <>
      {/* Мобильная подложка для закрытия тапом мимо панели */}
      <div
        className="md:hidden fixed inset-0 z-[74] bg-black/55 backdrop-blur-[2px]"
        aria-hidden="true"
        onClick={onClose}
      />

      <aside
        role="dialog"
        aria-modal="false"
        aria-label="Чат встречи"
        data-testid="meet-chat-panel"
        className="fixed top-[var(--titlebar-h)] right-0 bottom-0 z-[75] w-full max-w-[360px] md:static md:z-auto md:w-[340px] md:shrink-0 md:h-full bg-sidebar border-l border-border-default flex flex-col shadow-[-12px_0_40px_rgba(0,0,0,0.45)] md:shadow-none animate-slide-in-right md:animate-none"
      >
        <div className="shrink-0 pt-safe border-b border-border-subtle px-4 py-3 flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h3 className="text-[15px] leading-[20px] font-semibold text-text-primary truncate">
              Чат встречи
            </h3>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Временный чат · удаляется после выхода всех
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть чат"
            className="shrink-0 min-w-11 min-h-11 -mr-2 -my-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-2.5">
          {messages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center px-4">
              <p className="text-[13px] leading-[19px] text-text-muted">
                Сообщений пока нет. Напишите участникам — например, отправьте ссылку или заметку.
              </p>
            </div>
          ) : (
            messages.map((msg) => {
              const isSelf = msg.senderId === selfId;
              return (
                <div
                  key={msg.id}
                  data-testid="meet-chat-message"
                  className={`flex ${isSelf ? 'justify-end' : 'justify-start'} animate-msg-in`}
                >
                  <div
                    className={`max-w-[85%] rounded-2xl px-3 py-2 space-y-1 ${
                      isSelf
                        ? 'bg-bubble-out text-bubble-out-text rounded-br-md'
                        : 'bg-bubble-in text-text-primary border border-border-subtle rounded-bl-md'
                    }`}
                  >
                    {!isSelf && (
                      <p className="text-[12px] leading-[15px] font-semibold text-accent-text truncate">
                        {msg.senderName}
                      </p>
                    )}
                    <p className="text-[14px] leading-[19px] whitespace-pre-wrap break-words">
                      <MessageText text={msg.text} />
                    </p>
                    <p
                      className={`text-[11px] leading-[14px] text-right tabular-nums ${
                        isSelf ? 'text-bubble-out-meta' : 'text-text-muted'
                      }`}
                    >
                      {formatMessageTime(msg.ts)}
                    </p>
                  </div>
                </div>
              );
            })
          )}
          <div ref={listEndRef} />
        </div>

        <div className="shrink-0 border-t border-border-subtle p-3 pb-safe flex items-end gap-2 bg-surface">
          <textarea
            ref={inputRef}
            rows={1}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Сообщение…"
            aria-label="Текст сообщения"
            data-testid="meet-chat-input"
            className="flex-1 min-h-11 max-h-28 px-3.5 py-2.5 rounded-xl bg-canvas border border-border-default text-[14px] leading-[20px] text-text-primary placeholder:text-text-muted resize-none focus:border-border-focus"
          />
          <button
            type="button"
            onClick={submit}
            disabled={!draft.trim()}
            aria-label="Отправить сообщение"
            data-testid="meet-chat-send"
            className="shrink-0 min-w-11 min-h-11 rounded-xl bg-accent-solid hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <SendIcon className="w-5 h-5" />
          </button>
        </div>
      </aside>
    </>
  );
}

export default MeetChatPanel;
