export type ThemeId = 'indigo' | 'emerald' | 'amethyst' | 'sunset';

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  swatchGradient: string;
  accentHex: string;
}

export const DEFAULT_THEME: ThemeId = 'indigo';
const THEME_STORAGE_KEY = 'gaziva:theme';

export const THEMES: readonly ThemeMeta[] = [
  {
    id: 'indigo',
    label: 'Ночной синий',
    swatchGradient: 'linear-gradient(135deg, #2b5278 0%, #5288c1 100%)',
    accentHex: '#5288c1',
  },
  {
    id: 'emerald',
    label: 'Изумруд',
    swatchGradient: 'linear-gradient(135deg, #175246 0%, #2b9d80 100%)',
    accentHex: '#2b9d80',
  },
  {
    id: 'amethyst',
    label: 'Аметист',
    swatchGradient: 'linear-gradient(135deg, #4a3575 0%, #7c5cc4 100%)',
    accentHex: '#7c5cc4',
  },
  {
    id: 'sunset',
    label: 'Терракота',
    swatchGradient: 'linear-gradient(135deg, #6e3528 0%, #c26243 100%)',
    accentHex: '#c26243',
  },
] as const;

export function isValidTheme(value: unknown): value is ThemeId {
  return (
    value === 'indigo' ||
    value === 'emerald' ||
    value === 'amethyst' ||
    value === 'sunset'
  );
}

export function getStoredTheme(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): ThemeId {
  if (!storage) return DEFAULT_THEME;
  try {
    const raw = storage.getItem(THEME_STORAGE_KEY);
    return isValidTheme(raw) ? raw : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

export function applyTheme(
  theme: ThemeId,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): void {
  if (!doc?.documentElement) return;
  doc.documentElement.dataset.theme = theme;
}

export function setTheme(
  theme: ThemeId,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): ThemeId {
  const safeTheme = isValidTheme(theme) ? theme : DEFAULT_THEME;
  try {
    storage?.setItem(THEME_STORAGE_KEY, safeTheme);
  } catch {
    // ignore private-mode or quota errors
  }
  applyTheme(safeTheme, doc);
  return safeTheme;
}

export function initTheme(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
  doc: Document | null = typeof document !== 'undefined' ? document : null,
): ThemeId {
  const theme = getStoredTheme(storage);
  applyTheme(theme, doc);
  return theme;
}
