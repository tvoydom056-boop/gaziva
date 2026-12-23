import { describe, expect, it } from 'vitest';
import { getInitials } from '../../src/lib/avatars';
import {
  buildInviteLink,
  buildProfileLink,
  parseChatParam,
  parseInviteParam,
  validatePassword,
  validateUsername,
} from '../../src/lib/inviteLinks';
import {
  normalizeInviteRecord,
  normalizeTimestamp,
} from '../../src/matrix/invites';

describe('inviteLinks validators and URL parsers', () => {
  it('validates usernames strictly against ^[a-z0-9._-]{2,32}$', () => {
    expect(validateUsername('petr').valid).toBe(true);
    expect(validateUsername('anna_99.dev-1').valid).toBe(true);
    expect(validateUsername('ab').valid).toBe(true);
    expect(validateUsername('a'.repeat(32)).valid).toBe(true);

    // Invalid cases
    expect(validateUsername('').valid).toBe(false);
    expect(validateUsername('a').valid).toBe(false);
    expect(validateUsername('a'.repeat(33)).valid).toBe(false);
    expect(validateUsername('Petr').valid).toBe(false);
    expect(validateUsername('иван').valid).toBe(false);
    expect(validateUsername('user:evil.org').valid).toBe(false);
    expect(validateUsername('bad user').valid).toBe(false);
  });

  it('validates password length 8..256', () => {
    expect(validatePassword('1234567').valid).toBe(false);
    expect(validatePassword('').valid).toBe(false);
    expect(validatePassword('12345678').valid).toBe(true);
    expect(validatePassword('p'.repeat(256)).valid).toBe(true);
    expect(validatePassword('p'.repeat(257)).valid).toBe(false);
  });

  it('parses ?invite= parameter safely', () => {
    expect(parseInviteParam('?invite=abcDEF_123-xyz')).toBe('abcDEF_123-xyz');
    expect(parseInviteParam('?foo=1&invite=code_9876')).toBe('code_9876');
    expect(parseInviteParam('')).toBeNull();
    expect(parseInviteParam('?invite=ab')).toBeNull();
    expect(parseInviteParam('?invite=../etc/passwd')).toBeNull();
    expect(parseInviteParam('?invite=<script>')).toBeNull();
  });

  it('parses ?chat= strictly bound to own serverName and rejects foreign domains', () => {
    expect(parseChatParam('?chat=petr', 'chat.gaziva.ru')).toEqual({
      username: 'petr',
      userId: '@petr:chat.gaziva.ru',
    });

    expect(
      parseChatParam('?chat=@anna:chat.gaziva.ru', 'chat.gaziva.ru'),
    ).toEqual({
      username: 'anna',
      userId: '@anna:chat.gaziva.ru',
    });

    // Foreign domains MUST be rejected
    expect(
      parseChatParam('?chat=@hacker:evil.org', 'chat.gaziva.ru'),
    ).toBeNull();
    expect(
      parseChatParam('?chat=hacker:evil.org', 'chat.gaziva.ru'),
    ).toBeNull();
    expect(
      parseChatParam('?chat=@petr:chat.gaziva.ru.evil.org', 'chat.gaziva.ru'),
    ).toBeNull();
    expect(parseChatParam('?chat=bad/path', 'chat.gaziva.ru')).toBeNull();
    expect(parseChatParam('', 'chat.gaziva.ru')).toBeNull();
  });

  it('builds profile and invite links cleanly', () => {
    expect(
      buildProfileLink('https://chat.gaziva.ru/', '@ivan:chat.gaziva.ru'),
    ).toBe('https://chat.gaziva.ru/?chat=ivan');

    expect(buildInviteLink('https://chat.gaziva.ru', 'inv_99AA')).toBe(
      'https://chat.gaziva.ru/?invite=inv_99AA',
    );
  });

  it('normalizes Unix-second, millisecond, and ISO timestamps in invite records', () => {
    const unixSec = 1767225600; // 2026-01-01T00:00:00.000Z
    expect(normalizeTimestamp(unixSec)).toBe('2026-01-01T00:00:00.000Z');
    expect(normalizeTimestamp(unixSec * 1000)).toBe('2026-01-01T00:00:00.000Z');
    expect(normalizeTimestamp('2026-05-10T12:00:00Z')).toBe(
      '2026-05-10T12:00:00Z',
    );
    expect(normalizeTimestamp(0)).toBeNull();
    expect(normalizeTimestamp('')).toBeNull();
    expect(normalizeTimestamp(null)).toBeNull();

    const record = normalizeInviteRecord({
      code: 'gzv_unix_test',
      max_uses: 5,
      uses_count: 1,
      created_at: 1766620800,
      expires_at: unixSec,
    });
    expect(record).toEqual({
      code: 'gzv_unix_test',
      maxUses: 5,
      usesCount: 1,
      createdAt: '2025-12-25T00:00:00.000Z',
      expiresAt: '2026-01-01T00:00:00.000Z',
      revoked: undefined,
    });
  });

  it('extracts clean initials ignoring punctuation-only tokens', () => {
    expect(getInitials('Друзья · Алтай')).toBe('ДА');
    expect(getInitials('Пётр')).toBe('ПЁ');
    expect(getInitials('Анна - Мария')).toBe('АМ');
    expect(getInitials('  /  ---  ')).toBe('G');
  });
});
