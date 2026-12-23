import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EventTimeline,
  EventType,
  MatrixEventEvent,
  RoomEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  computeMessageStatus,
  type OutgoingMessageStatus,
} from '../lib/messageStatus';

export interface TimelineMessage {
  id: string;
  senderId: string;
  body: string;
  timestamp: number;
  isOwn: boolean;
  status: OutgoingMessageStatus | null;
  isUndecryptable: boolean;
  rawEvent?: MatrixEvent;
}

export interface UseTimelineResult {
  messages: TimelineMessage[];
  hasMoreHistory: boolean;
  isLoadingHistory: boolean;
  unreadCount: number;
  loadOlder: () => Promise<boolean>;
  sendMessage: (text: string) => Promise<void>;
  retryMessage: (message: TimelineMessage) => Promise<void>;
  markAsRead: (isAtBottom: boolean) => void;
}

function mapEventToMessage(
  event: MatrixEvent,
  myUserId: string,
  partnerUserId: string | null,
  room: Room,
): TimelineMessage | null {
  if (event.isRedacted()) {
    return null;
  }

  const eventType = event.getType();
  const isDecryptionFailure = event.isDecryptionFailure();
  const isStillEncrypted = eventType === EventType.RoomMessageEncrypted;

  if (!isDecryptionFailure && !isStillEncrypted && eventType !== EventType.RoomMessage) {
    return null;
  }

  const senderId = event.getSender() ?? '';
  const isOwn = senderId === myUserId;
  const eventId = event.getId() ?? event.getTxnId() ?? `${senderId}-${event.getTs()}`;

  if (isDecryptionFailure || isStillEncrypted) {
    return {
      id: eventId,
      senderId,
      body: '',
      timestamp: event.getTs() || Date.now(),
      isOwn,
      status: computeMessageStatus({
        isOwn,
        sdkStatus: event.status,
        isReadByPartner: false,
      }),
      isUndecryptable: true,
      rawEvent: event,
    };
  }

  const content = event.getContent() as { msgtype?: string; body?: unknown };
  const body = typeof content.body === 'string' ? content.body : '';
  if (!body) {
    return null;
  }

  const realEventId = event.getId();
  const isReadByPartner = Boolean(
    isOwn &&
      partnerUserId &&
      realEventId &&
      !realEventId.startsWith('~') &&
      room.hasUserReadEvent(partnerUserId, realEventId),
  );

  return {
    id: eventId,
    senderId,
    body,
    timestamp: event.getTs() || Date.now(),
    isOwn,
    status: computeMessageStatus({
      isOwn,
      sdkStatus: event.status,
      isReadByPartner,
    }),
    isUndecryptable: false,
    rawEvent: event,
  };
}

function collectRoomMessages(
  room: Room,
  myUserId: string,
  partnerUserId: string | null,
): TimelineMessage[] {
  const liveEvents = room.getLiveTimeline().getEvents();
  const pendingEvents = room.getPendingEvents();

  const seenIds = new Set<string>();
  const combined: MatrixEvent[] = [];

  for (const ev of liveEvents) {
    const id = ev.getId() ?? ev.getTxnId();
    if (id && seenIds.has(id)) continue;
    if (id) seenIds.add(id);
    combined.push(ev);
  }

  for (const ev of pendingEvents) {
    const id = ev.getId() ?? ev.getTxnId();
    if (id && seenIds.has(id)) continue;
    if (id) seenIds.add(id);
    combined.push(ev);
  }

  const mapped: TimelineMessage[] = [];
  for (const ev of combined) {
    const msg = mapEventToMessage(ev, myUserId, partnerUserId, room);
    if (msg) {
      mapped.push(msg);
    }
  }

  return mapped;
}

function countUnreadIncoming(
  messages: readonly TimelineMessage[],
  myUserId: string,
  room: Room,
): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.isOwn) continue;
    const evId = msg.rawEvent?.getId();
    if (evId && room.hasUserReadEvent(myUserId, evId)) {
      break;
    }
    count += 1;
  }
  return count;
}

