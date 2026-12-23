import { rmsBytesToLevel } from './callUtils';

export interface AudioDeviceOption {
  deviceId: string;
  label: string;
}

export interface AudioDeviceLists {
  inputs: AudioDeviceOption[];
  outputs: AudioDeviceOption[];
  /** false, пока пользователь не дал доступ к микрофону (браузер скрывает названия) */
  labelsAvailable: boolean;
}

interface WebkitWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

export function isMediaDevicesSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.enumerateDevices)
  );
}

/** Выбор динамика поддерживается в Chromium/Edge и Firefox; в Safari — нет. */
export function supportsOutputSelection(): boolean {
  return (
    typeof HTMLMediaElement !== 'undefined' &&
    'setSinkId' in HTMLMediaElement.prototype
  );
}

function normalizeDevices(
  devices: MediaDeviceInfo[],
  kind: MediaDeviceKind,
  fallbackPrefix: string,
): AudioDeviceOption[] {
  const result: AudioDeviceOption[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const device of devices) {
    if (device.kind !== kind) continue;
    // «default» и «communications» — алиасы Chromium; первый пункт списка
    // в UI и так означает «По умолчанию», поэтому алиасы не дублируем.
    if (device.deviceId === 'default' || device.deviceId === 'communications') {
      continue;
    }
    if (!device.deviceId || seen.has(device.deviceId)) continue;
    seen.add(device.deviceId);
    index += 1;
    result.push({
      deviceId: device.deviceId,
      label: device.label || `${fallbackPrefix} ${index}`,
    });
  }
  return result;
}

export async function listAudioDevices(): Promise<AudioDeviceLists> {
  if (!isMediaDevicesSupported()) {
    return { inputs: [], outputs: [], labelsAvailable: false };
  }
  const devices = await navigator.mediaDevices.enumerateDevices();
  return {
    inputs: normalizeDevices(devices, 'audioinput', 'Микрофон'),
    outputs: normalizeDevices(devices, 'audiooutput', 'Динамик'),
    labelsAvailable: devices.some((d) => d.kind === 'audioinput' && d.label),
  };
}

export async function applySinkId(
  element: HTMLMediaElement,
  deviceId: string,
): Promise<void> {
  // setSinkId отсутствует в Safari, хотя есть в типах DOM
  if (typeof (element as Partial<HTMLMediaElement>).setSinkId !== 'function') return;
  try {
    await element.setSinkId(deviceId || '');
  } catch {
    // Устройство отключили — остаёмся на текущем выходе
  }
}

export function createAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

export async function getMicrophoneStream(
  deviceId: string,
  noiseSuppression: boolean,
): Promise<MediaStream> {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error('Браузер не даёт доступ к микрофону');
  }
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { ideal: deviceId } : undefined,
        echoCancellation: { ideal: true },
        autoGainControl: { ideal: true },
        noiseSuppression: { ideal: noiseSuppression },
      },
      video: false,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw new Error('Доступ к микрофону запрещён в настройках браузера');
    }
    if (err instanceof DOMException && err.name === 'NotFoundError') {
      throw new Error('Микрофон не найден');
    }
    throw new Error('Не удалось включить микрофон');
  }
}

export interface LevelMeterHandle {
  stop: () => void;
}

/**
 * Считает уровень громкости потока ~20 раз в секунду и отдаёт 0..1.
 * Звук никуда не воспроизводится — только анализ. Если в потоке заменили аудиотрек
 * (SDK делает это при смене микрофона посреди звонка), анализатор переподключается.
 */
export function startLevelMeter(
  stream: MediaStream,
  onLevel: (level: number) => void,
): LevelMeterHandle {
  const ctx = createAudioContext();
  if (!ctx) {
    return { stop: () => onLevel(0) };
  }
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  const buffer = new Uint8Array(analyser.fftSize);
  let source: MediaStreamAudioSourceNode | null = null;
  let trackId: string | null = null;
  let stopped = false;

  const connectCurrentTrack = () => {
    const track = stream.getAudioTracks()[0] ?? null;
    const nextId = track?.id ?? null;
    if (nextId === trackId) return;
    trackId = nextId;
    try {
      source?.disconnect();
    } catch {
      // ignore
    }
    source = null;
    if (!track) return;
    try {
      source = ctx.createMediaStreamSource(new MediaStream([track]));
      source.connect(analyser);
    } catch {
      source = null;
    }
  };
  connectCurrentTrack();

  const timer = window.setInterval(() => {
    if (stopped) return;
    connectCurrentTrack();
    if (!source) {
      onLevel(0);
      return;
    }
    analyser.getByteTimeDomainData(buffer);
    onLevel(rmsBytesToLevel(buffer));
  }, 50);

  void ctx.resume().catch(() => {});

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      try {
        source?.disconnect();
      } catch {
        // ignore
      }
      void ctx.close().catch(() => {});
      onLevel(0);
    },
  };
}

