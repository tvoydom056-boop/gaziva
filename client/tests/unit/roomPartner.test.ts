import { describe, expect, it, vi } from 'vitest';
import { KnownMembership, type MatrixClient, type Room, type RoomMember } from 'matrix-js-sdk';
import { findOrJoinPartnerRoom, resolvePartnerUserId } from '../../src/matrix/room';

const USER_A = '@ivan:chat.gaziva.ru';
const USER_B = '@petr:chat.gaziva.ru';

interface MockRoomOptions {
  roomId: string;
  membership: KnownMembership;
  joinedMembers?: string[];
  allMembers?: string[];
  dmInviter?: string;
  guessedDmUserId?: string;
}

function makeRoom(opts: MockRoomOptions): Room {
  const joined = (opts.joinedMembers ?? []).map(
    (userId) => ({ userId }) as unknown as RoomMember,
  );
  const all = (opts.allMembers ?? opts.joinedMembers ?? []).map(
    (userId) => ({ userId }) as unknown as RoomMember,
  );

  const mock = {
    roomId: opts.roomId,
    getMyMembership: () => opts.membership,
    getJoinedMembers: () => joined,
    getMembers: () => all,
    getMember: (userId: string) => all.find((m) => m.userId === userId) ?? null,
    getDMInviter: () => opts.dmInviter,
    guessDMUserId: () => opts.guessedDmUserId ?? '',
  };
  return mock as unknown as Room;
}

function makeClient(
  myUserId: string,
  rooms: Room[],
  onJoinRoom?: (roomId: string) => void,
): MatrixClient {
  const roomMap = new Map(rooms.map((r) => [r.roomId, r]));
  const joinRoom = vi.fn(async (roomId: string) => {
    onJoinRoom?.(roomId);
    const found = roomMap.get(roomId);
    if (!found) throw new Error(`Unknown room ${roomId}`);
    return found;
  });

  const mock = {
    getUserId: () => myUserId,
    getRooms: () => Array.from(roomMap.values()),
    getRoom: (roomId: string) => roomMap.get(roomId) ?? null,
    joinRoom,
  };
  return mock as unknown as MatrixClient;
}

describe('resolvePartnerUserId', () => {
  it('returns configured partner B when logged in as A', () => {
    const room = makeRoom({
      roomId: '!r1:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A, USER_B],
    });
    const clientA = makeClient(USER_A, [room]);

    expect(resolvePartnerUserId(clientA, room, USER_B)).toBe(USER_B);
  });

  it('ignores configuredPartnerId when it matches myUserId (shared bundle) and returns A for user B', () => {
    const room = makeRoom({
      roomId: '!r1:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A, USER_B],
    });
    const clientB = makeClient(USER_B, [room]);

    expect(resolvePartnerUserId(clientB, room, USER_B)).toBe(USER_A);
  });

  it('resolves partner automatically for both A and B when configuredPartnerId is empty', () => {
    const room = makeRoom({
      roomId: '!r1:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A, USER_B],
    });
    const clientA = makeClient(USER_A, [room]);
    const clientB = makeClient(USER_B, [room]);

    expect(resolvePartnerUserId(clientA, room, '')).toBe(USER_B);
    expect(resolvePartnerUserId(clientB, room, '')).toBe(USER_A);
  });

  it('falls back to getMembers() then guessDMUserId() and returns empty string if only self exists', () => {
    const roomWithInvitedPartner = makeRoom({
      roomId: '!r2:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A],
      allMembers: [USER_A, USER_B],
    });
    const clientA = makeClient(USER_A, [roomWithInvitedPartner]);
    expect(resolvePartnerUserId(clientA, roomWithInvitedPartner, '')).toBe(USER_B);

    const roomWithOnlyGuess = makeRoom({
      roomId: '!r3:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A],
      allMembers: [USER_A],
      guessedDmUserId: USER_B,
    });
    expect(resolvePartnerUserId(clientA, roomWithOnlyGuess, '')).toBe(USER_B);

    const roomWithSelfOnly = makeRoom({
      roomId: '!r4:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A],
      allMembers: [USER_A],
      guessedDmUserId: USER_A,
    });
    expect(resolvePartnerUserId(clientA, roomWithSelfOnly, USER_A)).toBe('');
  });
});

describe('findOrJoinPartnerRoom', () => {
  it('auto-joins invite from A for user B even when configuredPartnerId equals B (shared bundle)', async () => {
    const inviteRoom = makeRoom({
      roomId: '!dm:chat.gaziva.ru',
      membership: KnownMembership.Invite,
      allMembers: [USER_A, USER_B],
      dmInviter: USER_A,
    });
    const joinedSpy = vi.fn();
    const clientB = makeClient(USER_B, [inviteRoom], joinedSpy);

    const found = await findOrJoinPartnerRoom(clientB, USER_B);

    expect(joinedSpy).toHaveBeenCalledWith('!dm:chat.gaziva.ru');
    expect(found?.roomId).toBe('!dm:chat.gaziva.ru');
  });

  it('finds joined room for B even when configuredPartnerId accidentally equals B', async () => {
    const joinedRoom = makeRoom({
      roomId: '!dm:chat.gaziva.ru',
      membership: KnownMembership.Join,
      joinedMembers: [USER_A, USER_B],
    });
    const clientB = makeClient(USER_B, [joinedRoom]);

    const found = await findOrJoinPartnerRoom(clientB, USER_B);
    expect(found?.roomId).toBe('!dm:chat.gaziva.ru');
  });

  it('does not auto-join invite from an unexpected foreign server when configuredPartnerId is empty', async () => {
    const foreignInvite = makeRoom({
      roomId: '!spam:evil.example',
      membership: KnownMembership.Invite,
      dmInviter: '@stranger:evil.example',
    });
    const joinedSpy = vi.fn();
    const clientB = makeClient(USER_B, [foreignInvite], joinedSpy);

    const found = await findOrJoinPartnerRoom(clientB, '');
    expect(joinedSpy).not.toHaveBeenCalled();
    expect(found).toBeNull();
  });
});
