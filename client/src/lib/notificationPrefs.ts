import {
  isDndActiveAt,
  writeSwPrefsSnapshot,
  type SwPrefsSnapshot,
  type VibrationPatternId,
} from './swBridge';

/** -1 means muted indefinitely (JSON-safe, unlike Infinity). */
export const MUTE_FOREVER = -1;

export const NOTIFICATION_PREFS_STORAGE_KEY = 'gaziva:notification-prefs';
const LEGACY_SOUND_ENABLED_KEY = 'gaziva:sound-enabled';
const LEGACY_CHAT_PREFS_KEY = 'gaziva:chat-prefs';
const LEGACY_CALL_PREFS_KEY = 'gaziva:call-prefs';

export interface ChatTypeNotificationPrefs {
  enabled: boolean;
  soundId: string;
  preview: boolean;
}

export interface DndPrefs {
  enabled: boolean;
  from: string;
  to: string;
  /** Quick override timestamp (ms), e.g. "до утра". */
  until: number | null;
}

export interface CallNotificationPrefs {
  ringtoneId: string;
  ringVolume: number;
  ringCrescendo: boolean;
  vibrationPatternId: VibrationPatternId;
  callsBypassDnd: boolean;
  callsInMutedChats: boolean;
  callSounds: boolean;
  ringtoneDeviceId: string;
}

export interface RoomNotificationOverride {
  /** null = not muted, -1 = muted forever, >0 = epoch ms expiry */
  muteUntil: number | null;
  soundId?: string;
  ringtoneId?: string;
}

export interface NotificationPrefs {
  direct: ChatTypeNotificationPrefs;
  group: ChatTypeNotificationPrefs;
  inAppSound: boolean;
  inChatSound: boolean;
  sentSound: boolean;
  volume: number;
  outputDeviceId: string;
  vibrate: boolean;
  inAppBanner: boolean;
  dnd: DndPrefs;
  badgeIncludeMuted: boolean;
  calls: CallNotificationPrefs;
  rooms: Record<string, RoomNotificationOverride>;
}

export const DEFAULT_NOTIFICATION_PREFS: NotificationPrefs = {
  direct: { enabled: true, soundId: 'note', preview: true },
  group: { enabled: true, soundId: 'note', preview: true },
  inAppSound: true,
  inChatSound: true,
  sentSound: true,
  volume: 0.8,
  outputDeviceId: '',
  vibrate: true,
  inAppBanner: true,
  dnd: {
    enabled: false,
    from: '23:00',
    to: '08:00',
    until: null,
  },
  badgeIncludeMuted: false,
  calls: {
    ringtoneId: 'classic',
    ringVolume: 0.85,
    ringCrescendo: false,
    vibrationPatternId: 'pulse',
    callsBypassDnd: true,
    callsInMutedChats: true,
    callSounds: true,
    ringtoneDeviceId: '',
  },
  rooms: {},
};

function cloneDefaults(): NotificationPrefs {
  return {
    direct: { ...DEFAULT_NOTIFICATION_PREFS.direct },
    group: { ...DEFAULT_NOTIFICATION_PREFS.group },
    inAppSound: DEFAULT_NOTIFICATION_PREFS.inAppSound,
    inChatSound: DEFAULT_NOTIFICATION_PREFS.inChatSound,
    sentSound: DEFAULT_NOTIFICATION_PREFS.sentSound,
    volume: DEFAULT_NOTIFICATION_PREFS.volume,
    outputDeviceId: DEFAULT_NOTIFICATION_PREFS.outputDeviceId,
    vibrate: DEFAULT_NOTIFICATION_PREFS.vibrate,
    inAppBanner: DEFAULT_NOTIFICATION_PREFS.inAppBanner,
    dnd: { ...DEFAULT_NOTIFICATION_PREFS.dnd },
    badgeIncludeMuted: DEFAULT_NOTIFICATION_PREFS.badgeIncludeMuted,
    calls: { ...DEFAULT_NOTIFICATION_PREFS.calls },
    rooms: {},
  };
}

