import { describe, expect, it } from 'vitest';
import { eventWords } from '@/components/admin/customer-visit/papers/pieces/event-words';

describe('a paper’s history', () => {
  it('never says “Sent”: the app only makes a link and opens another app', () => {
    for (const channel of ['email', 'sms', 'line', 'whatsapp', 'chat', 'copy', 'qr', undefined]) {
      expect(eventWords({ kind: 'sent', channel, to: 'guest@example.com' })).not.toMatch(/\bsent\b/i);
    }
    expect(eventWords({ kind: 'sent', channel: 'email', to: 'guest@example.com' })).toBe('Opened in email, to guest@example.com');
    expect(eventWords({ kind: 'sent', channel: 'copy' })).toBe('Link copied');
  });
});
