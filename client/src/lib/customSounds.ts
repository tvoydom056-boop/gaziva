import { createAudioContext } from './audioDevices';

export const CUSTOM_SOUNDS_DB = 'gaziva-custom-sounds';
const SOUNDS_STORE = 'sounds';

export const MAX_MESSAGE_SOUND_BYTES = 1 * 1024 * 1024; // 1 MB
export const MAX_RINGTONE_SOUND_BYTES = 5 * 1024 * 1024; // 5 MB
export const MAX_RINGTONE_DURATION_SEC = 60;
export const MAX_MESSAGE_DURATION_SEC = 15;

export type CustomSoundKind = 'message' | 'ringtone' | 'any';

export interface CustomSoundMeta {
  id: string;
  name: string;
  kind: CustomSoundKind;
  mimeType: string;
  size: number;
  durationSec: number;
  peakGain: number;
  createdAt: number;
}

export interface CustomSoundRecord extends CustomSoundMeta {
  blob: Blob;
}

export interface DecodedAudioSummary {
  durationSec: number;
  peak: number;
}

export type AudioDecoderFn = (data: ArrayBuffer) => Promise<DecodedAudioSummary>;

const ALLOWED_AUDIO_EXT = /\.(mp3|ogg|oga|wav|m4a|aac|webm)$/i;

export function customSoundIdToPreset(id: string): string {
  return `custom:${id}`;
}

export function extractCustomSoundId(presetId: string): string | null {
  if (!presetId.startsWith('custom:')) return null;
  const id = presetId.slice('custom:'.length);
  return id.length > 0 ? id : null;
}

export function isAcceptedAudioFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type && file.type.startsWith('audio/')) return true;
  if (file.type === 'application/ogg' || file.type === 'video/ogg') return true;
  return ALLOWED_AUDIO_EXT.test(file.name);
}

export function computePeakGain(peak: number): number {
  if (!Number.isFinite(peak) || peak <= 0.001) return 1;
  // Normalize toward ~0.85 peak, capped between 0.5x and 3.0x to prevent extreme amplification
  const target = 0.85 / peak;
  return Math.max(0.5, Math.min(3.0, Number(target.toFixed(3))));
}

export async function defaultDecodeAudio(
  data: ArrayBuffer,
): Promise<DecodedAudioSummary> {
  const ctx = createAudioContext();
  if (!ctx) {
    throw new Error('Браузер не поддерживает Web Audio API');
  }
  try {
    const buffer = await ctx.decodeAudioData(data.slice(0));
    let peak = 0;
    for (let ch = 0; ch < buffer.numberOfChannels; ch += 1) {
      const channelData = buffer.getChannelData(ch);
      for (let i = 0; i < channelData.length; i += 1) {
        const abs = Math.abs(channelData[i] ?? 0);
        if (abs > peak) peak = abs;
      }
    }
    return { durationSec: buffer.duration, peak };
  } catch {
    throw new Error(
      'Этот аудиофайл не поддерживается браузером (например, Safari не декодирует часть OGG). Попробуйте MP3 или M4A.',
    );
  } finally {
    void ctx.close().catch(() => {});
  }
}

export async function validateCustomSoundFile(
  file: Pick<File, 'name' | 'type' | 'size' | 'arrayBuffer'>,
  kind: CustomSoundKind = 'any',
  decode: AudioDecoderFn = defaultDecodeAudio,
): Promise<DecodedAudioSummary> {
  if (!isAcceptedAudioFile(file)) {
    throw new Error('Поддерживаются аудиофайлы MP3, OGG, WAV, M4A');
  }

  const maxBytes =
    kind === 'message' ? MAX_MESSAGE_SOUND_BYTES : MAX_RINGTONE_SOUND_BYTES;
  if (file.size <= 0) {
    throw new Error('Файл пустой');
  }
  if (file.size > maxBytes) {
    const mb = Math.round(maxBytes / (1024 * 1024));
    throw new Error(`Файл слишком большой — максимум ${mb} МБ`);
  }

  const buf = await file.arrayBuffer();
  const decoded = await decode(buf);
  if (!Number.isFinite(decoded.durationSec) || decoded.durationSec <= 0.02) {
    throw new Error('Не удалось определить длительность звука');
  }

  const maxSec =
    kind === 'message' ? MAX_MESSAGE_DURATION_SEC : MAX_RINGTONE_DURATION_SEC;
  if (decoded.durationSec > maxSec) {
    throw new Error(`Звук слишком длинный — максимум ${maxSec} сек`);
  }

  return decoded;
}

function openSoundsDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB недоступен в этом браузере'));
      return;
    }
    const req = indexedDB.open(CUSTOM_SOUNDS_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(SOUNDS_STORE)) {
        db.createObjectStore(SOUNDS_STORE, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Не удалось открыть хранилище звуков'));
  });
}

const listeners = new Set<() => void>();
function emitSoundsChanged(): void {
  for (const fn of listeners) fn();
}

export function subscribeCustomSounds(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function stripBlob(rec: CustomSoundRecord): CustomSoundMeta {
  return {
    id: rec.id,
    name: rec.name,
    kind: rec.kind,
    mimeType: rec.mimeType,
    size: rec.size,
    durationSec: rec.durationSec,
    peakGain: rec.peakGain,
    createdAt: rec.createdAt,
  };
}

export async function listCustomSounds(): Promise<CustomSoundMeta[]> {
  if (typeof indexedDB === 'undefined') return [];
  try {
    const db = await openSoundsDb();
    return await new Promise<CustomSoundMeta[]>((resolve) => {
      const tx = db.transaction(SOUNDS_STORE, 'readonly');
      const req = tx.objectStore(SOUNDS_STORE).getAll();
      req.onsuccess = () => {
        const list = ((req.result as CustomSoundRecord[]) ?? [])
          .map(stripBlob)
          .sort((a, b) => b.createdAt - a.createdAt);
        resolve(list);
      };
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    return [];
  }
}

export async function getCustomSound(
  id: string,
): Promise<CustomSoundRecord | null> {
  if (typeof indexedDB === 'undefined') return null;
  try {
    const db = await openSoundsDb();
    return await new Promise<CustomSoundRecord | null>((resolve) => {
      const tx = db.transaction(SOUNDS_STORE, 'readonly');
      const req = tx.objectStore(SOUNDS_STORE).get(id);
      req.onsuccess = () => {
        resolve((req.result as CustomSoundRecord | undefined) ?? null);
      };
      req.onerror = () => resolve(null);
      tx.oncomplete = () => db.close();
      tx.onabort = () => db.close();
    });
  } catch {
    return null;
  }
}

export async function saveCustomSound(
  file: File,
  kind: CustomSoundKind = 'any',
  decode: AudioDecoderFn = defaultDecodeAudio,
): Promise<CustomSoundMeta> {
  const decoded = await validateCustomSoundFile(file, kind, decode);
  const cleanName =
    file.name.replace(/\.[^.]+$/, '').trim().slice(0, 60) || 'Мой звук';
  const id =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `snd-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  const record: CustomSoundRecord = {
    id,
    name: cleanName,
    kind,
    mimeType: file.type || 'audio/mpeg',
    size: file.size,
    durationSec: Number(decoded.durationSec.toFixed(2)),
    peakGain: computePeakGain(decoded.peak),
    createdAt: Date.now(),
    blob: file,
  };

  const db = await openSoundsDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SOUNDS_STORE, 'readwrite');
    tx.objectStore(SOUNDS_STORE).put(record);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Не удалось сохранить звук'));
    };
  });

  emitSoundsChanged();
  return stripBlob(record);
}

export async function renameCustomSound(
  id: string,
  newName: string,
): Promise<void> {
  const trimmed = newName.trim().slice(0, 60);
  if (!trimmed) return;
  const existing = await getCustomSound(id);
  if (!existing) return;

  const db = await openSoundsDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SOUNDS_STORE, 'readwrite');
    tx.objectStore(SOUNDS_STORE).put({ ...existing, name: trimmed });
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Не удалось переименовать звук'));
    };
  });
  emitSoundsChanged();
}

export async function deleteCustomSound(id: string): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  const db = await openSoundsDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(SOUNDS_STORE, 'readwrite');
    tx.objectStore(SOUNDS_STORE).delete(id);
    tx.oncomplete = () => {
      db.close();
      resolve();
    };
    tx.onerror = () => {
      db.close();
      reject(tx.error ?? new Error('Не удалось удалить звук'));
    };
  });
  emitSoundsChanged();
}
