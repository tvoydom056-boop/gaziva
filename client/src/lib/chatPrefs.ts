import type { ChatListItem } from '../matrix/rooms';

export type ChatFolder = 'all' | 'direct' | 'groups' | 'unread';

export interface ChatPrefs {
  pinnedRoomIds: string[];
  mutedRoomIds: string[];
}

export interface FolderBadgeInfo {
  count: number;
  allMuted: boolean;
}

export type FolderBadgesMap = Record<ChatFolder, FolderBadgeInfo>;

const PREFS_STORAGE_KEY = 'gaziva:chat-prefs';

export const EMPTY_CHAT_PREFS: ChatPrefs = {
  pinnedRoomIds: [],
  mutedRoomIds: [],
};

function uniqueStrings(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.length > 0 && !seen.has(item)) {
      seen.add(item);
      out.push(item);
    }
  }
  return out;
}

export function loadChatPrefs(): ChatPrefs {
  try {
    const raw = window.localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { pinnedRoomIds: [], mutedRoomIds: [] };
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return { pinnedRoomIds: [], mutedRoomIds: [] };
    }
    const obj = parsed as { pinnedRoomIds?: unknown; mutedRoomIds?: unknown };
    return {
      pinnedRoomIds: uniqueStrings(obj.pinnedRoomIds),
      mutedRoomIds: uniqueStrings(obj.mutedRoomIds),
    };
  } catch {
    return { pinnedRoomIds: [], mutedRoomIds: [] };
  }
}

export function saveChatPrefs(prefs: ChatPrefs): void {
  try {
    window.localStorage.setItem(
      PREFS_STORAGE_KEY,
      JSON.stringify({
        pinnedRoomIds: uniqueStrings(prefs.pinnedRoomIds),
        mutedRoomIds: uniqueStrings(prefs.mutedRoomIds),
      }),
    );
  } catch {
    // ignore storage failures
  }
}

export function isRoomPinned(prefs: ChatPrefs, roomId: string): boolean {
  return prefs.pinnedRoomIds.includes(roomId);
}

export function isRoomMuted(prefs: ChatPrefs, roomId: string): boolean {
  return prefs.mutedRoomIds.includes(roomId);
}

export function togglePinnedRoom(prefs: ChatPrefs, roomId: string): ChatPrefs {
  const exists = prefs.pinnedRoomIds.includes(roomId);
  return {
    ...prefs,
    pinnedRoomIds: exists
      ? prefs.pinnedRoomIds.filter((id) => id !== roomId)
      : [...prefs.pinnedRoomIds, roomId],
  };
}

export function toggleMutedRoom(prefs: ChatPrefs, roomId: string): ChatPrefs {
  const exists = prefs.mutedRoomIds.includes(roomId);
  return {
    ...prefs,
    mutedRoomIds: exists
      ? prefs.mutedRoomIds.filter((id) => id !== roomId)
      : [...prefs.mutedRoomIds, roomId],
  };
}

/**
 * Sorts chats in Telegram-style order:
 * 1. Saved Messages ("Избранное") always first (if present)
 * 2. Pinned chats (by lastMessageTs desc)
 * 3. Remaining chats (by lastMessageTs desc)
 */
export function sortChatsWithPrefs(
  savedRoom: ChatListItem | null,
  chats: readonly ChatListItem[],
  prefs: ChatPrefs,
): ChatListItem[] {
  const pinnedSet = new Set(prefs.pinnedRoomIds);
  const pinned: ChatListItem[] = [];
  const regular: ChatListItem[] = [];

  for (const chat of chats) {
    if (chat.isSaved) continue;
    if (pinnedSet.has(chat.roomId)) {
      pinned.push(chat);
    } else {
      regular.push(chat);
    }
  }

  pinned.sort((a, b) => b.lastMessageTs - a.lastMessageTs);
  regular.sort((a, b) => b.lastMessageTs - a.lastMessageTs);

  const combined: ChatListItem[] = [];
  if (savedRoom) {
    combined.push(savedRoom);
  }
  combined.push(...pinned, ...regular);
  return combined;
}

export function filterChatsByFolder(
  items: readonly ChatListItem[],
  folder: ChatFolder,
): ChatListItem[] {
  switch (folder) {
    case 'all':
      return [...items];
    case 'direct':
      return items.filter((item) => item.isDirect && !item.isSaved);
    case 'groups':
      return items.filter((item) => !item.isDirect && !item.isSaved);
    case 'unread':
      return items.filter((item) => item.unreadCount > 0 || Boolean(item.markedUnread));
  }
}

export function computeFolderBadges(
  items: readonly ChatListItem[],
  isMuted: (roomId: string) => boolean,
): FolderBadgesMap {
  const computeFor = (subset: readonly ChatListItem[]): FolderBadgeInfo => {
    let count = 0;
    let hasUnmutedUnread = false;
    for (const item of subset) {
      const isUnread = item.unreadCount > 0 || Boolean(item.markedUnread);
      if (isUnread) {
        count += item.unreadCount > 0 ? item.unreadCount : 1;
        if (!isMuted(item.roomId)) {
          hasUnmutedUnread = true;
        }
      }
    }
    return {
      count,
      allMuted: count > 0 && !hasUnmutedUnread,
    };
  };

  return {
    all: computeFor(filterChatsByFolder(items, 'all')),
    direct: computeFor(filterChatsByFolder(items, 'direct')),
    groups: computeFor(filterChatsByFolder(items, 'groups')),
    unread: computeFor(filterChatsByFolder(items, 'unread')),
  };
}
