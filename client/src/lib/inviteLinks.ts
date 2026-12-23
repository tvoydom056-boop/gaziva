export const USERNAME_REGEX = /^[a-z0-9._-]{2,32}$/;
export const INVITE_CODE_REGEX = /^[A-Za-z0-9_-]{4,128}$/;

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export interface ParsedChatTarget {
  username: string;
  userId: string;
}

export function extractLocalpart(userId: string): string {
  const trimmed = userId.trim();
  if (!trimmed) return '';
  const withoutAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
  const colonIdx = withoutAt.indexOf(':');
  return colonIdx === -1 ? withoutAt : withoutAt.slice(0, colonIdx);
}

export function validateUsername(raw: string): ValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, error: 'Введите логин' };
  }
  if (trimmed.length < 2 || trimmed.length > 32) {
    return { valid: false, error: 'Логин должен быть от 2 до 32 символов' };
  }
  if (!USERNAME_REGEX.test(trimmed)) {
    return {
      valid: false,
      error: 'Допустимы только строчные латинские буквы, цифры и . _ -',
    };
  }
  return { valid: true };
}

export function validatePassword(raw: string): ValidationResult {
  if (!raw || raw.length < 8) {
    return { valid: false, error: 'Пароль должен быть не короче 8 символов' };
  }
  if (raw.length > 256) {
    return { valid: false, error: 'Пароль слишком длинный (макс. 256 символов)' };
  }
  return { valid: true };
}

export function parseInviteParam(search: string): string | null {
  try {
    const params = new URLSearchParams(search);
    const raw = params.get('invite')?.trim() ?? '';
    if (!raw || !INVITE_CODE_REGEX.test(raw)) {
      return null;
    }
    return raw;
  } catch {
    return null;
  }
}

/**
 * Strictly parses `?chat=<login>` bound to the current homeserver `serverName`.
 * Any foreign server domain (e.g. `@bob:evil.org` or `bob:evil.org`) is rejected.
 */
export function parseChatParam(
  search: string,
  serverName: string,
): ParsedChatTarget | null {
  const expectedServer = serverName.trim().toLowerCase();
  if (!expectedServer) return null;

  try {
    const params = new URLSearchParams(search);
    const raw = params.get('chat')?.trim() ?? '';
    if (!raw) return null;

    let localpart = raw;
    if (localpart.startsWith('@')) {
      localpart = localpart.slice(1);
    }

    const colonIdx = localpart.indexOf(':');
    if (colonIdx !== -1) {
      const domain = localpart.slice(colonIdx + 1).toLowerCase();
      if (domain !== expectedServer) {
        return null;
      }
      localpart = localpart.slice(0, colonIdx);
    }

    const normalized = localpart.toLowerCase();
    if (!USERNAME_REGEX.test(normalized)) {
      return null;
    }

    return {
      username: normalized,
      userId: `@${normalized}:${expectedServer}`,
    };
  } catch {
    return null;
  }
}

export function buildProfileLink(origin: string, userId: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const localpart = extractLocalpart(userId).toLowerCase();
  return `${cleanOrigin}/?chat=${encodeURIComponent(localpart)}`;
}

export function buildInviteLink(origin: string, code: string): string {
  const cleanOrigin = origin.replace(/\/+$/, '');
  return `${cleanOrigin}/?invite=${encodeURIComponent(code.trim())}`;
}
