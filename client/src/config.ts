function stripTrailingSlash(url: string): string {
  return url.replace(/\/+$/, '');
}

const defaultOrigin =
  typeof window !== 'undefined' ? window.location.origin : 'https://chat.gaziva.ru';
const rawHost =
  typeof window !== 'undefined' ? window.location.hostname : 'chat.gaziva.ru';
const defaultHost =
  rawHost === 'localhost' || rawHost === '127.0.0.1' ? 'chat.gaziva.ru' : rawHost;

export const config = {
  baseUrl: stripTrailingSlash(
    (import.meta.env.VITE_MATRIX_BASE_URL as string | undefined)?.trim() || defaultOrigin,
  ),
  serverName:
    (import.meta.env.VITE_MATRIX_SERVER_NAME as string | undefined)?.trim() || defaultHost,
  partnerUserId:
    (import.meta.env.VITE_PARTNER_USER_ID as string | undefined)?.trim() || '',
  vapidPublicKey:
    (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() || '',
  pushAppId: 'ru.gaziva.web',
  pushGatewayUrl: 'http://sygnal:5000/_matrix/push/v1/notify',
} as const;
