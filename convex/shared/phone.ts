import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";

/** E.164 for recognizable contacts; undefined for ambiguous stored text the host must check. */
export function normalizeGuestPhone(value: string): string | undefined {
  const trimmed = value.trim();
  const explicit = trimmed.startsWith("+") || trimmed.startsWith("00");
  const input = trimmed.startsWith("00") ? `+${trimmed.slice(2)}` : trimmed;
  const parsed = parsePhoneNumberFromString(input, explicit ? undefined : "TH");
  if (parsed?.ext) return undefined;
  if (parsed && (explicit ? parsed.isPossible() : parsed.isValid())) return parsed.number;
  // Historic WhatsApp contacts are stored as international digits without '+'.
  if (/^[1-9]\d{9,14}$/.test(trimmed)) {
    const international = parsePhoneNumberFromString(`+${trimmed}`);
    if (international?.isValid()) return international.number;
  }
  return undefined;
}

/** Optional customer contact, using the same Thai/local and international rules as guest input. */
export function customerPhoneError(value: string | undefined): string | undefined {
  if (!value?.trim()) return undefined;
  // Historic international digits may also be entered with spaces or punctuation, without '+'.
  const compact = value.replace(/[\s().-]/g, "");
  // The phone parser can extract numbers from prose; a contact field must be the whole number.
  if (!/^\+?\d+$/.test(compact)) return "Enter a valid phone number. Include the country code for numbers outside Thailand.";
  const international = /^[1-9]\d{9,14}$/.test(compact) ? parsePhoneNumberFromString(`+${compact}`) : undefined;
  if (normalizeGuestPhone(compact) || international?.isPossible()) return undefined;
  return "Enter a valid phone number. Include the country code for numbers outside Thailand.";
}

/**
 * Booking guest input. A leading `+` or `00` is parsed on its own, independent of the country the
 * guest picked; national digits use that country. Only a valid number yields E.164 (the stored
 * contract). `country` is what the digits themselves identify, never inferred from a shared calling
 * code alone (`+1` stays ambiguous until the number names its region).
 */
export function parseGuestPhoneInput(text: string, country: CountryCode): { e164?: string; country?: CountryCode } {
  const trimmed = text.trim();
  if (!trimmed || !/^\+?[\d\s().-]+$/.test(trimmed)) return {};
  const explicit = trimmed.startsWith("+") || trimmed.startsWith("00");
  const parsed = parsePhoneNumberFromString(explicit ? `+${trimmed.replace(/^(\+|00)/, "")}` : trimmed, explicit ? undefined : country);
  if (!parsed || parsed.ext) return {};
  return parsed.isValid() ? { e164: parsed.number, country: parsed.country } : { country: parsed.country };
}

/** What a list or header may show of a contact: the last four phone digits or a masked email. Copy lives in the app. */
export type MaskedContact = { kind: "phone"; last4: string } | { kind: "email"; masked: string } | { kind: "phoneOnFile" } | { kind: "none" };

export function maskContact(phone: string | undefined, email: string | undefined): MaskedContact {
  const digits = phone?.replace(/\D/g, "") ?? "";
  if (digits.length >= 4) return { kind: "phone", last4: digits.slice(-4) };
  const at = email?.lastIndexOf("@") ?? -1;
  if (email && at >= 0) return { kind: "email", masked: `${email.slice(0, Math.min(at, 1))}***${email.slice(at)}` };
  return phone?.trim() ? { kind: "phoneOnFile" } : { kind: "none" };
}
