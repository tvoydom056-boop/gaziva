import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { useNotificationPrefs } from '../hooks/useNotificationPrefs';
import {
  customSoundIdToPreset,
  listCustomSounds,
  saveCustomSound,
  subscribeCustomSounds,
  type CustomSoundKind,
  type CustomSoundMeta,
} from '../lib/customSounds';
import { buildProfileLink, extractLocalpart } from '../lib/inviteLinks';
import {
  formatMuteRemaining,
  MUTE_FOREVER,
  setRoomSoundLocal,
} from '../lib/notificationPrefs';
import {
  MESSAGE_SOUND_PRESETS,
  playSoundOnce,
  RINGTONE_PRESETS,
  startRingtoneLoop,
  type SoundHandle,
} from '../lib/soundEngine';
import type { TimelineMessage } from '../lib/timelineAggregator';
import {
  downloadAndDecryptBlobUrl,
  downloadAndDecryptCachedBlobUrl,
  getCachedDecryptedMediaUrl,
} from '../matrix/media';
import { getServerNameForClient, normalizeMatrixUserId } from '../matrix/rooms';
import { Avatar } from './Avatar';
import type { GroupMemberEntry } from './ChatHeader';
import type { LightboxImageData } from './Lightbox';
import { LogOutIcon, TrashIcon } from './icons';
import { VoicePlayer } from './VoicePlayer';

type InfoTab = 'media' | 'voice' | 'files' | 'members';

export interface ChatInfoDrawerProps {
  open: boolean;
  client?: MatrixClient | null;
  roomId: string;
  title: string;
  avatarId: string;
  avatarMxc?: string | null;
  isSaved?: boolean;
  isGroup?: boolean;
  partnerUserId?: string | null;
  isOnline?: boolean;
  statusText: string;
  isMuted: boolean;
  messages: readonly TimelineMessage[];
  groupMembers?: readonly GroupMemberEntry[];
  onClose: () => void;
  onOpenSearch: () => void;
  onToggleMute: () => void;
  onSetRoomMute?: (muteUntil: number | null) => void;
  onRequestLeave?: () => void;
  onOpenLightbox: (data: LightboxImageData) => void;
  onMemberInvited?: () => void;
}

function formatFileSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} МБ`;
}

function MediaGridTile({
  client,
  message,
  onOpenLightbox,
}: {
  client?: MatrixClient | null;
  message: TimelineMessage;
  onOpenLightbox: (data: LightboxImageData) => void;
}) {
  const media = message.media;
  const initialUrl =
    media?.previewUrl ??
    (media?.file ? getCachedDecryptedMediaUrl(media.file) : undefined) ??
    null;

  const [url, setUrl] = useState<string | null>(initialUrl);

  useEffect(() => {
    if (!media) return;
    if (media.previewUrl) {
      setUrl(media.previewUrl);
      return;
    }
    if (!client || !media.file) return;

    const cached = getCachedDecryptedMediaUrl(media.file);
    if (cached) {
      setUrl(cached);
      return;
    }

    let cancelled = false;
    // URL owned by MediaLruCache — do NOT revoke on unmount!
    void downloadAndDecryptCachedBlobUrl(client, media.file, media.mimeType)
      .then((resolved) => {
        if (!cancelled) setUrl(resolved);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [client, media]);

  if (!media) return null;

  return (
    <button
      type="button"
      disabled={!url}
      onClick={() => {
        if (!url) return;
        onOpenLightbox({
          url,
          filename: media.filename || 'photo.jpg',
          caption: message.body !== media.filename ? message.body : undefined,
        });
      }}
      aria-label={`Открыть ${media.filename || 'фото'}`}
      className="aspect-square rounded-lg overflow-hidden bg-surface-elevated border border-border-subtle cursor-pointer disabled:cursor-default focus-visible:outline-2"
    >
      {url ? (
        <img
          src={url}
          alt={media.filename || 'Фото'}
          className="w-full h-full object-cover hover:scale-105 transition-transform"
          loading="lazy"
        />
      ) : (
        <div className="w-full h-full animate-pulse bg-surface-elevated" />
      )}
    </button>
  );
}

interface DirectoryCandidate {
  userId: string;
  displayName: string;
  avatarMxc: string | null;
}

export function ChatInfoDrawer({
  open,
  client,
  roomId,
  title,
  avatarId,
  avatarMxc,
  isSaved = false,
  isGroup = false,
  partnerUserId = null,
  isOnline = false,
  statusText,
  isMuted,
  messages,
  groupMembers = [],
  onClose,
  onOpenSearch,
  onToggleMute,
  onSetRoomMute,
  onRequestLeave,
  onOpenLightbox,
  onMemberInvited,
}: ChatInfoDrawerProps) {
  const notifPrefs = useNotificationPrefs();
  const [tab, setTab] = useState<InfoTab>('media');
  const [copiedLink, setCopiedLink] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [muteMenuOpen, setMuteMenuOpen] = useState(false);
  const [customSounds, setCustomSounds] = useState<CustomSoundMeta[]>([]);
  const [uploadingSoundKind, setUploadingSoundKind] = useState<CustomSoundKind | null>(
    null,
  );
  const [soundFeedback, setSoundFeedback] = useState<string | null>(null);
  const [soundError, setSoundError] = useState<string | null>(null);
  const [playingPreview, setPlayingPreview] = useState<'message' | 'ringtone' | null>(
    null,
  );
  const messageSoundInputRef = useRef<HTMLInputElement | null>(null);
  const ringtoneInputRef = useRef<HTMLInputElement | null>(null);
  const previewHandleRef = useRef<SoundHandle | null>(null);
  const previewTimerRef = useRef<number | null>(null);

  const stopSoundPreview = () => {
    if (previewTimerRef.current !== null) {
      window.clearTimeout(previewTimerRef.current);
      previewTimerRef.current = null;
    }
    if (previewHandleRef.current) {
      previewHandleRef.current.stop();
      previewHandleRef.current = null;
    }
    setPlayingPreview(null);
  };

  useEffect(() => {
    if (!open) {
      stopSoundPreview();
      return;
    }
    const refreshSounds = () => {
      void listCustomSounds().then(setCustomSounds);
    };
    refreshSounds();
    const unsub = subscribeCustomSounds(refreshSounds);
    return () => {
      unsub();
      stopSoundPreview();
    };
  }, [open]);

  const handleTogglePreview = (kind: 'message' | 'ringtone') => {
    if (playingPreview === kind) {
      stopSoundPreview();
      return;
    }
    stopSoundPreview();
    if (kind === 'message') {
      const sid =
        roomOverride?.soundId ||
        (isGroup ? notifPrefs.group.soundId : notifPrefs.direct.soundId);
      if (!sid || sid === 'none') return;
      previewHandleRef.current = playSoundOnce(sid, {
        volume: notifPrefs.volume,
        deviceId: notifPrefs.outputDeviceId,
      });
      setPlayingPreview('message');
      previewTimerRef.current = window.setTimeout(() => {
        stopSoundPreview();
      }, 4500);
    } else {
      const rid = roomOverride?.ringtoneId || notifPrefs.calls.ringtoneId;
      if (!rid || rid === 'none') return;
      previewHandleRef.current = startRingtoneLoop(rid, {
        volume: notifPrefs.calls.ringVolume,
        deviceId: notifPrefs.calls.ringtoneDeviceId,
      });
      setPlayingPreview('ringtone');
      previewTimerRef.current = window.setTimeout(() => {
        stopSoundPreview();
      }, 5000);
    }
  };

  const handleUploadCustomSound = async (
    e: ChangeEvent<HTMLInputElement>,
    kind: 'message' | 'ringtone',
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingSoundKind(kind);
    setSoundFeedback(null);
    setSoundError(null);
    try {
      const saved = await saveCustomSound(file, kind);
      const preset = customSoundIdToPreset(saved.id);
      if (kind === 'message') {
        setRoomSoundLocal(roomId, { soundId: preset });
      } else {
        setRoomSoundLocal(roomId, { ringtoneId: preset });
      }
      setCustomSounds(await listCustomSounds());
      setSoundFeedback(`Загружен и выбран: ${saved.name}`);
    } catch (err) {
      setSoundError(
        err instanceof Error ? err.message : 'Не удалось загрузить аудиофайл',
      );
    } finally {
      setUploadingSoundKind(null);
    }
  };

  const roomOverride = notifPrefs.rooms[roomId];
  const muteRemaining = formatMuteRemaining(roomOverride?.muteUntil);

  // Add member panel (groups)
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [memberQuery, setMemberQuery] = useState('');
  const [memberResults, setMemberResults] = useState<DirectoryCandidate[]>([]);
  const [searchingMembers, setSearchingMembers] = useState(false);
  const [invitingUserId, setInvitingUserId] = useState<string | null>(null);
  const [inviteFeedback, setInviteFeedback] = useState<string | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  useEffect(() => {
    setTab('media');
    setAddMemberOpen(false);
    setMemberQuery('');
    setMemberResults([]);
    setInviteFeedback(null);
    setInviteError(null);
    setSoundFeedback(null);
    setSoundError(null);
    stopSoundPreview();
  }, [roomId]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const existingMemberIds = useMemo(
    () => new Set(groupMembers.map((m) => m.userId)),
    [groupMembers],
  );

  // Live directory search when adding members to a group
  useEffect(() => {
    if (!addMemberOpen || !client) {
      setMemberResults([]);
      return;
    }
    const term = memberQuery.trim();
    if (!term) {
      setMemberResults([]);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearchingMembers(true);
      const serverName = getServerNameForClient(client);
      const myUserId = client.getUserId();
      void client
        .searchUserDirectory({ term, limit: 20 })
        .then((res) => {
          if (cancelled) return;
          const filtered: DirectoryCandidate[] = res.results
            .filter(
              (u) =>
                u.user_id.endsWith(`:${serverName}`) &&
                u.user_id !== myUserId &&
                !existingMemberIds.has(u.user_id),
            )
            .map((u) => ({
              userId: u.user_id,
              displayName: u.display_name || extractLocalpart(u.user_id),
              avatarMxc: u.avatar_url ?? null,
            }));
          setMemberResults(filtered);
        })
        .catch(() => {
          if (!cancelled) setMemberResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingMembers(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [addMemberOpen, client, memberQuery, existingMemberIds]);

  const mediaMessages = useMemo(
    () =>
      messages
        .filter((m) => m.kind === 'image' && !m.isDeleted && Boolean(m.media))
        .reverse(),
    [messages],
  );

  const voiceMessages = useMemo(
    () =>
      messages
        .filter((m) => m.kind === 'voice' && !m.isDeleted && Boolean(m.media))
        .reverse(),
    [messages],
  );

  const fileMessages = useMemo(
    () =>
      messages
        .filter((m) => m.kind === 'file' && !m.isDeleted && Boolean(m.media))
        .reverse(),
    [messages],
  );

  if (!open) return null;

  const subtitle = isSaved
    ? 'Личные заметки · E2EE'
    : isGroup
      ? `${Math.max(1, groupMembers.length)} участников`
      : partnerUserId
        ? `@${extractLocalpart(partnerUserId)}`
        : statusText;

  const handleCopyPartnerLink = async () => {
    const target = partnerUserId || client?.getUserId() || '';
    if (!target) return;
    const link = buildProfileLink(window.location.origin, target);
    try {
      await navigator.clipboard.writeText(link);
      setCopiedLink(true);
      window.setTimeout(() => setCopiedLink(false), 2000);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleInviteUser = async (rawUserIdOrLogin: string) => {
    if (!client || invitingUserId) return;
    const serverName = getServerNameForClient(client);
    const normalized = normalizeMatrixUserId(rawUserIdOrLogin, serverName);
    if (!normalized || !normalized.endsWith(`:${serverName}`)) {
      setInviteError(`Можно добавлять только пользователей ${serverName}`);
      return;
    }
    setInvitingUserId(normalized);
    setInviteError(null);
    setInviteFeedback(null);
    try {
      await client.invite(roomId, normalized);
      setInviteFeedback(`Приглашение отправлено ${normalized}`);
      setMemberQuery('');
      setMemberResults([]);
      onMemberInvited?.();
    } catch (err) {
      setInviteError(
        err instanceof Error ? err.message : 'Не удалось пригласить участника',
      );
    } finally {
      setInvitingUserId(null);
    }
  };

  const handleDownloadFile = async (msg: TimelineMessage) => {
    if (!client || !msg.media?.file || downloadingId) return;
    setDownloadingId(msg.id);
    setFileError(null);
    let handle: { url: string; revoke: () => void } | null = null;
    try {
      handle = await downloadAndDecryptBlobUrl(
        client,
        msg.media.file,
        msg.media.mimeType,
      );
      const a = document.createElement('a');
      a.href = handle.url;
      a.download = msg.media.filename || msg.body || 'file';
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
      setDownloadingId(null);
    }
  };

  const tabs: Array<{ id: InfoTab; label: string; count: number }> = [
    { id: 'media', label: 'Медиа', count: mediaMessages.length },
    { id: 'voice', label: 'Голосовые', count: voiceMessages.length },
    { id: 'files', label: 'Файлы', count: fileMessages.length },
  ];
  if (isGroup) {
    tabs.push({
      id: 'members',
      label: 'Участники',
      count: groupMembers.length,
    });
  }

  return (
    <>
      {/* Backdrop only for <1200px overlay mode */}
      <button
        type="button"
        aria-label="Закрыть информацию о чате"
        onClick={onClose}
        className="fixed inset-0 z-40 bg-black/55 backdrop-blur-xs min-[1200px]:hidden cursor-default"
      />

      <aside
        aria-label="Информация о чате"
        data-testid="chat-info-drawer"
        className="fixed inset-0 md:left-auto md:w-[320px] z-40 min-[1200px]:static min-[1200px]:inset-auto min-[1200px]:z-auto min-[1200px]:w-[320px] shrink-0 h-full bg-sidebar border-l border-border-subtle flex flex-col overflow-hidden animate-slide-in-right min-[1200px]:animate-none"
      >
        {/* Header */}
        <header className="shrink-0 pt-safe h-14 px-2 border-b border-border-subtle flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={onClose}
              aria-label="Назад к чату"
              className="md:hidden min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
            >
              <svg
                className="w-5 h-5"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.1"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <polyline points="15 18 9 12 15 6" />
              </svg>
            </button>
            <h2 className="pl-2 md:pl-2.5 text-[15px] leading-[20px] font-semibold text-text-primary truncate">
              {isGroup ? 'О группе' : 'Информация'}
            </h2>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть панель"
            className="hidden md:flex min-w-11 min-h-11 rounded-xl items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </header>

        {/* Scrollable body */}
        <div className="flex-1 min-h-0 overflow-y-auto pb-safe">
          {/* Profile summary */}
          <div className="px-4 pt-5 pb-4 flex flex-col items-center text-center border-b border-border-subtle">
            <Avatar
              id={avatarId}
              name={title}
              client={client}
              avatarMxc={avatarMxc}
              size="profile"
              isSaved={isSaved}
              isOnline={isOnline}
              showPresence={!isGroup && !isSaved}
              presenceRingClass="border-sidebar"
            />
            <h3 className="mt-3 text-[18px] leading-[23px] font-semibold text-text-primary truncate max-w-full">
              {title}
            </h3>
            <p className="mt-0.5 text-[13px] leading-[18px] text-text-secondary font-mono truncate max-w-full">
              {subtitle}
            </p>
            {!isSaved && !isGroup && (
              <p
                className={`mt-1 text-[12px] leading-[16px] ${
                  isOnline ? 'text-online' : 'text-text-muted'
                }`}
              >
                {statusText}
              </p>
            )}

            {/* 3 action pill buttons */}
            <div className="mt-4 w-full grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => {
                  onOpenSearch();
                  if (window.innerWidth < 1200) {
                    onClose();
                  }
                }}
                className="min-h-11 px-2 py-2 rounded-2xl bg-surface hover:bg-surface-elevated border border-border-subtle flex flex-col items-center justify-center gap-1 text-[12px] font-medium text-text-primary transition-colors cursor-pointer"
              >
                <svg
                  className="w-4 h-4 text-accent-text"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <span>Поиск</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  if (onSetRoomMute) {
                    if (isMuted) {
                      onSetRoomMute(null);
                      setMuteMenuOpen(false);
                    } else {
                      setMuteMenuOpen((v) => !v);
                    }
                  } else {
                    onToggleMute();
                  }
                }}
                aria-pressed={isMuted}
                className={`min-h-11 px-2 py-2 rounded-2xl border flex flex-col items-center justify-center gap-1 text-[12px] font-medium transition-colors cursor-pointer ${
                  isMuted
                    ? 'bg-accent-soft border-accent-solid/50 text-accent-text'
                    : 'bg-surface hover:bg-surface-elevated border-border-subtle text-text-primary'
                }`}
              >
                <span className="text-[15px] leading-none" aria-hidden="true">
                  {isMuted ? '🔇' : '🔔'}
                </span>
                <span className="truncate max-w-full">
                  {isMuted
                    ? muteRemaining && muteRemaining !== 'навсегда'
                      ? muteRemaining
                      : 'Без звука'
                    : 'Звук'}
                </span>
              </button>

              {isGroup ? (
                <button
                  type="button"
                  onClick={() => {
                    setTab('members');
                    setAddMemberOpen(true);
                  }}
                  className="min-h-11 px-2 py-2 rounded-2xl bg-surface hover:bg-surface-elevated border border-border-subtle flex flex-col items-center justify-center gap-1 text-[12px] font-medium text-text-primary transition-colors cursor-pointer"
                >
                  <svg
                    className="w-4 h-4 text-accent-text"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                    <circle cx="8.5" cy="7" r="4" />
                    <line x1="20" y1="8" x2="20" y2="14" />
                    <line x1="23" y1="11" x2="17" y2="11" />
                  </svg>
                  <span>Добавить</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleCopyPartnerLink()}
                  className="min-h-11 px-2 py-2 rounded-2xl bg-surface hover:bg-surface-elevated border border-border-subtle flex flex-col items-center justify-center gap-1 text-[12px] font-medium text-text-primary transition-colors cursor-pointer"
                >
                  <svg
                    className="w-4 h-4 text-accent-text"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                  <span>{copiedLink ? 'Готово ✓' : 'Ссылка'}</span>
                </button>
              )}
            </div>

            {/* Mute duration picker */}
            {muteMenuOpen && onSetRoomMute && !isMuted && (
              <div className="mt-2.5 w-full grid grid-cols-2 gap-1.5 animate-pop-in">
                {[
                  { label: 'На 1 час', ms: 3_600_000 },
                  { label: 'На 8 часов', ms: 8 * 3_600_000 },
                  { label: 'На 2 дня', ms: 48 * 3_600_000 },
                  { label: 'Навсегда', ms: null },
                ].map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    onClick={() => {
                      onSetRoomMute(
                        opt.ms === null ? MUTE_FOREVER : Date.now() + opt.ms,
                      );
                      setMuteMenuOpen(false);
                    }}
                    className="h-9 px-2 rounded-xl bg-surface hover:bg-surface-elevated border border-border-default text-[12px] font-medium text-text-primary cursor-pointer"
                  >
                    🔇 {opt.label}
                  </button>
                ))}
              </div>
            )}

            {/* Per-chat sound & contact ringtone */}
            {!isSaved && (
              <div className="mt-3 w-full space-y-2 text-left pt-3 border-t border-border-subtle">
                <input
                  ref={messageSoundInputRef}
                  type="file"
                  accept="audio/*,.mp3,.ogg,.oga,.wav,.m4a,.aac,.webm"
                  onChange={(e) => void handleUploadCustomSound(e, 'message')}
                  className="hidden"
                  aria-hidden="true"
                />
                <input
                  ref={ringtoneInputRef}
                  type="file"
                  accept="audio/*,.mp3,.ogg,.oga,.wav,.m4a,.aac,.webm"
                  onChange={(e) => void handleUploadCustomSound(e, 'ringtone')}
                  className="hidden"
                  aria-hidden="true"
                />

                <div className="flex items-center gap-1.5">
                  <label className="min-w-0 flex-1 flex flex-col gap-0.5">
                    <span className="text-[11px] text-text-muted">Звук чата</span>
                    <select
                      aria-label="Звук чата"
                      value={roomOverride?.soundId ?? ''}
                      onChange={(e) => {
                        setSoundFeedback(null);
                        setSoundError(null);
                        setRoomSoundLocal(roomId, { soundId: e.target.value });
                      }}
                      className="w-full h-9 px-2.5 rounded-xl bg-surface border border-border-default text-[12.5px] text-text-primary cursor-pointer"
                    >
                      <option value="">По умолчанию</option>
                      {MESSAGE_SOUND_PRESETS.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.label}
                        </option>
                      ))}
                      {customSounds.map((s) => (
                        <option key={s.id} value={customSoundIdToPreset(s.id)}>
                          ♪ {s.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => handleTogglePreview('message')}
                    aria-label={
                      playingPreview === 'message'
                        ? 'Остановить звук чата'
                        : 'Прослушать звук чата'
                    }
                    title={playingPreview === 'message' ? 'Стоп' : 'Прослушать'}
                    className="shrink-0 self-end w-9 h-9 rounded-xl bg-surface border border-border-default text-text-primary hover:bg-surface-elevated flex items-center justify-center text-[12px] cursor-pointer"
                  >
                    {playingPreview === 'message' ? '■' : '▶'}
                  </button>
                  <button
                    type="button"
                    disabled={uploadingSoundKind !== null}
                    onClick={() => messageSoundInputRef.current?.click()}
                    aria-label="Загрузить свой звук для чата"
                    title="Загрузить свой звук (MP3, OGG, WAV, M4A · до 1 МБ, 15 с)"
                    data-testid="upload-chat-sound-button"
                    className="shrink-0 self-end w-9 h-9 rounded-xl bg-surface border border-border-default text-text-secondary hover:text-text-primary hover:bg-surface-elevated disabled:opacity-50 flex items-center justify-center cursor-pointer"
                  >
                    <svg
                      className="w-4 h-4"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                      <polyline points="17 8 12 3 7 8" />
                      <line x1="12" y1="3" x2="12" y2="15" />
                    </svg>
                  </button>
                </div>

                {!isGroup && (
                  <div className="flex items-center gap-1.5">
                    <label className="min-w-0 flex-1 flex flex-col gap-0.5">
                      <span className="text-[11px] text-text-muted">
                        Рингтон контакта
                      </span>
                      <select
                        aria-label="Рингтон контакта"
                        value={roomOverride?.ringtoneId ?? ''}
                        onChange={(e) => {
                          setSoundFeedback(null);
                          setSoundError(null);
                          setRoomSoundLocal(roomId, { ringtoneId: e.target.value });
                        }}
                        className="w-full h-9 px-2.5 rounded-xl bg-surface border border-border-default text-[12.5px] text-text-primary cursor-pointer"
                      >
                        <option value="">По умолчанию</option>
                        {RINGTONE_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                        {customSounds.map((s) => (
                          <option key={s.id} value={customSoundIdToPreset(s.id)}>
                            ♪ {s.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => handleTogglePreview('ringtone')}
                      aria-label={
                        playingPreview === 'ringtone'
                          ? 'Остановить рингтон контакта'
                          : 'Прослушать рингтон контакта'
                      }
                      title={playingPreview === 'ringtone' ? 'Стоп' : 'Прослушать'}
                      className="shrink-0 self-end w-9 h-9 rounded-xl bg-surface border border-border-default text-text-primary hover:bg-surface-elevated flex items-center justify-center text-[12px] cursor-pointer"
                    >
                      {playingPreview === 'ringtone' ? '■' : '▶'}
                    </button>
                    <button
                      type="button"
                      disabled={uploadingSoundKind !== null}
                      onClick={() => ringtoneInputRef.current?.click()}
                      aria-label="Загрузить свой рингтон для контакта"
                      title="Загрузить свой рингтон (MP3, OGG, WAV, M4A · до 5 МБ, 60 с)"
                      data-testid="upload-contact-ringtone-button"
                      className="shrink-0 self-end w-9 h-9 rounded-xl bg-surface border border-border-default text-text-secondary hover:text-text-primary hover:bg-surface-elevated disabled:opacity-50 flex items-center justify-center cursor-pointer"
                    >
                      <svg
                        className="w-4 h-4"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                        <polyline points="17 8 12 3 7 8" />
                        <line x1="12" y1="3" x2="12" y2="15" />
                      </svg>
                    </button>
                  </div>
                )}

                {uploadingSoundKind && (
                  <p className="text-[11.5px] text-text-secondary">
                    Проверяем и сохраняем звук…
                  </p>
                )}
                {soundFeedback && (
                  <p className="text-[11.5px] text-online truncate">
                    {soundFeedback}
                  </p>
                )}
                {soundError && (
                  <p role="alert" className="text-[11.5px] text-danger-text">
                    {soundError}
                  </p>
                )}
              </div>
            )}
          </div>

          {/* Section Tabs */}
          <div className="sticky top-0 z-10 bg-sidebar border-b border-border-subtle flex items-center px-1.5 overflow-x-auto no-scrollbar">
            {tabs.map((item) => {
              const active = item.id === tab;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`relative shrink-0 h-11 px-3 text-[13px] font-medium flex items-center gap-1.5 transition-colors cursor-pointer ${
                    active
                      ? 'text-accent-text'
                      : 'text-text-secondary hover:text-text-primary'
                  }`}
                >
                  <span>{item.label}</span>
                  {item.count > 0 && (
                    <span className="text-[11px] text-text-muted tabular-nums">
                      {item.count}
                    </span>
                  )}
                  {active && (
                    <span className="absolute inset-x-2 bottom-0 h-[2.5px] rounded-full bg-accent-solid" />
                  )}
                </button>
              );
            })}
          </div>

          {/* Tab Content */}
          <div className="p-3">
            {tab === 'media' && (
              mediaMessages.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-text-muted">
                  Фотографий пока нет
                </p>
              ) : (
                <div
                  className="grid grid-cols-3 gap-1"
                  data-testid="chat-info-media-grid"
                >
                  {mediaMessages.map((msg) => (
                    <MediaGridTile
                      key={msg.id}
                      client={client}
                      message={msg}
                      onOpenLightbox={onOpenLightbox}
                    />
                  ))}
                </div>
              )
            )}

            {tab === 'voice' && (
              voiceMessages.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-text-muted">
                  Голосовых сообщений пока нет
                </p>
              ) : (
                <div className="space-y-2.5">
                  {voiceMessages.map((msg) =>
                    msg.media ? (
                      <div
                        key={msg.id}
                        className="p-2.5 rounded-2xl bg-surface border border-border-subtle"
                      >
                        <p className="mb-1.5 text-[11px] font-medium text-text-muted truncate">
                          {msg.senderName || 'Участник'}
                        </p>
                        <VoicePlayer
                          client={client}
                          media={msg.media}
                          isOwn={false}
                          transcript={msg.transcript}
                        />
                      </div>
                    ) : null,
                  )}
                </div>
              )
            )}

            {tab === 'files' && (
              <div className="space-y-2">
                {fileError && (
                  <p role="alert" className="text-[12px] text-danger-text">
                    {fileError}
                  </p>
                )}
                {fileMessages.length === 0 ? (
                  <p className="py-8 text-center text-[13px] text-text-muted">
                    Файлов пока нет
                  </p>
                ) : (
                  fileMessages.map((msg) => (
                    <button
                      key={msg.id}
                      type="button"
                      disabled={downloadingId === msg.id}
                      onClick={() => void handleDownloadFile(msg)}
                      className="w-full p-2.5 rounded-xl bg-surface hover:bg-surface-elevated border border-border-subtle flex items-center gap-3 text-left transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <span className="shrink-0 w-10 h-10 rounded-xl bg-accent-soft text-accent-text flex items-center justify-center">
                        📎
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-[13px] font-medium text-text-primary truncate">
                          {msg.media?.filename || msg.body || 'Файл'}
                        </p>
                        <p className="text-[11px] text-text-muted tabular-nums">
                          {downloadingId === msg.id
                            ? 'Расшифровка…'
                            : formatFileSize(msg.media?.size) || 'Скачать E2EE'}
                        </p>
                      </div>
                    </button>
                  ))
                )}
              </div>
            )}

            {tab === 'members' && isGroup && (
              <div className="space-y-2.5">
                <button
                  type="button"
                  onClick={() => setAddMemberOpen((v) => !v)}
                  className="w-full min-h-11 px-3 rounded-xl bg-accent-soft border border-accent-solid/40 text-accent-text hover:text-text-primary text-[13px] font-semibold transition-colors cursor-pointer"
                >
                  {addMemberOpen ? 'Скрыть поиск' : '+ Добавить участника'}
                </button>

                {addMemberOpen && (
                  <div className="p-2.5 rounded-xl bg-surface border border-border-default space-y-2 animate-pop-in">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={memberQuery}
                        onChange={(e) => setMemberQuery(e.target.value)}
                        placeholder="Поиск по имени или логину…"
                        aria-label="Поиск участника для приглашения"
                        className="flex-1 min-w-0 h-11 px-3 rounded-xl bg-canvas border border-border-subtle text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
                      />
                      <button
                        type="button"
                        disabled={!memberQuery.trim() || Boolean(invitingUserId)}
                        onClick={() => void handleInviteUser(memberQuery)}
                        className="shrink-0 min-h-11 px-3 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold disabled:opacity-50 cursor-pointer"
                      >
                        Добавить
                      </button>
                    </div>

                    {searchingMembers && (
                      <p className="text-[12px] text-text-muted px-1">Поиск…</p>
                    )}

                    {memberResults.length > 0 && (
                      <div className="space-y-1 max-h-44 overflow-y-auto">
                        {memberResults.map((cand) => (
                          <button
                            key={cand.userId}
                            type="button"
                            disabled={invitingUserId === cand.userId}
                            onClick={() => void handleInviteUser(cand.userId)}
                            className="w-full px-2 py-1.5 rounded-xl hover:bg-surface-elevated flex items-center gap-2.5 text-left transition-colors cursor-pointer"
                          >
                            <Avatar
                              id={cand.userId}
                              name={cand.displayName}
                              client={client}
                              avatarMxc={cand.avatarMxc}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <p className="text-[13px] font-medium text-text-primary truncate">
                                {cand.displayName}
                              </p>
                              <p className="text-[11px] text-text-muted font-mono truncate">
                                @{extractLocalpart(cand.userId)}
                              </p>
                            </div>
                            <span className="text-[12px] font-semibold text-accent-text">
                              +
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {inviteFeedback && (
                      <p className="text-[12px] text-online px-1">
                        {inviteFeedback}
                      </p>
                    )}
                    {inviteError && (
                      <p role="alert" className="text-[12px] text-danger-text px-1">
                        {inviteError}
                      </p>
                    )}
                  </div>
                )}

                <ul className="space-y-1">
                  {groupMembers.map((m) => (
                    <li
                      key={m.userId}
                      className="px-2 py-2 rounded-xl hover:bg-surface flex items-center gap-2.5"
                    >
                      <Avatar
                        id={m.userId}
                        name={m.displayName}
                        client={client}
                        avatarMxc={m.avatarMxc}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] leading-[19px] font-medium text-text-primary truncate">
                          {m.displayName}
                        </p>
                        <p className="text-[11px] leading-[15px] text-text-muted font-mono truncate">
                          @{extractLocalpart(m.userId)}
                        </p>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
          {!isSaved && onRequestLeave && (
            <div className="px-4 py-3 border-t border-border-subtle">
              <button
                type="button"
                onClick={onRequestLeave}
                data-testid="drawer-leave-button"
                className="w-full min-h-11 px-3 rounded-xl flex items-center justify-center gap-2 text-[14px] font-medium text-danger-text bg-danger-bg/60 hover:bg-danger-bg border border-danger-border transition-colors cursor-pointer"
              >
                {isGroup ? (
                  <LogOutIcon className="w-4 h-4 shrink-0" />
                ) : (
                  <TrashIcon className="w-4 h-4 shrink-0" />
                )}
                <span>{isGroup ? 'Покинуть группу' : 'Удалить чат'}</span>
              </button>
            </div>
          )}
        </div>
      </aside>
    </>
  );
}

export default ChatInfoDrawer;
