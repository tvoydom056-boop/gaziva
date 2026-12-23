import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { MatrixClient } from 'matrix-js-sdk';
import type { UseCallResult } from '../../hooks/useCall';
import { useCallPrefs } from '../../hooks/useCallPrefs';
import { applySinkId } from '../../lib/audioDevices';
import { CallScreen, type CallSelfInfo } from './CallScreen';
import { IncomingCall } from './IncomingCall';

/** Воспроизводит голос собеседника на выбранном динамике. */
function CallAudioSink({ stream }: { stream: MediaStream | null }) {
  const { speakerDeviceId } = useCallPrefs();
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    if (el.srcObject !== stream) {
      el.srcObject = stream;
    }
    if (stream) {
      void el.play().catch(() => {});
    }
  }, [stream]);

  useEffect(() => {
    const el = audioRef.current;
    if (el) void applySinkId(el, speakerDeviceId);
  }, [speakerDeviceId]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
}

interface CallLayerProps {
  client: MatrixClient | null;
  calls: UseCallResult;
  self: CallSelfInfo;
  minimized: boolean;
  onMinimizeToChats: () => void;
  onOpenCallChat: () => void;
}

/**
 * Слой звонка поверх приложения:
 * - CallAudioSink всегда смонтирован, пока идёт звонок (даже в свёрнутом режиме — голос не прерывается).
 * - #root получает inert только пока открыт полноэкранный оверлей (входящий или развёрнутый CallScreen).
 */
export function CallLayer({
  client,
  calls,
  self,
  minimized,
  onMinimizeToChats,
  onOpenCallChat,
}: CallLayerProps) {
  const { activeCall } = calls;
  const overlayOpen =
    activeCall !== null && (activeCall.phase === 'incoming' || !minimized);

  useEffect(() => {
    if (!overlayOpen) return;
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      root?.removeAttribute('inert');
      document.body.style.overflow = prevOverflow;
    };
  }, [overlayOpen]);

  if (!activeCall || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <CallAudioSink stream={activeCall.remoteStream} />
      {activeCall.phase === 'incoming' ? (
        <IncomingCall
          client={client}
          call={activeCall}
          onAccept={() => void calls.answer()}
          onReject={calls.reject}
        />
      ) : !minimized ? (
        <CallScreen
          client={client}
          call={activeCall}
          self={self}
          onToggleMic={() => void calls.toggleMic()}
          onToggleScreenshare={() => void calls.toggleScreenshare()}
          onHangup={calls.hangup}
          onMinimizeToChats={onMinimizeToChats}
          onOpenCallChat={onOpenCallChat}
        />
      ) : null}
    </>,
    document.body,
  );
}
