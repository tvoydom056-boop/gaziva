import { useCallback, useEffect, useRef, useState } from 'react';
import {
  CallEvent,
  CallFeedEvent,
  createNewMatrixCall,
  EventType,
  RoomEvent,
  type MatrixCall,
  type MatrixClient,
  type MatrixEvent,
  type Room,
} from 'matrix-js-sdk';
import {
  CallErrorCode,
  CallParty,
  CallState,
  type CallError,
} from 'matrix-js-sdk/lib/webrtc/call';
import { CallEventHandlerEvent } from 'matrix-js-sdk/lib/webrtc/callEventHandler';
import type { CallFeed } from 'matrix-js-sdk/lib/webrtc/callFeed';
import {
  startLevelMeter,
  type LevelMeterHandle,
} from '../lib/audioDevices';
import { getCallPrefs, type CallPrefs } from '../lib/callPrefs';
import {
  describeCallEnd,
  mapCallStateToPhase,
  SpeakingHysteresis,
  type CallDirectionKind,
  type CallEndInfo,
  type CallPhase,
} from '../lib/callUtils';
import {
  getNotificationPrefs,
  resolveCallRingtoneId,
  shouldRingForCall,
} from '../lib/notificationPrefs';
import { isScreenShareSupported, tuneScreenTrack } from '../lib/screenShare';
import {
  playSoundOnce,
  startRingtoneLoop,
  type SoundHandle,
} from '../lib/soundEngine';
import {
  startVibrationLoop,
  type VibrationHandle,
} from '../lib/vibration';
import {
  sendCallRingEndSignal,
  sendCallRingSignal,
} from '../matrix/callSignaling';
import { ensureResilientMediaHandler } from '../matrix/mediaHandlerFix';
import {
  clearBlockedPendingEvents,
  clearStaleCallPendingEvents,
} from '../matrix/pendingEvents';
import { CALL_RING_END_EVENT_TYPE } from '../matrix/pushRules';
import { useCallPrefs } from './useCallPrefs';
import { useNotificationPrefs } from './useNotificationPrefs';

/** Сколько держим финальный статус перед закрытием экрана. */
export const CALL_END_HOLD_MS = 1500;
/** Ошибки (нет микрофона, сбой соединения) держим дольше, чтобы их успели прочитать. */
export const CALL_ERROR_HOLD_MS = 3000;
/** Ошибки с пояснением действия (например, где включить микрофон) держим ещё дольше. */
export const CALL_ERROR_HINT_HOLD_MS = 6000;

const LEGACY_CALL_NOTIFICATION_TAG = 'gaziva-call';

interface WakeLockSentinelLike {
  release: () => Promise<void>;
}

export interface ActiveCallView {
  callId: string;
  roomId: string;
  partnerUserId: string;
  partnerName: string;
  partnerAvatarMxc: string | null;
  direction: CallDirectionKind;
  phase: CallPhase;
  micMuted: boolean;
  remoteMicMuted: boolean;
  localSpeaking: boolean;
  remoteSpeaking: boolean;
  connectedAt: number | null;
  endInfo: CallEndInfo | null;
  remoteStream: MediaStream | null;
  /** Отправляемый микрофонный поток звонка (для индикатора в настройках — без второго захвата) */
  localStream: MediaStream | null;
  /** Видеопоток экрана, который показывает собеседник */
  remoteScreenStream: MediaStream | null;
  /** Видеопоток экрана, который показываем мы */
  localScreenStream: MediaStream | null;
  /** Идёт ли сейчас наша демонстрация экрана */
  isScreensharing: boolean;
}

export interface UseCallResult {
  activeCall: ActiveCallView | null;
  startCall: (roomId: string, partnerUserId: string) => Promise<void>;
  answer: () => Promise<void>;
  reject: () => void;
  hangup: () => void;
  toggleMic: () => Promise<void>;
  toggleScreenshare: () => Promise<void>;
  requestAutoAnswer?: (callId: string) => void;
}

interface PartnerInfo {
  userId: string;
  name: string;
  avatarMxc: string | null;
}

function localpart(userId: string): string {
  return userId.replace(/^@/, '').split(':')[0] || userId;
}

function resolvePartner(
  client: MatrixClient,
  call: MatrixCall,
  fallbackUserId: string | null,
): PartnerInfo {
  const room = client.getRoom(call.roomId);
  const opponent = call.getOpponentMember();
  const userId = opponent?.userId ?? fallbackUserId ?? call.invitee ?? '';
  const member = opponent ?? (userId ? room?.getMember(userId) : null) ?? null;
  const user = userId ? client.getUser(userId) : null;

  let name = localpart(userId) || 'Собеседник';
  if (member?.rawDisplayName && member.rawDisplayName !== userId) {
    name = member.rawDisplayName;
  } else if (user?.displayName && user.displayName !== userId) {
    name = user.displayName;
  }

  const avatarMxc =
    (typeof member?.getMxcAvatarUrl === 'function' ? member.getMxcAvatarUrl() : undefined) ??
    user?.avatarUrl ??
    null;

  return { userId, name, avatarMxc };
}

