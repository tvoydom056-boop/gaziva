import { EventStatus, type MatrixClient, type MatrixEvent } from 'matrix-js-sdk';

function isNotSent(ev: MatrixEvent): boolean {
  const associated =
    typeof ev.getAssociatedStatus === 'function' ? ev.getAssociatedStatus() : null;
  return ev.status === EventStatus.NOT_SENT || associated === EventStatus.NOT_SENT;
}

function isCallPendingEvent(ev: MatrixEvent): boolean {
  const type = typeof ev.getType === 'function' ? ev.getType() : undefined;
  const wireType = typeof ev.getWireType === 'function' ? ev.getWireType() : undefined;
  return (
    (typeof type === 'string' &&
      (type.startsWith('m.call.') || type.startsWith('ru.gaziva.call.'))) ||
    (typeof wireType === 'string' &&
      (wireType.startsWith('m.call.') || wireType.startsWith('ru.gaziva.call.')))
  );
}

/**
 * Cancels all stuck `NOT_SENT` pending events in a room so `matrix-js-sdk`'s
 * detached pending queue does not reject new call events (`m.call.invite`,
 * `m.call.answer`, `m.call.candidates`) with "Event blocked by other events not yet sent".
 */
export function clearBlockedPendingEvents(client: MatrixClient, roomId: string): number {
  if (typeof client.cancelPendingEvent !== 'function') return 0;
  const pending = client.getRoom?.(roomId)?.getPendingEvents?.() ?? [];
  if (pending.length === 0) return 0;

  let cleared = 0;
  for (const ev of [...pending]) {
    if (!isNotSent(ev)) continue;
    try {
      client.cancelPendingEvent(ev);
      cleared += 1;
    } catch {
      // ignore individual cancellation errors
    }
  }
  return cleared;
}

/**
 * On startup, clears stale `NOT_SENT` call events across all rooms persisted
 * in IndexedDB from earlier failed calls.
 */
export function clearStaleCallPendingEvents(client: MatrixClient): number {
  if (typeof client.cancelPendingEvent !== 'function') return 0;
  const rooms = client.getRooms?.() ?? [];
  let cleared = 0;
  for (const room of rooms) {
    const pending = room.getPendingEvents?.() ?? [];
    for (const ev of [...pending]) {
      if (!isNotSent(ev) || !isCallPendingEvent(ev)) continue;
      try {
        client.cancelPendingEvent(ev);
        cleared += 1;
      } catch {
        // ignore individual cancellation errors
      }
    }
  }
  return cleared;
}
