import { config } from '../config';

export interface MeetMediaState {
  recording: boolean;
  micMuted: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  cameraStreamId: string | null;
  screenStreamId: string | null;
}

export interface MeetParticipantSummary {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  media: MeetMediaState;
}

export interface MeetRoomRecord {
  code: string;
  url: string;
  title: string;
  createdBy: string;
  createdByName: string;
  createdAt: number;
  expiresAt: number;
  activeParticipants: number;
  participantNames: string[];
  revoked: boolean;
}

export interface MeetRoomPreview {
  valid: boolean;
  code: string;
  title: string;
  hostName: string;
  createdAt: number;
  expiresAt: number;
  participants: MeetParticipantSummary[];
  maxParticipants: number;
}

export interface MeetJoinResponse {
  code: string;
  title: string;
  hostName: string;
  participantId: string;
  displayName: string;
  isHost: boolean;
  sessionToken: string;
  iceServers: RTCIceServer[];
  iceTtl: number;
}

export interface MeetChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  ts: number;
}

export class MeetApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'MeetApiError';
    this.status = status;
  }
}

export const DEFAULT_MEET_MEDIA_STATE: Readonly<MeetMediaState> = Object.freeze({
  recording: false,
  micMuted: false,
  cameraOn: false,
  screenOn: false,
  cameraStreamId: null,
  screenStreamId: null,
});

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function asNumber(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function asBoolean(value: unknown, fallback = false): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function asIceServers(value: unknown): RTCIceServer[] {
  if (!Array.isArray(value)) return [];
  const result: RTCIceServer[] = [];
  for (const item of value) {
    if (typeof item !== 'object' || item === null) continue;
    const obj = item as Record<string, unknown>;
    const urls = obj.urls;
    if (typeof urls !== 'string' && !Array.isArray(urls)) continue;
    const server: RTCIceServer = {
      urls: typeof urls === 'string' ? urls : urls.filter((u): u is string => typeof u === 'string'),
    };
    if (typeof obj.username === 'string') server.username = obj.username;
    if (typeof obj.credential === 'string') server.credential = obj.credential;
    result.push(server);
  }
  return result;
}

export function normalizeMeetMediaState(raw: unknown): MeetMediaState {
  const obj = asObject(raw);
  return {
    recording: asBoolean(obj.recording),
    micMuted: asBoolean(obj.micMuted ?? obj.mic_muted, false),
    cameraOn: asBoolean(obj.cameraOn ?? obj.camera_on, false),
    screenOn: asBoolean(obj.screenOn ?? obj.screen_on, false),
    cameraStreamId: asNullableString(obj.cameraStreamId ?? obj.camera_stream_id),
    screenStreamId: asNullableString(obj.screenStreamId ?? obj.screen_stream_id),
  };
}

export function normalizeMeetParticipant(raw: unknown): MeetParticipantSummary {
  const obj = asObject(raw);
  return {
    id: asString(obj.id),
    name: asString(obj.name, 'Участник'),
    isHost: asBoolean(obj.isHost ?? obj.is_host, false),
    joinedAt: asNumber(obj.joinedAt ?? obj.joined_at, 0),
    media: normalizeMeetMediaState(obj.media),
  };
}

export function normalizeMeetChatMessage(raw: unknown): MeetChatMessage | null {
  const obj = asObject(raw);
  const id = asString(obj.id);
  const text = asString(obj.text);
  if (!id || !text) return null;
  return {
    id,
    senderId: asString(obj.senderId ?? obj.sender_id),
    senderName: asString(obj.senderName ?? obj.sender_name, 'Участник'),
    text,
    ts: asNumber(obj.ts, Date.now()),
  };
}

function mapRoomRecord(raw: unknown): MeetRoomRecord {
  const obj = asObject(raw);
  return {
    code: asString(obj.code),
    url: asString(obj.url),
    title: asString(obj.title),
    createdBy: asString(obj.createdBy ?? obj.created_by),
    createdByName: asString(obj.createdByName ?? obj.created_by_name),
    createdAt: asNumber(obj.createdAt ?? obj.created_at, 0),
    expiresAt: asNumber(obj.expiresAt ?? obj.expires_at, 0),
    activeParticipants: asNumber(
      obj.activeParticipants ?? obj.active_participants ?? obj.active_count,
      0,
    ),
    participantNames: asStringArray(
      obj.participantNames ?? obj.participant_names ?? obj.participants,
    ),
    revoked: asBoolean(obj.revoked, false),
  };
}

function mapRoomPreview(raw: unknown): MeetRoomPreview {
  const obj = asObject(raw);
  const rawParticipants = Array.isArray(obj.participants) ? obj.participants : [];
  return {
    valid: asBoolean(obj.valid, true),
    code: asString(obj.code),
    title: asString(obj.title),
    hostName: asString(obj.hostName ?? obj.host_name),
    createdAt: asNumber(obj.createdAt ?? obj.created_at, 0),
    expiresAt: asNumber(obj.expiresAt ?? obj.expires_at, 0),
    participants: rawParticipants.map(normalizeMeetParticipant),
    maxParticipants: asNumber(obj.maxParticipants ?? obj.max_participants, 8),
  };
}

function mapJoinResponse(raw: unknown): MeetJoinResponse {
  const obj = asObject(raw);
  return {
    code: asString(obj.code),
    title: asString(obj.title),
    hostName: asString(obj.hostName ?? obj.host_name),
    participantId: asString(obj.participantId ?? obj.participant_id),
    displayName: asString(obj.displayName ?? obj.display_name),
    isHost: asBoolean(obj.isHost ?? obj.is_host, false),
    sessionToken: asString(obj.sessionToken ?? obj.session_token),
    iceServers: asIceServers(obj.iceServers ?? obj.ice_servers),
    iceTtl: asNumber(obj.iceTtl ?? obj.ice_ttl, 86400),
  };
}

async function extractErrorMessage(res: Response): Promise<string> {
  try {
    const data: unknown = await res.json();
    const obj = asObject(data);
    const detail = asString(obj.detail) || asString(obj.error) || asString(obj.message);
    if (detail) return detail;
  } catch {
    // non-JSON response
  }
  return `Ошибка сервера (${res.status})`;
}

async function meetFetchJson(path: string, init: RequestInit = {}): Promise<unknown> {
  const baseUrl = config.baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${baseUrl}${path}`, init);
  if (!res.ok) {
    const message = await extractErrorMessage(res);
    throw new MeetApiError(message, res.status);
  }
  if (res.status === 204) return null;
  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    return null;
  }
  return res.json();
}

export async function createMeetRoom(
  accessToken: string,
  options?: { title?: string; expiresDays?: number },
): Promise<MeetRoomRecord> {
  const body: Record<string, unknown> = {};
  if (options?.title !== undefined) body.title = options.title;
  if (options?.expiresDays !== undefined) body.expires_days = options.expiresDays;

  const data = await meetFetchJson('/api/meet', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  return mapRoomRecord(data);
}

export async function listMyMeetRooms(accessToken: string): Promise<MeetRoomRecord[]> {
  const data = await meetFetchJson('/api/meet', {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  if (Array.isArray(data)) {
    return data.map(mapRoomRecord);
  }
  const obj = asObject(data);
  if (Array.isArray(obj.rooms)) {
    return obj.rooms.map(mapRoomRecord);
  }
  return [];
}

export async function revokeMeetRoom(accessToken: string, code: string): Promise<void> {
  await meetFetchJson(`/api/meet/${encodeURIComponent(code)}`, {
    method: 'DELETE',
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export async function fetchMeetPreview(code: string): Promise<MeetRoomPreview> {
  const data = await meetFetchJson(`/api/meet/${encodeURIComponent(code)}`, {
    method: 'GET',
  });
  return mapRoomPreview(data);
}

export async function joinMeetRoom(
  code: string,
  displayName: string,
  options?: { reconnectToken?: string; hostAccessToken?: string | null },
): Promise<MeetJoinResponse> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (options?.hostAccessToken) {
    headers.Authorization = `Bearer ${options.hostAccessToken}`;
  }

  const body: Record<string, unknown> = {
    display_name: displayName,
  };
  if (options?.reconnectToken) {
    body.reconnect_token = options.reconnectToken;
  }

  const data = await meetFetchJson(`/api/meet/${encodeURIComponent(code)}/join`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return mapJoinResponse(data);
}

export async function refreshMeetIceServers(
  code: string,
  sessionToken: string,
): Promise<{ iceServers: RTCIceServer[]; iceTtl: number }> {
  const data = await meetFetchJson(`/api/meet/${encodeURIComponent(code)}/ice`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sessionToken}`,
    },
  });
  const obj = asObject(data);
  return {
    iceServers: asIceServers(obj.iceServers ?? obj.ice_servers),
    iceTtl: asNumber(obj.iceTtl ?? obj.ice_ttl, 86400),
  };
}

/**
 * Builds the WebSocket signaling URL for a Telemost room.
 * Converts `http://` -> `ws://` and `https://` -> `wss://`.
 */
export function buildMeetWsUrl(baseUrl: string, code: string, sessionToken: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  const wsBase = trimmed.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  return `${wsBase}/api/meet/${encodeURIComponent(code)}/ws?token=${encodeURIComponent(sessionToken)}`;
}
