import { useEffect, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { buildProfileLink, extractLocalpart } from '../lib/inviteLinks';
import {
  getStoredTheme,
  setTheme,
  THEMES,
  type ThemeId,
} from '../lib/theme';
import { Avatar } from './Avatar';

export interface NavigationDrawerProps {
  open: boolean;
  client?: MatrixClient | null;
  myUserId: string;
  myDisplayName: string;
  myAvatarMxc?: string | null;
  onClose: () => void;
  onOpenSaved: () => void;
  onOpenNewGroup: () => void;
  onOpenInviteFriend: () => void;
  onOpenMeet?: () => void;
  onOpenSettings: () => void;
}

export function NavigationDrawer({
  open,
  client,
  myUserId,
  myDisplayName,
  myAvatarMxc,
  onClose,
  onOpenSaved,
  onOpenNewGroup,
  onOpenInviteFriend,
  onOpenMeet,
  onOpenSettings,
}: NavigationDrawerProps) {
  const [copiedProfileLink, setCopiedProfileLink] = useState(false);
  const [activeTheme, setActiveTheme] = useState<ThemeId>(() => getStoredTheme());

  useEffect(() => {
    if (!open) return;
    setActiveTheme(getStoredTheme());
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const loginHandle = extractLocalpart(myUserId);
  const profileLink = buildProfileLink(window.location.origin, myUserId);

  const handleCopyProfileLink = async () => {
    try {
      await navigator.clipboard.writeText(profileLink);
      setCopiedProfileLink(true);
      window.setTimeout(() => setCopiedProfileLink(false), 2000);
    } catch {
      // Clipboard API unavailable
    }
  };

  const handleThemeSelect = (themeId: ThemeId) => {
    const applied = setTheme(themeId);
    setActiveTheme(applied);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex"
      role="dialog"
      aria-modal="true"
      aria-label="Навигация Gaziva"
      data-testid="navigation-drawer"
    >
      {/* Backdrop */}
      <button
        type="button"
        aria-label="Закрыть меню"
        onClick={onClose}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs cursor-default"
      />

      {/* Drawer Panel */}
      <nav className="relative z-10 w-[280px] max-w-[82vw] h-full bg-sidebar border-r border-border-subtle shadow-[0_0_48px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden animate-slide-in-left">
        {/* Profile Header Card */}
        <div className="shrink-0 pt-safe drawer-header-surface border-b border-border-subtle px-4 pt-5 pb-4">
          <div className="flex items-start justify-between gap-2">
            <Avatar
              id={myUserId || myDisplayName}
              name={myDisplayName}
              client={client}
              avatarMxc={myAvatarMxc}
              size="drawer"
            />
            <button
              type="button"
              onClick={onClose}
              aria-label="Закрыть боковое меню"
              className="min-w-11 min-h-11 -mt-1 -mr-1.5 rounded-xl flex items-center justify-center text-text-secondary hover:text-text-primary hover:bg-white/10 transition-colors cursor-pointer"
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
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[16px] leading-[21px] font-semibold text-text-primary truncate">
                {myDisplayName}
              </p>
              <p className="text-[13px] leading-[18px] text-text-secondary font-mono truncate">
                @{loginHandle}
              </p>
            </div>

            <button
              type="button"
              onClick={() => void handleCopyProfileLink()}
              aria-label="Скопировать ссылку на профиль"
              title="Скопировать ссылку ?chat="
              data-testid="drawer-copy-profile-link"
              className="shrink-0 min-h-11 px-3 rounded-xl bg-white/10 hover:bg-white/16 border border-white/15 text-[12px] font-medium text-text-primary flex items-center gap-1.5 transition-colors cursor-pointer"
            >
              {copiedProfileLink ? (
                <>
                  <span className="text-online font-semibold">✓</span>
                  <span>Скопировано</span>
                </>
              ) : (
                <>
                  <svg
                    className="w-3.5 h-3.5 text-accent-text"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.1"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    aria-hidden="true"
                  >
                    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
                    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
                  </svg>
                  <span>Ссылка</span>
                </>
              )}
            </button>
          </div>
        </div>

        {/* Menu Items */}
        <div className="flex-1 min-h-0 overflow-y-auto px-2.5 py-3 space-y-1">
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenSaved();
            }}
            className="w-full h-12 px-4 rounded-xl flex items-center gap-3.5 text-left text-[15px] font-medium text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <span className="text-[18px] leading-none" aria-hidden="true">
              🔖
            </span>
            <span>Избранное</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenNewGroup();
            }}
            className="w-full h-12 px-4 rounded-xl flex items-center gap-3.5 text-left text-[15px] font-medium text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <span className="text-[18px] leading-none" aria-hidden="true">
              👥
            </span>
            <span>Новая группа</span>
          </button>

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenInviteFriend();
            }}
            data-testid="drawer-invite-friend"
            className="w-full h-12 px-4 rounded-xl flex items-center gap-3.5 text-left text-[15px] font-medium text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <span className="text-[18px] leading-none" aria-hidden="true">
              🤝
            </span>
            <span>Пригласить друга</span>
          </button>

          {onOpenMeet && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenMeet();
              }}
              data-testid="drawer-meet-link"
              className="w-full h-12 px-4 rounded-xl flex items-center gap-3.5 text-left text-[15px] font-medium text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
            >
              <span className="text-[18px] leading-none" aria-hidden="true">
                📹
              </span>
              <span>Звонок по ссылке</span>
            </button>
          )}

          <div className="my-2 border-t border-border-subtle" />

          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenSettings();
            }}
            data-testid="drawer-open-settings"
            className="w-full h-12 px-4 rounded-xl flex items-center gap-3.5 text-left text-[15px] font-medium text-text-primary hover:bg-surface-elevated transition-colors cursor-pointer"
          >
            <span className="text-[18px] leading-none" aria-hidden="true">
              ⚙
            </span>
            <span>Настройки</span>
          </button>
        </div>

        {/* Bottom quick theme switcher */}
        <div className="shrink-0 px-4 pt-3 pb-safe border-t border-border-subtle bg-sidebar">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-1.5">
            Тема оформления
          </p>
          <div className="flex items-center justify-between">
            {THEMES.map((theme) => {
              const selected = theme.id === activeTheme;
              return (
                <button
                  key={theme.id}
                  type="button"
                  onClick={() => handleThemeSelect(theme.id)}
                  aria-label={`Тема ${theme.label}`}
                  aria-pressed={selected}
                  className="w-11 h-11 rounded-xl flex items-center justify-center hover:bg-surface-elevated transition-colors cursor-pointer"
                >
                  <span
                    className={`w-[30px] h-[30px] rounded-full flex items-center justify-center transition-transform ${
                      selected
                        ? 'ring-2 ring-white scale-105'
                        : 'opacity-85 hover:opacity-100'
                    }`}
                    style={{ backgroundImage: theme.swatchGradient }}
                  >
                    {selected && (
                      <svg
                        className="w-3.5 h-3.5 text-white"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <polyline points="20 6 9 17 4 12" />
                      </svg>
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </nav>
    </div>
  );
}
