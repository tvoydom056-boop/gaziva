import { useState, type FormEvent } from 'react';

interface NewChatModalProps {
  open: boolean;
  serverName: string;
  onClose: () => void;
  onCreateDirect: (username: string) => Promise<void>;
  onCreateGroup: (name: string, usernames: string[]) => Promise<void>;
}

export function NewChatModal({
  open,
  serverName,
  onClose,
  onCreateDirect,
  onCreateGroup,
}: NewChatModalProps) {
  const [tab, setTab] = useState<'direct' | 'group'>('direct');
  const [directUser, setDirectUser] = useState('');
  const [groupName, setGroupName] = useState('');
  const [groupMembers, setGroupMembers] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleClose = () => {
    if (busy) return;
    setError(null);
    onClose();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);

    try {
      if (tab === 'direct') {
        await onCreateDirect(directUser);
        setDirectUser('');
        onClose();
      } else {
        const users = groupMembers
          .split(/[\n,;]+/)
          .map((s) => s.trim())
          .filter(Boolean);
        await onCreateGroup(groupName, users);
        setGroupName('');
        setGroupMembers('');
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать чат');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="new-chat-title"
      onClick={handleClose}
    >
      <div
        className="w-full max-w-[420px] rounded-2xl bg-surface border border-border-default p-5 space-y-4 shadow-[0_16px_48px_rgba(0,0,0,0.65)] animate-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between">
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
            className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-surface-elevated cursor-pointer"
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
            Группа
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3">
          {tab === 'direct' ? (
            <div className="space-y-1.5">
              <label
                htmlFor="direct-username"
                className="block text-[13px] font-medium text-text-secondary"
              >
                Логин собеседника
              </label>
              <input
                id="direct-username"
                type="text"
                value={directUser}
                onChange={(e) => setDirectUser(e.target.value)}
                placeholder={`petr или @petr:${serverName}`}
                autoComplete="off"
                autoFocus
                className="w-full h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
              />
              <p className="text-[12px] leading-[16px] text-text-muted">
                Сквозное шифрование Megolm включается автоматически до первого сообщения.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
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
                  autoFocus
                  className="w-full h-11 px-3.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted focus:border-border-focus"
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="group-members"
                  className="block text-[13px] font-medium text-text-secondary"
                >
                  Участники (через запятую)
                </label>
                <textarea
                  id="group-members"
                  rows={2}
                  value={groupMembers}
                  onChange={(e) => setGroupMembers(e.target.value)}
                  placeholder={`petr, anna`}
                  className="w-full px-3.5 py-2.5 rounded-xl bg-canvas border border-border-default text-[16px] leading-[22px] text-text-primary placeholder:text-text-muted resize-none focus:border-border-focus"
                />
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

          <button
            type="submit"
            disabled={
              busy ||
              (tab === 'direct' ? !directUser.trim() : !groupName.trim())
            }
            className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
          >
            {busy
              ? 'Создаём…'
              : tab === 'direct'
                ? 'Открыть чат'
                : 'Создать зашифрованную группу'}
          </button>
        </form>
      </div>
    </div>
  );
}
