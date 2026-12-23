const SOUND_ENABLED_KEY = 'gaziva:sound-enabled';
const AUTO_TRANSCRIBE_KEY = 'gaziva:auto-transcribe';

let sharedAudioCtx: AudioContext | null = null;

export function isSoundEnabled(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(SOUND_ENABLED_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function setSoundEnabled(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  try {
    storage?.setItem(SOUND_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage failures
  }
}

export function isAutoTranscribeEnabled(
  storage: Pick<Storage, 'getItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): boolean {
  if (!storage) return true;
  try {
    const raw = storage.getItem(AUTO_TRANSCRIBE_KEY);
    return raw === null ? true : raw === '1';
  } catch {
    return true;
  }
}

export function setAutoTranscribeEnabled(
  enabled: boolean,
  storage: Pick<Storage, 'setItem'> | null = typeof window !== 'undefined'
    ? window.localStorage
    : null,
): void {
  try {
    storage?.setItem(AUTO_TRANSCRIBE_KEY, enabled ? '1' : '0');
  } catch {
    // ignore storage failures
  }
}

interface WebkitWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx;
  }
  const Ctor =
    window.AudioContext ?? (window as WebkitWindow).webkitAudioContext;
  if (!Ctor) return null;
  try {
    sharedAudioCtx = new Ctor();
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/**
 * Synthesizes a soft two-tone incoming message chime via local Web Audio API.
 * Gracefully ignores browser autoplay blocks without unhandled rejections.
 */
export function playIncomingMessageSound(): void {
  if (!isSoundEnabled()) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  const triggerChime = () => {
    try {
      const now = ctx.currentTime;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.08, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.28);
      gain.connect(ctx.destination);

      const osc1 = ctx.createOscillator();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, now); // D5
      osc1.frequency.exponentialRampToValueAtTime(880, now + 0.11); // A5
      osc1.connect(gain);
      osc1.start(now);
      osc1.stop(now + 0.29);
    } catch {
      // ignore synthesis errors
    }
  };

  if (ctx.state === 'suspended') {
    void ctx.resume().then(triggerChime).catch(() => {
      // Autoplay blocked before user gesture — silently skip
    });
  } else {
    triggerChime();
  }
}
