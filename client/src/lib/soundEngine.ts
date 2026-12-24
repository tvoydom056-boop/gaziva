import {
  applySinkId,
  createAudioContext,
  supportsOutputSelection,
} from './audioDevices';
import { rmsBytesToLevel } from './callUtils';
import { extractCustomSoundId, getCustomSound } from './customSounds';

export interface SoundHandle {
  stop: () => void;
}

export interface PresetOption {
  id: string;
  label: string;
}

export const MESSAGE_SOUND_PRESETS: ReadonlyArray<PresetOption> = [
  { id: 'note', label: 'Нота' },
  { id: 'drop', label: 'Капля' },
  { id: 'bell', label: 'Колокольчик' },
  { id: 'ping', label: 'Пинг' },
  { id: 'chord', label: 'Аккорд' },
  { id: 'click', label: 'Щелчок' },
  { id: 'none', label: 'Без звука' },
];

export const RINGTONE_PRESETS: ReadonlyArray<PresetOption> = [
  { id: 'classic', label: 'Классика' },
  { id: 'melody', label: 'Мелодия' },
  { id: 'xylophone', label: 'Ксилофон' },
  { id: 'pulse', label: 'Пульс' },
  { id: 'retro', label: 'Ретро-телефон' },
  { id: 'none', label: 'Без звука' },
];

export type ServiceSoundId =
  | 'sent'
  | 'call_connect'
  | 'call_end'
  | 'call_busy'
  | 'outgoing'
  | 'speaker_test';

export interface PlaySoundOptions {
  volume?: number;
  deviceId?: string;
  /** Optional crescendo duration in seconds (for incoming ringtones). */
  crescendoSec?: number;
  /** Optional audio level callback (for speaker test meter). */
  onLevel?: (level: number) => void;
}

const MESSAGE_THROTTLE_MS = 1500;
let lastMessageSoundAt = Number.NEGATIVE_INFINITY;

export function resetMessageSoundThrottleForTests(): void {
  lastMessageSoundAt = Number.NEGATIVE_INFINITY;
}

interface OutputPipeline {
  ctx: AudioContext;
  master: GainNode;
  analyser: AnalyserNode | null;
  levelTimer: number | null;
  audioEl: HTMLAudioElement | null;
  cleanup: () => void;
}

function createOutputPipeline(
  volume: number,
  deviceId: string,
  crescendoSec = 0,
  onLevel?: (level: number) => void,
): OutputPipeline | null {
  const ctx = createAudioContext();
  if (!ctx) return null;

  const master = ctx.createGain();
  const safeVol = Math.max(0.0001, Math.min(1, volume));
  const now = ctx.currentTime;
  if (crescendoSec > 0) {
    master.gain.setValueAtTime(Math.max(0.02, safeVol * 0.12), now);
    master.gain.linearRampToValueAtTime(safeVol, now + crescendoSec);
  } else {
    master.gain.setValueAtTime(safeVol, now);
  }

  let analyser: AnalyserNode | null = null;
  let levelTimer: number | null = null;
  if (onLevel) {
    analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    master.connect(analyser);
    const buf = new Uint8Array(analyser.fftSize);
    levelTimer = window.setInterval(() => {
      analyser?.getByteTimeDomainData(buf);
      onLevel(rmsBytesToLevel(buf));
    }, 50);
  }

  const useElement =
    Boolean(deviceId) &&
    supportsOutputSelection() &&
    typeof ctx.createMediaStreamDestination === 'function';
  let audioEl: HTMLAudioElement | null = null;

  if (useElement || (onLevel && supportsOutputSelection() && typeof ctx.createMediaStreamDestination === 'function')) {
    const dest = ctx.createMediaStreamDestination();
    master.connect(dest);
    audioEl = new Audio();
    audioEl.srcObject = dest.stream;
    void applySinkId(audioEl, deviceId).then(() => audioEl?.play().catch(() => {}));
  } else {
    master.connect(ctx.destination);
  }

  void ctx.resume().catch(() => {});

  let closed = false;
  return {
    ctx,
    master,
    analyser,
    levelTimer,
    audioEl,
    cleanup: () => {
      if (closed) return;
      closed = true;
      if (levelTimer !== null) window.clearInterval(levelTimer);
      if (audioEl) {
        audioEl.pause();
        audioEl.srcObject = null;
      }
      void ctx.close().catch(() => {});
      onLevel?.(0);
    },
  };
}

