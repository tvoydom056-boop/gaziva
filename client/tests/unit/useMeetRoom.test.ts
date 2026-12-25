import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  resetCallPrefsCacheForTests,
  updateCallPrefs,
} from '../../src/lib/callPrefs';
import { loadMeetSession } from '../../src/lib/meetLinks';
import { resetNotificationPrefsForTests } from '../../src/lib/notificationPrefs';
import {
  useMeetRoom,
  type UseMeetRoomOptions,
  type UseMeetRoomResult,
} from '../../src/hooks/useMeetRoom';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// --- Fake Media helpers ---

type Listener = (ev: unknown) => void;

class FakeMediaStreamTrack {
  id: string;
  kind: 'audio' | 'video';
  enabled = true;
  readyState: MediaStreamTrackState = 'live';
  contentHint = '';
  private listeners = new Map<string, Set<Listener>>();

  stop = vi.fn(() => {
    this.readyState = 'ended';
    this.emit('ended', {});
  });
  applyConstraints = vi.fn(async () => {});

  constructor(id: string, kind: 'audio' | 'video') {
    this.id = id;
    this.kind = kind;
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
}

class FakeMediaStream {
  id: string;
  private tracks: FakeMediaStreamTrack[];
  private listeners = new Map<string, Set<Listener>>();

  constructor(id: string, tracks: FakeMediaStreamTrack[] = []) {
    this.id = id;
    this.tracks = [...tracks];
  }

  getTracks(): FakeMediaStreamTrack[] {
    return [...this.tracks];
  }

  getAudioTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'audio');
  }

  getVideoTracks(): FakeMediaStreamTrack[] {
    return this.tracks.filter((t) => t.kind === 'video');
  }

  addEventListener(type: string, listener: Listener): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: Listener): void {
    this.listeners.get(type)?.delete(listener);
  }

  emit(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) {
      fn(ev);
    }
  }
}

