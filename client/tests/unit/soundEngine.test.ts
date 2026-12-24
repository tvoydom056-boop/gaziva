import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  computePeakGain,
  validateCustomSoundFile,
} from '../../src/lib/customSounds';
import {
  MESSAGE_SOUND_PRESETS,
  playSoundOnce,
  playThrottledMessageSound,
  resetMessageSoundThrottleForTests,
  RINGTONE_PRESETS,
  scheduleOneShotPreset,
  scheduleRingtoneCycle,
  startRingtoneLoop,
} from '../../src/lib/soundEngine';

function createMockAudioContext() {
  const oscillators: Array<{ start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }> = [];
  const ctx = {
    currentTime: 0,
    destination: {},
    resume: vi.fn(async () => {}),
    close: vi.fn(async () => {}),
    createGain: vi.fn(() => ({
      gain: {
        value: 1,
        setValueAtTime: vi.fn(),
        exponentialRampToValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
    })),
    createOscillator: vi.fn(() => {
      const osc = {
        type: 'sine' as OscillatorType,
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }),
    createAnalyser: vi.fn(() => ({
      fftSize: 512,
      getByteTimeDomainData: vi.fn(),
    })),
  };
  return { ctx: ctx as unknown as AudioContext, oscillators };
}

describe('soundEngine', () => {
  const originalAudioCtx = window.AudioContext;

  beforeEach(() => {
    vi.useFakeTimers();
    resetMessageSoundThrottleForTests();
  });

  afterEach(() => {
    window.AudioContext = originalAudioCtx;
    vi.useRealTimers();
  });

  it('schedules oscillators for every message preset and service sound without throwing', () => {
    const presets = [
      ...MESSAGE_SOUND_PRESETS.filter((p) => p.id !== 'none').map((p) => p.id),
      'sent',
      'call_connect',
      'call_end',
      'call_busy',
      'speaker_test',
    ];
    for (const id of presets) {
      const { ctx, oscillators } = createMockAudioContext();
      const dest = ctx.createGain();
      const res = scheduleOneShotPreset(ctx, dest, id, 0.1);
      expect(res.durationSec).toBeGreaterThan(0);
      expect(oscillators.length).toBeGreaterThan(0);
      for (const osc of oscillators) {
        expect(osc.start).toHaveBeenCalled();
        expect(osc.stop).toHaveBeenCalled();
      }
    }
  });

  it('schedules oscillators for every ringtone preset and stops loop cleanly', () => {
    const ringtones = [
      ...RINGTONE_PRESETS.filter((p) => p.id !== 'none').map((p) => p.id),
      'outgoing',
    ];
    for (const id of ringtones) {
      const { ctx, oscillators } = createMockAudioContext();
      const dest = ctx.createGain();
      const res = scheduleRingtoneCycle(ctx, dest, id, 0.1);
      expect(res.cycleSec).toBeGreaterThan(0);
      expect(oscillators.length).toBeGreaterThan(0);
    }

    const { ctx } = createMockAudioContext();
    window.AudioContext = vi.fn(() => ctx) as unknown as typeof AudioContext;
    const handle = startRingtoneLoop('melody', { volume: 0.7, crescendoSec: 10 });
    handle.stop();
    expect(ctx.close).toHaveBeenCalled();
  });

  it('throttles rapid message sound bursts to 1.5s', () => {
    const { ctx } = createMockAudioContext();
    window.AudioContext = vi.fn(() => ctx) as unknown as typeof AudioContext;

    const h1 = playThrottledMessageSound('note', { volume: 0.8 }, 1000);
    const h2 = playThrottledMessageSound('note', { volume: 0.8 }, 1500);
    const h3 = playThrottledMessageSound('note', { volume: 0.8 }, 2600);

    expect(h1).not.toBeNull();
    expect(h2).toBeNull();
    expect(h3).not.toBeNull();

    h1?.stop();
    h3?.stop();
  });

  it('returns silent no-op handle for "none"', () => {
    const handle = playSoundOnce('none');
    expect(() => handle.stop()).not.toThrow();
  });
});

describe('customSounds validation', () => {
  function fakeFile(name: string, type: string, size: number) {
    return {
      name,
      type,
      size,
      arrayBuffer: async () => new ArrayBuffer(Math.min(size, 16)),
    };
  }

  it('rejects unsupported extensions and oversized files', async () => {
    await expect(
      validateCustomSoundFile(fakeFile('doc.pdf', 'application/pdf', 100), 'message'),
    ).rejects.toThrow(/MP3/);

    await expect(
      validateCustomSoundFile(fakeFile('big.mp3', 'audio/mpeg', 2 * 1024 * 1024), 'message'),
    ).rejects.toThrow(/максимум 1 МБ/);

    await expect(
      validateCustomSoundFile(fakeFile('huge.mp3', 'audio/mpeg', 6 * 1024 * 1024), 'ringtone'),
    ).rejects.toThrow(/максимум 5 МБ/);
  });

  it('rejects undecodable audio and overlong ringtones', async () => {
    await expect(
      validateCustomSoundFile(fakeFile('broken.ogg', 'audio/ogg', 5000), 'message', async () => {
        throw new Error('Safari decode failed');
      }),
    ).rejects.toThrow(/Safari/);

    await expect(
      validateCustomSoundFile(fakeFile('long.mp3', 'audio/mpeg', 500_000), 'ringtone', async () => ({
        durationSec: 75,
        peak: 0.5,
      })),
    ).rejects.toThrow(/60 сек/);
  });

  it('accepts valid file and computes bounded peak normalization gain', async () => {
    const res = await validateCustomSoundFile(
      fakeFile('chime.mp3', 'audio/mpeg', 40_000),
      'message',
      async () => ({ durationSec: 1.4, peak: 0.4 }),
    );
    expect(res.durationSec).toBe(1.4);
    expect(computePeakGain(0.4)).toBeCloseTo(2.125, 2);
    expect(computePeakGain(0.01)).toBe(3.0);
    expect(computePeakGain(1.0)).toBeCloseTo(0.85, 2);
  });
});
