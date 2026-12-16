import { PARTNER_LOCALES, type PartnerLocale } from "convex/shared/partnerPayout";

/**
 * The partner portal's language. Thai by default; a signed-in partner's choice is saved
 * on the partner (`locale`) and in this cookie, which the /partners layout reads on the server.
 */
export const PARTNER_LOCALE_COOKIE = "PARTNER_LOCALE";
export { PARTNER_LOCALES, type PartnerLocale };

export const partnerLocaleOf = (value: string | null | undefined): PartnerLocale =>
  (PARTNER_LOCALES as readonly string[]).includes(value ?? "") ? (value as PartnerLocale) : "th";

/** The use-intl locale and the dictionary file for a portal language. */
export const intlLocaleOf = (locale: PartnerLocale) => (locale === "zh" ? "zh-CN" : locale);

export function rememberPartnerLocale(locale: PartnerLocale) {
  document.cookie = `${PARTNER_LOCALE_COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
}

/**
 * An invite token between the join link and the signed-in portal. Kept in this tab only and dropped once
 * claimed, so it never reaches Clerk, the address bar after the join page, or another tab.
 */
const INVITE_KEY = "partnerInvite";

export function rememberPartnerInvite(token: string) {
  try {
    sessionStorage.setItem(INVITE_KEY, token);
  } catch {
    // Storage blocked: the partner can still link by a matching verified email or phone.
  }
}

export function peekPartnerInvite(): string | null {
  try {
    return sessionStorage.getItem(INVITE_KEY);
  } catch {
    return null;
  }
}

export function forgetPartnerInvite() {
  try {
    sessionStorage.removeItem(INVITE_KEY);
  } catch {
    // Nothing kept.
  }
}
