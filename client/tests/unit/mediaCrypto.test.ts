import { describe, expect, it } from 'vitest';
import {
  decryptAttachment,
  encryptAttachment,
  fromBase64,
  mxcToAuthenticatedDownloadUrl,
} from '../../src/matrix/mediaCrypto';

describe('mediaCrypto (Matrix Spec EncryptedFile v2 + MSC3916)', () => {
  it('performs AES-CTR-256 + SHA-256 round-trip encryption and decryption', async () => {
    const originalBytes = new Uint8Array(4096);
    for (let i = 0; i < originalBytes.length; i += 1) {
      originalBytes[i] = (i * 31 + 7) & 0xff;
    }

    const { ciphertext, file } = await encryptAttachment(originalBytes.buffer);

    expect(ciphertext.byteLength).toBe(originalBytes.byteLength);
    expect(ciphertext).not.toEqual(originalBytes);

    // Format assertions per Matrix spec
    expect(file.v).toBe('v2');
    expect(file.key.kty).toBe('oct');
    expect(file.key.alg).toBe('A256CTR');
    expect(file.key.ext).toBe(true);
    expect(file.key.key_ops).toEqual(['encrypt', 'decrypt']);
    expect(file.key.k.includes('=')).toBe(false);
    expect(file.iv.includes('=')).toBe(false);
    expect(file.hashes.sha256?.includes('=')).toBe(false);

    // 16-byte IV: 8 random bytes + 8 zero bytes
    const ivBytes = fromBase64(file.iv);
    expect(ivBytes.byteLength).toBe(16);
    expect(Array.from(ivBytes.subarray(8))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);

    const decrypted = await decryptAttachment(ciphertext.buffer, file);
    expect(new Uint8Array(decrypted)).toEqual(originalBytes);
  });

  it('rejects tampered ciphertext via SHA-256 verification before decryption', async () => {
    const payload = new TextEncoder().encode('Секретное фото Gaziva').buffer;
    const { ciphertext, file } = await encryptAttachment(payload);

    const tampered = new Uint8Array(ciphertext);
    tampered[0] = (tampered[0] ?? 0) ^ 0xff;

    await expect(
      decryptAttachment(tampered.buffer, file),
    ).rejects.toThrow(/Контрольная сумма/);
  });

  it('rejects missing hash or unsupported EncryptedFile version', async () => {
    const payload = new TextEncoder().encode('hello').buffer;
    const { ciphertext, file } = await encryptAttachment(payload);

    await expect(
      decryptAttachment(ciphertext.buffer, { ...file, v: 'v1' }),
    ).rejects.toThrow(/Unsupported/);

    await expect(
      decryptAttachment(ciphertext.buffer, { ...file, hashes: {} }),
    ).rejects.toThrow(/SHA-256/);
  });

  it('builds MSC3916 authenticated media download URLs and rejects invalid MXC URIs', () => {
    expect(
      mxcToAuthenticatedDownloadUrl(
        'https://chat.gaziva.ru/',
        'mxc://chat.gaziva.ru/AbCdEf123456',
      ),
    ).toBe(
      'https://chat.gaziva.ru/_matrix/client/v1/media/download/chat.gaziva.ru/AbCdEf123456',
    );

    expect(() =>
      mxcToAuthenticatedDownloadUrl('https://chat.gaziva.ru', 'https://evil.test/a'),
    ).toThrow(/Invalid MXC/);

    expect(() =>
      mxcToAuthenticatedDownloadUrl('https://chat.gaziva.ru', 'mxc://chat.gaziva.ru/a/b'),
    ).toThrow(/Malformed/);
  });
});
