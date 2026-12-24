/**
 * Shared IndexedDB bridge between main thread and Service Worker.
 * Must NOT reference `window` or DOM APIs so it can be imported in `sw.ts`.
 */

export type VibrationPatternId = 'off' | 'short' | 'long' | 'pulse' | 'heartbeat';

export interface SwPrefsSnapshot {
  dndEnabled: boolean;
  dndFrom: string;
  dndTo: string;
  dndUntil: number | null;
  callsBypassDnd: boolean;
  vibrate: boolean;
  vibrationPatternId: VibrationPatternId;
  badgeIncludeMuted: boolean;
  mutedRoomIds: string[];
}

export interface SwAuthSnapshot {
  baseUrl: string;
  accessToken: string;
  userId: string;
  deviceId: string;
}

export const SW_PREFS_DB = 'gaziva-sw-prefs';
export const SW_AUTH_DB = 'gaziva-sw-auth';
const KV_STORE = 'kv';

export const DEFAULT_SW_PREFS: SwPrefsSnapshot = {
  dndEnabled: false,
  dndFrom: '23:00',
  dndTo: '08:00',
  dndUntil: null,
  callsBypassDnd: true,
  vibrate: true,
  vibrationPatternId: 'pulse',
  badgeIncludeMuted: false,
  mutedRoomIds: [],
};

export function getVibrationSequence(id: VibrationPatternId): number[] {
  switch (id) {
    case 'off':
      return [];
    case 'short':
      return [120];
    case 'long':
      return [420];
    case 'pulse':
      return [220, 120, 220];
    case 'heartbeat':
      return [120, 90, 260, 450];
  }
}

function parseHhMm(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (!Number.isInteger(h) || !Number.isInteger(m) || h < 0 || h > 23 || m < 0 || m > 59) {
    return null;
  }
  return h * 60 + m;
}

/**
 * Pure DND check usable both in main app and inside Service Worker.
 * Supports quick `until` timestamp and daily schedule (including overnight e.g. 23:00–08:00).
 */
export function isDndActiveAt(
  dnd: { enabled: boolean; from: string; to: string; until: number | null },
  now: number = Date.now(),
): boolean {
  if (typeof dnd.until === 'number' && Number.isFinite(dnd.until) && dnd.until > now) {
    return true;
  }
  if (!dnd.enabled) return false;
  const fromMin = parseHhMm(dnd.from);
  const toMin = parseHhMm(dnd.to);
  if (fromMin === null || toMin === null) return false;
  if (fromMin === toMin) return true;

  const date = new Date(now);
  const curMin = date.getHours() * 60 + date.getMinutes();

  if (fromMin < toMin) {
    return curMin >= fromMin && curMin < toMin;
  }
  // Overnight window (e.g. 23:00 -> 08:00)
  return curMin >= fromMin || curMin < toMin;
}

function openKvDb(dbName: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(KV_STORE)) {
          db.createObjectStore(KV_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(dbName: string, key: string): Promise<T | null> {
  const db = await openKvDb(dbName);
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(KV_STORE, 'readonly');
      const req = tx.objectStore(KV_STORE).get(key);
      req.onsuccess = () => {
        resolve((req.result as T | undefined) ?? null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    } catch {
      db.close();
      resolve(null);
    }
  });
}

async function idbSet<T>(dbName: string, key: string, value: T): Promise<void> {
  const db = await openKvDb(dbName);
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(KV_STORE, 'readwrite');
      tx.objectStore(KV_STORE).put(value, key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDelete(dbName: string, key: string): Promise<void> {
  const db = await openKvDb(dbName);
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(KV_STORE, 'readwrite');
      tx.objectStore(KV_STORE).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
      tx.onabort = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function writeSwPrefsSnapshot(snapshot: SwPrefsSnapshot): Promise<void> {
  await idbSet(SW_PREFS_DB, 'prefs', snapshot);
}

export async function readSwPrefsSnapshot(): Promise<SwPrefsSnapshot> {
  const raw = await idbGet<Partial<SwPrefsSnapshot>>(SW_PREFS_DB, 'prefs');
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_SW_PREFS };
  }
  return {
    dndEnabled: typeof raw.dndEnabled === 'boolean' ? raw.dndEnabled : DEFAULT_SW_PREFS.dndEnabled,
    dndFrom: typeof raw.dndFrom === 'string' ? raw.dndFrom : DEFAULT_SW_PREFS.dndFrom,
    dndTo: typeof raw.dndTo === 'string' ? raw.dndTo : DEFAULT_SW_PREFS.dndTo,
    dndUntil: typeof raw.dndUntil === 'number' && Number.isFinite(raw.dndUntil) ? raw.dndUntil : null,
    callsBypassDnd:
      typeof raw.callsBypassDnd === 'boolean'
        ? raw.callsBypassDnd
        : DEFAULT_SW_PREFS.callsBypassDnd,
    vibrate: typeof raw.vibrate === 'boolean' ? raw.vibrate : DEFAULT_SW_PREFS.vibrate,
    vibrationPatternId:
      raw.vibrationPatternId === 'off' ||
      raw.vibrationPatternId === 'short' ||
      raw.vibrationPatternId === 'long' ||
      raw.vibrationPatternId === 'pulse' ||
      raw.vibrationPatternId === 'heartbeat'
        ? raw.vibrationPatternId
        : DEFAULT_SW_PREFS.vibrationPatternId,
    badgeIncludeMuted:
      typeof raw.badgeIncludeMuted === 'boolean'
        ? raw.badgeIncludeMuted
        : DEFAULT_SW_PREFS.badgeIncludeMuted,
    mutedRoomIds: Array.isArray(raw.mutedRoomIds)
      ? raw.mutedRoomIds.filter((x): x is string => typeof x === 'string')
      : [],
  };
}

export async function writeSwAuthSnapshot(auth: SwAuthSnapshot): Promise<void> {
  await idbSet(SW_AUTH_DB, 'session', auth);
}

export async function readSwAuthSnapshot(): Promise<SwAuthSnapshot | null> {
  const raw = await idbGet<Partial<SwAuthSnapshot>>(SW_AUTH_DB, 'session');
  if (
    !raw ||
    typeof raw.baseUrl !== 'string' ||
    typeof raw.accessToken !== 'string' ||
    typeof raw.userId !== 'string' ||
    !raw.accessToken
  ) {
    return null;
  }
  return {
    baseUrl: raw.baseUrl,
    accessToken: raw.accessToken,
    userId: raw.userId,
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
  };
}

export async function clearSwAuthSnapshot(): Promise<void> {
  await idbDelete(SW_AUTH_DB, 'session');
}
