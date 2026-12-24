import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EventTimeline,
  EventType,
  MatrixEventEvent,
  MsgType,
  RelationType,
  RoomEvent,
  RoomStateEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import { getNotificationPrefs } from '../lib/notificationPrefs';
import { isAutoTranscribeEnabled } from '../lib/sound';
import { playSoundOnce } from '../lib/soundEngine';
import {
  aggregateTimelineEvents,
  type TimelineEventLike,
  type TimelineMessage,
} from '../lib/timelineAggregator';
import type { VoiceRecordingResult } from '../lib/voiceRecorder';
import {
  downloadAndDecryptBlobUrl,
  sendEncryptedFile,
  sendEncryptedImage,
  sendEncryptedVoice,
} from '../matrix/media';
import {
  publishTranscriptEvent,
  transcribeAudioBlob,
} from '../matrix/transcribe';

export type { TimelineMessage } from '../lib/timelineAggregator';

export type TranscribeState = 'idle' | 'loading' | 'error';

export interface SendMessageOptions {
  silent?: boolean;
  quoteText?: string;
}

export interface UseTimelineResult {
  messages: TimelineMessage[];
  pinnedEventIds: string[];
  hasMoreHistory: boolean;
  isLoadingHistory: boolean;
  unreadCount: number;
  transcribeStates: Record<string, TranscribeState>;
  transcribeErrors: Record<string, string>;
  loadOlder: () => Promise<boolean>;
  sendMessage: (
    text: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void>;
  editMessage: (eventId: string, newText: string) => Promise<void>;
  deleteMessage: (eventId: string) => Promise<void>;
  toggleReaction: (eventId: string, emoji: string) => Promise<void>;
  togglePinMessage: (eventId: string) => Promise<void>;
  sendImage: (
    file: File,
    caption?: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void>;
  sendFile: (
    file: File,
    caption?: string,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void>;
  sendVoice: (
    recording: VoiceRecordingResult,
    replyToEventId?: string,
    options?: SendMessageOptions,
  ) => Promise<void>;
  transcribeVoiceMessage: (message: TimelineMessage) => Promise<void>;
  retryMessage: (message: TimelineMessage) => Promise<void>;
  markAsRead: (isAtBottom: boolean) => void;
}

function collectRoomEvents(room: Room): {
  events: TimelineEventLike[];
  rawById: Map<string, MatrixEvent>;
} {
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

  const rawById = new Map<string, MatrixEvent>();
  const events: TimelineEventLike[] = [];

  for (const ev of combined) {
    const id =
      ev.getId() ??
      ev.getTxnId() ??
      `${ev.getSender() ?? 'unknown'}-${ev.getTs()}`;
    rawById.set(id, ev);
    events.push({
      id,
      type: ev.getType(),
      senderId: ev.getSender() ?? '',
      timestamp: ev.getTs() || Date.now(),
      content: (ev.getContent() ?? {}) as Record<string, unknown>,
      isRedacted: ev.isRedacted(),
      isDecryptionFailure: ev.isDecryptionFailure(),
      sdkStatus: ev.status,
    });
  }

  return { events, rawById };
}

function countUnreadIncoming(
  messages: readonly TimelineMessage[],
  myUserId: string,
  room: Room,
): number {
  let count = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || msg.isOwn || msg.isDeleted) continue;
    if (room.hasUserReadEvent(myUserId, msg.id)) {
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
  options: { isSavedRoom?: boolean; isMuted?: boolean } = {},
): UseTimelineResult {
  const [messages, setMessages] = useState<TimelineMessage[]>([]);
  const [pinnedEventIds, setPinnedEventIds] = useState<string[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [hasMoreHistory, setHasMoreHistory] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [transcribeStates, setTranscribeStates] = useState<
    Record<string, TranscribeState>
  >({});
  const [transcribeErrors, setTranscribeErrors] = useState<
    Record<string, string>
  >({});

  const rawByIdRef = useRef<Map<string, MatrixEvent>>(new Map());
  const lastReceiptEventIdRef = useRef<string | null>(null);
  const loadingHistoryRef = useRef(false);
  const attemptedAutoTranscribeRef = useRef<Set<string>>(new Set());

  const roomId = room?.roomId ?? null;

  const syncFromRoom = useCallback(
    (_unused?: boolean) => {
      if (!client || !room) {
        setMessages([]);
        setPinnedEventIds([]);
        setHasMoreHistory(false);
        setUnreadCount(0);
        rawByIdRef.current = new Map();
        return;
      }

      const myUserId = client.getUserId() ?? '';
      const { events, rawById } = collectRoomEvents(room);
      rawByIdRef.current = rawById;

      const resolveSenderName = (uid: string): string => {
        const member = room.getMember(uid);
        if (member?.rawDisplayName && member.rawDisplayName !== uid) {
          return member.rawDisplayName;
        }
        const user = client.getUser(uid);
        if (user?.displayName && user.displayName !== uid) {
          return user.displayName;
        }
        return uid.replace(/^@/, '').split(':')[0] || uid;
      };

      const isEventReadByOthers = (eventId: string): boolean => {
        if (partnerUserId) {
          return room.hasUserReadEvent(partnerUserId, eventId);
        }
        const members = room.getJoinedMembers();
        return members.some(
          (m) => m.userId !== myUserId && room.hasUserReadEvent(m.userId, eventId),
        );
      };

      const nextMessages = aggregateTimelineEvents(events, {
        myUserId,
        resolveSenderName,
        isEventReadByOthers,
      });

      setMessages(nextMessages);

      const pinnedState = room.currentState?.getStateEvents(
        'm.room.pinned_events',
        '',
      );
      const rawPinned = (pinnedState?.getContent() as { pinned?: unknown } | undefined)
        ?.pinned;
      setPinnedEventIds(
        Array.isArray(rawPinned)
          ? rawPinned.filter((id): id is string => typeof id === 'string')
          : [],
      );

      const backToken = room
        .getLiveTimeline()
        .getPaginationToken(EventTimeline.BACKWARDS);
      setHasMoreHistory(backToken !== null);

      const unread = options.isSavedRoom
        ? 0
        : countUnreadIncoming(nextMessages, myUserId, room);
      setUnreadCount(unread);
    },
    [client, room, partnerUserId, options.isSavedRoom],
  );

  // Reset per-room refs when switching rooms
  useEffect(() => {
    lastReceiptEventIdRef.current = null;
    loadingHistoryRef.current = false;
    setTranscribeStates({});
    setTranscribeErrors({});
    syncFromRoom(false);
  }, [roomId, syncFromRoom]);

  useEffect(() => {
    if (!client || !room) return;

    const onRoomTimeline = (
      _event: MatrixEvent,
      targetRoom: Room | undefined,
      toStartOfTimeline?: boolean,
    ) => {
      if (targetRoom?.roomId === room.roomId) {
        syncFromRoom(!toStartOfTimeline);
      }
    };

    const onLocalEcho = (_event: MatrixEvent, targetRoom: Room) => {
      if (targetRoom.roomId === room.roomId) {
        syncFromRoom(false);
      }
    };

    const onReceipt = (_event: MatrixEvent, targetRoom: Room) => {
      if (targetRoom.roomId === room.roomId) {
        syncFromRoom(false);
      }
    };

    const onRedaction = (_event: MatrixEvent, targetRoom: Room) => {
      if (targetRoom.roomId === room.roomId) {
        syncFromRoom(false);
      }
    };

    const onTimelineReset = (targetRoom: Room | undefined) => {
      if (targetRoom?.roomId === room.roomId) {
        syncFromRoom(false);
      }
    };

    const onDecrypted = (event: MatrixEvent) => {
      if (event.getRoomId() === room.roomId) {
        syncFromRoom(true);
      }
    };

    const onStateEvent = (event: MatrixEvent) => {
      if (
        event.getRoomId() === room.roomId &&
        event.getType() === 'm.room.pinned_events'
      ) {
        syncFromRoom(false);
      }
    };

    client.on(RoomEvent.Timeline, onRoomTimeline);
    client.on(RoomEvent.LocalEchoUpdated, onLocalEcho);
    client.on(RoomEvent.Receipt, onReceipt);
    client.on(RoomEvent.Redaction, onRedaction);
    client.on(RoomEvent.TimelineReset, onTimelineReset);
    client.on(RoomStateEvent.Events, onStateEvent);
    client.on(MatrixEventEvent.Decrypted, onDecrypted);

    return () => {
      client.off(RoomEvent.Timeline, onRoomTimeline);
      client.off(RoomEvent.LocalEchoUpdated, onLocalEcho);
      client.off(RoomEvent.Receipt, onReceipt);
      client.off(RoomEvent.Redaction, onRedaction);
      client.off(RoomEvent.TimelineReset, onTimelineReset);
      client.off(RoomStateEvent.Events, onStateEvent);
      client.off(MatrixEventEvent.Decrypted, onDecrypted);
    };
  }, [client, room, syncFromRoom]);

  const transcribeVoiceMessage = useCallback(
    async (message: TimelineMessage) => {
      if (!client || !room || message.kind !== 'voice' || !message.media?.file) {
        return;
      }
      if (message.id.startsWith('~')) return;

      attemptedAutoTranscribeRef.current.add(message.id);
      setTranscribeStates((prev) => ({ ...prev, [message.id]: 'loading' }));
      setTranscribeErrors((prev) => {
        const next = { ...prev };
        delete next[message.id];
        return next;
      });

      let handle: { revoke: () => void; blob: Blob } | null = null;
      try {
        handle = await downloadAndDecryptBlobUrl(
          client,
          message.media.file,
          message.media.mimeType,
        );
        const result = await transcribeAudioBlob(client, handle.blob);
        if (!result.text) {
          throw new Error('Речь не распознана');
        }
        await publishTranscriptEvent(
          client,
          room.roomId,
          message.id,
          result.text,
          result.language,
        );
        setTranscribeStates((prev) => ({ ...prev, [message.id]: 'idle' }));
        syncFromRoom(false);
      } catch (err) {
        setTranscribeStates((prev) => ({ ...prev, [message.id]: 'error' }));
        setTranscribeErrors((prev) => ({
          ...prev,
          [message.id]:
            err instanceof Error ? err.message : 'Ошибка расшифровки',
        }));
      } finally {
        handle?.revoke();
      }
    },
    [client, room, syncFromRoom],
  );

  // Sequential auto-STT queue: max 1 active request at a time, limited to fresh
  // voice messages (<= 10 min old, max 3 newest in timeline); older history uses manual button.
  useEffect(() => {
    if (!client || !room || !isAutoTranscribeEnabled()) return;

    const hasActiveRequest = Object.values(transcribeStates).some(
      (state) => state === 'loading',
    );
    if (hasActiveRequest) return;

    const AUTO_TRANSCRIBE_MAX_AGE_MS = 10 * 60 * 1000;
    const AUTO_TRANSCRIBE_MAX_RECENT_VOICES = 3;
    const now = Date.now();

    const recentVoices = messages
      .filter((msg) => msg.kind === 'voice')
      .slice(-AUTO_TRANSCRIBE_MAX_RECENT_VOICES);

    const nextCandidate = recentVoices.find(
      (msg) =>
        !msg.transcript &&
        !msg.id.startsWith('~') &&
        Boolean(msg.media?.file) &&
        now - msg.timestamp <= AUTO_TRANSCRIBE_MAX_AGE_MS &&
        !attemptedAutoTranscribeRef.current.has(msg.id),
    );

    if (nextCandidate) {
      attemptedAutoTranscribeRef.current.add(nextCandidate.id);
      void transcribeVoiceMessage(nextCandidate);
    }
  }, [client, room, messages, transcribeStates, transcribeVoiceMessage]);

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
      syncFromRoom(false);
      const nextToken = room
        .getLiveTimeline()
        .getPaginationToken(EventTimeline.BACKWARDS);
      return nextToken !== null;
    } finally {
      loadingHistoryRef.current = false;
      setIsLoadingHistory(false);
    }
  }, [client, room, syncFromRoom]);

  const playSentSoundIfEnabled = useCallback((silent?: boolean) => {
    if (silent) return;
    const prefs = getNotificationPrefs();
    if (!prefs.sentSound) return;
    playSoundOnce('sent', {
      volume: Math.max(0.08, prefs.volume * 0.55),
      deviceId: prefs.outputDeviceId,
    });
  }, []);

  const sendMessage = useCallback(
    async (
      text: string,
      replyToEventId?: string,
      sendOpts?: SendMessageOptions,
    ) => {
      if (!client || !room) return;
      const trimmed = text.trim();
      if (!trimmed) return;

      const finalBody = sendOpts?.quoteText
        ? `> ${sendOpts.quoteText.replace(/\n+/g, ' ')}\n\n${trimmed}`
        : trimmed;

      // Detect @mentions against room members
      const mentionedUserIds: string[] = [];
      const myUserId = client.getUserId();
      if (finalBody.includes('@')) {
        const members = room.getMembers();
        for (const m of members) {
          if (m.userId === myUserId) continue;
          const lp = m.userId.replace(/^@/, '').split(':')[0];
          if (!lp) continue;
          const escaped = lp.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const re = new RegExp(`(^|\\s)@${escaped}(?=$|[\\s.,!?:;)])`, 'i');
          if (re.test(finalBody)) {
            mentionedUserIds.push(m.userId);
          }
        }
      }

      const content: Record<string, unknown> = {
        msgtype: MsgType.Text,
        body: finalBody,
      };
      if (replyToEventId) {
        content['m.relates_to'] = {
          'm.in_reply_to': {
            event_id: replyToEventId,
          },
        };
      }
      if (mentionedUserIds.length > 0) {
        content['m.mentions'] = { user_ids: mentionedUserIds };
      }
      if (sendOpts?.silent) {
        content['ru.gaziva.silent'] = true;
      }

      playSentSoundIfEnabled(sendOpts?.silent);
      await client.sendEvent(room.roomId, EventType.RoomMessage, content as never);
      syncFromRoom(false);
    },
    [client, room, syncFromRoom, playSentSoundIfEnabled],
  );

  const togglePinMessage = useCallback(
    async (eventId: string) => {
      if (!client || !room) return;
      const exists = pinnedEventIds.includes(eventId);
      const nextPinned = exists
        ? pinnedEventIds.filter((id) => id !== eventId)
        : [...pinnedEventIds, eventId];
      await client.sendStateEvent(
        room.roomId,
        'm.room.pinned_events',
        { pinned: nextPinned },
        '',
      );
      setPinnedEventIds(nextPinned);
    },
    [client, room, pinnedEventIds],
  );

  const editMessage = useCallback(
    async (eventId: string, newText: string) => {
      if (!client || !room) return;
      const trimmed = newText.trim();
      if (!trimmed) return;

      await client.sendEvent(room.roomId, EventType.RoomMessage, {
        msgtype: MsgType.Text,
        body: `* ${trimmed}`,
        'm.new_content': {
          msgtype: MsgType.Text,
          body: trimmed,
        },
        'm.relates_to': {
          rel_type: RelationType.Replace,
          event_id: eventId,
        },
      });
      syncFromRoom(false);
    },
    [client, room, syncFromRoom],
  );

  const deleteMessage = useCallback(
    async (eventId: string) => {
      if (!client || !room) return;
      await client.redactEvent(room.roomId, eventId);
      syncFromRoom(false);
    },
    [client, room, syncFromRoom],
  );

  const toggleReaction = useCallback(
    async (eventId: string, emoji: string) => {
      if (!client || !room) return;
      const target = messages.find((m) => m.id === eventId);
      const existing = target?.reactions?.find((r) => r.key === emoji);

      if (existing?.reactedByMe && existing.myReactionEventId) {
        await client.redactEvent(room.roomId, existing.myReactionEventId);
      } else {
        await client.sendEvent(room.roomId, EventType.Reaction, {
          'm.relates_to': {
            rel_type: RelationType.Annotation,
            event_id: eventId,
            key: emoji,
          },
        });
      }
      syncFromRoom(false);
    },
    [client, room, messages, syncFromRoom],
  );

  const sendImage = useCallback(
    async (
      file: File,
      caption?: string,
      replyToEventId?: string,
      sendOpts?: SendMessageOptions,
    ) => {
      if (!client || !room) return;
      playSentSoundIfEnabled(sendOpts?.silent);
      await sendEncryptedImage(client, room.roomId, file, caption, replyToEventId);
      syncFromRoom(false);
    },
    [client, room, syncFromRoom, playSentSoundIfEnabled],
  );

  const sendFile = useCallback(
    async (
      file: File,
      caption?: string,
      replyToEventId?: string,
      sendOpts?: SendMessageOptions,
    ) => {
      if (!client || !room) return;
      playSentSoundIfEnabled(sendOpts?.silent);
      await sendEncryptedFile(client, room.roomId, file, caption, replyToEventId);
      syncFromRoom(false);
    },
    [client, room, syncFromRoom, playSentSoundIfEnabled],
  );

  const sendVoice = useCallback(
    async (
      recording: VoiceRecordingResult,
      replyToEventId?: string,
      sendOpts?: SendMessageOptions,
    ) => {
      if (!client || !room) return;
      playSentSoundIfEnabled(sendOpts?.silent);
      const res = await sendEncryptedVoice(
        client,
        room.roomId,
        recording,
        replyToEventId,
      );
      syncFromRoom(false);

      const voiceEventId = res.event_id;
      if (voiceEventId && isAutoTranscribeEnabled()) {
        attemptedAutoTranscribeRef.current.add(voiceEventId);
        setTranscribeStates((prev) => ({ ...prev, [voiceEventId]: 'loading' }));
        void transcribeAudioBlob(client, recording.blob)
          .then(async (stt) => {
            if (stt.text) {
              await publishTranscriptEvent(
                client,
                room.roomId,
                voiceEventId,
                stt.text,
                stt.language,
              );
            }
            setTranscribeStates((prev) => ({ ...prev, [voiceEventId]: 'idle' }));
            syncFromRoom(false);
          })
          .catch((err) => {
            setTranscribeStates((prev) => ({ ...prev, [voiceEventId]: 'error' }));
            setTranscribeErrors((prev) => ({
              ...prev,
              [voiceEventId]:
                err instanceof Error ? err.message : 'Ошибка расшифровки',
            }));
          });
      }
    },
    [client, room, syncFromRoom, playSentSoundIfEnabled],
  );

  const retryMessage = useCallback(
    async (message: TimelineMessage) => {
      if (!client || !room) return;
      const raw = rawByIdRef.current.get(message.id);
      if (!raw) return;
      await client.resendEvent(raw, room);
      syncFromRoom(false);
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
    pinnedEventIds,
    hasMoreHistory,
    isLoadingHistory,
    unreadCount,
    transcribeStates,
    transcribeErrors,
    loadOlder,
    sendMessage,
    editMessage,
    deleteMessage,
    toggleReaction,
    togglePinMessage,
    sendImage,
    sendFile,
    sendVoice,
    transcribeVoiceMessage,
    retryMessage,
    markAsRead,
  };
}