function clamp01(val: unknown, fallback: number): number {
  if (typeof val !== 'number' || !Number.isFinite(val)) return fallback;
  return Math.max(0, Math.min(1, val));
}

function pickBool(val: unknown, fallback: boolean): boolean {
  return typeof val === 'boolean' ? val : fallback;
}

function pickStr(val: unknown, fallback: string, maxLen = 256): string {
  return typeof val === 'string' && val.length <= maxLen ? val : fallback;
}

function pickTimeStr(val: unknown, fallback: string): string {
  if (typeof val !== 'string') return fallback;
  return /^\d{2}:\d{2}$/.test(val) ? val : fallback;
}

function pickVibrationId(
  val: unknown,
  fallback: VibrationPatternId,
): VibrationPatternId {
  if (
    val === 'off' ||
    val === 'short' ||
    val === 'long' ||
    val === 'pulse' ||
    val === 'heartbeat'
  ) {
    return val;
  }
  return fallback;
}

function parseChatType(
  raw: unknown,
  fallback: ChatTypeNotificationPrefs,
): ChatTypeNotificationPrefs {
  if (typeof raw !== 'object' || raw === null) return { ...fallback };
  const obj = raw as Record<string, unknown>;
  return {
    enabled: pickBool(obj.enabled, fallback.enabled),
    soundId: pickStr(obj.soundId, fallback.soundId) || fallback.soundId,
    preview: pickBool(obj.preview, fallback.preview),
  };
}

function parseRooms(raw: unknown): Record<string, RoomNotificationOverride> {
  if (typeof raw !== 'object' || raw === null) return {};
  const result: Record<string, RoomNotificationOverride> = {};
  for (const [roomId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!roomId || typeof value !== 'object' || value === null) continue;
    const obj = value as Record<string, unknown>;
    let muteUntil: number | null = null;
    if (obj.muteUntil === MUTE_FOREVER) {
      muteUntil = MUTE_FOREVER;
    } else if (
      typeof obj.muteUntil === 'number' &&
      Number.isFinite(obj.muteUntil) &&
      obj.muteUntil > 0
    ) {
      muteUntil = obj.muteUntil;
    }
    const entry: RoomNotificationOverride = { muteUntil };
    if (typeof obj.soundId === 'string' && obj.soundId.length > 0 && obj.soundId.length <= 256) {
      entry.soundId = obj.soundId;
    }
    if (typeof obj.ringtoneId === 'string' && obj.ringtoneId.length > 0 && obj.ringtoneId.length <= 256) {
      entry.ringtoneId = obj.ringtoneId;
    }
    if (entry.muteUntil !== null || entry.soundId || entry.ringtoneId) {
      result[roomId] = entry;
    }
  }
  return result;
}