export interface ToneHandle {
  stop: () => void;
}

type TonePattern = 'test' | 'incoming' | 'outgoing';

/**
 * Синтезирует звук (тест динамика / рингтон / гудки) через Web Audio и
 * выводит его на выбранное устройство через <audio>.setSinkId.
 * `onLevel` — для индикатора уровня динамика.
 */
export function playTone(
  pattern: TonePattern,
  deviceId: string,
  onLevel?: (level: number) => void,
): ToneHandle {
  const ctx = createAudioContext();
  if (!ctx) return { stop: () => {} };

  const master = ctx.createGain();
  master.gain.value = pattern === 'outgoing' ? 0.12 : 0.18;
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  master.connect(analyser);

  const useElement = supportsOutputSelection() && typeof ctx.createMediaStreamDestination === 'function';
  let audioEl: HTMLAudioElement | null = null;
  if (useElement) {
    const dest = ctx.createMediaStreamDestination();
    master.connect(dest);
    audioEl = new Audio();
    audioEl.srcObject = dest.stream;
    void applySinkId(audioEl, deviceId).then(() => audioEl?.play().catch(() => {}));
  } else {
    master.connect(ctx.destination);
  }

  let stopped = false;
  const scheduled: OscillatorNode[] = [];

  const beep = (start: number, duration: number, freqs: number[]) => {
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, start);
    env.gain.exponentialRampToValueAtTime(1, start + 0.02);
    env.gain.setValueAtTime(1, start + duration - 0.04);
    env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    env.connect(master);
    for (const freq of freqs) {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      osc.connect(env);
      osc.start(start);
      osc.stop(start + duration + 0.02);
      scheduled.push(osc);
    }
  };

  // Один «такт» паттерна и его длительность
  const scheduleCycle = (t: number): number => {
    if (pattern === 'test') {
      beep(t, 0.18, [523.25]);
      beep(t + 0.24, 0.18, [659.25]);
      beep(t + 0.48, 0.3, [783.99]);
      return 1.2;
    }
    if (pattern === 'incoming') {
      beep(t, 0.35, [659.25, 830.61]);
      beep(t + 0.45, 0.35, [659.25, 830.61]);
      return 2.4;
    }
    // Гудки исходящего вызова: 1 с тон / 3 с пауза (как в телефонной сети)
    beep(t, 1.0, [425]);
    return 4.0;
  };

  let nextAt = 0;
  let cycles = 0;
  const maxCycles = pattern === 'test' ? 2 : Number.POSITIVE_INFINITY;
  const scheduler = window.setInterval(() => {
    if (stopped) return;
    if (ctx.currentTime + 0.5 >= nextAt && cycles < maxCycles) {
      const start = Math.max(nextAt, ctx.currentTime + 0.05);
      nextAt = start + scheduleCycle(start);
      cycles += 1;
    }
  }, 100);

  const levelBuffer = new Uint8Array(analyser.fftSize);
  const levelTimer = onLevel
    ? window.setInterval(() => {
        analyser.getByteTimeDomainData(levelBuffer);
        onLevel(rmsBytesToLevel(levelBuffer));
      }, 50)
    : null;

  void ctx.resume().catch(() => {});

  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearInterval(scheduler);
    if (levelTimer !== null) window.clearInterval(levelTimer);
    for (const osc of scheduled) {
      try {
        osc.stop();
      } catch {
        // already stopped
      }
    }
    if (audioEl) {
      audioEl.pause();
      audioEl.srcObject = null;
    }
    void ctx.close().catch(() => {});
    onLevel?.(0);
  };

  if (pattern === 'test') {
    window.setTimeout(stop, 2600);
  }

  return { stop };
}