// --- Fake WebSocket ---

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = FakeWebSocket.CONNECTING;
  sent: Array<Record<string, unknown>> = [];
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code = 1000, reason = ''): void {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  simulateOpen(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  simulateMessage(payload: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  simulateUnexpectedClose(code = 1006, reason = ''): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

// --- Fake RTCPeerConnection ---

interface FakeSender {
  track: FakeMediaStreamTrack | null;
  replaceTrack: ReturnType<typeof vi.fn>;
}

class FakeRTCPeerConnection {
  static instances: FakeRTCPeerConnection[] = [];

  config: RTCConfiguration;
  signalingState: RTCSignalingState = 'stable';
  iceConnectionState: RTCIceConnectionState = 'new';
  localDescription: RTCSessionDescriptionInit | null = null;
  remoteDescription: RTCSessionDescriptionInit | null = null;
  closed = false;
  senders: FakeSender[] = [];
  addedCandidates: RTCIceCandidateInit[] = [];
  createdChannels: string[] = [];

  onnegotiationneeded: (() => void | Promise<void>) | null = null;
  onicecandidate: ((ev: RTCPeerConnectionIceEvent) => void) | null = null;
  ontrack: ((ev: RTCTrackEvent) => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;

  setLocalDescription = vi.fn(async (desc?: RTCSessionDescriptionInit) => {
    if (desc) {
      this.localDescription = desc;
      this.signalingState = desc.type === 'offer' ? 'have-local-offer' : 'stable';
    } else if (this.remoteDescription?.type === 'offer') {
      this.localDescription = { type: 'answer', sdp: 'v=0-fake-answer' };
      this.signalingState = 'stable';
    } else {
      this.localDescription = { type: 'offer', sdp: 'v=0-fake-offer' };
      this.signalingState = 'have-local-offer';
    }
  });

  setRemoteDescription = vi.fn(async (desc: RTCSessionDescriptionInit) => {
    this.remoteDescription = desc;
    if (desc.type === 'offer') {
      // Implicit rollback if we had a local offer (W3C Perfect Negotiation)
      this.signalingState = 'have-remote-offer';
    } else {
      this.signalingState = 'stable';
    }
  });

  addIceCandidate = vi.fn(async (candidate: RTCIceCandidateInit) => {
    this.addedCandidates.push(candidate);
  });

  addTrack = vi.fn((track: FakeMediaStreamTrack, _stream: FakeMediaStream): RTCRtpSender => {
    const sender: FakeSender = {
      track,
      replaceTrack: vi.fn(async (next: FakeMediaStreamTrack | null) => {
        sender.track = next;
      }),
    };
    this.senders.push(sender);
    return sender as unknown as RTCRtpSender;
  });

  removeTrack = vi.fn((sender: RTCRtpSender) => {
    this.senders = this.senders.filter((s) => s !== (sender as unknown as FakeSender));
  });

  createDataChannel = vi.fn((label: string) => {
    this.createdChannels.push(label);
    return {
      label,
      close: vi.fn(),
    } as unknown as RTCDataChannel;
  });

  setConfiguration = vi.fn((next: RTCConfiguration) => {
    this.config = next;
  });

  restartIce = vi.fn();

  close = vi.fn(() => {
    this.closed = true;
    this.iceConnectionState = 'closed';
  });

  constructor(config: RTCConfiguration = {}) {
    this.config = config;
    FakeRTCPeerConnection.instances.push(this);
  }

  simulateIceState(state: RTCIceConnectionState): void {
    this.iceConnectionState = state;
    this.oniceconnectionstatechange?.();
  }

  simulateTrack(track: FakeMediaStreamTrack, stream: FakeMediaStream): void {
    this.ontrack?.({
      track: track as unknown as MediaStreamTrack,
      streams: [stream as unknown as MediaStream],
    } as unknown as RTCTrackEvent);
  }
}

// --- Test harness ---

function createHookHarness(options: UseMeetRoomOptions) {
  let latest: UseMeetRoomResult | null = null;
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root: Root = createRoot(container);

  function TestComp(props: UseMeetRoomOptions) {
    latest = useMeetRoom(props);
    return null;
  }

  act(() => {
    root.render(createElement(TestComp, options));
  });

  return {
    get current(): UseMeetRoomResult {
      if (!latest) throw new Error('Hook not mounted');
      return latest;
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

async function flushMicrotasks(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await Promise.resolve();
  }
}

const ROOM_CODE = 'RoomCode1234';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

describe('useMeetRoom', () => {
  let originalWebSocket: typeof globalThis.WebSocket;
  let originalPC: typeof globalThis.RTCPeerConnection;
  let originalMediaStream: typeof globalThis.MediaStream;
  let originalFetch: typeof globalThis.fetch;
  let originalMediaDevices: MediaDevices | undefined;
  let getUserMediaMock: ReturnType<typeof vi.fn>;
  let getDisplayMediaMock: ReturnType<typeof vi.fn>;
  let trackSeq = 0;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    FakeRTCPeerConnection.instances = [];
    trackSeq = 0;
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    Object.defineProperty(window, 'sessionStorage', {
      configurable: true,
      value: createMemoryStorage(),
    });
    resetCallPrefsCacheForTests();
    resetNotificationPrefsForTests();

    originalWebSocket = globalThis.WebSocket;
    originalPC = globalThis.RTCPeerConnection;
    originalMediaStream = globalThis.MediaStream;
    originalFetch = globalThis.fetch;
    originalMediaDevices = navigator.mediaDevices;

    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;
    globalThis.RTCPeerConnection = FakeRTCPeerConnection as unknown as typeof RTCPeerConnection;
    globalThis.MediaStream = FakeMediaStream as unknown as typeof MediaStream;

    getUserMediaMock = vi.fn(async (constraints: MediaStreamConstraints) => {
      trackSeq += 1;
      if (constraints.audio) {
        return new FakeMediaStream(`audio-stream-${trackSeq}`, [
          new FakeMediaStreamTrack(`audio-track-${trackSeq}`, 'audio'),
        ]);
      }
      return new FakeMediaStream(`cam-stream-${trackSeq}`, [
        new FakeMediaStreamTrack(`cam-track-${trackSeq}`, 'video'),
      ]);
    });
    getDisplayMediaMock = vi.fn(async () => {
      trackSeq += 1;
      return new FakeMediaStream(`scr-stream-${trackSeq}`, [
        new FakeMediaStreamTrack(`scr-track-${trackSeq}`, 'video'),
      ]);
    });

    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: getUserMediaMock,
        getDisplayMedia: getDisplayMediaMock,
        enumerateDevices: vi.fn(async () => []),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.WebSocket = originalWebSocket;
    globalThis.RTCPeerConnection = originalPC;
    globalThis.MediaStream = originalMediaStream;
    globalThis.fetch = originalFetch;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: originalMediaDevices,
    });
  });

  function mockJoinFetch(participantId = 'p_alice', isHost = false) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith(`/api/meet/${ROOM_CODE}/join`)) {
        return new Response(
          JSON.stringify({
            code: ROOM_CODE,
            title: 'Вечерний созвон',
            host_name: 'Алиса',
            participant_id: participantId,
            display_name: 'Алиса',
            is_host: isHost,
            session_token: 'sess_tok_1',
            ice_servers: [{ urls: 'stun:chat.gaziva.ru:3478' }],
            ice_ttl: 86400,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/api/meet/${ROOM_CODE}/ice`)) {
        return new Response(
          JSON.stringify({
            ice_servers: [{ urls: 'turn:chat.gaziva.ru:3478?transport=udp', username: 'u', credential: 'c' }],
            ice_ttl: 86400,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith(`/api/meet/${ROOM_CODE}`)) {
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ detail: 'not found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      });
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  }

  it('joins room, persists session, handles welcome, and creates keepalive data channel only when impolite', async () => {
    mockJoinFetch('p_b', true);
    const harness = createHookHarness({ code: ROOM_CODE, hostAccessToken: 'mat_tok' });

    await act(async () => {
      await harness.current.join({ displayName: 'Алиса', initialMicMuted: true });
    });

    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0]!;
    expect(loadMeetSession(ROOM_CODE)).toEqual({
      code: ROOM_CODE,
      participantId: 'p_b',
      sessionToken: 'sess_tok_1',
      displayName: 'Алиса',
    });
    expect(harness.current.micMuted).toBe(true);
    expect(harness.current.localAudioStream?.getAudioTracks()[0]?.enabled).toBe(false);

    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_b', name: 'Алиса', is_host: true, media: {} },
        room: { code: ROOM_CODE, title: 'Вечерний созвон', host_name: 'Алиса', started_at: 1000 },
        peers: [
          { id: 'p_a', name: 'Боб', isHost: false, joinedAt: 900, media: { micMuted: false, cameraOn: false, screenOn: false } },
          { id: 'p_c', name: 'Катя', isHost: false, joinedAt: 950, media: { micMuted: false, cameraOn: false, screenOn: false } },
        ],
        chat_history: [
          { id: 'm_0', senderId: 'p_a', senderName: 'Боб', text: 'Привет!', ts: 910 },
        ],
      });
    });

    expect(harness.current.phase).toBe('connected');
    expect(harness.current.roomTitle).toBe('Вечерний созвон');
    expect(harness.current.peers).toHaveLength(2);
    expect(harness.current.messages).toHaveLength(1);
    expect(harness.current.unreadChatCount).toBe(0);
    expect(ws.sent.some((m) => m.type === 'media-state' && m.micMuted === true)).toBe(true);

    // p_b vs p_a: impolite (p_b > p_a) -> keepalive data channel created
    // p_b vs p_c: polite (p_b < p_c) -> NO data channel created
    expect(FakeRTCPeerConnection.instances[0]!.createdChannels).toEqual(['gaziva-keepalive']);
    expect(FakeRTCPeerConnection.instances[1]!.createdChannels).toEqual([]);

    harness.unmount();
  });

  it('implements W3C Perfect Negotiation collision handling for polite and impolite peers', async () => {
    // 1. Polite peer (p_a < p_z): rolls back/accepts incoming offer during collision and replies with answer
    mockJoinFetch('p_a', false);
    const politeHarness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await politeHarness.current.join({ displayName: 'Алиса' });
    });
    const politeWs = FakeWebSocket.instances[0]!;
    act(() => {
      politeWs.simulateOpen();
      politeWs.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_z', name: 'Зоя', isHost: true, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const politePc = FakeRTCPeerConnection.instances[0]!;
    // Simulate local offer already in flight (collision)
    politePc.signalingState = 'have-local-offer';

    await act(async () => {
      politeWs.simulateMessage({
        type: 'signal',
        from: 'p_z',
        description: { type: 'offer', sdp: 'v=0-remote-offer' },
      });
      await flushMicrotasks();
    });

    expect(politePc.setRemoteDescription).toHaveBeenCalledWith({
      type: 'offer',
      sdp: 'v=0-remote-offer',
    });
    expect(
      politeWs.sent.some(
        (m) =>
          m.type === 'signal' &&
          m.to === 'p_z' &&
          (m.description as RTCSessionDescriptionInit | undefined)?.type === 'answer',
      ),
    ).toBe(true);
    politeHarness.unmount();

    // 2. Impolite peer (p_z > p_a): ignores incoming offer during collision
    FakeWebSocket.instances = [];
    FakeRTCPeerConnection.instances = [];
    mockJoinFetch('p_z', false);
    const impoliteHarness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await impoliteHarness.current.join({ displayName: 'Зоя' });
    });
    const impoliteWs = FakeWebSocket.instances[0]!;
    act(() => {
      impoliteWs.simulateOpen();
      impoliteWs.simulateMessage({
        type: 'welcome',
        self: { id: 'p_z', name: 'Зоя', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_a', name: 'Алиса', isHost: true, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const impolitePc = FakeRTCPeerConnection.instances[0]!;
    impolitePc.signalingState = 'have-local-offer';
    const sentBefore = impoliteWs.sent.length;

    await act(async () => {
      impoliteWs.simulateMessage({
        type: 'signal',
        from: 'p_a',
        description: { type: 'offer', sdp: 'v=0-colliding-offer' },
      });
      await flushMicrotasks();
    });

    expect(impolitePc.setRemoteDescription).not.toHaveBeenCalled();
    expect(impoliteWs.sent.length).toBe(sentBefore);
    impoliteHarness.unmount();
  });

  it('buffers ICE candidates until remoteDescription is set, then flushes them', async () => {
    mockJoinFetch('p_a', false);
    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const pc = FakeRTCPeerConnection.instances[0]!;
    const cand1 = { candidate: 'candidate:1', sdpMid: '0', sdpMLineIndex: 0 };
    const cand2 = { candidate: 'candidate:2', sdpMid: '0', sdpMLineIndex: 0 };

    await act(async () => {
      ws.simulateMessage({ type: 'signal', from: 'p_b', candidate: cand1 });
      ws.simulateMessage({ type: 'signal', from: 'p_b', candidate: cand2 });
      await flushMicrotasks();
    });

    expect(pc.addIceCandidate).not.toHaveBeenCalled();

    await act(async () => {
      ws.simulateMessage({
        type: 'signal',
        from: 'p_b',
        description: { type: 'offer', sdp: 'v=0-offer' },
      });
      await flushMicrotasks();
    });

    expect(pc.addedCandidates).toEqual([cand1, cand2]);
    harness.unmount();
  });

  it('classifies camera and screen streams deterministically even when tracks arrive before peer-media', async () => {
    mockJoinFetch('p_a', false);
    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: { micMuted: false, cameraOn: false, screenOn: false } }],
        chat_history: [],
      });
    });

    const pc = FakeRTCPeerConnection.instances[0]!;
    const camTrack = new FakeMediaStreamTrack('v_cam', 'video');
    const camStream = new FakeMediaStream('stream-cam-1', [camTrack]);
    const scrTrack = new FakeMediaStreamTrack('v_scr', 'video');
    const scrStream = new FakeMediaStream('stream-scr-1', [scrTrack]);

    // Tracks arrive BEFORE peer-media
    act(() => {
      pc.simulateTrack(camTrack, camStream);
      pc.simulateTrack(scrTrack, scrStream);
    });

    // Now peer-media announces which stream is camera vs screen
    act(() => {
      ws.simulateMessage({
        type: 'peer-media',
        peerId: 'p_b',
        media: {
          micMuted: false,
          cameraOn: true,
          screenOn: true,
          cameraStreamId: 'stream-cam-1',
          screenStreamId: 'stream-scr-1',
        },
      });
    });

    expect(harness.current.peers[0]?.cameraStream?.id).toBe('stream-cam-1');
    expect(harness.current.peers[0]?.screenStream?.id).toBe('stream-scr-1');

    // Screen sharing stops -> screenStream clears, camera stays
    act(() => {
      ws.simulateMessage({
        type: 'peer-media',
        peerId: 'p_b',
        media: {
          micMuted: false,
          cameraOn: true,
          screenOn: false,
          cameraStreamId: 'stream-cam-1',
          screenStreamId: null,
        },
      });
    });

    expect(harness.current.peers[0]?.cameraStream?.id).toBe('stream-cam-1');
    expect(harness.current.peers[0]?.screenStream).toBeNull();
    harness.unmount();
  });

  it('falls back to listen-only mode when mic fails and retries capture on toggleMic', async () => {
    mockJoinFetch('p_a', false);
    getUserMediaMock.mockRejectedValueOnce(new DOMException('No device', 'NotFoundError'));

    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Слушатель' });
    });

    expect(harness.current.micAvailable).toBe(false);
    expect(harness.current.micMuted).toBe(true);
    expect(harness.current.micWarning).toBe('Микрофон не найден');

    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Слушатель', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const pc = FakeRTCPeerConnection.instances[0]!;
    expect(pc.senders).toHaveLength(0);

    // Retry mic capture via toggleMic
    await act(async () => {
      await harness.current.toggleMic();
    });

    expect(harness.current.micAvailable).toBe(true);
    expect(harness.current.micMuted).toBe(false);
    expect(harness.current.micWarning).toBeNull();
    expect(pc.addTrack).toHaveBeenCalledTimes(1);
    harness.unmount();
  });

  it('tracks unread ephemeral chat count and resets when chat opens', async () => {
    mockJoinFetch('p_a', false);
    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [],
        chat_history: [],
      });
    });

    act(() => {
      ws.simulateMessage({
        type: 'chat',
        message: { id: 'm1', senderId: 'p_b', senderName: 'Боб', text: 'Привет', ts: 1 },
      });
      ws.simulateMessage({
        type: 'chat',
        message: { id: 'm2', senderId: 'p_a', senderName: 'Алиса', text: 'Ок', ts: 2 },
      });
    });

    expect(harness.current.messages).toHaveLength(2);
    expect(harness.current.unreadChatCount).toBe(1);

    act(() => {
      harness.current.setChatOpen(true);
    });
    expect(harness.current.unreadChatCount).toBe(0);

    act(() => {
      ws.simulateMessage({
        type: 'chat',
        message: { id: 'm3', senderId: 'p_b', senderName: 'Боб', text: 'Ещё', ts: 3 },
      });
    });
    expect(harness.current.unreadChatCount).toBe(0);
    harness.unmount();
  });

  it('keeps RTCPeerConnections alive during unexpected WS close, reconnects with backoff, and sends ping', async () => {
    mockJoinFetch('p_a', false);
    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws1 = FakeWebSocket.instances[0]!;
    act(() => {
      ws1.simulateOpen();
      ws1.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const pc = FakeRTCPeerConnection.instances[0]!;

    // Heartbeat ping after 20s
    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(ws1.sent.some((m) => m.type === 'ping')).toBe(true);

    // Unexpected WS drop -> phase reconnecting, PC stays alive!
    act(() => {
      ws1.simulateUnexpectedClose(1006);
    });
    expect(harness.current.phase).toBe('reconnecting');
    expect(pc.closed).toBe(false);

    // First reconnect backoff is 500ms
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(FakeWebSocket.instances).toHaveLength(2);
    const ws2 = FakeWebSocket.instances[1]!;
    act(() => {
      ws2.simulateOpen();
      ws2.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });
    expect(harness.current.phase).toBe('connected');
    expect(FakeRTCPeerConnection.instances).toHaveLength(1);
    expect(pc.closed).toBe(false);
    harness.unmount();
  });

  it('handles room-closed by clearing session, closing PCs, and calling onRoomEnded', async () => {
    mockJoinFetch('p_a', false);
    const onRoomEnded = vi.fn();
    const harness = createHookHarness({ code: ROOM_CODE, onRoomEnded });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });
    const pc = FakeRTCPeerConnection.instances[0]!;

    act(() => {
      ws.simulateMessage({
        type: 'room-closed',
        reason: 'Встреча завершена организатором',
      });
    });

    expect(harness.current.phase).toBe('ended');
    expect(harness.current.endReason).toBe('Встреча завершена организатором');
    expect(pc.closed).toBe(true);
    expect(loadMeetSession(ROOM_CODE)).toBeNull();
    expect(onRoomEnded).toHaveBeenCalledWith('Встреча завершена организатором');
    harness.unmount();
  });

  it('hot-swaps microphone via replaceTrack when callPrefs change and refreshes ICE on failure', async () => {
    const fetchMock = mockJoinFetch('p_a', false);
    const harness = createHookHarness({ code: ROOM_CODE });
    await act(async () => {
      await harness.current.join({ displayName: 'Алиса' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_a', name: 'Алиса', is_host: false },
        room: { code: ROOM_CODE, title: 'T', host_name: 'H' },
        peers: [{ id: 'p_b', name: 'Боб', isHost: false, joinedAt: 1, media: {} }],
        chat_history: [],
      });
    });

    const pc = FakeRTCPeerConnection.instances[0]!;
    const audioSender = pc.senders[0]!;

    // Hot-swap mic device
    await act(async () => {
      updateCallPrefs({ micDeviceId: 'usb-mic-2' });
      await flushMicrotasks();
    });

    expect(audioSender.replaceTrack).toHaveBeenCalledTimes(1);

    // ICE failure triggers TURN refresh + setConfiguration + restartIce
    await act(async () => {
      pc.simulateIceState('failed');
      await flushMicrotasks();
    });

    expect(fetchMock.mock.calls.some((c) => String(c[0]).endsWith(`/api/meet/${ROOM_CODE}/ice`))).toBe(true);
    expect(pc.setConfiguration).toHaveBeenCalled();
    expect(pc.restartIce).toHaveBeenCalled();
    harness.unmount();
  });

  it('revokes room on endRoomForAll when hostAccessToken is provided', async () => {
    const fetchMock = mockJoinFetch('p_host', true);
    const onRoomEnded = vi.fn();
    const harness = createHookHarness({
      code: ROOM_CODE,
      hostAccessToken: 'mat_host_tok',
      onRoomEnded,
    });
    await act(async () => {
      await harness.current.join({ displayName: 'Организатор' });
    });
    const ws = FakeWebSocket.instances[0]!;
    act(() => {
      ws.simulateOpen();
      ws.simulateMessage({
        type: 'welcome',
        self: { id: 'p_host', name: 'Организатор', is_host: true },
        room: { code: ROOM_CODE, title: 'T', host_name: 'Организатор' },
        peers: [],
        chat_history: [],
      });
    });

    await act(async () => {
      await harness.current.endRoomForAll();
    });

    expect(
      fetchMock.mock.calls.some(
        (c) =>
          String(c[0]).endsWith(`/api/meet/${ROOM_CODE}`) &&
          (c[1] as RequestInit | undefined)?.method === 'DELETE',
      ),
    ).toBe(true);
    expect(harness.current.phase).toBe('ended');
    expect(loadMeetSession(ROOM_CODE)).toBeNull();
    expect(onRoomEnded).toHaveBeenCalledTimes(1);
    harness.unmount();
  });
});
