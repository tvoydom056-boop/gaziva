import { useEffect, useState, type FormEvent } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { extractLocalpart } from '../lib/inviteLinks';
import { Avatar } from './Avatar';
import { CloseIcon } from './icons';

interface DirectoryUser {
  userId: string;
  displayName: string;
  avatarMxc: string | null;
}

export interface NewChatModalProps {
  open: boolean;
  client?: MatrixClient | null;
  serverName: string;
  initialTab?: 'direct' | 'group';
  onClose: () => void;
  onCreateDirect: (username: string) => Promise<void>;
  onCreateGroup: (name: string, usernames: string[]) => Promise<void>;
  onOpenInviteModal?: () => void;
}

export function NewChatModal({
  open,
  client,
  serverName,
  initialTab = 'direct',
  onClose,
  onCreateDirect,
  onCreateGroup,
  onOpenInviteModal,
}: NewChatModalProps) {
  const [tab, setTab] = useState<'direct' | 'group'>(initialTab);
  const [searchTerm, setSearchTerm] = useState('');
  const [directoryResults, setDirectoryResults] = useState<DirectoryUser[]>([]);
  const [searching, setSearching] = useState(false);

  const [groupName, setGroupName] = useState('');
  const [selectedGroupUsers, setSelectedGroupUsers] = useState<DirectoryUser[]>(
    [],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
      setError(null);
    }
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, busy, onClose]);

  // Live contact search via Matrix User Directory (250ms debounce, strictly same serverName)
  useEffect(() => {
    if (!open || !client) {
      setDirectoryResults([]);
      setSearching(false);
      return;
    }

    const trimmed = searchTerm.trim();
    if (!trimmed) {
      setDirectoryResults([]);
      setSearching(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      setSearching(true);
      const myUserId = client.getUserId();
      void client
        .searchUserDirectory({ term: trimmed, limit: 20 })
        .then((res) => {
          if (cancelled) return;
          const filtered: DirectoryUser[] = res.results
            .filter(
              (u) =>
                u.user_id.endsWith(`:${serverName}`) &&
                u.user_id !== myUserId,
            )
            .map((u) => ({
              userId: u.user_id,
              displayName: u.display_name || extractLocalpart(u.user_id),
              avatarMxc: u.avatar_url ?? null,
            }));
          setDirectoryResults(filtered);
        })
        .catch(() => {
          if (!cancelled) setDirectoryResults([]);
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, client, searchTerm, serverName]);

  if (!open) return null;

  const handleClose = () => {
    if (busy) return;
    setError(null);
    onClose();
  };

  const handlePickDirectUser = async (userIdOrLogin: string) => {
    if (busy || !userIdOrLogin.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await onCreateDirect(userIdOrLogin.trim());
      setSearchTerm('');
      setDirectoryResults([]);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать чат');
    } finally {
      setBusy(false);
    }
  };

  const toggleGroupCandidate = (candidate: DirectoryUser) => {
    setSelectedGroupUsers((prev) => {
      const exists = prev.some((u) => u.userId === candidate.userId);
      if (exists) {
        return prev.filter((u) => u.userId !== candidate.userId);
      }
      return [...prev, candidate];
    });
  };

  const handleAddManualToGroup = () => {
    const raw = searchTerm.trim();
    if (!raw) return;
    const localpart = extractLocalpart(raw);
    if (!localpart) return;
    const userId = raw.startsWith('@')
      ? raw.includes(':')
        ? raw
        : `${raw}:${serverName}`
      : raw.includes(':')
        ? `@${raw}`
        : `@${raw}:${serverName}`;

    if (!userId.endsWith(`:${serverName}`)) {
      setError(`Можно приглашать только пользователей сервера ${serverName}`);
      return;
    }

    setError(null);
    setSelectedGroupUsers((prev) => {
      if (prev.some((u) => u.userId === userId)) return prev;
      return [...prev, { userId, displayName: localpart, avatarMxc: null }];
    });
    setSearchTerm('');
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);

    if (tab === 'direct') {
      await handlePickDirectUser(searchTerm);
      return;
    }

    setBusy(true);
    try {
      const usernames = selectedGroupUsers.map((u) => u.userId);
      const extraManual = searchTerm.trim();
      if (extraManual && !usernames.includes(extraManual)) {
        usernames.push(extraManual);
      }
      await onCreateGroup(groupName, usernames);
      setGroupName('');
      setSelectedGroupUsers([]);
      setSearchTerm('');
      onClose();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось создать группу',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-60 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-title"
      data-testid="new-chat-modal"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-[420px] max-h-[88dvh] flex flex-col rounded-2xl bg-surface border border-border-default overflow-hidden shadow-[0_16px_48px_rgba(0,0,0,0.65)] animate-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top bar */}
        <div className="shrink-0 px-5 pt-4 pb-3 flex items-center justify-between">
          <h2
            id="new-chat-title"
            className="text-[17px] leading-[22px] font-semibold text-text-primary"
          >
            Новый чат
          </h2>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Закрыть"
            className="min-w-11 min-h-11 -mr-2 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
        </div>

        {/* Mode switch */}
        <div className="shrink-0 px-5 pb-3">
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-canvas border border-border-subtle">
            <button
              type="button"
              onClick={() => {
                setTab('direct');
                setError(null);
              }}
              className={`min-h-10 rounded-lg text-[14px] font-medium transition-colors cursor-pointer ${
                tab === 'direct'
                  ? 'bg-accent-solid text-white'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              Личный чат
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('group');
                setError(null);
              }}
              className={`min-h-10 rounded-lg text-[14px] font-medium transition-colors cursor-pointer ${
                tab === 'group'
                  ? 'bg-accent-solid text-white'
                  : 'text-text-secondary hover:text-text-primary'
              }`}
            >
              Новая группа
            </button>
          </div>
        </div>

        {/* Main form */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex-1 min-h-0 flex flex-col overflow-hidden"
        >
          <div className="flex-1 min-h-0 overflow-y-auto px-5 pb-4 space-y-3">
            {tab === 'group' && (
              <div className="space-y-1.5">
                <label
                  htmlFor="group-name"
                  className="block text-[13px] font-medium text-text-secondary"
                >
                  Название группы
                </label>
                <input
                  id="group-name"
                  type="text"
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  placeholder="Например, Семья"
                  autoComplete="off"
                  autoFocus={tab === 'group'}
                  className="w-full h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
                />
              </div>
            )}

            {/* Selected group member chips */}
            {tab === 'group' && selectedGroupUsers.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {selectedGroupUsers.map((u) => (
                  <span
                    key={u.userId}
                    className="inline-flex items-center gap-1.5 pl-2.5 pr-1.5 py-1 rounded-full bg-accent-soft border border-accent-solid/45 text-[12px] font-medium text-text-primary"
                  >
                    <span>{u.displayName}</span>
                    <button
                      type="button"
                      onClick={() => toggleGroupCandidate(u)}
                      aria-label={`Убрать ${u.displayName}`}
                      className="w-5 h-5 rounded-full hover:bg-white/15 flex items-center justify-center text-text-secondary hover:text-white cursor-pointer"
                    >
                      <CloseIcon className="w-3 h-3" />
                    </button>
                  </span>
                ))}
              </div>
            )}

            {/* Contact live search input */}
            <div className="space-y-1.5">
              <label
                htmlFor="contact-search-input"
                className="block text-[13px] font-medium text-text-secondary"
              >
                {tab === 'direct'
                  ? 'Поиск друга или ввод логина'
                  : 'Добавить участников'}
              </label>
              <div className="flex gap-1.5">
                <input
                  id="contact-search-input"
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder={`Имя или логин (@petr:${serverName})`}
                  autoComplete="off"
                  autoFocus={tab === 'direct'}
                  className="flex-1 min-w-0 h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
                />
                {tab === 'group' && searchTerm.trim().length > 0 && (
                  <button
                    type="button"
                    onClick={handleAddManualToGroup}
                    className="shrink-0 min-h-11 px-3 rounded-xl bg-surface-elevated border border-border-default text-[13px] font-medium text-accent-text hover:text-text-primary cursor-pointer"
                  >
                    + Логин
                  </button>
                )}
              </div>
            </div>

            {/* Live search results */}
            {searching && (
              <p className="text-[12px] text-text-muted px-1">
                Ищем на сервере {serverName}…
              </p>
            )}

            {!searching && directoryResults.length > 0 && (
              <div className="space-y-1" data-testid="contact-search-results">
                {directoryResults.map((user) => {
                  const selected = selectedGroupUsers.some(
                    (u) => u.userId === user.userId,
                  );
                  return (
                    <button
                      key={user.userId}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (tab === 'direct') {
                          void handlePickDirectUser(user.userId);
                        } else {
                          toggleGroupCandidate(user);
                        }
                      }}
                      className={`w-full px-2.5 py-2 rounded-xl border flex items-center gap-2.5 text-left transition-colors cursor-pointer ${
                        selected
                          ? 'bg-accent-soft border-accent-solid/45'
                          : 'bg-canvas/70 border-border-subtle hover:bg-surface-elevated'
                      }`}
                    >
                      <Avatar
                        id={user.userId}
                        name={user.displayName}
                        client={client}
                        avatarMxc={user.avatarMxc}
                        size="md"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-[14px] leading-[19px] font-semibold text-text-primary truncate">
                          {user.displayName}
                        </p>
                        <p className="text-[12px] leading-[16px] text-text-muted font-mono truncate">
                          @{extractLocalpart(user.userId)}
                        </p>
                      </div>
                      {tab === 'group' && (
                        <span
                          className={`shrink-0 w-5 h-5 rounded-md border flex items-center justify-center text-[12px] font-bold ${
                            selected
                              ? 'bg-accent-solid border-accent-solid text-white'
                              : 'border-border-default'
                          }`}
                          aria-hidden="true"
                        >
                          {selected ? '✓' : ''}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            <p className="text-[12px] leading-[16px] text-text-muted">
              Сквозное шифрование Megolm включается автоматически до первого
              сообщения.
            </p>

            {error && (
              <p
                role="alert"
                className="p-2.5 rounded-xl bg-danger-bg border border-danger-border text-[12px] leading-[17px] text-danger-text"
              >
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={
                busy ||
                (tab === 'direct' ? !searchTerm.trim() : !groupName.trim())
              }
              className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
            >
              {busy
                ? 'Создаём…'
                : tab === 'direct'
                  ? 'Открыть чат'
                  : 'Создать зашифрованную группу'}
            </button>
          </div>

          {/* Sticky bottom CTA: Invite new friend via link */}
          {onOpenInviteModal && (
            <div className="shrink-0 px-5 py-3 border-t border-border-subtle bg-sidebar/70">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenInviteModal();
                }}
                data-testid="new-chat-invite-friend"
                className="w-full min-h-11 px-4 rounded-xl bg-surface-elevated hover:bg-canvas border border-border-default text-[13px] font-semibold text-accent-text hover:text-text-primary flex items-center justify-center gap-2 transition-colors cursor-pointer"
              >
                <span aria-hidden="true">🤝</span>
                <span>Пригласить нового друга по ссылке</span>
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}

export default NewChatModal;
