export const MEET_CODE_REGEX = /^[A-Za-z0-9_-]{8,64}$/;

const MEET_PATH_REGEX = /^\/meet\/([A-Za-z0-9_-]{8,64})\/?$/;
const MEET_NAME_STORAGE_KEY = 'gaziva:meet:name';
const MEET_SESSION_STORAGE_PREFIX = 'gaziva:meet:session:';
const MATRIX_SESSION_STORAGE_KEY = 'gaziva:session';
const MAX_MEET_DISPLAY_NAME_LENGTH = 48;

export interface StoredMeetSession {
  code: string;
  participantId: string;
  sessionToken: string;
  displayName: string;
}

export interface RawMatrixSessionSnapshot {
  userId: string;
  accessToken: string;
  deviceId: string;
}

function getLocalStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function getSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.sessionStorage : null;
  } catch {
    return null;
  }
}

function stripControlChars(raw: string): string {
  return raw.replace(/\p{Cc}/gu, '');
}

/**
 * Parses a meeting room code from either `?meet=<code>` (preferred)
 * or `/meet/<code>` pathname. Returns `null` for invalid or missing codes.
 */
export function parseMeetLocation(loc: { pathname: string; search: string }): string | null {
  try {
    const params = new URLSearchParams(loc.search);
    const queryCode = params.get('meet')?.trim() ?? '';
    if (queryCode && MEET_CODE_REGEX.test(queryCode)) {
      return queryCode;
    }
  } catch {
    // ignore malformed query string
  }

  try {
    const match = MEET_PATH_REGEX.exec(loc.pathname);
    if (match && match[1] && MEET_CODE_REGEX.test(match[1])) {
      return match[1];
    }
  } catch {
    // ignore
  }

  return null;
}

/** Builds a canonical shareable Telemost URL for a room code. */
export function buildMeetLink(origin: string, code: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/?meet=${encodeURIComponent(code.trim())}`;
}

/** Strips control characters, trims whitespace, and enforces 1..48 character length. */
export function validateMeetDisplayName(raw: string): {
  valid: boolean;
  cleaned: string;
  error?: string;
} {
  const cleaned = stripControlChars(raw).trim();
  if (!cleaned) {
    return { valid: false, cleaned: '', error: 'Введите имя' };
  }
  if (cleaned.length > MAX_MEET_DISPLAY_NAME_LENGTH) {
    return {
      valid: false,
      cleaned,
      error: `Имя должно быть не длиннее ${MAX_MEET_DISPLAY_NAME_LENGTH} символов`,
    };
  }
  return { valid: true, cleaned };
}

export function loadStoredMeetName(): string {
  const storage = getLocalStorage();
  if (!storage) return '';
  try {
    const raw = storage.getItem(MEET_NAME_STORAGE_KEY);
    if (!raw) return '';
    const cleaned = stripControlChars(raw).trim();
    return cleaned.slice(0, MAX_MEET_DISPLAY_NAME_LENGTH);
  } catch {
    return '';
  }
}

export function saveStoredMeetName(name: string): void {
  const storage = getLocalStorage();
  if (!storage) return;
  try {
    const cleaned = stripControlChars(name).trim().slice(0, MAX_MEET_DISPLAY_NAME_LENGTH);
    if (!cleaned) {
      storage.removeItem(MEET_NAME_STORAGE_KEY);
    } else {
      storage.setItem(MEET_NAME_STORAGE_KEY, cleaned);
    }
  } catch {
    // ignore storage failures (private mode / quota)
  }
}

function meetSessionKey(code: string): string {
  return `${MEET_SESSION_STORAGE_PREFIX}${code}`;
}

export function loadMeetSession(code: string): StoredMeetSession | null {
  if (!code || !MEET_CODE_REGEX.test(code)) return null;
  const storage = getSessionStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(meetSessionKey(code));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      obj.code !== code ||
      typeof obj.participantId !== 'string' ||
      !obj.participantId ||
      typeof obj.sessionToken !== 'string' ||
      !obj.sessionToken ||
      typeof obj.displayName !== 'string' ||
      !obj.displayName
    ) {
      return null;
    }
    return {
      code,
      participantId: obj.participantId,
      sessionToken: obj.sessionToken,
      displayName: obj.displayName,
    };
  } catch {
    return null;
  }
}

export function saveMeetSession(session: StoredMeetSession): void {
  if (!session.code || !MEET_CODE_REGEX.test(session.code)) return;
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(
      meetSessionKey(session.code),
      JSON.stringify({
        code: session.code,
        participantId: session.participantId,
        sessionToken: session.sessionToken,
        displayName: session.displayName,
      }),
    );
  } catch {
    // ignore storage failures
  }
}

export function clearMeetSession(code: string): void {
  if (!code) return;
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    storage.removeItem(meetSessionKey(code));
  } catch {
    // ignore storage failures
  }
}

/**
 * Safely parses `localStorage.getItem('gaziva:session')` without importing `matrix-js-sdk`.
 * Keeps the guest Telemost bundle free of the Matrix SDK.
 */
export function readStoredMatrixSessionRaw(): RawMatrixSessionSnapshot | null {
  const storage = getLocalStorage();
  if (!storage) return null;
  try {
    const raw = storage.getItem(MATRIX_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const obj = parsed as Record<string, unknown>;
    if (
      typeof obj.userId === 'string' &&
      obj.userId.length > 0 &&
      typeof obj.accessToken === 'string' &&
      obj.accessToken.length > 0 &&
      typeof obj.deviceId === 'string' &&
      obj.deviceId.length > 0
    ) {
      return {
        userId: obj.userId,
        accessToken: obj.accessToken,
        deviceId: obj.deviceId,
      };
    }
    return null;
  } catch {
    return null;
  }
}
