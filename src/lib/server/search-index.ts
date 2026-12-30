import { defaultLocale, locales, localizeHref } from "@/i18n/routing";
import { isUploadedPhoto } from "@/lib/link-preview";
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

/** The date the privacy and terms pages state (`Legal.lastUpdated`); change the two together. */
export const LEGAL_UPDATED = "2026-12-08";

export type SitemapVilla = { slug: string; images: string[]; changedAt: number | null };

/**
 * `includeFaq`: list /faq only while the owner's `guestFaq` switch is on (the page answers 404 otherwise).
 * `villas`: adds each villa's last-changed date and uploaded photos. Without them a villa is listed by its
 * address alone; no date is made up for a page whose change we don't record.
 */
export function sitemapEntries(slugs: string[], { includeFaq = false, villas = [] }: { includeFaq?: boolean; villas?: SitemapVilla[] } = {}) {
  const base = siteUrl();
  const bySlug = new Map(villas.map((villa) => [villa.slug, villa]));
  const villaFacts = (slug: string) => {
    const villa = bySlug.get(slug);
    const images = villa?.images.filter(isUploadedPhoto).slice(0, 10);
    return {
      ...(villa?.changedAt ? { lastModified: new Date(villa.changedAt).toISOString().slice(0, 10) } : {}),
      ...(images?.length ? { images } : {}),
    };
  };
  const pages = [
    ...["/", "/experiences", "/services", "/booking", ...(includeFaq ? ["/faq"] : [])].map((path) => ({
      path, changeFrequency: path === "/" ? "weekly" as const : "monthly" as const, priority: path === "/" ? 1 : 0.6, facts: {},
    })),
    ...slugs.map((slug) => ({ path: `/rooms/${slug}`, changeFrequency: "monthly" as const, priority: 0.6, facts: villaFacts(slug) })),
    ...["/privacy", "/terms"].map((path) => ({ path, changeFrequency: "yearly" as const, priority: 0.3, facts: { lastModified: LEGAL_UPDATED } })),
  ].filter(({ path }) => !isSecretPath(path));
  return pages.flatMap(({ path, changeFrequency, priority, facts }) => locales.map((locale) => ({
    url: `${base}${localizeHref(path, locale)}`, changeFrequency, priority,
    ...(facts as { lastModified?: string; images?: string[] }),
  })));
}
