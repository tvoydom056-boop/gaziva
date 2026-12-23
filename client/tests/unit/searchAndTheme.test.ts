import { describe, expect, it } from 'vitest';
import { getAvatarGradient, getGroupSenderColor, getInitials } from '../../src/lib/avatars';
import {
  DEFAULT_THEME,
  getStoredTheme,
  initTheme,
  setTheme,
  THEMES,
} from '../../src/lib/theme';
import {
  findMatchingMessageIds,
  splitHighlightParts,
  type TimelineMessage,
} from '../../src/lib/timelineAggregator';

function makeMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('search without XSS & 4-theme persistence', () => {
  it('splits highlight tokens safely including HTML-like payloads without interpreting markup', () => {
    const xssPayload = 'Привет <img src=x onerror=alert(1)> скрипт и ещё <IMG>';
    const parts = splitHighlightParts(xssPayload, '<img');

    expect(parts).toEqual([
      { text: 'Привет ', match: false },
      { text: '<img', match: true },
      { text: ' src=x onerror=alert(1)> скрипт и ещё ', match: false },
      { text: '<IMG', match: true },
      { text: '>', match: false },
    ]);
    // Reconstructing original string loses nothing and adds zero HTML tags
    expect(parts.map((p) => p.text).join('')).toBe(xssPayload);
  });

  it('finds matching message IDs across text, filenames, and voice transcripts while skipping deleted messages', () => {
    const messages: TimelineMessage[] = [
      {
        id: '1',
        senderId: '@a:chat.gaziva.ru',
        kind: 'text',
        body: 'Захвати кофе',
        timestamp: 1000,
        isOwn: false,
        status: null,
        isUndecryptable: false,
      },
      {
        id: '2',
        senderId: '@a:chat.gaziva.ru',
        kind: 'voice',
        body: 'Голосовое сообщение',
        timestamp: 2000,
        isOwn: false,
        status: null,
        isUndecryptable: false,
        transcript: { text: 'Про кофе не забудь!' },
      },
      {
        id: '3',
        senderId: '@a:chat.gaziva.ru',
        kind: 'deleted',
        body: 'кофе',
        timestamp: 3000,
        isOwn: false,
        status: null,
        isUndecryptable: false,
        isDeleted: true,
      },
    ];

    expect(findMatchingMessageIds(messages, 'кофе')).toEqual(['1', '2']);
  });

  it('persists and applies all 4 themes with safe fallback to indigo', () => {
    const storage = makeMemoryStorage();
    const fakeDoc = {
      documentElement: { dataset: {} as DOMStringMap },
    } as unknown as Document;

    expect(THEMES.map((t) => t.id)).toEqual([
      'indigo',
      'emerald',
      'amethyst',
      'sunset',
    ]);
    expect(getStoredTheme(storage)).toBe(DEFAULT_THEME);

    setTheme('emerald', storage, fakeDoc);
    expect(getStoredTheme(storage)).toBe('emerald');
    expect(fakeDoc.documentElement.dataset.theme).toBe('emerald');

    setTheme('sunset', storage, fakeDoc);
    expect(initTheme(storage, fakeDoc)).toBe('sunset');
    expect(fakeDoc.documentElement.dataset.theme).toBe('sunset');

    storage.setItem('gaziva:theme', 'unknown-broken');
    expect(initTheme(storage, fakeDoc)).toBe('indigo');
    expect(fakeDoc.documentElement.dataset.theme).toBe('indigo');
  });

  it('produces deterministic avatar gradients, group colors, and initials', () => {
    expect(getAvatarGradient('@petr:chat.gaziva.ru')).toEqual(
      getAvatarGradient('@petr:chat.gaziva.ru'),
    );
    expect(getGroupSenderColor('@petr:chat.gaziva.ru')).toBe(
      getGroupSenderColor('@petr:chat.gaziva.ru'),
    );
    expect(getInitials('Пётр Иванов')).toBe('ПИ');
    expect(getInitials('@anna')).toBe('AN');
  });
});
