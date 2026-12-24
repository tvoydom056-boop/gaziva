import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClientEvent,
  MatrixEventEvent,
  RoomEvent,
  RoomMemberEvent,
  UserEvent,
  type MatrixClient,
  type Room,
} from 'matrix-js-sdk';
import {
  getNotificationPrefs,
  isRoomMutedNow,
} from '../lib/notificationPrefs';
import {
  createDirectRoom,
  createGroupRoom,
  ensureSavedMessagesRoom,
  listRoomsAndInvites,
  type ChatListItem,
  type InviteListItem,
} from '../matrix/rooms';

export interface UseRoomsResult {
  savedRoom: ChatListItem | null;
  savedRoomId: string | null;
  chats: ChatListItem[];
  invites: InviteListItem[];
  totalUnread: number;
  acceptInvite: (roomId: string) => Promise<Room | null>;
  declineInvite: (roomId: string) => Promise<void>;
  startDirectChat: (username: string) => Promise<string>;
  startGroupChat: (name: string, usernames: string[]) => Promise<string>;
  refresh: () => void;
}

export function useRooms(client: MatrixClient | null): UseRoomsResult {
  const [savedRoomId, setSavedRoomId] = useState<string | null>(null);
  const savedRoomIdRef = useRef<string | null>(null);
  const [savedRoom, setSavedRoom] = useState<ChatListItem | null>(null);
  const [chats, setChats] = useState<ChatListItem[]>([]);
  const [invites, setInvites] = useState<InviteListItem[]>([]);

  const refresh = useCallback(
    (overrideSavedId?: string | null) => {
      if (!client) {
        setSavedRoom(null);
        setChats([]);
        setInvites([]);
        return;
      }
      const effectiveSavedId =
        overrideSavedId !== undefined ? overrideSavedId : savedRoomIdRef.current;
      const snapshot = listRoomsAndInvites(client, effectiveSavedId);
      setSavedRoom(snapshot.savedRoom);
      setChats(snapshot.chats);
      setInvites(snapshot.invites);

      const notifPrefs = getNotificationPrefs();
      const unreadTotal = snapshot.chats.reduce((acc, chat) => {
        if (!notifPrefs.badgeIncludeMuted && isRoomMutedNow(notifPrefs, chat.roomId)) {
          return acc;
        }
        return acc + chat.unreadCount;
      }, 0);
      document.title = unreadTotal > 0 ? `(${unreadTotal}) Gaziva` : 'Gaziva';
      if (unreadTotal > 0 && typeof navigator.setAppBadge === 'function') {
        void navigator.setAppBadge(unreadTotal).catch(() => {});
      } else if (
        unreadTotal === 0 &&
        typeof navigator.clearAppBadge === 'function'
      ) {
        void navigator.clearAppBadge().catch(() => {});
      }
    },
    [client],
  );

  // Ensure Saved Messages room exists once per client instance
  useEffect(() => {
    if (!client) {
      savedRoomIdRef.current = null;
      setSavedRoomId(null);
      return;
    }

    let cancelled = false;
    void ensureSavedMessagesRoom(client)
      .then((room) => {
        if (cancelled) return;
        savedRoomIdRef.current = room.roomId;
        setSavedRoomId(room.roomId);
        refresh(room.roomId);
      })
      .catch(() => {
        if (!cancelled) {
          refresh(null);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [client, refresh]);

  // Subscribe cleanly to room list mutations
  useEffect(() => {
    if (!client) return;
    refresh();

    const onUpdate = () => refresh();

    client.on(ClientEvent.Room, onUpdate);
    client.on(ClientEvent.AccountData, onUpdate);
    client.on(RoomEvent.AccountData, onUpdate);
    client.on(RoomEvent.Timeline, onUpdate);
    client.on(RoomEvent.LocalEchoUpdated, onUpdate);
    client.on(RoomEvent.MyMembership, onUpdate);
    client.on(RoomEvent.Name, onUpdate);
    client.on(RoomEvent.Receipt, onUpdate);
    client.on(RoomMemberEvent.Typing, onUpdate);
    client.on(RoomMemberEvent.Membership, onUpdate);
    client.on(MatrixEventEvent.Decrypted, onUpdate);
    client.on(UserEvent.Presence, onUpdate);
    client.on(UserEvent.CurrentlyActive, onUpdate);
    client.on(UserEvent.DisplayName, onUpdate);

    return () => {
      client.off(ClientEvent.Room, onUpdate);
      client.off(ClientEvent.AccountData, onUpdate);
      client.off(RoomEvent.AccountData, onUpdate);
      client.off(RoomEvent.Timeline, onUpdate);
      client.off(RoomEvent.LocalEchoUpdated, onUpdate);
      client.off(RoomEvent.MyMembership, onUpdate);
      client.off(RoomEvent.Name, onUpdate);
      client.off(RoomEvent.Receipt, onUpdate);
      client.off(RoomMemberEvent.Typing, onUpdate);
      client.off(RoomMemberEvent.Membership, onUpdate);
      client.off(MatrixEventEvent.Decrypted, onUpdate);
      client.off(UserEvent.Presence, onUpdate);
      client.off(UserEvent.CurrentlyActive, onUpdate);
      client.off(UserEvent.DisplayName, onUpdate);
    };
  }, [client, refresh]);

  const acceptInvite = useCallback(
    async (roomId: string): Promise<Room | null> => {
      if (!client) return null;
      await client.joinRoom(roomId);
      refresh();
      return client.getRoom(roomId);
    },
    [client, refresh],
  );

  const declineInvite = useCallback(
    async (roomId: string): Promise<void> => {
      if (!client) return;
      await client.leave(roomId);
      refresh();
    },
    [client, refresh],
  );

  const startDirectChat = useCallback(
    async (username: string): Promise<string> => {
      if (!client) throw new Error('Клиент не инициализирован');
      const roomId = await createDirectRoom(client, username);
      refresh();
      return roomId;
    },
    [client, refresh],
  );

  const startGroupChat = useCallback(
    async (name: string, usernames: string[]): Promise<string> => {
      if (!client) throw new Error('Клиент не инициализирован');
      const roomId = await createGroupRoom(client, name, usernames);
      refresh();
      return roomId;
    },
    [client, refresh],
  );

  const totalUnread = chats.reduce((acc, c) => acc + c.unreadCount, 0);

  return {
    savedRoom,
    savedRoomId,
    chats,
    invites,
    totalUnread,
    acceptInvite,
    declineInvite,
    startDirectChat,
    startGroupChat,
    refresh,
  };
}
