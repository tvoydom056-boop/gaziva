/**
 * Настройки звука для звонков. Хранятся локально (localStorage) и не уходят на сервер.
 * Пустая строка в *DeviceId означает «устройство по умолчанию».
 */
export interface CallPrefs {
  micDeviceId: string;
  speakerDeviceId: string;
  ringtoneDeviceId: string;
  joinMuted: boolean;
  noiseSuppression: boolean;
}

export const CALL_PREFS_STORAGE_KEY = 'gaziva:call-prefs';

export const DEFAULT_CALL_PREFS: CallPrefs = Object.freeze({
  micDeviceId: '',
  speakerDeviceId: '',
  ringtoneDeviceId: '',
  joinMuted: false,
  noiseSuppression: true,
});

function pickString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.length <= 512 ? value : fallback;
}

function pickBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

export function parseCallPrefs(raw: string | null): CallPrefs {
  if (!raw) return { ...DEFAULT_CALL_PREFS };
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { ...DEFAULT_CALL_PREFS };
    }
    const obj = parsed as Record<string, unknown>;
    return {
      micDeviceId: pickString(obj.micDeviceId, DEFAULT_CALL_PREFS.micDeviceId),
      speakerDeviceId: pickString(
        obj.speakerDeviceId,
        DEFAULT_CALL_PREFS.speakerDeviceId,
      ),
      ringtoneDeviceId: pickString(
        obj.ringtoneDeviceId,
        DEFAULT_CALL_PREFS.ringtoneDeviceId,
      ),
      joinMuted: pickBoolean(obj.joinMuted, DEFAULT_CALL_PREFS.joinMuted),
      noiseSuppression: pickBoolean(
        obj.noiseSuppression,
        DEFAULT_CALL_PREFS.noiseSuppression,
      ),
    };
  } catch {
    return { ...DEFAULT_CALL_PREFS };
  }
}

type PrefsStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): PrefsStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function loadCallPrefs(
  storage: Pick<Storage, 'getItem'> | null = defaultStorage(),
): CallPrefs {
  if (!storage) return { ...DEFAULT_CALL_PREFS };
  try {
    return parseCallPrefs(storage.getItem(CALL_PREFS_STORAGE_KEY));
  } catch {
    return { ...DEFAULT_CALL_PREFS };
  }
}

export function saveCallPrefs(
  prefs: CallPrefs,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
): void {
  try {
    storage?.setItem(CALL_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage failures (private mode / quota)
  }
}

// --- Маленький реактивный стор, чтобы экран звонка и модалка настроек
// видели одни и те же значения без проброса пропсов через всё приложение.

let currentPrefs: CallPrefs | null = null;
const listeners = new Set<() => void>();

export function getCallPrefs(): CallPrefs {
  if (!currentPrefs) {
    currentPrefs = loadCallPrefs();
  }
  return currentPrefs;
}

export function updateCallPrefs(patch: Partial<CallPrefs>): CallPrefs {
  const next: CallPrefs = { ...getCallPrefs(), ...patch };
  currentPrefs = next;
  saveCallPrefs(next);
  for (const listener of listeners) listener();
  return next;
}

export function subscribeCallPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Только для тестов: сбрасывает кэш стора. */
export function resetCallPrefsCacheForTests(): void {
  currentPrefs = null;
  listeners.clear();
}
