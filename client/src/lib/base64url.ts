/**
 * Converts a base64url-encoded string (such as a VAPID public key)
 * into a Uint8Array backed by a concrete ArrayBuffer for Web Push APIs.
 */
export function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const cleaned = base64Url.trim();
  if (!cleaned) {
    throw new Error('Empty base64url string');
  }
  if (!/^[A-Za-z0-9\-_]+={0,2}$/.test(cleaned)) {
    throw new Error('Invalid base64url characters');
  }

  const normalized = cleaned.replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (normalized.length % 4)) % 4;
  const padded = normalized + '='.repeat(paddingLength);

  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}
