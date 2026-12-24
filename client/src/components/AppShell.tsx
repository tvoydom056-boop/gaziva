import type { ReactNode } from 'react';
import { TitleBar } from './TitleBar';

interface AppShellProps {
  children: ReactNode;
  variant?: 'chat' | 'centered' | 'workspace';
  /** Верхняя плашка над всей рабочей областью (например, свёрнутый активный звонок) */
  topBanner?: ReactNode;
  /** Общее число непрочитанных (показывается в заголовке WCO) */
  unreadCount?: number;
}

export function AppShell({
  children,
  variant = 'chat',
  topBanner,
  unreadCount = 0,
}: AppShellProps) {
  if (variant === 'centered') {
    return (
      <div className="min-h-[var(--vvh,100dvh)] w-full bg-canvas md:bg-outer flex items-center justify-center px-4 py-8 pt-[calc(var(--titlebar-h)+env(safe-area-inset-top))] pb-safe overflow-y-auto">
        <TitleBar unreadCount={unreadCount} fixed />
        <div className="w-full max-w-[400px] md:bg-surface md:border md:border-border-subtle md:rounded-2xl md:p-7 md:shadow-[0_0_48px_rgba(0,0,0,0.55)]">
          {children}
        </div>
      </div>
    );
  }

  if (variant === 'workspace') {
    return (
      <div className="w-full h-[var(--vvh,100dvh)] md:h-dvh bg-canvas flex flex-col overflow-hidden">
        <TitleBar unreadCount={unreadCount} />
        {topBanner}
        <div className="flex-1 min-h-0 flex overflow-hidden">{children}</div>
      </div>
    );
  }

  return (
    <div className="w-full h-[var(--vvh,100dvh)] md:h-dvh bg-canvas md:bg-outer md:flex md:justify-center md:items-stretch overflow-hidden">
      <div className="w-full h-full md:max-w-[680px] bg-canvas md:border-x md:border-border-subtle flex flex-col overflow-hidden md:shadow-[0_0_48px_rgba(0,0,0,0.55)]">
        <TitleBar unreadCount={unreadCount} />
        {topBanner}
        <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
          {children}
        </div>
      </div>
    </div>
  );
}
