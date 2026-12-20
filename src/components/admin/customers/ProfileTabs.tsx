import type { CustomerLens } from "convex/shared/customerLens";
import { useId, type ReactNode } from "react";
import { pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import type { CustomerDetail } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Badge } from "@/components/ui/badge";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import type { useToast } from "@/components/ui/toast";
import { ChaseCard } from "./ChaseCard";
import { CustomerLedger } from "./CustomerLedger";
import { CustomerTimeline } from "./CustomerTimeline";
import { CustomerTransactions } from "./CustomerTransactions";
import { ProfileDetails } from "./ProfileDetails";
import { UnpaidBills } from "./ProfileBills";
import { Failure } from "./customer-parts";
import { balancesHint, balancesText } from "./customer-history";
import type { ProfileTab } from "./customer-ui";
import type { ProfileData } from "./use-profile-data";

const LABEL: Record<ProfileTab, string> = { transactions: "Transactions", balances: "Balances", activity: "Activity", details: "Details" };

/**
 * The tabs a viewer's lens allows, in order. A tab with nothing the viewer may see is left out, never
 * drawn disabled: Transactions needs money, stays or due; Balances needs due. Activity and Details
 * always exist, and a merged profile has no balances.
 */
export function visibleTabs(lens: CustomerLens, merged: boolean): ProfileTab[] {
  return [
    ...(lens.money || lens.stays || lens.due ? ["transactions" as const] : []),
    ...(lens.due && !merged ? ["balances" as const] : []),
    "activity" as const,
    "details" as const,
  ];
}

/** The tab shown: the one asked for if this viewer has it, else the first they have. */
export const shownTab = (tabs: readonly ProfileTab[], wanted: ProfileTab | undefined): ProfileTab => (wanted && tabs.includes(wanted) ? wanted : tabs[0]);

export function ProfileTabs({ profile, lens, data, tab, onTab, merged, archived, wide, toast, pending, canAdjustCredit, onChoose, onEdit, onMerge }: {
  profile: CustomerDetail; lens: CustomerLens; data: ProfileData; tab: ProfileTab; onTab: (tab: ProfileTab) => void;
  merged: boolean; archived: boolean; wide: boolean; toast: ReturnType<typeof useToast>; pending: boolean; canAdjustCredit: boolean;
  onChoose: () => void; onEdit: () => void; onMerge: () => void;
}) {
  const id = useId();
  const tabs = visibleTabs(lens, merged);
  const current = shownTab(tabs, tab);
  const due = data.chase?.items.filter((item) => item.kind === "manual" && (item.dueState === "today" || item.dueState === "overdue")).length ?? 0;
  const items = tabs.map((value) => ({
    value,
    label: value === "activity" && due ? <>{LABEL[value]} <Badge variant="muted" className="ml-1">{due} due</Badge></> : LABEL[value],
  }));
  const customerId = profile._id;
  let body: ReactNode;
  if (current === "transactions") {
    body = (
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load transactions." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's transactions." retry={retry} />}>
        <CustomerTransactions customerId={customerId} money={lens.money} className="grid content-start gap-3" />
      </InlineErrorBoundary>
    );
  } else if (current === "balances") {
    const { unpaid, balances } = data;
    body = (
      <div className="grid gap-5">
        {balances ? (
          <p className="text-sm text-muted-foreground">
            {balancesText(balances.summary) ? <span className="font-medium text-foreground">{balancesText(balances.summary)}. </span> : null}
            {balances.summary.incomplete ? "May be more: not every package or voucher could be read"
              : balances.summary.expiringSoon ? `${pluralize(balances.summary.expiringSoon, "ends", "end")} within 30 days` : balancesHint(balances.summary)}.
          </p>
        ) : <SkeletonRows label="Loading balances" rows={1} />}
        {unpaid?.bills.length ? (
          <section aria-label="Unpaid bills" className="grid gap-2">
            <h3 className="text-lg font-semibold">Unpaid</h3>
            <UnpaidBills unpaid={unpaid} onChoose={onChoose} />
          </section>
        ) : null}
        <InlineErrorBoundary resetKey={customerId} message="Couldn't load packages and vouchers." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's packages and vouchers." retry={retry} />}>
          <CustomerLedger customerId={customerId} className="" canAdjust={!archived && canAdjustCredit} onSaved={(message) => toast.show(message)} />
        </InlineErrorBoundary>
      </div>
    );
  } else if (current === "activity") {
    body = (
      <div className="grid gap-6">
        {lens.due && !merged ? (
          <InlineErrorBoundary resetKey={customerId} message="Couldn't load To chase." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load what to chase for this customer." retry={retry} />}>
            <ChaseCard id="chase" customerId={customerId} name={profile.name} canAdd={!archived} onSaved={(message) => toast.show(message)} />
          </InlineErrorBoundary>
        ) : null}
        <InlineErrorBoundary resetKey={customerId} message="Couldn't load history." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's history." retry={retry} />}>
          <CustomerTimeline id="activity" customerId={customerId} only="activity" title="Activity" className="grid content-start gap-3" />
        </InlineErrorBoundary>
      </div>
    );
  } else {
    body = <ProfileDetails profile={profile} lens={lens} wide={wide} merged={merged} archived={archived} toast={toast} pending={pending} onEdit={onEdit} onMerge={onMerge} />;
  }
  return (
    <div className="grid gap-4">
      <SegmentedTabs label="Customer profile" id={id} tabs={items} value={current} onValueChange={onTab} />
      <div {...tabPanelProps(id, current)} tabIndex={-1} className="min-w-0 outline-none">{body}</div>
    </div>
  );
}