interface MeterSlot {
  streamId: string;
  handle: LevelMeterHandle;
}

async function applyMediaSettings(
  client: MatrixClient,
  prefs: CallPrefs,
  applied: { current: string | null },
): Promise<void> {
  const key = `${prefs.micDeviceId}|${prefs.noiseSuppression}`;
  if (applied.current === key) return;
  try {
    const handler = client.getMediaHandler();
    await handler.setAudioSettings({
      autoGainControl: true,
      echoCancellation: true,
      noiseSuppression: prefs.noiseSuppression,
    });
    await handler.setAudioInput(prefs.micDeviceId);
    applied.current = key;
  } catch {
    // Устройство недоступно — SDK возьмёт микрофон по умолчанию; повторим при следующей попытке
  }
}

function showIncomingCallNotification(roomId: string, callId: string): void {
  if (typeof document === 'undefined') return;
  const focused =
    !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
  if (focused) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  const tag = `call:${roomId}`;
  const url = `/?room=${encodeURIComponent(roomId)}&call=${encodeURIComponent(callId)}`;
  // Без имени собеседника: уведомление видно на экране блокировки
  void navigator.serviceWorker.ready
    .then((reg) => {
      const opts: NotificationOptions & {
        renotify?: boolean;
        actions?: Array<{ action: string; title: string }>;
      } = {
        body: 'Входящий звонок',
        tag,
        renotify: true,
        requireInteraction: true,
        icon: '/icons/icon-192.png',
        badge: '/icons/badge.png',
        data: { url, roomId, callId, isCall: true },
        actions: [
          { action: 'answer', title: 'Ответить' },
          { action: 'reject', title: 'Отклонить' },
        ],
      };
      return reg.showNotification('Gaziva', opts);
    })
    .catch(() => {});
}

function closeIncomingCallNotification(
  callId?: string | null,
  roomId?: string | null,
): void {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistration()
    .then(async (reg) => {
      if (!reg) return;
      const closed = new Set<Notification>();
      const closeOnce = (n: Notification) => {
        if (closed.has(n)) return;
        closed.add(n);
        n.close();
      };

      const tags: string[] = [LEGACY_CALL_NOTIFICATION_TAG];
      if (roomId) tags.push(`call:${roomId}`);
      if (callId && `call:${callId}` !== `call:${roomId}`) tags.push(`call:${callId}`);

      const [byTags, all] = await Promise.all([
        Promise.all(tags.map((tag) => reg.getNotifications({ tag }).catch(() => []))),
        reg.getNotifications().catch(() => []),
      ]);

      for (const list of byTags) {
        list.forEach(closeOnce);
      }

      all.forEach((n) => {
        const tag = typeof n.tag === 'string' ? n.tag : '';
        if (!callId && !roomId) {
          if (tag.startsWith('call:')) closeOnce(n);
          return;
        }
        if (tag.startsWith('room:') || tag === 'gaziva-new') return;
        const data = (n.data ?? undefined) as
          | { callId?: string | null; roomId?: string | null; isCall?: boolean }
          | undefined;
        if (
          (roomId && (tag === `call:${roomId}` || data?.roomId === roomId)) ||
          (callId && (tag === `call:${callId}` || data?.callId === callId))
        ) {
          closeOnce(n);
        }
      });
    })
    .catch(() => {});
}

/**
 * Аудиозвонки 1:1 поверх legacy Matrix VoIP (m.call.*), события звонка
 * шифруются Megolm так же, как сообщения комнаты. Медиа идёт напрямую по WebRTC
 * (DTLS-SRTP), при необходимости через TURN сервера.
 */