function scheduleTone(
  ctx: AudioContext,
  dest: AudioNode,
  start: number,
  duration: number,
  freqs: number[],
  type: OscillatorType = 'sine',
  gainScale = 1,
  endFreq?: number,
): OscillatorNode[] {
  const env = ctx.createGain();
  const peak = Math.max(0.0001, gainScale);
  const attack = Math.min(0.015, duration * 0.25);
  const releaseStart = Math.max(start + attack, start + duration - Math.min(0.05, duration * 0.35));
  env.gain.setValueAtTime(0.0001, start);
  env.gain.exponentialRampToValueAtTime(peak, start + attack);
  env.gain.setValueAtTime(peak, releaseStart);
  env.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  env.connect(dest);

  const oscs: OscillatorNode[] = [];
  for (const freq of freqs) {
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);
    if (endFreq && freqs.length === 1) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, start + duration * 0.65);
    }
    osc.connect(env);
    osc.start(start);
    osc.stop(start + duration + 0.03);
    oscs.push(osc);
  }
  return oscs;
}

/**
 * Schedules a synthesized one-shot message or service sound.
 * Returns total duration in seconds.
 */
export function scheduleOneShotPreset(
  ctx: AudioContext,
  dest: AudioNode,
  presetId: string,
  t: number,
): { durationSec: number; oscs: OscillatorNode[] } {
  const oscs: OscillatorNode[] = [];
  switch (presetId) {
    case 'note': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.28, [587.33], 'sine', 0.22, 880));
      return { durationSec: 0.35, oscs };
    }
    case 'drop': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.16, [440], 'sine', 0.24, 987.77));
      return { durationSec: 0.22, oscs };
    }
    case 'bell': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.42, [880, 1760], 'sine', 0.16));
      oscs.push(...scheduleTone(ctx, dest, t + 0.08, 0.36, [1318.5], 'triangle', 0.12));
      return { durationSec: 0.52, oscs };
    }
    case 'ping': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.22, [1046.5], 'sine', 0.2));
      return { durationSec: 0.28, oscs };
    }
    case 'chord': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.36, [523.25, 659.25, 783.99], 'triangle', 0.12));
      return { durationSec: 0.44, oscs };
    }
    case 'click': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.055, [760], 'triangle', 0.22, 320));
      return { durationSec: 0.1, oscs };
    }
    case 'sent': {
      // Soft Telegram-style "whoosh" tick
      oscs.push(...scheduleTone(ctx, dest, t, 0.09, [360], 'sine', 0.14, 720));
      return { durationSec: 0.14, oscs };
    }
    case 'call_connect': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.11, [523.25], 'sine', 0.18));
      oscs.push(...scheduleTone(ctx, dest, t + 0.12, 0.16, [783.99], 'sine', 0.18));
      return { durationSec: 0.35, oscs };
    }
    case 'call_end': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.13, [587.33], 'sine', 0.16));
      oscs.push(...scheduleTone(ctx, dest, t + 0.13, 0.18, [392.0], 'sine', 0.16));
      return { durationSec: 0.38, oscs };
    }
    case 'call_busy': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.18, [480], 'sine', 0.18));
      oscs.push(...scheduleTone(ctx, dest, t + 0.3, 0.18, [480], 'sine', 0.18));
      oscs.push(...scheduleTone(ctx, dest, t + 0.6, 0.18, [480], 'sine', 0.18));
      return { durationSec: 0.9, oscs };
    }
    case 'speaker_test': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.18, [523.25], 'sine', 0.24));
      oscs.push(...scheduleTone(ctx, dest, t + 0.24, 0.18, [659.25], 'sine', 0.24));
      oscs.push(...scheduleTone(ctx, dest, t + 0.48, 0.3, [783.99], 'sine', 0.24));
      oscs.push(...scheduleTone(ctx, dest, t + 1.2, 0.18, [523.25], 'sine', 0.24));
      oscs.push(...scheduleTone(ctx, dest, t + 1.44, 0.18, [659.25], 'sine', 0.24));
      oscs.push(...scheduleTone(ctx, dest, t + 1.68, 0.3, [783.99], 'sine', 0.24));
      return { durationSec: 2.3, oscs };
    }
    default: {
      oscs.push(...scheduleTone(ctx, dest, t, 0.28, [587.33], 'sine', 0.22, 880));
      return { durationSec: 0.35, oscs };
    }
  }
}

