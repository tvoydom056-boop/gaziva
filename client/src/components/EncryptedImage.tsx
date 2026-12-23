import { useEffect, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import type { MediaAttachmentMeta } from '../lib/timelineAggregator';
import {
  downloadAndDecryptCachedBlobUrl,
  getCachedDecryptedMediaUrl,
} from '../matrix/media';
import type { LightboxImageData } from './Lightbox';

interface EncryptedImageProps {
  client?: MatrixClient | null;
  media: MediaAttachmentMeta;
  caption?: string;
  onOpenLightbox?: (data: LightboxImageData) => void;
}

export function EncryptedImage({
  client,
  media,
  caption,
  onOpenLightbox,
}: EncryptedImageProps) {
  const initialUrl =
    media.previewUrl ??
    (media.file ? getCachedDecryptedMediaUrl(media.file) : undefined) ??
    null;

  const [imageUrl, setImageUrl] = useState<string | null>(initialUrl);
  const [loading, setLoading] = useState(!initialUrl);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (media.previewUrl) {
      setImageUrl(media.previewUrl);
      setLoading(false);
      setError(null);
      return;
    }
    if (!client || !media.file) {
      setLoading(false);
      setError('Изображение недоступно');
      return;
    }

    const cached = getCachedDecryptedMediaUrl(media.file);
    if (cached) {
      setImageUrl(cached);
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    // URL lifecycle is managed by MediaLruCache — do NOT revoke on unmount!
    void downloadAndDecryptCachedBlobUrl(client, media.file, media.mimeType)
      .then((url) => {
        if (cancelled) return;
        setImageUrl(url);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof Error ? err.message : 'Не удалось расшифровать фото',
        );
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [client, media.file, media.mimeType, media.previewUrl]);

  const aspectRatio =
    media.width && media.height && media.width > 0 && media.height > 0
      ? `${media.width} / ${media.height}`
      : '4 / 3';

  return (
    <div
      className="relative overflow-hidden rounded-[14px] bg-canvas/50 w-full max-w-[300px]"
      style={{ aspectRatio }}
    >
      {loading && (
        <div className="w-full h-full min-h-[140px] flex items-center justify-center bg-surface-elevated/60 animate-pulse">
          <span className="text-[12px] text-text-secondary">Расшифровка фото…</span>
        </div>
      )}

      {!loading && error && (
        <div className="w-full h-full min-h-[120px] p-4 flex flex-col items-center justify-center text-center bg-surface-elevated/70">
          <span className="text-[12px] text-danger-text">{error}</span>
        </div>
      )}

      {!loading && !error && imageUrl && (
        <button
          type="button"
          onClick={() =>
            onOpenLightbox?.({
              url: imageUrl,
              filename: media.filename || 'photo.jpg',
              caption,
            })
          }
          aria-label="Открыть фото на весь экран"
          className="block w-full h-full p-0 border-0 bg-transparent cursor-pointer focus-visible:outline-2"
        >
          <img
            src={imageUrl}
            alt={caption || media.filename || 'Фото'}
            className="w-full h-full object-cover"
            loading="lazy"
          />
        </button>
      )}
    </div>
  );
}
