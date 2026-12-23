import { RelationType, type MatrixClient } from 'matrix-js-sdk';

export const TRANSCRIPT_EVENT_TYPE = 'ru.gaziva.transcript' as const;
export const MAX_TRANSCRIBE_BYTES = 20 * 1024 * 1024;

export interface TranscribeResponse {
  text: string;
  language?: string;
}

function extensionForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  return 'webm';
}

/**
 * Sends a decrypted or freshly recorded audio Blob to POST /api/transcribe
 * authenticated with the current Matrix access token.
 */
export async function transcribeAudioBlob(
  client: MatrixClient,
  blob: Blob,
): Promise<TranscribeResponse> {
  if (blob.size > MAX_TRANSCRIBE_BYTES) {
    throw new Error('Голосовое сообщение превышает лимит 20 МБ для расшифровки');
  }
  const token = client.getAccessToken();
  if (!token) {
    throw new Error('Нет активной сессии для расшифровки');
  }

  const formData = new FormData();
  const ext = extensionForMime(blob.type || 'audio/webm');
  formData.append('file', blob, `voice.${ext}`);

  const response = await fetch('/api/transcribe', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });

  if (response.status === 401) {
    throw new Error('Сессия отклонена сервером расшифровки');
  }
  if (response.status === 413) {
    throw new Error('Аудиофайл слишком большой для расшифровки');
  }
  if (!response.ok) {
    throw new Error(`Ошибка расшифровки (${response.status})`);
  }

  const data: unknown = await response.json();
  if (
    typeof data !== 'object' ||
    data === null ||
    !('text' in data) ||
    typeof (data as { text: unknown }).text !== 'string'
  ) {
    throw new Error('Некорректный ответ сервиса расшифровки');
  }

  const text = (data as { text: string }).text.trim();
  const language =
    'language' in data && typeof (data as { language: unknown }).language === 'string'
      ? (data as { language: string }).language
      : undefined;

  return { text, language };
}

/**
 * Publishes the STT transcript as a separate encrypted Megolm room event (`ru.gaziva.transcript`)
 * linked via `m.reference` to `voiceEventId`, never overwriting the original voice event.
 */
export async function publishTranscriptEvent(
  client: MatrixClient,
  roomId: string,
  voiceEventId: string,
  text: string,
  language?: string,
): Promise<void> {
  if (!voiceEventId || !text.trim()) return;

  await client.sendEvent(roomId, TRANSCRIPT_EVENT_TYPE, {
    'm.relates_to': {
      rel_type: RelationType.Reference,
      event_id: voiceEventId,
    },
    text: text.trim(),
    ...(language ? { language } : {}),
  });
}