export function useCall(client: MatrixClient | null): UseCallResult {
  const prefs = useCallPrefs();
  const notifPrefs = useNotificationPrefs();
  const [activeCall, setActiveCall] = useState<ActiveCallView | null>(null);

  const callRef = useRef<MatrixCall | null>(null);
  const detachRef = useRef<(() => void) | null>(null);
  const clearTimerRef = useRef<number | null>(null);
  const wasConnectedRef = useRef(false);
  const answeredRef = useRef(false);
  const startingRef = useRef(false);
  const pendingMuteRef = useRef<boolean | null>(null);
  const appliedSettingsRef = useRef<string | null>(null);
  const localMeterRef = useRef<MeterSlot | null>(null);
  const remoteMeterRef = useRef<MeterSlot | null>(null);
  const screenshareBusyRef = useRef(false);
  const screenTrackCleanupRef = useRef<(() => void) | null>(null);
  const pendingAutoAnswerRef = useRef<{ callId: string; expiresAt: number } | null>(null);
  const attachRef = useRef<
    ((call: MatrixCall, direction: CallDirectionKind, partnerId: string | null) => void) | null
  >(null);

  const patch = useCallback((callId: string, update: Partial<ActiveCallView>) => {
    setActiveCall((prev) => (prev && prev.callId === callId ? { ...prev, ...update } : prev));
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (clearTimerRef.current !== null) {
      window.clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
  }, []);

  const stopMeters = useCallback(() => {
    localMeterRef.current?.handle.stop();
    remoteMeterRef.current?.handle.stop();
    localMeterRef.current = null;
    remoteMeterRef.current = null;
  }, []);

  const clearScreenTrackListener = useCallback(() => {
    screenTrackCleanupRef.current?.();
    screenTrackCleanupRef.current = null;
  }, []);

  /**
   * matrix-js-sdk не слушает track.onended при нажатии системной кнопки браузера
   * «Прекратить доступ» — закрываем эту дыру сами, чтобы у собеседника не зависал кадр.
   */
  const bindScreenTrackEnded = useCallback(
    (call: MatrixCall, callId: string, stream: MediaStream | null) => {
      clearScreenTrackListener();
      if (!stream || typeof stream.getVideoTracks !== 'function') return;
      const tracks = stream.getVideoTracks();
      if (tracks.length === 0) return;

      const onEnded = () => {
        clearScreenTrackListener();
        if (callRef.current !== call || call.callHasEnded()) return;
        if (!call.isScreensharing()) {
          patch(callId, { isScreensharing: false, localScreenStream: null });
          return;
        }
        void call
          .setScreensharingEnabled(false)
          .catch(() => false)
          .finally(() => {
            if (callRef.current === call && !call.callHasEnded()) {
              const active = call.isScreensharing();
              patch(callId, {
                isScreensharing: active,
                localScreenStream: active
                  ? (call.localScreensharingFeed?.stream ?? call.localScreensharingStream ?? null)
                  : null,
              });
            }
          });
      };

      for (const track of tracks) {
        track.addEventListener?.('ended', onEnded);
      }
      screenTrackCleanupRef.current = () => {
        for (const track of tracks) {
          track.removeEventListener?.('ended', onEnded);
        }
      };
    },
    [clearScreenTrackListener, patch],
  );

  const ensureMeter = useCallback(
    (
      slotRef: { current: MeterSlot | null },
      stream: MediaStream | undefined,
      onSpeaking: (speaking: boolean) => void,
    ) => {
      if (!stream) {
        slotRef.current?.handle.stop();
        slotRef.current = null;
        onSpeaking(false);
        return;
      }
      // startLevelMeter сам переподключается, если SDK заменил трек в том же потоке
      if (slotRef.current?.streamId === stream.id) return;
      slotRef.current?.handle.stop();
      const detector = new SpeakingHysteresis();
      let last = false;
      const handle = startLevelMeter(stream, (level) => {
        const speaking = detector.update(level, performance.now());
        if (speaking !== last) {
          last = speaking;
          onSpeaking(speaking);
        }
      });
      slotRef.current = { streamId: stream.id, handle };
    },
    [],
  );

  const attachCall = useCallback(
    (call: MatrixCall, direction: CallDirectionKind, fallbackPartnerId: string | null) => {
      if (!client) return;
      detachRef.current?.();
      clearCloseTimer();
      stopMeters();
      clearScreenTrackListener();
      screenshareBusyRef.current = false;
      callRef.current = call;
      wasConnectedRef.current = false;
      answeredRef.current = direction === 'outgoing';

      const callId = call.callId;
      const partner = resolvePartner(client, call, fallbackPartnerId);
      const feedCleanups: Array<() => void> = [];
      let lastErrorCode: string | null = null;
      let lastErrorMessage: string | null = null;
      let finalized = false;
      let ringSent = false;

      const maybeSendRingSignal = () => {
        if (
          !ringSent &&
          direction === 'outgoing' &&
          call.state === CallState.InviteSent &&
          !call.callHasEnded()
        ) {
          ringSent = true;
          void sendCallRingSignal(client, call.roomId, callId, 60_000);
        }
      };

      setActiveCall({
        callId,
        roomId: call.roomId,
        partnerUserId: partner.userId,
        partnerName: partner.name,
        partnerAvatarMxc: partner.avatarMxc,
        direction,
        phase: mapCallStateToPhase(call.state, direction, false),
        micMuted: pendingMuteRef.current ?? false,
        remoteMicMuted: false,
        localSpeaking: false,
        remoteSpeaking: false,
        connectedAt: null,
        endInfo: null,
        remoteStream: null,
        localStream: null,
        remoteScreenStream: null,
        localScreenStream: null,
        isScreensharing: false,
      });

      const syncFeeds = () => {
        if (finalized) return;
        for (const cleanup of feedCleanups.splice(0)) cleanup();

        const localFeed: CallFeed | undefined = call.localUsermediaFeed;
        const remoteFeed: CallFeed | undefined = call.remoteUsermediaFeed;
        const localScreenFeed: CallFeed | undefined = call.localScreensharingFeed;
        const remoteScreenFeed: CallFeed | undefined = call.remoteScreensharingFeed;
        const isScreensharing = call.isScreensharing();
        const localScreenStream = isScreensharing
          ? (localScreenFeed?.stream ?? call.localScreensharingStream ?? null)
          : null;
        const remoteScreenStream =
          remoteScreenFeed?.stream ?? call.remoteScreensharingStream ?? null;

        if (localFeed && pendingMuteRef.current !== null) {
          const wanted = pendingMuteRef.current;
          pendingMuteRef.current = null;
          void call
            .setMicrophoneMuted(wanted)
            .catch(() => false)
            .then(() => patch(callId, { micMuted: call.isMicrophoneMuted() }));
        }

        ensureMeter(localMeterRef, localFeed?.stream, (speaking) =>
          patch(callId, { localSpeaking: speaking }),
        );
        ensureMeter(remoteMeterRef, remoteFeed?.stream, (speaking) =>
          patch(callId, { remoteSpeaking: speaking }),
        );

        if (remoteFeed) {
          const onMute = (audioMuted: boolean) => patch(callId, { remoteMicMuted: audioMuted });
          const onNewStream = () => syncFeeds();
          remoteFeed.on(CallFeedEvent.MuteStateChanged, onMute);
          remoteFeed.on(CallFeedEvent.NewStream, onNewStream);
          feedCleanups.push(() => {
            remoteFeed.off(CallFeedEvent.MuteStateChanged, onMute);
            remoteFeed.off(CallFeedEvent.NewStream, onNewStream);
          });
        }
        if (localFeed) {
          const onLocalNewStream = () => syncFeeds();
          localFeed.on(CallFeedEvent.NewStream, onLocalNewStream);
          feedCleanups.push(() => localFeed.off(CallFeedEvent.NewStream, onLocalNewStream));
        }
        if (remoteScreenFeed) {
          const onRemoteScreenChange = () => syncFeeds();
          remoteScreenFeed.on(CallFeedEvent.NewStream, onRemoteScreenChange);
          remoteScreenFeed.on(CallFeedEvent.Disposed, onRemoteScreenChange);
          feedCleanups.push(() => {
            remoteScreenFeed.off(CallFeedEvent.NewStream, onRemoteScreenChange);
            remoteScreenFeed.off(CallFeedEvent.Disposed, onRemoteScreenChange);
          });
        }
        if (localScreenFeed) {
          const onLocalScreenChange = () => syncFeeds();
          localScreenFeed.on(CallFeedEvent.NewStream, onLocalScreenChange);
          localScreenFeed.on(CallFeedEvent.Disposed, onLocalScreenChange);
          feedCleanups.push(() => {
            localScreenFeed.off(CallFeedEvent.NewStream, onLocalScreenChange);
            localScreenFeed.off(CallFeedEvent.Disposed, onLocalScreenChange);
          });
        }

        bindScreenTrackEnded(call, callId, localScreenStream);

        patch(callId, {
          remoteStream: remoteFeed?.stream ?? null,
          localStream: localFeed?.stream ?? null,
          remoteScreenStream,
          localScreenStream,
          isScreensharing,
          remoteMicMuted: remoteFeed?.isAudioMuted() ?? false,
          micMuted: call.isMicrophoneMuted() || pendingMuteRef.current === true,
        });
      };

      /**
       * Единая точка завершения. SDK заканчивает звонок двумя путями:
       * CallEvent.Hangup, либо terminate(..., shouldEmit=false) — только State='ended'
       * (нет микрофона, не ушёл invite, сбой offer). Обрабатываем оба, ровно один раз.
       */
      const finalize = () => {
        if (finalized) return;
        finalized = true;
        const reason = call.hangupReason ?? lastErrorCode;
        if (
          reason === CallErrorCode.SendInvite ||
          reason === CallErrorCode.SendAnswer ||
          reason === CallErrorCode.SignallingFailed
        ) {
          clearBlockedPendingEvents(client, call.roomId);
        }
        const endInfo = describeCallEnd(
          reason,
          call.hangupParty === CallParty.Remote,
          wasConnectedRef.current,
          direction,
          lastErrorMessage,
        );
        detach();
        stopMeters();
        clearScreenTrackListener();
        screenshareBusyRef.current = false;
        pendingMuteRef.current = null;
        if (callRef.current === call) callRef.current = null;
        closeIncomingCallNotification(callId, call.roomId);

        // Notify closed-app SW that ringing has ended (only if we actually sent a ring)
        if (direction === 'outgoing' && !wasConnectedRef.current && ringSent) {
          const endReason =
            reason === CallErrorCode.InviteTimeout
              ? 'missed'
              : reason === CallErrorCode.UserBusy
                ? 'busy'
                : 'cancelled';
          void sendCallRingEndSignal(client, call.roomId, callId, endReason);
        }

        // Play service call tones (busy / end)
        const np = getNotificationPrefs();
        const cp = getCallPrefs();
        if (np.calls.callSounds) {
          if (reason === CallErrorCode.UserBusy) {
            playSoundOnce('call_busy', {
              volume: np.volume,
              deviceId: cp.speakerDeviceId,
            });
          } else if (wasConnectedRef.current || direction === 'outgoing') {
            playSoundOnce('call_end', {
              volume: np.volume * 0.8,
              deviceId: cp.speakerDeviceId,
            });
          }
        }

        // Неотвеченный входящий (отклонили / звонящий передумал / принят на другом устройстве)
        // закрываем сразу, без подмены карточки полноэкранным «Звонок завершён»
        if (direction === 'incoming' && !answeredRef.current) {
          setActiveCall((prev) => (prev && prev.callId === callId ? null : prev));
          return;
        }

        patch(callId, {
          phase: 'ended',
          endInfo,
          localSpeaking: false,
          remoteSpeaking: false,
          remoteStream: null,
          localStream: null,
          remoteScreenStream: null,
          localScreenStream: null,
          isScreensharing: false,
        });
        clearCloseTimer();
        clearTimerRef.current = window.setTimeout(
          () => {
            clearTimerRef.current = null;
            setActiveCall((prev) => (prev && prev.callId === callId ? null : prev));
          },
          endInfo.hint
            ? CALL_ERROR_HINT_HOLD_MS
            : endInfo.tone === 'danger'
              ? CALL_ERROR_HOLD_MS
              : CALL_END_HOLD_MS,
        );
      };

      const onState = () => {
        const phase = mapCallStateToPhase(call.state, direction, wasConnectedRef.current);
        if (phase === 'ended') {
          finalize();
          return;
        }
        maybeSendRingSignal();
        if (phase === 'connected' && !wasConnectedRef.current) {
          wasConnectedRef.current = true;
          const np = getNotificationPrefs();
          if (np.calls.callSounds) {
            playSoundOnce('call_connect', {
              volume: np.volume * 0.8,
              deviceId: getCallPrefs().speakerDeviceId,
            });
          }
          patch(callId, { phase, connectedAt: Date.now() });
          return;
        }
        patch(callId, { phase });
      };

      const onError = (err: CallError) => {
        console.warn('[Gaziva Call]', err.code, err.message);
        lastErrorCode = err.code;
        lastErrorMessage = err.message ?? null;
      };

      const onReplaced = (newCall: MatrixCall) => {
        // «Glare»: оба позвонили одновременно — SDK сам принимает встречный звонок
        finalized = true;
        detach();
        attachRef.current?.(newCall, direction, partner.userId);
      };

      call.on(CallEvent.State, onState);
      call.on(CallEvent.Hangup, finalize);
      call.on(CallEvent.Error, onError);
      call.on(CallEvent.FeedsChanged, syncFeeds);
      call.on(CallEvent.Replaced, onReplaced);

      function detach() {
        call.off(CallEvent.State, onState);
        call.off(CallEvent.Hangup, finalize);
        call.off(CallEvent.Error, onError);
        call.off(CallEvent.FeedsChanged, syncFeeds);
        call.off(CallEvent.Replaced, onReplaced);
        for (const cleanup of feedCleanups.splice(0)) cleanup();
        clearScreenTrackListener();
        if (detachRef.current === detach) detachRef.current = null;
      }
      detachRef.current = detach;

      syncFeeds();
      // Звонок мог завершиться ещё до подписки (например, сразу после initWithInvite)
      if (call.callHasEnded()) {
        finalize();
      } else {
        maybeSendRingSignal();
      }
    },
    [bindScreenTrackEnded, clearCloseTimer, clearScreenTrackListener, client, ensureMeter, patch, stopMeters],
  );

  useEffect(() => {
    attachRef.current = attachCall;
  }, [attachCall]);

  const answer = useCallback(async () => {
    const call = callRef.current;
    if (!client || !call || call.callHasEnded() || answeredRef.current) return;
    answeredRef.current = true;
    closeIncomingCallNotification(call.callId, call.roomId);
    clearBlockedPendingEvents(client, call.roomId);
    void sendCallRingEndSignal(client, call.roomId, call.callId, 'answered');
    const currentPrefs = getCallPrefs();
    pendingMuteRef.current = currentPrefs.joinMuted ? true : null;
    patch(call.callId, { phase: 'connecting', micMuted: currentPrefs.joinMuted });
    ensureResilientMediaHandler(client);
    await applyMediaSettings(client, currentPrefs, appliedSettingsRef);
    try {
      await call.answer(true, false);
    } catch {
      // Завершение придёт через State='ended' / Hangup
    }
    // SDK при отказе в микрофоне завершает звонок локально и не шлёт hangup —
    // сообщаем звонящему сами, иначе у него «Вызов…» идёт до таймаута.
    if (call.callHasEnded() && call.hangupReason === CallErrorCode.NoUserMedia) {
      void client
        .sendEvent(call.roomId, EventType.CallHangup, {
          call_id: call.callId,
          version: '1',
          party_id: client.getDeviceId() ?? '',
          reason: CallErrorCode.UserHangup,
        })
        .catch(() => {});
    }
  }, [client, patch]);

  // Входящие звонки
  useEffect(() => {
    if (!client) return;
    const onIncoming = (call: MatrixCall) => {
      const current = callRef.current;
      if ((current && !current.callHasEnded()) || startingRef.current) {
        if (current === call) return;
        try {
          call.hangup(CallErrorCode.UserBusy, false);
        } catch {
          // ignore
        }
        return;
      }
      attachCall(call, 'incoming', null);

      // Check pending auto-answer from push notification "Ответить"
      const pending = pendingAutoAnswerRef.current;
      if (
        pending &&
        Date.now() <= pending.expiresAt &&
        (pending.callId === call.callId || pending.callId === '*')
      ) {
        pendingAutoAnswerRef.current = null;
        void answer();
        return;
      }

      if (shouldRingForCall(getNotificationPrefs(), call.roomId)) {
        showIncomingCallNotification(call.roomId, call.callId);
      }
    };
    client.on(CallEventHandlerEvent.Incoming, onIncoming);

    // Холодный старт из push-уведомления: initialSync мог завершить обработку m.call.invite
    // и сгенерировать Call.incoming ещё на экране 'booting', до подписки useCall.
    // Подхватываем уже ожидающий входящий звонок из client.callEventHandler.calls.
    const existingCalls = (
      client as unknown as { callEventHandler?: { calls?: Map<string, MatrixCall> } }
    ).callEventHandler?.calls;
    if (existingCalls) {
      for (const existing of existingCalls.values()) {
        if (existing.state === CallState.Ringing && !existing.callHasEnded()) {
          onIncoming(existing);
          break;
        }
      }
    }

    return () => {
      client.off(CallEventHandlerEvent.Incoming, onIncoming);
    };
  }, [client, attachCall, answer]);

  // Listen for unencrypted `ru.gaziva.call.ring_end` (e.g. partner clicked "Отклонить" in closed-app SW)
  useEffect(() => {
    if (!client) return;
    const myUserId = client.getUserId?.() ?? '';
    const onTimeline = (
      event: MatrixEvent,
      _room: Room | undefined,
      toStartOfTimeline?: boolean,
    ) => {
      if (toStartOfTimeline) return;
      if (event.getType() !== CALL_RING_END_EVENT_TYPE) return;
      const content = (event.getContent() ?? {}) as {
        call_id?: string;
        reason?: string;
      };
      const current = callRef.current;
      if (!current || current.callHasEnded() || !content.call_id) return;
      if (current.callId !== content.call_id) return;

      const sender = event.getSender() ?? '';
      // Partner declined from SW while we are calling
      if (
        sender !== myUserId &&
        content.reason === 'declined' &&
        !wasConnectedRef.current
      ) {
        try {
          current.hangup(CallErrorCode.UserHangup, false);
        } catch {
          // ignore
        }
        return;
      }
      // Answered or cancelled on another device while incoming
      if (
        !answeredRef.current &&
        (content.reason === 'answered' || content.reason === 'cancelled')
      ) {
        closeIncomingCallNotification(current.callId, current.roomId);
      }
    };
    client.on(RoomEvent.Timeline, onTimeline);
    return () => {
      client.off(RoomEvent.Timeline, onTimeline);
    };
  }, [client]);

  // Настройки микрофона применяются сразу, в том числе посреди разговора
  useEffect(() => {
    if (!client) return;
    ensureResilientMediaHandler(client);
    clearStaleCallPendingEvents(client);
    void applyMediaSettings(client, prefs, appliedSettingsRef);
  }, [client, prefs]);

  // Рингтон входящего (с выбором мелодии, громкостью, нарастанием и вибрацией) + гудки исходящего
  const phase = activeCall?.phase ?? null;
  const activeRoomId = activeCall?.roomId ?? null;
  const activeCallId = activeCall?.callId ?? null;

  // Когда пользователь возвращает фокус в окно во время входящего звонка —
  // убираем системное уведомление (внутри окна уже видна карточка входящего звонка)
  useEffect(() => {
    if (phase !== 'incoming' || !activeCallId) return;
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const dismissIfFocused = () => {
      const focused =
        !document.hidden && (typeof document.hasFocus === 'function' ? document.hasFocus() : true);
      if (focused) {
        closeIncomingCallNotification(activeCallId, activeRoomId);
      }
    };

    window.addEventListener('focus', dismissIfFocused);
    document.addEventListener('visibilitychange', dismissIfFocused);
    return () => {
      window.removeEventListener('focus', dismissIfFocused);
      document.removeEventListener('visibilitychange', dismissIfFocused);
    };
  }, [phase, activeCallId, activeRoomId]);
  useEffect(() => {
    let soundHandle: SoundHandle | null = null;
    let vibHandle: VibrationHandle | null = null;

    if (phase === 'incoming' && activeRoomId) {
      if (shouldRingForCall(notifPrefs, activeRoomId)) {
        const ringtoneId = resolveCallRingtoneId(notifPrefs, activeRoomId);
        const deviceId = notifPrefs.calls.ringtoneDeviceId || prefs.ringtoneDeviceId;
        soundHandle = startRingtoneLoop(ringtoneId, {
          volume: notifPrefs.calls.ringVolume,
          deviceId,
          crescendoSec: notifPrefs.calls.ringCrescendo ? 10 : 0,
        });
        vibHandle = startVibrationLoop(notifPrefs.calls.vibrationPatternId);
      }
    } else if (phase === 'calling') {
      soundHandle = startRingtoneLoop('outgoing', {
        volume: 0.65,
        deviceId: prefs.speakerDeviceId,
      });
    }

    return () => {
      soundHandle?.stop();
      vibHandle?.stop();
    };
  }, [
    phase,
    activeRoomId,
    notifPrefs,
    prefs.ringtoneDeviceId,
    prefs.speakerDeviceId,
  ]);

  // Screen Wake Lock during active call
  useEffect(() => {
    if (phase !== 'connected') return;
    let sentinel: WakeLockSentinelLike | null = null;
    let released = false;
    const wakeLock =
      typeof navigator !== 'undefined'
        ? (navigator as unknown as {
            wakeLock?: { request?: (type: 'screen') => Promise<WakeLockSentinelLike> };
          }).wakeLock
        : undefined;
    if (wakeLock?.request) {
      void wakeLock
        .request('screen')
        .then((s) => {
          if (released) {
            void s.release().catch(() => {});
          } else {
            sentinel = s;
          }
        })
        .catch(() => {});
    }
    return () => {
      released = true;
      void sentinel?.release().catch(() => {});
    };
  }, [phase]);

  // Закрытие вкладки, выход из аккаунта или смена сессии — вешаем трубку и чистим экран
  useEffect(() => {
    const onUnload = () => {
      const call = callRef.current;
      if (call && !call.callHasEnded()) {
        try {
          call.hangup(CallErrorCode.UserHangup, false);
        } catch {
          // ignore
        }
      }
    };
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('pagehide', onUnload);
      onUnload();
      detachRef.current?.();
      stopMeters();
      clearScreenTrackListener();
      clearCloseTimer();
      callRef.current = null;
      pendingMuteRef.current = null;
      startingRef.current = false;
      screenshareBusyRef.current = false;
      setActiveCall(null);
      closeIncomingCallNotification();
    };
  }, [client, clearCloseTimer, clearScreenTrackListener, stopMeters]);

  const startCall = useCallback(
    async (roomId: string, partnerUserId: string) => {
      if (!client || startingRef.current) return;
      const current = callRef.current;
      if (current && !current.callHasEnded()) return;
      startingRef.current = true;
      try {
        ensureResilientMediaHandler(client);
        clearBlockedPendingEvents(client, roomId);
        const currentPrefs = getCallPrefs();
        await applyMediaSettings(client, currentPrefs, appliedSettingsRef);

        const call = createNewMatrixCall(client, roomId, { invitee: partnerUserId });
        if (!call) {
          const fakeId = `unsupported-${Date.now()}`;
          setActiveCall({
            callId: fakeId,
            roomId,
            partnerUserId,
            partnerName: localpart(partnerUserId),
            partnerAvatarMxc: null,
            direction: 'outgoing',
            phase: 'ended',
            micMuted: false,
            remoteMicMuted: false,
            localSpeaking: false,
            remoteSpeaking: false,
            connectedAt: null,
            endInfo: { text: 'Браузер не поддерживает звонки', tone: 'danger' },
            remoteStream: null,
            localStream: null,
            remoteScreenStream: null,
            localScreenStream: null,
            isScreensharing: false,
          });
          clearCloseTimer();
          clearTimerRef.current = window.setTimeout(() => {
            clearTimerRef.current = null;
            setActiveCall((prev) => (prev?.callId === fakeId ? null : prev));
          }, CALL_ERROR_HOLD_MS);
          return;
        }

        pendingMuteRef.current = currentPrefs.joinMuted ? true : null;
        attachCall(call, 'outgoing', partnerUserId);
        startingRef.current = false;
        try {
          await call.placeVoiceCall();
        } catch {
          // Завершение придёт через State='ended' / Hangup
        }
      } finally {
        startingRef.current = false;
      }
    },
    [client, attachCall, clearCloseTimer],
  );

  const requestAutoAnswer = useCallback(
    (callId: string) => {
      const current = callRef.current;
      if (
        current &&
        !current.callHasEnded() &&
        !answeredRef.current &&
        (current.callId === callId || callId === '*')
      ) {
        void answer();
        return;
      }
      pendingAutoAnswerRef.current = {
        callId,
        expiresAt: Date.now() + 25_000,
      };
    },
    [answer],
  );

  const reject = useCallback(() => {
    const call = callRef.current;
    if (!call) {
      setActiveCall(null);
      return;
    }
    closeIncomingCallNotification(call.callId, call.roomId);
    if (client) {
      clearBlockedPendingEvents(client, call.roomId);
      void sendCallRingEndSignal(client, call.roomId, call.callId, 'declined');
    }
    try {
      call.reject();
    } catch {
      // Собеседник успел сбросить одновременно — звонок уже не в состоянии ringing
      try {
        call.hangup(CallErrorCode.UserHangup, false);
      } catch {
        // ignore
      }
    }
  }, [client]);

  const hangup = useCallback(() => {
    const call = callRef.current;
    if (!call || call.callHasEnded()) {
      // Экран финального статуса / неподдерживаемого браузера — просто закрыть
      clearCloseTimer();
      setActiveCall(null);
      return;
    }
    try {
      call.hangup(CallErrorCode.UserHangup, false);
    } catch {
      clearCloseTimer();
      setActiveCall(null);
    }
  }, [clearCloseTimer]);

  // Media Session hangup control on desktop when call is connected
  useEffect(() => {
    if (phase !== 'connected') return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.setActionHandler('hangup' as MediaSessionAction, () => {
        hangup();
      });
    } catch {
      // 'hangup' action not supported in this browser
    }
    return () => {
      try {
        navigator.mediaSession.setActionHandler('hangup' as MediaSessionAction, null);
      } catch {
        // ignore
      }
    };
  }, [phase, hangup]);

  const toggleMic = useCallback(async () => {
    const call = callRef.current;
    if (!call || call.callHasEnded()) return;
    const callId = call.callId;
    if (!call.localUsermediaFeed) {
      const next = !(pendingMuteRef.current ?? false);
      pendingMuteRef.current = next;
      patch(callId, { micMuted: next });
      return;
    }
    const next = !call.isMicrophoneMuted();
    patch(callId, { micMuted: next });
    try {
      await call.setMicrophoneMuted(next);
    } catch {
      // ignore — ниже синхронизируем фактическое состояние
    } finally {
      patch(callId, { micMuted: call.isMicrophoneMuted() });
    }
  }, [patch]);

  const toggleScreenshare = useCallback(async () => {
    const call = callRef.current;
    if (!call || call.callHasEnded() || call.state !== CallState.Connected) return;
    if (screenshareBusyRef.current) return;

    const next = !call.isScreensharing();
    if (next && !isScreenShareSupported()) return;

    const callId = call.callId;
    screenshareBusyRef.current = true;
    try {
      const enabled = await call.setScreensharingEnabled(next, { audio: false });
      if (callRef.current !== call || call.callHasEnded()) return;
      if (next && enabled) {
        const stream = call.localScreensharingFeed?.stream ?? call.localScreensharingStream ?? null;
        tuneScreenTrack(stream);
        bindScreenTrackEnded(call, callId, stream);
      } else if (!next) {
        clearScreenTrackListener();
      }
      const active = call.isScreensharing();
      const localScreenStream = active
        ? (call.localScreensharingFeed?.stream ?? call.localScreensharingStream ?? null)
        : null;
      patch(callId, {
        isScreensharing: active,
        localScreenStream,
      });
    } catch {
      if (callRef.current === call && !call.callHasEnded()) {
        const active = call.isScreensharing();
        patch(callId, {
          isScreensharing: active,
          localScreenStream: active
            ? (call.localScreensharingFeed?.stream ?? call.localScreensharingStream ?? null)
            : null,
        });
      }
    } finally {
      screenshareBusyRef.current = false;
    }
  }, [bindScreenTrackEnded, clearScreenTrackListener, patch]);

  return {
    activeCall,
    startCall,
    answer,
    reject,
    hangup,
    toggleMic,
    toggleScreenshare,
    requestAutoAnswer,
  };
}
