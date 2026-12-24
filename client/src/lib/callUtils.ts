/**
 * Чистые функции для звонков (без зависимостей от matrix-js-sdk — значения
 * совпадают со строковыми значениями enum-ов CallState / CallErrorCode SDK).
 */

export type CallPhase =
  | 'incoming'
  | 'calling'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'ended';

export type CallDirectionKind = 'incoming' | 'outgoing';

/**
 * Переводит CallState SDK в фазу интерфейса.
 * `wasConnected` нужен, чтобы отличить первичное соединение от переподключения
 * (SDK возвращает Connected → Connecting при обрыве ICE).
 */
export function mapCallStateToPhase(
  state: string,
  direction: CallDirectionKind,
  wasConnected: boolean,
): CallPhase {
  switch (state) {
    case 'ringing':
      return direction === 'incoming' ? 'incoming' : 'calling';
    case 'fledgling':
    case 'wait_local_media':
    case 'create_offer':
    case 'invite_sent':
      return direction === 'incoming' ? 'connecting' : 'calling';
    case 'create_answer':
      return 'connecting';
    case 'connecting':
      return wasConnected ? 'reconnecting' : 'connecting';
    case 'connected':
      return 'connected';
    case 'ended':
      return 'ended';
    default:
      return 'connecting';
  }
}

