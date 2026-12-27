import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CampaignRow, CouponRow, LinkRow } from "convex/shared/marketingTypes";
import { daysAgo, EMAIL } from "./resort";

/** The sample resort's marketing: one villa, two campaigns and the coupons it already has. All invented. */
export const sampleVillas = (): FunctionReturnType<typeof api.marketing.queries.catalog> => [{
  _id: "gproperty-bay" as Id<"properties">, name: "Bay Villa", slug: "bay-villa", status: "active",
  pricePerNight: 450_000, currency: "THB", maxGuests: 4, directDiscountPercent: 0,
}];

export const sampleCampaigns = () => [
  { _id: "gcampaign-low" as Id<"marketingCampaigns">, name: "Low season", status: "active" as const, source: "facebook", medium: "paid-social" },
  { _id: "gcampaign-return" as Id<"marketingCampaigns">, name: "Returning guests", status: "active" as const, source: "email", medium: "newsletter" },
];

/** A published coupon taking `percent` off stays. */
export const sampleCoupon = (code: string, percent: number): CouponRow => {
  const id = `gcoupon-${code.toLowerCase()}` as Id<"coupons">, made = daysAgo(40);
  return {
    _id: id, _creationTime: made, code, status: "active", currentVersion: 1, used: 7, discountGranted: 6_300,
    createdAt: made, updatedAt: made, updatedByEmail: EMAIL,
    rules: { _id: `gcouponversion-${code.toLowerCase()}` as Id<"couponVersions">, _creationTime: made, couponId: id, version: 1, benefit: { kind: "percent", percent: percent * 100 }, scope: "accommodation", createdAt: made, createdByEmail: EMAIL },
  };
};

/** A live link filed under the first campaign, with `opens` visits so far. */
export const sampleLink = (name: string, slug: string, opens: number): LinkRow => {
  const [campaign] = sampleCampaigns(), made = daysAgo(20);
  return {
    _id: `gmarketinglink-${slug}` as Id<"marketingLinks">, _creationTime: made, name, slug, shortUrlPath: `/${slug}`,
    campaignId: campaign!._id, campaignName: campaign!.name, destination: { kind: "booking" }, entry: "link", status: "active",
    opens, createdAt: made, updatedAt: made, updatedByEmail: EMAIL,
  };
};

/** A campaign as the list shows it. */
export const sampleCampaignRow = ({ _id, name, status, source, medium }: ReturnType<typeof sampleCampaigns>[number]): CampaignRow => {
  const made = daysAgo(60);
  return { _id, _creationTime: made, name, status, source, medium, createdAt: made, updatedAt: made, updatedByEmail: EMAIL, linkCount: 1, couponCount: 0, opens: 42, countsCapped: false };
};
