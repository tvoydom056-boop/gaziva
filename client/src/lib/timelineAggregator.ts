import type { EncryptedFile } from 'matrix-js-sdk/lib/@types/media';
import {
  computeMessageStatus,
  type MatrixEventStatusLike,
  type OutgoingMessageStatus,
} from './messageStatus';

export type MessageKind =
  | 'text'
  | 'image'
  | 'file'
  | 'voice'
  | 'call'
  | 'deleted'
  | 'undecryptable';

export type CallRecordOutcome =
  | 'answered'
  | 'missed'
  | 'declined'
  | 'cancelled'
  | 'no_answer'
  | 'busy'
  | 'failed'
  | 'answered_elsewhere';

export interface CallRecordMeta {
  callId: string;
  direction: 'incoming' | 'outgoing';
  outcome: CallRecordOutcome;
  startedAt: number;
  durationMs: number | null;
}

export interface ReactionSummary {
  key: string;
  count: number;
  reactedByMe: boolean;
  myReactionEventId: string | null;
}

export interface ReplyPreview {
  eventId: string;
  senderId: string;
  senderName: string;
  body: string;
  kind: MessageKind;
}

export interface MediaAttachmentMeta {
  file?: EncryptedFile;
  /** Preview-only direct data/blob URL for dev harness */
  previewUrl?: string;
  mimeType: string;
  size?: number;
  width?: number;
  height?: number;
  filename?: string;
  durationMs?: number;
  waveform?: number[];
}

export interface TranscriptData {
  text: string;
  language?: string;
}

export interface TimelineMessage {
  id: string;
  senderId: string;
  senderName?: string;
  kind: MessageKind;
  body: string;
  timestamp: number;
  isOwn: boolean;
  status: OutgoingMessageStatus | null;
  isUndecryptable: boolean;
  isDeleted?: boolean;
  edited?: boolean;
  isSilent?: boolean;
  isForwarded?: boolean;
  forwardedFrom?: string;
  mentions?: string[];
  reactions?: ReactionSummary[];
  replyTo?: ReplyPreview | null;
  media?: MediaAttachmentMeta;
  transcript?: TranscriptData | null;
  call?: CallRecordMeta;
}

export interface TimelineEventLike {
  id: string;
  type: string;
  senderId: string;
  timestamp: number;
  content: Record<string, unknown>;
  isRedacted: boolean;
  isDecryptionFailure: boolean;
  sdkStatus?: MatrixEventStatusLike;
}

export interface AggregateContext {
  myUserId: string;
  resolveSenderName?: (userId: string) => string;
  isEventReadByOthers?: (eventId: string) => boolean;
  /** Optional clock override for deterministic call-timeout evaluation in tests */
  now?: number;
}

export const QUICK_REACTIONS = ['❤️', '🔥', '😂', '👍', '👀', '🎉'] as const;

function fallbackSenderName(userId: string): string {
  if (!userId) return 'Участник';
  const stripped = userId.replace(/^@/, '');
  return stripped.split(':')[0] || stripped;
}

function getRelatesTo(
  content: Record<string, unknown>,
): Record<string, unknown> | null {
  const rel = content['m.relates_to'];
  if (typeof rel === 'object' && rel !== null) {
    return rel as Record<string, unknown>;
  }
  return null;
}

function extractEncryptedFile(raw: unknown): EncryptedFile | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.url === 'string' &&
    typeof obj.iv === 'string' &&
    typeof obj.v === 'string' &&
    typeof obj.key === 'object' &&
    obj.key !== null &&
    typeof obj.hashes === 'object' &&
    obj.hashes !== null
  ) {
    return obj as unknown as EncryptedFile;
  }
  return undefined;
}

function extractWaveform(content: Record<string, unknown>): number[] | undefined {
  const msc1767 = content['org.matrix.msc1767.audio'];
  if (typeof msc1767 === 'object' && msc1767 !== null) {
    const rawWave = (msc1767 as { waveform?: unknown }).waveform;
    if (Array.isArray(rawWave) && rawWave.length > 0) {
      const nums = rawWave
        .map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))
        .filter((v) => v >= 0);
      if (nums.length > 0) return nums;
    }
  }
  return undefined;
}

