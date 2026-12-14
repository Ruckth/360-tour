import { expect, it } from 'vitest';
import { normalizeWhatsAppPhone } from './whatsapp';

it('normalizes WhatsApp phones to 6–15 digits without a leading +', () => {
  expect(normalizeWhatsAppPhone('+66812345678')).toBe('66812345678');
  expect(normalizeWhatsAppPhone(' 66812345678 ')).toBe('66812345678');
  expect(normalizeWhatsAppPhone('123456')).toBe('123456');
  expect(normalizeWhatsAppPhone('12345')).toBeUndefined();
  expect(normalizeWhatsAppPhone('1234567890123456')).toBeUndefined();
  expect(normalizeWhatsAppPhone('+66 81 234 5678')).toBeUndefined();
  expect(normalizeWhatsAppPhone('wa-bsuid-1')).toBeUndefined();
  expect(normalizeWhatsAppPhone(undefined)).toBeUndefined();
});
