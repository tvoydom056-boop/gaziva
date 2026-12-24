import { useEffect, useState } from 'react';

interface WindowControlsOverlayLike extends EventTarget {
  readonly visible: boolean;
}

function getWco(): WindowControlsOverlayLike | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & {
    windowControlsOverlay?: WindowControlsOverlayLike;
  };
  return nav.windowControlsOverlay ?? null;
}

export function useWindowControlsOverlay(): { visible: boolean } {
  const [visible, setVisible] = useState<boolean>(() => Boolean(getWco()?.visible));

  useEffect(() => {
    const wco = getWco();
    if (!wco) return;

    const handleChange = () => {
      setVisible(Boolean(wco.visible));
    };

    handleChange();
    wco.addEventListener('geometrychange', handleChange);
    return () => {
      wco.removeEventListener('geometrychange', handleChange);
    };
  }, []);

  return { visible };
}
