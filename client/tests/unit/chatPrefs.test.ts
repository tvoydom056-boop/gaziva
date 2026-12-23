import { describe, expect, it } from 'vitest';
import {
  computeFolderBadges,
  EMPTY_CHAT_PREFS,
  filterChatsByFolder,
  isRoomMuted,
  isRoomPinned,
  sortChatsWithPrefs,
  toggleMutedRoom,
  togglePinnedRoom,
} from '../../src/lib/chatPrefs';
import type { ChatListItem } from '../../src/matrix/rooms';

function makeItem(overrides: Partial<ChatListItem> & { roomId: string }): ChatListItem {
  return {
    name: 'Чат',
    avatarMxc: null,
    lastMessagePreview: 'Привет',
    lastMessageTs: 1_000,
    unreadCount: 0,
    isSaved: false,
    isDirect: true,
    partnerUserId: '@user:chat.gaziva.ru',
    memberCount: 2,
    isOnline: false,
    isTyping: false,
    isEncrypted: true,
    ...overrides,
  };
}

describe('chatPrefs (folders, badges, Pin & Mute, sorting)', () => {
  const saved = makeItem({
    roomId: '!saved',
    name: 'Избранное',
    isSaved: true,
    isDirect: false,
    partnerUserId: null,
    lastMessageTs: 100,
    unreadCount: 0,
  });
  const dmOldPinned = makeItem({
    roomId: '!dm-old',
    name: 'Анна',
    isDirect: true,
    lastMessageTs: 2_000,
    unreadCount: 3,
  });
  const dmNew = makeItem({
    roomId: '!dm-new',
    name: 'Пётр',
    isDirect: true,
    lastMessageTs: 9_000,
    unreadCount: 0,
  });
  const groupMuted = makeItem({
    roomId: '!grp-1',
    name: 'Семья',
    isDirect: false,
    partnerUserId: null,
    memberCount: 4,
    lastMessageTs: 5_000,
    unreadCount: 4,
  });

  it('toggles pinned and muted rooms immutably', () => {
    let prefs = EMPTY_CHAT_PREFS;
    prefs = togglePinnedRoom(prefs, '!dm-old');
    expect(isRoomPinned(prefs, '!dm-old')).toBe(true);
    prefs = togglePinnedRoom(prefs, '!dm-old');
    expect(isRoomPinned(prefs, '!dm-old')).toBe(false);

    prefs = toggleMutedRoom(prefs, '!grp-1');
    expect(isRoomMuted(prefs, '!grp-1')).toBe(true);
    prefs = toggleMutedRoom(prefs, '!grp-1');
    expect(isRoomMuted(prefs, '!grp-1')).toBe(false);
  });

  it('sorts Saved Messages first, then Pinned by lastMessageTs desc, then regular by lastMessageTs desc', () => {
    const prefs = {
      pinnedRoomIds: ['!dm-old'],
      mutedRoomIds: [],
    };
    const sorted = sortChatsWithPrefs(
      saved,
      [dmOldPinned, groupMuted, dmNew],
      prefs,
    );

    expect(sorted.map((c) => c.roomId)).toEqual([
      '!saved',
      '!dm-old',
      '!dm-new',
      '!grp-1',
    ]);
  });

  it('filters chats by folder (all / direct / groups / unread)', () => {
    const all = [saved, dmOldPinned, dmNew, groupMuted];

    expect(filterChatsByFolder(all, 'all').map((c) => c.roomId)).toEqual([
      '!saved',
      '!dm-old',
      '!dm-new',
      '!grp-1',
    ]);
    expect(filterChatsByFolder(all, 'direct').map((c) => c.roomId)).toEqual([
      '!dm-old',
      '!dm-new',
    ]);
    expect(filterChatsByFolder(all, 'groups').map((c) => c.roomId)).toEqual([
      '!grp-1',
    ]);
    expect(filterChatsByFolder(all, 'unread').map((c) => c.roomId)).toEqual([
      '!dm-old',
      '!grp-1',
    ]);
  });

  it('computes folder badges and marks allMuted when every unread chat in folder is muted', () => {
    const all = [saved, dmOldPinned, dmNew, groupMuted];
    const prefs = {
      pinnedRoomIds: [],
      mutedRoomIds: ['!grp-1'],
    };

    const badges = computeFolderBadges(all, prefs);
    expect(badges.all).toEqual({ count: 7, allMuted: false });
    expect(badges.direct).toEqual({ count: 3, allMuted: false });
    expect(badges.groups).toEqual({ count: 4, allMuted: true });
    expect(badges.unread).toEqual({ count: 7, allMuted: false });

    // If all unread chats are muted, allMuted becomes true everywhere
    const allMutedBadges = computeFolderBadges(all, {
      pinnedRoomIds: [],
      mutedRoomIds: ['!grp-1', '!dm-old'],
    });
    expect(allMutedBadges.all).toEqual({ count: 7, allMuted: true });
    expect(allMutedBadges.unread).toEqual({ count: 7, allMuted: true });
  });
});
