import { useCallback, useEffect, useState } from 'react';
import {
  UserEvent,
  type MatrixClient,
  type Room,
  type User,
} from 'matrix-js-sdk';
import { CryptoEvent } from 'matrix-js-sdk/lib/crypto-api';
import { formatDateLabel, formatMessageTime } from '../lib/groupByDate';
import {
  approvePartnerIdentity,
  getPartnerIdentityState,
  type PartnerIdentityState,
} from '../matrix/crypto';

export interface PartnerInfo {
  userId: string;
  displayName: string;
  isOnline: boolean;
  statusText: string;
  identity: PartnerIdentityState;
  approveIdentity: () => Promise<void>;
}

function formatPartnerName(
  client: MatrixClient | null,
  room: Room | null,
  partnerUserId: string | null,
): string {
  if (!partnerUserId) return 'Собеседник';
  const member = room?.getMember(partnerUserId);
  if (member?.rawDisplayName && member.rawDisplayName !== partnerUserId) {
    return member.rawDisplayName;
  }
  const user = client?.getUser(partnerUserId);
  if (user?.displayName && user.displayName !== partnerUserId) {
    return user.displayName;
  }
  const localpart = partnerUserId.replace(/^@/, '').split(':')[0];
  return localpart || partnerUserId;
}

export function formatPresenceStatus(user: User | null): { isOnline: boolean; statusText: string } {
  if (!user) {
    return { isOnline: false, statusText: 'был(а) недавно' };
  }
  if (user.currentlyActive || user.presence === 'online') {
    return { isOnline: true, statusText: 'в сети' };
  }
  const lastActiveTs = user.getLastActiveTs();
  if (lastActiveTs && lastActiveTs > 0) {
    const dayLabel = formatDateLabel(lastActiveTs);
    const timeLabel = formatMessageTime(lastActiveTs);
    if (dayLabel === 'Сегодня') {
      return { isOnline: false, statusText: `был(а) в ${timeLabel}` };
    }
    if (dayLabel === 'Вчера') {
      return { isOnline: false, statusText: `был(а) вчера в ${timeLabel}` };
    }
    return { isOnline: false, statusText: `был(а) ${dayLabel}` };
  }
  return { isOnline: false, statusText: 'был(а) недавно' };
}

export function usePartner(
  client: MatrixClient | null,
  room: Room | null,
  partnerUserId: string | null,
): PartnerInfo {
  const [displayName, setDisplayName] = useState(() =>
    formatPartnerName(client, room, partnerUserId),
  );
  const [presence, setPresence] = useState<{ isOnline: boolean; statusText: string }>(() =>
    formatPresenceStatus(client && partnerUserId ? client.getUser(partnerUserId) : null),
  );
  const [identity, setIdentity] = useState<PartnerIdentityState>({
    needsApproval: false,
    wasPreviouslyVerified: false,
    isVerified: false,
  });

  const refreshIdentity = useCallback(async () => {
    if (!client || !partnerUserId) return;
    try {
      const next = await getPartnerIdentityState(client, partnerUserId);
      setIdentity(next);
    } catch {
      // ignore transient crypto check error
    }
  }, [client, partnerUserId]);

  useEffect(() => {
    if (!client || !partnerUserId) return;

    const refreshPresence = () => {
      setDisplayName(formatPartnerName(client, room, partnerUserId));
      setPresence(formatPresenceStatus(client.getUser(partnerUserId)));
    };

    refreshPresence();
    void refreshIdentity();

    const onUserUpdate = (_event: unknown, user: User) => {
      if (user.userId === partnerUserId) {
        refreshPresence();
      }
    };

    const onTrustChanged = (changedUserId: string) => {
      if (changedUserId === partnerUserId) {
        void refreshIdentity();
      }
    };

    const onDevicesUpdated = (userIds: string[]) => {
      if (userIds.includes(partnerUserId)) {
        void refreshIdentity();
      }
    };

    const onKeysChanged = () => {
      void refreshIdentity();
    };

    client.on(UserEvent.Presence, onUserUpdate);
    client.on(UserEvent.CurrentlyActive, onUserUpdate);
    client.on(UserEvent.LastPresenceTs, onUserUpdate);
    client.on(UserEvent.DisplayName, onUserUpdate);
    client.on(CryptoEvent.UserTrustStatusChanged, onTrustChanged);
    client.on(CryptoEvent.DevicesUpdated, onDevicesUpdated);
    client.on(CryptoEvent.KeysChanged, onKeysChanged);

    return () => {
      client.off(UserEvent.Presence, onUserUpdate);
      client.off(UserEvent.CurrentlyActive, onUserUpdate);
      client.off(UserEvent.LastPresenceTs, onUserUpdate);
      client.off(UserEvent.DisplayName, onUserUpdate);
      client.off(CryptoEvent.UserTrustStatusChanged, onTrustChanged);
      client.off(CryptoEvent.DevicesUpdated, onDevicesUpdated);
      client.off(CryptoEvent.KeysChanged, onKeysChanged);
    };
  }, [client, room, partnerUserId, refreshIdentity]);

  const approveIdentity = useCallback(async () => {
    if (!client || !partnerUserId) return;
    await approvePartnerIdentity(client, partnerUserId);
    await refreshIdentity();
  }, [client, partnerUserId, refreshIdentity]);

  return {
    userId: partnerUserId ?? '',
    displayName,
    isOnline: presence.isOnline,
    statusText: presence.statusText,
    identity,
    approveIdentity,
  };
}
