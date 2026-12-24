import {
  EventType,
  KnownMembership,
  MsgType,
  NotificationCountType,
  Preset,
  Visibility,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { config } from '../config';
import {
  computeMessageStatus,
  type OutgoingMessageStatus,
} from '../lib/messageStatus';
import { formatTypingLabel } from '../lib/plural';

export const SAVED_MESSAGES_EVENT_TYPE = 'ru.gaziva.saved_messages' as const;
export const SAVED_MESSAGES_ROOM_NAME = 'Избранное';

export interface ChatListItem {
  roomId: string;
  name: string;
  avatarMxc: string | null;
  lastMessagePreview: string;
  lastMessageTs: number;
  unreadCount: number;
  mentionCount?: number;
  markedUnread?: boolean;
  lastMessageSender?: string | null;
  isSaved: boolean;
  isDirect: boolean;
  partnerUserId: string | null;
  memberCount: number;
  isOnline: boolean;
  isTyping: boolean;
  isEncrypted: boolean;
  lastMessageOwn?: boolean;
  lastMessageStatus?: OutgoingMessageStatus | null;
}

export interface InviteListItem {
  roomId: string;
  name: string;
  inviterId: string;
  inviterName: string;
  isDirect: boolean;
  avatarMxc: string | null;
}

export interface RoomsAndInvitesSnapshot {
  savedRoom: ChatListItem | null;
  chats: ChatListItem[];
  invites: InviteListItem[];
}

// Per-client promise lock prevents parallel duplicate "Избранное" creation
const savedRoomLocks = new WeakMap<MatrixClient, Promise<Room>>();

export function getServerNameForClient(client: MatrixClient): string {
  const myUserId = client.getUserId();
  if (myUserId) {
    const colonIdx = myUserId.indexOf(':');
    if (colonIdx !== -1 && colonIdx + 1 < myUserId.length) {
      return myUserId.slice(colonIdx + 1);
    }
  }
  return config.serverName;
}

export function normalizeMatrixUserId(
  rawInput: string,
  serverName = config.serverName,
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('@')) {
    return trimmed.includes(':') ? trimmed : `${trimmed}:${serverName}`;
  }
  if (trimmed.includes(':')) {
    return `@${trimmed}`;
  }
  return `@${trimmed}:${serverName}`;
}

function getDirectRoomIdsSet(client: MatrixClient): Set<string> {
  const set = new Set<string>();
  const directEvent = client.getAccountData(EventType.Direct);
  const content = directEvent?.getContent() as Record<string, unknown> | undefined;
  if (!content) return set;

  for (const roomIds of Object.values(content)) {
    if (Array.isArray(roomIds)) {
      for (const id of roomIds) {
        if (typeof id === 'string') {
          set.add(id);
        }
      }
    }
  }
  return set;
}

/**
 * Idempotently returns or creates the user's encrypted "Избранное" (Saved Messages) room.
 * Protected by a per-client promise lock against concurrent calls.
 */
export function ensureSavedMessagesRoom(client: MatrixClient): Promise<Room> {
  const existingLock = savedRoomLocks.get(client);
  if (existingLock) {
    return existingLock;
  }

  const task = (async (): Promise<Room> => {
    const accountDataEvent = client.getAccountData(SAVED_MESSAGES_EVENT_TYPE);
    const savedContent = accountDataEvent?.getContent() as
      | { room_id?: unknown }
      | undefined;
    const storedRoomId =
      typeof savedContent?.room_id === 'string' ? savedContent.room_id : null;

    if (storedRoomId) {
      const existing = client.getRoom(storedRoomId);
      if (existing && existing.getMyMembership() === KnownMembership.Join) {
        return existing;
      }
    }

    const myUserId = client.getUserId();
    const joinedRooms = client
      .getRooms()
      .filter((r) => r.getMyMembership() === KnownMembership.Join);

    // Reuse an existing single-member room named "Избранное" if account_data was missing
    const candidate = joinedRooms.find((room) => {
      const members = room.getMembers();
      const nonSelfMembers = members.filter(
        (m) =>
          m.userId !== myUserId &&
          (m.membership === KnownMembership.Join ||
            m.membership === KnownMembership.Invite),
      );
      return (
        nonSelfMembers.length === 0 &&
        room.name.trim().toLowerCase() === SAVED_MESSAGES_ROOM_NAME.toLowerCase()
      );
    });

    if (candidate) {
      await client
        .setAccountData(SAVED_MESSAGES_EVENT_TYPE, { room_id: candidate.roomId })
        .catch(() => {});
      return candidate;
    }

    const created = await client.createRoom({
      visibility: Visibility.Private,
      preset: Preset.PrivateChat,
      name: SAVED_MESSAGES_ROOM_NAME,
      initial_state: [
        {
          type: EventType.RoomEncryption,
          state_key: '',
          content: { algorithm: 'm.megolm.v1.aes-sha2' },
        },
      ],
    });

    await client
      .setAccountData(SAVED_MESSAGES_EVENT_TYPE, { room_id: created.room_id })
      .catch(() => {});

    const room = client.getRoom(created.room_id);
    if (room) {
      return room;
    }

    // Wait briefly if sync hasn't added the room to store yet
    return new Promise<Room>((resolve, reject) => {
      let attempts = 0;
      const poll = () => {
        const found = client.getRoom(created.room_id);
        if (found) {
          resolve(found);
          return;
        }
        attempts += 1;
        if (attempts >= 20) {
          reject(new Error('Комната «Избранное» создана, но ещё не синхронизирована'));
          return;
        }
        setTimeout(poll, 100);
      };
      poll();
    });
  })();

  savedRoomLocks.set(client, task);
  void task.finally(() => {
    if (savedRoomLocks.get(client) === task) {
      savedRoomLocks.delete(client);
    }
  });

  return task;
}

