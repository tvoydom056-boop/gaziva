import type { EncryptedFile } from 'matrix-js-sdk/lib/@types/media';

export type EncryptedFileWithoutUrl = Omit<EncryptedFile, 'url'>;

export interface EncryptAttachmentResult {
  ciphertext: Uint8Array<ArrayBuffer>;
  file: EncryptedFileWithoutUrl;
}

function bytesToBinaryString(bytes: Uint8Array): string {
  const chunkSize = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    parts.push(String.fromCharCode(...slice));
  }
  return parts.join('');
}

export function toUnpaddedBase64(bytes: Uint8Array): string {
  return btoa(bytesToBinaryString(bytes)).replace(/=+$/g, '');
}

export function toUnpaddedBase64Url(bytes: Uint8Array): string {
  return toUnpaddedBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_');
}

export function fromBase64(encoded: string): Uint8Array<ArrayBuffer> {
  const cleaned = encoded.trim().replace(/-/g, '+').replace(/_/g, '/');
  const paddingLength = (4 - (cleaned.length % 4)) % 4;
  const padded = cleaned + '='.repeat(paddingLength);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Encrypts a binary attachment per Matrix Spec `EncryptedFile` (v2):
 * - AES-CTR with 256-bit key
 * - 16-byte IV = 8 random bytes + 8 zero bytes, counter length 64
 * - JWK with unpadded base64url `k`
 * - SHA-256 of ciphertext in `hashes.sha256` (unpadded base64)
 */
export async function encryptAttachment(
  plaintext: ArrayBuffer,
): Promise<EncryptAttachmentResult> {
  const cryptoKey = await crypto.subtle.generateKey(
    { name: 'AES-CTR', length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );

  // Matrix spec: 64-bit random prefix + 64-bit zero counter suffix
  const ivBuffer = new ArrayBuffer(16);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv.subarray(0, 8));

  const encryptedBuf = await crypto.subtle.encrypt(
    {
      name: 'AES-CTR',
      counter: iv,
      length: 64,
    },
    cryptoKey,
    plaintext,
  );

  const ciphertextBuffer = new ArrayBuffer(encryptedBuf.byteLength);
  const ciphertext = new Uint8Array(ciphertextBuffer);
  ciphertext.set(new Uint8Array(encryptedBuf));

  const digestBuf = await crypto.subtle.digest('SHA-256', ciphertext);
  const sha256 = toUnpaddedBase64(new Uint8Array(digestBuf));

  const exportedJwk = await crypto.subtle.exportKey('jwk', cryptoKey);
  if (!exportedJwk.k) {
    throw new Error('Failed to export AES-CTR JWK key material');
  }
  const unpaddedK = exportedJwk.k.replace(/=+$/g, '');

  const file: EncryptedFileWithoutUrl = {
    v: 'v2',
    key: {
      kty: 'oct',
      key_ops: ['encrypt', 'decrypt'],
      alg: 'A256CTR',
      k: unpaddedK,
      ext: true,
    },
    iv: toUnpaddedBase64(iv),
    hashes: {
      sha256,
    },
  };

  return { ciphertext, file };
}

/**
 * Verifies ciphertext SHA-256 hash BEFORE decrypting per Matrix Spec `EncryptedFile` (v2).
 * Throws if version, hash, IV, or key are invalid or tampered.
 */
export async function decryptAttachment(
  ciphertext: ArrayBuffer,
  file: EncryptedFile | EncryptedFileWithoutUrl,
): Promise<ArrayBuffer> {
  if (file.v !== 'v2') {
    throw new Error(`Unsupported encrypted attachment version: ${file.v}`);
  }

  const expectedHash = file.hashes?.sha256;
  if (!expectedHash) {
    throw new Error('Encrypted attachment is missing SHA-256 hash');
  }

  const actualDigest = await crypto.subtle.digest('SHA-256', ciphertext);
  const actualHash = toUnpaddedBase64(new Uint8Array(actualDigest));
  const normalizedExpected = expectedHash.replace(/=+$/g, '');

  if (!constantTimeEqual(actualHash, normalizedExpected)) {
    throw new Error('Контрольная сумма вложения не совпадает (файл повреждён)');
  }

  const iv = fromBase64(file.iv);
  if (iv.byteLength !== 16) {
    throw new Error('Invalid AES-CTR IV length');
  }

  const cryptoKey = await crypto.subtle.importKey(
    'jwk',
    {
      kty: file.key.kty,
      alg: file.key.alg,
      k: file.key.k,
      ext: true,
      key_ops: ['encrypt', 'decrypt'],
    },
    { name: 'AES-CTR' },
    false,
    ['decrypt'],
  );

  return crypto.subtle.decrypt(
    {
      name: 'AES-CTR',
      counter: iv,
      length: 64,
    },
    cryptoKey,
    ciphertext,
  );
}

/**
 * Converts a Matrix `mxc://server/mediaId` URI to an MSC3916 authenticated download URL:
 * `${baseUrl}/_matrix/client/v1/media/download/${server}/${mediaId}`
 */
export function mxcToAuthenticatedDownloadUrl(
  baseUrl: string,
  mxcUrl: string,
): string {
  const trimmed = mxcUrl.trim();
  if (!trimmed.startsWith('mxc://')) {
    throw new Error('Invalid MXC URI');
  }
  const rest = trimmed.slice('mxc://'.length);
  const slashIdx = rest.indexOf('/');
  if (slashIdx <= 0 || slashIdx === rest.length - 1) {
    throw new Error('Malformed MXC URI');
  }

  const serverName = rest.slice(0, slashIdx);
  const mediaId = rest.slice(slashIdx + 1);
  if (mediaId.includes('/')) {
    throw new Error('Malformed MXC mediaId');
  }

  const cleanBase = baseUrl.replace(/\/+$/, '');
  return `${cleanBase}/_matrix/client/v1/media/download/${encodeURIComponent(serverName)}/${encodeURIComponent(mediaId)}`;
}
