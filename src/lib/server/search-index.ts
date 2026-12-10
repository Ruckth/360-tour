import { defaultLocale, locales, localizeHref } from "@/i18n/routing";
import { siteUrl } from "@/lib/site-url";
import { isSecretPath, SECRET_PATH_PREFIXES } from "@/start-app/guest/secret-route";

/**
 * Secret-link pages (see secret-route.ts), bare and under each locale, spelled out so no wildcard
 * reaches a public page such as /rooms/pay. They also answer with noindex, but a crawler that obeys
 * these rules never sees it: the links must stay out of anything public.
 */
const SECRET_LINK_DISALLOW = SECRET_PATH_PREFIXES.flatMap((prefix) =>
  [prefix, ...locales.filter((locale) => locale !== defaultLocale).map((locale) => `/${locale}${prefix}`)].map((path) => `${path}/`));

export function robotsDocument() {
  return {
    rules: { userAgent: "*", allow: "/", disallow: ["/admin", "/api", "/booking/pay", "/booking/success", "/chat", "/*/booking/pay", "/*/booking/success", "/*/chat", "/sign-in", "/sign-up", "/display", ...SECRET_LINK_DISALLOW] },
    sitemap: `${siteUrl()}/sitemap.xml`,
  };
}

/** `includeFaq`: list /faq only while the owner's `guestFaq` switch is on (the page answers 404 otherwise). */
export function sitemapEntries(slugs: string[], { includeFaq = false }: { includeFaq?: boolean } = {}) {
  const base = siteUrl();
  const paths = ["/", "/experiences", "/services", "/booking", ...(includeFaq ? ["/faq"] : []), ...slugs.map(slug => `/rooms/${slug}`)].filter(path => !isSecretPath(path));
  const localized = paths.flatMap(path => locales.map(locale => ({
    url: `${base}${localizeHref(path, locale)}`,
    changeFrequency: path === "/" ? "weekly" as const : "monthly" as const,
    priority: path === "/" ? 1 : 0.6,
  })));
  return [...localized, ...["/privacy", "/terms"].map(path => ({
    url: `${base}${path}`, changeFrequency: "yearly" as const, priority: 0.3,
  }))];
}
