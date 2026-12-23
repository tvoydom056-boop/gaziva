import { KnownMembership, type MatrixClient, type Room } from 'matrix-js-sdk';
import { config } from '../config';

function isRoomWithPartner(room: Room, partnerUserId: string): boolean {
  if (!partnerUserId) return false;
  if (room.getMember(partnerUserId)) {
    return true;
  }
  return room.guessDMUserId() === partnerUserId;
}

function getExpectedServerName(myUserId: string | null): string {
  if (myUserId) {
    const colonIdx = myUserId.indexOf(':');
    if (colonIdx !== -1 && colonIdx + 1 < myUserId.length) {
      return myUserId.slice(colonIdx + 1);
    }
  }
  return config.serverName;
}

/**
 * Finds the single 1:1 room with the expected partner.
 * Auto-joins an invite ONLY when it comes from the expected partner (or, when
 * partnerUserId is not configured / matches myUserId in a shared build, the sole
 * direct invite from a user on the same homeserver).
 */
export async function findOrJoinPartnerRoom(
  client: MatrixClient,
  expectedPartnerId = config.partnerUserId,
): Promise<Room | null> {
  const myUserId = client.getUserId();
  const effectivePartnerId =
    expectedPartnerId && expectedPartnerId !== myUserId
      ? expectedPartnerId
      : '';

  const rooms = client.getRooms();
  const joinedRooms = rooms.filter(
    (room) => room.getMyMembership() === KnownMembership.Join,
  );

  if (effectivePartnerId) {
    const existing = joinedRooms.find((room) =>
      isRoomWithPartner(room, effectivePartnerId),
    );
    if (existing) {
      return existing;
    }

    const inviteFromPartner = rooms.find(
      (room) =>
        room.getMyMembership() === KnownMembership.Invite &&
        room.getDMInviter() === effectivePartnerId,
    );
    if (inviteFromPartner) {
      await client.joinRoom(inviteFromPartner.roomId);
      return client.getRoom(inviteFromPartner.roomId) ?? inviteFromPartner;
    }

    return null;
  }

  // Shared production bundle (no fixed partner or configured ID equals current user):
  // pick the sole 1:1 joined room or auto-join the sole same-server DM invite.
  if (joinedRooms.length === 1) {
    return joinedRooms[0] ?? null;
  }

  const twoPersonRoom = joinedRooms.find(
    (room) => room.getJoinedMembers().length <= 2,
  );
  if (twoPersonRoom) {
    return twoPersonRoom;
  }

  const invites = rooms.filter(
    (room) => room.getMyMembership() === KnownMembership.Invite,
  );
  if (invites.length === 1) {
    const soleInvite = invites[0];
    const inviter = soleInvite?.getDMInviter();
    const expectedServer = getExpectedServerName(myUserId);
    if (
      soleInvite &&
      inviter &&
      inviter !== myUserId &&
      inviter.endsWith(`:${expectedServer}`)
    ) {
      await client.joinRoom(soleInvite.roomId);
      return client.getRoom(soleInvite.roomId) ?? soleInvite;
    }
  }

  return null;
}

export function resolvePartnerUserId(
  client: MatrixClient,
  room: Room | null,
  configuredPartnerId = config.partnerUserId,
): string {
  const myUserId = client.getUserId();
  if (configuredPartnerId && configuredPartnerId !== myUserId) {
    return configuredPartnerId;
  }
  if (!room) return '';

  const otherJoined = room
    .getJoinedMembers()
    .find((member) => member.userId !== myUserId);
  if (otherJoined) {
    return otherJoined.userId;
  }

  const otherMember = room
    .getMembers()
    .find((member) => member.userId !== myUserId);
  if (otherMember) {
    return otherMember.userId;
  }

  const guessed = room.guessDMUserId();
  if (guessed && guessed !== myUserId) {
    return guessed;
  }

  return '';
}
