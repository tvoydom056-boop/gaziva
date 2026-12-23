import { useCallback, useEffect, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { buildInviteLink } from '../lib/inviteLinks';
import {
  createInvite,
  listMyInvites,
  revokeInvite,
  type InviteRecord,
} from '../matrix/invites';

export interface InviteModalProps {
  open: boolean;
  client: MatrixClient | null;
  onClose: () => void;
  /** Optional static preview data for dev harness */
  previewInvites?: InviteRecord[];
  previewCreatedCode?: string | null;
}

const USE_LIMIT_OPTIONS = [1, 5, 10] as const;

function formatShortDate(iso: string): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
  }).format(dt);
}

export function InviteModal({
  open,
  client,
  onClose,
  previewInvites,
  previewCreatedCode = null,
}: InviteModalProps) {
  const [maxUses, setMaxUses] = useState<number>(1);
  const [invites, setInvites] = useState<InviteRecord[]>(previewInvites ?? []);
  const [createdCode, setCreatedCode] = useState<string | null>(
    previewCreatedCode,
  );
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingCode, setRevokingCode] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadInvites = useCallback(async () => {
    if (previewInvites) {
      setInvites(previewInvites);
      return;
    }
    if (!client) return;
    setLoading(true);
    setError(null);
    try {
      const list = await listMyInvites(client);
      setInvites(list.filter((i) => !i.revoked));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось загрузить инвайты',
      );
    } finally {
      setLoading(false);
    }
  }, [client, previewInvites]);

  useEffect(() => {
    if (!open) return;
    void loadInvites();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, loadInvites, onClose]);

  if (!open) return null;

  const origin = previewInvites
    ? 'https://chat.gaziva.ru'
    : typeof window !== 'undefined'
      ? window.location.origin
      : 'https://chat.gaziva.ru';
  const createdLink = createdCode ? buildInviteLink(origin, createdCode) : null;

  const handleCopy = async (code: string) => {
    const link = buildInviteLink(origin, code);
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

  const handleShare = async (code: string) => {
    const link = buildInviteLink(origin, code);
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({
          title: 'Приглашение в Gaziva',
          text: 'Присоединяйся ко мне в защищённом чате Gaziva:',
          url: link,
        });
        return;
      } catch {
        // User cancelled or share unsupported — fallback to copy
      }
    }
    await handleCopy(code);
  };

  const handleCreate = async () => {
    if (creating) return;
    if (previewInvites) {
      setCreatedCode('gzv_preview_7k9mP2');
      return;
    }
    if (!client) return;
    setCreating(true);
    setError(null);
    try {
      const created = await createInvite(client, maxUses, 7);
      setCreatedCode(created.code);
      setInvites((prev) => [created, ...prev.filter((i) => i.code !== created.code)]);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Не удалось создать ссылку-приглашение',
      );
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (code: string) => {
    if (revokingCode) return;
    if (previewInvites) {
      setInvites((prev) => prev.filter((i) => i.code !== code));
      if (createdCode === code) setCreatedCode(null);
      return;
    }
    if (!client) return;
    setRevokingCode(code);
    setError(null);
    try {
      await revokeInvite(client, code);
      setInvites((prev) => prev.filter((i) => i.code !== code));
      if (createdCode === code) setCreatedCode(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Не удалось отозвать ссылку',
      );
    } finally {
      setRevokingCode(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-60 bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-3"
      role="dialog"
      aria-modal="true"
      aria-labelledby="invite-modal-title"
      data-testid="invite-modal"
      onClick={onClose}
    >
      <div
        className="w-full max-w-[420px] max-h-[88dvh] overflow-y-auto rounded-2xl bg-surface border border-border-default p-5 space-y-4 shadow-[0_16px_48px_rgba(0,0,0,0.65)] animate-pop-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2
              id="invite-modal-title"
              className="text-[17px] leading-[22px] font-semibold text-text-primary"
            >
              Пригласить друга
            </h2>
            <p className="text-[12px] leading-[16px] text-text-secondary">
              Ссылка действует 7 дней · закрытая регистрация
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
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

        {/* Limit selector */}
        <div className="space-y-2">
          <p className="text-[13px] font-medium text-text-secondary">
            Сколько друзей смогут войти по ссылке
          </p>
          <div className="grid grid-cols-3 gap-2">
            {USE_LIMIT_OPTIONS.map((limit) => {
              const selected = maxUses === limit;
              return (
                <button
                  key={limit}
                  type="button"
                  onClick={() => setMaxUses(limit)}
                  aria-pressed={selected}
                  className={`min-h-11 rounded-xl border text-[14px] font-semibold tabular-nums transition-colors cursor-pointer ${
                    selected
                      ? 'bg-accent-soft border-accent-solid text-text-primary'
                      : 'bg-canvas border-border-subtle text-text-secondary hover:text-text-primary'
                  }`}
                >
                  {limit === 1 ? '1 друг' : `${limit} друзей`}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={creating}
            onClick={() => void handleCreate()}
            data-testid="create-invite-button"
            className="w-full h-12 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[15px] font-semibold disabled:opacity-50 transition-colors cursor-pointer"
          >
            {creating ? 'Создаём ссылку…' : 'Создать ссылку'}
          </button>
        </div>

        {/* Ready invite link card */}
        {createdCode && createdLink && (
          <div
            className="p-3.5 rounded-2xl bg-accent-soft/65 border border-accent-solid/50 space-y-2.5 animate-pop-in"
            data-testid="created-invite-card"
          >
            <p className="text-[12px] font-semibold text-accent-text">
              Ссылка готова — отправьте её другу
            </p>
            <p className="font-mono text-[12px] leading-[18px] text-text-primary bg-canvas/85 border border-border-subtle rounded-xl px-3 py-2 break-all select-all">
              {createdLink}
            </p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => void handleCopy(createdCode)}
                className="min-h-11 px-3 rounded-xl bg-accent-solid hover:bg-accent-hover text-white text-[13px] font-semibold transition-colors cursor-pointer"
              >
                {copiedCode === createdCode ? 'Скопировано ✓' : 'Скопировать'}
              </button>
              <button
                type="button"
                onClick={() => void handleShare(createdCode)}
                className="min-h-11 px-3 rounded-xl bg-surface-elevated border border-border-default hover:bg-canvas text-text-primary text-[13px] font-medium transition-colors cursor-pointer"
              >
                Поделиться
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

        {/* My active invites */}
        <div className="pt-2 border-t border-border-subtle space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-[13px] font-semibold text-text-secondary">
              Активные приглашения
            </h3>
            <span className="text-[12px] text-text-muted tabular-nums">
              {invites.length}
            </span>
          </div>

          {loading ? (
            <p className="text-[13px] text-text-muted py-2">Загрузка…</p>
          ) : invites.length === 0 ? (
            <p className="text-[13px] text-text-muted py-2">
              Активных ссылок пока нет
            </p>
          ) : (
            <ul className="space-y-2">
              {invites.map((inv) => (
                <li
                  key={inv.code}
                  className="p-3 rounded-xl bg-canvas border border-border-subtle flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <p className="text-[13px] font-medium text-text-primary tabular-nums truncate">
                      Использовано {inv.usesCount}/{inv.maxUses} · до{' '}
                      {formatShortDate(inv.expiresAt)}
                    </p>
                    <p className="text-[11px] text-text-muted font-mono truncate">
                      ?invite={inv.code}
                    </p>
                  </div>
                  <div className="shrink-0 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void handleCopy(inv.code)}
                      aria-label="Скопировать ссылку приглашения"
                      className="min-h-11 px-2.5 rounded-xl bg-surface-elevated border border-border-default text-[12px] font-medium text-accent-text hover:text-text-primary transition-colors cursor-pointer"
                    >
                      {copiedCode === inv.code ? '✓' : 'Копировать'}
                    </button>
                    <button
                      type="button"
                      disabled={revokingCode === inv.code}
                      onClick={() => void handleRevoke(inv.code)}
                      className="min-h-11 px-2.5 rounded-xl bg-danger-bg border border-danger-border text-[12px] font-medium text-danger-text hover:bg-danger-solid hover:text-white disabled:opacity-50 transition-colors cursor-pointer"
                    >
                      Отозвать
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}

export default InviteModal;
