import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MatrixCall, MatrixClient } from 'matrix-js-sdk';

// Глобальный флаг для React 19 act() в jsdom
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Handler = (...args: unknown[]) => void;

class SimpleEmitter {
  private map = new Map<string, Set<Handler>>();

  on(event: string, fn: Handler): this {
    let set = this.map.get(event);
    if (!set) {
      set = new Set();
      this.map.set(event, set);
    }
    set.add(fn);
    return this;
  }

  off(event: string, fn: Handler): this {
    this.map.get(event)?.delete(fn);
    return this;
  }

  emit(event: string, ...args: unknown[]): void {
    for (const fn of [...(this.map.get(event) ?? [])]) {
      fn(...args);
    }
  }
}

class FakeFeed extends SimpleEmitter {
  stream: MediaStream;
  constructor(stream: MediaStream) {
    super();
    this.stream = stream;
  }
  isAudioMuted = () => false;
}

class FakeVideoTrack extends SimpleEmitter {
  contentHint = '';
  applyConstraints = vi.fn(async () => {});
  addEventListener = (event: string, fn: Handler) => {
    this.on(event, fn);
  };
  removeEventListener = (event: string, fn: Handler) => {
    this.off(event, fn);
  };
}

function makeFakeScreenStream(id: string) {
  const track = new FakeVideoTrack();
  const stream = {
    id,
    getVideoTracks: () => [track],
  } as unknown as MediaStream;
  return { stream, track };
}

class FakeCall extends SimpleEmitter {
  callId: string;
  roomId: string;
  invitee?: string;
  state: string;
  hangupReason?: string;
  hangupParty?: string;
  localUsermediaFeed: undefined = undefined;
  remoteUsermediaFeed: undefined = undefined;
  localScreensharingFeed: FakeFeed | undefined = undefined;
  remoteScreensharingFeed: FakeFeed | undefined = undefined;
  localScreensharingStream: MediaStream | undefined = undefined;
  remoteScreensharingStream: MediaStream | undefined = undefined;
  muted = false;
  screensharing = false;

  placeVoiceCall = vi.fn(async () => {
    this.setState('invite_sent');
  });

  answer = vi.fn(async () => {
    this.setState('connecting');
  });

  hangup = vi.fn((reason: string) => {
    if (this.state === 'ended') return;
    this.hangupReason = reason;
    this.hangupParty = 'local';
    this.setState('ended');
    this.emit('hangup', this);
  });

  reject = vi.fn(() => {
    if (this.state !== 'ringing') {
      throw new Error('Call is not ringing');
    }
    this.hangupReason = 'user_hangup';
    this.hangupParty = 'local';
    this.setState('ended');
    this.emit('hangup', this);
  });

  setMicrophoneMuted = vi.fn(async (m: boolean) => {
    this.muted = m;
    return m;
  });

  setScreensharingEnabled = vi.fn(async (enabled: boolean, _opts?: { audio?: boolean }) => {
    this.screensharing = enabled;
    if (!enabled) {
      this.localScreensharingFeed = undefined;
      this.localScreensharingStream = undefined;
      this.emit('feeds_changed', []);
    }
    return enabled;
  });

  isMicrophoneMuted = () => this.muted;
  isScreensharing = () => this.screensharing;
  callHasEnded = () => this.state === 'ended';
  getOpponentMember = () => ({
    userId: this.invitee ?? '@petr:chat.gaziva.ru',
    rawDisplayName: 'Пётр',
    getMxcAvatarUrl: () => null,
  });

  constructor(callId: string, roomId = '!dm:chat.gaziva.ru', state = 'fledgling') {
    super();
    this.callId = callId;
    this.roomId = roomId;
    this.state = state;
  }

  setState(next: string): void {
    const old = this.state;
    this.state = next;
    this.emit('state', next, old, this);
  }

  /** Имитация SDK terminate(..., shouldEmit=false): State='ended' БЕЗ события Hangup. */
  terminateSilently(code: string, message?: string): void {
    this.emit('error', message ? { code, message } : { code });
    this.hangupReason = code;
    this.hangupParty = 'local';
    this.setState('ended');
  }
}

let nextCreatedCall: FakeCall | null = null;

vi.mock('matrix-js-sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('matrix-js-sdk')>();
  return {
    ...actual,
    createNewMatrixCall: vi.fn((_client: unknown, roomId: string, opts?: { invitee?: string }) => {
      if (!nextCreatedCall) return null;
      const c = nextCreatedCall;
      c.roomId = roomId;
      c.invitee = opts?.invitee;
      nextCreatedCall = null;
      return c as unknown as MatrixCall;
    }),
  };
});

