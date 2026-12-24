import { useEffect, useState, useSyncExternalStore } from 'react';

export type WallpaperPresetId =
  | 'default'
  | 'midnight'
  | 'aurora'
  | 'ocean'
  | 'dusk'
  | 'forest'
  | 'custom';

export interface WallpaperOption {
  id: Exclude<WallpaperPresetId, 'custom'>;
  label: string;
  backgroundImage: string;
  backgroundColor: string;
  backgroundSize?: string;
}

export const WALLPAPER_PRESETS: ReadonlyArray<WallpaperOption> = [
  {
    id: 'default',
    label: 'Точки',
    backgroundColor: '#0e1621',
    backgroundImage:
      'radial-gradient(rgba(100, 165, 225, 0.055) 1px, transparent 1px)',
    backgroundSize: '24px 24px',
  },
  {
    id: 'midnight',
    label: 'Полночь',
    backgroundColor: '#0a0f18',
    backgroundImage:
      'radial-gradient(circle at 20% 20%, rgba(56, 102, 168, 0.22), transparent 55%), radial-gradient(circle at 80% 80%, rgba(30, 58, 95, 0.25), transparent 55%)',
  },
  {
    id: 'aurora',
    label: 'Сияние',
    backgroundColor: '#0c151c',
    backgroundImage:
      'linear-gradient(135deg, rgba(16, 84, 78, 0.34) 0%, rgba(14, 22, 33, 0.9) 50%, rgba(59, 43, 108, 0.35) 100%)',
  },
  {
    id: 'ocean',
    label: 'Океан',
    backgroundColor: '#0b1824',
    backgroundImage:
      'linear-gradient(160deg, #0d2136 0%, #0b1623 55%, #0c2633 100%)',
  },
  {
    id: 'dusk',
    label: 'Закат',
    backgroundColor: '#16111b',
    backgroundImage:
      'radial-gradient(circle at 80% 15%, rgba(154, 67, 52, 0.25), transparent 55%), linear-gradient(180deg, #171321 0%, #0f141f 100%)',
  },
  {
    id: 'forest',
    label: 'Хвоя',
    backgroundColor: '#0c1614',
    backgroundImage:
      'radial-gradient(circle at 25% 85%, rgba(28, 92, 68, 0.28), transparent 55%), linear-gradient(145deg, #0e1c18 0%, #0b1316 100%)',
  },
];

const WALLPAPER_STORAGE_KEY = 'gaziva:wallpaper';
const WALLPAPER_DB = 'gaziva-wallpaper';
const WALLPAPER_STORE = 'kv';
const MAX_WALLPAPER_BYTES = 5 * 1024 * 1024;

let currentWallpaperId: WallpaperPresetId | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const fn of listeners) fn();
}

export function getStoredWallpaperId(): WallpaperPresetId {
  if (currentWallpaperId) return currentWallpaperId;
  try {
    if (typeof window !== 'undefined') {
      const raw = window.localStorage.getItem(WALLPAPER_STORAGE_KEY);
      if (
        raw === 'default' ||
        raw === 'midnight' ||
        raw === 'aurora' ||
        raw === 'ocean' ||
        raw === 'dusk' ||
        raw === 'forest' ||
        raw === 'custom'
      ) {
        currentWallpaperId = raw;
        return raw;
      }
    }
  } catch {
    // ignore
  }
  currentWallpaperId = 'default';
  return 'default';
}

export function setWallpaperPreset(id: WallpaperPresetId): void {
  currentWallpaperId = id;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(WALLPAPER_STORAGE_KEY, id);
    }
  } catch {
    // ignore
  }
  emit();
}

function openWallpaperDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(WALLPAPER_DB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(WALLPAPER_STORE)) {
          req.result.createObjectStore(WALLPAPER_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveCustomWallpaper(file: File): Promise<void> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Выберите изображение (JPG, PNG, WebP)');
  }
  if (file.size > MAX_WALLPAPER_BYTES) {
    throw new Error('Изображение слишком большое — максимум 5 МБ');
  }
  const db = await openWallpaperDb();
  if (!db) throw new Error('IndexedDB недоступен');
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(WALLPAPER_STORE, 'readwrite');
    tx.objectStore(WALLPAPER_STORE).put(file, 'image');
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(new Error('Не удалось сохранить фон'));
    };
  });
  setWallpaperPreset('custom');
}

export async function loadCustomWallpaperBlob(): Promise<Blob | null> {
  const db = await openWallpaperDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(WALLPAPER_STORE, 'readonly');
      const req = tx.objectStore(WALLPAPER_STORE).get('image');
      req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

export function subscribeWallpaper(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useChatWallpaperStyle(): React.CSSProperties | undefined {
  const wallpaperId = useSyncExternalStore(
    subscribeWallpaper,
    getStoredWallpaperId,
    getStoredWallpaperId,
  );
  const [customUrl, setCustomUrl] = useState<string | null>(null);

  useEffect(() => {
    if (wallpaperId !== 'custom') {
      setCustomUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void loadCustomWallpaperBlob().then((blob) => {
      if (cancelled || !blob) return;
      objectUrl = URL.createObjectURL(blob);
      setCustomUrl(objectUrl);
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [wallpaperId]);

  if (wallpaperId === 'default') return undefined;

  if (wallpaperId === 'custom' && customUrl) {
    return {
      backgroundImage: `linear-gradient(rgba(10,16,24,0.62), rgba(10,16,24,0.62)), url("${customUrl}")`,
      backgroundSize: 'cover',
      backgroundPosition: 'center',
    };
  }

  const preset = WALLPAPER_PRESETS.find((p) => p.id === wallpaperId);
  if (!preset) return undefined;
  return {
    backgroundColor: preset.backgroundColor,
    backgroundImage: preset.backgroundImage,
    backgroundSize: preset.backgroundSize ?? 'cover',
  };
}