/**
 * Schedules one cycle of a synthesized looping ringtone / ringback.
 * Returns cycle duration in seconds.
 */
export function scheduleRingtoneCycle(
  ctx: AudioContext,
  dest: AudioNode,
  ringtoneId: string,
  t: number,
): { cycleSec: number; oscs: OscillatorNode[] } {
  const oscs: OscillatorNode[] = [];
  switch (ringtoneId) {
    case 'outgoing': {
      oscs.push(...scheduleTone(ctx, dest, t, 1.0, [425], 'sine', 0.16));
      return { cycleSec: 4.0, oscs };
    }
    case 'melody': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.2, [523.25], 'triangle', 0.22));
      oscs.push(...scheduleTone(ctx, dest, t + 0.22, 0.2, [659.25], 'triangle', 0.22));
      oscs.push(...scheduleTone(ctx, dest, t + 0.44, 0.2, [783.99], 'triangle', 0.22));
      oscs.push(...scheduleTone(ctx, dest, t + 0.66, 0.36, [1046.5], 'sine', 0.22));
      return { cycleSec: 2.2, oscs };
    }
    case 'xylophone': {
      const notes = [659.25, 783.99, 987.77, 1318.5, 987.77];
      notes.forEach((f, idx) => {
        oscs.push(...scheduleTone(ctx, dest, t + idx * 0.14, 0.18, [f], 'triangle', 0.2));
      });
      return { cycleSec: 2.1, oscs };
    }
    case 'pulse': {
      oscs.push(...scheduleTone(ctx, dest, t, 0.22, [440, 659.25], 'sine', 0.18));
      oscs.push(...scheduleTone(ctx, dest, t + 0.32, 0.22, [523.25, 783.99], 'sine', 0.18));
      return { cycleSec: 1.9, oscs };
    }
    case 'retro': {
      // Classic dual-tone telephone ring burst
      for (let i = 0; i < 6; i += 1) {
        oscs.push(...scheduleTone(ctx, dest, t + i * 0.11, 0.08, [440, 480], 'square', 0.08));
      }
      return { cycleSec: 2.4, oscs };
    }
    case 'classic':
    default: {
      oscs.push(...scheduleTone(ctx, dest, t, 0.35, [659.25, 830.61], 'sine', 0.22));
      oscs.push(...scheduleTone(ctx, dest, t + 0.45, 0.35, [659.25, 830.61], 'sine', 0.22));
      return { cycleSec: 2.4, oscs };
    }
  }
}

function playCustomSoundInternal(
  customId: string,
  loop: boolean,
  options: PlaySoundOptions,
): SoundHandle {
  const volume = options.volume ?? 0.8;
  const deviceId = options.deviceId ?? '';
  const crescendoSec = options.crescendoSec ?? 0;

  let stopped = false;
  let pipeline: OutputPipeline | null = null;
  let sourceNode: AudioBufferSourceNode | null = null;
  let fallbackHandle: SoundHandle | null = null;
  let autoCloseTimer: number | null = null;

  const stop = () => {
    if (stopped) return;
    stopped = true;
    if (autoCloseTimer !== null) {
      window.clearTimeout(autoCloseTimer);
      autoCloseTimer = null;
    }
    try {
      sourceNode?.stop();
    } catch {
      // already stopped
    }
    sourceNode = null;
    pipeline?.cleanup();
    pipeline = null;
    fallbackHandle?.stop();
    fallbackHandle = null;
  };

  void getCustomSound(customId)
    .then(async (rec) => {
      if (stopped) return;
      if (!rec) {
        // Fallback to default preset if custom sound was deleted
        fallbackHandle = loop
          ? startRingtoneLoop('classic', options)
          : playSoundOnce('note', options);
        return;
      }

      pipeline = createOutputPipeline(
        volume * rec.peakGain,
        deviceId,
        loop ? crescendoSec : 0,
        options.onLevel,
      );
      if (!pipeline) return;
      const arrBuf = await rec.blob.arrayBuffer();
      if (stopped || !pipeline) return;
      const audioBuf = await pipeline.ctx.decodeAudioData(arrBuf.slice(0));
      if (stopped || !pipeline) return;

      const src = pipeline.ctx.createBufferSource();
      src.buffer = audioBuf;
      src.loop = loop;
      src.connect(pipeline.master);
      sourceNode = src;
      src.start();
      if (!loop) {
        src.onended = () => stop();
        autoCloseTimer = window.setTimeout(stop, Math.ceil((audioBuf.duration + 0.5) * 1000));
      }
    })
    .catch(() => {
      if (!stopped) {
        fallbackHandle = loop
          ? startRingtoneLoop('classic', options)
          : playSoundOnce('note', options);
      }
    });

  return { stop };
}

