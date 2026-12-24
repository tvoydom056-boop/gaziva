import { createClient, MatrixError, type MatrixClient } from 'matrix-js-sdk';
import { config } from '../config';
import {
  clearSwAuthSnapshot,
  writeSwAuthSnapshot,
} from '../lib/swBridge';
import { revokeAllCachedMediaUrls } from './media';

export interface StoredSession {
  userId: string;
  accessToken: string;
  deviceId: string;
}

const SESSION_STORAGE_KEY = 'gaziva:session';
export const SYNC_DB_NAME = 'gaziva-sync';
export const CRYPTO_DB_PREFIX = 'gaziva-crypto';

export function normalizeLoginUser(input: string, serverName = config.serverName): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('@')) {
    return trimmed;
  }
  if (trimmed.includes(':')) {
    return `@${trimmed}`;
  }
  return `@${trimmed}:${serverName}`;
}

export function loadStoredSession(): StoredSession | null {
  try {
    const raw = window.localStorage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'userId' in parsed &&
      'accessToken' in parsed &&
      'deviceId' in parsed &&
      typeof parsed.userId === 'string' &&
      typeof parsed.accessToken === 'string' &&
      typeof parsed.deviceId === 'string' &&
      parsed.userId.length > 0 &&
      parsed.accessToken.length > 0 &&
      parsed.deviceId.length > 0
    ) {
      return {
        userId: parsed.userId,
        accessToken: parsed.accessToken,
        deviceId: parsed.deviceId,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredSession(session: StoredSession): void {
  // Password is NEVER persisted — only Matrix session tokens.
  const payload: StoredSession = {
    userId: session.userId,
    accessToken: session.accessToken,
    deviceId: session.deviceId,
  };
  window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(payload));
  void writeSwAuthSnapshot({
    baseUrl: config.baseUrl,
    accessToken: session.accessToken,
    userId: session.userId,
    deviceId: session.deviceId,
  }).catch(() => {});
}

export function clearStoredSession(): void {
  try {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore storage failures
  }
  void clearSwAuthSnapshot().catch(() => {});
}

export async function loginWithMatrixPassword(
  username: string,
  password: string,
): Promise<StoredSession> {
  const normalizedUser = normalizeLoginUser(username);
  if (!normalizedUser || !password) {
    throw new Error('Введите логин и пароль');
  }

  const tempClient = createClient({ baseUrl: config.baseUrl });
  try {
    const response = await tempClient.loginWithPassword(normalizedUser, password);
    if (!response.user_id || !response.access_token || !response.device_id) {
      throw new Error('Сервер вернул неполные данные сессии');
    }

    const session: StoredSession = {
      userId: response.user_id,
      accessToken: response.access_token,
      deviceId: response.device_id,
    };
    saveStoredSession(session);
    return session;
  } catch (err) {
    if (err instanceof MatrixError) {
      if (err.errcode === 'M_FORBIDDEN' || err.httpStatus === 403) {
        throw new Error('Неверный логин или пароль');
      }
      if (err.errcode === 'M_LIMIT_EXCEEDED' || err.httpStatus === 429) {
        throw new Error('Слишком много попыток входа. Попробуйте чуть позже');
      }
      if (err.errcode === 'M_USER_DEACTIVATED') {
        throw new Error('Учётная запись отключена');
      }
    }
    if (err instanceof Error && err.message) {
      throw new Error(err.message);
    }
    throw new Error('Не удалось подключиться к серверу');
  }
}

function deleteSingleDatabase(name: string): Promise<void> {
  return new Promise((resolve) => {
    try {
      const req = window.indexedDB.deleteDatabase(name);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function purgeIndexedDbStores(): Promise<void> {
  const namesToDelete = new Set<string>([
    SYNC_DB_NAME,
    `${CRYPTO_DB_PREFIX}::matrix-sdk-crypto`,
    `${CRYPTO_DB_PREFIX}::matrix-sdk-crypto-meta`,
    'matrix-js-sdk:crypto',
    'matrix-js-sdk:riot-web-sync',
  ]);

  if (typeof window.indexedDB?.databases === 'function') {
    try {
      const dbs = await window.indexedDB.databases();
      for (const db of dbs) {
        if (
          db.name &&
          (db.name.startsWith('gaziva-') || db.name.startsWith('matrix-js-sdk'))
        ) {
          namesToDelete.add(db.name);
        }
      }
    } catch {
      // Fallback to explicit list above
    }
  }

  await Promise.all(Array.from(namesToDelete).map(deleteSingleDatabase));
}

export function clearAllDrafts(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith('gaziva:draft:')) {
        keys.push(key);
      }
    }
    for (const key of keys) {
      window.localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export async function performFullLogout(
  client: MatrixClient | null,
  onBeforeLogout?: () => Promise<void>,
): Promise<void> {
  if (onBeforeLogout) {
    try {
      await onBeforeLogout();
    } catch {
      // Do not block logout if push unsubscribe fails offline
    }
  }

  if (client) {
    try {
      await client.logout(true);
    } catch {
      // Session may already be invalidated on server (401)
      try {
        client.stopClient();
      } catch {
        // ignore
      }
    }

    try {
      await client.clearStores({ cryptoDatabasePrefix: CRYPTO_DB_PREFIX });
    } catch {
      // Proceed to manual IndexedDB deletion
    }
  }

  revokeAllCachedMediaUrls();
  clearStoredSession();
  clearAllDrafts();
  await purgeIndexedDbStores();
}
