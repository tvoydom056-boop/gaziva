export type RevokeUrlFn = (url: string) => void;

const DEFAULT_REVOKE_URL: RevokeUrlFn = (url: string) => {
  if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
};

/**
 * Bounded LRU cache for decrypted media blob URLs.
 * Evicting old entries or clearing the cache ALWAYS revokes the underlying Object URL
 * so decrypted media never leaks memory or outlives logout.
 */
export class MediaLruCache {
  private readonly maxEntries: number;
  private readonly revokeUrl: RevokeUrlFn;
  private readonly entries = new Map<string, string>();

  constructor(maxEntries = 40, revokeUrl: RevokeUrlFn = DEFAULT_REVOKE_URL) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new Error('MediaLruCache maxEntries must be a positive integer');
    }
    this.maxEntries = maxEntries;
    this.revokeUrl = revokeUrl;
  }

  get size(): number {
    return this.entries.size;
  }

  has(key: string): boolean {
    return this.entries.has(key);
  }

  get(key: string): string | undefined {
    const existing = this.entries.get(key);
    if (existing === undefined) {
      return undefined;
    }
    // Refresh recency order: delete and re-insert as newest
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  set(key: string, blobUrl: string): void {
    const existing = this.entries.get(key);
    if (existing !== undefined) {
      this.entries.delete(key);
      if (existing !== blobUrl) {
        this.revokeUrl(existing);
      }
      this.entries.set(key, blobUrl);
      return;
    }

    this.entries.set(key, blobUrl);

    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.entries().next();
      if (oldest.done) break;
      const [oldestKey, oldestUrl] = oldest.value;
      this.entries.delete(oldestKey);
      this.revokeUrl(oldestUrl);
    }
  }

  delete(key: string): boolean {
    const existing = this.entries.get(key);
    if (existing === undefined) return false;
    this.entries.delete(key);
    this.revokeUrl(existing);
    return true;
  }

  clear(): void {
    for (const url of this.entries.values()) {
      this.revokeUrl(url);
    }
    this.entries.clear();
  }
}
