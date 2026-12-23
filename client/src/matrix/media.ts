import {
  EventType,
  MsgType,
  type MatrixClient,
  type ISendEventResponse,
} from 'matrix-js-sdk';
import type {
  AudioContent,
  EncryptedFile,
  FileContent,
  ImageContent,
} from 'matrix-js-sdk/lib/@types/media';
import { MediaLruCache } from '../lib/mediaLruCache';
import type { VoiceRecordingResult } from '../lib/voiceRecorder';
import {
  decryptAttachment,
  encryptAttachment,
  mxcToAuthenticatedDownloadUrl,
} from './mediaCrypto';

export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;
const MAX_IMAGE_DIMENSION = 1920;
const IMAGE_COMPRESS_QUALITY = 0.84;

export interface CompressedImageResult {
  blob: Blob;
  width: number;
  height: number;
  mimeType: string;
}

export interface DecryptedMediaHandle {
  url: string;
  blob: Blob;
  revoke: () => void;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Не удалось прочитать изображение'));
    img.src = src;
  });
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mimeType: string,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

/**
 * Compresses large photos via HTML5 Canvas (max side 1920px, quality 0.84),
 * automatically stripping EXIF metadata.
 */
export async function compressImageFile(file: File): Promise<CompressedImageResult> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Размер файла превышает лимит 50 МБ');
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;

    const scale =
      Math.max(srcW, srcH) > MAX_IMAGE_DIMENSION
        ? MAX_IMAGE_DIMENSION / Math.max(srcW, srcH)
        : 1;
    const width = Math.max(1, Math.round(srcW * scale));
    const height = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        blob: file,
        width: srcW,
        height: srcH,
        mimeType: file.type || 'image/jpeg',
      };
    }

    ctx.drawImage(img, 0, 0, width, height);

    const targetMime =
      file.type === 'image/png' ? 'image/webp' : 'image/jpeg';
    let blob = await canvasToBlob(canvas, targetMime, IMAGE_COMPRESS_QUALITY);
    if (!blob && targetMime !== 'image/jpeg') {
      blob = await canvasToBlob(canvas, 'image/jpeg', IMAGE_COMPRESS_QUALITY);
    }

    if (!blob) {
      return {
        blob: file,
        width: srcW,
        height: srcH,
        mimeType: file.type || 'image/jpeg',
      };
    }

    return {
      blob,
      width,
      height,
      mimeType: blob.type || targetMime,
    };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/**
 * Encrypts a Blob locally and uploads ONLY ciphertext with `application/octet-stream`
 * and `includeFilename: false` so the homeserver never sees plaintext or filenames.
 */
export async function uploadEncryptedAttachment(
  client: MatrixClient,
  blob: Blob,
): Promise<EncryptedFile> {
  if (blob.size > MAX_UPLOAD_BYTES) {
    throw new Error('Размер вложения превышает лимит 50 МБ');
  }

  const plaintext = await blob.arrayBuffer();
  const { ciphertext, file } = await encryptAttachment(plaintext);

  const encryptedBlob = new Blob([ciphertext], {
    type: 'application/octet-stream',
  });

  const uploaded = await client.uploadContent(encryptedBlob, {
    type: 'application/octet-stream',
    includeFilename: false,
  });

  return {
    ...file,
    url: uploaded.content_uri,
  };
}

/**
 * Downloads encrypted media via MSC3916 authenticated endpoint (`/_matrix/client/v1/media/download/...`),
 * validates SHA-256 and decrypts locally, returning an Object URL with cleanup helper.
 */
export async function downloadAndDecryptBlobUrl(
  client: MatrixClient,
  file: EncryptedFile,
  mimeType = 'application/octet-stream',
): Promise<DecryptedMediaHandle> {
  const token = client.getAccessToken();
  if (!token) {
    throw new Error('Нет токена доступа для загрузки медиа');
  }

  const downloadUrl = mxcToAuthenticatedDownloadUrl(
    client.getHomeserverUrl(),
    file.url,
  );
  const response = await fetch(downloadUrl, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    throw new Error(`Не удалось загрузить файл (${response.status})`);
  }

  const ciphertext = await response.arrayBuffer();
  const plaintext = await decryptAttachment(ciphertext, file);
  const blob = new Blob([plaintext], { type: mimeType });
  const url = URL.createObjectURL(blob);

  return {
    url,
    blob,
    revoke: () => URL.revokeObjectURL(url),
  };
}

// Bounded LRU cache (40 entries) for decrypted media Object URLs.
// Lifecycle of cached URLs is owned by this cache — consumers MUST NOT revoke them directly.
const decryptedMediaLruCache = new MediaLruCache(40);
const inFlightDecryptedMedia = new Map<string, Promise<string>>();

export function getEncryptedFileCacheKey(file: EncryptedFile): string {
  const sha256 =
    file.hashes && typeof file.hashes.sha256 === 'string'
      ? file.hashes.sha256
      : '';
  return `${file.url}:${sha256}`;
}

/**
 * Downloads & decrypts an EncryptedFile via MSC3916 + SHA-256 verification,
 * returning a cached `blob:` URL managed by the bounded LRU cache (capacity 40).
 * Callers MUST NOT call `URL.revokeObjectURL` on the returned URL.
 */
export async function downloadAndDecryptCachedBlobUrl(
  client: MatrixClient,
  file: EncryptedFile,
  mimeType = 'application/octet-stream',
): Promise<string> {
  const cacheKey = getEncryptedFileCacheKey(file);
  const cached = decryptedMediaLruCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const inFlight = inFlightDecryptedMedia.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const task = (async (): Promise<string> => {
    const handle = await downloadAndDecryptBlobUrl(client, file, mimeType);
    decryptedMediaLruCache.set(cacheKey, handle.url);
    return handle.url;
  })();

  inFlightDecryptedMedia.set(cacheKey, task);
  try {
    return await task;
  } finally {
    inFlightDecryptedMedia.delete(cacheKey);
  }
}