export function useTimeline(
  client: MatrixClient | null,
  room: Room | null,
  partnerUserId: string | null,
): UseTimelineResult {
  const [messages, setMessages] = useState<TimelineMessage[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);

  const lastReceiptEventIdRef = useRef<string | null>(null);
  const loadingHistoryRef = useRef(false);

  const syncFromRoom = useCallback(() => {
    if (!client || !room) {
      setMessages([]);
      setHasMoreHistory(false);
      setUnreadCount(0);
      return;
    }

    const myUserId = client.getUserId() ?? '';
    const nextMessages = collectRoomMessages(room, myUserId, partnerUserId);
    setMessages(nextMessages);

    const backToken = room
      .getLiveTimeline()
      .getPaginationToken(EventTimeline.BACKWARDS);
    setHasMoreHistory(backToken !== null);

    const unread = countUnreadIncoming(nextMessages, myUserId, room);
    setUnreadCount(unread);

    document.title = unread > 0 ? `(${unread}) Gaziva` : 'Gaziva';
    if (unread > 0 && typeof navigator.setAppBadge === 'function') {
      void navigator.setAppBadge(unread).catch(() => {});
    } else if (unread === 0 && typeof navigator.clearAppBadge === 'function') {
      void navigator.clearAppBadge().catch(() => {});
    }
  }, [client, room, partnerUserId]);

  useEffect(() => {
    syncFromRoom();
    if (!client || !room) return;

    const onRoomTimeline = (
      _event: MatrixEvent,
      targetRoom: Room | undefined,
    ) => {
      if (targetRoom?.roomId === room.roomId) {
        syncFromRoom();
      }
    };

    const onLocalEcho = (_event: MatrixEvent, targetRoom: Room) => {
      if (targetRoom.roomId === room.roomId) {
        syncFromRoom();
      }
    };

    const onReceipt = (_event: MatrixEvent, targetRoom: Room) => {
      if (targetRoom.roomId === room.roomId) {
        syncFromRoom();
      }
    };

    const onTimelineReset = (targetRoom: Room | undefined) => {
      if (targetRoom?.roomId === room.roomId) {
        syncFromRoom();
      }
    };

    const onDecrypted = (event: MatrixEvent) => {
      if (event.getRoomId() === room.roomId) {
        syncFromRoom();
      }
    };

    client.on(RoomEvent.Timeline, onRoomTimeline);
    client.on(RoomEvent.LocalEchoUpdated, onLocalEcho);
    client.on(RoomEvent.Receipt, onReceipt);
    client.on(RoomEvent.TimelineReset, onTimelineReset);
    client.on(MatrixEventEvent.Decrypted, onDecrypted);

    return () => {
      client.off(RoomEvent.Timeline, onRoomTimeline);
      client.off(RoomEvent.LocalEchoUpdated, onLocalEcho);
      client.off(RoomEvent.Receipt, onReceipt);
      client.off(RoomEvent.TimelineReset, onTimelineReset);
      client.off(MatrixEventEvent.Decrypted, onDecrypted);
    };
  }, [client, room, syncFromRoom]);

  const loadOlder = useCallback(async (): Promise<boolean> => {
    if (!client || !room || loadingHistoryRef.current) return false;
    const token = room
      .getLiveTimeline()
      .getPaginationToken(EventTimeline.BACKWARDS);
    if (!token) {
      setHasMoreHistory(false);
      return false;
    }

    loadingHistoryRef.current = true;
    setIsLoadingHistory(true);
    try {
      await client.scrollback(room, 30);
      syncFromRoom();
      const nextToken = room
        .getLiveTimeline()
        .getPaginationToken(EventTimeline.BACKWARDS);
      return nextToken !== null;
    } finally {
      loadingHistoryRef.current = false;
      setIsLoadingHistory(false);
    }
  }, [client, room, syncFromRoom]);

  const sendMessage = useCallback(
    async (text: string) => {
      if (!client || !room) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      await client.sendTextMessage(room.roomId, trimmed);
      syncFromRoom();
    },
    [client, room, syncFromRoom],
  );

  const retryMessage = useCallback(
    async (message: TimelineMessage) => {
      if (!client || !room || !message.rawEvent) return;
      await client.resendEvent(message.rawEvent, room);
      syncFromRoom();
    },
    [client, room, syncFromRoom],
  );

  const markAsRead = useCallback(
    (isAtBottom: boolean) => {
      if (!client || !room) return;
      if (document.visibilityState !== 'visible' || !isAtBottom) return;

      const myUserId = client.getUserId();
      if (!myUserId) return;

      const liveEvents = room.getLiveTimeline().getEvents();
      let latestIncoming: MatrixEvent | null = null;
      for (let i = liveEvents.length - 1; i >= 0; i -= 1) {
        const ev = liveEvents[i];
        if (!ev) continue;
        const id = ev.getId();
        if (!id || id.startsWith('~')) continue;
        if (ev.getSender() !== myUserId) {
          latestIncoming = ev;
          break;
        }
      }

      if (!latestIncoming) return;
      const latestId = latestIncoming.getId();
      if (!latestId) return;
      if (lastReceiptEventIdRef.current === latestId) return;
      if (room.hasUserReadEvent(myUserId, latestId)) {
        lastReceiptEventIdRef.current = latestId;
        return;
      }

      lastReceiptEventIdRef.current = latestId;
      void client.sendReadReceipt(latestIncoming).catch(() => {
        lastReceiptEventIdRef.current = null;
      });
    },
    [client, room],
  );

  return {
    messages,
    hasMoreHistory,
    isLoadingHistory,
    unreadCount,
    loadOlder,
    sendMessage,
    retryMessage,
    markAsRead,
  };
}
