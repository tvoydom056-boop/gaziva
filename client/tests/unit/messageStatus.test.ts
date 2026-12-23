import { describe, expect, it } from 'vitest';
import { computeMessageStatus } from '../../src/lib/messageStatus';

describe('computeMessageStatus', () => {
  it('returns null for incoming messages', () => {
    expect(
      computeMessageStatus({ isOwn: false, sdkStatus: 'sent', isReadByPartner: true }),
    ).toBeNull();
  });

  it('maps queued, encrypting, and sending states to sending', () => {
    for (const sdkStatus of ['queued', 'encrypting', 'sending'] as const) {
      expect(
        computeMessageStatus({ isOwn: true, sdkStatus, isReadByPartner: false }),
      ).toBe('sending');
    }
  });

  it('maps not_sent and cancelled to failed', () => {
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: 'not_sent', isReadByPartner: false }),
    ).toBe('failed');
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: 'cancelled', isReadByPartner: false }),
    ).toBe('failed');
  });

  it('distinguishes sent vs read based on partner read receipt', () => {
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: 'sent', isReadByPartner: false }),
    ).toBe('sent');
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: 'sent', isReadByPartner: true }),
    ).toBe('read');
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: null, isReadByPartner: true }),
    ).toBe('read');
    expect(
      computeMessageStatus({ isOwn: true, sdkStatus: null, isReadByPartner: false }),
    ).toBe('sent');
  });
});