vi.mock('../../src/lib/audioDevices', () => ({
  playTone: vi.fn(() => ({ stop: vi.fn() })),
  startLevelMeter: vi.fn(() => ({ stop: vi.fn() })),
  createAudioContext: vi.fn(() => null),
  supportsOutputSelection: vi.fn(() => false),
  applySinkId: vi.fn(async () => {}),
}));

const mockStartRingtoneLoop = vi.fn((..._args: unknown[]) => ({ stop: vi.fn() }));
const mockPlaySoundOnce = vi.fn((..._args: unknown[]) => ({ stop: vi.fn() }));
vi.mock('../../src/lib/soundEngine', () => ({
  startRingtoneLoop: (...args: unknown[]) => mockStartRingtoneLoop(...args),
  playSoundOnce: (...args: unknown[]) => mockPlaySoundOnce(...args),
}));

const mockStartVibrationLoop = vi.fn((..._args: unknown[]) => ({ stop: vi.fn() }));
vi.mock('../../src/lib/vibration', () => ({
  startVibrationLoop: (...args: unknown[]) => mockStartVibrationLoop(...args),
}));

const mockSendCallRingSignal = vi.fn(async (..._args: unknown[]) => {});
const mockSendCallRingEndSignal = vi.fn(async (..._args: unknown[]) => {});
vi.mock('../../src/matrix/callSignaling', () => ({
  sendCallRingSignal: (...args: unknown[]) => mockSendCallRingSignal(...args),
  sendCallRingEndSignal: (...args: unknown[]) => mockSendCallRingEndSignal(...args),
}));

import {
  CALL_ERROR_HINT_HOLD_MS,
  CALL_ERROR_HOLD_MS,
  useCall,
  type UseCallResult,
} from '../../src/hooks/useCall';

interface FakePendingEvent {
  status: string | null;
  type: string;
  associatedStatus?: string | null;
  getType: () => string;
  getAssociatedStatus: () => string | null;
}

function makeFakePendingEvent(
  type: string,
  status: string | null,
  associatedStatus: string | null = null,
): FakePendingEvent {
  return {
    type,
    status,
    associatedStatus,
    getType: () => type,
    getAssociatedStatus: () => associatedStatus,
  };
}

class FakeClient extends SimpleEmitter {
  sendEvent = vi.fn(async () => ({ event_id: '$ev' }));
  mediaHandler = {
    setAudioSettings: vi.fn(async () => {}),
    setAudioInput: vi.fn(async () => {}),
  };
  callEventHandler: { calls: Map<string, FakeCall> } = {
    calls: new Map(),
  };
  pendingByRoom = new Map<string, FakePendingEvent[]>();
  cancelPendingEvent = vi.fn((ev: FakePendingEvent) => {
    for (const list of this.pendingByRoom.values()) {
      const idx = list.indexOf(ev);
      if (idx !== -1) list.splice(idx, 1);
    }
  });

  getMediaHandler = () => this.mediaHandler;
  getRoom = (roomId: string) => {
    const list = this.pendingByRoom.get(roomId);
    return list ? { getPendingEvents: () => list } : null;
  };
  getRooms = () =>
    [...this.pendingByRoom.values()].map((list) => ({
      getPendingEvents: () => list,
    }));
  getUser = () => null;
  getDeviceId = () => 'DEV1';
}

