import { useEffect, useRef, useState } from 'react';

const RECENT_STORAGE_KEY = 'gaziva:recent-emojis';
const MAX_RECENT = 8;

interface EmojiCategory {
  id: string;
  icon: string;
  label: string;
  emojis: readonly string[];
}

const EMOJI_CATEGORIES: readonly EmojiCategory[] = [
  {
    id: 'smileys',
    icon: '😊',
    label: 'Смайлы',
    emojis: [
      '😀', '😄', '😁', '😆', '😂', '🤣', '😊', '🙂',
      '😉', '😍', '🥰', '😘', '😋', '😎', '🤩', '🥳',
      '🤔', '🤨', '😐', '🙄', '😴', '😌', '😅', '😬',
      '🥺', '😢', '😭', '😤', '🤯', '😱', '🤗', '🤭',
    ],
  },
  {
    id: 'hearts',
    icon: '❤️',
    label: 'Эмоции и жесты',
    emojis: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
      '💖', '💘', '💝', '💔', '👍', '👎', '👏', '🙌',
      '🤝', '🙏', '💪', '✌️', '👌', '👋', '🫶', '🫡',
    ],
  },
  {
    id: 'fire',
    icon: '🔥',
    label: 'Популярное',
    emojis: [
      '🔥', '✨', '⭐', '🌟', '⚡', '💥', '💯', '✅',
      '🚀', '🎯', '🏆', '💡', '☕', '🍵', '🍕', '🍔',
      '🌞', '🌙', '🌈', '🌊', '🌸', '🍀', '🐱', '🐶',
    ],
  },
  {
    id: 'party',
    icon: '🎉',
    label: 'Праздник и дела',
    emojis: [
      '🎉', '🎊', '🎈', '🎁', '🎂', '🥂', '🍾', '🎵',
      '🎸', '🎮', '🎬', '📷', '✈️', '🚗', '🏠', '🔒',
      '📎', '📝', '📌', '⏰', '📅', '💬', '👀', '🤷',
    ],
  },
];

function loadRecentEmojis(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === 'string' && x.length > 0)
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

function saveRecentEmoji(emoji: string): string[] {
  const prev = loadRecentEmojis();
  const next = [emoji, ...prev.filter((e) => e !== emoji)].slice(0, MAX_RECENT);
  try {
    window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export interface EmojiPickerProps {
  open: boolean;
  onSelect: (emoji: string) => void;
  onClose: () => void;
}

export function EmojiPicker({ open, onSelect, onClose }: EmojiPickerProps) {
  const [activeCategoryId, setActiveCategoryId] = useState<string>(
    EMOJI_CATEGORIES[0]!.id,
  );
  const [recent, setRecent] = useState<string[]>(() => loadRecentEmojis());
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setRecent(loadRecentEmojis());

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (
        containerRef.current &&
        target &&
        !containerRef.current.contains(target)
      ) {
        // Let the toggle button handle its own click without double-toggling
        const el = target as HTMLElement;
        if (el.closest?.('[data-testid="emoji-toggle-button"]')) {
          return;
        }
        onClose();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onMouseDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onMouseDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const activeCategory =
    EMOJI_CATEGORIES.find((c) => c.id === activeCategoryId) ??
    EMOJI_CATEGORIES[0]!;

  const handlePick = (emoji: string) => {
    setRecent(saveRecentEmoji(emoji));
    onSelect(emoji);
  };

  return (
    <div
      ref={containerRef}
      role="dialog"
      aria-label="Выбор эмодзи"
      data-testid="emoji-picker"
      className="absolute bottom-full right-0 mb-2 w-[310px] max-w-[calc(100vw-24px)] h-[316px] z-30 rounded-2xl bg-surface-elevated border border-border-strong shadow-[0_14px_40px_rgba(0,0,0,0.65)] flex flex-col overflow-hidden animate-pop-in"
    >
      {/* Category tabs */}
      <div className="shrink-0 h-11 px-2 border-b border-border-subtle flex items-center justify-between gap-1">
        {EMOJI_CATEGORIES.map((cat) => {
          const isActive = cat.id === activeCategory.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setActiveCategoryId(cat.id)}
              aria-label={cat.label}
              aria-pressed={isActive}
              className={`flex-1 h-9 rounded-xl flex items-center justify-center text-[18px] transition-colors cursor-pointer ${
                isActive
                  ? 'bg-accent-soft ring-1 ring-accent-solid/60'
                  : 'hover:bg-surface'
              }`}
            >
              {cat.icon}
            </button>
          );
        })}
      </div>

      {/* Scrollable emoji grid */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-2.5 no-scrollbar">
        {recent.length > 0 && (
          <div>
            <p className="px-1 mb-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
              Недавние
            </p>
            <div className="grid grid-cols-8 gap-0.5">
              {recent.map((emoji) => (
                <button
                  key={`recent-${emoji}`}
                  type="button"
                  onClick={() => handlePick(emoji)}
                  aria-label={`Эмодзи ${emoji}`}
                  className="h-9 rounded-lg hover:bg-surface flex items-center justify-center text-[20px] leading-none transition-transform hover:scale-110 cursor-pointer"
                >
                  {emoji}
                </button>
              ))}
            </div>
          </div>
        )}

        <div>
          <p className="px-1 mb-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted">
            {activeCategory.label}
          </p>
          <div className="grid grid-cols-8 gap-0.5">
            {activeCategory.emojis.map((emoji) => (
              <button
                key={`${activeCategory.id}-${emoji}`}
                type="button"
                onClick={() => handlePick(emoji)}
                aria-label={`Эмодзи ${emoji}`}
                className="h-9 rounded-lg hover:bg-surface flex items-center justify-center text-[20px] leading-none transition-transform hover:scale-110 cursor-pointer"
              >
                {emoji}
              </button>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
