import { afterEach, describe, expect, it } from 'vitest';
import {
  CALL_PREFS_STORAGE_KEY,
  DEFAULT_CALL_PREFS,
  getCallPrefs,
  loadCallPrefs,
  parseCallPrefs,
  resetCallPrefsCacheForTests,
  saveCallPrefs,
  subscribeCallPrefs,
  updateCallPrefs,
} from '../../src/lib/callPrefs';
import {
  describeCallEnd,
  describeCallPhase,
  formatCallDuration,
  levelToActiveSegments,
  mapCallStateToPhase,
  rmsBytesToLevel,
  SpeakingHysteresis,
} from '../../src/lib/callUtils';

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
    data,
  };
}

describe('callPrefs', () => {
  afterEach(() => resetCallPrefsCacheForTests());

  it('returns defaults for empty, broken or non-object JSON', () => {
    expect(parseCallPrefs(null)).toEqual(DEFAULT_CALL_PREFS);
    expect(parseCallPrefs('{not json')).toEqual(DEFAULT_CALL_PREFS);
    expect(parseCallPrefs('42')).toEqual(DEFAULT_CALL_PREFS);
    expect(DEFAULT_CALL_PREFS.noiseSuppression).toBe(true);
    expect(DEFAULT_CALL_PREFS.joinMuted).toBe(false);
  });

  it('keeps valid fields and replaces invalid types with defaults', () => {
    const parsed = parseCallPrefs(
      JSON.stringify({
        micDeviceId: 'mic-1',
        speakerDeviceId: 123,
        ringtoneDeviceId: 'out-2',
        joinMuted: 'yes',
        noiseSuppression: false,
      }),
    );
    expect(parsed).toEqual({
      micDeviceId: 'mic-1',
      speakerDeviceId: '',
      ringtoneDeviceId: 'out-2',
      joinMuted: false,
      noiseSuppression: false,
    });
  });

  it('round-trips through storage', () => {
    const storage = memoryStorage();
    const prefs = { ...DEFAULT_CALL_PREFS, micDeviceId: 'abc', joinMuted: true };
    saveCallPrefs(prefs, storage);
    expect(storage.data.has(CALL_PREFS_STORAGE_KEY)).toBe(true);
    expect(loadCallPrefs(storage)).toEqual(prefs);
  });

  it('store notifies subscribers and returns a new object on update', () => {
    const before = getCallPrefs();
    let calls = 0;
    const unsubscribe = subscribeCallPrefs(() => {
      calls += 1;
    });
    const after = updateCallPrefs({ joinMuted: true });
    expect(calls).toBe(1);
    expect(after).not.toBe(before);
    expect(getCallPrefs().joinMuted).toBe(true);
    unsubscribe();
    updateCallPrefs({ joinMuted: false });
    expect(calls).toBe(1);
  });
});

