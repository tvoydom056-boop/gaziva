import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ExitFullscreenIcon,
  FullscreenIcon,
  ScreenShareIcon,
} from './CallIcons';

interface ScreenShareStageProps {
  stream: MediaStream;
  sharerName: string;
  testId?: string;
}

/**
 * Большая сцена для просмотра экрана собеседника с кнопкой полноэкранного режима
 * и индикатором ожидания первого кадра.
 */
export function ScreenShareStage({
  stream,
  sharerName,
  testId = 'call-screenshare-stage',
}: ScreenShareStageProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [hasFrame, setHasFrame] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    setHasFrame(false);
    const video = videoRef.current;
    if (!video) return;

    if (video.srcObject !== stream) {
      video.srcObject = stream;
    }

    const markReady = () => setHasFrame(true);
    if (video.readyState >= 2) {
      setHasFrame(true);
    }
    video.addEventListener('loadeddata', markReady);
    video.addEventListener('playing', markReady);
    void video.play().catch(() => {});

    return () => {
      video.removeEventListener('loadeddata', markReady);
      video.removeEventListener('playing', markReady);
    };
  }, [stream]);

  useEffect(() => {
    const onFullscreenChange = () => {
      setIsFullscreen(document.fullscreenElement === stageRef.current);
    };
    document.addEventListener('fullscreenchange', onFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFullscreenChange);
    };
  }, []);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement === el) {
      void document.exitFullscreen?.().catch(() => {});
    } else if (typeof el.requestFullscreen === 'function') {
      void el.requestFullscreen().catch(() => {});
    }
  }, []);

  return (
    <div
      ref={stageRef}
      data-testid={testId}
      className="relative flex-1 min-w-0 min-h-0 w-full h-full overflow-hidden rounded-[14px] bg-[#0e1621] border border-border-default flex items-center justify-center select-none"
    >
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        onDoubleClick={toggleFullscreen}
        data-testid="call-screenshare-video"
        aria-label={`Экран ${sharerName}`}
        className="w-full h-full object-contain"
      />

      {!hasFrame && (
        <div
          data-testid="call-screenshare-loading"
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#0e1621]/90 text-text-secondary"
        >
          <span
            aria-hidden="true"
            className="w-7 h-7 rounded-full border-2 border-accent-solid/30 border-t-accent-solid animate-spin"
          />
          <span className="text-[13px] leading-[18px]">Подключаем экран…</span>
        </div>
      )}

      <div className="absolute top-3 left-3 max-w-[calc(100%-64px)] h-8 px-3 rounded-full bg-black/60 backdrop-blur-sm border border-white/10 flex items-center gap-2 pointer-events-none">
        <ScreenShareIcon className="w-4 h-4 text-accent-text shrink-0" />
        <span className="text-[13px] leading-[16px] font-medium text-text-primary truncate">
          {sharerName} показывает экран
        </span>
      </div>

      <button
        type="button"
        onClick={toggleFullscreen}
        data-testid="call-screenshare-fullscreen"
        aria-label={isFullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'}
        title={isFullscreen ? 'Выйти из полноэкранного режима' : 'На весь экран'}
        className="absolute top-3 right-3 w-9 h-9 rounded-full bg-black/60 hover:bg-black/80 active:scale-95 backdrop-blur-sm border border-white/10 text-text-primary flex items-center justify-center transition-[background-color,transform] duration-150 cursor-pointer"
      >
        {isFullscreen ? (
          <ExitFullscreenIcon className="w-4 h-4" />
        ) : (
          <FullscreenIcon className="w-4 h-4" />
        )}
      </button>
    </div>
  );
}
