const VOICE_HEARD_KEY = 'gaziva:voice-heard';
const MAX_HEARD_IDS = 500;

let cache: Set<string> | null = null;

function loadHeardSet(): Set<string> {
  if (cache) return cache;
  try {
    if (typeof window === 'undefined') {
      cache = new Set();
      return cache;
    }
    const raw = window.localStorage.getItem(VOICE_HEARD_KEY);
    if (!raw) {
      cache = new Set();
      return cache;
    }
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      cache = new Set(parsed.filter((x): x is string => typeof x === 'string'));
      return cache;
    }
  } catch {
    // ignore storage errors
  }
  cache = new Set();
  return cache;
}

export function isVoiceHeard(messageId: string): boolean {
  if (!messageId) return true;
  return loadHeardSet().has(messageId);
}

export function markVoiceHeard(messageId: string): void {
  if (!messageId) return;
  const set = loadHeardSet();
  if (set.has(messageId)) return;
  set.add(messageId);
  while (set.size > MAX_HEARD_IDS) {
    const oldest = set.values().next().value;
    if (oldest) set.delete(oldest);
    else break;
  }
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(
        VOICE_HEARD_KEY,
        JSON.stringify(Array.from(set)),
      );
    }
  } catch {
    // ignore
  }
}