/**
 * Plays a one-shot sound (message preset, service sound, or `custom:<id>`).
 */
export function playSoundOnce(
  soundId: string,
  options: PlaySoundOptions = {},
): SoundHandle {
  if (!soundId || soundId === 'none') {
    return { stop: () => {} };
  }

  const customId = extractCustomSoundId(soundId);
  if (customId) {
    return playCustomSoundInternal(customId, false, options);
  }

  const volume = options.volume ?? 0.8;
  const deviceId = options.deviceId ?? '';
  const pipeline = createOutputPipeline(volume, deviceId, 0, options.onLevel);
  if (!pipeline) return { stop: () => {} };

  let stopped = false;
  const start = pipeline.ctx.currentTime + 0.02;
  const { durationSec, oscs } = scheduleOneShotPreset(
    pipeline.ctx,
    pipeline.master,
    soundId,
    start,
  );

  const stop = () => {
    if (stopped) return;
    stopped = true;
    window.clearTimeout(timer);
    for (const osc of oscs) {
      try {
        osc.stop();
      } catch {
        // ignore
      }
    }
    pipeline.cleanup();
  };

  const timer = window.setTimeout(stop, Math.ceil((durationSec + 0.25) * 1000));
  return { stop };
}

/**
 * Loops a ringtone (synthesized preset, `outgoing`, or `custom:<id>`) until `stop()`.
 */
export function startRingtoneLoop(
  ringtoneId: string,
  options: PlaySoundOptions = {},
): SoundHandle {
  if (!ringtoneId || ringtoneId === 'none') {
    return { stop: () => {} };
  }

  const customId = extractCustomSoundId(ringtoneId);
  if (customId) {
    return playCustomSoundInternal(customId, true, options);
  }

  const volume = options.volume ?? 0.85;
  const deviceId = options.deviceId ?? '';
  const crescendoSec = options.crescendoSec ?? 0;
  const pipeline = createOutputPipeline(volume, deviceId, crescendoSec, options.onLevel);
  if (!pipeline) return { stop: () => {} };

  let stopped = false;
  let nextAt = 0;
  const scheduled: OscillatorNode[] = [];

  const tick = () => {
    if (stopped) return;
    if (pipeline.ctx.currentTime + 0.5 >= nextAt) {
      const start = Math.max(nextAt, pipeline.ctx.currentTime + 0.04);
      const { cycleSec, oscs } = scheduleRingtoneCycle(
        pipeline.ctx,
        pipeline.master,
        ringtoneId,
        start,
      );
      nextAt = start + cycleSec;
      scheduled.push(...oscs);
    }
  };

  tick();
  const scheduler = window.setInterval(tick, 120);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(scheduler);
      for (const osc of scheduled) {
        try {
          osc.stop();
        } catch {
          // ignore
        }
      }
      pipeline.cleanup();
    },
  };
}

/**
 * Throttled incoming message sound (max once per 1.5s to avoid spam on bursts).
 */
export function playThrottledMessageSound(
  soundId: string,
  options: PlaySoundOptions = {},
  now: number = Date.now(),
): SoundHandle | null {
  if (!soundId || soundId === 'none') return null;
  if (now - lastMessageSoundAt < MESSAGE_THROTTLE_MS) return null;
  lastMessageSoundAt = now;
  return playSoundOnce(soundId, options);
}
