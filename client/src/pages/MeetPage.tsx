import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { MeetLobby, type MeetLobbyJoinOptions } from '../components/meet/MeetLobby';
import { MeetRoomScreen } from '../components/meet/MeetRoomScreen';
import { useCallPrefs } from '../hooks/useCallPrefs';
import { useMeetRoom, type MeetPeerView } from '../hooks/useMeetRoom';
import { applySinkId } from '../lib/audioDevices';
import {
  fetchMeetPreview,
  MeetApiError,
  type MeetChatMessage,
  type MeetRoomPreview,
} from '../lib/meetApi';
import { readStoredMatrixSessionRaw, saveStoredMeetName } from '../lib/meetLinks';

export interface MeetAudioPeer {
  id: string;
  audioStream: MediaStream | null;
}

function PeerAudioSink({ stream }: { stream: MediaStream | null }) {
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

/**
 * Скрытые <audio> элементы для каждого удалённого участника видеовстречи.
 * Монтируется вне свёрнутой ветки, чтобы голос не прерывался при сворачивании.
 */
export function MeetAudioSinks({ peers }: { peers: MeetAudioPeer[] }) {
  return (
    <div className="hidden" aria-hidden="true">
      {peers.map((peer) => (
        <PeerAudioSink key={peer.id} stream={peer.audioStream} />
      ))}
    </div>
  );
}

export interface MeetPagePreviewLobby {
  preview: MeetRoomPreview | null;
  loading?: boolean;
  errorStatus?: number | null;
  errorMessage?: string | null;
  defaultName?: string;
}

export interface MeetPagePreviewRoom {
  phase?: string;
  roomTitle?: string;
  hostName?: string;
  selfId?: string;
  selfName?: string;
  isHost?: boolean;
  connectedAt?: number | null;
  micMuted?: boolean;
  micAvailable?: boolean;
  micWarning?: string | null;
  cameraOn?: boolean;
  screenOn?: boolean;
  localSpeaking?: boolean;
  localAudioStream?: MediaStream | null;
  localCameraStream?: MediaStream | null;
  localScreenStream?: MediaStream | null;
  peers?: MeetPeerView[];
  messages?: MeetChatMessage[];
  unreadChatCount?: number;
  chatOpen?: boolean;
  endReason?: string | null;
  error?: string | null;
  previewNow?: number;
  screenShareSupported?: boolean;
}

export interface MeetEmbeddedState {
  recording: boolean;
  roomTitle: string;
  participantCount: number;
  connectedAt: number | null;
  micMuted: boolean;
  phase: string;
  toggleMic: () => void;
  leave: () => void;
}

export interface MeetPageProps {
  code: string;
  embeddedHost?: {
    accessToken: string;
    displayName: string;
    minimized?: boolean;
    onMinimize?: () => void;
    onExit?: () => void;
    onStateChange?: (state: MeetEmbeddedState) => void;
  };
  previewLobby?: MeetPagePreviewLobby;
  previewRoom?: MeetPagePreviewRoom;
}

function LiveMeetPage({
  code,
  embeddedHost,
}: {
  code: string;
  embeddedHost?: MeetPageProps['embeddedHost'];
}) {
  const [preview, setPreview] = useState<MeetRoomPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(true);
  const [previewErrorStatus, setPreviewErrorStatus] = useState<number | null>(null);
  const [previewErrorMessage, setPreviewErrorMessage] = useState<string | null>(null);
  const [joinedOnce, setJoinedOnce] = useState(false);

  const effectiveHostToken = useMemo(
    () => embeddedHost?.accessToken || readStoredMatrixSessionRaw()?.accessToken || null,
    [embeddedHost?.accessToken],
  );

  const room = useMeetRoom({
    code,
    hostAccessToken: effectiveHostToken,
    onRoomEnded: () => {
      // Остаёмся на экране завершения с кнопками выхода/переподключения
    },
  });

  const loadPreview = useCallback(async () => {
    setPreviewLoading(true);
    setPreviewErrorStatus(null);
    setPreviewErrorMessage(null);
    try {
      const data = await fetchMeetPreview(code);
      setPreview(data);
    } catch (err) {
      setPreview(null);
      if (err instanceof MeetApiError) {
        setPreviewErrorStatus(err.status);
        setPreviewErrorMessage(err.message);
      } else {
        setPreviewErrorStatus(0);
        setPreviewErrorMessage(
          err instanceof Error ? err.message : 'Не удалось загрузить информацию о встрече',
        );
      }
    } finally {
      setPreviewLoading(false);
    }
  }, [code]);

  useEffect(() => {
    void loadPreview();
  }, [loadPreview]);

  const handleJoin = useCallback(
    (opts: MeetLobbyJoinOptions) => {
      saveStoredMeetName(opts.displayName);
      setJoinedOnce(true);
      void room.join({
        displayName: opts.displayName,
        initialMicMuted: opts.micMuted,
        initialCameraOn: opts.cameraOn,
      });
    },
    [room],
  );

  const handleReconnect = useCallback(() => {
    setJoinedOnce(false);
    void loadPreview();
  }, [loadPreview]);

  const handleExit = useCallback(() => {
    if (embeddedHost?.onExit) {
      embeddedHost.onExit();
    } else if (typeof window !== 'undefined') {
      window.location.href = '/';
    }
  }, [embeddedHost]);

  const showRoom = joinedOnce || room.phase !== 'idle';
  const minimized = Boolean(embeddedHost?.minimized);
  const onStateChange = embeddedHost?.onStateChange;
  const resolvedTitle = room.roomTitle || preview?.title || 'Видеовстреча';
  const participantCount = 1 + room.peers.length;
  const recording = room.recording.active || room.peers.some((peer) => peer.recording);
  const toggleMicRef = useRef(room.toggleMic);
  const leaveRef = useRef(room.leave);
  toggleMicRef.current = room.toggleMic;
  leaveRef.current = room.leave;

  useEffect(() => {
    if (!onStateChange) return;
    onStateChange({
      recording,
      roomTitle: resolvedTitle,
      participantCount,
      connectedAt: room.connectedAt,
      micMuted: room.micMuted,
      phase: room.phase,
      toggleMic: () => void toggleMicRef.current(),
      leave: () => leaveRef.current(),
    });
  }, [
    onStateChange,
    recording,
    resolvedTitle,
    participantCount,
    room.connectedAt,
    room.micMuted,
    room.phase,
  ]);

  return (
    <>
      <MeetAudioSinks peers={room.peers} />
      {minimized ? null : showRoom ? (
        <MeetRoomScreen
          code={code}
          phase={room.phase}
          recording={room.recording}
          roomTitle={resolvedTitle}
          hostName={room.hostName || preview?.hostName || ''}
          selfId={room.selfId ?? ''}
          selfName={room.selfName || embeddedHost?.displayName || 'Вы'}
          isHost={room.isHost || Boolean(embeddedHost)}
          connectedAt={room.connectedAt}
          micMuted={room.micMuted}
          micAvailable={room.micAvailable}
          micWarning={room.micWarning}
          cameraOn={room.cameraOn}
          screenOn={room.screenOn}
          localSpeaking={room.localSpeaking}
          localAudioStream={room.localAudioStream}
          localCameraStream={room.localCameraStream}
          localScreenStream={room.localScreenStream}
          peers={room.peers}
          messages={room.messages}
          unreadChatCount={room.unreadChatCount}
          chatOpen={room.chatOpen}
          endReason={room.endReason}
          error={room.error}
          onToggleMic={() => void room.toggleMic()}
          onToggleCamera={() => void room.toggleCamera()}
          onToggleScreenshare={() => void room.toggleScreenshare()}
          onSetChatOpen={room.setChatOpen}
          onSendChat={room.sendChat}
          onLeave={room.leave}
          onEndRoomForAll={() => void room.endRoomForAll()}
          onMinimize={embeddedHost?.onMinimize}
          onReconnect={handleReconnect}
          onExit={handleExit}
        />
      ) : (
        <MeetLobby
          code={code}
          preview={preview}
          loading={previewLoading}
          errorStatus={previewErrorStatus}
          errorMessage={previewErrorMessage}
          defaultName={embeddedHost?.displayName ?? ''}
          onJoin={handleJoin}
          onRetry={() => void loadPreview()}
          onBackHome={handleExit}
        />
      )}
    </>
  );
}

export function MeetPage({
  code,
  embeddedHost,
  previewLobby,
  previewRoom,
}: MeetPageProps) {
  const [previewChatOpen, setPreviewChatOpen] = useState(previewRoom?.chatOpen ?? false);

  if (previewRoom) {
    return (
      <>
        <MeetAudioSinks peers={previewRoom.peers ?? []} />
        <MeetRoomScreen
          code={code}
          phase={previewRoom.phase ?? 'connected'}
          roomTitle={previewRoom.roomTitle ?? 'Поболтать с друзьями'}
          hostName={previewRoom.hostName ?? 'Даня'}
          selfId={previewRoom.selfId ?? 'self'}
          selfName={previewRoom.selfName ?? 'Вы'}
          isHost={previewRoom.isHost ?? true}
          connectedAt={previewRoom.connectedAt ?? null}
          micMuted={previewRoom.micMuted ?? false}
          micAvailable={previewRoom.micAvailable ?? true}
          micWarning={previewRoom.micWarning ?? null}
          cameraOn={previewRoom.cameraOn ?? false}
          screenOn={previewRoom.screenOn ?? false}
          localSpeaking={previewRoom.localSpeaking ?? false}
          localAudioStream={previewRoom.localAudioStream ?? null}
          localCameraStream={previewRoom.localCameraStream ?? null}
          localScreenStream={previewRoom.localScreenStream ?? null}
          peers={previewRoom.peers ?? []}
          messages={previewRoom.messages ?? []}
          unreadChatCount={previewRoom.unreadChatCount ?? 0}
          chatOpen={previewChatOpen}
          endReason={previewRoom.endReason ?? null}
          error={previewRoom.error ?? null}
          previewNow={previewRoom.previewNow}
          screenShareSupported={previewRoom.screenShareSupported}
          onToggleMic={() => {}}
          onToggleCamera={() => {}}
          onToggleScreenshare={() => {}}
          onSetChatOpen={setPreviewChatOpen}
          onSendChat={() => {}}
          onLeave={() => {}}
          onEndRoomForAll={() => {}}
          onMinimize={embeddedHost?.onMinimize}
          onExit={embeddedHost?.onExit}
        />
      </>
    );
  }

  if (previewLobby) {
    return (
      <MeetLobby
        code={code}
        preview={previewLobby.preview}
        loading={previewLobby.loading ?? false}
        errorStatus={previewLobby.errorStatus ?? null}
        errorMessage={previewLobby.errorMessage ?? null}
        defaultName={previewLobby.defaultName ?? embeddedHost?.displayName ?? ''}
        previewMode
        onJoin={() => {}}
        onRetry={() => {}}
        onBackHome={embeddedHost?.onExit}
      />
    );
  }

  return <LiveMeetPage code={code} embeddedHost={embeddedHost} />;
}

export default MeetPage;
