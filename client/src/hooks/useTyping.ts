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
  notifyTyping: () => void;
  stopTyping: () => void;
}

export function useTyping(
  client: MatrixClient | null,
  room: Room | null,
  partnerUserId: string | null,
): TypingState {
  const [isPartnerTyping, setIsPartnerTyping] = useState(false);
  const lastSentAtRef = useRef<number>(0);
  const stopTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (!client || !room) {
      setIsPartnerTyping(false);
      return;
    }

    const myUserId = client.getUserId();
    const initialMember = partnerUserId ? room.getMember(partnerUserId) : null;
    setIsPartnerTyping(Boolean(initialMember?.typing));

    const onTyping = (_event: MatrixEvent, member: RoomMember) => {
      if (member.roomId !== room.roomId) return;
      if (member.userId === myUserId) return;
      if (partnerUserId && member.userId !== partnerUserId) return;
      setIsPartnerTyping(member.typing);
    };

    client.on(RoomMemberEvent.Typing, onTyping);
    return () => {
      client.off(RoomMemberEvent.Typing, onTyping);
    };
  }, [client, room, partnerUserId]);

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

  return { isPartnerTyping, notifyTyping, stopTyping };
}
