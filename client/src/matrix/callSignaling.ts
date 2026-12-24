import type { MatrixClient } from 'matrix-js-sdk';
import {
  CALL_RING_END_EVENT_TYPE,
  CALL_RING_EVENT_TYPE,
} from './pushRules';

export interface CallRingContent {
  call_id: string;
  lifetime: number;
}

export type CallRingEndReason =
  | 'answered'
  | 'declined'
  | 'cancelled'
  | 'missed'
  | 'busy'
  | 'ended';

export interface CallRingEndContent {
  call_id: string;
  reason: CallRingEndReason;
}

function makeTxnId(): string {
  return `gz${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Sends a room event WITHOUT Megolm encryption directly via Matrix CS API v3.
 * Used strictly for `ru.gaziva.call.ring` and `ru.gaziva.call.ring_end` so
 * homeserver push rules and Service Worker can wake up a closed app for incoming calls.
 * Contains ONLY `{ call_id, lifetime }` / `{ call_id, reason }` — zero names, text, or media.
 */
export async function sendUnencryptedRoomEvent(
  client: MatrixClient,
  roomId: string,
  eventType: string,
  content: Record<string, unknown>,
): Promise<void> {
  const token = client.getAccessToken?.();
  const baseUrl = client.getHomeserverUrl?.();
  if (!token || !baseUrl || typeof fetch !== 'function') return;

  const cleanBase = baseUrl.replace(/\/+$/, '');
  const txnId = makeTxnId();
  const url = `${cleanBase}/_matrix/client/v3/rooms/${encodeURIComponent(roomId)}/send/${encodeURIComponent(eventType)}/${encodeURIComponent(txnId)}`;

  try {
    await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(content),
    });
  } catch {
    // Non-fatal: encrypted m.call.* events still drive the WebRTC call
  }
}

export async function sendCallRingSignal(
  client: MatrixClient,
  roomId: string,
  callId: string,
  lifetimeMs = 60_000,
): Promise<void> {
  const payload: CallRingContent = {
    call_id: callId,
    lifetime: lifetimeMs,
  };
  await sendUnencryptedRoomEvent(
    client,
    roomId,
    CALL_RING_EVENT_TYPE,
    payload as unknown as Record<string, unknown>,
  );
}

export async function sendCallRingEndSignal(
  client: MatrixClient,
  roomId: string,
  callId: string,
  reason: CallRingEndReason,
): Promise<void> {
  const payload: CallRingEndContent = {
    call_id: callId,
    reason,
  };
  await sendUnencryptedRoomEvent(
    client,
    roomId,
    CALL_RING_END_EVENT_TYPE,
    payload as unknown as Record<string, unknown>,
  );
}
