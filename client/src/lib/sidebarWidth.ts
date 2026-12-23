export const SIDEBAR_STORAGE_KEY = 'gaziva_sidebar_width';
export const SIDEBAR_DEFAULT_WIDTH = 332;
export const SIDEBAR_MIN_WIDTH = 260;
export const SIDEBAR_MAX_WIDTH = 540;
/** Компактный режим (только аватарки), как в Telegram Desktop при сильном сужении. */
export const SIDEBAR_COMPACT_WIDTH = 72;
/** Порог переключения между компактной полосой (72px) и полным списком (260px+). */
export const SIDEBAR_COMPACT_THRESHOLD = 170;
/** Минимальная ширина области чата, чтобы переписка никогда не сжималась в полоску. */
export const MIN_CHAT_PANE_WIDTH = 360;

export function getMaxSidebarWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return SIDEBAR_MAX_WIDTH;
  }
  return Math.min(
    SIDEBAR_MAX_WIDTH,
    Math.max(SIDEBAR_MIN_WIDTH, Math.floor(viewportWidth - MIN_CHAT_PANE_WIDTH)),
  );
}

export function isCompactSidebarWidth(width: number): boolean {
  return width <= SIDEBAR_COMPACT_WIDTH;
}

export function clampSidebarWidth(rawWidth: number, viewportWidth: number): number {
  if (!Number.isFinite(rawWidth)) {
    return SIDEBAR_DEFAULT_WIDTH;
  }
  if (rawWidth < SIDEBAR_COMPACT_THRESHOLD) {
    return SIDEBAR_COMPACT_WIDTH;
  }
  const maxWidth = getMaxSidebarWidth(viewportWidth);
  return Math.min(maxWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(rawWidth)));
}

export function stepSidebarWidth(
  currentWidth: number,
  delta: number,
  viewportWidth: number,
): number {
  if (isCompactSidebarWidth(currentWidth)) {
    return delta > 0 ? SIDEBAR_MIN_WIDTH : SIDEBAR_COMPACT_WIDTH;
  }
  const candidate = currentWidth + delta;
  if (delta < 0 && candidate < SIDEBAR_MIN_WIDTH) {
    return SIDEBAR_COMPACT_WIDTH;
  }
  const maxWidth = getMaxSidebarWidth(viewportWidth);
  return Math.min(maxWidth, Math.max(SIDEBAR_MIN_WIDTH, Math.round(candidate)));
}

export function loadSidebarWidth(viewportWidth: number): number {
  try {
    if (typeof localStorage === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
    const raw = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (!raw) return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, viewportWidth);
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, viewportWidth);
    }
    return clampSidebarWidth(parsed, viewportWidth);
  } catch {
    return clampSidebarWidth(SIDEBAR_DEFAULT_WIDTH, viewportWidth);
  }
}

export function saveSidebarWidth(width: number): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(Math.round(width)));
  } catch {
    // ignore private mode / quota errors
  }
}
