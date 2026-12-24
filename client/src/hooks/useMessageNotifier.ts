import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ClientEvent,
  EventType,
  KnownMembership,
  MatrixEventEvent,
  MsgType,
  RoomEvent,
  SyncState,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  getNotificationPrefs,
  isDndNow,
  isRoomMutedNow,
  resolveMessageSoundId,
  type NotificationPrefs,
} from '../lib/notificationPrefs';
import { playThrottledMessageSound } from '../lib/soundEngine';
import { vibrateOnce } from '../lib/vibration';
import {
  CALL_RING_END_EVENT_TYPE,
  CALL_RING_EVENT_TYPE,
} from '../matrix/pushRules';

export interface InAppBannerData {
  id: string;
  roomId: string;
  title: string;
  senderName: string;
  preview: string;
  avatarId: string;
  avatarMxc: string | null;
  isGroup: boolean;
  isMention: boolean;
  timestamp: number;
}

export interface NotificationEventInput {
  eventId: string;
  roomId: string;
  roomName: string;
  senderId: string;
  senderName: string;
  senderAvatarMxc: string | null;
  body: string;
  isGroup: boolean;
  isSaved: boolean;
  isOwn: boolean;
  isRedacted: boolean;
  isEdit: boolean;
  isReaction: boolean;
  isCallEvent: boolean;
  isSilent: boolean;
  isMentioned: boolean;
  timestamp: number;
}

export interface NotificationDecisionContext {
  prefs: NotificationPrefs;
  activeRoomId: string | null;
  isTabVisible: boolean;
  now?: number;
}

export interface SystemNotificationAction {
  roomId: string;
  tag: string;
  body: string;
  silent: boolean;
  vibrate?: number[];
}

export interface NotificationDecision {
  soundId: string | null;
  volume: number;
  inChatQuiet: boolean;
  vibrate: boolean;
  banner: InAppBannerData | null;
  system: SystemNotificationAction | null;
}

/**
 * Pure notification decision function for live incoming messages.
 * Decides sound, in-app toast banner, vibration, and system notification.
 */
export function decideNotification(
  event: NotificationEventInput,
  ctx: NotificationDecisionContext,
): NotificationDecision | null {
  if (
    event.isOwn ||
    event.isRedacted ||
    event.isEdit ||
    event.isReaction ||
    event.isCallEvent ||
    event.isSaved
  ) {
    return null;
  }

  const now = ctx.now ?? Date.now();
  const { prefs, activeRoomId, isTabVisible } = ctx;
  const typePrefs = event.isGroup ? prefs.group : prefs.direct;

  // Mentions in groups punch through room mute (like Telegram)
  const roomMuted = isRoomMutedNow(prefs, event.roomId, now);
  if (roomMuted && !event.isMentioned) {
    return null;
  }

  if (!typePrefs.enabled && !event.isMentioned) {
    return null;
  }

  const dnd = isDndNow(prefs, now);
  if (dnd) {
    return null;
  }

  const rawSoundId = resolveMessageSoundId(prefs, event.roomId, event.isGroup);
  const soundId = rawSoundId && rawSoundId !== 'none' ? rawSoundId : null;
  const isCurrentRoom = activeRoomId === event.roomId;

  // Case 1: Active room & tab is visible -> subtle quiet in-chat sound only
  if (isTabVisible && isCurrentRoom) {
    if (!prefs.inChatSound || event.isSilent || !soundId) {
      return null;
    }
    return {
      soundId,
      volume: Math.max(0.05, prefs.volume * 0.45),
      inChatQuiet: true,
      vibrate: false,
      banner: null,
      system: null,
    };
  }

  // Case 2: Another room & tab is visible -> in-app banner + sound + vibration
  if (isTabVisible && !isCurrentRoom) {
    const canSound = prefs.inAppSound && !event.isSilent && Boolean(soundId);
    const previewText = typePrefs.preview
      ? event.body || 'Новое сообщение'
      : 'Новое сообщение';
    const banner: InAppBannerData | null = prefs.inAppBanner
      ? {
          id: event.eventId,
          roomId: event.roomId,
          title: event.isGroup ? event.roomName : event.senderName,
          senderName: event.senderName,
          preview: event.isGroup && typePrefs.preview
            ? `${event.senderName}: ${previewText}`
            : previewText,
          avatarId: event.isGroup ? event.roomId : event.senderId,
          avatarMxc: event.senderAvatarMxc,
          isGroup: event.isGroup,
          isMention: event.isMentioned,
          timestamp: event.timestamp,
        }
      : null;

    const shouldVibrate = prefs.vibrate && !event.isSilent;
    if (!canSound && !banner && !shouldVibrate) {
      return null;
    }

    return {
      soundId: canSound ? soundId : null,
      volume: prefs.volume,
      inChatQuiet: false,
      vibrate: shouldVibrate,
      banner,
      system: null,
    };
  }

  // Case 3: Tab is hidden -> background sound + system notification (strictly "Новое сообщение" on lock screen)
  const canSound = prefs.inAppSound && !event.isSilent && Boolean(soundId);
  return {
    soundId: canSound ? soundId : null,
    volume: prefs.volume,
    inChatQuiet: false,
    vibrate: false,
    banner: null,
    system: {
      roomId: event.roomId,
      tag: `room:${event.roomId}`,
      body: 'Новое сообщение',
      silent: event.isSilent,
      vibrate: prefs.vibrate && !event.isSilent ? [120] : undefined,
    },
  };
}

