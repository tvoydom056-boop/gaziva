import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clampSidebarWidth,
  getMaxSidebarWidth,
  isCompactSidebarWidth,
  loadSidebarWidth,
  saveSidebarWidth,
  SIDEBAR_COMPACT_WIDTH,
  SIDEBAR_DEFAULT_WIDTH,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_STORAGE_KEY,
  stepSidebarWidth,
} from '../../src/lib/sidebarWidth';

describe('sidebarWidth helpers', () => {
  const storage = new Map<string, string>();
  const originalLocalStorage = globalThis.localStorage;

  beforeEach(() => {
    storage.clear();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, val: string) => {
          storage.set(key, val);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalLocalStorage,
    });
  });

  it('clamps width within [MIN, MAX] and snaps to compact 72px below threshold', () => {
    expect(clampSidebarWidth(120, 1440)).toBe(SIDEBAR_COMPACT_WIDTH);
    expect(clampSidebarWidth(169, 1440)).toBe(SIDEBAR_COMPACT_WIDTH);
    expect(clampSidebarWidth(170, 1440)).toBe(SIDEBAR_MIN_WIDTH);
    expect(clampSidebarWidth(410, 1440)).toBe(410);
    expect(clampSidebarWidth(900, 1440)).toBe(SIDEBAR_MAX_WIDTH);
  });

  it('respects remaining chat space on narrower desktop viewports', () => {
    expect(getMaxSidebarWidth(768)).toBe(408); // 768 - 360
    expect(clampSidebarWidth(500, 768)).toBe(408);
    expect(getMaxSidebarWidth(500)).toBe(SIDEBAR_MIN_WIDTH);
  });

  it('steps smoothly with keyboard arrows including compact <-> expanded jump', () => {
    expect(stepSidebarWidth(SIDEBAR_MIN_WIDTH, -16, 1440)).toBe(SIDEBAR_COMPACT_WIDTH);
    expect(stepSidebarWidth(SIDEBAR_COMPACT_WIDTH, 16, 1440)).toBe(SIDEBAR_MIN_WIDTH);
    expect(stepSidebarWidth(332, 16, 1440)).toBe(348);
    expect(isCompactSidebarWidth(SIDEBAR_COMPACT_WIDTH)).toBe(true);
    expect(isCompactSidebarWidth(SIDEBAR_MIN_WIDTH)).toBe(false);
  });

  it('persists and loads sidebar width safely from localStorage', () => {
    expect(loadSidebarWidth(1440)).toBe(SIDEBAR_DEFAULT_WIDTH);

    saveSidebarWidth(448);
    expect(storage.get(SIDEBAR_STORAGE_KEY)).toBe('448');
    expect(loadSidebarWidth(1440)).toBe(448);

    // Compact width persists across reloads
    saveSidebarWidth(SIDEBAR_COMPACT_WIDTH);
    expect(loadSidebarWidth(1440)).toBe(SIDEBAR_COMPACT_WIDTH);

    // Corrupted values fall back cleanly
    storage.set(SIDEBAR_STORAGE_KEY, 'not-a-number');
    expect(loadSidebarWidth(1440)).toBe(SIDEBAR_DEFAULT_WIDTH);
  });
});
