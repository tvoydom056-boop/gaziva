import type { KeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { SIDEBAR_COMPACT_WIDTH } from '../lib/sidebarWidth';

interface SidebarResizeHandleProps {
  width: number;
  maxWidth: number;
  isResizing: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  onDoubleClick: () => void;
  onStep: (delta: number) => void;
}

/**
 * Вертикальный разделитель на правой границе списка чатов (desktop only).
 * Расширенная зона захвата (8px) с тонкой подсветкой 2px при наведении и перетягивании.
 */
export function SidebarResizeHandle({
  width,
  maxWidth,
  isResizing,
  onPointerDown,
  onDoubleClick,
  onStep,
}: SidebarResizeHandleProps) {
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      onStep(-16);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      onStep(16);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onDoubleClick();
    }
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Изменить ширину списка чатов"
      aria-valuemin={SIDEBAR_COMPACT_WIDTH}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      title="Потяните, чтобы изменить ширину · Двойной клик — сброс"
      data-testid="sidebar-resize-handle"
      data-resizing={isResizing ? 'true' : 'false'}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onKeyDown={handleKeyDown}
      className="hidden md:flex absolute top-0 bottom-0 -right-[4px] w-[9px] z-20 cursor-col-resize items-stretch justify-center group select-none touch-none focus:outline-none"
    >
      <span
        aria-hidden="true"
        className={`w-[2px] h-full transition-colors duration-150 ${
          isResizing
            ? 'bg-accent-solid'
            : 'bg-transparent group-hover:bg-accent-solid/60 group-focus-visible:bg-accent-solid'
        }`}
      />
    </div>
  );
}
