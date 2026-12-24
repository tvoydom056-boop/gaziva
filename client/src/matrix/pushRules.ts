import {
  ConditionKind,
  PushRuleActionName,
  PushRuleKind,
  TweakName,
  type MatrixClient,
  type PushRuleAction,
} from 'matrix-js-sdk';
import { MUTE_FOREVER } from '../lib/notificationPrefs';

export const CALL_RING_EVENT_TYPE = 'ru.gaziva.call.ring' as const;
export const CALL_RING_END_EVENT_TYPE = 'ru.gaziva.call.ring_end' as const;

export const CALL_RING_RULE_ID = 'ru.gaziva.call_ring';
export const CALL_RING_END_RULE_ID = 'ru.gaziva.call_ring_end';
export const MUTE_RULE_PREFIX = 'ru.gaziva.mute.';

export interface ParsedMuteRule {
  ruleId: string;
  roomId: string;
  muteUntil: number;
}

/**
 * Encodes room mute expiry into the push rule_id so no separate account_data is needed.
 * Format: `ru.gaziva.mute.<forever|epochMs>.<roomId>`
 */
export function buildMuteRuleId(roomId: string, muteUntil: number): string {
  const token = muteUntil === MUTE_FOREVER ? 'forever' : String(Math.floor(muteUntil));
  return `${MUTE_RULE_PREFIX}${token}.${roomId}`;
}

export function parseMuteRuleId(ruleId: string): ParsedMuteRule | null {
  if (!ruleId.startsWith(MUTE_RULE_PREFIX)) return null;
  const rest = ruleId.slice(MUTE_RULE_PREFIX.length);
  const dotIdx = rest.indexOf('.');
  if (dotIdx <= 0 || dotIdx + 1 >= rest.length) return null;
  const token = rest.slice(0, dotIdx);
  const roomId = rest.slice(dotIdx + 1);
  if (!roomId) return null;

  if (token === 'forever') {
    return { ruleId, roomId, muteUntil: MUTE_FOREVER };
  }
  const num = Number(token);
  if (!Number.isFinite(num) || num <= 0) return null;
  return { ruleId, roomId, muteUntil: num };
}

async function putOverridePushRule(
  client: MatrixClient,
  ruleId: string,
  body: {
    conditions: Array<{ kind: ConditionKind.EventMatch; key: string; pattern: string }>;
    actions: PushRuleAction[];
  },
  position?: { before?: string; after?: string },
): Promise<void> {
  const token = client.getAccessToken?.();
  const baseUrl = client.getHomeserverUrl?.();

  if (token && baseUrl && (position?.after || position?.before)) {
    const cleanBase = baseUrl.replace(/\/+$/, '');
    const params = new URLSearchParams();
    if (position.after) params.set('after', position.after);
    if (position.before) params.set('before', position.before);
    const url = `${cleanBase}/_matrix/client/v3/pushrules/global/override/${encodeURIComponent(ruleId)}?${params.toString()}`;
    const res = await fetch(url, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
    if (res.ok) return;
    // If positioning target didn't exist yet (404), fall back to plain addPushRule
  }

  await client.addPushRule('global', PushRuleKind.Override, ruleId, {
    conditions: body.conditions,
    actions: body.actions,
  });
}

/**
 * Idempotently registers server-side override push rules for unencrypted call ring signals.
 */
export async function ensureCallPushRules(client: MatrixClient): Promise<void> {
  try {
    await putOverridePushRule(client, CALL_RING_RULE_ID, {
      conditions: [
        {
          kind: ConditionKind.EventMatch,
          key: 'type',
          pattern: CALL_RING_EVENT_TYPE,
        },
      ],
      actions: [
        PushRuleActionName.Notify,
        { set_tweak: TweakName.Sound, value: 'ring' },
      ],
    });
  } catch {
    // Best-effort — offline or older server
  }

  try {
    await putOverridePushRule(
      client,
      CALL_RING_END_RULE_ID,
      {
        conditions: [
          {
            kind: ConditionKind.EventMatch,
            key: 'type',
            pattern: CALL_RING_END_EVENT_TYPE,
          },
        ],
        actions: [
          PushRuleActionName.Notify,
          { set_tweak: TweakName.Sound, value: 'ring_end' },
        ],
      },
      { after: CALL_RING_RULE_ID },
    );
  } catch {
    // Best-effort
  }
}

/**
 * Sets or removes a server-side override mute rule for a room.
 * Positioning relative to `ru.gaziva.call_ring` controls whether calls ring in muted chats.
 */
export async function setServerRoomMute(
  client: MatrixClient,
  roomId: string,
  muteUntil: number | null,
  callsInMutedChats = true,
): Promise<void> {
  try {
    // Remove any previous mute rules for this room
    const rules = await client.getPushRules().catch(() => null);
    const overrides = rules?.global?.override ?? [];
    for (const rule of overrides) {
      const parsed = parseMuteRuleId(rule.rule_id);
      if (parsed && parsed.roomId === roomId) {
        await client
          .deletePushRule('global', PushRuleKind.Override, rule.rule_id)
          .catch(() => {});
      }
    }

    if (muteUntil === null) return;

    const ruleId = buildMuteRuleId(roomId, muteUntil);
    await putOverridePushRule(
      client,
      ruleId,
      {
        conditions: [
          {
            kind: ConditionKind.EventMatch,
            key: 'room_id',
            pattern: roomId,
          },
        ],
        actions: [],
      },
      callsInMutedChats
        ? { after: CALL_RING_END_RULE_ID }
        : { before: CALL_RING_RULE_ID },
    );
  } catch {
    // Best-effort — local mute still applies immediately
  }
}

/**
 * Fetches override push rules, removes expired temporary mutes on the server,
 * and returns the map of currently active server-side mutes `{ [roomId]: muteUntil }`.
 */
export async function syncAndCleanupMutePushRules(
  client: MatrixClient,
  now: number = Date.now(),
): Promise<Record<string, number>> {
  const active: Record<string, number> = {};
  try {
    const rules = await client.getPushRules();
    const overrides = rules?.global?.override ?? [];
    for (const rule of overrides) {
      const parsed = parseMuteRuleId(rule.rule_id);
      if (!parsed) continue;
      if (parsed.muteUntil !== MUTE_FOREVER && parsed.muteUntil <= now) {
        await client
          .deletePushRule('global', PushRuleKind.Override, rule.rule_id)
          .catch(() => {});
      } else {
        active[parsed.roomId] = parsed.muteUntil;
      }
    }
  } catch {
    // Offline or unavailable
  }
  return active;
}
