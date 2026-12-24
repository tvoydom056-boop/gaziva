import {
  createClient,
  IndexedDBStore,
  PendingEventOrdering,
  type MatrixClient,
} from 'matrix-js-sdk';
import { config } from '../config';
import { createCryptoCallbacks } from './crypto';
import { ensureResilientMediaHandler } from './mediaHandlerFix';
import { CRYPTO_DB_PREFIX, SYNC_DB_NAME, type StoredSession } from './session';

/**
 * Creates, hydrates IndexedDBStore, initializes Rust Crypto (WASM),
 * and starts syncing a MatrixClient for the authenticated session.
 *
 * Caller MUST acquire the single-tab lock (acquireTabLock) before calling this.
 */
export async function startMatrixClient(
  session: StoredSession,
): Promise<MatrixClient> {
  const store = new IndexedDBStore({
    indexedDB: window.indexedDB,
    localStorage: window.localStorage,
    dbName: SYNC_DB_NAME,
  });

  let clientRef: MatrixClient | null = null;
  const client = createClient({
    baseUrl: config.baseUrl,
    userId: session.userId,
    accessToken: session.accessToken,
    deviceId: session.deviceId,
    store,
    timelineSupport: true,
    cryptoCallbacks: createCryptoCallbacks(() => clientRef),
  });
  clientRef = client;
  ensureResilientMediaHandler(client);

  await store.startup();

  await client.initRustCrypto({
    useIndexedDB: true,
    cryptoDatabasePrefix: CRYPTO_DB_PREFIX,
  });

  await client.startClient({
    initialSyncLimit: 30,
    lazyLoadMembers: true,
    pendingEventOrdering: PendingEventOrdering.Detached,
  });

  return client;
}
