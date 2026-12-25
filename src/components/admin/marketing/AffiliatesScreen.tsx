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
import { MediaKitButton, MediaKitSheet } from "./affiliates/MediaKitSheet";
import { ADD_PARTNER_HREF, OverviewTab } from "./affiliates/OverviewTab";
import { PayoutsTab } from "./affiliates/PayoutsTab";
import { monthLabel, plural, resortMonth } from "./affiliates/programme-copy";
import { CountBadge, useNeedsDecision } from "./affiliates/ReviewCountBadge";
import { ReviewTab } from "./affiliates/ReviewTab";
import { SettingsTab } from "./affiliates/SettingsTab";
import { SalesOnly, useMarketingAccess } from "./MarketingAccess";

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
  return <SalesOnly><Affiliates /></SalesOnly>;
}

function Affiliates() {
  const router = useRouter();
  const params = usePageSearchParams();
  const requested = params.get("tab");
  const tab: Tab = isTab(requested) ? requested : "overview";
  const { capabilities } = useMarketingAccess();
  const partners = useQuery(api.marketing.affiliates.listAffiliates, {});
  const campaigns = useQuery(api.marketing.queries.listCampaignOptions, {});
  const saveCampaign = useMutation(api.marketing.commands.saveCampaign.saveCampaign);
  // The month in a line, and the programme's partner types for invites.
  const overview = useQuery(api.marketing.affiliateOverview.overview, { month: resortMonth() });
  const programme = useQuery(api.marketing.program.current, {});
  const [inviting, setInviting] = useState(false);
  const toast = useToast();
  // Inviting partners and the media kit only apply while partner sign-in is on, to partner managers.
  const managesPortal = capabilities.partners && partners?.portalEnabled === true;
  // The Review tab carries the count of referrals that wait for a decision.
  const decisions = useNeedsDecision();
  const tabs = TABS.map((item) => item.value === "review" && decisions
    ? { ...item, label: <>{item.label}<CountBadge count={decisions.count} more={decisions.more} /></> }
    : item);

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
          description={overview?.enabled
            ? `${monthLabel(overview.month)} · ${plural(overview.partners, "partner")} · ${plural(overview.inviteBookings, "guest invite")}`
            : "Partners who send you guests, the referrals to review, and what they are owed."}
          actions={managesPortal ? (
            <>
              <MediaKitButton />
              <Button size="sm" variant="outline" onClick={() => setInviting(true)}>
                <UserPlus className="size-4" aria-hidden="true" />
                Invite partner
              </Button>
            </>
          ) : null}
        />
        <SegmentedTabs id="affiliates" label="Affiliate sections" tabs={tabs} value={tab} onValueChange={setTab} />
      </div>
      <div {...tabPanelProps("affiliates", tab)} className="min-w-0">
        {/* With partner sign-in on, a new partner is invited from the header: one flow, not a second form. */}
        {tab === "overview" ? <OverviewTab invites={managesPortal} />
          : tab === "review" ? <ReviewTab />
          : tab === "guests" ? <GuestsTab />
          : tab === "payouts" ? <PayoutsTab />
          : <SettingsTab />}
      </div>
      {managesPortal ? (
        <InvitePartnerSheet
          open={inviting}
          onOpenChange={setInviting}
          campaigns={campaigns}
          partnerTypes={programme?.enabled ? programme.settings.partners.types.map((type) => ({ value: type.id, label: type.name || "Unnamed type" })) : undefined}
          onCreateCampaign={capabilities.draft ? saveCampaign : undefined}
          onInvited={() => toast.show("Invite link ready")}
          // The full New partner form (link name, properties, dates, notes), on Overview.
          onAddWithoutInvite={() => {
            setInviting(false);
            router.replace(ADD_PARTNER_HREF, { scroll: false });
          }}
        />
      ) : null}
      <MediaKitSheet />
      <Toast current={toast.current} busy={toast.busy} error={toast.error} run={toast.run} dismiss={toast.dismiss} />
    </>
  );
}
