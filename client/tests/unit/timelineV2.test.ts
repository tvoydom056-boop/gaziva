import { describe, expect, it } from 'vitest';
import {
  aggregateTimelineEvents,
  type TimelineEventLike,
} from '../../src/lib/timelineAggregator';

const ME = '@ivan:chat.gaziva.ru';
const PETR = '@petr:chat.gaziva.ru';

describe('timelineAggregator v2 (edits, reactions, voice transcripts, replies, redactions)', () => {
  it('applies m.replace edits without duplicating bubbles and ignores edits by other senders', () => {
    const events: TimelineEventLike[] = [
      {
        id: '$m1',
        type: 'm.room.message',
        senderId: ME,
        timestamp: 1000,
        content: { msgtype: 'm.text', body: 'Приет' },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$m1-spoof',
        type: 'm.room.message',
        senderId: PETR,
        timestamp: 1500,
        content: {
          msgtype: 'm.text',
          body: '* Взломано',
          'm.new_content': { msgtype: 'm.text', body: 'Взломано' },
          'm.relates_to': { rel_type: 'm.replace', event_id: '$m1' },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$m1-edit',
        type: 'm.room.message',
        senderId: ME,
        timestamp: 2000,
        content: {
          msgtype: 'm.text',
          body: '* Привет!',
          'm.new_content': { msgtype: 'm.text', body: 'Привет!' },
          'm.relates_to': { rel_type: 'm.replace', event_id: '$m1' },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
    ];

    const msgs = aggregateTimelineEvents(events, { myUserId: ME });
    expect(msgs).toHaveLength(1);
    expect(msgs[0]?.body).toBe('Привет!');
    expect(msgs[0]?.edited).toBe(true);
  });

  it('aggregates m.reaction annotations, tracks myReactionEventId, and ignores redacted reactions', () => {
    const events: TimelineEventLike[] = [
      {
        id: '$m1',
        type: 'm.room.message',
        senderId: PETR,
        timestamp: 1000,
        content: { msgtype: 'm.text', body: 'Погнали!' },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$r1',
        type: 'm.reaction',
        senderId: ME,
        timestamp: 1100,
        content: {
          'm.relates_to': { rel_type: 'm.annotation', event_id: '$m1', key: '🔥' },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$r2',
        type: 'm.reaction',
        senderId: PETR,
        timestamp: 1200,
        content: {
          'm.relates_to': { rel_type: 'm.annotation', event_id: '$m1', key: '🔥' },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$r3-removed',
        type: 'm.reaction',
        senderId: ME,
        timestamp: 1300,
        content: {
          'm.relates_to': { rel_type: 'm.annotation', event_id: '$m1', key: '❤️' },
        },
        isRedacted: true,
        isDecryptionFailure: false,
      },
    ];

    const msgs = aggregateTimelineEvents(events, { myUserId: ME });
    expect(msgs[0]?.reactions).toEqual([
      {
        key: '🔥',
        count: 2,
        reactedByMe: true,
        myReactionEventId: '$r1',
      },
    ]);
  });

  it('attaches ru.gaziva.transcript via m.reference without mutating voice media metadata', () => {
    const waveform = [100, 400, 900, 300];
    const encryptedFile = {
      url: 'mxc://chat.gaziva.ru/voice1',
      iv: 'AAAAAAAAAAAAAAAAAAAAAA',
      v: 'v2',
      key: { kty: 'oct', alg: 'A256CTR', ext: true, key_ops: ['encrypt', 'decrypt'], k: 'abc' },
      hashes: { sha256: 'hash' },
    };

    const events: TimelineEventLike[] = [
      {
        id: '$v1',
        type: 'm.room.message',
        senderId: PETR,
        timestamp: 1000,
        content: {
          msgtype: 'm.audio',
          body: 'Голосовое сообщение',
          file: encryptedFile,
          info: { duration: 12000, mimetype: 'audio/webm;codecs=opus', size: 24500 },
          'org.matrix.msc3245.voice': {},
          'org.matrix.msc1767.audio': { duration: 12000, waveform },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$tr1',
        type: 'ru.gaziva.transcript',
        senderId: PETR,
        timestamp: 1500,
        content: {
          'm.relates_to': { rel_type: 'm.reference', event_id: '$v1' },
          text: 'Встречаемся в восемь у метро',
          language: 'ru',
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
    ];

    const msgs = aggregateTimelineEvents(events, { myUserId: ME });
    expect(msgs).toHaveLength(1);
    const voice = msgs[0]!;
    expect(voice.kind).toBe('voice');
    expect(voice.media?.file?.url).toBe('mxc://chat.gaziva.ru/voice1');
    expect(voice.media?.durationMs).toBe(12000);
    expect(voice.media?.waveform).toEqual(waveform);
    expect(voice.transcript).toEqual({
      text: 'Встречаемся в восемь у метро',
      language: 'ru',
    });
  });

  it('resolves m.in_reply_to quotes with fallback and renders redacted messages cleanly', () => {
    const events: TimelineEventLike[] = [
      {
        id: '$deleted',
        type: 'm.room.message',
        senderId: ME,
        timestamp: 1000,
        content: {},
        isRedacted: true,
        isDecryptionFailure: false,
      },
      {
        id: '$orig',
        type: 'm.room.message',
        senderId: PETR,
        timestamp: 2000,
        content: { msgtype: 'm.text', body: 'Берёшь зонт?' },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$reply-ok',
        type: 'm.room.message',
        senderId: ME,
        timestamp: 3000,
        content: {
          msgtype: 'm.text',
          body: 'Да, уже взял',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$orig' } },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
      {
        id: '$reply-missing',
        type: 'm.room.message',
        senderId: ME,
        timestamp: 4000,
        content: {
          msgtype: 'm.text',
          body: 'Ответ на старое',
          'm.relates_to': { 'm.in_reply_to': { event_id: '$unknown-old' } },
        },
        isRedacted: false,
        isDecryptionFailure: false,
      },
    ];

    const msgs = aggregateTimelineEvents(events, {
      myUserId: ME,
      resolveSenderName: (u) => (u === PETR ? 'Пётр' : 'Иван'),
    });

    expect(msgs[0]?.isDeleted).toBe(true);
    expect(msgs[0]?.body).toBe('Сообщение удалено');
    expect(msgs[2]?.replyTo).toEqual({
      eventId: '$orig',
      senderId: PETR,
      senderName: 'Пётр',
      body: 'Берёшь зонт?',
      kind: 'text',
    });
    expect(msgs[3]?.replyTo?.body).toBe('Сообщение недоступно');
  });
});
