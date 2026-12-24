import { getVibrationSequence, type VibrationPatternId } from './swBridge';

export type { VibrationPatternId };

export interface VibrationPatternOption {
  id: VibrationPatternId;
  label: string;
  sequence: number[];
}

export const VIBRATION_PATTERNS: ReadonlyArray<VibrationPatternOption> = [
  { id: 'off', label: 'Выкл', sequence: [] },
  { id: 'short', label: 'Короткая', sequence: getVibrationSequence('short') },
  { id: 'long', label: 'Длинная', sequence: getVibrationSequence('long') },
  { id: 'pulse', label: 'Пульс', sequence: getVibrationSequence('pulse') },
  { id: 'heartbeat', label: 'Сердцебиение', sequence: getVibrationSequence('heartbeat') },
];

export interface VibrationHandle {
  stop: () => void;
}

export function isVibrationSupported(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    typeof navigator.vibrate === 'function'
  );
}

export function vibrateOnce(pattern: VibrationPatternId | number[]): boolean {
  if (!isVibrationSupported()) return false;
  const seq = Array.isArray(pattern) ? pattern : getVibrationSequence(pattern);
  if (seq.length === 0) return false;
  try {
    return navigator.vibrate(seq);
  } catch {
    return false;
  }
}

export function stopVibration(): void {
  if (!isVibrationSupported()) return;
  try {
    navigator.vibrate(0);
  } catch {
    // ignore
  }
}

/**
 * Loops a vibration pattern for incoming calls until `stop()` is called.
 */
export function startVibrationLoop(patternId: VibrationPatternId): VibrationHandle {
  if (!isVibrationSupported() || patternId === 'off') {
    return { stop: () => {} };
  }
  const seq = getVibrationSequence(patternId);
  if (seq.length === 0) return { stop: () => {} };

  const totalPatternMs = seq.reduce((acc, v) => acc + v, 0);
  const intervalMs = Math.max(1800, totalPatternMs + 900);

  let stopped = false;
  vibrateOnce(seq);
  const timer = window.setInterval(() => {
    if (stopped) return;
    vibrateOnce(seq);
  }, intervalMs);

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      window.clearInterval(timer);
      stopVibration();
    },
  };
}
