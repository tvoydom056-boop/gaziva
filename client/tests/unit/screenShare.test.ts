import { afterEach, describe, expect, it, vi } from 'vitest';
import { isScreenShareSupported, tuneScreenTrack } from '../../src/lib/screenShare';

describe('screenShare helpers', () => {
  const originalMediaDevices = navigator.mediaDevices;
  const originalMatchMedia = window.matchMedia;

  afterEach(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: originalMatchMedia,
    });
  });

  it('returns true when getDisplayMedia exists and pointer is fine (desktop)', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia: vi.fn() },
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    });

    expect(isScreenShareSupported()).toBe(true);
  });

  it('returns false when getDisplayMedia is missing', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {},
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn(() => ({ matches: false })),
    });

    expect(isScreenShareSupported()).toBe(false);
  });

  it('returns false on coarse-pointer (touch/mobile) devices even if getDisplayMedia exists', () => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getDisplayMedia: vi.fn() },
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      value: vi.fn((q: string) => ({ matches: q === '(pointer: coarse)' })),
    });

    expect(isScreenShareSupported()).toBe(false);
  });

  it('tuneScreenTrack sets contentHint="detail" and safely swallows applyConstraints errors', async () => {
    const applyConstraints = vi.fn(() => Promise.reject(new Error('unsupported')));
    const track = {
      contentHint: '',
      applyConstraints,
    };
    const fakeStream = {
      getVideoTracks: () => [track],
    } as unknown as MediaStream;

    expect(() => tuneScreenTrack(fakeStream)).not.toThrow();
    expect(track.contentHint).toBe('detail');
    expect(applyConstraints).toHaveBeenCalledWith({
      frameRate: { max: 30 },
      width: { max: 1920 },
      height: { max: 1080 },
    });
  });
});
