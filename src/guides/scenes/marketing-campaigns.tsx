import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import { MarketingCampaignsScreen } from "@/components/admin/marketing/MarketingScreens";
import { listResultsRange } from "convex/shared/marketingResults";
import type { ReportSpend } from "convex/shared/marketingReport";
import { resortTodayIso } from "convex/shared/time";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { sampleCampaignRow, sampleCampaigns } from "../sample/marketing";
import type { SceneMaker } from "./scene";

/** Marketing › Campaigns as the owner sees it: two campaigns, with one bill already put on the first. */
export const marketingCampaigns: SceneMaker = () => {
  const [low] = sampleCampaigns();
  let spend: ReportSpend[] = [{ id: "gspend-first" as Id<"marketingSpend">, campaignId: low!._id, amount: 180_000, from: "2026-12-01", to: "2026-12-07" }];
  const client = createFakeConvex([
    answer(api.marketing.queries.listCampaignOptions)(() => sampleCampaigns()),
    answer(api.marketing.queries.listCampaigns)(({ campaignIds }) => sampleCampaigns().filter(({ _id }) => campaignIds?.includes(_id) ?? true).map(sampleCampaignRow)),
    answer(api.marketing.queries.listLinks)(() => []),
    answer(api.marketing.queries.listCampaignCoupons)(() => []),
    answer(api.marketing.report.listSpend)(({ campaignId }) => spend.filter((entry) => entry.campaignId === campaignId)),
    answer(api.marketing.listResults.listResults)(() => ({ ...listResultsRange(resortTodayIso(Date.now())), truncated: false, ready: true, behind: 0, campaigns: [], links: [], coupons: [] })),
    answer(api.marketing.affiliateOverview.needsDecision)(() => ({ count: 0, more: false })),
  ], [
    write(api.marketing.report.saveSpend)(({ id, ...entry }) => {
      const saved = { ...entry, id: id ?? ("gspend-new" as Id<"marketingSpend">) };
      spend = id ? spend.map((row) => row.id === id ? saved : row) : [saved, ...spend];
      return saved.id;
    }),
  ]);

  return { client, role: "owner", start: "/admin/marketing/campaigns", pages: { "/admin/marketing/campaigns": <MarketingSectionNav><MarketingCampaignsScreen /></MarketingSectionNav> } };
};
