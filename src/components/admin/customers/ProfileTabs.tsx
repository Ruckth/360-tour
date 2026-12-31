import type { CustomerLens } from "convex/shared/customerLens";
import { useContext, useEffect, useId, useRef, type ReactNode } from "react";
import type { CustomerDetail } from "@/components/checkout/types";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import type { useToast } from "@/components/ui/toast";
import { ChaseCard } from "./ChaseCard";
import { CustomerLedger } from "./CustomerLedger";
import { CustomerTimeline } from "./CustomerTimeline";
import { CustomerTransactions } from "./CustomerTransactions";
import { ProfileDetails } from "./ProfileDetails";
import { UnpaidBills } from "./ProfileBills";
import { owesSomething } from "./customer-history";
import { Failure } from "./customer-parts";
import type { ProfileTab } from "./customer-ui";
import { ProfileTabsOnly, type ProfileData } from "./use-profile-data";

const LABEL: Record<ProfileTab, string> = { transactions: "Transactions", balances: "Balances", activity: "Activity", details: "Details" };

/**
 * The tabs a viewer's lens allows, in order. A tab with nothing the viewer may see is left out, never
 * drawn disabled: Transactions needs money, Balances due, Activity contact, as the server asks for
 * each. Details always exists, and a merged profile has no balances.
 */
function visibleTabs(lens: CustomerLens, merged: boolean): ProfileTab[] {
  return [
    ...(lens.money ? ["transactions" as const] : []),
    ...(lens.due && !merged ? ["balances" as const] : []),
    ...(lens.contact ? ["activity" as const] : []),
    "details" as const,
  ];
}

/** The tab shown: the one asked for if this viewer has it, else the first they have. */
const shownTab = (tabs: readonly ProfileTab[], wanted: ProfileTab | undefined): ProfileTab => (wanted && tabs.includes(wanted) ? wanted : tabs[0]);

export function ProfileTabs({ profile, lens, data, tab, onTab, scrollTo, merged, archived, wide, toast, pending, canAdjustCredit, onChoose, onEdit, onMerge, onAdjustCredit }: {
  profile: CustomerDetail; lens: CustomerLens; data: ProfileData; tab: ProfileTab; onTab: (tab: ProfileTab) => void;
  /** A section to scroll to once its tab has drawn: an old `#packages` link. */
  scrollTo?: "packages";
  merged: boolean; archived: boolean; wide: boolean; toast: ReturnType<typeof useToast>; pending: boolean; canAdjustCredit: boolean;
  /** The quick view opens Adjust credit in its own pane. */
  onAdjustCredit?: () => void;
  onChoose: () => void; onEdit: () => void; onMerge: () => void;
}) {
  const id = useId();
  const only = useContext(ProfileTabsOnly);
  const tabs = visibleTabs(lens, merged).filter((value) => !only || only.includes(value));
  const current = shownTab(tabs, tab);
  const due = data.chase?.items.filter((item) => item.kind === "manual" && (item.dueState === "today" || item.dueState === "overdue")).length ?? 0;
  // A follow-up due shows as a small dot on Activity, named for screen readers.
  const items = tabs.map((value) => ({
    value,
    label: value === "activity" && due
      ? <>{LABEL[value]}<span aria-hidden className="size-2 rounded-full bg-amber-500" /><span className="sr-only">, {due} due</span></> : LABEL[value],
  }));
  const customerId = profile._id;
  // "View ledger" (To chase) and old `#packages` links open Balances, then scroll to the ledger once it is drawn.
  const ledgerWanted = useRef(scrollTo === "packages");
  const viewLedger = (section: "unpaid" | "packages") => { ledgerWanted.current = section === "packages"; onTab("balances"); };
  useEffect(() => {
    if (current !== "balances" || !ledgerWanted.current) return;
    ledgerWanted.current = false;
    document.getElementById("packages")?.scrollIntoView?.({ block: "start" });
  }, [current]);
  let body: ReactNode;
  if (current === "transactions") {
    body = (
      <InlineErrorBoundary resetKey={customerId} message="Couldn't load transactions." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's transactions." retry={retry} />}>
        <CustomerTransactions customerId={customerId} money={lens.money} className="grid content-start gap-3" />
      </InlineErrorBoundary>
    );
  } else if (current === "balances") {
    const { unpaid, balances } = data;
    // The strip already says the amounts; only what it can't say is told here.
    const caveat = balances?.summary.incomplete ? "May be more: not every package or voucher could be read."
      : balances?.summary.creditBalance && !balances.summary.creditUsable ? "Recorded credit can't be used at Checkout yet." : null;
    body = (
      <div className="grid gap-5">
        {caveat ? <p className="text-sm text-muted-foreground">{caveat}</p> : null}
        {unpaid && owesSomething(unpaid) ? (
          <section aria-label="Unpaid" className="grid gap-2">
            <h3 className="text-lg font-semibold">Unpaid</h3>
            <UnpaidBills unpaid={unpaid} onChoose={onChoose} />
          </section>
        ) : null}
        <InlineErrorBoundary resetKey={customerId} message="Couldn't load packages and vouchers." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's packages and vouchers." retry={retry} />}>
          <CustomerLedger customerId={customerId} className="" canAdjust={!archived && canAdjustCredit} onSaved={(message) => toast.show(message)} onAdjust={onAdjustCredit} />
        </InlineErrorBoundary>
      </div>
    );
  } else if (current === "activity") {
    body = (
      <div className="grid gap-6">
        {lens.queues && !merged ? (
          <InlineErrorBoundary resetKey={customerId} message="Couldn't load To chase." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load what to chase for this customer." retry={retry} />}>
            <ChaseCard id="chase" customerId={customerId} name={profile.name} canAdd={!archived} onSaved={(message) => toast.show(message)} onViewLedger={lens.due ? viewLedger : undefined} />
          </InlineErrorBoundary>
        ) : null}
        <InlineErrorBoundary resetKey={customerId} message="Couldn't load history." renderFallback={(retry) => <Failure className="p-0" message="Couldn't load this customer's history." retry={retry} />}>
          <CustomerTimeline id="activity" customerId={customerId} only="activity" title="Activity" hideTitle className="grid content-start gap-3" />
        </InlineErrorBoundary>
      </div>
    );
  } else {
    body = <ProfileDetails profile={profile} lens={lens} wide={wide} merged={merged} archived={archived} toast={toast} pending={pending} onEdit={onEdit} onMerge={onMerge} />;
  }
  return (
    <div className="grid gap-4">
      {/* Four equal tabs fit a phone; from 640px they size to their labels. */}
      <SegmentedTabs label="Customer profile" id={id} tabs={items} value={current} onValueChange={onTab} fill className="sm:w-fit sm:gap-6 sm:[&>*]:flex-none" />
      <div {...tabPanelProps(id, current)} tabIndex={-1} className="min-w-0 outline-none">{body}</div>
    </div>
  );
}
