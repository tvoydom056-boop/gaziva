export interface AvatarGradient {
  from: string;
  to: string;
}

export const SAVED_MESSAGES_GRADIENT: AvatarGradient = {
  from: '#3b82f6',
  to: '#8b5cf6',
};

const AVATAR_GRADIENTS: readonly AvatarGradient[] = [
  { from: '#2563eb', to: '#4f46e5' },
  { from: '#059669', to: '#0d9488' },
  { from: '#7c3aed', to: '#c026d3' },
  { from: '#ea580c', to: '#e11d48' },
  { from: '#0284c7', to: '#2563eb' },
  { from: '#d97706', to: '#dc2626' },
  { from: '#4f46e5', to: '#9333ea' },
  { from: '#0d9488', to: '#0284c7' },
] as const;

// 6 high-contrast light colors (WCAG AA >= 4.5:1 on #171a26 incoming bubble surface)
const GROUP_NAME_COLORS: readonly string[] = [
  '#93c5fd', // sky blue
  '#6ee7b7', // mint emerald
  '#d8b4fe', // lavender
  '#fdba74', // warm peach
  '#f9a8d4', // rose pink
  '#fde047', // soft gold
] as const;

export function hashIdentifier(input: string): number {
  let hash = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function getAvatarGradient(id: string): AvatarGradient {
  const idx = hashIdentifier(id || 'gaziva') % AVATAR_GRADIENTS.length;
  return AVATAR_GRADIENTS[idx] ?? AVATAR_GRADIENTS[0]!;
}

export function getAvatarBackgroundStyle(id: string, isSaved = false): string {
  const pair = isSaved ? SAVED_MESSAGES_GRADIENT : getAvatarGradient(id);
  return `linear-gradient(135deg, ${pair.from} 0%, ${pair.to} 100%)`;
}

export function getGroupSenderColor(userId: string): string {
  const idx = hashIdentifier(userId || 'user') % GROUP_NAME_COLORS.length;
  return GROUP_NAME_COLORS[idx] ?? GROUP_NAME_COLORS[0]!;
}

export function getInitials(name: string): string {
  const cleaned = name.trim().replace(/^@/, '');
  if (!cleaned) return 'G';
  const words = cleaned
    .split(/[\s._\-·/|,;:]+/)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => /[\p{L}\p{N}]/u.test(w));

  if (words.length >= 2) {
    const first = Array.from(words[0] ?? '')[0] ?? '';
    const second = Array.from(words[1] ?? '')[0] ?? '';
    return `${first}${second}`.toUpperCase();
  }
  const single = words[0];
  if (!single) return 'G';
  const chars = Array.from(single);
  return chars.slice(0, 2).join('').toUpperCase();
}
