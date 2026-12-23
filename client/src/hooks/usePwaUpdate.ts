import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface PwaUpdateState {
  needRefresh: boolean;
  updateNow: () => void;
  dismiss: () => void;
}

const SW_UPDATE_POLL_MS = 5 * 60 * 1000;

export function usePwaUpdate(): PwaUpdateState {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    let disposed = false;
    let intervalId: number | null = null;
    let regRef: ServiceWorkerRegistration | null = null;
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloading = false;

    const handleControllerChange = () => {
      if (disposed || !hadController || reloading) return;
      reloading = true;
      window.location.reload();
    };
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible' && regRef) {
        void regRef.update();
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    const updateSW = registerSW({
      immediate: true,
      onNeedRefresh() {
        if (!disposed) {
          setNeedRefresh(true);
        }
      },
      onRegisteredSW(_swUrl, registration) {
        if (disposed || !registration) return;
        regRef = registration;
        void registration.update();
        intervalId = window.setInterval(() => {
          void registration.update();
        }, SW_UPDATE_POLL_MS);
      },
    });

    updateSwRef.current = updateSW;

    return () => {
      disposed = true;
      navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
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
