import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import {
  clampSidebarWidth,
  getMaxSidebarWidth,
  isCompactSidebarWidth,
  loadSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_DEFAULT_WIDTH,
  stepSidebarWidth,
} from '../lib/sidebarWidth';

const DESKTOP_BREAKPOINT = 768;

function getViewportWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1440;
}

export interface UseSidebarResizeResult {
  width: number;
  maxWidth: number;
  isCompact: boolean;
  isDesktop: boolean;
  isResizing: boolean;
  onPointerDown: (e: ReactPointerEvent<HTMLDivElement>) => void;
  resetWidth: () => void;
  stepWidth: (delta: number) => void;
}

/**
 * Управляет шириной левой колонки чатов на десктопе (как в Telegram Desktop):
 * перетягивание границы мышью/стилусом, схлопывание в 72px, двойной клик для сброса
 * и сохранение ширины в localStorage.
 */
export function useSidebarResize(): UseSidebarResizeResult {
  const [viewportWidth, setViewportWidth] = useState<number>(getViewportWidth);
  const [width, setWidth] = useState<number>(() => loadSidebarWidth(getViewportWidth()));
  const [isResizing, setIsResizing] = useState(false);

  const widthRef = useRef(width);
  widthRef.current = width;
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onResize = () => {
      const nextViewport = window.innerWidth;
      setViewportWidth(nextViewport);
      setWidth((prev) => clampSidebarWidth(prev, nextViewport));
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      cleanupRef.current?.();
    };
  }, []);

  const onPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();

    cleanupRef.current?.();

    const startX = e.clientX;
    const startWidth = widthRef.current;
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    setIsResizing(true);

    const onMove = (ev: PointerEvent) => {
      const next = clampSidebarWidth(startWidth + (ev.clientX - startX), window.innerWidth);
      widthRef.current = next;
      setWidth(next);
    };

    const finish = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      cleanupRef.current = null;
      setIsResizing(false);
      saveSidebarWidth(widthRef.current);
    };

    cleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  }, []);

  const resetWidth = useCallback(() => {
    const next = clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, getViewportWidth());
    widthRef.current = next;
    setWidth(next);
    saveSidebarWidth(next);
  }, []);

  const stepWidth = useCallback((delta: number) => {
    const next = stepSidebarWidth(widthRef.current, delta, getViewportWidth());
    widthRef.current = next;
    setWidth(next);
    saveSidebarWidth(next);
  }, []);

  const isDesktop = viewportWidth >= DESKTOP_BREAKPOINT;
  const maxWidth = getMaxSidebarWidth(viewportWidth);

  return {
    width,
    maxWidth,
    isCompact: isCompactSidebarWidth(width),
    isDesktop,
    isResizing,
    onPointerDown,
    resetWidth,
    stepWidth,
  };
}