async function addRoomToDirectAccountData(
  client: MatrixClient,
  targetUserId: string,
  roomId: string,
): Promise<void> {
  const existingEvent = client.getAccountData(EventType.Direct);
  const current = (existingEvent?.getContent() ?? {}) as Record<string, string[]>;
  const next: Record<string, string[]> = {};
  for (const [uid, ids] of Object.entries(current)) {
    if (Array.isArray(ids)) {
      next[uid] = [...ids];
    }
  }
  const userRooms = next[targetUserId] ?? [];
  if (!userRooms.includes(roomId)) {
    next[targetUserId] = [...userRooms, roomId];
  }
  await client.setAccountData(EventType.Direct, next);
}

/**
 * Finds an existing DM with `rawUsername` or creates a new private E2EE DM room
 * (with `m.room.encryption` in `initial_state` BEFORE the first message).
 */
export async function createDirectRoom(
  client: MatrixClient,
  rawUsername: string,
): Promise<string> {
  const serverName = getServerNameForClient(client);
  const targetUserId = normalizeMatrixUserId(rawUsername, serverName);
  const myUserId = client.getUserId();

  if (!targetUserId || !targetUserId.startsWith('@') || !targetUserId.includes(':')) {
    throw new Error('Введите корректный логин собеседника');
  }
  if (!targetUserId.endsWith(`:${serverName}`)) {
    throw new Error(
      `Можно приглашать только пользователей сервера ${serverName}`,
    );
  }
  if (targetUserId === myUserId) {
    throw new Error('Для заметок себе используйте чат «Избранное»');
  }

  // Reuse existing DM if already joined
  const directSet = getDirectRoomIdsSet(client);
  const existing = client.getRooms().find((room) => {
    if (room.getMyMembership() !== KnownMembership.Join) return false;
    const activeMembers = room
      .getMembers()
      .filter(
        (m) =>
          m.membership === KnownMembership.Join ||
          m.membership === KnownMembership.Invite,
      );
    const hasTarget = activeMembers.some((m) => m.userId === targetUserId);
    if (!hasTarget) return false;
    return directSet.has(room.roomId) || activeMembers.length === 2;
  });

  if (existing) {
    return existing.roomId;
  }

  const created = await client.createRoom({
    visibility: Visibility.Private,
    preset: Preset.TrustedPrivateChat,
    is_direct: true,
    invite: [targetUserId],
    initial_state: [
      {
        type: EventType.RoomEncryption,
        state_key: '',
        content: { algorithm: 'm.megolm.v1.aes-sha2' },
      },
    ],
  });

  await addRoomToDirectAccountData(client, targetUserId, created.room_id).catch(
    () => {},
  );

  return created.room_id;
}

/**
 * Creates a private E2EE group room with `m.room.encryption` in `initial_state`
 * and invites the specified users.
 */
