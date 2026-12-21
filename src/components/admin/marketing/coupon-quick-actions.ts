import type { CouponState } from "./marketing-format";
import type { CouponRow, LinkRow } from "./types";

// The quick changes a coupon offers from its list row and its page header, and the list's filters
// in the URL. No React, so the rules are unit-tested (tests/unit/marketing-coupon-quick.test.ts).

export type CouponTab = "all" | CouponState;
const COUPON_TABS: readonly CouponTab[] = ["all", "active", "scheduled", "sold_out", "budget_used", "expired", "paused", "draft", "archived"];
export const ALL_CAMPAIGNS = "all";
export const NO_CAMPAIGN = "none";

export type CouponFilters = { tab: CouponTab; query: string; campaign: string };
export const DEFAULT_COUPON_FILTERS: CouponFilters = { tab: "all", query: "", campaign: ALL_CAMPAIGNS };

/** `?status=active&q=spa&campaign=<id>`: other pages can link to a filtered list. */
export function readCouponFilters(params: URLSearchParams): CouponFilters {
  const campaign = params.get("campaign");
  return {
    tab: COUPON_TABS.find((tab) => tab === params.get("status")) ?? "all",
    query: (params.get("q") ?? "").slice(0, 120),
    campaign: campaign === NO_CAMPAIGN || (campaign && /^[a-z0-9]{32}$/.test(campaign)) ? campaign : ALL_CAMPAIGNS,
  };
}

export function writeCouponFilters(filters: CouponFilters) {
  const params = new URLSearchParams();
  if (filters.tab !== "all") params.set("status", filters.tab);
  if (filters.query) params.set("q", filters.query.slice(0, 120));
  if (filters.campaign !== ALL_CAMPAIGNS) params.set("campaign", filters.campaign);
  return params;
}

/** The link a coupon's QR card uses: a live QR link first, then any live link, then a draft. */
export function couponCardLink(links: readonly LinkRow[]): LinkRow | undefined {
  const rank = (link: LinkRow) => (link.status === "active" ? 0 : link.status === "draft" ? 2 : 9) + (link.entry === "qr" ? 0 : 1);
  return [...links].filter((link) => link.status === "active" || link.status === "draft").sort((a, b) => rank(a) - rank(b))[0];
}

type Capabilities = { draft: boolean; publish: boolean };

export type CouponQuick = {
  /** A live link to copy: a published link that suggests the coupon (a QR link first). */
  liveLink?: LinkRow;
  /** The QR card: a published coupon with a live link, or the rights to make one from the card. */
  qr: boolean;
  pause: boolean;
  resume: boolean;
  /** Extend 7 / 30 days: only a coupon with a close date. */
  extend: boolean;
  /** Its stay window has ended: Extend is shown but off ("Stay dates ended"), as more booking days would sell nothing. */
  stayEnded: boolean;
  /** End today: a live or paused coupon that has opened and closes after today. */
  endToday: boolean;
  duplicate: boolean;
  archive: boolean;
};

/**
 * What a coupon offers, by the same rights as the full editor: pausing and archiving need publish
 * access; extending and ending change the rules, so they need the rights of an edit (a marketer
 * only on drafts); Duplicate needs draft access.
 */
export function couponQuick(coupon: CouponRow, links: readonly LinkRow[], today: string, can: Capabilities): CouponQuick {
  const open = coupon.status !== "archived";
  const editable = open && can.draft && (can.publish || coupon.status === "draft");
  const card = couponCardLink(links.filter((link) => link.couponId === coupon._id));
  const { bookFrom, bookTo, stayTo } = coupon.rules;
  return {
    liveLink: card?.status === "active" ? card : undefined,
    qr: coupon.status === "active" && (card?.status === "active" || (can.draft && can.publish)),
    pause: can.publish && coupon.status === "active",
    resume: can.publish && coupon.status === "paused",
    extend: editable && Boolean(bookTo),
    stayEnded: Boolean(stayTo && stayTo < today),
    endToday: editable && (coupon.status === "active" || coupon.status === "paused") && (!bookFrom || bookFrom <= today) && (!bookTo || bookTo > today),
    duplicate: can.draft,
    archive: can.publish && open,
  };
}

/**
 * The coupons the list asks Net · 30 d for (at most 500, the query's limit; the rest show "—"),
 * as a stable key so the list reads again only when coupons are added or removed. `null` while the
 * list loads; `""` for an empty list, which needs no read at all.
 */
export function couponNetKey(coupons: readonly Pick<CouponRow, "_id">[] | undefined): string | null {
  return coupons ? coupons.map((coupon) => coupon._id).sort().slice(0, 500).join(",") : null;
}
