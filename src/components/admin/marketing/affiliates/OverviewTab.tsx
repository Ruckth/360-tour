import { api } from "convex/_generated/api";
import { useMutation, useQuery } from "convex/react";
import { useSyncExternalStore } from "react";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { AffiliatesView } from "../AffiliatesView";
import { useMarketingAccess } from "../MarketingAccess";

const noSubscribe = () => () => {};

/**
 * Today's partner list, unchanged. View referrals opens the Review tab for that
 * partner. PR5 replaces this file with the programme overview.
 */
export function OverviewTab() {
  const origin = useSyncExternalStore(noSubscribe, () => window.location.origin, () => "");
  const router = useRouter();
  const { capabilities } = useMarketingAccess();
  const requestedPartner = usePageSearchParams().get("partner");
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const coupons = useQuery(api.marketing.queries.listCoupons, {});
  const properties = useQuery(api.marketing.queries.catalog, {});
  const save = useMutation(api.marketing.commands.saveAffiliate.saveAffiliate);
  const status = useMutation(api.marketing.commands.setAffiliateStatus.setAffiliateStatus);
  const coupon = useMutation(api.marketing.commands.assignCoupon.assignCoupon);
  const saveCampaign = useMutation(api.marketing.commands.saveCampaign.saveCampaign);
  const focusedPartner = partners?.rows.find((row) => row._id === requestedPartner);
  return (
    <AffiliatesView
      origin={origin}
      partners={partners?.rows}
      partial={partners?.partial ?? false}
      portalEnabled={partners?.portalEnabled ?? false}
      campaigns={campaigns}
      coupons={coupons}
      properties={properties}
      canManage={capabilities.partners}
      actions={{ save, status, coupon, saveCampaign: capabilities.draft ? saveCampaign : undefined }}
      focusedPartner={focusedPartner?._id}
      missingPartner={Boolean(requestedPartner && partners && !focusedPartner)}
      selectedPartner={focusedPartner?._id ?? "all"}
      onSelectPartner={(id) => router.replace(`/admin/marketing/affiliates?tab=review&partner=${encodeURIComponent(id)}`, { scroll: false })}
    >
      {() => null}
    </AffiliatesView>
  );
}
