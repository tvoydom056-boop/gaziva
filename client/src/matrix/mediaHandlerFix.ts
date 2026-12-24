import type { MatrixClient } from 'matrix-js-sdk';

interface MatrixMediaHandlerInternals {
  audioInput?: string;
  localUserMediaStream?: MediaStream;
  userMediaStreams?: MediaStream[];
  getMediaStreamPromise?: Promise<MediaStream>;
  getUserMediaStream?: (
    audio: boolean,
    video: boolean,
    reusable?: boolean,
  ) => Promise<MediaStream>;
  emit?: (event: string, ...args: unknown[]) => void;
}

const patchedHandlers = new WeakSet<object>();

function getErrorName(err: unknown): string {
  if (err && typeof err === 'object' && 'name' in err && typeof err.name === 'string') {
    return err.name;
  }
  return '';
}

function shouldTryBasicAudioFallback(
  err: unknown,
  audio: boolean,
  video: boolean,
  hadSelectedDevice: boolean,
): boolean {
  if (!audio || video) return false;
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    return false;
  }
  const name = getErrorName(err);
  // TypeError: SDK's hasAudioDevice() returned false (e.g. before permission grant)
  // and passed { audio: false, video: false } to getUserMedia.
  if (name === 'TypeError' || name === 'OverconstrainedError') {
    return true;
  }
  // Saved micDeviceId was unplugged — retry with system default microphone.
  if (name === 'NotFoundError' && hadSelectedDevice) {
    return true;
  }
  return false;
}

/**
 * Исправляет две проблемы MediaHandler в matrix-js-sdk v37:
 * 1) «Отравленный» getMediaStreamPromise: после одного отказа/сбоя getUserMedia
 *    цепочка `.then(...)` без обработчика ошибок навсегда отклоняла все последующие
 *    звонки до полной перезагрузки страницы/PWA.
 * 2) Сбой из-за пустого hasAudioDevice() до выдачи прав или устаревшего micDeviceId:
 *    делает один чистый fallback-запрос `getUserMedia({ audio: true, video: false })`,
 *    чтобы браузер смог показать запрос разрешения или взять микрофон по умолчанию.
 */
export function ensureResilientMediaHandler(client: MatrixClient): void {
  const handler = client.getMediaHandler?.() as unknown as
    | MatrixMediaHandlerInternals
    | undefined;
  if (!handler || typeof handler.getUserMediaStream !== 'function') return;
  if (patchedHandlers.has(handler)) return;
  patchedHandlers.add(handler);

  const origGetUserMediaStream = handler.getUserMediaStream.bind(handler);

  handler.getUserMediaStream = async (
    audio: boolean,
    video: boolean,
    reusable = true,
  ): Promise<MediaStream> => {
    const hadSelectedDevice = Boolean(handler.audioInput);
    try {
      return await origGetUserMediaStream(audio, video, reusable);
    } catch (err) {
      // Всегда снимаем отклонённый промис, иначе следующий звонок мгновенно упадёт
      handler.getMediaStreamPromise = undefined;

      if (!shouldTryBasicAudioFallback(err, audio, video, hadSelectedDevice)) {
        throw err;
      }

      try {
        handler.audioInput = undefined;
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: true,
          video: false,
        });
        const audioTrack = stream.getAudioTracks()[0];
        const actualDeviceId = audioTrack?.getSettings?.().deviceId;
        if (actualDeviceId) {
          handler.audioInput = actualDeviceId;
        }
        if (reusable) {
          handler.localUserMediaStream = stream;
          if (!Array.isArray(handler.userMediaStreams)) {
            handler.userMediaStreams = [];
          }
          handler.userMediaStreams.push(stream);
        }
        handler.emit?.('local_streams_changed');
        return stream;
      } catch (fallbackErr) {
        handler.getMediaStreamPromise = undefined;
        throw fallbackErr;
      }
    }
  };
}
