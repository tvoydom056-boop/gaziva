import { EventType, MsgType, type MatrixClient } from 'matrix-js-sdk';
import type { TimelineMessage } from '../lib/timelineAggregator';

/**
 * Forwards messages into `targetRoomId`.
 * For encrypted media (image/file/voice), reuses the exact same `EncryptedFile`
 * (mxc + AES key + iv + hashes) without re-uploading; Matrix Megolm re-encrypts
 * the event content (including the file key) for the target room's participants.
 */
export async function forwardMessagesToRoom(
  client: MatrixClient,
  targetRoomId: string,
  messages: readonly TimelineMessage[],
): Promise<void> {
  for (const msg of messages) {
    if (msg.isDeleted || msg.isUndecryptable || msg.kind === 'call') continue;
    const forwardedFrom = msg.senderName || msg.senderId || 'Пользователь';

    if (msg.kind === 'image' && msg.media?.file) {
      await client.sendEvent(targetRoomId, EventType.RoomMessage, {
        msgtype: MsgType.Image,
        body: msg.body || msg.media.filename || 'Фото',
        filename: msg.media.filename || 'photo.jpg',
        file: msg.media.file,
        info: {
          mimetype: msg.media.mimeType,
          size: msg.media.size,
          w: msg.media.width,
          h: msg.media.height,
        },
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': forwardedFrom,
      } as never);
      continue;
    }

    if (msg.kind === 'voice' && msg.media?.file) {
      await client.sendEvent(targetRoomId, EventType.RoomMessage, {
        msgtype: MsgType.Audio,
        body: 'Голосовое сообщение',
        file: msg.media.file,
        info: {
          mimetype: msg.media.mimeType,
          size: msg.media.size,
          duration: msg.media.durationMs,
        },
        'org.matrix.msc3245.voice': {},
        ...(msg.media.waveform
          ? {
              'org.matrix.msc1767.audio': {
                duration: msg.media.durationMs ?? 0,
                waveform: msg.media.waveform,
              },
            }
          : {}),
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': forwardedFrom,
      } as never);
      continue;
    }

    if (msg.kind === 'file' && msg.media?.file) {
      await client.sendEvent(targetRoomId, EventType.RoomMessage, {
        msgtype: MsgType.File,
        body: msg.body || msg.media.filename || 'Файл',
        filename: msg.media.filename || 'file',
        file: msg.media.file,
        info: {
          mimetype: msg.media.mimeType,
          size: msg.media.size,
        },
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': forwardedFrom,
      } as never);
      continue;
    }

    if (msg.body.trim()) {
      await client.sendEvent(targetRoomId, EventType.RoomMessage, {
        msgtype: MsgType.Text,
        body: msg.body,
        'ru.gaziva.forwarded': true,
        'ru.gaziva.forwarded_from': forwardedFrom,
      } as never);
    }
  }
}
