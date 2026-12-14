import { INSTAGRAM_TEXT_BYTE_LIMIT, splitUtf8Text, utf8ByteLength } from './richMessages';

export const MAX_ADMIN_REPLY_LENGTH = 1000;
/** Desk replies use a UUID request id; for LINE it is also the push retry key. */
export const REPLY_REQUEST_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export { INSTAGRAM_TEXT_BYTE_LIMIT };

export function splitInstagramStaffReply(content: string): string[] {
  return splitUtf8Text(content, INSTAGRAM_TEXT_BYTE_LIMIT);
}

/**
 * Desk composer counter guidance. Instagram enforces a 1,000-byte UTF-8 limit per message
 * (Thai characters take 3 bytes each), so longer replies are split cleanly across parts.
 */
export function adminReplyCounterText(
  channel: 'web' | 'line' | 'facebook' | 'whatsapp' | 'instagram' | 'email' | 'sms',
  draft: string,
): string | null {
  if (channel === 'instagram') {
    const bytes = utf8ByteLength(draft);
    if (bytes > INSTAGRAM_TEXT_BYTE_LIMIT) {
      const parts = splitInstagramStaffReply(draft).length;
      return `${bytes.toLocaleString('en-US')} UTF-8 bytes · sends as ${parts} Instagram messages`;
    }
    if (bytes >= INSTAGRAM_TEXT_BYTE_LIMIT - 150) {
      return `${bytes.toLocaleString('en-US')} of ${INSTAGRAM_TEXT_BYTE_LIMIT.toLocaleString('en-US')} UTF-8 bytes`;
    }
  }
  if (draft.length >= MAX_ADMIN_REPLY_LENGTH - 100) {
    return `${draft.length} of ${MAX_ADMIN_REPLY_LENGTH.toLocaleString('en-US')} characters`;
  }
  return null;
}
