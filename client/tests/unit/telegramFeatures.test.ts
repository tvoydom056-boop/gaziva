import { describe, expect, it, vi } from 'vitest';
import type { MatrixClient } from 'matrix-js-sdk';
import {
  aggregateTimelineEvents,
  type TimelineMessage,
} from '../../src/lib/timelineAggregator';
import { isVoiceHeard, markVoiceHeard } from '../../src/lib/voiceHeard';
import { forwardMessagesToRoom } from '../../src/matrix/forward';

describe('Telegram features', () => {
  it('forwards text and reuses EncryptedFile without re-uploading media', async () => {
    const sendEvent = vi.fn(async () => ({ event_id: '$fwd' }));
    const fakeClient = { sendEvent } as unknown as MatrixClient;

    const encryptedFile = {
      url: 'mxc://chat.gaziva.ru/abc123',
      iv: 'iv-val',
      v: 'v2',
      key: {
        kty: 'oct',
        key_ops: ['encrypt', 'decrypt'],
        alg: 'A256CTR',
        k: 'secret-key',
        ext: true,
      },
      hashes: { sha256: 'hash-val' },
    };

    const msgs: TimelineMessage[] = [
      {
        id: '$m1',
        senderId: '@anna:s',
        senderName: 'Анна',
        kind: 'text',
        body: 'Привет всем',
        timestamp: 1000,
        isOwn: false,
        status: null,
        isUndecryptable: false,
      },
      {
        id: '$m2',
        senderId: '@anna:s',
        senderName: 'Анна',
        kind: 'image',
        body: 'photo.jpg',
        timestamp: 2000,
        isOwn: false,
        status: null,
        isUndecryptable: false,
        media: {
          file: encryptedFile,
          mimeType: 'image/jpeg',
          filename: 'photo.jpg',
          size: 12345,
          width: 800,
          height: 600,
        },
      },
    ];

    await forwardMessagesToRoom(fakeClient, '!target:s', msgs);

    expect(sendEvent).toHaveBeenCalledTimes(2);
    expect(sendEvent).toHaveBeenNthCalledWith(
      1,
      '!target:s',
      'm.room.message',
      expect.objectContaining({
        msgtype: 'm.text',
        body: 'Привет всем',
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': 'Анна',
      }),
    );
    expect(sendEvent).toHaveBeenNthCalledWith(
      2,
      '!target:s',
      'm.room.message',
      expect.objectContaining({
        msgtype: 'm.image',
        file: encryptedFile,
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': 'Анна',
      }),
    );
  });

  it('aggregates silent, forwarded, and m.mentions metadata on timeline messages', () => {
    const msgs = aggregateTimelineEvents(
      [
        {
          id: '$ev1',
          type: 'm.room.message',
          senderId: '@petr:s',
          timestamp: 1000,
          isRedacted: false,
          isDecryptionFailure: false,
          content: {
            msgtype: 'm.text',
            body: 'Привет @ivan',
            'ru.gaziva.silent': true,
            'ru.gaziva.forwarded': true,
            'ru.gaziva.forwarded_from': 'Ольга',
            'm.mentions': { user_ids: ['@ivan:s'] },
          },
        },
      ],
      { myUserId: '@ivan:s' },
    );

    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.isSilent).toBe(true);
    expect(msgs[0]?.isForwarded).toBe(true);
    expect(msgs[0]?.forwardedFrom).toBe('Ольга');
    expect(msgs[0]?.mentions).toEqual(['@ivan:s']);
  });

  it('tracks voice heard state persistently', () => {
    expect(isVoiceHeard('$voice-new-1')).toBe(false);
    markVoiceHeard('$voice-new-1');
    expect(isVoiceHeard('$voice-new-1')).toBe(true);
  });
});
