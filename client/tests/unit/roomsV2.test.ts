import { describe, expect, it, vi } from 'vitest';
import {
  EventType,
  KnownMembership,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomMember,
} from 'matrix-js-sdk';
import {
  createDirectRoom,
  createGroupRoom,
  ensureSavedMessagesRoom,
  listRoomsAndInvites,
  SAVED_MESSAGES_EVENT_TYPE,
} from '../../src/matrix/rooms';

const MY_USER = '@ivan:chat.gaziva.ru';

interface MockRoomOpts {
  roomId: string;
  name: string;
  membership: KnownMembership;
  members?: Array<{
    userId: string;
    membership?: KnownMembership;
    displayName?: string;
    memberEventSender?: string;
  }>;
  dmInviter?: string;
  stateMemberInviteSender?: string;
  lastTs?: number;
  lastBody?: string;
  encrypted?: boolean;
}

function makeRoom(opts: MockRoomOpts): Room {
  const members: RoomMember[] = (opts.members ?? [{ userId: MY_USER }]).map(
    (m) =>
      ({
        userId: m.userId,
        membership: m.membership ?? KnownMembership.Join,
        rawDisplayName: m.displayName ?? m.userId,
        typing: false,
        getMxcAvatarUrl: () => null,
        events: m.memberEventSender
          ? {
              member: {
                getSender: () => m.memberEventSender,
              } as unknown as MatrixEvent,
            }
          : {},
      }) as unknown as RoomMember,
  );

  const timelineEvents: MatrixEvent[] = opts.lastBody
    ? [
        {
          getId: () => `$ev-${opts.roomId}`,
          getType: () => EventType.RoomMessage,
          getSender: () => MY_USER,
          getTs: () => opts.lastTs ?? 1_000,
          isRedacted: () => false,
          isDecryptionFailure: () => false,
          getContent: () => ({ msgtype: 'm.text', body: opts.lastBody }),
        } as unknown as MatrixEvent,
      ]
    : [];

  return {
    roomId: opts.roomId,
    name: opts.name,
    getMyMembership: () => opts.membership,
    getMembers: () => members,
    getJoinedMembers: () =>
      members.filter((m) => m.membership === KnownMembership.Join),
    getMember: (uid: string) => members.find((m) => m.userId === uid) ?? null,
    getDMInviter: () => opts.dmInviter,
    guessDMUserId: () => '',
    getMxcAvatarUrl: () => null,
    getLastActiveTimestamp: () => opts.lastTs ?? 0,
    getUnreadNotificationCount: () => 0,
    hasUserReadEvent: () => true,
    getLiveTimeline: () => ({
      getEvents: () => timelineEvents,
    }),
    currentState: {
      getStateEvents: (type: string, stateKey?: string) => {
        if (type === EventType.RoomEncryption && opts.encrypted !== false) {
          return {};
        }
        if (
          type === EventType.RoomMember &&
          stateKey === MY_USER &&
          opts.stateMemberInviteSender
        ) {
          return {
            getSender: () => opts.stateMemberInviteSender,
          } as unknown as MatrixEvent;
        }
        return null;
      },
    },
  } as unknown as Room;
}

function makeClient(initialRooms: Room[] = []) {
  const rooms = new Map<string, Room>(initialRooms.map((r) => [r.roomId, r]));
  const accountData = new Map<string, Record<string, unknown>>();

  const createRoom = vi.fn(async (opts: { name?: string }) => {
    const id = `!created-${rooms.size + 1}:chat.gaziva.ru`;
    const created = makeRoom({
      roomId: id,
      name: opts.name ?? 'Чат',
      membership: KnownMembership.Join,
      members: [{ userId: MY_USER }],
    });
    rooms.set(id, created);
    return { room_id: id };
  });

  const setAccountData = vi.fn(
    async (type: string, content: Record<string, unknown>) => {
      accountData.set(type, content);
      return {};
    },
  );

  const client = {
    getUserId: () => MY_USER,
    getRooms: () => Array.from(rooms.values()),
    getRoom: (id: string) => rooms.get(id) ?? null,
    getUser: () => null,
    getAccountData: (type: string) => {
      const content = accountData.get(type);
      if (!content) return undefined;
      return { getContent: () => content } as unknown as MatrixEvent;
    },
    setAccountData,
    createRoom,
  };

  return {
    client: client as unknown as MatrixClient,
    createRoom,
    setAccountData,
    accountData,
  };
}

