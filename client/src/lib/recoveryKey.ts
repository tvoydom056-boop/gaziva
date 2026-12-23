export function normalizeRecoveryKey(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function stripRecoveryKeySpaces(raw: string): string {
  return raw.replace(/\s+/g, '');
}

export function getRecoveryKeyLast4(recoveryKey: string): string {
  const compact = stripRecoveryKeySpaces(recoveryKey);
  if (compact.length < 4) {
    return '';
  }
  return compact.slice(-4);
}

/**
 * Verifies that the user entered the exact last 4 non-whitespace characters
 * of the generated recovery key (case-sensitive).
 */
export function verifyRecoveryKeyLast4(expectedKey: string, userInput: string): boolean {
  const expectedLast4 = getRecoveryKeyLast4(expectedKey);
  if (expectedLast4.length !== 4) {
    return false;
  }
  const actual = stripRecoveryKeySpaces(userInput);
  return actual.length === 4 && actual === expectedLast4;
}

/**
 * Lightweight format check before passing the recovery key to Matrix SDK decodeRecoveryKey.
 * Matrix recovery keys are Base58 strings (often grouped in 4-char blocks with spaces).
 */
export function isPlausibleRecoveryKey(raw: string): boolean {
  const compact = stripRecoveryKeySpaces(raw);
  if (compact.length < 16) {
    return false;
  }
  return /^[1-9A-HJ-NP-Za-km-z]+$/.test(compact);
}
