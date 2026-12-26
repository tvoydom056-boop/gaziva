import { useCallback, useEffect, useRef, useState } from 'react';
import { config } from '../config';
import {
  getMicrophoneStream,
  startLevelMeter,
  type LevelMeterHandle,
} from '../lib/audioDevices';
import { getCallPrefs } from '../lib/callPrefs';
import { SpeakingHysteresis } from '../lib/callUtils';
import {
  buildMeetWsUrl,
  DEFAULT_MEET_MEDIA_STATE,
  joinMeetRoom,
  normalizeMeetChatMessage,
  normalizeMeetMediaState,
  normalizeMeetParticipant,
  refreshMeetIceServers,
  revokeMeetRoom,
  type MeetChatMessage,
  type MeetMediaState,
  type MeetParticipantSummary,
} from '../lib/meetApi';
import {
  clearMeetSession,
  loadMeetSession,
  saveMeetSession,
  saveStoredMeetName,
  validateMeetDisplayName,
} from '../lib/meetLinks';
import { getNotificationPrefs } from '../lib/notificationPrefs';
import { isScreenShareSupported, tuneScreenTrack } from '../lib/screenShare';
import { playSoundOnce } from '../lib/soundEngine';
import { useCallPrefs } from './useCallPrefs';
import { useMeetRecording, type MeetRecording } from './useMeetRecording';

export type MeetRoomPhase = 'idle' | 'joining' | 'connected' | 'reconnecting' | 'ended';

export interface MeetPeerView {
  id: string;
  name: string;
  isHost: boolean;
  connectionState: 'connecting' | 'connected' | 'reconnecting';
  recording: boolean;
  micMuted: boolean;
  cameraOn: boolean;
  screenOn: boolean;
  speaking: boolean;
  audioStream: MediaStream | null;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
}

export interface UseMeetRoomOptions {
  code: string;
  hostAccessToken?: string | null;
  onRoomEnded?: (reason: string) => void;
}

export interface MeetJoinOptions {
  displayName: string;
  initialMicMuted?: boolean;
  initialCameraOn?: boolean;
}

export interface UseMeetRoomResult {
  recording: MeetRecording;
  phase: MeetRoomPhase;
  roomTitle: string;
  hostName: string;
  selfId: string | null;
  selfName: string;
  isHost: boolean;
  connectedAt: number | null;
  micMuted: boolean;
  micAvailable: boolean;
  micWarning: string | null;
  cameraOn: boolean;
  screenOn: boolean;
  localSpeaking: boolean;
  localAudioStream: MediaStream | null;
  localCameraStream: MediaStream | null;
  localScreenStream: MediaStream | null;
  peers: MeetPeerView[];
  messages: MeetChatMessage[];
  unreadChatCount: number;
  chatOpen: boolean;
  endReason: string | null;
  error: string | null;
  join: (opts: MeetJoinOptions) => Promise<void>;
  leave: () => void;
  endRoomForAll: () => Promise<void>;
  toggleMic: () => Promise<void>;
  toggleCamera: () => Promise<void>;
  toggleScreenshare: () => Promise<void>;
  setChatOpen: (open: boolean) => void;
  sendChat: (text: string) => void;
}

interface ActiveSession {
  participantId: string;
  sessionToken: string;
  displayName: string;
  isHost: boolean;
  iceServers: RTCIceServer[];
  iceTtl: number;
}

interface RemoteVideoEntry {
  track: MediaStreamTrack;
  stream: MediaStream;
  streamId: string;
}

interface PeerRuntime {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  media: MeetMediaState;
  receivedPeerMedia: boolean;
  connectionState: 'connecting' | 'connected' | 'reconnecting';
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  signalQueue: Promise<void>;
  audioStream: MediaStream | null;
  audioTrackId: string | null;
  videoEntries: Map<string, RemoteVideoEntry>;
  observedStreams: WeakSet<MediaStream>;
  observedTracks: WeakSet<MediaStreamTrack>;
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
  speaking: boolean;
  hysteresis: SpeakingHysteresis;
  levelMeter: LevelMeterHandle | null;
  levelMeterStreamId: string | null;
  disconnectTimer: number | null;
  iceRestartInFlight: boolean;
  audioSender: RTCRtpSender | null;
  cameraSender: RTCRtpSender | null;
  screenSender: RTCRtpSender | null;
  dataChannel: RTCDataChannel | null;
}

const WS_PING_INTERVAL_MS = 20_000;
const WS_RECONNECT_BACKOFF_MS = [500, 1000, 2000, 5000] as const;
const ICE_DISCONNECT_GRACE_MS = 6_000;
const MAX_LOCAL_CHAT_MESSAGES = 200;

function stopMediaStream(stream: MediaStream | null): void {
  if (!stream) return;
  try {
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
  } catch {
    // ignore
  }
}

function serializeDescription(desc: RTCSessionDescriptionInit): RTCSessionDescriptionInit {
  return {
    type: desc.type,
    sdp: desc.sdp,
  };
}

function playMeetServiceSound(soundId: 'call_connect' | 'call_end'): void {
  try {
    const notif = getNotificationPrefs();
    if (!notif.calls.callSounds) return;
    const prefs = getCallPrefs();
    playSoundOnce(soundId, {
      volume: notif.volume,
      deviceId: prefs.speakerDeviceId,
    });
  } catch {
    // ignore audio engine errors in restricted environments
  }
}

function isTrackActive(track: MediaStreamTrack): boolean {
  return track.readyState !== 'ended';
}

function classifyPeerVideoStreams(runtime: PeerRuntime): {
  cameraStream: MediaStream | null;
  screenStream: MediaStream | null;
} {
  const activeEntries: RemoteVideoEntry[] = [];
  for (const [trackId, entry] of runtime.videoEntries.entries()) {
    if (!isTrackActive(entry.track)) {
      runtime.videoEntries.delete(trackId);
      continue;
    }
    activeEntries.push(entry);
  }

  let screenStream: MediaStream | null = null;
  if (runtime.media.screenOn && runtime.media.screenStreamId) {
    const match = activeEntries.find((entry) => entry.streamId === runtime.media.screenStreamId);
    if (match) {
      screenStream = match.stream;
    }
  }

  let cameraStream: MediaStream | null = null;
  if (runtime.media.cameraStreamId) {
    const match = activeEntries.find(
      (entry) =>
        entry.streamId === runtime.media.cameraStreamId &&
        entry.stream !== screenStream,
    );
    if (match && runtime.media.cameraOn) {
      cameraStream = match.stream;
    }
  }

  if (!cameraStream) {
    if (runtime.media.cameraOn) {
      const other = activeEntries.find(
        (entry) =>
          entry.stream !== screenStream &&
          entry.streamId !== runtime.media.screenStreamId,
      );
      if (other) {
        cameraStream = other.stream;
      }
    } else if (!runtime.receivedPeerMedia && !runtime.media.screenOn && !runtime.media.screenStreamId) {
      // Allow video tracks arriving before initial peer-media signal to classify as camera.
      const fallback = activeEntries.find((entry) => entry.stream !== screenStream);
      if (fallback) {
        cameraStream = fallback.stream;
      }
    }
  }

  return { cameraStream, screenStream };
}