export function parseNotificationPrefs(raw: string | null): NotificationPrefs {
  if (!raw) return cloneDefaults();
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) {
      return cloneDefaults();
    }
    const obj = parsed as Record<string, unknown>;
    const rawDnd =
      typeof obj.dnd === 'object' && obj.dnd !== null
        ? (obj.dnd as Record<string, unknown>)
        : {};
    const rawCalls =
      typeof obj.calls === 'object' && obj.calls !== null
        ? (obj.calls as Record<string, unknown>)
        : {};

    return {
      direct: parseChatType(obj.direct, DEFAULT_NOTIFICATION_PREFS.direct),
      group: parseChatType(obj.group, DEFAULT_NOTIFICATION_PREFS.group),
      inAppSound: pickBool(obj.inAppSound, DEFAULT_NOTIFICATION_PREFS.inAppSound),
      inChatSound: pickBool(obj.inChatSound, DEFAULT_NOTIFICATION_PREFS.inChatSound),
      sentSound: pickBool(obj.sentSound, DEFAULT_NOTIFICATION_PREFS.sentSound),
      volume: clamp01(obj.volume, DEFAULT_NOTIFICATION_PREFS.volume),
      outputDeviceId: pickStr(obj.outputDeviceId, DEFAULT_NOTIFICATION_PREFS.outputDeviceId, 512),
      vibrate: pickBool(obj.vibrate, DEFAULT_NOTIFICATION_PREFS.vibrate),
      inAppBanner: pickBool(obj.inAppBanner, DEFAULT_NOTIFICATION_PREFS.inAppBanner),
      dnd: {
        enabled: pickBool(rawDnd.enabled, DEFAULT_NOTIFICATION_PREFS.dnd.enabled),
        from: pickTimeStr(rawDnd.from, DEFAULT_NOTIFICATION_PREFS.dnd.from),
        to: pickTimeStr(rawDnd.to, DEFAULT_NOTIFICATION_PREFS.dnd.to),
        until:
          typeof rawDnd.until === 'number' && Number.isFinite(rawDnd.until) && rawDnd.until > 0
            ? rawDnd.until
            : null,
      },
      badgeIncludeMuted: pickBool(
        obj.badgeIncludeMuted,
        DEFAULT_NOTIFICATION_PREFS.badgeIncludeMuted,
      ),
      calls: {
        ringtoneId:
          pickStr(rawCalls.ringtoneId, DEFAULT_NOTIFICATION_PREFS.calls.ringtoneId) ||
          DEFAULT_NOTIFICATION_PREFS.calls.ringtoneId,
        ringVolume: clamp01(
          rawCalls.ringVolume,
          DEFAULT_NOTIFICATION_PREFS.calls.ringVolume,
        ),
        ringCrescendo: pickBool(
          rawCalls.ringCrescendo,
          DEFAULT_NOTIFICATION_PREFS.calls.ringCrescendo,
        ),
        vibrationPatternId: pickVibrationId(
          rawCalls.vibrationPatternId,
          DEFAULT_NOTIFICATION_PREFS.calls.vibrationPatternId,
        ),
        callsBypassDnd: pickBool(
          rawCalls.callsBypassDnd,
          DEFAULT_NOTIFICATION_PREFS.calls.callsBypassDnd,
        ),
        callsInMutedChats: pickBool(
          rawCalls.callsInMutedChats,
          DEFAULT_NOTIFICATION_PREFS.calls.callsInMutedChats,
        ),
        callSounds: pickBool(
          rawCalls.callSounds,
          DEFAULT_NOTIFICATION_PREFS.calls.callSounds,
        ),
        ringtoneDeviceId: pickStr(
          rawCalls.ringtoneDeviceId,
          DEFAULT_NOTIFICATION_PREFS.calls.ringtoneDeviceId,
          512,
        ),
      },
      rooms: parseRooms(obj.rooms),
    };
  } catch {
    return cloneDefaults();
  }
}

type PrefsStorage = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): PrefsStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Loads notification prefs from storage, migrating legacy keys on first run:
 * - `gaziva:sound-enabled`
 * - `gaziva:chat-prefs` (`mutedRoomIds`)
 * - `gaziva:call-prefs` (`ringtoneDeviceId`)
 */
