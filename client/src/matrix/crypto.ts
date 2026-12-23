import {
  AuthType,
  MatrixError,
  type AuthDict,
  type IMyDevice,
  type MatrixClient,
  type UIAuthCallback,
} from 'matrix-js-sdk';
import {
  decodeRecoveryKey,
  type CryptoCallbacks,
  type CrossSigningStatus,
  type GeneratedSecretStorageKey,
  type KeyBackupInfo,
} from 'matrix-js-sdk/lib/crypto-api';
import { isPlausibleRecoveryKey, normalizeRecoveryKey } from '../lib/recoveryKey';

export type CryptoSetupMode = 'first-device' | 'new-device' | 'ready';

export interface PartnerIdentityState {
  needsApproval: boolean;
  wasPreviouslyVerified: boolean;
  isVerified: boolean;
}

export interface CryptoSecuritySummary {
  crossSigningReady: boolean;
  secretStorageReady: boolean;
  deviceVerified: boolean;
  activeBackupVersion: string | null;
  backupInfo: KeyBackupInfo | null;
  crossSigningStatus: CrossSigningStatus | null;
}

export interface DeviceEntry {
  deviceId: string;
  displayName: string;
  lastSeenIp: string | null;
  lastSeenTs: number | null;
  isCurrent: boolean;
  verified: boolean;
}

export interface RestoreResult {
  imported: number;
  total: number;
}

// In-memory only cache for secret storage keys during active session; cleared on logout.
const secretStorageKeyCache = new Map<string, Uint8Array>();
let transientRawSecretKey: Uint8Array | null = null;

export function clearCryptoMemoryCache(): void {
  secretStorageKeyCache.clear();
  transientRawSecretKey = null;
}

export function createCryptoCallbacks(
  getClient: () => MatrixClient | null,
): CryptoCallbacks {
  return {
    cacheSecretStorageKey(keyId, _keyInfo, key) {
      secretStorageKeyCache.set(keyId, key);
    },

    async getSecretStorageKey({ keys }) {
      for (const keyId of Object.keys(keys)) {
        const cached = secretStorageKeyCache.get(keyId);
        if (cached) {
          return [keyId, cached];
        }
      }

      const client = getClient();
      if (transientRawSecretKey && client) {
        for (const [keyId, keyInfo] of Object.entries(keys)) {
          try {
            const matches = await client.secretStorage.checkKey(
              transientRawSecretKey,
              keyInfo,
            );
            if (matches) {
              secretStorageKeyCache.set(keyId, transientRawSecretKey);
              return [keyId, transientRawSecretKey];
            }
          } catch {
            // Try next candidate key
          }
        }
      }

      return null;
    },
  };
}

function extractUiaSession(err: unknown): { session: string; supportsPassword: boolean } | null {
  if (!(err instanceof MatrixError)) return null;
  if (err.httpStatus !== 401) return null;

  const data = err.data as {
    session?: unknown;
    flows?: Array<{ stages?: unknown[] }>;
  };
  if (typeof data.session !== 'string' || !data.session) {
    return null;
  }

  const supportsPassword =
    !Array.isArray(data.flows) ||
    data.flows.some(
      (flow) =>
        Array.isArray(flow.stages) &&
        flow.stages.includes(AuthType.Password),
    );

  return { session: data.session, supportsPassword };
}

export async function runWithPasswordUia<T>(
  client: MatrixClient,
  password: string,
  makeRequest: (authData: AuthDict | null) => Promise<T>,
): Promise<T> {
  try {
    return await makeRequest(null);
  } catch (err) {
    const uia = extractUiaSession(err);
    if (!uia) {
      throw err;
    }
    if (!uia.supportsPassword) {
      throw new Error('Сервер требует неподдерживаемый способ подтверждения');
    }
    if (!password) {
      throw new Error('Требуется пароль для подтверждения действия');
    }
    const userId = client.getUserId();
    if (!userId) {
      throw new Error('Пользователь не авторизован');
    }

    const authDict: AuthDict = {
      type: AuthType.Password,
      identifier: {
        type: 'm.id.user',
        user: userId,
      },
      password,
      session: uia.session,
    };

    try {
      return await makeRequest(authDict);
    } catch (secondErr) {
      if (secondErr instanceof MatrixError && secondErr.httpStatus === 401) {
        throw new Error('Неверный пароль');
      }
      throw secondErr;
    }
  }
}

export function createPasswordUiaCallback(
  client: MatrixClient,
  password: string,
): UIAuthCallback<void> {
  return (makeRequest) => runWithPasswordUia(client, password, makeRequest);
}

/**
 * Determines which of the E2EE setup flows is needed for the current device.
 */
