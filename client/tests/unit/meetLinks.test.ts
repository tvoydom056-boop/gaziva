import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildMeetWsUrl, listMyMeetRooms } from '../../src/lib/meetApi';
import {
  buildMeetLink,
  clearMeetSession,
  loadMeetSession,
  loadStoredMeetName,
  MEET_CODE_REGEX,
  parseMeetLocation,
  readStoredMatrixSessionRaw,
  saveMeetSession,
  saveStoredMeetName,
  validateMeetDisplayName,
} from '../../src/lib/meetLinks';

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
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('meetLinks', () => {
  let localStorageStub: Storage;
  let sessionStorageStub: Storage;

  beforeEach(() => {
    localStorageStub = createMemoryStorage();
    sessionStorageStub = createMemoryStorage();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageStub,
    });
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: sessionStorageStub,
    });
  });

  afterEach(() => {
    localStorageStub.clear();
    sessionStorageStub.clear();
  });

  it('validates meet code regex boundaries', () => {
    expect(MEET_CODE_REGEX.test('AbCd1234')).toBe(true);
    expect(MEET_CODE_REGEX.test('a_b-c123_456')).toBe(true);
    expect(MEET_CODE_REGEX.test('short7')).toBe(false);
    expect(MEET_CODE_REGEX.test('has space 1234')).toBe(false);
    expect(MEET_CODE_REGEX.test('a'.repeat(64))).toBe(true);
    expect(MEET_CODE_REGEX.test('a'.repeat(65))).toBe(false);
    expect(MEET_CODE_REGEX.test('bad!char123')).toBe(false);
  });

  it('parses ?meet= query parameter before /meet/ path', () => {
    expect(
      parseMeetLocation({
        pathname: '/meet/pathCode123',
        search: '?meet=queryCode456',
      }),
    ).toBe('queryCode456');

    expect(
      parseMeetLocation({
        pathname: '/',
        search: '?foo=1&meet=AbC_def-12345678',
      }),
    ).toBe('AbC_def-12345678');
  });

  it('parses /meet/<code> with optional trailing slash', () => {
    expect(
      parseMeetLocation({ pathname: '/meet/RoomCode1234', search: '' }),
    ).toBe('RoomCode1234');
    expect(
      parseMeetLocation({ pathname: '/meet/RoomCode1234/', search: '' }),
    ).toBe('RoomCode1234');
  });

  it('rejects invalid codes and nested paths', () => {
    expect(parseMeetLocation({ pathname: '/', search: '?meet=short' })).toBeNull();
    expect(parseMeetLocation({ pathname: '/', search: '?meet=../../etc' })).toBeNull();
    expect(parseMeetLocation({ pathname: '/meet/short', search: '' })).toBeNull();
    expect(
      parseMeetLocation({ pathname: '/meet/RoomCode1234/extra', search: '' }),
    ).toBeNull();
    expect(
      parseMeetLocation({ pathname: '/other/RoomCode1234', search: '' }),
    ).toBeNull();
    expect(parseMeetLocation({ pathname: '/', search: '' })).toBeNull();
  });

  it('builds canonical meet links stripping trailing slashes', () => {
    expect(buildMeetLink('https://chat.gaziva.ru///', ' AbCd1234_xy ')).toBe(
      'https://chat.gaziva.ru/?meet=AbCd1234_xy',
    );
    expect(buildMeetLink('http://localhost:5173', 'Room-1234')).toBe(
      'http://localhost:5173/?meet=Room-1234',
    );
  });

  it('validates display names, stripping control characters', () => {
    expect(validateMeetDisplayName('  Анна\u0000\u0007  ')).toEqual({
      valid: true,
      cleaned: 'Анна',
    });
    expect(validateMeetDisplayName('   \n\t\u001b  ').valid).toBe(false);
    expect(validateMeetDisplayName('a'.repeat(48)).valid).toBe(true);
    expect(validateMeetDisplayName('a'.repeat(49)).valid).toBe(false);
  });

  it('persists and clears stored display name', () => {
    expect(loadStoredMeetName()).toBe('');
    saveStoredMeetName('  Иван\u0007  ');
    expect(loadStoredMeetName()).toBe('Иван');
    saveStoredMeetName('   ');
    expect(loadStoredMeetName()).toBe('');
  });

  it('persists, loads, and clears meet session by code', () => {
    const session = {
      code: 'RoomCode1234',
      participantId: 'p_123456',
      sessionToken: 'tok_secret_123',
      displayName: 'Мария',
    };
    expect(loadMeetSession('RoomCode1234')).toBeNull();
    saveMeetSession(session);
    expect(loadMeetSession('RoomCode1234')).toEqual(session);
    expect(loadMeetSession('OtherRoom5678')).toBeNull();

    // Corrupt data returns null safely
    window.sessionStorage.setItem('gaziva:meet:session:BadRoom12345', '{not-json');
    expect(loadMeetSession('BadRoom12345')).toBeNull();

    clearMeetSession('RoomCode1234');
    expect(loadMeetSession('RoomCode1234')).toBeNull();
  });

  it('reads raw Matrix session snapshot without matrix-js-sdk', () => {
    expect(readStoredMatrixSessionRaw()).toBeNull();
    window.localStorage.setItem(
      'gaziva:session',
      JSON.stringify({
        userId: '@alice:chat.gaziva.ru',
        accessToken: 'syt_abc',
        deviceId: 'DEV1',
      }),
    );
    expect(readStoredMatrixSessionRaw()).toEqual({
      userId: '@alice:chat.gaziva.ru',
      accessToken: 'syt_abc',
      deviceId: 'DEV1',
    });

    window.localStorage.setItem('gaziva:session', JSON.stringify({ userId: '@alice:x' }));
    expect(readStoredMatrixSessionRaw()).toBeNull();

    window.localStorage.setItem('gaziva:session', 'broken');
    expect(readStoredMatrixSessionRaw()).toBeNull();
  });

  it('builds WebSocket signaling URLs for http and https', () => {
    expect(buildMeetWsUrl('https://chat.gaziva.ru/', 'RoomCode1234', 'tok 1/2')).toBe(
      'wss://chat.gaziva.ru/api/meet/RoomCode1234/ws?token=tok%201%2F2',
    );
    expect(buildMeetWsUrl('http://localhost:8009', 'RoomCode1234', 'abc')).toBe(
      'ws://localhost:8009/api/meet/RoomCode1234/ws?token=abc',
    );
  });

  it('maps listMyMeetRooms backend active_count and participants fields', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          rooms: [
            {
              code: 'RoomCode1234',
              title: 'Вечерний созвон',
              url: 'https://chat.gaziva.ru/?meet=RoomCode1234',
              created_by: '@alice:chat.gaziva.ru',
              created_by_name: 'Алиса',
              created_at: 1700000000,
              expires_at: 0,
              revoked: false,
              active_count: 2,
              participants: ['Алиса', 'Боб'],
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ) as unknown as typeof fetch;

    try {
      const rooms = await listMyMeetRooms('mat_token');
      expect(rooms).toEqual([
        {
          code: 'RoomCode1234',
          title: 'Вечерний созвон',
          url: 'https://chat.gaziva.ru/?meet=RoomCode1234',
          createdBy: '@alice:chat.gaziva.ru',
          createdByName: 'Алиса',
          createdAt: 1700000000,
          expiresAt: 0,
          revoked: false,
          activeParticipants: 2,
          participantNames: ['Алиса', 'Боб'],
        },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
