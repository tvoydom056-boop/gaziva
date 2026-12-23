import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PwaUpdateState {
  needRefresh: boolean;
  updateNow: () => void;
  dismiss: () => void;
}

const SW_UPDATE_POLL_MS = 60 * 60 * 1000;

export function usePwaUpdate(): PwaUpdateState {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    let disposed = false;
    let intervalId: number | null = null;

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        if (!disposed) {
          setNeedRefresh(true);
        }
      },
      onRegisteredSW(_swUrl, registration) {
        if (disposed || !registration) return;
        intervalId = window.setInterval(() => {
          void registration.update();
        }, SW_UPDATE_POLL_MS);
      },
    });

    updateSwRef.current = updateSW;

    return () => {
      disposed = true;
      if (intervalId !== null) {
        window.clearInterval(intervalId);
        intervalId = null;
      }
    };
  }, []);

  const updateNow = useCallback(() => {
    setNeedRefresh(false);
    const fn = updateSwRef.current;
    if (fn) {
      void fn(true);
    } else {
      window.location.reload();
    }
  }, []);

  const dismiss = useCallback(() => {
    setNeedRefresh(false);
  }, []);

  return { needRefresh, updateNow, dismiss };
}
