const DRAFT_PREFIX = 'gaziva:draft:';

export function getDraftKey(roomId: string): string {
  return `${DRAFT_PREFIX}${roomId}`;
}

export function loadDraft(roomId: string, storage: Storage = window.localStorage): string {
  if (!roomId) return '';
  try {
    return storage.getItem(getDraftKey(roomId)) ?? '';
  } catch {
    return '';
  }
}

export const DRAFT_CHANGED_EVENT = 'gaziva:draft-changed';

function notifyDraftChanged(roomId: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent(DRAFT_CHANGED_EVENT, { detail: { roomId } }));
  } catch {
    // Ignore environments without CustomEvent
  }
}

export function saveDraft(
  roomId: string,
  text: string,
  storage: Storage = window.localStorage,
): void {
  if (!roomId) return;
  try {
    if (text.trim().length === 0) {
      storage.removeItem(getDraftKey(roomId));
    } else {
      storage.setItem(getDraftKey(roomId), text);
    }
    notifyDraftChanged(roomId);
  } catch {
    // Ignore storage quota or private mode errors
  }
}

export function clearDraft(roomId: string, storage: Storage = window.localStorage): void {
  if (!roomId) return;
  try {
    storage.removeItem(getDraftKey(roomId));
    notifyDraftChanged(roomId);
  } catch {
    // Ignore storage errors
  }
}
