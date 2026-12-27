/**
 * The phone rules that need no phone library, so a browser page that only recognises or masks a number
 * doesn't download one (in one file with them it would). Server code keeps importing from shared/phone.
 */

/** Search text made only of phone characters ("081.234.5678", "+66 (0)81 234 5678"), with at least one digit. */
export function looksLikePhone(raw: string): boolean {
  const text = raw.trim();
  return /^[+\d\s().-]+$/.test(text) && /\d/.test(text);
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
