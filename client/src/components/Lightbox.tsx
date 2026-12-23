import { useEffect } from 'react';

export interface LightboxImageData {
  url: string;
  filename: string;
  caption?: string;
}

interface LightboxProps {
  image: LightboxImageData | null;
  onClose: () => void;
}

export function Lightbox({ image, onClose }: LightboxProps) {
  useEffect(() => {
    if (!image) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [image, onClose]);

  if (!image) return null;

  const handleDownload = () => {
    const a = document.createElement('a');
    a.href = image.url;
    a.download = image.filename || 'photo.jpg';
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  return (
    <div
      className="fixed inset-0 z-70 bg-black/92 backdrop-blur-md flex flex-col animate-pop-in"
      role="dialog"
      aria-modal="true"
      aria-label="Просмотр изображения"
      data-testid="lightbox"
    >
      <header className="shrink-0 pt-safe px-3 h-14 flex items-center justify-between gap-2 bg-black/50 border-b border-white/10">
        <div className="min-w-0">
          <p className="text-[14px] leading-[18px] font-medium text-text-primary truncate">
            {image.filename || 'Фото'}
          </p>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleDownload}
            aria-label="Скачать фото"
            className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-primary hover:bg-white/10 transition-colors cursor-pointer"
          >
            <svg
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="7 10 12 15 17 10" />
              <line x1="12" y1="15" x2="12" y2="3" />
            </svg>
          </button>

          <button
            type="button"
            onClick={onClose}
            aria-label="Закрыть просмотр"
            className="min-w-11 min-h-11 rounded-xl flex items-center justify-center text-text-primary hover:bg-white/10 transition-colors cursor-pointer"
          >
            <svg
              className="w-5 h-5"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.1"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </button>
        </div>
      </header>

      <div
        className="flex-1 min-h-0 flex items-center justify-center p-4"
        onClick={onClose}
      >
        <img
          src={image.url}
          alt={image.caption || image.filename}
          onClick={(e) => e.stopPropagation()}
          className="max-w-full max-h-full object-contain rounded-xl shadow-[0_12px_48px_rgba(0,0,0,0.75)]"
        />
      </div>

      {image.caption && image.caption !== image.filename && (
        <div className="shrink-0 pb-safe px-4 py-3 bg-black/60 border-t border-white/10 text-center">
          <p className="text-[14px] leading-[20px] text-text-primary max-w-[600px] mx-auto break-words">
            {image.caption}
          </p>
        </div>
      )}
    </div>
  );
}

export default Lightbox;
