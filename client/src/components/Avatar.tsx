import { useEffect, useState } from 'react';
import type { MatrixClient } from 'matrix-js-sdk';
import { getAvatarBackgroundStyle, getInitials } from '../lib/avatars';
import { downloadAuthenticatedMxcUrl } from '../matrix/media';

interface AvatarProps {
  id: string;
  name: string;
  client?: MatrixClient | null;
  avatarMxc?: string | null;
  previewAvatarUrl?: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'drawer' | 'xl' | 'profile' | 'call' | 'incoming';
  isSaved?: boolean;
  isOnline?: boolean;
  showPresence?: boolean;
  presenceRingClass?: string;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  xs: 'w-7 h-7 text-[11px]',
  sm: 'w-8 h-8 text-[12px]',
  md: 'w-10 h-10 text-[14px]',
  lg: 'w-12 h-12 text-[16px]',
  drawer: 'w-14 h-14 text-[20px]',
  xl: 'w-16 h-16 text-[22px]',
  profile: 'w-[72px] h-[72px] text-[26px]',
  call: 'w-24 h-24 text-[34px] md:w-32 md:h-32 md:text-[44px]',
  incoming: 'w-28 h-28 text-[40px] md:w-24 md:h-24 md:text-[34px]',
};

const DOT_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  xs: 'w-2 h-2',
  sm: 'w-2.5 h-2.5',
  md: 'w-3 h-3',
  lg: 'w-3.5 h-3.5',
  drawer: 'w-3.5 h-3.5',
  xl: 'w-4 h-4',
  profile: 'w-4 h-4',
  call: 'w-5 h-5',
  incoming: 'w-5 h-5',
};

export function Avatar({
  id,
  name,
  client,
  avatarMxc,
  previewAvatarUrl,
  size = 'md',
  isSaved = false,
  isOnline = false,
  showPresence = false,
  presenceRingClass = 'border-canvas',
}: AvatarProps) {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(
    previewAvatarUrl ?? null,
  );

  useEffect(() => {
    if (previewAvatarUrl) {
      setResolvedUrl(previewAvatarUrl);
      return;
    }
    if (!client || !avatarMxc || isSaved) {
      setResolvedUrl(null);
      return;
    }

    let cancelled = false;
    void downloadAuthenticatedMxcUrl(client, avatarMxc).then((url) => {
      if (!cancelled) {
        setResolvedUrl(url);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [client, avatarMxc, previewAvatarUrl, isSaved]);

  const bgStyle = getAvatarBackgroundStyle(id || name, isSaved);
  const initials = getInitials(name);

  return (
    <div
      className={`relative shrink-0 rounded-full flex items-center justify-center font-semibold text-white select-none shadow-[inset_0_1px_0_rgba(255,255,255,0.18)] ${SIZE_CLASSES[size]}`}
      style={{ backgroundImage: resolvedUrl ? undefined : bgStyle }}
    >
      {resolvedUrl ? (
        <img
          src={resolvedUrl}
          alt={name}
          className="w-full h-full rounded-full object-cover"
        />
      ) : isSaved ? (
        <svg
          className="w-[46%] h-[46%] text-white"
          viewBox="0 0 24 24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d="M6 3a2 2 0 0 0-2 2v16l8-4.5L20 21V5a2 2 0 0 0-2-2H6Z" />
        </svg>
      ) : (
        <span>{initials}</span>
      )}

      {showPresence && !isSaved && (
        <span
          className={`absolute -bottom-0.5 -right-0.5 rounded-full border-2 ${presenceRingClass} ${DOT_CLASSES[size]} ${
            isOnline ? 'bg-online' : 'bg-text-muted'
          }`}
          aria-hidden="true"
        />
      )}
    </div>
  );
}