/** 00:07, 12:34, 1:02:03 */
export function formatCallDuration(totalMs: number): string {
  const totalSec = Math.max(0, Math.floor(totalMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

/**
 * Гистерезис индикатора «говорит»: включается, если уровень выше порога
 * `onMs` подряд, выключается после `offMs` тишины. Без дрожания рамки.
 */
export class SpeakingHysteresis {
  private speaking = false;
  private aboveSince: number | null = null;
  private belowSince: number | null = null;

  constructor(
    private readonly threshold = 0.14,
    private readonly onMs = 150,
    private readonly offMs = 400,
  ) {}

  update(level: number, now: number): boolean {
    if (level >= this.threshold) {
      this.belowSince = null;
      if (this.aboveSince === null) this.aboveSince = now;
      if (!this.speaking && now - this.aboveSince >= this.onMs) {
        this.speaking = true;
      }
    } else {
      this.aboveSince = null;
      if (this.belowSince === null) this.belowSince = now;
      if (this.speaking && now - this.belowSince >= this.offMs) {
        this.speaking = false;
      }
    }
    return this.speaking;
  }

  reset(): void {
    this.speaking = false;
    this.aboveSince = null;
    this.belowSince = null;
  }
}

/** Уровень 0..1 → число активных сегментов индикатора (0..total). */
export function levelToActiveSegments(level: number, total = 8): number {
  if (!Number.isFinite(level) || level <= 0) return 0;
  const clamped = Math.min(1, level);
  return Math.min(total, Math.ceil(clamped * total));
}

/**
 * RMS-амплитуда (0..1) из time-domain байтов AnalyserNode → «громкость» 0..1
 * с мягкой кривой, чтобы обычная речь заполняла 3–6 сегментов из 8.
 */
export function rmsBytesToLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = ((samples[i] ?? 128) - 128) / 128;
    sumSquares += v * v;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  return Math.min(1, Math.sqrt(rms) * 1.6);
}

export interface CallEndInfo {
  text: string;
  tone: 'neutral' | 'danger';
  hint?: string;
}

const MAX_ERROR_DETAIL_LEN = 90;

function extractErrorDetail(errorMessage?: string | null): string | null {
  if (!errorMessage) return null;
  const stripped = errorMessage
    .replace(/^(?:Failed to send invite|Failed to send answer|Signalling failed)\s*:\s*/i, '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (
    !stripped ||
    stripped === 'undefined' ||
    stripped === 'null' ||
    /^(?:Failed to send invite|Failed to send answer|Signalling failed)$/i.test(stripped)
  ) {
    return null;
  }
  return stripped.length > MAX_ERROR_DETAIL_LEN
    ? `${stripped.slice(0, MAX_ERROR_DETAIL_LEN - 1).trimEnd()}…`
    : stripped;
}

function describeNoUserMediaError(errorMessage?: string | null): CallEndInfo {
  if (!errorMessage) {
    return { text: 'Нет доступа к микрофону', tone: 'danger' };
  }
  if (/NotAllowedError|PermissionDeniedError|Permission dismissed/i.test(errorMessage)) {
    return {
      text: 'Доступ к микрофону запрещён',
      tone: 'danger',
      hint: 'Разрешите микрофон в настройках сайта или окна приложения (⋮ → Сведения о приложении) и позвоните снова',
    };
  }
  if (/NotFoundError|DevicesNotFoundError/i.test(errorMessage)) {
    return {
      text: 'Микрофон не найден',
      tone: 'danger',
      hint: 'Проверьте подключение микрофона и настройки звука системы',
    };
  }
  if (/NotReadableError|TrackStartError|AbortError/i.test(errorMessage)) {
    return {
      text: 'Микрофон занят или недоступен',
      tone: 'danger',
      hint: 'Закройте программы, использующие микрофон, или выберите другое устройство в настройках звука',
    };
  }
  if (/SecurityError|reading 'getUserMedia'|not a function/i.test(errorMessage)) {
    return {
      text: 'Микрофон недоступен на этой странице',
      tone: 'danger',
      hint: 'Для звонков откройте Gaziva по защищённому адресу (HTTPS)',
    };
  }
  return { text: 'Нет доступа к микрофону', tone: 'danger' };
}

/**
 * Финальный статус звонка (держится 1.5 с перед закрытием экрана).
 * `wasConnected` отличает «отклонён» от «завершён».
 */
export function describeCallEnd(
  reason: string | undefined | null,
  endedByRemote: boolean,
  wasConnected: boolean,
  direction: CallDirectionKind,
  errorMessage?: string | null,
): CallEndInfo {
  switch (reason) {
    case 'user_busy':
      return { text: 'Собеседник занят', tone: 'neutral' };
    case 'invite_timeout':
      return {
        text: direction === 'incoming' ? 'Пропущенный звонок' : 'Нет ответа',
        tone: 'neutral',
      };
    case 'no_user_media':
      return describeNoUserMediaError(errorMessage);
    case 'ice_failed':
      return { text: 'Не удалось установить соединение', tone: 'danger' };
    case 'send_invite': {
      const detail = extractErrorDetail(errorMessage);
      return {
        text: 'Не удалось отправить вызов',
        tone: 'danger',
        hint: detail
          ? `Проверьте подключение к сети и попробуйте снова (${detail}; Код: ${reason})`
          : `Проверьте подключение к сети и попробуйте снова (Код: ${reason})`,
      };
    }
    case 'send_answer': {
      const detail = extractErrorDetail(errorMessage);
      return {
        text: 'Не удалось отправить ответ',
        tone: 'danger',
        hint: detail
          ? `Проверьте подключение к сети и попробуйте снова (${detail}; Код: ${reason})`
          : `Проверьте подключение к сети и попробуйте снова (Код: ${reason})`,
      };
    }
    case 'signalling_timeout': {
      const detail = extractErrorDetail(errorMessage);
      return {
        text: 'Сбой связи с сервером',
        tone: 'danger',
        hint: detail
          ? `Сервер не ответил вовремя — попробуйте перезвонить (${detail}; Код: ${reason})`
          : `Сервер не ответил вовремя — попробуйте перезвонить (Код: ${reason})`,
      };
    }
    case 'unknown_devices':
      return {
        text: 'Ошибка шифрования устройств',
        tone: 'danger',
        hint: `Обновите страницу и повторите звонок (Код: ${reason})`,
      };
    case 'create_offer':
    case 'local_offer_failed':
    case 'create_answer':
    case 'set_local_description':
    case 'set_remote_description':
      return {
        text: 'Ошибка WebRTC-соединения',
        tone: 'danger',
        hint: `Не удалось согласовать аудиосессию — попробуйте перезвонить (Код: ${reason})`,
      };
    case 'answered_elsewhere':
      return { text: 'Принят на другом устройстве', tone: 'neutral' };
    case undefined:
    case null:
    case '':
    case 'user_hangup':
    case 'replaced':
      if (!wasConnected && endedByRemote && direction === 'outgoing') {
        return { text: 'Вызов отклонён', tone: 'neutral' };
      }
      if (!wasConnected && endedByRemote && direction === 'incoming') {
        return { text: 'Пропущенный звонок', tone: 'neutral' };
      }
      return { text: 'Звонок завершён', tone: 'neutral' };
    default:
      return {
        text: 'Звонок прерван',
        tone: 'danger',
        ...(reason ? { hint: `Код ошибки: ${reason}` } : {}),
      };
  }
}

export function describeCallPhase(
  phase: CallPhase,
  durationLabel: string | null,
): string {
  switch (phase) {
    case 'incoming':
      return 'Входящий аудиозвонок';
    case 'calling':
      return 'Вызов…';
    case 'connecting':
      return 'Соединение…';
    case 'reconnecting':
      return 'Переподключение…';
    case 'connected':
      return durationLabel ?? '00:00';
    case 'ended':
      return 'Звонок завершён';
  }
}
