const TAB_LOCK_NAME = 'gaziva-client';

export interface TabLockHandle {
  acquired: boolean;
  release: () => void;
}

/**
 * Ensures only a single browser tab owns the IndexedDB + Rust Crypto instance.
 * Must be awaited BEFORE initializing IndexedDBStore or MatrixClient.
 */
export function acquireTabLock(): Promise<TabLockHandle> {
  if (typeof navigator === 'undefined' || !('locks' in navigator) || !navigator.locks) {
    // Fallback for environments without Web Locks API: allow single-tab execution
    return Promise.resolve({
      acquired: true,
      release: () => {},
    });
  }

  return new Promise<TabLockHandle>((resolve) => {
    let releaseLock: (() => void) | null = null;
    let settled = false;

    const holdPromise = new Promise<void>((releaseResolve) => {
      releaseLock = () => {
        releaseResolve();
      };
    });

    navigator.locks
      .request(TAB_LOCK_NAME, { ifAvailable: true }, (lock) => {
        if (!lock) {
          if (!settled) {
            settled = true;
            resolve({
              acquired: false,
              release: () => {},
            });
          }
          return;
        }

        if (!settled) {
          settled = true;
          resolve({
            acquired: true,
            release: () => {
              releaseLock?.();
            },
          });
        }

        return holdPromise;
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          resolve({
            acquired: true,
            release: () => {},
          });
        }
      });
  });
}