export function loadNotificationPrefs(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null = defaultStorage(),
): NotificationPrefs {
  if (!storage) return cloneDefaults();
  try {
    const existing = storage.getItem(NOTIFICATION_PREFS_STORAGE_KEY);
    if (existing !== null) {
      return parseNotificationPrefs(existing);
    }

    const migrated = cloneDefaults();

    // 1. Legacy sound enabled
    const legacySound = storage.getItem(LEGACY_SOUND_ENABLED_KEY);
    if (legacySound === '0') {
      migrated.inAppSound = false;
      migrated.inChatSound = false;
    }

    // 2. Legacy muted rooms
    const legacyChatPrefs = storage.getItem(LEGACY_CHAT_PREFS_KEY);
    if (legacyChatPrefs) {
      try {
        const parsed = JSON.parse(legacyChatPrefs) as { mutedRoomIds?: unknown };
        if (Array.isArray(parsed.mutedRoomIds)) {
          for (const id of parsed.mutedRoomIds) {
            if (typeof id === 'string' && id.length > 0) {
              migrated.rooms[id] = { muteUntil: MUTE_FOREVER };
            }
          }
        }
      } catch {
        // ignore broken legacy data
      }
    }

    // 3. Legacy ringtone device
    const legacyCallPrefs = storage.getItem(LEGACY_CALL_PREFS_KEY);
    if (legacyCallPrefs) {
      try {
        const parsed = JSON.parse(legacyCallPrefs) as { ringtoneDeviceId?: unknown };
        if (typeof parsed.ringtoneDeviceId === 'string' && parsed.ringtoneDeviceId.length <= 512) {
          migrated.calls.ringtoneDeviceId = parsed.ringtoneDeviceId;
        }
      } catch {
        // ignore broken legacy data
      }
    }

    storage.setItem(NOTIFICATION_PREFS_STORAGE_KEY, JSON.stringify(migrated));
    return migrated;
  } catch {
    return cloneDefaults();
  }
}

export function buildSwPrefsSnapshot(
  prefs: NotificationPrefs,
  now: number = Date.now(),
): SwPrefsSnapshot {
  const mutedRoomIds: string[] = [];
  for (const [roomId, override] of Object.entries(prefs.rooms)) {
    if (isMuteTimestampActive(override.muteUntil, now)) {
      mutedRoomIds.push(roomId);
    }
  }
  return {
    dndEnabled: prefs.dnd.enabled,
    dndFrom: prefs.dnd.from,
    dndTo: prefs.dnd.to,
    dndUntil: prefs.dnd.until,
    callsBypassDnd: prefs.calls.callsBypassDnd,
    vibrate: prefs.vibrate,
    vibrationPatternId: prefs.calls.vibrationPatternId,
    badgeIncludeMuted: prefs.badgeIncludeMuted,
    mutedRoomIds,
  };
}

export function saveNotificationPrefs(
  prefs: NotificationPrefs,
  storage: Pick<Storage, 'setItem'> | null = defaultStorage(),
  mirrorToSw = true,
): void {
  try {
    storage?.setItem(NOTIFICATION_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage failures
  }
  if (mirrorToSw) {
    void writeSwPrefsSnapshot(buildSwPrefsSnapshot(prefs)).catch(() => {});
  }
}

// --- Pure helpers ---

export function isMuteTimestampActive(
  muteUntil: number | null | undefined,
  now: number = Date.now(),
): boolean {
  if (muteUntil === null || muteUntil === undefined) return false;
  if (muteUntil === MUTE_FOREVER) return true;
  return muteUntil > now;
}

export function isRoomMutedNow(
  prefs: NotificationPrefs,
  roomId: string,
  now: number = Date.now(),
): boolean {
  return isMuteTimestampActive(prefs.rooms[roomId]?.muteUntil, now);
}

export function isDndNow(prefs: NotificationPrefs, now: number = Date.now()): boolean {
  return isDndActiveAt(prefs.dnd, now);
}

/** Next local 08:00 timestamp (or tomorrow 08:00 if already >= 08:00). */
export function computeUntilMorningTs(now: number = Date.now()): number {
  const d = new Date(now);
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 8, 0, 0, 0);
  if (target.getTime() <= now) {
    target.setDate(target.getDate() + 1);
  }
  return target.getTime();
}

