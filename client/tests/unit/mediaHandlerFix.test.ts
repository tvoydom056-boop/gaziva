import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatrixClient } from 'matrix-js-sdk';
import { ensureResilientMediaHandler } from '../../src/matrix/mediaHandlerFix';

function makeFakeStream(id: string, deviceId = 'mic-default'): MediaStream {
  const track = {
    kind: 'audio',
    getSettings: () => ({ deviceId }),
    stop: vi.fn(),
  };
  return {
    id,
    getAudioTracks: () => [track],
    getVideoTracks: () => [],
    getTracks: () => [track],
  } as unknown as MediaStream;
}

/**
 * Минимальный клон MediaHandler.getUserMediaStream из matrix-js-sdk v37,
 * воспроизводящий баг с «отравленным» getMediaStreamPromise:
 * `.then(...)` без обработчика ошибок навсегда закрепляет первый reject.
 */
class BuggySdkMediaHandler {
  audioInput: string | undefined = undefined;
  localUserMediaStream: MediaStream | undefined = undefined;
  userMediaStreams: MediaStream[] = [];
  getMediaStreamPromise: Promise<MediaStream> | undefined = undefined;
  emit = vi.fn();
  internalImpl: (audio: boolean, video: boolean, reusable: boolean) => Promise<MediaStream>;

  constructor(
    impl: (audio: boolean, video: boolean, reusable: boolean) => Promise<MediaStream>,
  ) {
    this.internalImpl = impl;
  }

  getUserMediaStream(audio: boolean, video: boolean, reusable = true): Promise<MediaStream> {
    if (this.getMediaStreamPromise) {
      this.getMediaStreamPromise = this.getMediaStreamPromise.then(() =>
        this.internalImpl(audio, video, reusable),
      );
    } else {
      this.getMediaStreamPromise = this.internalImpl(audio, video, reusable);
    }
    return this.getMediaStreamPromise;
  }
}

describe('ensureResilientMediaHandler', () => {
  const originalMediaDevices = navigator.mediaDevices;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  it('recovers from poisoned getMediaStreamPromise after a transient NotAllowedError', async () => {
    let attempt = 0;
    const okStream = makeFakeStream('stream-2');
    const handler = new BuggySdkMediaHandler(async () => {
      attempt += 1;
      if (attempt === 1) {
        throw new DOMException('Permission denied', 'NotAllowedError');
      }
      return okStream;
    });
    const client = { getMediaHandler: () => handler } as unknown as MatrixClient;

    ensureResilientMediaHandler(client);
    // Повторный вызов идемпотентен
    ensureResilientMediaHandler(client);

    await expect(handler.getUserMediaStream(true, false)).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
    expect(handler.getMediaStreamPromise).toBeUndefined();

    // Без патча второй вызов мгновенно падал бы с тем же NotAllowedError
    const recovered = await handler.getUserMediaStream(true, false);
    expect(recovered).toBe(okStream);
    expect(attempt).toBe(2);
  });

  it('falls back to basic getUserMedia({ audio: true }) when SDK throws TypeError (empty hasAudioDevice)', async () => {
    const fallbackStream = makeFakeStream('fallback-1', 'usb-cam-mic');
    const getUserMedia = vi.fn(async () => fallbackStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const handler = new BuggySdkMediaHandler(async () => {
      throw new TypeError('At least one of audio and video must be requested');
    });
    const client = { getMediaHandler: () => handler } as unknown as MatrixClient;

    ensureResilientMediaHandler(client);

    const stream = await handler.getUserMediaStream(true, false);
    expect(stream).toBe(fallbackStream);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(handler.audioInput).toBe('usb-cam-mic');
    expect(handler.localUserMediaStream).toBe(fallbackStream);
    expect(handler.userMediaStreams).toContain(fallbackStream);
    expect(handler.emit).toHaveBeenCalledWith('local_streams_changed');
  });

  it('falls back to default mic when saved micDeviceId is unplugged (NotFoundError)', async () => {
    const fallbackStream = makeFakeStream('fallback-2', 'default-mic');
    const getUserMedia = vi.fn(async () => fallbackStream);
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const handler = new BuggySdkMediaHandler(async () => {
      throw new DOMException('Requested device not found', 'NotFoundError');
    });
    handler.audioInput = 'unplugged-headset-id';
    const client = { getMediaHandler: () => handler } as unknown as MatrixClient;

    ensureResilientMediaHandler(client);

    const stream = await handler.getUserMediaStream(true, false);
    expect(stream).toBe(fallbackStream);
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true, video: false });
    expect(handler.audioInput).toBe('default-mic');
  });

  it('surfaces real fallback error (e.g. NotAllowedError) and keeps promise clean', async () => {
    const getUserMedia = vi.fn(async () => {
      throw new DOMException('Permission denied', 'NotAllowedError');
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });

    const handler = new BuggySdkMediaHandler(async () => {
      throw new TypeError('At least one of audio and video must be requested');
    });
    const client = { getMediaHandler: () => handler } as unknown as MatrixClient;

    ensureResilientMediaHandler(client);

    await expect(handler.getUserMediaStream(true, false)).rejects.toMatchObject({
      name: 'NotAllowedError',
    });
    expect(handler.getMediaStreamPromise).toBeUndefined();
  });
});
