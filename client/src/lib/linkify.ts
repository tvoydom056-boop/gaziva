export type LinkPart =
  | { kind: 'text'; text: string }
  | { kind: 'link'; text: string; href: string };

const URL_REGEX = /(?:https?:\/\/|www\.)\S+/gi;
const TRAILING_PUNCT_REGEX = /[.,!?;:»"']+$/;

function countChar(str: string, ch: string): number {
  let count = 0;
  for (let i = 0; i < str.length; i += 1) {
    if (str[i] === ch) count += 1;
  }
  return count;
}

function stripTrailingPunctuation(raw: string): { url: string; trailing: string } {
  let url = raw;
  let trailing = '';

  while (url.length > 0) {
    const punctMatch = TRAILING_PUNCT_REGEX.exec(url);
    if (punctMatch) {
      trailing = punctMatch[0] + trailing;
      url = url.slice(0, -punctMatch[0].length);
      continue;
    }
    if (url.endsWith(')') && countChar(url, ')') > countChar(url, '(')) {
      trailing = ')' + trailing;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }

  return { url, trailing };
}

function toSafeHref(url: string): string | null {
  const candidate = /^www\./i.test(url) ? `https://${url}` : url;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return candidate;
  } catch {
    return null;
  }
}

export function splitLinks(text: string): LinkPart[] {
  if (!text) return [];
  const parts: LinkPart[] = [];
  let lastIndex = 0;
  URL_REGEX.lastIndex = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = parts[parts.length - 1];
    if (prev && prev.kind === 'text') {
      prev.text += chunk;
    } else {
      parts.push({ kind: 'text', text: chunk });
    }
  };

  let match: RegExpExecArray | null;
  while ((match = URL_REGEX.exec(text)) !== null) {
    const start = match.index;
    const raw = match[0];

    // Guard against matching protocols embedded inside another scheme like javascript:https://
    if (start > 0) {
      const prev = text[start - 1];
      if (prev && /[a-zA-Z0-9:]/.test(prev)) {
        continue;
      }
    }

    const { url, trailing } = stripTrailingPunctuation(raw);
    const href = url.length > 0 ? toSafeHref(url) : null;
    if (!href) continue;

    if (start > lastIndex) {
      pushText(text.slice(lastIndex, start));
    }
    parts.push({ kind: 'link', text: url, href });
    if (trailing) {
      pushText(trailing);
    }
    lastIndex = start + raw.length;
  }

  if (lastIndex < text.length) {
    pushText(text.slice(lastIndex));
  }

  return parts.length > 0 ? parts : [{ kind: 'text', text }];
}
