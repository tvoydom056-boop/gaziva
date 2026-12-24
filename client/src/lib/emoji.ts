const EMOJI_SEGMENT_REGEX =
  /^(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}]{2}|[0-9#*]\uFE0F?\u20E3)/u;

const segmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter('ru', { granularity: 'grapheme' })
    : null;

/**
 * Returns the number of emoji graphemes if the text consists solely of emoji
 * (whitespace ignored). Otherwise returns 0.
 */
export function countEmojiOnly(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;

  const segments: string[] = segmenter
    ? Array.from(segmenter.segment(trimmed), (s) => s.segment)
    : Array.from(trimmed);

  let count = 0;
  for (const seg of segments) {
    if (!seg.trim()) continue;
    if (!EMOJI_SEGMENT_REGEX.test(seg)) {
      return 0;
    }
    count += 1;
  }
  return count;
}
