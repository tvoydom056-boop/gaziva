import { useWindowControlsOverlay } from '../hooks/useWindowControlsOverlay';
import { LogoMark } from './LogoMark';

interface TitleBarProps {
  unreadCount?: number;
  fixed?: boolean;
}

export function TitleBar({ unreadCount = 0, fixed = false }: TitleBarProps) {
  const { visible } = useWindowControlsOverlay();
  if (!visible) return null;

  return (
    <div
      data-testid="wco-titlebar"
      className={`app-titlebar shrink-0 w-full bg-sidebar border-b border-border-subtle flex items-center select-none ${
        fixed ? 'fixed top-0 inset-x-0 z-[60]' : 'relative z-40'
      }`}
      style={{ height: 'env(titlebar-area-height, 33px)' }}
    >
      <div
        className="h-full flex items-center gap-2 px-3 overflow-hidden"
        style={{
          marginLeft: 'env(titlebar-area-x, 0px)',
          width: 'env(titlebar-area-width, 100%)',
        }}
      >
        <LogoMark size={18} />
        <span className="text-[12.5px] leading-none font-semibold text-text-primary truncate">
          Gaziva
        </span>
        {unreadCount > 0 && (
          <span className="text-[11px] leading-none font-medium text-accent-text tabular-nums">
            ({unreadCount > 99 ? '99+' : unreadCount})
          </span>
        )}
      </div>
    </div>
  );
}
