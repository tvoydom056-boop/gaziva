import type { MatrixClient } from 'matrix-js-sdk';
import { config } from '../config';

export interface InvitePreview {
  code: string;
  valid: boolean;
  inviterName: string;
  serverName: string;
  expiresAt?: string | null;
}

export interface InviteRecord {
  code: string;
  maxUses: number;
  usesCount: number;
  expiresAt: string;
  createdAt?: string;
  revoked?: boolean;
}

export interface RegisterWithInvitePayload {
  invite_code: string;
  username: string;
  password: string;
  display_name?: string;
}

export interface RegisterWithInviteResult {
  userId: string;
  inviterId: string | null;
  inviterName: string | null;
}

function apiUrl(path: string): string {
  return `${config.baseUrl}${path}`;
}

function parseApiError(status: number, body: unknown, fallback: string): string {
  if (typeof body === 'object' && body !== null && 'detail' in body) {
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === 'string' && detail.trim()) {
      return detail;
    }
  }
  if (status === 429) {
    return 'Слишком много запросов. Попробуйте через минуту.';
  }
  if (status === 401) {
    return 'Требуется повторная авторизация.';
  }
  if (status === 404 || status === 410) {
    return 'Ссылка-приглашение недействительна или истекла.';
  }
  if (status === 409) {
    return 'Этот логин уже занят. Выберите другой.';
  }
  return fallback;
}

async function safeJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function normalizeTimestamp(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    const dt = new Date(ms);
    return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return null;
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const numeric = Number(trimmed);
      if (Number.isFinite(numeric) && numeric > 0) {
        const ms = numeric < 1e12 ? numeric * 1000 : numeric;
        const dt = new Date(ms);
        return Number.isNaN(dt.getTime()) ? null : dt.toISOString();
      }
    }
    const dt = new Date(trimmed);
    return Number.isNaN(dt.getTime()) ? null : trimmed;
  }
  return null;
}

export function normalizeInviteRecord(raw: unknown): InviteRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const obj = raw as Record<string, unknown>;
  const code = typeof obj.code === 'string' ? obj.code : '';
  if (!code) return null;

  const maxUses =
    typeof obj.max_uses === 'number'
      ? obj.max_uses
      : typeof obj.maxUses === 'number'
        ? obj.maxUses
        : 1;
  const usesCount =
    typeof obj.uses_count === 'number'
      ? obj.uses_count
      : typeof obj.usesCount === 'number'
        ? obj.usesCount
        : 0;
  const expiresAt =
    normalizeTimestamp(obj.expires_at ?? obj.expiresAt) ?? '';
  const createdAt =
    normalizeTimestamp(obj.created_at ?? obj.createdAt) ?? undefined;
  const revoked =
    typeof obj.revoked === 'boolean' ? obj.revoked : undefined;

  return {
    code,
    maxUses,
    usesCount,
    expiresAt,
    createdAt,
    revoked,
  };
}

export async function fetchInvitePreview(code: string): Promise<InvitePreview> {
  const trimmed = code.trim();
  if (!trimmed) {
    throw new Error('Код приглашения не указан');
  }

  const response = await fetch(
    apiUrl(`/api/invites/${encodeURIComponent(trimmed)}`),
    {
      method: 'GET',
      headers: { Accept: 'application/json' },
    },
  );
  const body = await safeJson(response);

  if (!response.ok) {
    throw new Error(
      parseApiError(
        response.status,
        body,
        'Ссылка-приглашение недействительна или истекла.',
      ),
    );
  }

  const obj =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : {};

  const valid = obj.valid !== false;
  if (!valid) {
    throw new Error('Ссылка-приглашение больше не активна.');
  }

  return {
    code: trimmed,
    valid: true,
    inviterName:
      typeof obj.inviter_name === 'string' && obj.inviter_name.trim()
        ? obj.inviter_name.trim()
        : 'Участник Gaziva',
    serverName:
      typeof obj.server_name === 'string' && obj.server_name.trim()
        ? obj.server_name.trim()
        : config.serverName,
    expiresAt: normalizeTimestamp(obj.expires_at ?? obj.expiresAt),
  };
}

export async function registerWithInvite(
  payload: RegisterWithInvitePayload,
): Promise<RegisterWithInviteResult> {
  const response = await fetch(apiUrl('/api/register'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      invite_code: payload.invite_code.trim(),
      username: payload.username.trim(),
      password: payload.password,
      display_name: payload.display_name?.trim() || undefined,
    }),
  });
  const body = await safeJson(response);

  if (!response.ok) {
    throw new Error(
      parseApiError(response.status, body, 'Не удалось создать аккаунт.'),
    );
  }

  const obj =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)
      : {};

  const userId =
    typeof obj.user_id === 'string'
      ? obj.user_id
      : `@${payload.username.trim()}:${config.serverName}`;
  const inviterId =
    typeof obj.inviter_id === 'string' && obj.inviter_id.trim()
      ? obj.inviter_id.trim()
      : null;
  const inviterName =
    typeof obj.inviter_name === 'string' && obj.inviter_name.trim()
      ? obj.inviter_name.trim()
      : null;

  return { userId, inviterId, inviterName };
}

function requireAccessToken(client: MatrixClient): string {
  const token = client.getAccessToken();
  if (!token) {
    throw new Error('Нет активного токена авторизации');
  }
  return token;
}

export async function createInvite(
  client: MatrixClient,
  maxUses: number,
  expiresDays = 7,
): Promise<InviteRecord> {
  const token = requireAccessToken(client);
  const response = await fetch(apiUrl('/api/invites'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      max_uses: maxUses,
      expires_days: expiresDays,
    }),
  });
  const body = await safeJson(response);

  if (!response.ok) {
    throw new Error(
      parseApiError(
        response.status,
        body,
        'Не удалось создать ссылку-приглашение.',
      ),
    );
  }

  const record = normalizeInviteRecord(body);
  if (!record) {
    throw new Error('Сервер вернул некорректный ответ приглашения');
  }
  return record;
}

export async function listMyInvites(
  client: MatrixClient,
): Promise<InviteRecord[]> {
  const token = requireAccessToken(client);
  const response = await fetch(apiUrl('/api/invites'), {
    method: 'GET',
    headers: {
      Accept: 'application/json',
      Authorization: `Bearer ${token}`,
    },
  });
  const body = await safeJson(response);

  if (!response.ok) {
    throw new Error(
      parseApiError(
        response.status,
        body,
        'Не удалось загрузить список приглашений.',
      ),
    );
  }

  const rawList = Array.isArray(body)
    ? body
    : typeof body === 'object' &&
        body !== null &&
        'invites' in body &&
        Array.isArray((body as { invites?: unknown }).invites)
      ? ((body as { invites: unknown[] }).invites)
      : [];

  const result: InviteRecord[] = [];
  for (const item of rawList) {
    const normalized = normalizeInviteRecord(item);
    if (normalized) {
      result.push(normalized);
    }
  }
  return result;
}

export async function revokeInvite(
  client: MatrixClient,
  code: string,
): Promise<void> {
  const token = requireAccessToken(client);
  const response = await fetch(
    apiUrl(`/api/invites/${encodeURIComponent(code.trim())}`),
    {
      method: 'DELETE',
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    },
  );
  if (!response.ok && response.status !== 204) {
    const body = await safeJson(response);
    throw new Error(
      parseApiError(response.status, body, 'Не удалось отозвать приглашение.'),
    );
  }
}
