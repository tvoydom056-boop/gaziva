import { describe, expect, it, vi } from 'vitest';
import { MediaLruCache } from '../../src/lib/mediaLruCache';

describe('MediaLruCache', () => {
  it('returns cached URL on hit and refreshes LRU recency order on get()', () => {
    const revoke = vi.fn();
    const cache = new MediaLruCache(3, revoke);

    cache.set('k1', 'blob:1');
    cache.set('k2', 'blob:2');
    cache.set('k3', 'blob:3');
    expect(cache.size).toBe(3);

    // Access k1 so it becomes the most recently used; k2 is now oldest
    expect(cache.get('k1')).toBe('blob:1');

    // Inserting k4 should evict k2 and revoke blob:2
    cache.set('k4', 'blob:4');
    expect(cache.size).toBe(3);
    expect(cache.get('k2')).toBeUndefined();
    expect(cache.get('k1')).toBe('blob:1');
    expect(cache.get('k3')).toBe('blob:3');
    expect(cache.get('k4')).toBe('blob:4');
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:2');
  });

  it('revokes old URL when overwriting an existing key with a different URL', () => {
    const revoke = vi.fn();
    const cache = new MediaLruCache(4, revoke);

    cache.set('k1', 'blob:old');
    cache.set('k1', 'blob:new');

    expect(cache.size).toBe(1);
    expect(cache.get('k1')).toBe('blob:new');
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('blob:old');
  });

  it('revokes all stored URLs on clear()', () => {
    const revoke = vi.fn();
    const cache = new MediaLruCache(40, revoke);

    cache.set('a', 'blob:a');
    cache.set('b', 'blob:b');
    cache.set('c', 'blob:c');

    cache.clear();
    expect(cache.size).toBe(0);
    expect(revoke).toHaveBeenCalledTimes(3);
    expect(revoke).toHaveBeenCalledWith('blob:a');
    expect(revoke).toHaveBeenCalledWith('blob:b');
    expect(revoke).toHaveBeenCalledWith('blob:c');
  });
});