export function formatMuteRemaining(
  muteUntil: number | null | undefined,
  now: number = Date.now(),
): string | null {
  if (!isMuteTimestampActive(muteUntil, now)) return null;
  if (muteUntil === MUTE_FOREVER) return 'навсегда';
  const diffMs = (muteUntil as number) - now;
  const mins = Math.max(1, Math.ceil(diffMs / 60_000));
  if (mins < 60) return `${mins} мин`;
  const hours = Math.round(diffMs / 3_600_000);
  if (hours < 24) return `${hours} ч`;
  const days = Math.round(diffMs / 86_400_000);
  return `${days} д`;
}

export function shouldRingForCall(
  prefs: NotificationPrefs,
  roomId: string,
  now: number = Date.now(),
): boolean {
  const dnd = isDndNow(prefs, now);
  if (dnd && !prefs.calls.callsBypassDnd) {
    return false;
  }
  const muted = isRoomMutedNow(prefs, roomId, now);
  if (muted && !prefs.calls.callsInMutedChats) {
    return false;
  }
  return true;
}

export function resolveMessageSoundId(
  prefs: NotificationPrefs,
  roomId: string,
  isGroup: boolean,
): string {
  const roomSound = prefs.rooms[roomId]?.soundId;
  if (roomSound) return roomSound;
  return isGroup ? prefs.group.soundId : prefs.direct.soundId;
}

export function resolveCallRingtoneId(
  prefs: NotificationPrefs,
  roomId: string,
): string {
  const roomRingtone = prefs.rooms[roomId]?.ringtoneId;
  if (roomRingtone) return roomRingtone;
  return prefs.calls.ringtoneId;
}

// --- Reactive client store ---

let currentPrefs: NotificationPrefs | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

export function getNotificationPrefs(): NotificationPrefs {
  if (!currentPrefs) {
    currentPrefs = loadNotificationPrefs();
    void writeSwPrefsSnapshot(buildSwPrefsSnapshot(currentPrefs)).catch(() => {});
  }
  return currentPrefs;
}

export function updateNotificationPrefs(
  updater:
    | Partial<NotificationPrefs>
    | ((prev: NotificationPrefs) => NotificationPrefs),
): NotificationPrefs {
  const prev = getNotificationPrefs();
  const next: NotificationPrefs =
    typeof updater === 'function' ? updater(prev) : { ...prev, ...updater };
  currentPrefs = next;
  saveNotificationPrefs(next);
  emit();
  return next;
}

export function setRoomMuteLocal(
  roomId: string,
  muteUntil: number | null,
): NotificationPrefs {
  return updateNotificationPrefs((prev) => {
    const existing = prev.rooms[roomId] ?? { muteUntil: null };
    const updated: RoomNotificationOverride = { ...existing, muteUntil };
    const nextRooms = { ...prev.rooms };
    if (updated.muteUntil === null && !updated.soundId && !updated.ringtoneId) {
      delete nextRooms[roomId];
    } else {
      nextRooms[roomId] = updated;
    }
    return { ...prev, rooms: nextRooms };
  });
}

export function setRoomSoundLocal(
  roomId: string,
  patch: { soundId?: string; ringtoneId?: string },
): NotificationPrefs {
  return updateNotificationPrefs((prev) => {
    const existing = prev.rooms[roomId] ?? { muteUntil: null };
    const updated: RoomNotificationOverride = {
      ...existing,
      ...(patch.soundId !== undefined
        ? { soundId: patch.soundId || undefined }
        : {}),
      ...(patch.ringtoneId !== undefined
        ? { ringtoneId: patch.ringtoneId || undefined }
        : {}),
    };
    const nextRooms = { ...prev.rooms };
    if (updated.muteUntil === null && !updated.soundId && !updated.ringtoneId) {
      delete nextRooms[roomId];
    } else {
      nextRooms[roomId] = updated;
    }
    return { ...prev, rooms: nextRooms };
  });
}

export function subscribeNotificationPrefs(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Only for tests: resets in-memory store cache. */
export function resetNotificationPrefsForTests(): void {
  currentPrefs = null;
  listeners.clear();
}
