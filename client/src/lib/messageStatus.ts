export type OutgoingMessageStatus = 'sending' | 'sent' | 'read' | 'failed';

/**
 * Mirrors matrix-js-sdk EventStatus string values without importing SDK in pure unit logic.
 */
export type MatrixEventStatusLike =
  | 'associated'
  | 'not_sent'
  | 'queued'
  | 'encrypting'
  | 'sending'
  | 'sent'
  | 'cancelled'
  | null
  | undefined;

export interface MessageStatusInput {
  isOwn: boolean;
  sdkStatus: MatrixEventStatusLike;
  isReadByPartner: boolean;
}

/**
 * Computes honest delivery status for outgoing messages.
 * Matrix has no "delivered" receipt — only sending, sent (accepted by HS), read, and failed.
 */
export function computeMessageStatus(
  input: MessageStatusInput,
): OutgoingMessageStatus | null {
  if (!input.isOwn) {
    return null;
  }

  switch (input.sdkStatus) {
    case 'not_sent':
    case 'cancelled':
      return 'failed';
    case 'sending':
    case 'encrypting':
    case 'queued':
      return 'sending';
    case 'sent':
    case 'associated':
    case null:
    case undefined:
      return input.isReadByPartner ? 'read' : 'sent';
    default:
      return input.isReadByPartner ? 'read' : 'sent';
  }
}
