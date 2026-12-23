import { beforeEach, describe, expect, it } from 'vitest';
import { clearDraft, getDraftKey, loadDraft, saveDraft } from '../../src/lib/draft';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe('draft storage', () => {
  let storage: Storage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it('persists and restores a room draft', () => {
    saveDraft('!room1:chat.example.ru', 'Привет, не забудь ключи', storage);
    expect(storage.getItem(getDraftKey('!room1:chat.example.ru'))).toBe(
      'Привет, не забудь ключи',
    );
    expect(loadDraft('!room1:chat.example.ru', storage)).toBe('Привет, не забудь ключи');
  });

  it('removes stored entry when saving whitespace-only draft', () => {
    saveDraft('!room1:chat.example.ru', 'черновик', storage);
    saveDraft('!room1:chat.example.ru', '   \n\t  ', storage);
    expect(loadDraft('!room1:chat.example.ru', storage)).toBe('');
    expect(storage.length).toBe(0);
  });

  it('clears draft explicitly without affecting other rooms', () => {
    saveDraft('!room1:chat', 'один', storage);
    saveDraft('!room2:chat', 'два', storage);
    clearDraft('!room1:chat', storage);

    expect(loadDraft('!room1:chat', storage)).toBe('');
    expect(loadDraft('!room2:chat', storage)).toBe('два');
  });
});
