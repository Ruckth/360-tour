import { isLocale } from "@/i18n/routing";
import { requestLanguage } from "./locale-preference";
import { sharedPathname } from "./shared-pages";

/**
 * Remembers the language of a shared page opened by its own address (`/th/...`), as the server does for
 * every other page (site-redirect.server.ts): only when it differs from the saved choice, or from the
 * browser's language when none is saved.
 */
export function rememberPageLocale(pathname: string) {
  const locale = pathname.split("/")[1] ?? "";
  if (!isLocale(locale) || !sharedPathname(pathname)) return;
  const saved = /(?:^|;\s*)NEXT_LOCALE=([^;]*)/.exec(document.cookie)?.[1];
  if (locale === (saved ?? requestLanguage(navigator.languages.join(",")))) return;
  document.cookie = `NEXT_LOCALE=${locale}; path=/; SameSite=Lax`;
}
