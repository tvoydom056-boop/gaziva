export const WAVEFORM_BAR_COUNT = 28;
const PREFERRED_MIME_TYPES = [
  'audio/webm;codecs=opus',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/webm',
] as const;

export interface VoiceRecordingResult {
  blob: Blob;
  mimeType: string;
  durationMs: number;
  waveform: number[];
}

export function pickSupportedAudioMimeType(): string {
  if (typeof MediaRecorder === 'undefined') {
    return '';
  }
  for (const mime of PREFERRED_MIME_TYPES) {
    if (typeof MediaRecorder.isTypeSupported === 'function' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function normalizeWaveform(
  samples: readonly number[],
  barCount = WAVEFORM_BAR_COUNT,
): number[] {
  if (samples.length === 0) {
    return Array.from({ length: barCount }, () => 180);
  }

  const out: number[] = [];
  const step = samples.length / barCount;
  for (let i = 0; i < barCount; i += 1) {
    const start = Math.floor(i * step);
    const end = Math.max(start + 1, Math.floor((i + 1) * step));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < samples.length; j += 1) {
      sum += samples[j] ?? 0;
      count += 1;
    }
    const avg = count > 0 ? sum / count : 0;
    const clamped = Math.max(0.08, Math.min(1, avg));
    out.push(Math.round(clamped * 1024));
  }
  return out;
}

export interface ActiveVoiceRecorder {
  stop: () => Promise<VoiceRecordingResult>;
  cancel: () => void;
}

interface WebkitAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

export async function startVoiceRecording(
  onProgress?: (durationMs: number, liveBars: number[]) => void,
): Promise<ActiveVoiceRecorder> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === 'undefined'
  ) {
    throw new Error('Запись голосовых сообщений не поддерживается в этом браузере');
  }

  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
    },
  });

  const mimeType = pickSupportedAudioMimeType();
  const chunks: Blob[] = [];
  const samples: number[] = [];
  const startedAt = Date.now();
  let stopped = false;

  const AudioCtx =
    window.AudioContext ?? (window as WebkitAudioWindow).webkitAudioContext;
  let audioCtx: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let timeDomainData: Uint8Array<ArrayBuffer> | null = null;

  if (AudioCtx) {
    try {
      audioCtx = new AudioCtx();
      const source = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      timeDomainData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    } catch {
      audioCtx = null;
      analyser = null;
    }
  }

  let recorder: MediaRecorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType })
      : new MediaRecorder(stream);
  } catch (err) {
    stream.getTracks().forEach((track) => track.stop());
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {});
    }
    throw err;
  }

  recorder.ondataavailable = (event: BlobEvent) => {
    if (event.data && event.data.size > 0) {
      chunks.push(event.data);
    }
  };

  let intervalId: number | null = null;

  const releaseHardware = () => {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
    stream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {
        // ignore
      }
    });
    if (audioCtx && audioCtx.state !== 'closed') {
      void audioCtx.close().catch(() => {});
    }
    audioCtx = null;
    analyser = null;
  };

  intervalId = window.setInterval(() => {
    let amplitude = 0.2;
    if (analyser && timeDomainData) {
      analyser.getByteTimeDomainData(timeDomainData);
      let sumSquares = 0;
      for (let i = 0; i < timeDomainData.length; i += 1) {
        const centered = ((timeDomainData[i] ?? 128) - 128) / 128;
        sumSquares += centered * centered;
      }
      const rms = Math.sqrt(sumSquares / timeDomainData.length);
      amplitude = Math.min(1, Math.max(0.08, rms * 3.8));
    }
    samples.push(amplitude);
    const liveSlice = samples.slice(-WAVEFORM_BAR_COUNT);
    const paddedLive =
      liveSlice.length < WAVEFORM_BAR_COUNT
        ? [
            ...Array.from({ length: WAVEFORM_BAR_COUNT - liveSlice.length }, () => 0.12),
            ...liveSlice,
          ]
        : liveSlice;
    onProgress?.(
      Date.now() - startedAt,
      paddedLive.map((v) => Math.round(v * 1024)),
    );
  }, 65);

  recorder.start(100);

  return {
    stop: () =>
      new Promise<VoiceRecordingResult>((resolve, reject) => {
        if (stopped) {
          reject(new Error('Запись уже остановлена'));
          return;
        }
        stopped = true;
        const durationMs = Math.max(300, Date.now() - startedAt);

        recorder.onstop = () => {
          releaseHardware();
          const finalMime =
            recorder.mimeType || mimeType || 'audio/webm;codecs=opus';
          const blob = new Blob(chunks, { type: finalMime });
          resolve({
            blob,
            mimeType: finalMime,
            durationMs,
            waveform: normalizeWaveform(samples),
          });
        };

        recorder.onerror = () => {
          releaseHardware();
          reject(new Error('Ошибка записи голосового сообщения'));
        };

        try {
          if (recorder.state !== 'inactive') {
            recorder.stop();
          } else {
            releaseHardware();
            const finalMime =
              recorder.mimeType || mimeType || 'audio/webm;codecs=opus';
            resolve({
              blob: new Blob(chunks, { type: finalMime }),
              mimeType: finalMime,
              durationMs,
              waveform: normalizeWaveform(samples),
            });
          }
        } catch (err) {
          releaseHardware();
          reject(err instanceof Error ? err : new Error('Не удалось завершить запись'));
        }
      }),

    cancel: () => {
      if (stopped) return;
      stopped = true;
      recorder.onstop = () => {
        releaseHardware();
      };
      try {
        if (recorder.state !== 'inactive') {
          recorder.stop();
        } else {
          releaseHardware();
        }
      } catch {
        releaseHardware();
      }
    },
  };
}
