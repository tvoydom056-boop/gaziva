import { useEffect, useState } from 'react';

export interface VisualViewportState {
  isKeyboardOpen: boolean;
}

/**
 * Synchronizes `window.visualViewport.height` to CSS custom property `--vvh`
 * and detects virtual keyboard open state so input bar removes extra bottom safe-area.
 */
export function useVisualViewport(): VisualViewportState {
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  useEffect(() => {
    const root = document.documentElement;
    const vv = window.visualViewport;

    const update = () => {
      if (!vv) {
        root.style.setProperty('--vvh', `${window.innerHeight}px`);
        setIsKeyboardOpen(false);
        return;
      }

      root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      // Heuristic: virtual keyboard shrinks visualViewport by > 120px vs layout viewport
      const heightDelta = window.innerHeight - vv.height;
      setIsKeyboardOpen(heightDelta > 120);
    };

    update();
    window.addEventListener('resize', update);
    vv?.addEventListener('resize', update);
    vv?.addEventListener('scroll', update);

    return () => {
      window.removeEventListener('resize', update);
      vv?.removeEventListener('resize', update);
      vv?.removeEventListener('scroll', update);
    };
  }, []);

  return { isKeyboardOpen };
}
