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
}

/**
 * Слой звонка поверх приложения: портал в body, остальной интерфейс
 * на время звонка недоступен (inert), скролл страницы заблокирован.
 */
export function CallLayer({ client, calls, self }: CallLayerProps) {
  const { activeCall } = calls;
  const visible = activeCall !== null;

  useEffect(() => {
    if (!visible) return;
    const root = document.getElementById('root');
    root?.setAttribute('inert', '');
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      root?.removeAttribute('inert');
      document.body.style.overflow = prevOverflow;
    };
  }, [visible]);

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
      ) : (
        <CallScreen
          client={client}
          call={activeCall}
          self={self}
          onToggleMic={() => void calls.toggleMic()}
          onHangup={calls.hangup}
        />
      )}
    </>,
    document.body,
  );
}