function extractDurationMs(content: Record<string, unknown>): number | undefined {
  const msc1767 = content['org.matrix.msc1767.audio'];
  if (typeof msc1767 === 'object' && msc1767 !== null) {
    const d = (msc1767 as { duration?: unknown }).duration;
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) return d;
  }
  const info = content.info;
  if (typeof info === 'object' && info !== null) {
    const d = (info as { duration?: unknown }).duration;
    if (typeof d === 'number' && Number.isFinite(d) && d > 0) return d;
  }
  return undefined;
}

function previewSummaryForMessage(msg: TimelineMessage): string {
  if (msg.isDeleted || msg.kind === 'deleted') return 'Сообщение удалено';
  if (msg.isUndecryptable || msg.kind === 'undecryptable') {
    return 'Зашифрованное сообщение';
  }
  if (msg.kind === 'call') return `📞 ${msg.body}`;
  if (msg.kind === 'image') return msg.body && msg.body !== msg.media?.filename ? `📷 ${msg.body}` : '📷 Фото';
  if (msg.kind === 'voice') {
    return msg.transcript?.text ? `🎤 ${msg.transcript.text}` : '🎤 Голосовое сообщение';
  }
  if (msg.kind === 'file') return `📎 ${msg.media?.filename || msg.body || 'Файл'}`;
  return msg.body;
}

export function formatCallRecordLabel(call: CallRecordMeta): string {
  switch (call.outcome) {
    case 'answered':
      return call.direction === 'incoming'
        ? 'Входящий звонок'
        : 'Исходящий звонок';
    case 'missed':
      return 'Пропущенный звонок';
    case 'declined':
      return 'Звонок отклонён';
    case 'cancelled':
      return 'Отменённый звонок';
    case 'no_answer':
      return 'Нет ответа';
    case 'busy':
      return 'Абонент занят';
    case 'failed':
      return 'Сбой звонка';
    case 'answered_elsewhere':
      return 'Принят на другом устройстве';
  }
}