export async function createGroupRoom(
  client: MatrixClient,
  rawName: string,
  rawUsernames: readonly string[],
): Promise<string> {
  const name = rawName.trim();
  if (!name) {
    throw new Error('Введите название группы');
  }

  const serverName = getServerNameForClient(client);
  const myUserId = client.getUserId();
  const inviteSet = new Set<string>();
  for (const raw of rawUsernames) {
    const normalized = normalizeMatrixUserId(raw, serverName);
    if (!normalized) continue;
    if (!normalized.endsWith(`:${serverName}`)) {
      throw new Error(
        `Можно приглашать только пользователей сервера ${serverName}`,
      );
    }
    if (normalized !== myUserId) {
      inviteSet.add(normalized);
    }
  }

  const created = await client.createRoom({
    visibility: Visibility.Private,
    preset: Preset.PrivateChat,
    name,
    invite: Array.from(inviteSet),
    initial_state: [
      {
        type: EventType.RoomEncryption,
        state_key: '',
        content: { algorithm: 'm.megolm.v1.aes-sha2' },
      },
    ],
  });

  return created.room_id;
}

function formatEventPreview(
  event: MatrixEvent | undefined,
  myUserId?: string,
  room?: Room,
): string {
  if (!event) return 'Нет сообщений';
  if (event.isRedacted()) return 'Сообщение удалено';

  const type = event.getType();
  if (event.isDecryptionFailure() || type === EventType.RoomMessageEncrypted) {
    return 'Зашифрованное сообщение';
  }
  if (type === EventType.CallInvite) {
    const isOutgoing = Boolean(myUserId && event.getSender() === myUserId);
    const callId = (event.getContent() as { call_id?: string })?.call_id;
    if (callId && room) {
      const timeline = room.getLiveTimeline().getEvents();
      const hasAnswer = timeline.some(
        (e) =>
          e.getType() === EventType.CallAnswer &&
          (e.getContent() as { call_id?: string })?.call_id === callId,
      );
      if (!hasAnswer) {
        return isOutgoing ? '📞 Исходящий звонок' : '📞 Пропущенный звонок';
      }
    }
    return isOutgoing ? '📞 Исходящий звонок' : '📞 Входящий звонок';
  }
  if (type !== EventType.RoomMessage) {
    return '';
  }

  const content = event.getContent() as {
    msgtype?: string;
    body?: unknown;
    filename?: unknown;
    'org.matrix.msc3245.voice'?: unknown;
    'm.new_content'?: { body?: unknown };
  };
  const body =
    typeof content['m.new_content']?.body === 'string'
      ? content['m.new_content'].body
      : typeof content.body === 'string'
        ? content.body
        : '';

  if (content.msgtype === MsgType.Image) {
    return '📷 Фото';
  }
  if (
    content.msgtype === MsgType.Audio ||
    content['org.matrix.msc3245.voice'] !== undefined
  ) {
    return '🎤 Голосовое';
  }
  if (content.msgtype === MsgType.File) {
    const filename =
      typeof content.filename === 'string' && content.filename
        ? content.filename
        : body || 'Файл';
    return `📎 ${filename}`;
  }

  return body.replace(/\s+/g, ' ').trim() || 'Сообщение';
}

function getLatestPreviewEvent(room: Room): MatrixEvent | undefined {
  const timeline = room.getLiveTimeline().getEvents();
  for (let i = timeline.length - 1; i >= 0; i -= 1) {
    const ev = timeline[i];
    if (!ev) continue;
    const type = ev.getType();
    if (
      type !== EventType.RoomMessage &&
      type !== EventType.RoomMessageEncrypted &&
      type !== EventType.CallInvite
    ) {
      continue;
    }
    // Skip replacement events in preview if original is shown, or use replacement text
    const rel = ev.getContent()?.['m.relates_to'] as
      | { rel_type?: string }
      | undefined;
    if (rel?.rel_type === 'm.replace') {
      continue;
    }
    return ev;
  }
  return undefined;
}

function formatUserDisplayName(
  client: MatrixClient,
  room: Room,
  userId: string,
): string {
  const member = room.getMember(userId);
  if (member?.rawDisplayName && member.rawDisplayName !== userId) {
    return member.rawDisplayName;
  }
  const user = client.getUser(userId);
  if (user?.displayName && user.displayName !== userId) {
    return user.displayName;
  }
  return userId.replace(/^@/, '').split(':')[0] || userId;
}

