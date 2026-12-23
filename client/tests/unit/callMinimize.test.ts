import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActiveCallView, UseCallResult } from '../../src/hooks/useCall';
import { CallLayer } from '../../src/components/call/CallLayer';
import { CallMiniBar } from '../../src/components/call/CallMiniBar';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeCall(overrides: Partial<ActiveCallView> = {}): ActiveCallView {
  return {
    callId: 'c-1',
    roomId: '!dm:chat.gaziva.ru',
    partnerUserId: '@stefan:chat.gaziva.ru',
    partnerName: 'stefan',
    partnerAvatarMxc: null,
    direction: 'outgoing',
    phase: 'connected',
    micMuted: false,
    remoteMicMuted: false,
    localSpeaking: false,
    remoteSpeaking: true,
    connectedAt: 1_000_000,
    endInfo: null,
    remoteStream: null,
    localStream: null,
    remoteScreenStream: null,
    localScreenStream: null,
    isScreensharing: false,
    ...overrides,
  };
}

describe('Call minimize / expand & CallMiniBar', () => {
  let rootEl: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    rootEl = document.createElement('div');
    rootEl.id = 'root';
    document.body.appendChild(rootEl);
    root = createRoot(rootEl);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    rootEl.remove();
  });

  it('keeps <audio> mounted and removes inert from #root when minimized, then restores on expand', () => {
    const onMinimizeToChats = vi.fn();
    const onOpenCallChat = vi.fn();
    const calls: UseCallResult = {
      activeCall: makeCall(),
      startCall: vi.fn(async () => {}),
      answer: vi.fn(async () => {}),
      reject: vi.fn(),
      hangup: vi.fn(),
      toggleMic: vi.fn(async () => {}),
      toggleScreenshare: vi.fn(async () => {}),
    };
    const self = { userId: '@me:chat.gaziva.ru', name: 'GA', avatarMxc: null };

    // 1. Развёрнутый звонок
    act(() => {
      root.render(
        createElement(CallLayer, {
          client: null,
          calls,
          self,
          minimized: false,
          onMinimizeToChats,
          onOpenCallChat,
        }),
      );
    });

    const audioBefore = document.body.querySelector('audio');
    expect(audioBefore).not.toBeNull();
    expect(document.body.querySelector('[data-testid="call-screen"]')).not.toBeNull();
    expect(rootEl.hasAttribute('inert')).toBe(true);

    // Клики по кнопкам «Чаты» (вверху слева) и «Чат» (внизу слева)
    act(() => {
      (document.body.querySelector('[data-testid="call-minimize-button"]') as HTMLButtonElement).click();
      (document.body.querySelector('[data-testid="call-chat-button"]') as HTMLButtonElement).click();
    });
    expect(onMinimizeToChats).toHaveBeenCalledTimes(1);
    expect(onOpenCallChat).toHaveBeenCalledTimes(1);

    // 2. Свёрнутый звонок: CallScreen скрыт, #root разблокирован, тот же <audio> жив
    act(() => {
      root.render(
        createElement(CallLayer, {
          client: null,
          calls,
          self,
          minimized: true,
          onMinimizeToChats,
          onOpenCallChat,
        }),
      );
    });

    expect(document.body.querySelector('[data-testid="call-screen"]')).toBeNull();
    expect(rootEl.hasAttribute('inert')).toBe(false);
    expect(document.body.querySelector('audio')).toBe(audioBefore);

    // 3. Возврат в звонок: CallScreen снова показан, тот же <audio> жив
    act(() => {
      root.render(
        createElement(CallLayer, {
          client: null,
          calls,
          self,
          minimized: false,
          onMinimizeToChats,
          onOpenCallChat,
        }),
      );
    });

    expect(document.body.querySelector('[data-testid="call-screen"]')).not.toBeNull();
    expect(rootEl.hasAttribute('inert')).toBe(true);
    expect(document.body.querySelector('audio')).toBe(audioBefore);
  });

  it('CallMiniBar displays partner, duration and handles expand/mic/hangup', () => {
    const onExpand = vi.fn();
    const onToggleMic = vi.fn();
    const onHangup = vi.fn();

    act(() => {
      root.render(
        createElement(CallMiniBar, {
          call: makeCall({ connectedAt: 1_000_000 }),
          previewNow: 1_083_000,
          onExpand,
          onToggleMic,
          onHangup,
        }),
      );
    });

    expect(rootEl.querySelector('[data-testid="call-minibar-status"]')?.textContent).toBe('01:23');
    expect(rootEl.textContent).toContain('stefan');

    act(() => {
      (rootEl.querySelector('[data-testid="call-minibar-expand"]') as HTMLButtonElement).click();
      (rootEl.querySelector('[data-testid="call-minibar-mic"]') as HTMLButtonElement).click();
      (rootEl.querySelector('[data-testid="call-minibar-hangup"]') as HTMLButtonElement).click();
    });

    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onToggleMic).toHaveBeenCalledTimes(1);
    expect(onHangup).toHaveBeenCalledTimes(1);
  });

  it('CallMiniBar shows remote screen badge and local stop-share button', () => {
    const onExpand = vi.fn();
    const onStopScreenshare = vi.fn();
    const fakeStream = { id: 'remote-ss' } as unknown as MediaStream;

    act(() => {
      root.render(
        createElement(CallMiniBar, {
          call: makeCall({
            remoteScreenStream: fakeStream,
            isScreensharing: true,
            localScreenStream: fakeStream,
          }),
          previewNow: 1_083_000,
          onExpand,
          onToggleMic: vi.fn(),
          onStopScreenshare,
          onHangup: vi.fn(),
        }),
      );
    });

    const badge = rootEl.querySelector('[data-testid="call-minibar-remote-screen"]');
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toContain('показывает экран');
    expect(badge?.textContent).toContain('Смотреть');

    const stopBtn = rootEl.querySelector(
      '[data-testid="call-minibar-stop-screen"]',
    ) as HTMLButtonElement | null;
    expect(stopBtn).not.toBeNull();
    expect(stopBtn?.textContent).toContain('Стоп показ');

    act(() => {
      stopBtn?.click();
      (rootEl.querySelector('[data-testid="call-minibar-expand"]') as HTMLButtonElement).click();
    });

    expect(onStopScreenshare).toHaveBeenCalledTimes(1);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});