export async function detectCryptoSetupMode(
  client: MatrixClient,
): Promise<CryptoSetupMode> {
  const crypto = client.getCrypto();
  const userId = client.getUserId();
  const deviceId = client.getDeviceId();
  if (!crypto || !userId || !deviceId) {
    return 'ready';
  }

  const [hasCrossSigning, defaultSsssKeyId, crossSigningReady, deviceStatus] =
    await Promise.all([
      crypto.userHasCrossSigningKeys(userId, true).catch(() => false),
      client.secretStorage.getDefaultKeyId().catch(() => null),
      crypto.isCrossSigningReady().catch(() => false),
      crypto.getDeviceVerificationStatus(userId, deviceId).catch(() => null),
    ]);

  if (!hasCrossSigning && !defaultSsssKeyId) {
    return 'first-device';
  }

  const isDeviceTrusted = Boolean(deviceStatus?.isVerified());
  const activeBackupVersion = await crypto
    .getActiveSessionBackupVersion()
    .catch(() => null);

  if (!crossSigningReady || !isDeviceTrusted || (defaultSsssKeyId && !activeBackupVersion)) {
    return 'new-device';
  }

  return 'ready';
}

/**
 * Scenario 1 (step 1): Generate a fresh random recovery key before user confirms saving it.
 */
export async function generateNewRecoveryKey(
  client: MatrixClient,
): Promise<GeneratedSecretStorageKey> {
  const crypto = client.getCrypto();
  if (!crypto) {
    throw new Error('Криптомодуль не инициализирован');
  }
  const generated = await crypto.createRecoveryKeyFromPassphrase();
  if (!generated.encodedPrivateKey) {
    throw new Error('Не удалось сгенерировать ключ восстановления');
  }
  return generated;
}

/**
 * Scenario 1 (step 2): Bootstrap cross-signing (using in-memory login password for UIA)
 * and server-side secret storage + key backup using the generated recovery key.
 */
export async function completeFirstDeviceSetup(
  client: MatrixClient,
  generatedKey: GeneratedSecretStorageKey,
  password: string,
): Promise<void> {
  const crypto = client.getCrypto();
  if (!crypto) {
    throw new Error('Криптомодуль не инициализирован');
  }

  transientRawSecretKey = generatedKey.privateKey;
  try {
    await crypto.bootstrapCrossSigning({
      authUploadDeviceSigningKeys: createPasswordUiaCallback(client, password),
    });

    await crypto.bootstrapSecretStorage({
      createSecretStorageKey: async () => generatedKey,
      setupNewSecretStorage: true,
      setupNewKeyBackup: true,
    });

    await crypto.checkKeyBackupAndEnable();
  } finally {
    transientRawSecretKey = null;
  }
}

/**
 * Scenario 2: Unlock 4S with an existing recovery key, cross-sign this device,
 * load key backup private key from 4S, and restore encrypted room history.
 */
export async function restoreWithRecoveryKey(
  client: MatrixClient,
  rawRecoveryKeyInput: string,
): Promise<RestoreResult> {
  const crypto = client.getCrypto();
  if (!crypto) {
    throw new Error('Криптомодуль не инициализирован');
  }

  const normalized = normalizeRecoveryKey(rawRecoveryKeyInput);
  if (!isPlausibleRecoveryKey(normalized)) {
    throw new Error('Неверный формат ключа восстановления');
  }

  let decodedKey: Uint8Array;
  try {
    decodedKey = decodeRecoveryKey(normalized);
  } catch {
    throw new Error('Ключ восстановления повреждён или введён с ошибкой');
  }

  const defaultKeyTuple = await client.secretStorage.getKey();
  if (!defaultKeyTuple) {
    throw new Error('На сервере не найдено хранилище ключей (Secret Storage)');
  }

  const [defaultKeyId, defaultKeyInfo] = defaultKeyTuple;
  const keyMatches = await client.secretStorage.checkKey(decodedKey, defaultKeyInfo);
  if (!keyMatches) {
    // Do not mutate cache or crypto state on wrong key
    throw new Error('Неверный ключ восстановления. Проверьте символы и попробуйте снова');
  }

  secretStorageKeyCache.set(defaultKeyId, decodedKey);
  transientRawSecretKey = decodedKey;

  try {
    await crypto.bootstrapCrossSigning({});

    const deviceId = client.getDeviceId();
    if (deviceId) {
      const ready = await crypto.isCrossSigningReady();
      if (ready) {
        await crypto.crossSignDevice(deviceId).catch(() => {
          // Device may already be cross-signed by bootstrapCrossSigning
        });
      }
    }

    let imported = 0;
    let total = 0;
    try {
      await crypto.loadSessionBackupPrivateKeyFromSecretStorage();
      await crypto.checkKeyBackupAndEnable();
      const restored = await crypto.restoreKeyBackup();
      imported = restored.imported;
      total = restored.total;
    } catch {
      // Key backup might be empty or not yet initialized; cross-signing is already unlocked
    }

    return { imported, total };
  } finally {
    transientRawSecretKey = null;
  }
}

