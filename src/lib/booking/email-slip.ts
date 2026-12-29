import { isValidEmail } from "./booking";

/** The mail services guests mistype, and the real ones a letter away from them that must be left alone. */
const COMMON = ["gmail.com", "hotmail.com", "outlook.com", "yahoo.com", "icloud.com"];
const REAL = new Set([...COMMON, "mail.com", "ymail.com", "email.com"]);

/** One letter missing, extra or wrong, or two neighbours swapped. */
function oneSlip(typed: string, meant: string) {
  let start = 0;
  while (start < meant.length && typed[start] === meant[start]) start++;
  const [a, b] = [typed.slice(start), meant.slice(start)];
  return a.slice(1) === b || a === b.slice(1) || a.slice(1) === b.slice(1) || (a[0] === b[1] && a[1] === b[0] && a.slice(2) === b.slice(2));
}

/**
 * The address a mistyped domain was probably meant to be ("gmail.con", "gmial.com"), or null. Only a
 * question for the guest, never a refusal. While they are still typing (`done` false), a domain that
 * may yet become the right one ("gmail.co") isn't asked about.
 */
export function emailSlip(typed: string, done: boolean): { domain: string; email: string } | null {
  const text = typed.trim();
  if (!isValidEmail(text)) return null;
  const at = text.lastIndexOf("@") + 1;
  const domain = text.slice(at).toLowerCase();
  if (REAL.has(domain) || (!done && COMMON.some((name) => name.startsWith(domain)))) return null;
  // No country or service has these endings.
  const ending = domain.replace(/\.(con|cmo|ocm|vom|xom)$/, ".com");
  const meant = COMMON.find((name) => name === ending || oneSlip(ending, name)) ?? ending;
  return meant === domain ? null : { domain: meant, email: text.slice(0, at) + meant };
}