function getRoomPartnerId(room: Room, myUserId: string): string | null {
  const activeOther = room
    .getMembers()
    .find(
      (m) =>
        m.userId !== myUserId &&
        (m.membership === KnownMembership.Join ||
          m.membership === KnownMembership.Invite),
    );
  if (activeOther) return activeOther.userId;

  const guessed = room.guessDMUserId();
  if (guessed && guessed !== myUserId) return guessed;
  return null;
}

function computeRoomUnreadCount(room: Room, myUserId: string): number {
  const sdkCount =
    typeof room.getUnreadNotificationCount === 'function'
      ? room.getUnreadNotificationCount()
      : 0;
  if (sdkCount > 0) return sdkCount;

  const events = room.getLiveTimeline().getEvents();
  const answeredCallIds = new Set<string>();
  for (const ev of events) {
    if (ev.getType() === EventType.CallAnswer) {
      const cid = (ev.getContent() as { call_id?: string })?.call_id;
      if (cid) answeredCallIds.add(cid);
    }
  }
  let count = 0;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i];
    if (!ev) continue;
    const type = ev.getType();
    const isMissedCall =
      type === EventType.CallInvite &&
      ev.getSender() !== myUserId &&
      !answeredCallIds.has(
        ((ev.getContent() as { call_id?: string })?.call_id) ?? '',
      );
    if (
      type !== EventType.RoomMessage &&
      type !== EventType.RoomMessageEncrypted &&
      !isMissedCall
    ) {
      continue;
    }
    if (ev.getSender() === myUserId) continue;
    const evId = ev.getId();
    if (evId && room.hasUserReadEvent(myUserId, evId)) {
      break;
    }
    count += 1;
  }
  return count;
}

function computeRoomMentionCount(room: Room): number {
  if (typeof room.getUnreadNotificationCount !== 'function') return 0;
  try {
    return room.getUnreadNotificationCount(NotificationCountType.Highlight) || 0;
  } catch {
    return 0;
  }
}

function isRoomMarkedUnread(room: Room): boolean {
  if (typeof room.getAccountData !== 'function') return false;
  try {
    const ev =
      room.getAccountData('m.marked_unread') ??
      room.getAccountData('com.famedly.marked_unread');
    const content = ev?.getContent() as { unread?: unknown } | undefined;
    return content?.unread === true;
  } catch {
    return false;
  }
}

function getFirstWordName(fullName: string): string {
  const trimmed = fullName.trim();
  const spaceIdx = trimmed.indexOf(' ');
  return spaceIdx > 0 ? trimmed.slice(0, spaceIdx) : trimmed;
}

/**
 * Splits rooms into:
 * - `savedRoom` (pinned first)
 * - `chats` (DMs + groups sorted by `lastMessageTs` descending)
 * - `invites` (strictly filtered to inviters on the SAME homeserver `server_name`)
 */
