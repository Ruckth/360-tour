import type { Id } from "convex/_generated/dataModel";
import { api } from "convex/_generated/api";
import { MarketingSectionNav } from "@/components/admin/marketing/MarketingSectionNav";
import { MarketingLinksScreen } from "@/components/admin/marketing/MarketingScreens";
import { listResultsRange } from "convex/shared/marketingResults";
import { resortTodayIso } from "convex/shared/time";
import { answer, createFakeConvex, write } from "../engine/fake-convex";
import { sampleCampaigns, sampleLink, sampleVillas } from "../sample/marketing";
import type { SceneMaker } from "./scene";

/** Marketing › Links & QR as the owner sees it: one link already shared, before the Facebook one is made. */
export const marketingLinks: SceneMaker = () => {
  let links = [sampleLink("LINE messages", "line", 42)];
  const client = createFakeConvex([
    answer(api.marketing.queries.listLinks)(() => links),
    answer(api.marketing.queries.listCampaignOptions)(() => sampleCampaigns()),
    answer(api.marketing.queries.listCoupons)(() => []),
    answer(api.marketing.queries.catalog)(() => sampleVillas()),
    answer(api.marketing.queries.checkSlug)(({ slug }) => ({ ok: true, slug })),
    answer(api.marketing.listResults.listResults)(() => ({ ...listResultsRange(resortTodayIso(Date.now())), truncated: false, ready: true, behind: 0, campaigns: [], links: [], coupons: [] })),
    answer(api.marketing.affiliateOverview.needsDecision)(() => ({ count: 0, more: false })),
  ], [
    write(api.marketing.commands.saveLink.saveLink)(({ name, slug, publish }) => {
      const made = sampleLink(name, slug, 0);
      links = [{ ...made, status: publish ? "active" : "draft" }, ...links];
      return made._id as Id<"marketingLinks">;
    }),
    write(api.marketing.commands.setLinkStatus.setLinkStatus)(({ linkId, status }) => {
      links = links.map((link) => link._id === linkId ? { ...link, status } : link);
      return null;
    }),
  ]);

  return { client, role: "owner", start: "/admin/marketing/links", pages: { "/admin/marketing/links": <MarketingSectionNav><MarketingLinksScreen origin="https://samplebay.example" /></MarketingSectionNav> } };
};