export function getCachedDecryptedMediaUrl(
  file: EncryptedFile,
): string | undefined {
  return decryptedMediaLruCache.get(getEncryptedFileCacheKey(file));
}

// Authenticated avatar / unencrypted MXC cache (MSC3916)
const authenticatedMxcCache = new Map<string, string>();
const inFlightMxcRequests = new Map<string, Promise<string | null>>();

export async function downloadAuthenticatedMxcUrl(
  client: MatrixClient,
  mxcUrl: string,
): Promise<string | null> {
  if (!mxcUrl || !mxcUrl.startsWith('mxc://')) {
    return null;
  }

  const cached = authenticatedMxcCache.get(mxcUrl);
  if (cached) {
    return cached;
  }

  const existingPromise = inFlightMxcRequests.get(mxcUrl);
  if (existingPromise) {
    return existingPromise;
  }

  const promise = (async (): Promise<string | null> => {
    try {
      const token = client.getAccessToken();
      if (!token) return null;
      const downloadUrl = mxcToAuthenticatedDownloadUrl(
        client.getHomeserverUrl(),
        mxcUrl,
      );
      const response = await fetch(downloadUrl, {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      });
      if (!response.ok) return null;
      const blob = await response.blob();
      const objectUrl = URL.createObjectURL(blob);
      authenticatedMxcCache.set(mxcUrl, objectUrl);
      return objectUrl;
    } catch {
      return null;
    } finally {
      inFlightMxcRequests.delete(mxcUrl);
    }
  })();

  inFlightMxcRequests.set(mxcUrl, promise);
  return promise;
}

export function revokeAllCachedMxcUrls(): void {
  for (const objectUrl of authenticatedMxcCache.values()) {
    URL.revokeObjectURL(objectUrl);
  }
  authenticatedMxcCache.clear();
  inFlightMxcRequests.clear();
}

export function revokeAllCachedMediaUrls(): void {
  decryptedMediaLruCache.clear();
  inFlightDecryptedMedia.clear();
  revokeAllCachedMxcUrls();
}

export async function sendEncryptedImage(
  client: MatrixClient,
  roomId: string,
  file: File,
  caption?: string,
  replyToEventId?: string,
): Promise<ISendEventResponse> {
  const compressed = await compressImageFile(file);
  const encryptedFile = await uploadEncryptedAttachment(client, compressed.blob);

  const trimmedCaption = caption?.trim();
  const baseContent: ImageContent = {
    msgtype: MsgType.Image,
    body: trimmedCaption || file.name || 'Фото',
    filename: file.name || 'photo.jpg',
    file: encryptedFile,
    info: {
      mimetype: compressed.mimeType,
      size: compressed.blob.size,
      w: compressed.width,
      h: compressed.height,
    },
  };

  if (replyToEventId) {
    return client.sendEvent(roomId, EventType.RoomMessage, {
      ...baseContent,
      'm.relates_to': {
        'm.in_reply_to': {
          event_id: replyToEventId,
        },
      },
    });
  }

  return client.sendEvent(roomId, EventType.RoomMessage, baseContent);
}

export async function sendEncryptedFile(
  client: MatrixClient,
  roomId: string,
  file: File,
  caption?: string,
  replyToEventId?: string,
): Promise<ISendEventResponse> {
  if (file.size > MAX_UPLOAD_BYTES) {
    throw new Error('Размер файла превышает лимит 50 МБ');
  }

  const encryptedFile = await uploadEncryptedAttachment(client, file);
  const trimmedCaption = caption?.trim();
  const baseContent: FileContent = {
    msgtype: MsgType.File,
    body: trimmedCaption || file.name || 'Файл',
    filename: file.name || 'file',
    file: encryptedFile,
    info: {
      mimetype: file.type || 'application/octet-stream',
      size: file.size,
    },
  };

  if (replyToEventId) {
    return client.sendEvent(roomId, EventType.RoomMessage, {
      ...baseContent,
      'm.relates_to': {
        'm.in_reply_to': {
          event_id: replyToEventId,
        },
      },
    });
  }

  return client.sendEvent(roomId, EventType.RoomMessage, baseContent);
}

export async function sendEncryptedVoice(
  client: MatrixClient,
  roomId: string,
  recording: VoiceRecordingResult,
  replyToEventId?: string,
): Promise<ISendEventResponse> {
  const encryptedFile = await uploadEncryptedAttachment(client, recording.blob);

  const baseContent: AudioContent = {
    msgtype: MsgType.Audio,
    body: 'Голосовое сообщение',
    file: encryptedFile,
    info: {
      duration: recording.durationMs,
      mimetype: recording.mimeType,
      size: recording.blob.size,
    },
    'org.matrix.msc3245.voice': {},
    'org.matrix.msc1767.audio': {
      duration: recording.durationMs,
      waveform: recording.waveform,
    },
  };

  if (replyToEventId) {
    return client.sendEvent(roomId, EventType.RoomMessage, {
      ...baseContent,
      'm.relates_to': {
        'm.in_reply_to': {
          event_id: replyToEventId,
        },
      },
    });
  }

  return client.sendEvent(roomId, EventType.RoomMessage, baseContent);
}

export async function uploadProfileAvatar(
  client: MatrixClient,
  file: File,
): Promise<string> {
  const compressed = await compressImageFile(file);
  const uploaded = await client.uploadContent(compressed.blob, {
    type: compressed.mimeType,
    includeFilename: false,
  });
  await client.setAvatarUrl(uploaded.content_uri);
  return uploaded.content_uri;
}