/**
 * Scenario 3: Inspect partner's cryptographic identity state to detect key changes.
 */
export async function getPartnerIdentityState(
  client: MatrixClient,
  partnerUserId: string,
): Promise<PartnerIdentityState> {
  const crypto = client.getCrypto();
  if (!crypto || !partnerUserId) {
    return { needsApproval: false, wasPreviouslyVerified: false, isVerified: false };
  }

  try {
    await crypto.getUserDeviceInfo([partnerUserId], true);
  } catch {
    // Offline or transient query failure: rely on cached device list
  }

  const status = await crypto.getUserVerificationStatus(partnerUserId);
  const wasPreviouslyVerified = status.wasCrossSigningVerified();
  const isCrossSigningVerified = status.isCrossSigningVerified();

  return {
    needsApproval:
      status.needsUserApproval || (wasPreviouslyVerified && !isCrossSigningVerified),
    wasPreviouslyVerified,
    isVerified: status.isVerified(),
  };
}

/**
 * Scenario 3 (resolution): Pin the partner's new identity after out-of-band confirmation.
 */
export async function approvePartnerIdentity(
  client: MatrixClient,
  partnerUserId: string,
): Promise<void> {
  const crypto = client.getCrypto();
  if (!crypto || !partnerUserId) {
    throw new Error('Криптомодуль не инициализирован');
  }

  const status = await crypto.getUserVerificationStatus(partnerUserId);
  if (status.wasCrossSigningVerified() && !status.isCrossSigningVerified()) {
    await crypto.withdrawVerificationRequirement(partnerUserId);
  } else {
    await crypto.pinCurrentUserIdentity(partnerUserId);
  }
}

export async function getCryptoSecuritySummary(
  client: MatrixClient,
): Promise<CryptoSecuritySummary> {
  const crypto = client.getCrypto();
  const userId = client.getUserId();
  const deviceId = client.getDeviceId();

  if (!crypto || !userId || !deviceId) {
    return {
      crossSigningReady: false,
      secretStorageReady: false,
      deviceVerified: false,
      activeBackupVersion: null,
      backupInfo: null,
      crossSigningStatus: null,
    };
  }

  const [
    crossSigningReady,
    secretStorageReady,
    deviceStatus,
    activeBackupVersion,
    backupInfo,
    crossSigningStatus,
  ] = await Promise.all([
    crypto.isCrossSigningReady().catch(() => false),
    crypto.isSecretStorageReady().catch(() => false),
    crypto.getDeviceVerificationStatus(userId, deviceId).catch(() => null),
    crypto.getActiveSessionBackupVersion().catch(() => null),
    crypto.getKeyBackupInfo().catch(() => null),
    crypto.getCrossSigningStatus().catch(() => null),
  ]);

  return {
    crossSigningReady,
    secretStorageReady,
    deviceVerified: Boolean(deviceStatus?.isVerified()),
    activeBackupVersion,
    backupInfo,
    crossSigningStatus,
  };
}

export async function listOwnDevices(client: MatrixClient): Promise<DeviceEntry[]> {
  const { devices } = await client.getDevices();
  const currentDeviceId = client.getDeviceId();
  const userId = client.getUserId();
  const crypto = client.getCrypto();

  const entries = await Promise.all(
    devices.map(async (dev: IMyDevice): Promise<DeviceEntry> => {
      let verified = false;
      if (crypto && userId) {
        const status = await crypto
          .getDeviceVerificationStatus(userId, dev.device_id)
          .catch(() => null);
        verified = Boolean(status?.isVerified());
      }
      return {
        deviceId: dev.device_id,
        displayName: dev.display_name || `Устройство ${dev.device_id.slice(0, 6)}`,
        lastSeenIp: dev.last_seen_ip ?? null,
        lastSeenTs: dev.last_seen_ts ?? null,
        isCurrent: dev.device_id === currentDeviceId,
        verified,
      };
    }),
  );

  return entries.sort((a, b) => {
    if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
    return (b.lastSeenTs ?? 0) - (a.lastSeenTs ?? 0);
  });
}

export async function deleteOwnDevice(
  client: MatrixClient,
  deviceId: string,
  password: string,
): Promise<void> {
  await runWithPasswordUia(client, password, (authDict) =>
    client.deleteDevice(deviceId, authDict ?? undefined),
  );
}

export async function changeAccountPassword(
  client: MatrixClient,
  currentPassword: string,
  newPassword: string,
): Promise<void> {
  if (newPassword.length < 8) {
    throw new Error('Новый пароль должен быть не короче 8 символов');
  }

  await runWithPasswordUia(client, currentPassword, (authDict) =>
    client.setPassword(authDict ?? {}, newPassword, false),
  );
}