export function formatCallRecordDuration(durationMs: number | null): string {
  if (durationMs === null || !Number.isFinite(durationMs) || durationMs <= 0) {
    return '';
  }
  const totalSec = Math.max(1, Math.round(durationMs / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  if (hours > 0) {
    return `${hours} ч ${mins} мин`;
  }
  if (mins > 0) {
    return secs > 0 ? `${mins} мин ${secs} с` : `${mins} мин`;
  }
  return `${secs} с`;
}

interface RawCallGroup {
  callId: string;
  invite?: TimelineEventLike;
  answer?: TimelineEventLike;
  reject?: TimelineEventLike;
  hangup?: TimelineEventLike;
  selectAnswer?: TimelineEventLike;
}

function buildCallRecord(
  group: RawCallGroup,
  myUserId: string,
  now: number,
): CallRecordMeta | null {
  const invite = group.invite;
  if (!invite) return null;

  const direction: 'incoming' | 'outgoing' =
    invite.senderId === myUserId ? 'outgoing' : 'incoming';
  const startedAt = invite.timestamp;
  const rawLifetime = invite.content.lifetime;
  const lifetimeMs =
    typeof rawLifetime === 'number' && Number.isFinite(rawLifetime) && rawLifetime > 0
      ? rawLifetime
      : 60_000;

  if (group.answer) {
    const durationMs =
      group.hangup && group.hangup.timestamp >= group.answer.timestamp
        ? group.hangup.timestamp - group.answer.timestamp
        : null;
    return {
      callId: group.callId,
      direction,
      outcome: 'answered',
      startedAt,
      durationMs,
    };
  }

  const hangupReason =
    typeof group.hangup?.content.reason === 'string'
      ? group.hangup.content.reason
      : null;

  if (hangupReason === 'answered_elsewhere') {
    return {
      callId: group.callId,
      direction,
      outcome: 'answered_elsewhere',
      startedAt,
      durationMs: null,
    };
  }

  if (hangupReason === 'user_busy') {
    return {
      callId: group.callId,
      direction,
      outcome: 'busy',
      startedAt,
      durationMs: null,
    };
  }

  if (hangupReason === 'ice_failed' || hangupReason === 'ice_timeout') {
    return {
      callId: group.callId,
      direction,
      outcome: 'failed',
      startedAt,
      durationMs: null,
    };
  }

  if (group.reject) {
    return {
      callId: group.callId,
      direction,
      outcome: 'declined',
      startedAt,
      durationMs: null,
    };
  }

  if (group.hangup) {
    if (hangupReason === 'invite_timeout') {
      return {
        callId: group.callId,
        direction,
        outcome: direction === 'incoming' ? 'missed' : 'no_answer',
        startedAt,
        durationMs: null,
      };
    }
    const hangupByCaller = group.hangup.senderId === invite.senderId;
    if (hangupByCaller) {
      return {
        callId: group.callId,
        direction,
        outcome: direction === 'incoming' ? 'missed' : 'cancelled',
        startedAt,
        durationMs: null,
      };
    }
    return {
      callId: group.callId,
      direction,
      outcome: 'declined',
      startedAt,
      durationMs: null,
    };
  }

  // Only invite exists: render as missed / no_answer once lifetime expires
  if (now - startedAt > lifetimeMs) {
    return {
      callId: group.callId,
      direction,
      outcome: direction === 'incoming' ? 'missed' : 'no_answer',
      startedAt,
      durationMs: null,
    };
  }

  return null;
}

/**
 * Pure aggregator for Matrix room timeline events:
 * - Applies `m.replace` edits (`m.new_content`, marks `edited: true`, no duplicate bubbles, only same sender)
 * - Aggregates `m.reaction` (`m.annotation`, ignores redacted reactions, tracks `myReactionEventId`)
 * - Attaches `ru.gaziva.transcript` (`m.reference`) to voice messages without mutating audio fields
 * - Resolves `m.in_reply_to` quotes with fallback «Сообщение недоступно»
 * - Marks redacted room messages as «Сообщение удалено»
 */
export function aggregateTimelineEvents(
  events: readonly TimelineEventLike[],
  context: AggregateContext,
): TimelineMessage[] {
  const resolveName = context.resolveSenderName ?? fallbackSenderName;

  // Pass 1: Collect edits, reactions, transcripts, and call events
  const editsByTarget = new Map<
    string,
    { senderId: string; body: string; timestamp: number }
  >();
  // targetId -> emoji -> Map<senderId, reactionEventId>
  const reactionsByTarget = new Map<string, Map<string, Map<string, string>>>();
  const transcriptsByTarget = new Map<string, TranscriptData>();
  const callsById = new Map<string, RawCallGroup>();
  const now = context.now ?? Date.now();

  for (const ev of events) {
    if (ev.isRedacted || ev.isDecryptionFailure) continue;

    // 1.0 Call signaling events (`m.call.*`, ignoring candidates/negotiate)
    if (
      ev.type === 'm.call.invite' ||
      ev.type === 'm.call.answer' ||
      ev.type === 'm.call.hangup' ||
      ev.type === 'm.call.reject' ||
      ev.type === 'm.call.select_answer'
    ) {
      const callId =
        typeof ev.content.call_id === 'string' ? ev.content.call_id : '';
      if (!callId) continue;
      let group = callsById.get(callId);
      if (!group) {
        group = { callId };
        callsById.set(callId, group);
      }
      if (ev.type === 'm.call.invite' && !group.invite) {
        group.invite = ev;
      } else if (ev.type === 'm.call.answer' && !group.answer) {
        group.answer = ev;
      } else if (ev.type === 'm.call.reject' && !group.reject) {
        group.reject = ev;
      } else if (ev.type === 'm.call.select_answer' && !group.selectAnswer) {
        group.selectAnswer = ev;
      } else if (ev.type === 'm.call.hangup') {
        if (!group.hangup || ev.timestamp >= group.hangup.timestamp) {
          group.hangup = ev;
        }
      }
      continue;
    }

    // 1a. Reactions (`m.reaction` with `m.annotation`)
    if (ev.type === 'm.reaction') {
      const rel = getRelatesTo(ev.content);
      if (
        rel &&
        rel.rel_type === 'm.annotation' &&
        typeof rel.event_id === 'string' &&
        typeof rel.key === 'string' &&
        rel.key.trim().length > 0
      ) {
        const targetId = rel.event_id;
        const emoji = rel.key;
        let emojiMap = reactionsByTarget.get(targetId);
        if (!emojiMap) {
          emojiMap = new Map();
          reactionsByTarget.set(targetId, emojiMap);
        }
        let senderMap = emojiMap.get(emoji);
        if (!senderMap) {
          senderMap = new Map();
          emojiMap.set(emoji, senderMap);
        }
        senderMap.set(ev.senderId, ev.id);
      }
      continue;
    }

    // 1b. Transcripts (`ru.gaziva.transcript` with `m.reference`)
    if (ev.type === 'ru.gaziva.transcript') {
      const rel = getRelatesTo(ev.content);
      const text =
        typeof ev.content.text === 'string' ? ev.content.text.trim() : '';
      const language =
        typeof ev.content.language === 'string' ? ev.content.language : undefined;
      if (
        rel &&
        rel.rel_type === 'm.reference' &&
        typeof rel.event_id === 'string' &&
        text.length > 0
      ) {
        transcriptsByTarget.set(rel.event_id, { text, language });
      }
      continue;
    }

    // 1c. Edits (`m.room.message` with `m.replace` + `m.new_content`)
    if (ev.type === 'm.room.message') {
      const rel = getRelatesTo(ev.content);
      if (
        rel &&
        rel.rel_type === 'm.replace' &&
        typeof rel.event_id === 'string'
      ) {
        const newContent = ev.content['m.new_content'];
        const newBody =
          typeof newContent === 'object' &&
          newContent !== null &&
          typeof (newContent as { body?: unknown }).body === 'string'
            ? (newContent as { body: string }).body
            : typeof ev.content.body === 'string'
              ? ev.content.body.replace(/^\*\s+/, '')
              : '';
        if (newBody) {
          const prevEdit = editsByTarget.get(rel.event_id);
          if (!prevEdit || ev.timestamp >= prevEdit.timestamp) {
            editsByTarget.set(rel.event_id, {
              senderId: ev.senderId,
              body: newBody,
              timestamp: ev.timestamp,
            });
          }
        }
      }
    }
  }

  // Pass 2: Build primary timeline messages
  const messages: TimelineMessage[] = [];
  const messageById = new Map<string, TimelineMessage>();
  const replyTargets = new Map<string, string>();

  const emittedCallIds = new Set<string>();

  for (const ev of events) {
    // Emit call history record at the position of its m.call.invite
    if (ev.type === 'm.call.invite' && !ev.isRedacted && !ev.isDecryptionFailure) {
      const callId =
        typeof ev.content.call_id === 'string' ? ev.content.call_id : '';
      if (callId && !emittedCallIds.has(callId)) {
        const group = callsById.get(callId);
        if (group && group.invite?.id === ev.id) {
          const record = buildCallRecord(group, context.myUserId, now);
          if (record) {
            emittedCallIds.add(callId);
            const callMsg: TimelineMessage = {
              id: ev.id,
              senderId: ev.senderId,
              senderName: resolveName(ev.senderId),
              kind: 'call',
              body: formatCallRecordLabel(record),
              timestamp: record.startedAt,
              isOwn: record.direction === 'outgoing',
              status: null,
              isUndecryptable: false,
              call: record,
            };
            messages.push(callMsg);
            messageById.set(ev.id, callMsg);
          }
        }
      }
      continue;
    }

    // Only render message or encrypted events (not reactions/transcripts/edits/state)
    const isEncryptedType = ev.type === 'm.room.encrypted';
    const isMessageType = ev.type === 'm.room.message';

    if (!isMessageType && !isEncryptedType) {
      continue;
    }

    // Skip m.replace child events (already applied to target)
    if (isMessageType && !ev.isRedacted && !ev.isDecryptionFailure) {
      const rel = getRelatesTo(ev.content);
      if (rel?.rel_type === 'm.replace') {
        continue;
      }
    }

    const isOwn = ev.senderId === context.myUserId;
    const senderName = resolveName(ev.senderId);
    const isReadByPartner = Boolean(
      isOwn &&
        !ev.id.startsWith('~') &&
        context.isEventReadByOthers?.(ev.id),
    );
    const status = computeMessageStatus({
      isOwn,
      sdkStatus: ev.sdkStatus,
      isReadByPartner,
    });

    if (ev.isRedacted) {
      const deletedMsg: TimelineMessage = {
        id: ev.id,
        senderId: ev.senderId,
        senderName,
        kind: 'deleted',
        body: 'Сообщение удалено',
        timestamp: ev.timestamp,
        isOwn,
        status: null,
        isUndecryptable: false,
        isDeleted: true,
        reactions: [],
      };
      messages.push(deletedMsg);
      messageById.set(ev.id, deletedMsg);
      continue;
    }

    if (ev.isDecryptionFailure || isEncryptedType) {
      const undecryptable: TimelineMessage = {
        id: ev.id,
        senderId: ev.senderId,
        senderName,
        kind: 'undecryptable',
        body: '',
        timestamp: ev.timestamp,
        isOwn,
        status,
        isUndecryptable: true,
        reactions: [],
      };
      messages.push(undecryptable);
      messageById.set(ev.id, undecryptable);
      continue;
    }

    const msgtype =
      typeof ev.content.msgtype === 'string' ? ev.content.msgtype : 'm.text';
    const rawBody = typeof ev.content.body === 'string' ? ev.content.body : '';
    const info =
      typeof ev.content.info === 'object' && ev.content.info !== null
        ? (ev.content.info as Record<string, unknown>)
        : {};
    const encryptedFile = extractEncryptedFile(ev.content.file);

    // Track reply target if present
    const rel = getRelatesTo(ev.content);
    const inReplyTo =
      rel && typeof rel['m.in_reply_to'] === 'object' && rel['m.in_reply_to'] !== null
        ? (rel['m.in_reply_to'] as { event_id?: unknown }).event_id
        : undefined;
    if (typeof inReplyTo === 'string' && inReplyTo.length > 0) {
      replyTargets.set(ev.id, inReplyTo);
    }

    let kind: MessageKind = 'text';
    let body = rawBody;
    let edited = false;
    let media: MediaAttachmentMeta | undefined;
    let transcript: TranscriptData | null = null;

    const isVoice =
      msgtype === 'm.audio' ||
      ev.content['org.matrix.msc3245.voice'] !== undefined;

    if (msgtype === 'm.image') {
      kind = 'image';
      media = {
        file: encryptedFile,
        mimeType:
          typeof info.mimetype === 'string' ? info.mimetype : 'image/jpeg',
        size: typeof info.size === 'number' ? info.size : undefined,
        width: typeof info.w === 'number' ? info.w : undefined,
        height: typeof info.h === 'number' ? info.h : undefined,
        filename:
          typeof ev.content.filename === 'string'
            ? ev.content.filename
            : rawBody || 'photo.jpg',
      };
    } else if (isVoice) {
      kind = 'voice';
      media = {
        file: encryptedFile,
        mimeType:
          typeof info.mimetype === 'string' ? info.mimetype : 'audio/webm',
        size: typeof info.size === 'number' ? info.size : undefined,
        durationMs: extractDurationMs(ev.content),
        waveform: extractWaveform(ev.content),
      };
      transcript = transcriptsByTarget.get(ev.id) ?? null;
    } else if (msgtype === 'm.file') {
      kind = 'file';
      media = {
        file: encryptedFile,
        mimeType:
          typeof info.mimetype === 'string'
            ? info.mimetype
            : 'application/octet-stream',
        size: typeof info.size === 'number' ? info.size : undefined,
        filename:
          typeof ev.content.filename === 'string'
            ? ev.content.filename
            : rawBody || 'Файл',
      };
    } else {
      // Text / notice / emote
      if (!rawBody) {
        continue;
      }
      const edit = editsByTarget.get(ev.id);
      // Security: only accept edits authored by the original sender
      if (edit && edit.senderId === ev.senderId) {
        body = edit.body;
        edited = true;
      }
    }

    // Build reactions summary
    const reactionSummaries: ReactionSummary[] = [];
    const emojiMap = reactionsByTarget.get(ev.id);
    if (emojiMap) {
      for (const [emoji, senderMap] of emojiMap.entries()) {
        if (senderMap.size === 0) continue;
        const myReactionEventId = senderMap.get(context.myUserId) ?? null;
        reactionSummaries.push({
          key: emoji,
          count: senderMap.size,
          reactedByMe: myReactionEventId !== null,
          myReactionEventId,
        });
      }
    }

    const rawMentions = ev.content['m.mentions'] as
      | { user_ids?: unknown }
      | undefined;
    const mentions = Array.isArray(rawMentions?.user_ids)
      ? rawMentions.user_ids.filter((u): u is string => typeof u === 'string')
      : undefined;
    const isSilent = ev.content['ru.gaziva.silent'] === true;
    const forwardedFrom =
      typeof ev.content['ru.gaziva.forwarded_from'] === 'string'
        ? (ev.content['ru.gaziva.forwarded_from'] as string)
        : undefined;
    const isForwarded =
      ev.content['ru.gaziva.forwarded'] === true || Boolean(forwardedFrom);

    const msg: TimelineMessage = {
      id: ev.id,
      senderId: ev.senderId,
      senderName,
      kind,
      body,
      timestamp: ev.timestamp,
      isOwn,
      status,
      isUndecryptable: false,
      edited,
      isSilent: isSilent || undefined,
      isForwarded: isForwarded || undefined,
      forwardedFrom,
      mentions: mentions && mentions.length > 0 ? mentions : undefined,
      reactions: reactionSummaries,
      media,
      transcript,
    };

    messages.push(msg);
    messageById.set(ev.id, msg);
  }

  // Pass 3: Resolve reply previews
  for (const msg of messages) {
    const targetId = replyTargets.get(msg.id);
    if (!targetId) continue;

    const target = messageById.get(targetId);
    if (target) {
      msg.replyTo = {
        eventId: target.id,
        senderId: target.senderId,
        senderName: target.senderName ?? resolveName(target.senderId),
        body: previewSummaryForMessage(target),
        kind: target.kind,
      };
    } else {
      msg.replyTo = {
        eventId: targetId,
        senderId: '',
        senderName: 'Сообщение',
        body: 'Сообщение недоступно',
        kind: 'text',
      };
    }
  }

  return messages;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

/**
 * Safely splits text into plain React highlight segments without raw HTML injection.
 */
export function splitHighlightParts(
  text: string,
  query: string,
): HighlightSegment[] {
  const trimmed = query.trim();
  if (!trimmed || !text) {
    return [{ text, match: false }];
  }

  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const segments: HighlightSegment[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const idx = lowerText.indexOf(lowerQuery, cursor);
    if (idx === -1) {
      segments.push({ text: text.slice(cursor), match: false });
      break;
    }
    if (idx > cursor) {
      segments.push({ text: text.slice(cursor, idx), match: false });
    }
    segments.push({
      text: text.slice(idx, idx + trimmed.length),
      match: true,
    });
    cursor = idx + trimmed.length;
  }

  return segments.length > 0 ? segments : [{ text, match: false }];
}

/**
 * Returns IDs of messages matching `query` (case-insensitive substring match over body,
 * filename, or voice transcript).
 */
export function findMatchingMessageIds(
  messages: readonly TimelineMessage[],
  query: string,
): string[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];

  const matches: string[] = [];
  for (const msg of messages) {
    if (msg.isDeleted || msg.isUndecryptable) continue;
    const haystack = [
      msg.body,
      msg.media?.filename ?? '',
      msg.transcript?.text ?? '',
    ]
      .join('\n')
      .toLowerCase();
    if (haystack.includes(trimmed)) {
      matches.push(msg.id);
    }
  }
  return matches;
}