function isCallEventType(type: string): boolean {
  return (
    type.startsWith('m.call.') ||
    type === CALL_RING_EVENT_TYPE ||
    type === CALL_RING_END_EVENT_TYPE
  );
}

function formatMessageBodyForBanner(content: Record<string, unknown>): string {
  const msgtype = typeof content.msgtype === 'string' ? content.msgtype : 'm.text';
  if (msgtype === MsgType.Image) return '📷 Фото';
  if (
    msgtype === MsgType.Audio ||
    content['org.matrix.msc3245.voice'] !== undefined
  ) {
    return '🎤 Голосовое сообщение';
  }
  if (msgtype === MsgType.File) {
    const filename =
      typeof content.filename === 'string' && content.filename
        ? content.filename
        : 'Файл';
    return `📎 ${filename}`;
  }
  const body = typeof content.body === 'string' ? content.body.trim() : '';
  return body || 'Новое сообщение';
}

function isUserMentionedInEvent(
  content: Record<string, unknown>,
  myUserId: string,
  myLocalpart: string,
): boolean {
  const mentions = content['m.mentions'] as
    | { user_ids?: unknown; room?: unknown }
    | undefined;
  if (mentions && typeof mentions === 'object') {
    if (mentions.room === true) return true;
    if (Array.isArray(mentions.user_ids) && mentions.user_ids.includes(myUserId)) {
      return true;
    }
  }
  const body = typeof content.body === 'string' ? content.body : '';
  if (myLocalpart && body) {
    const escaped = myLocalpart.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,!?:;)])`, 'i');
    if (re.test(body)) return true;
  }
  return false;
}

function showSystemMessageNotification(action: SystemNotificationAction): void {
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') {
    return;
  }
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }
  const url = `/?room=${encodeURIComponent(action.roomId)}`;
  void navigator.serviceWorker.ready
    .then((reg) => {
      const opts: NotificationOptions & { renotify?: boolean; vibrate?: number[] } = {
        body: action.body,
        tag: action.tag,
        renotify: true,
        silent: action.silent,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: { url, roomId: action.roomId },
      };
      if (action.vibrate && !action.silent) {
        opts.vibrate = action.vibrate;
      }
      return reg.showNotification('Gaziva', opts);
    })
    .catch(() => {});
}

export interface UseMessageNotifierOptions {
  activeRoomId: string | null;
  savedRoomId: string | null;
}

export interface UseMessageNotifierResult {
  activeBanner: InAppBannerData | null;
  dismissBanner: () => void;
}

export function useMessageNotifier(
  client: MatrixClient | null,
  options: UseMessageNotifierOptions,
): UseMessageNotifierResult {
  const [activeBanner, setActiveBanner] = useState<InAppBannerData | null>(null);

  const activeRoomIdRef = useRef<string | null>(options.activeRoomId);
  const savedRoomIdRef = useRef<string | null>(options.savedRoomId);
  const readyForLiveRef = useRef(false);
  const seenEventIdsRef = useRef<Set<string>>(new Set());
  const bannerTimerRef = useRef<number | null>(null);

  useEffect(() => {
    activeRoomIdRef.current = options.activeRoomId;
    // Dismiss banner if user opened that room
    setActiveBanner((prev) =>
      prev && prev.roomId === options.activeRoomId ? null : prev,
    );
  }, [options.activeRoomId]);

  useEffect(() => {
    savedRoomIdRef.current = options.savedRoomId;
  }, [options.savedRoomId]);

  const dismissBanner = useCallback(() => {
    if (bannerTimerRef.current !== null) {
      window.clearTimeout(bannerTimerRef.current);
      bannerTimerRef.current = null;
    }
    setActiveBanner(null);
  }, []);

  useEffect(() => {
    if (!client) {
      readyForLiveRef.current = false;
      seenEventIdsRef.current.clear();
      return;
    }

    const syncState = client.getSyncState();
    readyForLiveRef.current =
      syncState === SyncState.Prepared || syncState === SyncState.Syncing;

    const myUserId = client.getUserId() ?? '';
    const myLocalpart = myUserId.replace(/^@/, '').split(':')[0] || '';
    const startedAt = Date.now();

    const onSync = (state: SyncState) => {
      if (state === SyncState.Prepared || state === SyncState.Syncing) {
        readyForLiveRef.current = true;
      }
    };

    const handleEvent = (event: MatrixEvent, room: Room | undefined) => {
      if (!readyForLiveRef.current) return;
      if (!room) return;

      const eventId = event.getId();
      if (!eventId || eventId.startsWith('~')) return;
      if (seenEventIdsRef.current.has(eventId)) return;

      const type = event.getType();
      // Wait for Decrypted event if still encrypted
      if (type === EventType.RoomMessageEncrypted) return;
      if (type !== EventType.RoomMessage) return;

      // Ignore historical events older than 2 minutes before session start
      const ts = event.getTs() || Date.now();
      if (ts < startedAt - 120_000) return;

      seenEventIdsRef.current.add(eventId);
      if (seenEventIdsRef.current.size > 400) {
        const first = seenEventIdsRef.current.values().next().value;
        if (first) seenEventIdsRef.current.delete(first);
      }

      const content = (event.getContent() ?? {}) as Record<string, unknown>;
      const rel = content['m.relates_to'] as { rel_type?: string } | undefined;
      const isEdit = rel?.rel_type === 'm.replace';
      const senderId = event.getSender() ?? '';
      const isSaved = Boolean(
        savedRoomIdRef.current && room.roomId === savedRoomIdRef.current,
      );

      const activeMembers = room
        .getMembers()
        .filter(
          (m) =>
            m.membership === KnownMembership.Join ||
            m.membership === KnownMembership.Invite,
        );
      const isGroup = !isSaved && activeMembers.length > 2;

      const member = room.getMember(senderId);
      const user = client.getUser(senderId);
      const senderName =
        (member?.rawDisplayName && member.rawDisplayName !== senderId
          ? member.rawDisplayName
          : null) ??
        (user?.displayName && user.displayName !== senderId
          ? user.displayName
          : null) ??
        (senderId.replace(/^@/, '').split(':')[0] || 'Собеседник');

      const senderAvatarMxc =
        (isGroup
          ? typeof room.getMxcAvatarUrl === 'function'
            ? room.getMxcAvatarUrl()
            : null
          : (typeof member?.getMxcAvatarUrl === 'function'
              ? member.getMxcAvatarUrl()
              : null) ?? user?.avatarUrl ?? null) ?? null;

      const input: NotificationEventInput = {
        eventId,
        roomId: room.roomId,
        roomName: room.name || senderName,
        senderId,
        senderName,
        senderAvatarMxc,
        body: formatMessageBodyForBanner(content),
        isGroup,
        isSaved,
        isOwn: senderId === myUserId,
        isRedacted: event.isRedacted(),
        isEdit,
        isReaction: false,
        isCallEvent: isCallEventType(type),
        isSilent: content['ru.gaziva.silent'] === true,
        isMentioned: isGroup && isUserMentionedInEvent(content, myUserId, myLocalpart),
        timestamp: ts,
      };

      const prefs = getNotificationPrefs();
      const decision = decideNotification(input, {
        prefs,
        activeRoomId: activeRoomIdRef.current,
        isTabVisible:
          typeof document !== 'undefined'
            ? document.visibilityState === 'visible'
            : true,
      });

      if (!decision) return;

      if (decision.soundId) {
        playThrottledMessageSound(decision.soundId, {
          volume: decision.volume,
          deviceId: prefs.outputDeviceId,
        });
      }

      if (decision.vibrate) {
        vibrateOnce('short');
      }

      if (decision.banner) {
        setActiveBanner(decision.banner);
        if (bannerTimerRef.current !== null) {
          window.clearTimeout(bannerTimerRef.current);
        }
        bannerTimerRef.current = window.setTimeout(() => {
          bannerTimerRef.current = null;
          setActiveBanner(null);
        }, 4000);
      }

      if (decision.system) {
        showSystemMessageNotification(decision.system);
      }
    };

    const onTimeline = (
      event: MatrixEvent,
      room: Room | undefined,
      toStartOfTimeline?: boolean,
      _removed?: boolean,
      data?: { liveEvent?: boolean },
    ) => {
      if (toStartOfTimeline) return;
      if (data && data.liveEvent === false) return;
      handleEvent(event, room);
    };

    const onDecrypted = (event: MatrixEvent) => {
      const rid = event.getRoomId();
      if (!rid) return;
      const room = client.getRoom(rid);
      if (!room) return;
      handleEvent(event, room);
    };

    client.on(ClientEvent.Sync, onSync);
    client.on(RoomEvent.Timeline, onTimeline);
    client.on(MatrixEventEvent.Decrypted, onDecrypted);

    return () => {
      client.off(ClientEvent.Sync, onSync);
      client.off(RoomEvent.Timeline, onTimeline);
      client.off(MatrixEventEvent.Decrypted, onDecrypted);
      if (bannerTimerRef.current !== null) {
        window.clearTimeout(bannerTimerRef.current);
        bannerTimerRef.current = null;
      }
    };
  }, [client]);

  return { activeBanner, dismissBanner };
}
