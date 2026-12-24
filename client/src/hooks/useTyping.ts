import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RoomMemberEvent,
  type MatrixClient,
  type MatrixEvent,
  type Room,
  type RoomMember,
} from 'matrix-js-sdk';

const TYPING_TIMEOUT_MS = 5_000;
const TYPING_REFRESH_INTERVAL_MS = 3_500;

export interface TypingState {
  isPartnerTyping: boolean;
  typingUserIds: string[];
  notifyTyping: () => void;
  stopTyping: () => void;
}

export function useTyping(
  client: MatrixClient | null,
  room: Room | null,
  partnerUserId: string | null,
  enabled = true,
): TypingState {
  const [typingUserIds, setTypingUserIds] = useState<string[]>([]);
  const lastSentAtRef = useRef<number>(0);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!client || !room || !enabled) {
      setTypingUserIds([]);
      return;
    }

    const myUserId = client.getUserId();

    const readInitial = () => {
      const members =
        typeof room.getMembers === 'function' ? room.getMembers() : [];
      const ids: string[] = [];
      for (const m of members) {
        if (m.userId === myUserId) continue;
        if (partnerUserId && m.userId !== partnerUserId) continue;
        if (m.typing) ids.push(m.userId);
      }
      setTypingUserIds(ids);
    };

    readInitial();

    const onTyping = (_event: MatrixEvent, member: RoomMember) => {
      if (member.roomId !== room.roomId) return;
      if (member.userId === myUserId) return;
      if (partnerUserId && member.userId !== partnerUserId) return;
      setTypingUserIds((prev) => {
        const has = prev.includes(member.userId);
        if (member.typing && !has) return [...prev, member.userId];
        if (!member.typing && has) return prev.filter((id) => id !== member.userId);
        return prev;
      });
    };

    client.on(RoomMemberEvent.Typing, onTyping);
    return () => {
      client.off(RoomMemberEvent.Typing, onTyping);
    };
  }, [client, room, partnerUserId, enabled]);

  const stopTyping = useCallback(() => {
    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
      stopTimerRef.current = null;
    }
    if (lastSentAtRef.current > 0 && client && room) {
      lastSentAtRef.current = 0;
      void client.sendTyping(room.roomId, false, TYPING_TIMEOUT_MS).catch(() => {});
    }
  }, [client, room]);

  const notifyTyping = useCallback(() => {
    if (!client || !room) return;
    const now = Date.now();
    if (now - lastSentAtRef.current >= TYPING_REFRESH_INTERVAL_MS) {
      lastSentAtRef.current = now;
      void client.sendTyping(room.roomId, true, TYPING_TIMEOUT_MS).catch(() => {});
    }

    if (stopTimerRef.current !== null) {
      window.clearTimeout(stopTimerRef.current);
    }
    stopTimerRef.current = window.setTimeout(() => {
      stopTimerRef.current = null;
      if (lastSentAtRef.current > 0) {
        lastSentAtRef.current = 0;
        void client.sendTyping(room.roomId, false, TYPING_TIMEOUT_MS).catch(() => {});
      }
    }, TYPING_TIMEOUT_MS);
  }, [client, room]);

  useEffect(() => {
    return () => {
      if (stopTimerRef.current !== null) {
        window.clearTimeout(stopTimerRef.current);
      }
    };
  }, []);

  return {
    isPartnerTyping: typingUserIds.length > 0,
    typingUserIds,
    notifyTyping,
    stopTyping,
  };
}