export function listRoomsAndInvites(
  client: MatrixClient,
  savedRoomId: string | null,
): RoomsAndInvitesSnapshot {
  const myUserId = client.getUserId() ?? '';
  const expectedServer = getServerNameForClient(client);
  const directSet = getDirectRoomIdsSet(client);

  let savedRoom: ChatListItem | null = null;
  const chats: ChatListItem[] = [];
  const invites: InviteListItem[] = [];

  for (const room of client.getRooms()) {
    const membership = room.getMyMembership();

    if (membership === KnownMembership.Invite) {
      const dmInviter = room.getDMInviter();
      const myMemberEvent =
        room.getMember(myUserId)?.events?.member ??
        room.currentState?.getStateEvents(EventType.RoomMember, myUserId) ??
        null;
      const inviterId = dmInviter ?? myMemberEvent?.getSender() ?? '';

      if (
        !inviterId ||
        inviterId === myUserId ||
        !inviterId.endsWith(`:${expectedServer}`)
      ) {
        // Security: reject invites from foreign servers or unknown inviters
        continue;
      }

      const inviterName = formatUserDisplayName(client, room, inviterId);
      const isDirect = Boolean(dmInviter);
      invites.push({
        roomId: room.roomId,
        name:
          room.name && room.name !== 'Empty room' && !isDirect
            ? room.name
            : inviterName,
        inviterId,
        inviterName,
        isDirect,
        avatarMxc:
          typeof room.getMxcAvatarUrl === 'function'
            ? room.getMxcAvatarUrl()
            : null,
      });
      continue;
    }

    if (membership !== KnownMembership.Join) {
      continue;
    }

    const isSaved = Boolean(savedRoomId && room.roomId === savedRoomId);
    const activeMembers = room
      .getMembers()
      .filter(
        (m) =>
          m.membership === KnownMembership.Join ||
          m.membership === KnownMembership.Invite,
      );
    const memberCount = Math.max(1, activeMembers.length);
    const isDirect =
      !isSaved && (directSet.has(room.roomId) || memberCount === 2);
    const partnerUserId = isDirect ? getRoomPartnerId(room, myUserId) : null;

    const latestEvent = getLatestPreviewEvent(room);
    const lastMessageTs =
      latestEvent?.getTs() ??
      (typeof room.getLastActiveTimestamp === 'function'
        ? room.getLastActiveTimestamp()
        : 0) ??
      0;

    const lastMessageOwn = Boolean(
      latestEvent && latestEvent.getSender() === myUserId,
    );
    let lastMessageStatus: OutgoingMessageStatus | null = null;
    if (latestEvent && lastMessageOwn && !isSaved) {
      const evId = latestEvent.getId();
      let isReadByOthers = false;
      if (evId && !evId.startsWith('~')) {
        if (partnerUserId) {
          isReadByOthers = room.hasUserReadEvent(partnerUserId, evId);
        } else {
          isReadByOthers = room
            .getJoinedMembers()
            .some(
              (m) => m.userId !== myUserId && room.hasUserReadEvent(m.userId, evId),
            );
        }
      }
      lastMessageStatus = computeMessageStatus({
        isOwn: true,
        sdkStatus: latestEvent.status,
        isReadByPartner: isReadByOthers,
      });
    }

    let avatarMxc =
      typeof room.getMxcAvatarUrl === 'function' ? room.getMxcAvatarUrl() : null;
    if (!avatarMxc && partnerUserId) {
      const partnerMember = room.getMember(partnerUserId);
      const memberMxc =
        typeof partnerMember?.getMxcAvatarUrl === 'function'
          ? partnerMember.getMxcAvatarUrl()
          : undefined;
      const userMxc = client.getUser(partnerUserId)?.avatarUrl;
      avatarMxc = memberMxc || userMxc || null;
    }

    const partnerUser = partnerUserId ? client.getUser(partnerUserId) : null;
    const isOnline = Boolean(
      partnerUser &&
        (partnerUser.currentlyActive || partnerUser.presence === 'online'),
    );

    const typingMembers = activeMembers.filter(
      (m) => m.userId !== myUserId && m.typing,
    );
    const isTyping = typingMembers.length > 0;
    const typingLabel = isTyping
      ? formatTypingLabel(
          typingMembers.map((m) =>
            getFirstWordName(formatUserDisplayName(client, room, m.userId)),
          ),
          isDirect,
        )
      : null;

    const isEncrypted = Boolean(
      room.currentState?.getStateEvents(EventType.RoomEncryption, ''),
    );

    let name = room.name || 'Чат';
    if (isSaved) {
      name = SAVED_MESSAGES_ROOM_NAME;
    } else if (isDirect && partnerUserId) {
      name = formatUserDisplayName(client, room, partnerUserId);
    }

    let lastMessageSender: string | null = null;
    if (!isDirect && !isSaved && latestEvent && !isTyping) {
      const senderId = latestEvent.getSender();
      if (senderId) {
        lastMessageSender =
          senderId === myUserId
            ? 'Вы'
            : getFirstWordName(formatUserDisplayName(client, room, senderId));
      }
    }

    const item: ChatListItem = {
      roomId: room.roomId,
      name,
      avatarMxc: isSaved ? null : avatarMxc,
      lastMessagePreview: typingLabel ?? formatEventPreview(latestEvent, myUserId, room),
      lastMessageTs,
      unreadCount: isSaved ? 0 : computeRoomUnreadCount(room, myUserId),
      mentionCount: isSaved ? 0 : computeRoomMentionCount(room),
      markedUnread: isSaved ? false : isRoomMarkedUnread(room),
      lastMessageSender,
      isSaved,
      isDirect,
      partnerUserId,
      memberCount,
      isOnline,
      isTyping,
      isEncrypted,
      lastMessageOwn,
      lastMessageStatus,
    };

    if (isSaved) {
      savedRoom = item;
    } else {
      chats.push(item);
    }
  }

  chats.sort((a, b) => b.lastMessageTs - a.lastMessageTs);
  invites.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

  return { savedRoom, chats, invites };
}
