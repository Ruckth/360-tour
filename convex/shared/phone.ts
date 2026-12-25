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

/**
 * The one E.164 a stored or typed phone stands for (Thailand when no country is given), with
 * spacing and punctuation ignored; undefined when it can't be read as one number. Digit-form
 * lookups only find candidates: two phones are the same person's only when these agree.
 */
export function canonicalPhone(value: string | undefined): string | undefined {
  const text = asciiPhoneText(value ?? "").trim();
  if (!text) return undefined;
  return normalizeGuestPhone(text) ?? normalizeGuestPhone(text.replace(/[\s().-]/g, ""));
}

/**
 * Unicode dashes (U+2010–2015, minus U+2212) and spaces (no-break, U+2000–200B, narrow no-break,
 * ideographic) as ASCII, so "081‑234‑5678" typed with non-breaking hyphens reads as a phone. Every
 * character keeps its place.
 */
export function asciiPhoneText(value: string): string {
  return value.replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[\u00A0\u2000-\u200B\u202F\u3000]/g, " ");
}

/**
 * The canonical E.164 of a field that is wholly a phone number, for identity checks: free text
 * that only contains a number ("Do not use 0812345678") is not a phone and confirms nobody.
 */
export function identityPhone(value: string | undefined): string | undefined {
  const trimmed = asciiPhoneText(value ?? "").trim();
  return looksLikePhone(trimmed) ? canonicalPhone(trimmed) : undefined;
}

/**
 * "+66 …5678": an identity phone's country code and last four digits, for comparing two numbers
 * without showing either. When four digits are the whole national number (+690 3101), the
 * country code is left out, so the hint never spells out a full number.
 */
export function phoneHint(value: string | undefined): string | null {
  const e164 = identityPhone(value);
  const parsed = e164 ? parsePhoneNumberFromString(e164) : undefined;
  if (!e164 || !parsed) return null;
  return parsed.nationalNumber.length <= 4 ? `…${e164.slice(-4)}` : `+${parsed.countryCallingCode} …${e164.slice(-4)}`;
}

/** Search text made only of phone characters ("081.234.5678", "+66 (0)81 234 5678"), with at least one digit. */
export function looksLikePhone(raw: string): boolean {
  const text = raw.trim();
  return /^[+\d\s().-]+$/.test(text) && /\d/.test(text);
}

/** The last 4 digits a profile is found by in "phone ends 4821" search (customers.phoneLast4); none below 4. */
export function phoneLast4(digits: string | undefined): string | undefined {
  return digits && digits.length >= 4 ? digits.slice(-4) : undefined;
}

/**
 * The digits of a typed phone ending: 4 to 6 digits, optionally spaced or dashed, and nothing else
 * (no `+`, brackets or dots, which start a full number). Null for anything else; longer numbers keep
 * the exact full-phone lookup.
 */
export function phoneEndingQuery(raw: string): string | null {
  const text = raw.trim();
  if (!/^\d[\d\s-]*$/.test(text)) return null;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 4 && digits.length <= 6 ? digits : null;
}

/** Thai numbers are stored in every common shape: 0…, 66…, 0066…, and with the "(0)" kept (660…, 00660…). */
const THAI_PREFIXES = ["0", "66", "0066", "660", "00660"];
const THAI_NUMBER = /^(?:00660|0066|660|66|0)([1-9]\d{7,8})$/;

/**
 * The stored-digit forms a typed phone can match. Profiles keep the digits as typed (no data migration),
 * so any Thai shape ("081.234.5678", "+66 81 234 5678", "0066 81…", "+66 (0)81…") finds the others, and
 * any recognized international number matches its `+`, `00` and bare country-code forms both ways
 * ("+44 20 7946 0958", "0044 20 7946 0958", "44 20 7946 0958"). Empty below four digits.
 */
export function phoneLookupDigits(raw: string): string[] {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 4) return [];
  const forms = new Set([digits]);
  // Bare country-code digits typed with spaces ("44 20 7946 0958") are recognized from the digits alone.
  const international = (normalizeGuestPhone(raw) ?? normalizeGuestPhone(digits))?.slice(1);
  if (international) {
    forms.add(international);
    forms.add(`00${international}`);
  }
  const national = THAI_NUMBER.exec(international ?? "")?.[1] ?? THAI_NUMBER.exec(digits)?.[1];
  if (national) for (const prefix of THAI_PREFIXES) forms.add(prefix + national);
  return [...forms];
}

/**
 * Every stored digit form a number can be saved in, for checking that no other profile has it: the
 * lookup forms (phoneLookupDigits) plus an international number written with its trunk zero kept
 * after the country code ("+44 (0)20 7946 0958" is stored as 4402079460958).
 */
export function phoneMatchDigits(raw: string): string[] {
  const forms = new Set(phoneLookupDigits(raw));
  const parsed = parsePhoneNumberFromString(canonicalPhone(raw) ?? "");
  if (parsed && !parsed.nationalNumber.startsWith("0")) {
    forms.add(`${parsed.countryCallingCode}0${parsed.nationalNumber}`);
    forms.add(`00${parsed.countryCallingCode}0${parsed.nationalNumber}`);
  }
  return [...forms];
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