function toPeerView(runtime: PeerRuntime): MeetPeerView {
  return {
    id: runtime.id,
    name: runtime.name,
    isHost: runtime.isHost,
    connectionState: runtime.connectionState,
    recording: runtime.media.recording,
    micMuted: runtime.media.micMuted,
    cameraOn: runtime.media.cameraOn,
    screenOn: runtime.media.screenOn,
    speaking: runtime.speaking && !runtime.media.micMuted,
    audioStream: runtime.audioStream,
    cameraStream: runtime.cameraStream,
    screenStream: runtime.screenStream,
  };
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
}

async function getCameraStream(): Promise<MediaStream> {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('Браузер не даёт доступ к камере');
  }
  return navigator.mediaDevices.getUserMedia({
    video: {
      facingMode: 'user',
      width: { ideal: 1280 },
      height: { ideal: 720 },
    },
    audio: false,
  });
}

function isMediaStreamCtorAvailable(): boolean {
  return typeof MediaStream === 'function';
}

function wrapTrackInStream(track: MediaStreamTrack, stream: MediaStream | null): MediaStream | null {
  if (stream) return stream;
  if (isMediaStreamCtorAvailable()) {
    try {
      return new MediaStream([track]);
    } catch {
      return null;
    }
  }
  return null;
}

