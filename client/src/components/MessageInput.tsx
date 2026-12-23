import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
} from 'react';
import { clearDraft, loadDraft, saveDraft } from '../lib/draft';

interface MessageInputProps {
  roomId: string;
  disabled?: boolean;
  disabledReason?: string;
  isKeyboardOpen?: boolean;
  onSend: (text: string) => Promise<void> | void;
  onTyping: () => void;
  onStopTyping: () => void;
}

function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

export function MessageInput({
  roomId,
  disabled = false,
  disabledReason,
  isKeyboardOpen = false,
  onSend,
  onTyping,
  onStopTyping,
}: MessageInputProps) {
  const [text, setText] = useState(() => loadDraft(roomId));
  const [sending, setSending] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    setText(loadDraft(roomId));
  }, [roomId]);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 128; // max-h-32 (~5 lines)
    el.style.height = `${Math.min(el.scrollHeight, maxHeight)}px`;
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [text, resizeTextarea]);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    setText(next);
    saveDraft(roomId, next);
    if (next.trim().length > 0) {
      onTyping();
    } else {
      onStopTyping();
    }
  };

  const handleSubmit = useCallback(async () => {
    if (disabled || sending) return;
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setText('');
    clearDraft(roomId);
    onStopTyping();

    try {
      await onSend(trimmed);
    } catch {
      // Matrix SDK keeps local echo in pending events with NOT_SENT if sending fails
    } finally {
      setSending(false);
    }
  }, [disabled, sending, text, roomId, onSend, onStopTyping]);

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== 'Enter') return;
    if (isCoarsePointerDevice()) {
      // On touch devices Enter always inserts a newline; send via button
      return;
    }
    if (!e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const canSend = !disabled && !sending && text.trim().length > 0;

  return (
    <div
      className={`shrink-0 bg-canvas border-t border-border-subtle px-3 pt-2 ${
        isKeyboardOpen ? 'pb-safe-keyboard' : 'pb-safe'
      }`}
    >
      <div className="min-h-11 flex items-end gap-2">
        <div className="flex-1 min-w-0">
          <textarea
            ref={textareaRef}
            rows={1}
            value={text}
            disabled={disabled}
            onChange={handleChange}
            onKeyDown={handleKeyDown}
            placeholder={
              disabled && disabledReason ? disabledReason : 'Сообщение…'
            }
            aria-label="Текст сообщения"
            data-testid="message-input"
            className="w-full min-h-10 max-h-32 px-3.5 py-2 rounded-2xl bg-surface border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted resize-none focus:border-border-focus disabled:opacity-50"
          />
        </div>

        <button
          type="button"
          disabled={!canSend}
          onClick={() => void handleSubmit()}
          aria-label="Отправить сообщение"
          data-testid="send-button"
          className="shrink-0 min-w-11 min-h-11 rounded-full bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-text-primary disabled:opacity-50 transition-colors flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
        >
          <svg
            className="w-5 h-5 translate-x-[1px]"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <line x1="22" y1="2" x2="11" y2="13" />
            <polygon points="22 2 15 22 11 13 2 9 22 2" />
          </svg>
        </button>
      </div>
    </div>
  );
}
