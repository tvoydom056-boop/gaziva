import { useCallback, useEffect, useState } from 'react';
import {
  createMeetRoom,
  listMyMeetRooms,
  revokeMeetRoom,
  type MeetRoomRecord,
} from '../../lib/meetApi';
import { buildMeetLink } from '../../lib/meetLinks';
import { pluralRu } from '../../lib/plural';
import { CloseIcon } from '../call/CallIcons';
import {
  CheckIcon,
  CopyIcon,
  InfinityIcon,
  ShareIcon,
  TrashIcon,
  UsersIcon,
  VideoIcon,
} from './MeetIcons';

export interface MeetModalProps {
  open: boolean;
  accessToken: string | null;
  onClose: () => void;
  onJoinRoom?: (code: string, title: string) => void;
  previewRooms?: MeetRoomRecord[];
  previewCreatedCode?: string | null;
}

function formatShortDate(value: number | string): string {
  if (!value) return 'без срока';
  const ts = typeof value === 'number' ? (value < 1e12 ? value * 1000 : value) : value;
  const dt = new Date(ts);
  if (Number.isNaN(dt.getTime())) return '—';
  return `до ${new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
  }).format(dt)}`;
}

export function MeetModal({
  open,
  accessToken,
  onClose,
  onJoinRoom,
  previewRooms,
  previewCreatedCode = null,
}: MeetModalProps) {
  const [title, setTitle] = useState('');
  const [rooms, setRooms] = useState<MeetRoomRecord[]>(previewRooms ?? []);
  const [createdCode, setCreatedCode] = useState<string | null>(previewCreatedCode);
  const [createdTitle, setCreatedTitle] = useState<string>('Видеовстреча');
  const [loading, setLoading] = useState(false);
  const [creatingMode, setCreatingMode] = useState<'create' | 'join' | null>(null);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    if (previewRooms) {
      setRooms(previewRooms.filter((r) => !r.revoked));
      return;
    }
    if (!accessToken) return;
    setLoading(true);
    setError(null);
    try {
      const list = await listMyMeetRooms(accessToken);
      setRooms(list.filter((r) => !r.revoked));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось загрузить активные встречи',
      );
    } finally {
      setLoading(false);
    }
  }, [accessToken, previewRooms]);

  useEffect(() => {
    if (!open) return;
    void loadRooms();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, loadRooms, onClose]);

  useEffect(() => {
    if (previewCreatedCode !== undefined && previewCreatedCode !== null) {
      setCreatedCode(previewCreatedCode);
    }
  }, [previewCreatedCode]);

  if (!open) return null;

  const origin = previewRooms
    ? 'https://chat.gaziva.ru'
    : typeof window !== 'undefined'
      ? window.location.origin
      : 'https://chat.gaziva.ru';

  const createdLink = createdCode ? buildMeetLink(origin, createdCode) : null;

  const handleCopy = async (code: string) => {
    const link = buildMeetLink(origin, code);
    try {
      await navigator.clipboard.writeText(link);
      setCopiedCode(code);
      window.setTimeout(() => {
        setCopiedCode((prev) => (prev === code ? null : prev));
      }, 2000);
    } catch {
      setError('Не удалось скопировать ссылку');
    }
  };

  const handleShare = async (code: string, roomTitle: string) => {
    const link = buildMeetLink(origin, code);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: roomTitle || 'Видеовстреча Gaziva',
          text: 'Подключайся ко мне во встречу Gaziva без регистрации:',
          url: link,
        });
        return;
      } catch {
        // Пользователь отменил или Share недоступен — копируем ссылку
      }
    }
    await handleCopy(code);
  };

  const handleJoin = (code: string, roomTitle: string) => {
    if (onJoinRoom) {
      onJoinRoom(code, roomTitle);
      return;
    }
    if (typeof window !== 'undefined') {
      window.location.href = buildMeetLink(origin, code);
    }
  };

  const handleCreate = async (joinAfter: boolean) => {
    if (creatingMode) return;
    const cleanedTitle = title.trim();
    if (previewRooms) {
      const code = 'meet_preview_9x4k';
      const nextTitle = cleanedTitle || 'Поболтать с друзьями';
      setCreatedCode(code);
      setCreatedTitle(nextTitle);
      if (joinAfter) handleJoin(code, nextTitle);
      return;
    }
    if (!accessToken) {
      setError('Нужно войти в аккаунт, чтобы создать встречу');
      return;
    }

    setCreatingMode(joinAfter ? 'join' : 'create');
    setError(null);
    try {
      const created = await createMeetRoom(accessToken, {
        title: cleanedTitle || undefined,
      });
      const nextTitle = created.title || cleanedTitle || 'Видеовстреча';
      setCreatedCode(created.code);
      setCreatedTitle(nextTitle);
      setRooms((prev) => [created, ...prev.filter((r) => r.code !== created.code)]);
      setTitle('');
      if (joinAfter) {
        handleJoin(created.code, nextTitle);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось создать ссылку на встречу',
      );
    } finally {
      setCreatingMode(null);
    }
  };

  const handleRevoke = async (code: string) => {
    if (revokingCode) return;
    if (previewRooms) {
      setRooms((prev) => prev.filter((r) => r.code !== code));
      if (createdCode === code) setCreatedCode(null);
      return;
    }
    if (!accessToken) return;

    setRevokingCode(code);
    setError(null);
    try {
      await revokeMeetRoom(accessToken, code);
      setRooms((prev) => prev.filter((r) => r.code !== code));
      if (createdCode === code) setCreatedCode(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось закрыть встречу');
    } finally {
      setRevokingCode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-60 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="meet-modal-title"
      data-testid="meet-modal"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[460px] max-h-[88dvh] overflow-y-auto rounded-2xl bg-surface border border-border-default p-5 space-y-4 shadow-[0_16px_48px_rgba(0,0,0,0.65)] animate-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-3 min-w-0">
            <span className="shrink-0 w-10 h-10 rounded-xl bg-accent-soft border border-accent-solid/35 text-accent-text flex items-center justify-center">
              <VideoIcon className="w-5 h-5" />
            </span>
            <div className="min-w-0">
              <h2
                id="meet-modal-title"
                className="text-[17px] leading-[22px] font-semibold text-text-primary"
              >
                Видеовстреча по ссылке
              </h2>
              <p className="text-[12px] leading-[16px] text-text-secondary">
                <InfinityIcon className="w-3.5 h-3.5 text-accent-text inline align-[-2px] mr-1" />
                Без ограничений по времени · до 8 участников · без регистрации
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть"
            className="shrink-0 min-w-11 min-h-11 -mr-2 -mt-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <CloseIcon className="w-5 h-5" />
          </button>
        </div>

        {/* Create form */}
        <div className="space-y-2.5">
          <label className="block space-y-1.5">
            <span className="text-[13px] font-medium text-text-secondary">
              Название встречи (необязательно)
            </span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={80}
              placeholder="Поболтать с друзьями"
              data-testid="meet-title-input"
              className="w-full h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[14px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
            />
          </label>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              type="button"
              disabled={creatingMode !== null}
              onClick={() => void handleCreate(false)}
              data-testid="create-meet-button"
              className="min-h-11 px-4 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[14px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              {creatingMode === 'create' ? 'Создаём…' : 'Создать ссылку'}
            </button>
            <button
              type="button"
              disabled={creatingMode !== null}
              onClick={() => void handleCreate(true)}
              data-testid="create-and-join-meet-button"
              className="min-h-11 px-4 rounded-xl bg-surface-elevated border border-border-default hover:bg-canvas text-text-primary text-[14px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              {creatingMode === 'join' ? 'Открываем…' : 'Создать и зайти'}
            </button>
          </div>
        </div>

        {/* Ready link card */}
        {createdCode && createdLink && (
          <div
            className="p-3.5 rounded-2xl bg-accent-soft/65 border border-accent-solid/50 space-y-2.5 animate-pop-in"
            data-testid="created-meet-card"
          >
            <p className="text-[12px] font-semibold text-accent-text">
              Ссылка готова — отправьте её участникам
            </p>
            <p className="font-mono text-[12px] leading-[18px] text-text-primary bg-canvas/85 border border-border-subtle rounded-xl px-3 py-2 break-all select-all">
              {createdLink}
            </p>
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(createdCode)}
                className="min-h-11 px-2.5 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                {copiedCode === createdCode ? (
                  <>
                    <CheckIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>Готово</span>
                  </>
                ) : (
                  <>
                    <CopyIcon className="w-3.5 h-3.5 shrink-0" />
                    <span>Копия</span>
                  </>
                )}
              </button>
              <button
                type="button"
                onClick={() => void handleShare(createdCode, createdTitle)}
                className="min-h-11 px-2.5 rounded-xl bg-surface-elevated border border-border-default hover:bg-canvas text-text-primary text-[12px] font-medium inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <ShareIcon className="w-3.5 h-3.5 shrink-0" />
                <span>Поделиться</span>
              </button>
              <button
                type="button"
                onClick={() => handleJoin(createdCode, createdTitle)}
                className="min-h-11 px-2.5 rounded-xl bg-call-accept hover:bg-call-accept-hover text-white text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 transition-colors cursor-pointer"
              >
                <span>Войти</span>
              </button>
            </div>
          </div>
        )}

        {error && (
          <p
            role="alert"
            className="p-2.5 rounded-xl bg-danger-bg border border-danger-border text-[12px] leading-[17px] text-danger-text"
          >
            {error}
          </p>
        )}

        {/* Active rooms */}
        <div className="pt-2 border-t border-border-subtle space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-text-secondary">
              Активные встречи
            </h3>
            <span className="text-[12px] text-text-muted tabular-nums">
              {rooms.length}
            </span>
          </div>

          {loading ? (
            <p className="text-[13px] text-text-muted py-2">Загрузка…</p>
          ) : rooms.length === 0 ? (
            <p className="text-[13px] text-text-muted py-2">
              Открытых встреч пока нет
            </p>
          ) : (
            <ul className="space-y-2">
              {rooms.map((room) => {
                const roomTitle = room.title || 'Видеовстреча';
                const count = room.activeParticipants ?? 0;
                const names = room.participantNames ?? [];
                return (
                  <li
                    key={room.code}
                    className="p-3 rounded-xl bg-canvas border border-border-subtle space-y-2.5"
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0">
                        <p className="text-[14px] leading-[19px] font-semibold text-text-primary truncate">
                          {roomTitle}
                        </p>
                        <div className="mt-0.5 flex items-center gap-2 text-[12px] text-text-secondary flex-wrap">
                          <span className="inline-flex items-center gap-1 tabular-nums">
                            <UsersIcon
                              className={`w-3.5 h-3.5 ${count > 0 ? 'text-online' : 'text-text-muted'}`}
                            />
                            {count === 0
                              ? 'Пусто'
                              : `${count} ${pluralRu(count, ['участник', 'участника', 'участников'])}`}
                          </span>
                          <span className="text-text-muted">·</span>
                          <span className="text-text-muted tabular-nums">
                            {formatShortDate(room.expiresAt)}
                          </span>
                        </div>
                        {names.length > 0 && (
                          <p className="mt-1 text-[12px] text-text-muted truncate">
                            {names.join(', ')}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-text-muted">
                        ?meet={room.code}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleJoin(room.code, roomTitle)}
                        data-testid={`join-meet-room-${room.code}`}
                        className="flex-1 min-h-11 px-3 rounded-xl bg-accent-soft hover:bg-accent-solid border border-accent-solid/40 text-[12px] font-semibold text-accent-text hover:text-white transition-colors cursor-pointer"
                      >
                        Войти
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopy(room.code)}
                        aria-label={`Копировать ссылку на ${roomTitle}`}
                        className="min-h-11 px-3 rounded-xl bg-surface-elevated border border-border-default text-[12px] font-medium text-text-primary hover:bg-surface transition-colors cursor-pointer inline-flex items-center gap-1.5"
                      >
                        {copiedCode === room.code ? (
                          <>
                            <CheckIcon className="w-3.5 h-3.5 text-online" />
                            <span>Скопировано</span>
                          </>
                        ) : (
                          <>
                            <CopyIcon className="w-3.5 h-3.5" />
                            <span>Копировать</span>
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        disabled={revokingCode === room.code}
                        onClick={() => void handleRevoke(room.code)}
                        data-testid={`revoke-meet-room-${room.code}`}
                        aria-label={`Закрыть встречу ${roomTitle}`}
                        className="min-h-11 px-3 rounded-xl bg-danger-bg border border-danger-border text-[12px] font-medium text-danger-text hover:bg-danger-solid hover:text-white disabled:opacity-50 transition-colors cursor-pointer inline-flex items-center gap-1.5"
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                        <span>Закрыть</span>
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export default MeetModal;
