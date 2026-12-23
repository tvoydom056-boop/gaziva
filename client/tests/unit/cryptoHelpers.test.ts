import { describe, expect, it } from 'vitest';
import { base64UrlToUint8Array } from '../../src/lib/base64url';
import {
  getRecoveryKeyLast4,
  isPlausibleRecoveryKey,
  normalizeRecoveryKey,
  verifyRecoveryKeyLast4,
} from '../../src/lib/recoveryKey';

describe('base64UrlToUint8Array', () => {
  it('decodes base64url strings with URL-safe characters and no padding', () => {
    // 0xfb, 0xff, 0xfe -> base64 "+//+" -> base64url "-__-"
    const bytes = base64UrlToUint8Array('-__-');
    expect(Array.from(bytes)).toEqual([0xfb, 0xff, 0xfe]);
  });

  it('decodes a 65-byte uncompressed P-256 VAPID public key', () => {
    // 65 bytes of 0x04 followed by 0x01..0x40
    const raw = new Uint8Array(65);
    raw[0] = 0x04;
    for (let i = 1; i < 65; i += 1) {
      raw[i] = i;
    }
    const b64 = btoa(String.fromCharCode(...raw))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');

    const decoded = base64UrlToUint8Array(b64);
    expect(decoded.byteLength).toBe(65);
    expect(decoded[0]).toBe(0x04);
    expect(decoded[64]).toBe(64);
  });

  it('throws on empty or malformed base64url input', () => {
    expect(() => base64UrlToUint8Array('')).toThrow();
    expect(() => base64UrlToUint8Array('   ')).toThrow();
    expect(() => base64UrlToUint8Array('abc$def')).toThrow();
  });
});

describe('recoveryKey helpers', () => {
  const sampleKey = 'EsTc 5n2B 9xKp 7mQr 4vWz 8jYh 3cDf 6gLn 2bXk 9pRs 5tUv Wx7Z';

  it('normalizes whitespace and extracts last 4 characters', () => {
    expect(normalizeRecoveryKey('  EsTc   5n2B\nWx7Z  ')).toBe('EsTc 5n2B Wx7Z');
    expect(getRecoveryKeyLast4(sampleKey)).toBe('Wx7Z');
  });

  it('validates exact last 4 characters case-sensitively', () => {
    expect(verifyRecoveryKeyLast4(sampleKey, 'Wx7Z')).toBe(true);
    expect(verifyRecoveryKeyLast4(sampleKey, ' Wx7Z ')).toBe(true);
    expect(verifyRecoveryKeyLast4(sampleKey, 'wx7z')).toBe(false);
    expect(verifyRecoveryKeyLast4(sampleKey, 'Wx7')).toBe(false);
    expect(verifyRecoveryKeyLast4(sampleKey, '5tUvWx7Z')).toBe(false);
  });

  it('checks plausibility of Matrix Base58 recovery keys', () => {
    expect(isPlausibleRecoveryKey(sampleKey)).toBe(true);
    expect(isPlausibleRecoveryKey('too-short')).toBe(false);
    expect(isPlausibleRecoveryKey('0000 OOOO IIII llll 1111')).toBe(false);
  });
});
