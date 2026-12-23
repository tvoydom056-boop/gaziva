import { useEffect, useState } from 'react';
import { formatCallDuration } from '../lib/callUtils';

export function useCallDuration(
  connectedAt: number | null,
  previewNow?: number,
): string | null {
  const [now, setNow] = useState(() => previewNow ?? Date.now());

  useEffect(() => {
    if (connectedAt === null || previewNow !== undefined) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [connectedAt, previewNow]);

  if (connectedAt === null) return null;
  return formatCallDuration((previewNow ?? now) - connectedAt);
}