describe('rooms.ts v2 (Saved Messages, invites filtering, E2EE creation)', () => {
  it('ensureSavedMessagesRoom is idempotent even under parallel calls and enables m.room.encryption', async () => {
    const { client, createRoom, setAccountData } = makeClient([]);

    const [first, second] = await Promise.all([
      ensureSavedMessagesRoom(client),
      ensureSavedMessagesRoom(client),
    ]);

    expect(first.roomId).toBe(second.roomId);
    expect(createRoom).toHaveBeenCalledTimes(1);
    expect(createRoom).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Избранное',
        initial_state: [
          {
            type: EventType.RoomEncryption,
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
    expect(setAccountData).toHaveBeenCalledWith(SAVED_MESSAGES_EVENT_TYPE, {
      room_id: first.roomId,
    });

    // Subsequent call reuses account_data without creating another room
    const third = await ensureSavedMessagesRoom(client);
    expect(third.roomId).toBe(first.roomId);
    expect(createRoom).toHaveBeenCalledTimes(1);
  });

  it('listRoomsAndInvites pins Saved Messages, sorts chats by lastMessageTs desc, and filters foreign invites', () => {
    const saved = makeRoom({
      roomId: '!saved:chat.gaziva.ru',
      name: 'Избранное',
      membership: KnownMembership.Join,
      members: [{ userId: MY_USER }],
      lastTs: 100,
      lastBody: 'Заметка',
    });
    const olderChat = makeRoom({
      roomId: '!old:chat.gaziva.ru',
      name: 'Анна',
      membership: KnownMembership.Join,
      members: [
        { userId: MY_USER },
        { userId: '@anna:chat.gaziva.ru', displayName: 'Анна' },
      ],
      lastTs: 2_000,
      lastBody: 'Старое',
    });
    const newerChat = makeRoom({
      roomId: '!new:chat.gaziva.ru',
      name: 'Пётр',
      membership: KnownMembership.Join,
      members: [
        { userId: MY_USER },
        { userId: '@petr:chat.gaziva.ru', displayName: 'Пётр' },
      ],
      lastTs: 5_000,
      lastBody: 'Новое',
    });
    const sameServerInvite = makeRoom({
      roomId: '!inv-ok:chat.gaziva.ru',
      name: 'Поездка',
      membership: KnownMembership.Invite,
      dmInviter: '@max:chat.gaziva.ru',
      members: [
        { userId: MY_USER, membership: KnownMembership.Invite },
        { userId: '@max:chat.gaziva.ru', displayName: 'Максим' },
      ],
    });
    const foreignServerInvite = makeRoom({
      roomId: '!inv-evil:evil.example',
      name: 'Спам',
      membership: KnownMembership.Invite,
      dmInviter: '@spammer:evil.example',
    });

    const { client } = makeClient([
      saved,
      olderChat,
      newerChat,
      sameServerInvite,
      foreignServerInvite,
    ]);

    const snapshot = listRoomsAndInvites(client, '!saved:chat.gaziva.ru');

    expect(snapshot.savedRoom?.roomId).toBe('!saved:chat.gaziva.ru');
    expect(snapshot.chats.map((c) => c.roomId)).toEqual([
      '!new:chat.gaziva.ru',
      '!old:chat.gaziva.ru',
    ]);
    expect(snapshot.invites.map((i) => i.roomId)).toEqual([
      '!inv-ok:chat.gaziva.ru',
    ]);
  });

  it('createDirectRoom and createGroupRoom always set m.room.encryption in initial_state', async () => {
    const { client, createRoom } = makeClient([]);

    await createDirectRoom(client, 'petr');
    expect(createRoom).toHaveBeenLastCalledWith(
      expect.objectContaining({
        is_direct: true,
        invite: ['@petr:chat.gaziva.ru'],
        initial_state: [
          {
            type: EventType.RoomEncryption,
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );

    await createGroupRoom(client, 'Семья', ['petr', '@anna:chat.gaziva.ru']);
    expect(createRoom).toHaveBeenLastCalledWith(
      expect.objectContaining({
        name: 'Семья',
        invite: ['@petr:chat.gaziva.ru', '@anna:chat.gaziva.ru'],
        initial_state: [
          {
            type: EventType.RoomEncryption,
            state_key: '',
            content: { algorithm: 'm.megolm.v1.aes-sha2' },
          },
        ],
      }),
    );
  });

  it('includes same-server group invites when getDMInviter() is undefined (via m.room.member) and rejects foreign-server group invites', () => {
    const groupInviteFromMemberEvent = makeRoom({
      roomId: '!grp-ok-1:chat.gaziva.ru',
      name: 'Поездка на Алтай',
      membership: KnownMembership.Invite,
      dmInviter: undefined,
      members: [
        {
          userId: MY_USER,
          membership: KnownMembership.Invite,
          memberEventSender: '@max:chat.gaziva.ru',
        },
        { userId: '@max:chat.gaziva.ru', displayName: 'Максим' },
      ],
    });

    const groupInviteFromCurrentState = makeRoom({
      roomId: '!grp-ok-2:chat.gaziva.ru',
      name: 'Рабочий чат',
      membership: KnownMembership.Invite,
      dmInviter: undefined,
      members: [
        { userId: MY_USER, membership: KnownMembership.Invite },
        { userId: '@anna:chat.gaziva.ru', displayName: 'Анна' },
      ],
      stateMemberInviteSender: '@anna:chat.gaziva.ru',
    });

    const foreignGroupInvite = makeRoom({
      roomId: '!grp-spam:evil.org',
      name: 'Спам-группа',
      membership: KnownMembership.Invite,
      dmInviter: undefined,
      members: [
        {
          userId: MY_USER,
          membership: KnownMembership.Invite,
          memberEventSender: '@spam:evil.org',
        },
      ],
    });

    const { client } = makeClient([
      groupInviteFromMemberEvent,
      groupInviteFromCurrentState,
      foreignGroupInvite,
    ]);

    const snapshot = listRoomsAndInvites(client, null);

    expect(snapshot.invites).toHaveLength(2);
    expect(snapshot.invites).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          roomId: '!grp-ok-1:chat.gaziva.ru',
          name: 'Поездка на Алтай',
          inviterId: '@max:chat.gaziva.ru',
          inviterName: 'Максим',
          isDirect: false,
        }),
        expect.objectContaining({
          roomId: '!grp-ok-2:chat.gaziva.ru',
          name: 'Рабочий чат',
          inviterId: '@anna:chat.gaziva.ru',
          inviterName: 'Анна',
          isDirect: false,
        }),
      ]),
    );
  });

  it('rejects foreign-server usernames in createDirectRoom and createGroupRoom', async () => {
    const { client, createRoom } = makeClient([]);

    await expect(createDirectRoom(client, '@bob:evil.org')).rejects.toThrow(
      'Можно приглашать только пользователей сервера chat.gaziva.ru',
    );
    await expect(
      createGroupRoom(client, 'Семья', ['petr', '@bob:evil.org']),
    ).rejects.toThrow(
      'Можно приглашать только пользователей сервера chat.gaziva.ru',
    );
    expect(createRoom).not.toHaveBeenCalled();
  });
});
