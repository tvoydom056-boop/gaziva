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

class FakeCall extends SimpleEmitter {
  callId: string;
  roomId: string;
  invitee?: string;
  state: string;
  hangupReason?: string;
  hangupParty?: string;
  localUsermediaFeed: undefined = undefined;
  remoteUsermediaFeed: undefined = undefined;
  muted = false;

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

  isMicrophoneMuted = () => this.muted;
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
  terminateSilently(code: string): void {
    this.emit('error', { code });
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
}));

import {
  CALL_ERROR_HOLD_MS,
  useCall,
  type UseCallResult,
} from '../../src/hooks/useCall';

class FakeClient extends SimpleEmitter {
  sendEvent = vi.fn(async () => ({ event_id: '$ev' }));
  mediaHandler = {
    setAudioSettings: vi.fn(async () => {}),
    setAudioInput: vi.fn(async () => {}),
  };

  getMediaHandler = () => this.mediaHandler;
  getRoom = () => null;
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
});