describe('callUtils', () => {
  it('maps SDK call states to UI phases', () => {
    expect(mapCallStateToPhase('ringing', 'incoming', false)).toBe('incoming');
    expect(mapCallStateToPhase('invite_sent', 'outgoing', false)).toBe('calling');
    expect(mapCallStateToPhase('wait_local_media', 'outgoing', false)).toBe('calling');
    expect(mapCallStateToPhase('create_answer', 'incoming', false)).toBe('connecting');
    expect(mapCallStateToPhase('connecting', 'outgoing', false)).toBe('connecting');
    expect(mapCallStateToPhase('connecting', 'outgoing', true)).toBe('reconnecting');
    expect(mapCallStateToPhase('connected', 'incoming', false)).toBe('connected');
    expect(mapCallStateToPhase('ended', 'incoming', true)).toBe('ended');
  });

  it('formats call duration as mm:ss and h:mm:ss', () => {
    expect(formatCallDuration(0)).toBe('00:00');
    expect(formatCallDuration(7_400)).toBe('00:07');
    expect(formatCallDuration(754_000)).toBe('12:34');
    expect(formatCallDuration(3_723_000)).toBe('1:02:03');
    expect(formatCallDuration(-5)).toBe('00:00');
  });

  it('converts level to 0..8 meter segments', () => {
    expect(levelToActiveSegments(0)).toBe(0);
    expect(levelToActiveSegments(Number.NaN)).toBe(0);
    expect(levelToActiveSegments(0.01)).toBe(1);
    expect(levelToActiveSegments(0.5)).toBe(4);
    expect(levelToActiveSegments(3)).toBe(8);
  });

  it('computes silence as zero level and loud signal as high level', () => {
    expect(rmsBytesToLevel(new Uint8Array(64).fill(128))).toBe(0);
    const loud = new Uint8Array(64).map((_, i) => (i % 2 === 0 ? 255 : 0));
    expect(rmsBytesToLevel(loud)).toBe(1);
    expect(rmsBytesToLevel([])).toBe(0);
  });

  it('speaking hysteresis: on after 150ms above threshold, off after 400ms below', () => {
    const det = new SpeakingHysteresis(0.1, 150, 400);
    expect(det.update(0.5, 0)).toBe(false);
    expect(det.update(0.5, 100)).toBe(false);
    expect(det.update(0.5, 160)).toBe(true);
    expect(det.update(0.0, 200)).toBe(true);
    expect(det.update(0.5, 300)).toBe(true); // короткая пауза не гасит рамку
    expect(det.update(0.0, 400)).toBe(true);
    expect(det.update(0.0, 799)).toBe(true);
    expect(det.update(0.0, 800)).toBe(false);
  });

  it('describes call end per contract', () => {
    expect(describeCallEnd('user_hangup', true, false, 'outgoing').text).toBe('Вызов отклонён');
    expect(describeCallEnd(undefined, true, false, 'incoming').text).toBe('Пропущенный звонок');
    expect(describeCallEnd('user_hangup', true, true, 'outgoing').text).toBe('Звонок завершён');
    expect(describeCallEnd('user_hangup', false, true, 'incoming').text).toBe('Звонок завершён');
    expect(describeCallEnd('invite_timeout', false, false, 'outgoing').text).toBe('Нет ответа');
    expect(describeCallEnd('invite_timeout', true, false, 'incoming').text).toBe('Пропущенный звонок');
    const noMic = describeCallEnd('no_user_media', false, false, 'outgoing');
    expect(noMic).toEqual({ text: 'Нет доступа к микрофону', tone: 'danger' });
    const denied = describeCallEnd(
      'no_user_media',
      false,
      false,
      'outgoing',
      "Couldn't start capturing media: NotAllowedError: Permission denied",
    );
    expect(denied.text).toBe('Доступ к микрофону запрещён');
    expect(denied.hint).toContain('Сведения о приложении');
    const notFound = describeCallEnd(
      'no_user_media',
      false,
      false,
      'outgoing',
      "Couldn't start capturing media: NotFoundError: Requested device not found",
    );
    expect(notFound.text).toBe('Микрофон не найден');
    expect(notFound.hint).toBeTruthy();
    const busyMic = describeCallEnd(
      'no_user_media',
      false,
      false,
      'outgoing',
      "Couldn't start capturing media: NotReadableError: Could not start audio source",
    );
    expect(busyMic.text).toBe('Микрофон занят или недоступен');
    expect(busyMic.hint).toBeTruthy();
    expect(describeCallEnd('user_busy', true, false, 'outgoing').text).toBe('Собеседник занят');
    const unknown = describeCallEnd('something_new', true, true, 'incoming');
    expect(unknown.text).toBe('Звонок прерван');
    expect(unknown.tone).toBe('danger');
    expect(unknown.hint).toBe('Код ошибки: something_new');
  });

  it('describes specific signalling, crypto and WebRTC error codes with diagnostic hints', () => {
    const sendInvite = describeCallEnd('send_invite', false, false, 'outgoing');
    expect(sendInvite.text).toBe('Не удалось отправить вызов');
    expect(sendInvite.tone).toBe('danger');
    expect(sendInvite.hint).toContain('Код: send_invite');

    const sendAnswer = describeCallEnd('send_answer', false, false, 'incoming');
    expect(sendAnswer.text).toBe('Не удалось отправить ответ');
    expect(sendAnswer.tone).toBe('danger');
    expect(sendAnswer.hint).toContain('Код: send_answer');

    const sigTimeout = describeCallEnd('signalling_timeout', false, false, 'outgoing');
    expect(sigTimeout.text).toBe('Сбой связи с сервером');
    expect(sigTimeout.tone).toBe('danger');
    expect(sigTimeout.hint).toContain('Код: signalling_timeout');

    const unknownDevices = describeCallEnd('unknown_devices', false, false, 'outgoing');
    expect(unknownDevices.text).toBe('Ошибка шифрования устройств');
    expect(unknownDevices.tone).toBe('danger');
    expect(unknownDevices.hint).toContain('Код: unknown_devices');

    for (const code of [
      'create_offer',
      'local_offer_failed',
      'create_answer',
      'set_local_description',
      'set_remote_description',
    ]) {
      const webrtcErr = describeCallEnd(code, false, false, 'outgoing');
      expect(webrtcErr.text).toBe('Ошибка WebRTC-соединения');
      expect(webrtcErr.tone).toBe('danger');
      expect(webrtcErr.hint).toContain(`Код: ${code}`);
    }
  });

  it('includes sanitized diagnostic detail in hint when errorMessage is present for signalling errors', () => {
    const detailed = describeCallEnd(
      'send_invite',
      false,
      false,
      'outgoing',
      'Failed to send invite: Error: Event blocked by other events not yet sent',
    );
    expect(detailed.text).toBe('Не удалось отправить вызов');
    expect(detailed.tone).toBe('danger');
    expect(detailed.hint).toContain('Error: Event blocked by other events not yet sent');
    expect(detailed.hint).toContain('Код: send_invite');
    expect(detailed.hint).not.toContain('Failed to send invite:');

    const longMsg = `Failed to send answer: ${'A'.repeat(140)}`;
    const truncated = describeCallEnd('send_answer', false, false, 'incoming', longMsg);
    expect(truncated.text).toBe('Не удалось отправить ответ');
    expect(truncated.hint).toContain('Код: send_answer');
    expect(truncated.hint).toContain('…');
    expect(truncated.hint).not.toContain('A'.repeat(95));

    const sigErr = describeCallEnd(
      'signalling_timeout',
      false,
      false,
      'outgoing',
      'Signalling failed: TypeError: Failed to fetch',
    );
    expect(sigErr.text).toBe('Сбой связи с сервером');
    expect(sigErr.hint).toContain('TypeError: Failed to fetch');
    expect(sigErr.hint).toContain('Код: signalling_timeout');
  });

  it('describes phases with exact contract texts', () => {
    expect(describeCallPhase('calling', null)).toBe('Вызов…');
    expect(describeCallPhase('connecting', null)).toBe('Соединение…');
    expect(describeCallPhase('reconnecting', null)).toBe('Переподключение…');
    expect(describeCallPhase('connected', null)).toBe('00:00');
    expect(describeCallPhase('connected', '03:21')).toBe('03:21');
  });
});
