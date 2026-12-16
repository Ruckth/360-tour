import { defaultLocale, isLocale, type Locale } from "@/i18n/routing";

export function pathLocale(pathname: string): Locale {
  const first = pathname.split("/")[1];
  return isLocale(first) ? first : defaultLocale;
}

/**
 * `<html lang>`. A /partners page speaks the partner portal's language, which its layout loader decides
 * (Thai by default, then the partner's choice); every other page keeps the guest locale.
 */
export function documentLang(matches: readonly { routeId: string; loaderData?: unknown }[], guestLocale: Locale | undefined): string {
  const portal = matches.find((match) => match.routeId === "/partners")?.loaderData;
  const lang = portal && typeof portal === "object" && "lang" in portal ? portal.lang : undefined;
  return typeof lang === "string" ? lang : guestLocale ?? defaultLocale;
}
