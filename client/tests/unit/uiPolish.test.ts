import { describe, expect, it } from 'vitest';
import { formatPresenceStatus } from '../../src/hooks/usePartner';
import { countEmojiOnly } from '../../src/lib/emoji';
import { splitLinks } from '../../src/lib/linkify';
import { formatTypingLabel, pluralRu } from '../../src/lib/plural';
import type { User } from 'matrix-js-sdk';

describe('splitLinks', () => {
  it('detects http/https and www links and strips trailing punctuation', () => {
    expect(splitLinks('Смотри https://example.com/a, отлично!')).toEqual([
      { kind: 'text', text: 'Смотри ' },
      { kind: 'link', text: 'https://example.com/a', href: 'https://example.com/a' },
      { kind: 'text', text: ', отлично!' },
    ]);
    expect(splitLinks('www.example.org.')).toEqual([
      { kind: 'link', text: 'www.example.org', href: 'https://www.example.org' },
      { kind: 'text', text: '.' },
    ]);
  });

  it('keeps balanced parentheses inside URLs and strips unbalanced trailing ones', () => {
    expect(splitLinks('(см. https://ru.wikipedia.org/wiki/Test_(1))')).toEqual([
      { kind: 'text', text: '(см. ' },
      {
        kind: 'link',
        text: 'https://ru.wikipedia.org/wiki/Test_(1)',
        href: 'https://ru.wikipedia.org/wiki/Test_(1)',
      },
      { kind: 'text', text: ')' },
    ]);
  });

  it('does not create unsafe javascript: links', () => {
    expect(splitLinks('javascript:alert(1)')).toEqual([
      { kind: 'text', text: 'javascript:alert(1)' },
    ]);
    expect(splitLinks('javascript:https://evil.example')).toEqual([
      { kind: 'text', text: 'javascript:https://evil.example' },
    ]);
  });
});

describe('countEmojiOnly', () => {
  it('counts single, multiple, ZWJ, and flag emoji', () => {
    expect(countEmojiOnly('🔥')).toBe(1);
    expect(countEmojiOnly('👍 ❤️ 🎉')).toBe(3);
    expect(countEmojiOnly('👨‍👩‍👧‍👦')).toBe(1);
    expect(countEmojiOnly('🇷🇺')).toBe(1);
  });

  it('returns 0 when mixed with text or empty', () => {
    expect(countEmojiOnly('')).toBe(0);
    expect(countEmojiOnly('   ')).toBe(0);
    expect(countEmojiOnly('Привет 👋')).toBe(0);
    expect(countEmojiOnly('123')).toBe(0);
  });
});

describe('pluralRu & formatTypingLabel', () => {
  it('selects correct Russian plural forms', () => {
    const forms = ['участник', 'участника', 'участников'] as const;
    expect(pluralRu(1, forms)).toBe('участник');
    expect(pluralRu(2, forms)).toBe('участника');
    expect(pluralRu(5, forms)).toBe('участников');
    expect(pluralRu(11, forms)).toBe('участников');
    expect(pluralRu(21, forms)).toBe('участник');
    expect(pluralRu(22, forms)).toBe('участника');
    expect(pluralRu(25, forms)).toBe('участников');
  });

  it('formats typing labels for DM and groups', () => {
    expect(formatTypingLabel(['Алиса'], true)).toBe('печатает…');
    expect(formatTypingLabel(['Алиса'], false)).toBe('Алиса печатает…');
    expect(formatTypingLabel(['Алиса', 'Боб'], false)).toBe('Алиса и Боб печатают…');
    expect(formatTypingLabel(['Алиса', 'Боб', 'Вика'], false)).toBe(
      '3 участника печатают…',
    );
  });
});

describe('formatPresenceStatus', () => {
  function fakeUser(
    currentlyActive: boolean,
    presence: string,
    lastActiveTs: number,
  ): User {
    return {
      currentlyActive,
      presence,
      getLastActiveTs: () => lastActiveTs,
    } as unknown as User;
  }

  it('returns neutral Russian status strings and online indicator', () => {
    expect(formatPresenceStatus(null)).toEqual({
      isOnline: false,
      statusText: 'был(а) недавно',
    });
    expect(formatPresenceStatus(fakeUser(true, 'online', 0))).toEqual({
      isOnline: true,
      statusText: 'в сети',
    });
    expect(formatPresenceStatus(fakeUser(false, 'offline', 0))).toEqual({
      isOnline: false,
      statusText: 'был(а) недавно',
    });
    const now = Date.now();
    const todayStatus = formatPresenceStatus(fakeUser(false, 'offline', now - 60_000));
    expect(todayStatus.isOnline).toBe(false);
    expect(todayStatus.statusText).toMatch(/^был\(а\) (в |вчера в )/);
  });
});