describe('useCall state machine', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latest: UseCallResult | null = null;

  function Harness({ client }: { client: MatrixClient | null }) {
    latest = useCall(client);
    return null;
  }

  function renderWith(client: FakeClient | null) {
    act(() => {
      root.render(createElement(Harness, { client: client as unknown as MatrixClient | null }));
    });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    nextCreatedCall = null;
    latest = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('finalizes and auto-closes when SDK emits State=ended without Hangup (e.g. NoUserMedia)', async () => {
    const client = new FakeClient();
    renderWith(client);

    const call = new FakeCall('c-no-mic');
    call.placeVoiceCall.mockImplementation(async () => {
      call.setState('wait_local_media');
      call.terminateSilently('no_user_media');
    });
    nextCreatedCall = call;

    await act(async () => {
      await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
    });

    expect(latest!.activeCall?.phase).toBe('ended');
    expect(latest!.activeCall?.endInfo).toEqual({
      text: 'Нет доступа к микрофону',
      tone: 'danger',
    });

    act(() => {
      vi.advanceTimersByTime(CALL_ERROR_HOLD_MS);
    });
    expect(latest!.activeCall).toBeNull();
  });

  it('surfaces specific mic denial hint and holds screen for CALL_ERROR_HINT_HOLD_MS', async () => {
    const client = new FakeClient();
    renderWith(client);

    const call = new FakeCall('c-mic-denied');
    call.placeVoiceCall.mockImplementation(async () => {
      call.setState('wait_local_media');
      call.terminateSilently(
        'no_user_media',
        "Couldn't start capturing media: NotAllowedError: Permission denied",
      );
    });
    nextCreatedCall = call;

    await act(async () => {
      await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
    });

    expect(latest!.activeCall?.phase).toBe('ended');
    expect(latest!.activeCall?.endInfo?.text).toBe('Доступ к микрофону запрещён');
    expect(latest!.activeCall?.endInfo?.hint).toBeTruthy();

    act(() => {
      vi.advanceTimersByTime(CALL_ERROR_HOLD_MS);
    });
    expect(latest!.activeCall).not.toBeNull();

    act(() => {
      vi.advanceTimersByTime(CALL_ERROR_HINT_HOLD_MS - CALL_ERROR_HOLD_MS);
    });
    expect(latest!.activeCall).toBeNull();
  });

  it('allows immediate close via hangup() on ended error screen', async () => {
    const client = new FakeClient();
    renderWith(client);

    const call = new FakeCall('c-fail');
    call.placeVoiceCall.mockImplementation(async () => {
      call.terminateSilently('send_invite');
    });
    nextCreatedCall = call;

    await act(async () => {
      await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
    });
    expect(latest!.activeCall?.phase).toBe('ended');

    act(() => {
      latest!.hangup();
    });
    expect(latest!.activeCall).toBeNull();
  });

  it('rejects a second incoming call with user_busy while another call is active', async () => {
    const client = new FakeClient();
    renderWith(client);

    const active = new FakeCall('c-1', '!dm:chat.gaziva.ru', 'ringing');
    const second = new FakeCall('c-2', '!dm2:chat.gaziva.ru', 'ringing');

    act(() => {
      client.emit('Call.incoming', active);
    });
    expect(latest!.activeCall?.callId).toBe('c-1');

    act(() => {
      client.emit('Call.incoming', second);
    });
    expect(second.hangup).toHaveBeenCalledWith('user_busy', false);
    expect(latest!.activeCall?.callId).toBe('c-1');
  });

  it('switches to replacement call on glare (CallEvent.Replaced)', async () => {
    const client = new FakeClient();
    renderWith(client);

    const outgoing = new FakeCall('c-out');
    const incomingGlare = new FakeCall('c-in', '!dm:chat.gaziva.ru', 'connecting');
    nextCreatedCall = outgoing;

    await act(async () => {
      await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
    });
    expect(latest!.activeCall?.callId).toBe('c-out');

    act(() => {
      outgoing.emit('replaced', incomingGlare);
    });
    expect(latest!.activeCall?.callId).toBe('c-in');
    expect(latest!.activeCall?.phase).toBe('connecting');

    act(() => {
      incomingGlare.setState('connected');
    });
    expect(latest!.activeCall?.phase).toBe('connected');
  });

  it('hangs up and clears activeCall when client resets on logout', async () => {
    const client = new FakeClient();
    renderWith(client);

    const call = new FakeCall('c-logout');
    nextCreatedCall = call;

    await act(async () => {
      await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
    });
    act(() => {
      call.setState('connected');
    });
    expect(latest!.activeCall?.phase).toBe('connected');

    renderWith(null);
    expect(call.hangup).toHaveBeenCalledWith('user_hangup', false);
    expect(latest!.activeCall).toBeNull();
  });

  it('closes incoming call card immediately on reject without flashing ended screen', () => {
    const client = new FakeClient();
    renderWith(client);

    const incoming = new FakeCall('c-rej', '!dm:chat.gaziva.ru', 'ringing');
    act(() => {
      client.emit('Call.incoming', incoming);
    });
    expect(latest!.activeCall?.phase).toBe('incoming');

    act(() => {
      latest!.reject();
    });
    expect(incoming.reject).toHaveBeenCalledTimes(1);
    expect(latest!.activeCall).toBeNull();
  });

  it('sends manual m.call.hangup when answering incoming call fails with NoUserMedia', async () => {
    const client = new FakeClient();
    renderWith(client);

    const incoming = new FakeCall('c-ans-nomic', '!dm:chat.gaziva.ru', 'ringing');
    incoming.answer.mockImplementation(async () => {
      incoming.terminateSilently('no_user_media');
    });

    act(() => {
      client.emit('Call.incoming', incoming);
    });

    await act(async () => {
      await latest!.answer();
    });

    expect(latest!.activeCall?.phase).toBe('ended');
    expect(latest!.activeCall?.endInfo?.text).toBe('Нет доступа к микрофону');
    expect(client.sendEvent).toHaveBeenCalledWith(
      '!dm:chat.gaziva.ru',
      'm.call.hangup',
      expect.objectContaining({ call_id: 'c-ans-nomic', reason: 'user_hangup' }),
    );
  });

  describe('screen sharing', () => {
    const originalMediaDevices = navigator.mediaDevices;
    const originalMatchMedia = window.matchMedia;

    beforeEach(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getDisplayMedia: vi.fn() },
      });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: vi.fn(() => ({ matches: false })),
      });
    });

    afterEach(() => {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: originalMediaDevices,
      });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        value: originalMatchMedia,
      });
    });

    async function setupConnectedCall(callId: string) {
      const client = new FakeClient();
      renderWith(client);
      const call = new FakeCall(callId);
      nextCreatedCall = call;
      await act(async () => {
        await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
      });
      act(() => {
        call.setState('connected');
      });
      return { client, call };
    }

    it('enables screensharing with audio:false, tunes track and syncs localScreenStream', async () => {
      const { call } = await setupConnectedCall('c-ss-on');
      const { stream, track } = makeFakeScreenStream('local-screen-1');

      call.setScreensharingEnabled.mockImplementation(async (enabled: boolean) => {
        call.screensharing = enabled;
        call.localScreensharingFeed = enabled ? new FakeFeed(stream) : undefined;
        call.localScreensharingStream = enabled ? stream : undefined;
        call.emit('feeds_changed', []);
        return enabled;
      });

      await act(async () => {
        await latest!.toggleScreenshare();
      });

      expect(call.setScreensharingEnabled).toHaveBeenCalledWith(true, { audio: false });
      expect(latest!.activeCall?.isScreensharing).toBe(true);
      expect(latest!.activeCall?.localScreenStream).toBe(stream);
      expect(track.contentHint).toBe('detail');
    });

    it('tracks remoteScreensharingFeed appearing and disappearing', async () => {
      const { call } = await setupConnectedCall('c-ss-remote');
      const { stream } = makeFakeScreenStream('remote-screen-1');

      act(() => {
        call.remoteScreensharingFeed = new FakeFeed(stream);
        call.remoteScreensharingStream = stream;
        call.emit('feeds_changed', []);
      });
      expect(latest!.activeCall?.remoteScreenStream).toBe(stream);

      act(() => {
        call.remoteScreensharingFeed = undefined;
        call.remoteScreensharingStream = undefined;
        call.emit('feeds_changed', []);
      });
      expect(latest!.activeCall?.remoteScreenStream).toBeNull();
    });

    it('stops screensharing cleanly when browser fires track ended event', async () => {
      const { call } = await setupConnectedCall('c-ss-ended');
      const { stream, track } = makeFakeScreenStream('local-screen-2');

      call.setScreensharingEnabled.mockImplementation(async (enabled: boolean) => {
        call.screensharing = enabled;
        call.localScreensharingFeed = enabled ? new FakeFeed(stream) : undefined;
        call.localScreensharingStream = enabled ? stream : undefined;
        call.emit('feeds_changed', []);
        return enabled;
      });

      await act(async () => {
        await latest!.toggleScreenshare();
      });
      expect(latest!.activeCall?.isScreensharing).toBe(true);

      await act(async () => {
        track.emit('ended');
        await Promise.resolve();
      });

      expect(call.setScreensharingEnabled).toHaveBeenCalledWith(false);
      expect(latest!.activeCall?.isScreensharing).toBe(false);
      expect(latest!.activeCall?.localScreenStream).toBeNull();
    });

    it('keeps state unchanged when user cancels browser screen picker (SDK returns false)', async () => {
      const { call } = await setupConnectedCall('c-ss-cancel');
      call.setScreensharingEnabled.mockImplementation(async () => false);

      await act(async () => {
        await latest!.toggleScreenshare();
      });

      expect(call.setScreensharingEnabled).toHaveBeenCalledWith(true, { audio: false });
      expect(latest!.activeCall?.isScreensharing).toBe(false);
      expect(latest!.activeCall?.localScreenStream).toBeNull();
    });

    it('clears screensharing streams and flag when call hangs up mid-share', async () => {
      const { call } = await setupConnectedCall('c-ss-hangup');
      const { stream: localStream } = makeFakeScreenStream('local-screen-3');
      const { stream: remoteStream } = makeFakeScreenStream('remote-screen-3');

      call.setScreensharingEnabled.mockImplementation(async (enabled: boolean) => {
        call.screensharing = enabled;
        call.localScreensharingFeed = enabled ? new FakeFeed(localStream) : undefined;
        call.localScreensharingStream = enabled ? localStream : undefined;
        call.emit('feeds_changed', []);
        return enabled;
      });

      await act(async () => {
        await latest!.toggleScreenshare();
      });
      act(() => {
        call.remoteScreensharingFeed = new FakeFeed(remoteStream);
        call.remoteScreensharingStream = remoteStream;
        call.emit('feeds_changed', []);
      });
      expect(latest!.activeCall?.isScreensharing).toBe(true);
      expect(latest!.activeCall?.remoteScreenStream).toBe(remoteStream);

      act(() => {
        latest!.hangup();
      });

      expect(latest!.activeCall?.phase).toBe('ended');
      expect(latest!.activeCall?.isScreensharing).toBe(false);
      expect(latest!.activeCall?.localScreenStream).toBeNull();
      expect(latest!.activeCall?.remoteScreenStream).toBeNull();
    });

    it('ignores toggleScreenshare during calling and connecting phases', async () => {
      const client = new FakeClient();
      renderWith(client);
      const call = new FakeCall('c-ss-early');
      nextCreatedCall = call;

      await act(async () => {
        await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
      });
      expect(latest!.activeCall?.phase).toBe('calling');

      await act(async () => {
        await latest!.toggleScreenshare();
      });
      expect(call.setScreensharingEnabled).not.toHaveBeenCalled();

      act(() => {
        call.setState('connecting');
      });
      await act(async () => {
        await latest!.toggleScreenshare();
      });
      expect(call.setScreensharingEnabled).not.toHaveBeenCalled();
    });
  });

  describe('ringtone and vibration orchestration', () => {
    it('starts ringtone and vibration on incoming call and stops them on reject', () => {
      const ringStop = vi.fn();
      const vibStop = vi.fn();
      mockStartRingtoneLoop.mockReturnValueOnce({ stop: ringStop });
      mockStartVibrationLoop.mockReturnValueOnce({ stop: vibStop });

      const client = new FakeClient();
      renderWith(client);

      const incoming = new FakeCall('c-ring-1', '!dm:chat.gaziva.ru', 'ringing');
      act(() => {
        client.emit('Call.incoming', incoming);
      });

      expect(mockStartRingtoneLoop).toHaveBeenCalled();
      expect(mockStartVibrationLoop).toHaveBeenCalled();

      act(() => {
        latest!.reject();
      });
      expect(ringStop).toHaveBeenCalled();
      expect(vibStop).toHaveBeenCalled();
    });

    it('auto-answers incoming call when requestAutoAnswer was primed from push notification', async () => {
      const client = new FakeClient();
      renderWith(client);

      act(() => {
        latest!.requestAutoAnswer?.('c-push-ans');
      });

      const incoming = new FakeCall('c-push-ans', '!dm:chat.gaziva.ru', 'ringing');
      await act(async () => {
        client.emit('Call.incoming', incoming);
        await Promise.resolve();
      });

      expect(incoming.answer).toHaveBeenCalledWith(true, false);
    });

    it('adopts already-ringing incoming call on cold start when Call.incoming fired during booting', async () => {
      const client = new FakeClient();
      const missedEventCall = new FakeCall('c-cold-start', '!dm:chat.gaziva.ru', 'ringing');
      client.callEventHandler.calls.set(missedEventCall.callId, missedEventCall);

      renderWith(client);

      expect(latest!.activeCall?.callId).toBe('c-cold-start');
      expect(latest!.activeCall?.phase).toBe('incoming');
    });

    it('auto-answers cold-start adopted call when requestAutoAnswer was primed before client mounted', async () => {
      renderWith(null);

      act(() => {
        latest!.requestAutoAnswer?.('c-cold-pre');
      });

      const client = new FakeClient();
      const missedEventCall = new FakeCall('c-cold-pre', '!dm:chat.gaziva.ru', 'ringing');
      client.callEventHandler.calls.set(missedEventCall.callId, missedEventCall);

      await act(async () => {
        renderWith(client);
        await Promise.resolve();
      });

      expect(missedEventCall.answer).toHaveBeenCalledWith(true, false);
    });

    it('auto-answers cold-start adopted call when requestAutoAnswer is called right after adoption', async () => {
      const client = new FakeClient();
      const missedEventCall = new FakeCall('c-cold-post', '!dm:chat.gaziva.ru', 'ringing');
      client.callEventHandler.calls.set(missedEventCall.callId, missedEventCall);

      renderWith(client);
      expect(latest!.activeCall?.callId).toBe('c-cold-post');
      expect(latest!.activeCall?.phase).toBe('incoming');

      await act(async () => {
        latest!.requestAutoAnswer?.('c-cold-post');
        await Promise.resolve();
      });

      expect(missedEventCall.answer).toHaveBeenCalledWith(true, false);
    });
  });

  describe('system incoming call notifications', () => {
    const originalNotification = globalThis.Notification;
    const originalSwDescriptor = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    let hasFocusSpy: ReturnType<typeof vi.spyOn>;
    let showNotification: ReturnType<typeof vi.fn>;
    let getNotifications: ReturnType<typeof vi.fn>;
    let isHidden = false;

    beforeEach(() => {
      isHidden = false;
      Object.defineProperty(document, 'hidden', {
        configurable: true,
        get: () => isHidden,
      });
      hasFocusSpy = vi.spyOn(document, 'hasFocus').mockReturnValue(true);

      showNotification = vi.fn(async () => {});
      getNotifications = vi.fn(async () => []);
      const fakeReg = {
        showNotification,
        getNotifications,
      };
      Object.defineProperty(navigator, 'serviceWorker', {
        configurable: true,
        value: {
          ready: Promise.resolve(fakeReg),
          getRegistration: vi.fn(async () => fakeReg),
        },
      });
      Object.defineProperty(globalThis, 'Notification', {
        configurable: true,
        value: { permission: 'granted' },
      });
    });

    afterEach(() => {
      hasFocusSpy.mockRestore();
      delete (document as unknown as { hidden?: boolean }).hidden;
      if (originalSwDescriptor) {
        Object.defineProperty(navigator, 'serviceWorker', originalSwDescriptor);
      } else {
        delete (navigator as unknown as { serviceWorker?: unknown }).serviceWorker;
      }
      if (originalNotification === undefined) {
        delete (globalThis as unknown as { Notification?: unknown }).Notification;
      } else {
        Object.defineProperty(globalThis, 'Notification', {
          configurable: true,
          value: originalNotification,
        });
      }
    });

    it('fires SW showNotification when window is visible (hidden=false) but unfocused (hasFocus=false)', async () => {
      isHidden = false;
      hasFocusSpy.mockReturnValue(false);

      const client = new FakeClient();
      renderWith(client);

      const incoming = new FakeCall('c-unfocused', '!dm:chat.gaziva.ru', 'ringing');
      await act(async () => {
        client.emit('Call.incoming', incoming);
        await Promise.resolve();
      });

      expect(showNotification).toHaveBeenCalledTimes(1);
      expect(showNotification).toHaveBeenCalledWith(
        'Gaziva',
        expect.objectContaining({
          body: 'Входящий звонок',
          tag: 'call:!dm:chat.gaziva.ru',
          data: expect.objectContaining({
            roomId: '!dm:chat.gaziva.ru',
            callId: 'c-unfocused',
            isCall: true,
          }),
        }),
      );
    });

    it('does NOT fire SW showNotification when window is both visible and focused', async () => {
      isHidden = false;
      hasFocusSpy.mockReturnValue(true);

      const client = new FakeClient();
      renderWith(client);

      const incoming = new FakeCall('c-focused', '!dm:chat.gaziva.ru', 'ringing');
      await act(async () => {
        client.emit('Call.incoming', incoming);
        await Promise.resolve();
      });

      expect(showNotification).not.toHaveBeenCalled();
    });

    it('auto-closes incoming call notification by unified room tag and callId when window regains focus', async () => {
      isHidden = false;
      hasFocusSpy.mockReturnValue(false);

      const closeRoomNotif = vi.fn();
      const closeDataNotif = vi.fn();
      const closeMsgNotif = vi.fn();
      const roomTaggedNotif = {
        tag: 'call:!dm:chat.gaziva.ru',
        data: { roomId: '!dm:chat.gaziva.ru', callId: '*', isCall: true },
        close: closeRoomNotif,
      };
      const callDataNotif = {
        tag: 'call:legacy-other',
        data: { roomId: '!other:chat.gaziva.ru', callId: 'c-focus-dismiss', isCall: true },
        close: closeDataNotif,
      };
      const regularMsgNotif = {
        tag: 'room:!dm:chat.gaziva.ru',
        data: { roomId: '!dm:chat.gaziva.ru' },
        close: closeMsgNotif,
      };

      getNotifications.mockImplementation(async (filter?: { tag?: string }) => {
        if (!filter) return [roomTaggedNotif, callDataNotif, regularMsgNotif];
        if (filter.tag === 'call:!dm:chat.gaziva.ru') return [roomTaggedNotif];
        return [];
      });

      const client = new FakeClient();
      renderWith(client);

      const incoming = new FakeCall('c-focus-dismiss', '!dm:chat.gaziva.ru', 'ringing');
      await act(async () => {
        client.emit('Call.incoming', incoming);
        await Promise.resolve();
      });
      expect(showNotification).toHaveBeenCalledTimes(1);
      expect(closeRoomNotif).not.toHaveBeenCalled();

      // Still unfocused: visibilitychange must not dismiss
      await act(async () => {
        document.dispatchEvent(new Event('visibilitychange'));
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(closeRoomNotif).not.toHaveBeenCalled();

      // User focuses the window: call notifications matching roomId or callId are dismissed once
      hasFocusSpy.mockReturnValue(true);
      await act(async () => {
        window.dispatchEvent(new Event('focus'));
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getNotifications).toHaveBeenCalledWith({ tag: 'call:!dm:chat.gaziva.ru' });
      expect(getNotifications).toHaveBeenCalledWith({ tag: 'call:c-focus-dismiss' });
      expect(closeRoomNotif).toHaveBeenCalledTimes(1);
      expect(closeDataNotif).toHaveBeenCalledTimes(1);
      expect(closeMsgNotif).not.toHaveBeenCalled();
    });

    it('closes room-tagged SW call notification when answering or rejecting in-app', async () => {
      const liveNotifs = new Set<{
        tag: string;
        data: { roomId: string; callId: string; isCall: boolean };
        close: ReturnType<typeof vi.fn>;
      }>();
      getNotifications.mockImplementation(async (filter?: { tag?: string }) => {
        const all = [...liveNotifs];
        return filter?.tag ? all.filter((n) => n.tag === filter.tag) : all;
      });

      const client = new FakeClient();
      renderWith(client);

      const closeOnAnswer = vi.fn();
      const notif1 = {
        tag: 'call:!dm:chat.gaziva.ru',
        data: { roomId: '!dm:chat.gaziva.ru', callId: '*', isCall: true },
        close: closeOnAnswer,
      };
      closeOnAnswer.mockImplementation(() => {
        liveNotifs.delete(notif1);
      });
      liveNotifs.add(notif1);

      const incoming1 = new FakeCall('c-ans-tag', '!dm:chat.gaziva.ru', 'ringing');
      act(() => {
        client.emit('Call.incoming', incoming1);
      });
      await act(async () => {
        await latest!.answer();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(closeOnAnswer).toHaveBeenCalledTimes(1);

      await act(async () => {
        latest!.hangup();
        vi.advanceTimersByTime(5000);
        await Promise.resolve();
        await Promise.resolve();
      });

      const closeOnReject = vi.fn();
      const notif2 = {
        tag: 'call:!dm:chat.gaziva.ru',
        data: { roomId: '!dm:chat.gaziva.ru', callId: '*', isCall: true },
        close: closeOnReject,
      };
      closeOnReject.mockImplementation(() => {
        liveNotifs.delete(notif2);
      });
      liveNotifs.add(notif2);

      const incoming2 = new FakeCall('c-rej-tag', '!dm:chat.gaziva.ru', 'ringing');
      act(() => {
        client.emit('Call.incoming', incoming2);
      });
      await act(async () => {
        latest!.reject();
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(closeOnReject).toHaveBeenCalled();
    });
  });

  describe('pending queue cleanup & ring signal timing', () => {
    it('cancels stuck not_sent pending events before startCall without cancelling sending events', async () => {
      const client = new FakeClient();
      const stuckMsg = makeFakePendingEvent('m.room.message', 'not_sent');
      const stuckAssoc = makeFakePendingEvent('m.call.invite', null, 'not_sent');
      const sendingMsg = makeFakePendingEvent('m.room.message', 'sending');
      client.pendingByRoom.set('!dm:chat.gaziva.ru', [stuckMsg, stuckAssoc, sendingMsg]);

      renderWith(client);
      // Startup cleanup cancels stale m.call.* not_sent events across rooms, leaving non-call stuckMsg
      expect(client.cancelPendingEvent).toHaveBeenCalledWith(stuckAssoc);
      expect(client.cancelPendingEvent).not.toHaveBeenCalledWith(stuckMsg);
      expect(client.cancelPendingEvent).not.toHaveBeenCalledWith(sendingMsg);
      client.cancelPendingEvent.mockClear();

      const call = new FakeCall('c-clean-start');
      nextCreatedCall = call;

      await act(async () => {
        await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
      });

      expect(client.cancelPendingEvent).toHaveBeenCalledWith(stuckMsg);
      expect(client.cancelPendingEvent).not.toHaveBeenCalledWith(sendingMsg);
      expect(client.pendingByRoom.get('!dm:chat.gaziva.ru')).toEqual([sendingMsg]);
    });

    it('cancels stuck not_sent pending events before answer without cancelling sending events', async () => {
      const client = new FakeClient();
      const stuckMsg = makeFakePendingEvent('m.room.message', 'not_sent');
      const sendingMsg = makeFakePendingEvent('m.room.message', 'sending');
      client.pendingByRoom.set('!dm:chat.gaziva.ru', [stuckMsg, sendingMsg]);

      renderWith(client);
      const incoming = new FakeCall('c-clean-ans', '!dm:chat.gaziva.ru', 'ringing');
      act(() => {
        client.emit('Call.incoming', incoming);
      });

      await act(async () => {
        await latest!.answer();
      });

      expect(client.cancelPendingEvent).toHaveBeenCalledWith(stuckMsg);
      expect(client.cancelPendingEvent).not.toHaveBeenCalledWith(sendingMsg);
      expect(client.pendingByRoom.get('!dm:chat.gaziva.ru')).toEqual([sendingMsg]);
    });

    it('does NOT send ring or ring_end signals when placeVoiceCall fails before invite_sent, and clears newly stuck events', async () => {
      const client = new FakeClient();
      renderWith(client);

      const stuckInvite = makeFakePendingEvent('m.call.invite', 'not_sent');
      const call = new FakeCall('c-fail-before-invite');
      call.placeVoiceCall.mockImplementation(async () => {
        call.setState('create_offer');
        client.pendingByRoom.set('!dm:chat.gaziva.ru', [stuckInvite]);
        call.terminateSilently(
          'send_invite',
          'Failed to send invite: Error: Event blocked by other events not yet sent',
        );
      });
      nextCreatedCall = call;

      await act(async () => {
        await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
      });

      expect(mockSendCallRingSignal).not.toHaveBeenCalled();
      expect(mockSendCallRingEndSignal).not.toHaveBeenCalled();
      expect(client.cancelPendingEvent).toHaveBeenCalledWith(stuckInvite);
    });

    it('sends ring signal once upon invite_sent and ring_end on cancel before connect', async () => {
      const client = new FakeClient();
      renderWith(client);

      const call = new FakeCall('c-ring-timing');
      call.placeVoiceCall.mockImplementation(async () => {
        call.setState('create_offer');
      });
      nextCreatedCall = call;

      await act(async () => {
        await latest!.startCall('!dm:chat.gaziva.ru', '@petr:chat.gaziva.ru');
      });
      // Still creating offer — ring must NOT be sent prematurely
      expect(mockSendCallRingSignal).not.toHaveBeenCalled();

      act(() => {
        call.setState('invite_sent');
      });
      expect(mockSendCallRingSignal).toHaveBeenCalledTimes(1);
      expect(mockSendCallRingSignal).toHaveBeenCalledWith(
        client,
        '!dm:chat.gaziva.ru',
        'c-ring-timing',
        60_000,
      );

      act(() => {
        latest!.hangup();
      });
      expect(mockSendCallRingEndSignal).toHaveBeenCalledTimes(1);
      expect(mockSendCallRingEndSignal).toHaveBeenCalledWith(
        client,
        '!dm:chat.gaziva.ru',
        'c-ring-timing',
        'cancelled',
      );
    });
  });
});
