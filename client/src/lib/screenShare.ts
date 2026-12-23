/**
 * Поддержка и тюнинг демонстрации экрана в звонках 1:1.
 * Показ экрана доступен только на десктопе (getDisplayMedia отсутствует на iOS/Android
 * или работает нестабильно на сенсорных устройствах); просмотр чужого экрана работает везде.
 */
export function isScreenShareSupported(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return false;
  if (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  ) {
    return false;
  }
  return true;
}

/**
 * Подсказка кодеку приоритезировать чёткость текста/кода и ограничить частоту кадров,
 * чтобы экономить трафик через TURN без потери читаемости.
 */
export function tuneScreenTrack(stream: MediaStream | null | undefined): void {
  if (!stream || typeof stream.getVideoTracks !== 'function') return;
  for (const track of stream.getVideoTracks()) {
    if ('contentHint' in track) {
      try {
        track.contentHint = 'detail';
      } catch {
        // ignore
      }
    }
    if (typeof track.applyConstraints === 'function') {
      void track
        .applyConstraints({
          frameRate: { max: 30 },
          width: { max: 1920 },
          height: { max: 1080 },
        })
        .catch(() => {});
    }
  }
}
