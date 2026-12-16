import { useMutation, useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { PaneHeader } from "@/components/ui/layout/pane-header";
import { SegmentedTabs, tabPanelProps, type SegmentedTab } from "@/components/ui/segmented-tabs";
import { Toast, useToast } from "@/components/ui/toast";
import { usePageSearchParams, useRouter } from "@/platform/navigation";
import { GuestsTab } from "./affiliates/GuestsTab";
import { InvitePartnerSheet } from "./affiliates/InvitePartnerSheet";
import { MediaKitSheet } from "./affiliates/MediaKitSheet";
import { OverviewTab } from "./affiliates/OverviewTab";
import { PayoutsTab } from "./affiliates/PayoutsTab";
import { ReviewTab } from "./affiliates/ReviewTab";
import { SettingsTab } from "./affiliates/SettingsTab";
import { useMarketingAccess } from "./MarketingAccess";

type Tab = "overview" | "review" | "guests" | "payouts" | "settings";
const TABS: readonly SegmentedTab<Tab>[] = [
  { value: "overview", label: "Overview" },
  { value: "review", label: "Review" },
  { value: "guests", label: "Guests" },
  { value: "payouts", label: "Payouts" },
  { value: "settings", label: "Settings" },
];
const isTab = (value: string | null): value is Tab => TABS.some((tab) => tab.value === value);

/**
 * Affiliates screen: Overview / Review / Guests / Payouts / Settings from `?tab=` (Overview by
 * default). Each tab owns its own queries.
 */
export function AffiliatesScreen() {
  const router = useRouter();
  const params = usePageSearchParams();
  const requested = params.get("tab");
  const tab: Tab = isTab(requested) ? requested : "overview";
  const { capabilities } = useMarketingAccess();
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const saveCampaign = useMutation(api.marketing.commands.saveCampaign.saveCampaign);
  const [inviting, setInviting] = useState(false);
  const toast = useToast();
  const canInvite = capabilities.partners && partners?.portalEnabled === true;

  function setTab(next: Tab) {
    // The partner picked on one tab is not a filter on the others.
    const query = new URLSearchParams(params.toString());
    query.delete("partner");
    if (next === "overview") query.delete("tab");
    else query.set("tab", next);
    const search = query.toString();
    router.replace(search ? `/admin/marketing/affiliates?${search}` : "/admin/marketing/affiliates", { scroll: false });
  }

  return (
    <>
      <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-3 px-4 pt-4 sm:px-6">
        <PaneHeader
          level="page"
          title="Affiliates"
          description="Partners who send you guests, the referrals to review, and what they are owed."
          actions={canInvite ? (
            <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
              <UserPlus className="size-4" aria-hidden="true" />
              Invite partner
            </Button>
          ) : null}
        />
        <SegmentedTabs id="affiliates" label="Affiliate sections" tabs={TABS} value={tab} onValueChange={setTab} />
      </div>
      <div {...tabPanelProps("affiliates", tab)} className="min-w-0">
        {tab === "overview" ? <OverviewTab />
          : tab === "review" ? <ReviewTab />
          : tab === "guests" ? <GuestsTab />
          : tab === "payouts" ? <PayoutsTab />
          : <SettingsTab />}
      </div>
      {canInvite ? (
        <InvitePartnerSheet
          open={inviting}
          onOpenChange={setInviting}
          campaigns={campaigns}
          onCreateCampaign={capabilities.draft ? saveCampaign : undefined}
          onInvited={() => toast.show("Invite link ready")}
        />
      ) : null}
      <MediaKitSheet />
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </>
  );
}