export function useMeetRoom(options: UseMeetRoomOptions): UseMeetRoomResult {
  const { code, hostAccessToken = null, onRoomEnded } = options;
  const callPrefs = useCallPrefs();

  const [phase, setPhase] = useState<MeetRoomPhase>('idle');
  const [roomTitle, setRoomTitle] = useState('');
  const [hostName, setHostName] = useState('');
  const [selfId, setSelfId] = useState<string | null>(null);
  const [selfName, setSelfName] = useState('');
  const [isHost, setIsHost] = useState(false);
  const [connectedAt, setConnectedAt] = useState<number | null>(null);
  const [micMuted, setMicMuted] = useState(false);
  const [micAvailable, setMicAvailable] = useState(true);
  const [micWarning, setMicWarning] = useState<string | null>(null);
  const [cameraOn, setCameraOn] = useState(false);
  const [screenOn, setScreenOn] = useState(false);
  const [localSpeaking, setLocalSpeaking] = useState(false);
  const [localAudioStream, setLocalAudioStream] = useState<MediaStream | null>(null);
  const [localCameraStream, setLocalCameraStream] = useState<MediaStream | null>(null);
  const [localScreenStream, setLocalScreenStream] = useState<MediaStream | null>(null);
  const [peers, setPeers] = useState<MeetPeerView[]>([]);
  const [messages, setMessages] = useState<MeetChatMessage[]>([]);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [chatOpen, setChatOpenState] = useState(false);
  const [endReason, setEndReason] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const onRoomEndedRef = useRef(onRoomEnded);
  onRoomEndedRef.current = onRoomEnded;

  const hostAccessTokenRef = useRef(hostAccessToken);
  hostAccessTokenRef.current = hostAccessToken;

  const codeRef = useRef(code);
  codeRef.current = code;

  const phaseRef = useRef<MeetRoomPhase>('idle');
  const sessionRef = useRef<ActiveSession | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const peersRef = useRef<Map<string, PeerRuntime>>(new Map());
  const localAudioStreamRef = useRef<MediaStream | null>(null);
  const localCameraStreamRef = useRef<MediaStream | null>(null);
  const localScreenStreamRef = useRef<MediaStream | null>(null);
  const localMediaStateRef = useRef<MeetMediaState>({ ...DEFAULT_MEET_MEDIA_STATE });
  const localLevelMeterRef = useRef<LevelMeterHandle | null>(null);
  const localHysteresisRef = useRef<SpeakingHysteresis>(new SpeakingHysteresis());
  const chatOpenRef = useRef(false);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const explicitLeaveRef = useRef(false);
  const unmountedRef = useRef(false);
  const pingTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptRef = useRef(0);
  const wakeLockRef = useRef<WakeLockSentinel | null>(null);
  const connectedSoundPlayedRef = useRef(false);
  const joinAttemptIdRef = useRef(0);
  const prevAudioPrefsRef = useRef({
    micDeviceId: callPrefs.micDeviceId,
    noiseSuppression: callPrefs.noiseSuppression,
  });

  const setPhaseSync = useCallback((next: MeetRoomPhase) => {
    phaseRef.current = next;
    if (!unmountedRef.current) {
      setPhase(next);
    }
  }, []);

  const syncPeersState = useCallback(() => {
    if (unmountedRef.current) return;
    const list: MeetPeerView[] = [];
    for (const runtime of peersRef.current.values()) {
      list.push(toPeerView(runtime));
    }
    setPeers(list);
  }, []);

  const stopPingTimer = useCallback(() => {
    if (pingTimerRef.current !== null) {
      window.clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
  }, []);

  const stopReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const sentinel = wakeLockRef.current;
    wakeLockRef.current = null;
    if (sentinel) {
      void sentinel.release().catch(() => {});
    }
  }, []);

  const acquireWakeLock = useCallback(() => {
    if (typeof navigator === 'undefined') return;
    const wakeLock = (navigator as Navigator & {
      wakeLock?: { request: (type: 'screen') => Promise<WakeLockSentinel> };
    }).wakeLock;
    if (!wakeLock || typeof wakeLock.request !== 'function') return;
    if (wakeLockRef.current) return;
    void wakeLock
      .request('screen')
      .then((sentinel) => {
        if (unmountedRef.current || explicitLeaveRef.current || phaseRef.current === 'ended') {
          void sentinel.release().catch(() => {});
          return;
        }
        wakeLockRef.current = sentinel;
        sentinel.addEventListener?.('release', () => {
          if (wakeLockRef.current === sentinel) {
            wakeLockRef.current = null;
          }
        });
      })
      .catch(() => {});
  }, []);

  const sendWsJson = useCallback((payload: Record<string, unknown>): boolean => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }, []);

  const sendMediaState = useCallback(() => {
    sendWsJson({
      type: 'media-state',
      ...localMediaStateRef.current,
    });
  }, [sendWsJson]);

  const announceRecording = useCallback((active: boolean) => {
    if (localMediaStateRef.current.recording === active) return;
    localMediaStateRef.current = { ...localMediaStateRef.current, recording: active };
    sendMediaState();
  }, [sendMediaState]);
  const recording = useMeetRecording(phase, localAudioStream, micMuted, peers, announceRecording);

  const sendSignal = useCallback(
    (to: string, payload: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit | null }) => {
      sendWsJson({
        type: 'signal',
        to,
        ...payload,
      });
    },
    [sendWsJson],
  );

  const stopLocalLevelMeter = useCallback(() => {
    localLevelMeterRef.current?.stop();
    localLevelMeterRef.current = null;
    localHysteresisRef.current.reset();
    if (!unmountedRef.current) {
      setLocalSpeaking(false);
    }
  }, []);

  const startLocalLevelMeter = useCallback((stream: MediaStream) => {
    localLevelMeterRef.current?.stop();
    localHysteresisRef.current.reset();
    localLevelMeterRef.current = startLevelMeter(stream, (level) => {
      if (unmountedRef.current) return;
      const muted = localMediaStateRef.current.micMuted;
      const speaking = muted
        ? (localHysteresisRef.current.reset(), false)
        : localHysteresisRef.current.update(level, Date.now());
      setLocalSpeaking((prev) => (prev === speaking ? prev : speaking));
    });
  }, []);

  const disposePeerRuntime = useCallback((runtime: PeerRuntime) => {
    if (runtime.disconnectTimer !== null) {
      window.clearTimeout(runtime.disconnectTimer);
      runtime.disconnectTimer = null;
    }
    runtime.levelMeter?.stop();
    runtime.levelMeter = null;
    runtime.hysteresis.reset();
    try {
      runtime.dataChannel?.close();
    } catch {
      // ignore
    }
    runtime.dataChannel = null;
    try {
      runtime.pc.onnegotiationneeded = null;
      runtime.pc.onicecandidate = null;
      runtime.pc.ontrack = null;
      runtime.pc.oniceconnectionstatechange = null;
      runtime.pc.onconnectionstatechange = null;
      runtime.pc.close();
    } catch {
      // ignore
    }
  }, []);

  const removePeer = useCallback(
    (peerId: string) => {
      const runtime = peersRef.current.get(peerId);
      if (!runtime) return;
      peersRef.current.delete(peerId);
      disposePeerRuntime(runtime);
      syncPeersState();
    },
    [disposePeerRuntime, syncPeersState],
  );

  const cleanupAllPeersAndMedia = useCallback(() => {
    stopPingTimer();
    stopReconnectTimer();
    releaseWakeLock();

    const ws = wsRef.current;
    wsRef.current = null;
    if (ws) {
      try {
        ws.onopen = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.close();
      } catch {
        // ignore
      }
    }

    for (const runtime of peersRef.current.values()) {
      disposePeerRuntime(runtime);
    }
    peersRef.current.clear();

    stopLocalLevelMeter();
    stopMediaStream(localAudioStreamRef.current);
    localAudioStreamRef.current = null;
    stopMediaStream(localCameraStreamRef.current);
    localCameraStreamRef.current = null;
    stopMediaStream(localScreenStreamRef.current);
    localScreenStreamRef.current = null;

    localMediaStateRef.current = { ...DEFAULT_MEET_MEDIA_STATE };

    if (!unmountedRef.current) {
      setLocalAudioStream(null);
      setLocalCameraStream(null);
      setLocalScreenStream(null);
      setCameraOn(false);
      setScreenOn(false);
      setPeers([]);
    }
  }, [disposePeerRuntime, releaseWakeLock, stopLocalLevelMeter, stopPingTimer, stopReconnectTimer]);

  const stopScreenShareInternal = useCallback(() => {
    const stream = localScreenStreamRef.current;
    if (!stream && !localMediaStateRef.current.screenOn) return;

    localScreenStreamRef.current = null;
    stopMediaStream(stream);

    for (const runtime of peersRef.current.values()) {
      if (runtime.screenSender) {
        try {
          runtime.pc.removeTrack(runtime.screenSender);
        } catch {
          // ignore
        }
        runtime.screenSender = null;
      }
    }

    localMediaStateRef.current = {
      ...localMediaStateRef.current,
      screenOn: false,
      screenStreamId: null,
    };
    if (!unmountedRef.current) {
      setLocalScreenStream(null);
      setScreenOn(false);
    }
    sendMediaState();
  }, [sendMediaState]);

  const stopCameraInternal = useCallback(() => {
    const stream = localCameraStreamRef.current;
    if (!stream && !localMediaStateRef.current.cameraOn) return;

    localCameraStreamRef.current = null;
    stopMediaStream(stream);

    for (const runtime of peersRef.current.values()) {
      if (runtime.cameraSender) {
        try {
          runtime.pc.removeTrack(runtime.cameraSender);
        } catch {
          // ignore
        }
        runtime.cameraSender = null;
      }
    }

    localMediaStateRef.current = {
      ...localMediaStateRef.current,
      cameraOn: false,
      cameraStreamId: null,
    };
    if (!unmountedRef.current) {
      setLocalCameraStream(null);
      setCameraOn(false);
    }
    sendMediaState();
  }, [sendMediaState]);

  const attachLocalTracksToPeer = useCallback((runtime: PeerRuntime) => {
    const pc = runtime.pc;
    const audioStream = localAudioStreamRef.current;
    const audioTrack = audioStream?.getAudioTracks?.()[0];
    if (audioStream && audioTrack) {
      try {
        runtime.audioSender = pc.addTrack(audioTrack, audioStream);
      } catch {
        // ignore duplicate sender errors
      }
    }

    const cameraStream = localCameraStreamRef.current;
    const cameraTrack = cameraStream?.getVideoTracks?.()[0];
    if (cameraStream && cameraTrack) {
      try {
        runtime.cameraSender = pc.addTrack(cameraTrack, cameraStream);
      } catch {
        // ignore
      }
    }

    const screenStream = localScreenStreamRef.current;
    const screenTrack = screenStream?.getVideoTracks?.()[0];
    if (screenStream && screenTrack) {
      try {
        runtime.screenSender = pc.addTrack(screenTrack, screenStream);
      } catch {
        // ignore
      }
    }
  }, []);

  const refreshPeerVideoClassification = useCallback(
    (runtime: PeerRuntime) => {
      const { cameraStream, screenStream } = classifyPeerVideoStreams(runtime);
      runtime.cameraStream = cameraStream;
      runtime.screenStream = screenStream;
      syncPeersState();
    },
    [syncPeersState],
  );

  const updatePeerAudioMeter = useCallback(
    (runtime: PeerRuntime, stream: MediaStream) => {
      const key = `${stream.id}:${runtime.audioTrackId ?? ''}`;
      if (runtime.levelMeter && runtime.levelMeterStreamId === key) return;
      runtime.levelMeter?.stop();
      runtime.hysteresis.reset();
      runtime.levelMeterStreamId = key;
      runtime.levelMeter = startLevelMeter(stream, (level) => {
        if (unmountedRef.current) return;
        const current = peersRef.current.get(runtime.id);
        if (!current) return;
        const speaking = current.media.micMuted
          ? (current.hysteresis.reset(), false)
          : current.hysteresis.update(level, Date.now());
        if (current.speaking !== speaking) {
          current.speaking = speaking;
          syncPeersState();
        }
      });
    },
    [syncPeersState],
  );

  const restartPeerIce = useCallback(async (runtime: PeerRuntime) => {
    if (runtime.iceRestartInFlight) return;
    const session = sessionRef.current;
    if (!session || unmountedRef.current || explicitLeaveRef.current) return;
    runtime.iceRestartInFlight = true;
    try {
      try {
        const refreshed = await refreshMeetIceServers(codeRef.current, session.sessionToken);
        if (unmountedRef.current || explicitLeaveRef.current) return;
        session.iceServers = refreshed.iceServers;
        session.iceTtl = refreshed.iceTtl;
        if (typeof runtime.pc.setConfiguration === 'function') {
          try {
            runtime.pc.setConfiguration({ iceServers: refreshed.iceServers });
          } catch {
            // ignore unsupported runtime config updates
          }
        }
      } catch {
        // Proceed with ICE restart using existing configuration
      }

      if (peersRef.current.get(runtime.id) !== runtime) return;
      if (typeof runtime.pc.restartIce === 'function') {
        try {
          runtime.pc.restartIce();
        } catch {
          // ignore
        }
      }
    } finally {
      runtime.iceRestartInFlight = false;
    }
  }, []);

  const flushPendingCandidates = useCallback(async (runtime: PeerRuntime) => {
    const pc = runtime.pc;
    if (!pc.remoteDescription) return;
    while (runtime.pendingCandidates.length > 0) {
      const candidate = runtime.pendingCandidates.shift();
      if (!candidate) continue;
      try {
        await pc.addIceCandidate(candidate);
      } catch (err) {
        if (!runtime.ignoreOffer) {
          void err;
        }
      }
    }
  }, []);

  const ensurePeerRuntime = useCallback(
    (peer: MeetParticipantSummary): PeerRuntime | null => {
      const session = sessionRef.current;
      if (!session || !peer.id || peer.id === session.participantId) return null;

      const existing = peersRef.current.get(peer.id);
      if (existing) {
        existing.name = peer.name;
        existing.isHost = peer.isHost;
        existing.joinedAt = peer.joinedAt;
        existing.media = peer.media;
        existing.receivedPeerMedia = true;
        refreshPeerVideoClassification(existing);
        return existing;
      }

      const polite = session.participantId < peer.id;
      const pc = new RTCPeerConnection({ iceServers: session.iceServers });

      const runtime: PeerRuntime = {
        id: peer.id,
        name: peer.name,
        isHost: peer.isHost,
        joinedAt: peer.joinedAt,
        media: peer.media,
        receivedPeerMedia: true,
        connectionState: 'connecting',
        pc,
        polite,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        pendingCandidates: [],
        signalQueue: Promise.resolve(),
        audioStream: null,
        audioTrackId: null,
        videoEntries: new Map(),
        observedStreams: new WeakSet(),
        observedTracks: new WeakSet(),
        cameraStream: null,
        screenStream: null,
        speaking: false,
        hysteresis: new SpeakingHysteresis(),
        levelMeter: null,
        levelMeterStreamId: null,
        disconnectTimer: null,
        iceRestartInFlight: false,
        audioSender: null,
        cameraSender: null,
        screenSender: null,
        dataChannel: null,
      };

      peersRef.current.set(peer.id, runtime);

      pc.onnegotiationneeded = async () => {
        if (peersRef.current.get(runtime.id) !== runtime) return;
        try {
          runtime.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription) {
            sendSignal(runtime.id, { description: serializeDescription(pc.localDescription) });
          }
        } catch {
          // transient negotiation error; ICE restart or next change will retry
        } finally {
          runtime.makingOffer = false;
        }
      };

      pc.onicecandidate = (ev: RTCPeerConnectionIceEvent) => {
        if (peersRef.current.get(runtime.id) !== runtime) return;
        if (!ev.candidate) return;
        const cand =
          typeof ev.candidate.toJSON === 'function' ? ev.candidate.toJSON() : ev.candidate;
        sendSignal(runtime.id, { candidate: cand });
      };

      pc.oniceconnectionstatechange = () => {
        if (peersRef.current.get(runtime.id) !== runtime) return;
        const state = pc.iceConnectionState;
        if (state === 'connected' || state === 'completed') {
          if (runtime.disconnectTimer !== null) {
            window.clearTimeout(runtime.disconnectTimer);
            runtime.disconnectTimer = null;
          }
          runtime.connectionState = 'connected';
          syncPeersState();
        } else if (state === 'disconnected') {
          runtime.connectionState = 'reconnecting';
          syncPeersState();
          if (runtime.disconnectTimer === null) {
            runtime.disconnectTimer = window.setTimeout(() => {
              runtime.disconnectTimer = null;
              if (
                peersRef.current.get(runtime.id) === runtime &&
                (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')
              ) {
                void restartPeerIce(runtime);
              }
            }, ICE_DISCONNECT_GRACE_MS);
          }
        } else if (state === 'failed') {
          if (runtime.disconnectTimer !== null) {
            window.clearTimeout(runtime.disconnectTimer);
            runtime.disconnectTimer = null;
          }
          runtime.connectionState = 'reconnecting';
          syncPeersState();
          void restartPeerIce(runtime);
        } else if (state === 'closed') {
          if (runtime.disconnectTimer !== null) {
            window.clearTimeout(runtime.disconnectTimer);
            runtime.disconnectTimer = null;
          }
        }
      };

      pc.ontrack = (ev: RTCTrackEvent) => {
        if (peersRef.current.get(runtime.id) !== runtime) return;
        const track = ev.track;
        const rawStream = ev.streams?.[0] ?? null;
        const stream = wrapTrackInStream(track, rawStream);
        if (!stream) return;

        if (track.kind === 'audio') {
          runtime.audioStream = stream;
          runtime.audioTrackId = track.id;
          updatePeerAudioMeter(runtime, stream);
          if (!runtime.observedTracks.has(track) && typeof track.addEventListener === 'function') {
            runtime.observedTracks.add(track);
            track.addEventListener('ended', () => {
              if (peersRef.current.get(runtime.id) !== runtime) return;
              if (runtime.audioTrackId === track.id) {
                runtime.audioStream = null;
                runtime.audioTrackId = null;
                runtime.levelMeter?.stop();
                runtime.levelMeter = null;
                runtime.levelMeterStreamId = null;
                runtime.speaking = false;
                syncPeersState();
              }
            });
          }
          syncPeersState();
          return;
        }

        if (track.kind === 'video') {
          const entry: RemoteVideoEntry = {
            track,
            stream,
            streamId: rawStream?.id ?? stream.id,
          };
          runtime.videoEntries.set(track.id, entry);

          if (!runtime.observedTracks.has(track) && typeof track.addEventListener === 'function') {
            runtime.observedTracks.add(track);
            track.addEventListener('ended', () => {
              if (peersRef.current.get(runtime.id) !== runtime) return;
              runtime.videoEntries.delete(track.id);
              refreshPeerVideoClassification(runtime);
            });
          }

          if (!runtime.observedStreams.has(stream) && typeof stream.addEventListener === 'function') {
            runtime.observedStreams.add(stream);
            stream.addEventListener('removetrack', (removeEvent: Event) => {
              if (peersRef.current.get(runtime.id) !== runtime) return;
              const removedTrack = (removeEvent as MediaStreamTrackEvent).track;
              if (removedTrack && removedTrack.kind === 'video') {
                runtime.videoEntries.delete(removedTrack.id);
                refreshPeerVideoClassification(runtime);
              } else if (removedTrack && removedTrack.kind === 'audio' && runtime.audioTrackId === removedTrack.id) {
                runtime.audioStream = null;
                runtime.audioTrackId = null;
                runtime.levelMeter?.stop();
                runtime.levelMeter = null;
                runtime.levelMeterStreamId = null;
                runtime.speaking = false;
                syncPeersState();
              }
            });
          }

          refreshPeerVideoClassification(runtime);
        }
      };

      // Attach any already-active local tracks before creating the keepalive data channel.
      attachLocalTracksToPeer(runtime);

      // Impolite peer always creates a keepalive data channel so negotiation starts
      // even when neither side currently has media tracks.
      if (!polite && typeof pc.createDataChannel === 'function') {
        try {
          runtime.dataChannel = pc.createDataChannel('gaziva-keepalive');
        } catch {
          // ignore
        }
      }

      syncPeersState();
      return runtime;
    },
    [
      attachLocalTracksToPeer,
      refreshPeerVideoClassification,
      restartPeerIce,
      sendSignal,
      syncPeersState,
      updatePeerAudioMeter,
    ],
  );

  const handleIncomingSignal = useCallback(
    (fromPeerId: string, msg: Record<string, unknown>) => {
      const runtime = peersRef.current.get(fromPeerId);
      if (!runtime) return;

      runtime.signalQueue = runtime.signalQueue
        .then(async () => {
          if (peersRef.current.get(fromPeerId) !== runtime) return;
          const pc = runtime.pc;
          const description = msg.description as RTCSessionDescriptionInit | undefined;
          const hasCandidate = 'candidate' in msg;

          if (description && typeof description.type === 'string') {
            const readyForOffer =
              !runtime.makingOffer &&
              (pc.signalingState === 'stable' || runtime.isSettingRemoteAnswerPending);
            const offerCollision = description.type === 'offer' && !readyForOffer;

            runtime.ignoreOffer = !runtime.polite && offerCollision;
            if (runtime.ignoreOffer) {
              return;
            }

            runtime.isSettingRemoteAnswerPending = description.type === 'answer';
            try {
              await pc.setRemoteDescription(description);
            } finally {
              runtime.isSettingRemoteAnswerPending = false;
            }

            await flushPendingCandidates(runtime);

            if (description.type === 'offer') {
              await pc.setLocalDescription();
              if (pc.localDescription) {
                sendSignal(runtime.id, { description: serializeDescription(pc.localDescription) });
              }
            }
          } else if (hasCandidate) {
            const candidate = msg.candidate as RTCIceCandidateInit | null | undefined;
            if (!candidate) return;
            if (!pc.remoteDescription) {
              runtime.pendingCandidates.push(candidate);
              return;
            }
            try {
              await pc.addIceCandidate(candidate);
            } catch (err) {
              if (!runtime.ignoreOffer) {
                void err;
              }
            }
          }
        })
        .catch(() => {
          // keep queue alive for subsequent signals
        });
    },
    [flushPendingCandidates, sendSignal],
  );

  const appendChatMessages = useCallback((incoming: MeetChatMessage[], countUnread: boolean) => {
    const fresh: MeetChatMessage[] = [];
    const currentSelfId = sessionRef.current?.participantId ?? null;
    let addedUnread = 0;

    for (const msg of incoming) {
      if (seenMessageIdsRef.current.has(msg.id)) continue;
      seenMessageIdsRef.current.add(msg.id);
      fresh.push(msg);
      if (countUnread && msg.senderId !== currentSelfId && !chatOpenRef.current) {
        addedUnread += 1;
      }
    }

    if (fresh.length === 0) return;
    if (!unmountedRef.current) {
      setMessages((prev) => {
        const next = [...prev, ...fresh];
        return next.length > MAX_LOCAL_CHAT_MESSAGES
          ? next.slice(next.length - MAX_LOCAL_CHAT_MESSAGES)
          : next;
      });
      if (addedUnread > 0) {
        setUnreadChatCount((prev) => prev + addedUnread);
      }
    }
  }, []);

  const handleRoomEnded = useCallback(
    (reason: string, shouldPlaySound: boolean) => {
      explicitLeaveRef.current = true;
      clearMeetSession(codeRef.current);
      cleanupAllPeersAndMedia();
      sessionRef.current = null;
      if (!unmountedRef.current) {
        setEndReason(reason);
        setPhaseSync('ended');
      }
      if (shouldPlaySound) {
        playMeetServiceSound('call_end');
      }
      onRoomEndedRef.current?.(reason);
    },
    [cleanupAllPeersAndMedia, setPhaseSync],
  );

  const connectWebSocketRef = useRef<() => void>(() => {});

  const scheduleReconnect = useCallback(() => {
    if (unmountedRef.current || explicitLeaveRef.current || !sessionRef.current) return;
    stopReconnectTimer();
    const attempt = reconnectAttemptRef.current;
    const delay =
      WS_RECONNECT_BACKOFF_MS[Math.min(attempt, WS_RECONNECT_BACKOFF_MS.length - 1)] ?? 5000;
    reconnectAttemptRef.current = attempt + 1;
    setPhaseSync('reconnecting');
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      connectWebSocketRef.current();
    }, delay);
  }, [setPhaseSync, stopReconnectTimer]);

  const handleWsMessage = useCallback(
    (rawData: string) => {
      let msg: Record<string, unknown>;
      try {
        msg = asRecord(JSON.parse(rawData));
      } catch {
        return;
      }

      const type = msg.type;
      if (type === 'welcome') {
        reconnectAttemptRef.current = 0;
        const room = asRecord(msg.room);
        const selfObj = asRecord(msg.self);
        const roomTitleVal = typeof room.title === 'string' ? room.title : '';
        const hostNameVal =
          typeof room.host_name === 'string'
            ? room.host_name
            : typeof room.hostName === 'string'
              ? room.hostName
              : '';
        if (!unmountedRef.current) {
          if (roomTitleVal) setRoomTitle(roomTitleVal);
          if (hostNameVal) setHostName(hostNameVal);
          if (typeof selfObj.id === 'string' && selfObj.id) setSelfId(selfObj.id);
          if (typeof selfObj.name === 'string' && selfObj.name) setSelfName(selfObj.name);
          if (typeof selfObj.is_host === 'boolean') setIsHost(selfObj.is_host);
          else if (typeof selfObj.isHost === 'boolean') setIsHost(selfObj.isHost);
          setConnectedAt((prev) => prev ?? Date.now());
          setError(null);
        }

        const rawPeers = Array.isArray(msg.peers) ? msg.peers : [];
        const presentIds = new Set<string>();
        for (const item of rawPeers) {
          const summary = normalizeMeetParticipant(item);
          if (!summary.id || summary.id === sessionRef.current?.participantId) continue;
          presentIds.add(summary.id);
          ensurePeerRuntime(summary);
        }
        // Remove stale peers that departed while WS was reconnecting
        for (const peerId of [...peersRef.current.keys()]) {
          if (!presentIds.has(peerId)) {
            removePeer(peerId);
          }
        }

        const rawHistory = Array.isArray(msg.chat_history)
          ? msg.chat_history
          : Array.isArray(msg.chatHistory)
            ? msg.chatHistory
            : [];
        const parsedHistory = rawHistory
          .map(normalizeMeetChatMessage)
          .filter((m): m is MeetChatMessage => m !== null);
        appendChatMessages(parsedHistory, false);

        setPhaseSync('connected');
        acquireWakeLock();
        sendMediaState();
        if (!connectedSoundPlayedRef.current) {
          connectedSoundPlayedRef.current = true;
          playMeetServiceSound('call_connect');
        }
        return;
      }

      if (type === 'peer-joined') {
        const peer = normalizeMeetParticipant(msg.peer);
        if (peer.id && peer.id !== sessionRef.current?.participantId) {
          ensurePeerRuntime(peer);
        }
        return;
      }

      if (type === 'peer-left') {
        const peerId = typeof msg.peerId === 'string' ? msg.peerId : typeof msg.peer_id === 'string' ? msg.peer_id : '';
        if (peerId) removePeer(peerId);
        return;
      }

      if (type === 'peer-media') {
        const peerId = typeof msg.peerId === 'string' ? msg.peerId : typeof msg.peer_id === 'string' ? msg.peer_id : '';
        const runtime = peersRef.current.get(peerId);
        if (!runtime) return;
        runtime.media = normalizeMeetMediaState(msg.media);
        runtime.receivedPeerMedia = true;
        if (runtime.media.micMuted) {
          runtime.hysteresis.reset();
          runtime.speaking = false;
        }
        refreshPeerVideoClassification(runtime);
        return;
      }

      if (type === 'peer-updated') {
        const peer = normalizeMeetParticipant(msg.peer);
        const runtime = peersRef.current.get(peer.id);
        if (runtime) {
          runtime.name = peer.name;
          runtime.isHost = peer.isHost;
          runtime.media = peer.media;
          syncPeersState();
        }
        return;
      }

      if (type === 'signal') {
        const fromId = typeof msg.from === 'string' ? msg.from : '';
        if (fromId) handleIncomingSignal(fromId, msg);
        return;
      }

      if (type === 'chat') {
        const normalized = normalizeMeetChatMessage(msg.message);
        if (normalized) {
          appendChatMessages([normalized], true);
        }
        return;
      }

      if (type === 'room-closed') {
        const reason =
          typeof msg.reason === 'string' && msg.reason
            ? msg.reason
            : 'Встреча завершена организатором';
        handleRoomEnded(reason, true);
        return;
      }
    },
    [
      acquireWakeLock,
      appendChatMessages,
      ensurePeerRuntime,
      handleIncomingSignal,
      handleRoomEnded,
      refreshPeerVideoClassification,
      removePeer,
      sendMediaState,
      setPhaseSync,
      syncPeersState,
    ],
  );

  const connectWebSocket = useCallback(() => {
    const session = sessionRef.current;
    if (!session || unmountedRef.current || explicitLeaveRef.current) return;

    stopPingTimer();
    const prev = wsRef.current;
    if (prev) {
      wsRef.current = null;
      try {
        prev.onopen = null;
        prev.onmessage = null;
        prev.onerror = null;
        prev.onclose = null;
        prev.close();
      } catch {
        // ignore
      }
    }

    const url = buildMeetWsUrl(config.baseUrl, codeRef.current, session.sessionToken);
    const ws = new WebSocket(url);
    wsRef.current = ws;

    ws.onopen = () => {
      if (wsRef.current !== ws || unmountedRef.current || explicitLeaveRef.current) return;
      stopPingTimer();
      pingTimerRef.current = window.setInterval(() => {
        sendWsJson({ type: 'ping' });
      }, WS_PING_INTERVAL_MS);
    };

    ws.onmessage = (event: MessageEvent) => {
      if (wsRef.current !== ws || unmountedRef.current) return;
      if (typeof event.data === 'string') {
        handleWsMessage(event.data);
      }
    };

    ws.onerror = () => {
      // onclose handles reconnect
    };

    ws.onclose = (event: CloseEvent) => {
      if (wsRef.current !== ws) return;
      wsRef.current = null;
      stopPingTimer();

      if (unmountedRef.current || explicitLeaveRef.current) return;

      if (event.code === 4410) {
        handleRoomEnded('Встреча завершена организатором', true);
        return;
      }
      if (event.code === 4401 || event.code === 4403) {
        handleRoomEnded('Сессия встречи истекла', false);
        return;
      }
      if (event.code === 4409) {
        explicitLeaveRef.current = true;
        cleanupAllPeersAndMedia();
        sessionRef.current = null;
        if (!unmountedRef.current) {
          setEndReason('Вы подключились к встрече в другой вкладке');
          setPhaseSync('ended');
        }
        return;
      }

      // Unexpected disconnect: keep RTCPeerConnections alive and reconnect WS.
      scheduleReconnect();
    };
  }, [
    cleanupAllPeersAndMedia,
    handleRoomEnded,
    handleWsMessage,
    scheduleReconnect,
    sendWsJson,
    setPhaseSync,
    stopPingTimer,
  ]);

  connectWebSocketRef.current = connectWebSocket;

  const join = useCallback(
    async (opts: MeetJoinOptions) => {
      const validation = validateMeetDisplayName(opts.displayName);
      if (!validation.valid) {
        setError(validation.error ?? 'Введите имя');
        return;
      }

      const attemptId = joinAttemptIdRef.current + 1;
      joinAttemptIdRef.current = attemptId;
      explicitLeaveRef.current = false;
      connectedSoundPlayedRef.current = false;
      reconnectAttemptRef.current = 0;
      seenMessageIdsRef.current.clear();

      setError(null);
      setEndReason(null);
      setMessages([]);
      setUnreadChatCount(0);
      setMicWarning(null);
      setPhaseSync('joining');

      saveStoredMeetName(validation.cleaned);
      const prefs = getCallPrefs();
      prevAudioPrefsRef.current = {
        micDeviceId: prefs.micDeviceId,
        noiseSuppression: prefs.noiseSuppression,
      };

      // Capture microphone first; fall back to listen-only if unavailable or denied.
      let audioStream: MediaStream | null = null;
      let initialAudioAvailable = false;
      let initialMuted = Boolean(opts.initialMicMuted);
      try {
        audioStream = await getMicrophoneStream(prefs.micDeviceId, prefs.noiseSuppression);
        if (unmountedRef.current || joinAttemptIdRef.current !== attemptId) {
          stopMediaStream(audioStream);
          return;
        }
        initialAudioAvailable = true;
        const audioTrack = audioStream.getAudioTracks?.()[0];
        if (audioTrack) {
          audioTrack.enabled = !initialMuted;
        }
      } catch (err) {
        if (unmountedRef.current || joinAttemptIdRef.current !== attemptId) return;
        initialAudioAvailable = false;
        initialMuted = true;
        setMicWarning(err instanceof Error ? err.message : 'Микрофон недоступен');
      }

      // Optionally capture camera if requested in lobby.
      let camStream: MediaStream | null = null;
      if (opts.initialCameraOn) {
        try {
          camStream = await getCameraStream();
          if (unmountedRef.current || joinAttemptIdRef.current !== attemptId) {
            stopMediaStream(audioStream);
            stopMediaStream(camStream);
            return;
          }
        } catch {
          camStream = null;
        }
      }

      const stored = loadMeetSession(codeRef.current);
      let joinRes;
      try {
        joinRes = await joinMeetRoom(codeRef.current, validation.cleaned, {
          reconnectToken: stored?.sessionToken,
          hostAccessToken: hostAccessTokenRef.current,
        });
      } catch (err) {
        stopMediaStream(audioStream);
        stopMediaStream(camStream);
        if (unmountedRef.current || joinAttemptIdRef.current !== attemptId) return;
        setError(err instanceof Error ? err.message : 'Не удалось подключиться к встрече');
        setPhaseSync('idle');
        return;
      }

      if (unmountedRef.current || joinAttemptIdRef.current !== attemptId) {
        stopMediaStream(audioStream);
        stopMediaStream(camStream);
        return;
      }

      const session: ActiveSession = {
        participantId: joinRes.participantId,
        sessionToken: joinRes.sessionToken,
        displayName: joinRes.displayName || validation.cleaned,
        isHost: joinRes.isHost,
        iceServers: joinRes.iceServers,
        iceTtl: joinRes.iceTtl,
      };
      sessionRef.current = session;
      saveMeetSession({
        code: codeRef.current,
        participantId: session.participantId,
        sessionToken: session.sessionToken,
        displayName: session.displayName,
      });

      localAudioStreamRef.current = audioStream;
      localCameraStreamRef.current = camStream;
      localMediaStateRef.current = {
        recording: false,
        micMuted: initialMuted,
        cameraOn: Boolean(camStream),
        screenOn: false,
        cameraStreamId: camStream?.id ?? null,
        screenStreamId: null,
      };

      if (camStream) {
        const camTrack = camStream.getVideoTracks?.()[0];
        if (camTrack && typeof camTrack.addEventListener === 'function') {
          camTrack.addEventListener('ended', () => {
            if (localCameraStreamRef.current === camStream) {
              stopCameraInternal();
            }
          });
        }
      }

      if (audioStream) {
        startLocalLevelMeter(audioStream);
      }

      setRoomTitle(joinRes.title);
      setHostName(joinRes.hostName);
      setSelfId(session.participantId);
      setSelfName(session.displayName);
      setIsHost(session.isHost);
      setMicAvailable(initialAudioAvailable);
      setMicMuted(initialMuted);
      setLocalAudioStream(audioStream);
      setLocalCameraStream(camStream);
      setCameraOn(Boolean(camStream));
      setScreenOn(false);

      connectWebSocket();
    },
    [connectWebSocket, setPhaseSync, startLocalLevelMeter, stopCameraInternal],
  );

  const leave = useCallback(() => {
    explicitLeaveRef.current = true;
    joinAttemptIdRef.current += 1;
    sendWsJson({ type: 'leave' });
    clearMeetSession(codeRef.current);
    const wasActive = phaseRef.current === 'connected' || phaseRef.current === 'reconnecting';
    cleanupAllPeersAndMedia();
    sessionRef.current = null;
    if (!unmountedRef.current) {
      setEndReason('Вы вышли из встречи');
      setPhaseSync('ended');
    }
    if (wasActive) {
      playMeetServiceSound('call_end');
    }
  }, [cleanupAllPeersAndMedia, sendWsJson, setPhaseSync]);

  const endRoomForAll = useCallback(async () => {
    const token = hostAccessTokenRef.current;
    if (token) {
      try {
        await revokeMeetRoom(token, codeRef.current);
      } catch (err) {
        if (!unmountedRef.current) {
          setError(err instanceof Error ? err.message : 'Не удалось завершить встречу');
        }
        return;
      }
    }
    explicitLeaveRef.current = true;
    joinAttemptIdRef.current += 1;
    sendWsJson({ type: 'leave' });
    clearMeetSession(codeRef.current);
    cleanupAllPeersAndMedia();
    sessionRef.current = null;
    const reason = 'Встреча завершена для всех';
    if (!unmountedRef.current) {
      setEndReason(reason);
      setPhaseSync('ended');
    }
    playMeetServiceSound('call_end');
    onRoomEndedRef.current?.(reason);
  }, [cleanupAllPeersAndMedia, sendWsJson, setPhaseSync]);

  const toggleMic = useCallback(async () => {
    const currentStream = localAudioStreamRef.current;
    const currentTrack = currentStream?.getAudioTracks?.()[0];

    if (!currentStream || !currentTrack || currentTrack.readyState === 'ended') {
      // Retry microphone capture from listen-only mode.
      const prefs = getCallPrefs();
      try {
        const nextStream = await getMicrophoneStream(prefs.micDeviceId, prefs.noiseSuppression);
        if (unmountedRef.current || explicitLeaveRef.current) {
          stopMediaStream(nextStream);
          return;
        }
        const newTrack = nextStream.getAudioTracks?.()[0];
        if (!newTrack) {
          stopMediaStream(nextStream);
          throw new Error('Микрофон не найден');
        }
        newTrack.enabled = true;
        stopMediaStream(localAudioStreamRef.current);
        localAudioStreamRef.current = nextStream;
        startLocalLevelMeter(nextStream);

        for (const runtime of peersRef.current.values()) {
          if (runtime.audioSender && typeof runtime.audioSender.replaceTrack === 'function') {
            try {
              await runtime.audioSender.replaceTrack(newTrack);
            } catch {
              // ignore
            }
          } else {
            try {
              runtime.audioSender = runtime.pc.addTrack(newTrack, nextStream);
            } catch {
              // ignore
            }
          }
        }

        localMediaStateRef.current = { ...localMediaStateRef.current, micMuted: false };
        setLocalAudioStream(nextStream);
        setMicAvailable(true);
        setMicMuted(false);
        setMicWarning(null);
        sendMediaState();
      } catch (err) {
        if (!unmountedRef.current) {
          setMicAvailable(false);
          setMicMuted(true);
          setMicWarning(err instanceof Error ? err.message : 'Микрофон недоступен');
        }
      }
      return;
    }

    const nextMuted = !localMediaStateRef.current.micMuted;
    currentTrack.enabled = !nextMuted;
    localMediaStateRef.current = { ...localMediaStateRef.current, micMuted: nextMuted };
    if (nextMuted) {
      localHysteresisRef.current.reset();
      setLocalSpeaking(false);
    }
    setMicMuted(nextMuted);
    sendMediaState();
  }, [sendMediaState, startLocalLevelMeter]);

  const toggleCamera = useCallback(async () => {
    if (localMediaStateRef.current.cameraOn || localCameraStreamRef.current) {
      stopCameraInternal();
      return;
    }

    try {
      const stream = await getCameraStream();
      if (unmountedRef.current || explicitLeaveRef.current) {
        stopMediaStream(stream);
        return;
      }
      const track = stream.getVideoTracks?.()[0];
      if (!track) {
        stopMediaStream(stream);
        throw new Error('Камера не найдена');
      }

      if (typeof track.addEventListener === 'function') {
        track.addEventListener('ended', () => {
          if (localCameraStreamRef.current === stream) {
            stopCameraInternal();
          }
        });
      }

      localCameraStreamRef.current = stream;
      for (const runtime of peersRef.current.values()) {
        if (runtime.cameraSender && typeof runtime.cameraSender.replaceTrack === 'function') {
          try {
            await runtime.cameraSender.replaceTrack(track);
          } catch {
            // ignore
          }
        } else {
          try {
            runtime.cameraSender = runtime.pc.addTrack(track, stream);
          } catch {
            // ignore
          }
        }
      }

      localMediaStateRef.current = {
        ...localMediaStateRef.current,
        cameraOn: true,
        cameraStreamId: stream.id,
      };
      setLocalCameraStream(stream);
      setCameraOn(true);
      setError(null);
      sendMediaState();
    } catch (err) {
      if (!unmountedRef.current) {
        setError(err instanceof Error ? err.message : 'Не удалось включить камеру');
      }
    }
  }, [sendMediaState, stopCameraInternal]);

  const toggleScreenshare = useCallback(async () => {
    if (localMediaStateRef.current.screenOn || localScreenStreamRef.current) {
      stopScreenShareInternal();
      return;
    }

    if (!isScreenShareSupported()) {
      setError('Демонстрация экрана не поддерживается в этом браузере');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      if (unmountedRef.current || explicitLeaveRef.current) {
        stopMediaStream(stream);
        return;
      }
      tuneScreenTrack(stream);
      const track = stream.getVideoTracks?.()[0];
      if (!track) {
        stopMediaStream(stream);
        return;
      }

      if (typeof track.addEventListener === 'function') {
        track.addEventListener('ended', () => {
          if (localScreenStreamRef.current === stream) {
            stopScreenShareInternal();
          }
        });
      }

      localScreenStreamRef.current = stream;
      for (const runtime of peersRef.current.values()) {
        if (runtime.screenSender && typeof runtime.screenSender.replaceTrack === 'function') {
          try {
            await runtime.screenSender.replaceTrack(track);
          } catch {
            // ignore
          }
        } else {
          try {
            runtime.screenSender = runtime.pc.addTrack(track, stream);
          } catch {
            // ignore
          }
        }
      }

      localMediaStateRef.current = {
        ...localMediaStateRef.current,
        screenOn: true,
        screenStreamId: stream.id,
      };
      setLocalScreenStream(stream);
      setScreenOn(true);
      setError(null);
      sendMediaState();
    } catch {
      // User cancelled picker or denied screen share — keep current state silently.
    }
  }, [sendMediaState, stopScreenShareInternal]);

  const setChatOpen = useCallback((open: boolean) => {
    chatOpenRef.current = open;
    setChatOpenState(open);
    if (open) {
      setUnreadChatCount(0);
    }
  }, []);

  const sendChat = useCallback(
    (text: string) => {
      const cleaned = text.trim();
      if (!cleaned) return;
      sendWsJson({ type: 'chat', text: cleaned });
    },
    [sendWsJson],
  );

  // Hot-swap microphone when audio device or noise suppression preference changes while connected.
  useEffect(() => {
    const prev = prevAudioPrefsRef.current;
    const changed =
      prev.micDeviceId !== callPrefs.micDeviceId ||
      prev.noiseSuppression !== callPrefs.noiseSuppression;
    if (!changed) return;
    prevAudioPrefsRef.current = {
      micDeviceId: callPrefs.micDeviceId,
      noiseSuppression: callPrefs.noiseSuppression,
    };

    if (
      (phaseRef.current !== 'connected' && phaseRef.current !== 'reconnecting') ||
      !localAudioStreamRef.current
    ) {
      return;
    }

    let cancelled = false;
    void getMicrophoneStream(callPrefs.micDeviceId, callPrefs.noiseSuppression)
      .then(async (nextStream) => {
        if (cancelled || unmountedRef.current || explicitLeaveRef.current) {
          stopMediaStream(nextStream);
          return;
        }
        const newTrack = nextStream.getAudioTracks?.()[0];
        if (!newTrack) {
          stopMediaStream(nextStream);
          return;
        }
        newTrack.enabled = !localMediaStateRef.current.micMuted;

        const oldStream = localAudioStreamRef.current;
        localAudioStreamRef.current = nextStream;
        startLocalLevelMeter(nextStream);
        setLocalAudioStream(nextStream);
        setMicAvailable(true);
        setMicWarning(null);

        for (const runtime of peersRef.current.values()) {
          if (runtime.audioSender && typeof runtime.audioSender.replaceTrack === 'function') {
            try {
              await runtime.audioSender.replaceTrack(newTrack);
            } catch {
              // ignore
            }
          } else {
            try {
              runtime.audioSender = runtime.pc.addTrack(newTrack, nextStream);
            } catch {
              // ignore
            }
          }
        }

        stopMediaStream(oldStream);
      })
      .catch((err: unknown) => {
        if (!cancelled && !unmountedRef.current) {
          setMicWarning(err instanceof Error ? err.message : 'Не удалось переключить микрофон');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [callPrefs.micDeviceId, callPrefs.noiseSuppression, startLocalLevelMeter]);

  // Clean up sockets, peer connections, tracks, timers and wake lock on unmount.
  // Intentionally preserves StoredMeetSession so page reloads can reconnect cleanly.
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      joinAttemptIdRef.current += 1;
      cleanupAllPeersAndMedia();
    };
  }, [cleanupAllPeersAndMedia]);

  return {
    recording,
    phase,
    roomTitle,
    hostName,
    selfId,
    selfName,
    isHost,
    connectedAt,
    micMuted,
    micAvailable,
    micWarning,
    cameraOn,
    screenOn,
    localSpeaking,
    localAudioStream,
    localCameraStream,
    localScreenStream,
    peers,
    messages,
    unreadChatCount,
    chatOpen,
    endReason,
    error,
    join,
    leave,
    endRoomForAll,
    toggleMic,
    toggleCamera,
    toggleScreenshare,
    setChatOpen,
    sendChat,
  };
}
