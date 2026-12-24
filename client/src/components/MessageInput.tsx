import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
} from 'react';
import { clearDraft, loadDraft, saveDraft } from '../lib/draft';
import type { TimelineMessage } from '../lib/timelineAggregator';
import {
  startVoiceRecording,
  WAVEFORM_BAR_COUNT,
  type ActiveVoiceRecorder,
  type VoiceRecordingResult,
} from '../lib/voiceRecorder';
import { MAX_UPLOAD_BYTES } from '../matrix/media';
import type { SendMessageOptions } from '../hooks/useTimeline';
import type { GroupMemberEntry } from './ChatHeader';
import { EmojiPicker } from './EmojiPicker';

interface PendingAttachment {
  file: File;
  isImage: boolean;
  previewUrl: string | null;
}

interface MessageInputProps {
  roomId: string;
  disabled?: boolean;
  disabledReason?: string;
  isKeyboardOpen?: boolean;
  replyTo?: TimelineMessage | null;
  replyQuoteText?: string | null;
  editingMessage?: TimelineMessage | null;
  groupMembers?: readonly GroupMemberEntry[];
  externalDroppedFile?: File | null;
  initialEmojiOpen?: boolean;
  onConsumeDroppedFile?: () => void;
  onCancelReplyOrEdit?: () => void;
  onRequestEditLastOwn?: () => void;
  onSend: (
    text: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void> | void;
  onEditSubmit?: (eventId: string, newText: string) => Promise<void> | void;
  onSendImage?: (
    file: File,
    caption?: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void> | void;
  onSendFile?: (
    file: File,
    caption?: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void> | void;
  onSendVoice?: (
    recording: VoiceRecordingResult,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void> | void;
  onTyping: () => void;
  onStopTyping: () => void;
}

function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

function formatRecordingTimer(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function MessageInput({
  roomId,
  disabled = false,
  disabledReason,
  isKeyboardOpen = false,
  replyTo = null,
  replyQuoteText = null,
  editingMessage = null,
  groupMembers = [],
  externalDroppedFile = null,
  initialEmojiOpen = false,
  onConsumeDroppedFile,
  onCancelReplyOrEdit,
  onRequestEditLastOwn,
  onSend,
  onEditSubmit,
  onSendImage,
  onSendFile,
  onSendVoice,
  onTyping,
  onStopTyping,
}: MessageInputProps) {
  const [text, setText] = useState(() => loadDraft(roomId));
  const [sending, setSending] = useState(false);
  const [attachment, setAttachment] = useState<PendingAttachment | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(initialEmojiOpen);
  const [silentMenuOpen, setSilentMenuOpen] = useState(false);
  const [mentionQuery, setMentionQuery] = useState<string | null>(null);
  const sendLongPressRef = useRef<number | null>(null);

  // Voice recording state
  const [isRecording, setIsRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [liveBars, setLiveBars] = useState<number[]>(() =>
    Array.from({ length: WAVEFORM_BAR_COUNT }, () => 180),
  );

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<ActiveVoiceRecorder | null>(null);

  const clearAttachment = useCallback(() => {
    setAttachment((prev) => {
      if (prev?.previewUrl) {
        URL.revokeObjectURL(prev.previewUrl);
      }
      return null;
    });
  }, []);

  // Reset input & draft cleanly when switching rooms
  useEffect(() => {
    setText(loadDraft(roomId));
    clearAttachment();
    setInputError(null);
    if (recorderRef.current) {
      recorderRef.current.cancel();
      recorderRef.current = null;
      setIsRecording(false);
    }
  }, [roomId, clearAttachment]);

  // Populate text when entering edit mode
  useEffect(() => {
    if (editingMessage) {
      setText(editingMessage.body);
      textareaRef.current?.focus();
    }
  }, [editingMessage]);

  // Cleanup recorder & attachment preview on unmount
  useEffect(() => {
    return () => {
      if (recorderRef.current) {
        recorderRef.current.cancel();
        recorderRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    return () => {
      if (attachment?.previewUrl) {
        URL.revokeObjectURL(attachment.previewUrl);
      }
    };
  }, [attachment]);

  const attachFile = useCallback(
    (file: File) => {
      setInputError(null);
      if (file.size > MAX_UPLOAD_BYTES) {
        setInputError('Файл больше 50 МБ — выберите файл поменьше');
        return;
      }
      clearAttachment();
      const isImage = file.type.startsWith('image/');
      const previewUrl = isImage ? URL.createObjectURL(file) : null;
      setAttachment({ file, isImage, previewUrl });
    },
    [clearAttachment],
  );

  useEffect(() => {
    if (externalDroppedFile) {
      attachFile(externalDroppedFile);
      onConsumeDroppedFile?.();
    }
  }, [externalDroppedFile, attachFile, onConsumeDroppedFile]);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const maxHeight = 128;
    const borderY = Math.max(0, el.offsetHeight - el.clientHeight);
    const needed = el.scrollHeight + borderY;
    el.style.height = `${Math.min(needed, maxHeight)}px`;
    el.style.overflowY = needed > maxHeight ? 'auto' : 'hidden';
  }, []);

  useEffect(() => {
    resizeTextarea();
  }, [text, resizeTextarea]);

  const handleChange = (e: ChangeEvent<HTMLTextAreaElement>) => {
    const next = e.target.value;
    setText(next);
    setInputError(null);
    if (!editingMessage) {
      saveDraft(roomId, next);
    }
    if (groupMembers.length > 0) {
      const cursor = e.target.selectionStart ?? next.length;
      const beforeCursor = next.slice(0, cursor);
      const match = /(?:^|\s)@([\p{L}\p{N}._-]*)$/u.exec(beforeCursor);
      setMentionQuery(match ? (match[1] ?? '') : null);
    } else {
      setMentionQuery(null);
    }
    if (next.trim().length > 0) {
      onTyping();
    } else {
      onStopTyping();
    }
  };

  const mentionCandidates =
    mentionQuery !== null && groupMembers.length > 0
      ? groupMembers
          .filter((m) => {
            const lp = m.userId.replace(/^@/, '').split(':')[0] ?? '';
            const q = mentionQuery.toLowerCase();
            return (
              lp.toLowerCase().includes(q) ||
              m.displayName.toLowerCase().includes(q)
            );
          })
          .slice(0, 6)
      : [];

  const handlePickMention = (member: GroupMemberEntry) => {
    const lp = member.userId.replace(/^@/, '').split(':')[0] ?? '';
    if (!lp) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? text.length;
    const before = text.slice(0, cursor);
    const after = text.slice(cursor);
    const replaced = before.replace(/@[\p{L}\p{N}._-]*$/u, `@${lp} `);
    const next = replaced + after;
    setText(next);
    setMentionQuery(null);
    if (!editingMessage) saveDraft(roomId, next);
    requestAnimationFrame(() => {
      if (!el) return;
      el.focus();
      el.setSelectionRange(replaced.length, replaced.length);
    });
  };

  const handleFileInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      attachFile(file);
    }
    e.target.value = '';
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of Array.from(items)) {
      if (item.kind === 'file' && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) {
          e.preventDefault();
          attachFile(file);
          return;
        }
      }
    }
  };

  const handleInsertEmoji = useCallback(
    (emoji: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? text.length;
      const end = el?.selectionEnd ?? text.length;
      const next = text.slice(0, start) + emoji + text.slice(end);
      setText(next);
      setInputError(null);
      if (!editingMessage) {
        saveDraft(roomId, next);
      }
      if (next.trim().length > 0) {
        onTyping();
      }
      requestAnimationFrame(() => {
        if (!el) return;
        const nextCursor = start + emoji.length;
        el.focus();
        el.setSelectionRange(nextCursor, nextCursor);
      });
    },
    [text, editingMessage, roomId, onTyping],
  );

  const handleSubmit = useCallback(async (silent = false) => {
    if (disabled || sending) return;
    setSilentMenuOpen(false);
    setMentionQuery(null);
    const trimmed = text.trim();

    if (editingMessage) {
      if (!trimmed) return;
      setSending(true);
      setInputError(null);
      try {
        await onEditSubmit?.(editingMessage.id, trimmed);
        setText(loadDraft(roomId));
        onCancelReplyOrEdit?.();
      } catch (err) {
        setInputError(
          err instanceof Error ? err.message : 'Не удалось изменить сообщение',
        );
      } finally {
        setSending(false);
      }
      return;
    }

    if (attachment) {
      setSending(true);
      setInputError(null);
      const pending = attachment;
      clearAttachment();
      setText('');
      clearDraft(roomId);
      onStopTyping();
      const replyId = replyTo?.id;
      onCancelReplyOrEdit?.();

      try {
        if (pending.isImage && onSendImage) {
          await onSendImage(pending.file, trimmed || undefined, replyId, { silent });
        } else if (onSendFile) {
          await onSendFile(pending.file, trimmed || undefined, replyId, { silent });
        }
      } catch (err) {
        setInputError(
          err instanceof Error ? err.message : 'Не удалось отправить файл',
        );
      } finally {
        setSending(false);
      }
      return;
    }

    if (!trimmed) return;

    setSending(true);
    setInputError(null);
    setEmojiOpen(false);
    setText('');
    clearDraft(roomId);
    onStopTyping();
    const replyId = replyTo?.id;
    const quote = replyQuoteText ?? undefined;
    onCancelReplyOrEdit?.();

    try {
      await onSend(trimmed, replyId, { silent, quoteText: quote });
    } catch {
      // Local echo shows failed state
    } finally {
      setSending(false);
    }
  }, [
    disabled,
    sending,
    text,
    editingMessage,
    attachment,
    roomId,
    replyTo,
    replyQuoteText,
    onEditSubmit,
    onCancelReplyOrEdit,
    clearAttachment,
    onStopTyping,
    onSendImage,
    onSendFile,
    onSend,
  ]);

  const handleStartRecording = async () => {
    if (disabled || sending || isRecording || !onSendVoice) return;
    setInputError(null);
    try {
      setRecordMs(0);
      setLiveBars(Array.from({ length: WAVEFORM_BAR_COUNT }, () => 180));
      const active = await startVoiceRecording((ms, bars) => {
        setRecordMs(ms);
        setLiveBars(bars);
      });
      recorderRef.current = active;
      setIsRecording(true);
    } catch (err) {
      setInputError(
        err instanceof Error ? err.message : 'Нет доступа к микрофону',
      );
    }
  };

  const handleCancelRecording = () => {
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setIsRecording(false);
    setRecordMs(0);
  };

  const handleFinishRecording = async () => {
    const active = recorderRef.current;
    if (!active || !onSendVoice) return;
    recorderRef.current = null;
    setIsRecording(false);
    setSending(true);
    setInputError(null);

    const replyId = replyTo?.id;
    onCancelReplyOrEdit?.();

    try {
      const result = await active.stop();
      await onSendVoice(result, replyId);
    } catch (err) {
      setInputError(
        err instanceof Error
          ? err.message
          : 'Не удалось отправить голосовое сообщение',
      );
    } finally {
      setSending(false);
      setRecordMs(0);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Escape' && (replyTo || editingMessage)) {
      e.preventDefault();
      if (editingMessage) {
        setText(loadDraft(roomId));
      }
      onCancelReplyOrEdit?.();
      return;
    }

    if (
      e.key === 'ArrowUp' &&
      !text &&
      !attachment &&
      !editingMessage &&
      onRequestEditLastOwn
    ) {
      e.preventDefault();
      onRequestEditLastOwn();
      return;
    }

    if (e.key !== 'Enter') return;
    if (isCoarsePointerDevice()) return;
    if (!e.shiftKey) {
      e.preventDefault();
      void handleSubmit();
    }
  };

  const hasSendablePayload = Boolean(text.trim() || attachment);
  const showMicButton =
    !hasSendablePayload && !editingMessage && Boolean(onSendVoice);

  return (
    <div
      className={`shrink-0 bg-sidebar border-t border-border-subtle px-2.5 sm:px-3.5 pt-1.5 ${
        isKeyboardOpen ? 'pb-safe-keyboard' : 'pb-safe'
      }`}
    >
      <div className="mx-auto w-full max-w-[860px]">
      {/* @mentions autocomplete popover */}
      {mentionCandidates.length > 0 && (
        <div
          data-testid="mentions-popover"
          className="mb-2 p-1.5 rounded-xl bg-surface-elevated border border-border-default shadow-lg flex flex-col gap-0.5 max-h-44 overflow-y-auto animate-pop-in"
        >
          {mentionCandidates.map((m) => {
            const lp = m.userId.replace(/^@/, '').split(':')[0] ?? '';
            return (
              <button
                key={m.userId}
                type="button"
                onClick={() => handlePickMention(m)}
                className="w-full px-2.5 py-1.5 rounded-lg hover:bg-surface flex items-center justify-between gap-2 text-left cursor-pointer"
              >
                <span className="text-[13.5px] font-medium text-text-primary truncate">
                  {m.displayName}
                </span>
                <span className="text-[12px] text-accent-text font-mono">
                  @{lp}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* Reply / Edit bar */}
      {(replyTo || editingMessage) && (
        <div className="mb-2 px-3 py-2 rounded-xl bg-surface border border-border-subtle flex items-center justify-between gap-2 animate-pop-in">
          <div className="min-w-0 border-l-[3px] border-accent-text pl-2.5">
            <p className="text-[12px] leading-[16px] font-semibold text-accent-text truncate">
              {editingMessage
                ? 'Редактирование сообщения'
                : replyQuoteText
                  ? `Цитата от ${replyTo?.senderName || 'собеседника'}`
                  : `Ответ ${replyTo?.senderName || 'собеседнику'}`}
            </p>
            <p className="text-[12px] leading-[16px] text-text-secondary truncate">
              {editingMessage
                ? editingMessage.body
                : replyQuoteText || replyTo?.body}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              if (editingMessage) {
                setText(loadDraft(roomId));
              }
              onCancelReplyOrEdit?.();
            }}
            aria-label="Отменить"
            className="shrink-0 min-w-11 min-h-11 -my-1.5 -mr-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {/* Pending attachment preview */}
      {attachment && (
        <div className="mb-2 px-3 py-2 rounded-xl bg-surface border border-border-default flex items-center justify-between gap-3 animate-pop-in">
          <div className="min-w-0 flex items-center gap-2.5">
            {attachment.previewUrl ? (
              <img
                src={attachment.previewUrl}
                alt={attachment.file.name}
                className="w-11 h-11 rounded-lg object-cover border border-border-subtle shrink-0"
              />
            ) : (
              <span className="w-10 h-10 rounded-lg bg-accent-soft text-accent-text flex items-center justify-center shrink-0">
                📎
              </span>
            )}
            <div className="min-w-0">
              <p className="text-[13px] font-medium text-text-primary truncate">
                {attachment.file.name}
              </p>
              <p className="text-[11px] text-text-muted tabular-nums">
                {(attachment.file.size / 1024).toFixed(0)} КБ · E2EE
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={clearAttachment}
            aria-label="Убрать вложение"
            className="shrink-0 min-w-11 min-h-11 -my-1.5 -mr-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      )}

      {inputError && (
        <p role="alert" className="mb-2 text-[12px] leading-[16px] text-danger-text">
          {inputError}
        </p>
      )}

      {/* Voice Recording Bar */}
      {isRecording ? (
        <div
          className="min-h-11 flex items-center gap-2 animate-pop-in"
          data-testid="voice-recording-bar"
        >
          <button
            type="button"
            onClick={handleCancelRecording}
            aria-label="Отменить запись"
            className="shrink-0 min-w-11 min-h-11 rounded-full bg-danger-bg border border-danger-border text-danger-text hover:bg-danger-solid hover:text-white flex items-center justify-center transition-colors cursor-pointer"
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
              <polyline points="3 6 5 6 21 6" />
              <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
              <path d="M10 11v6" />
              <path d="M14 11v6" />
            </svg>
          </button>

          <div className="flex-1 min-w-0 h-11 px-3 rounded-2xl bg-surface border border-border-default flex items-center gap-2.5">
            <span className="shrink-0 w-2.5 h-2.5 rounded-full bg-danger-solid animate-rec-pulse" />
            <span className="shrink-0 text-[14px] font-semibold text-text-primary tabular-nums">
              {formatRecordingTimer(recordMs)}
            </span>
            <div className="flex-1 min-w-0 h-6 flex items-center gap-[2px]">
              {liveBars.map((val, idx) => {
                const heightPct = Math.max(
                  18,
                  Math.min(100, Math.round((val / 1024) * 100)),
                );
                return (
                  <span
                    key={idx}
                    className="flex-1 rounded-full bg-accent-text/80"
                    style={{ height: `${heightPct}%` }}
                  />
                );
              })}
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleFinishRecording()}
            aria-label="Отправить голосовое"
            className="shrink-0 min-w-11 min-h-11 rounded-full bg-accent-solid hover:bg-accent-hover text-white flex items-center justify-center transition-colors cursor-pointer"
          >
            <svg
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="12" y1="19" x2="12" y2="5" />
              <polyline points="5 12 12 5 19 12" />
            </svg>
          </button>
        </div>
      ) : (
        <div className="min-h-11 flex items-end gap-1.5">
          {/* Attachment button */}
          {(onSendImage || onSendFile) && !editingMessage && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                onChange={handleFileInputChange}
                className="hidden"
                aria-hidden="true"
              />
              <button
                type="button"
                disabled={disabled || sending}
                onClick={() => fileInputRef.current?.click()}
                aria-label="Прикрепить фото или файл"
                data-testid="attach-button"
                className="shrink-0 min-w-11 min-h-11 rounded-full text-text-secondary hover:text-text-primary hover:bg-surface-elevated disabled:opacity-45 flex items-center justify-center transition-colors cursor-pointer"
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
                  <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
                </svg>
              </button>
            </>
          )}

          <div className="relative flex-1 min-w-0">
            <EmojiPicker
              open={emojiOpen}
              onSelect={handleInsertEmoji}
              onClose={() => setEmojiOpen(false)}
            />

            <textarea
              ref={textareaRef}
              rows={1}
              value={text}
              disabled={disabled}
              onChange={handleChange}
              onKeyDown={handleKeyDown}
              onPaste={handlePaste}
              placeholder={
                disabled && disabledReason
                  ? disabledReason
                  : attachment
                    ? 'Добавить подпись…'
                    : editingMessage
                      ? 'Изменить сообщение…'
                      : 'Написать сообщение…'
              }
              aria-label="Текст сообщения"
              data-testid="message-input"
              className="w-full min-h-[42px] max-h-32 overflow-y-hidden pl-2 pr-10 py-2.5 rounded-xl bg-transparent border border-transparent text-[15px] leading-[21px] text-text-primary placeholder:text-text-muted resize-none focus:outline-none disabled:opacity-50"
            />

            <button
              type="button"
              disabled={disabled}
              onClick={() => setEmojiOpen((v) => !v)}
              aria-label="Открыть панель эмодзи"
              aria-expanded={emojiOpen}
              data-testid="emoji-toggle-button"
              className={`absolute right-0 bottom-0.5 w-10 h-10 rounded-full flex items-center justify-center transition-colors cursor-pointer disabled:opacity-45 ${
                emojiOpen
                  ? 'text-accent-text bg-accent-soft/60'
                  : 'text-text-secondary hover:text-text-primary hover:bg-surface-elevated'
              }`}
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.9"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="10" />
                <path d="M8 14s1.5 2 4 2 4-2 4-2" />
                <line x1="9" y1="9" x2="9.01" y2="9" />
                <line x1="15" y1="9" x2="15.01" y2="9" />
              </svg>
            </button>
          </div>

          {showMicButton ? (
            <button
              type="button"
              disabled={disabled || sending}
              onClick={() => void handleStartRecording()}
              aria-label="Записать голосовое сообщение"
              data-testid="mic-button"
              className="shrink-0 min-w-10 min-h-10 w-10 h-10 rounded-full text-text-secondary hover:text-accent-text hover:bg-surface-elevated disabled:opacity-45 transition-colors flex items-center justify-center cursor-pointer"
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
                <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                <line x1="12" y1="19" x2="12" y2="23" />
                <line x1="8" y1="23" x2="16" y2="23" />
              </svg>
            </button>
          ) : (
            <div className="relative shrink-0">
              {silentMenuOpen && !editingMessage && (
                <div
                  data-testid="silent-send-popover"
                  className="absolute right-0 bottom-13 z-30 whitespace-nowrap rounded-xl bg-surface-elevated border border-border-strong shadow-xl p-1 animate-pop-in"
                >
                  <button
                    type="button"
                    onClick={() => void handleSubmit(true)}
                    className="h-9 px-3 rounded-lg flex items-center gap-2 text-[13px] font-medium text-text-primary hover:bg-surface cursor-pointer"
                  >
                    <span aria-hidden="true">🔕</span>
                    <span>Отправить без звука</span>
                  </button>
                </div>
              )}
              <button
                type="button"
                disabled={disabled || sending || !hasSendablePayload}
                onClick={() => void handleSubmit(false)}
                onContextMenu={(e) => {
                  if (editingMessage || !hasSendablePayload) return;
                  e.preventDefault();
                  setSilentMenuOpen((v) => !v);
                }}
                onTouchStart={() => {
                  if (editingMessage || !hasSendablePayload) return;
                  sendLongPressRef.current = window.setTimeout(() => {
                    setSilentMenuOpen(true);
                  }, 400);
                }}
                onTouchEnd={() => {
                  if (sendLongPressRef.current !== null) {
                    window.clearTimeout(sendLongPressRef.current);
                    sendLongPressRef.current = null;
                  }
                }}
                aria-label={
                  editingMessage ? 'Сохранить изменения' : 'Отправить сообщение'
                }
                title={
                  editingMessage
                    ? 'Сохранить'
                    : 'Отправить (ПКМ или удержание — без звука)'
                }
                data-testid="send-button"
                className="shrink-0 min-w-11 min-h-11 rounded-full bg-accent-solid hover:bg-accent-hover active:bg-accent-active text-white disabled:opacity-45 transition-colors flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
              >
              {editingMessage ? (
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <polyline points="20 6 9 17 4 12" />
                </svg>
              ) : (
                <svg
                  className="w-5 h-5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <line x1="12" y1="19" x2="12" y2="5" />
                  <polyline points="5 12 12 5 19 12" />
                </svg>
              )}
              </button>
            </div>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
