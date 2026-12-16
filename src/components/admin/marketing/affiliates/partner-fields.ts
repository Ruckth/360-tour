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
