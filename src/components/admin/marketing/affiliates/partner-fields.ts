import type { PartnerLocale, PartnerType } from "convex/shared/partnerPayout";

/** "Anna Spa & Co." → "anna-spa-co": a permanent link name that follows the partner name. */
export function partnerSlug(name: string) {
  return name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, 30)
    .replace(/-+$/, "");
}

/** Default partner types used before custom programme types are configured. */
export const PARTNER_TYPE_LABELS: Record<PartnerType, string> = { driver: "Driver", desk: "Tour desk", creator: "Creator", agency: "Agency" };
export const PARTNER_LOCALE_LABELS: Record<PartnerLocale, string> = { th: "Thai", en: "English", zh: "Chinese" };

/**
 * Partner search on the Overview: every word must match the partner's name, link name (`anna`,
 * `/r/anna`) or one of its codes, ignoring case and accents. An empty search matches everyone.
 */
export function matchesPartner(partner: { name: string; slug: string; coupons: readonly { code: string }[] }, search: string) {
  const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const haystack = fold([partner.name, partner.slug, `/r/${partner.slug}`, ...partner.coupons.map((coupon) => coupon.code)].join(" "));
  return fold(search).split(/\s+/).filter(Boolean).every((word) => haystack.includes(word));
}
