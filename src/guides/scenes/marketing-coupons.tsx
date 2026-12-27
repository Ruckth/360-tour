import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import type { ReactNode } from "react";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import { MarketingCouponScreen, MarketingCouponsScreen } from "@/components/admin/marketing/MarketingScreens";
import { listResultsRange } from "convex/shared/marketingResults";
import { resortTodayIso } from "convex/shared/time";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { sampleCampaigns, sampleCoupon, sampleVillas } from "../sample/marketing";
import type { SceneMaker } from "./scene";

/** Marketing › Coupons as the owner sees it: one coupon running, before the summer one is made. */
const page = (screen: ReactNode) => <MarketingSectionNav>{screen}</MarketingSectionNav>;

export const marketingCoupons: SceneMaker = () => {
  let coupons = [sampleCoupon("WELCOME10", 10)];
  const made = "gcoupon-summer15" as Id<"coupons">;
  const client = createFakeConvex([
    answer(api.marketing.queries.listCoupons)(() => coupons),
    answer(api.marketing.queries.listLinks)(() => []),
    answer(api.marketing.queries.listCampaignOptions)(() => sampleCampaigns()),
    answer(api.marketing.queries.catalog)(() => sampleVillas()),
    answer(api.marketing.queries.couponScopeOptions)(() => ({ branches: [] })),
    answer(api.marketing.queries.getCoupon)(({ couponId }) => {
      const found = coupons.find((coupon) => coupon._id === couponId);
      return found ? { ...found, versions: [found.rules], links: [], redemptions: [] } : null;
    }),
    answer(api.marketing.report.couponRefusals)(() => ({ since: resortTodayIso(Date.now()), total: 0, byProblem: [], bySurface: [] })),
    answer(api.marketing.listResults.listResults)(() => ({ ...listResultsRange(resortTodayIso(Date.now())), truncated: false, ready: true, behind: 0, campaigns: [], links: [], coupons: [] })),
    answer(api.marketing.affiliateOverview.needsDecision)(() => ({ count: 0, more: false })),
  ], [
    write(api.marketing.commands.saveCoupon.saveCoupon)(({ code, benefit }) => {
      coupons = [{ ...sampleCoupon(code, benefit.kind === "percent" ? benefit.percent / 100 : 0), _id: made, status: "draft", used: 0, discountGranted: 0 }, ...coupons];
      return { couponId: made, version: 1 };
    }),
    write(api.marketing.commands.setCouponStatus.setCouponStatus)(({ couponId, status }) => {
      coupons = coupons.map((coupon) => coupon._id === couponId ? { ...coupon, status } : coupon);
      return null;
    }),
  ]);

  return {
    client, role: "owner", start: "/admin/marketing/coupons",
    pages: {
      "/admin/marketing/coupons": page(<MarketingCouponsScreen />),
      "/admin/marketing/coupons/new": page(<MarketingCouponScreen couponId="new" />),
      [`/admin/marketing/coupons/${made}`]: page(<MarketingCouponScreen couponId={made} />),
    },
  };
};
