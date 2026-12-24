import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerLens } from "convex/shared/customerLens";
import type { FunctionReturnType } from "convex/server";
import { useId, useState, type ReactNode } from "react";
import { EmptyState, pluralize, SkeletonRows } from "@/components/admin/admin-bulk";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SegmentedTabs, tabPanelProps } from "@/components/ui/segmented-tabs";
import { Toast, useToast } from "@/components/ui/toast";
import { formatMoney } from "@/shared/format";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { CustomerTagRow } from "./CustomerTags";
import { billText } from "./customer-history";
import { stayDates, stayStatusText } from "./customer-stays";
import { TierBadge } from "./TierBadge";
import { contactLabel, initials, TOUCH } from "./customer-ui";

type QuickView = NonNullable<FunctionReturnType<typeof api.pos.customers.customerQuickView>>;
type Active = Extract<QuickView, { status: "active" }>;
type DeskTab = "stays" | "bills" | "balances";
const LABEL: Record<DeskTab, string> = { stays: "Stays & visits", bills: "Open bills", balances: "Balances" };
const VISIT_STATUS = { booked: "Booked", arrived: "Arrived", in_service: "In service" } as const;

/** The desk tabs this lens shows: one per front-desk section, never drawn disabled. */
function deskTabs(lens: Pick<CustomerLens, "quickStays" | "quickDue" | "quickBalances">): DeskTab[] {
  return [...(lens.quickStays ? ["stays" as const] : []), ...(lens.quickDue ? ["bills" as const] : []), ...(lens.quickBalances ? ["balances" as const] : [])];
}

/**
 * Checkout's quick view for the front desk (Customers redesign PR 6): what pos.customers.customerQuickView
 * returns and nothing else. Name, tier, the contact Checkout search gives this role, tags (add and
 * remove from the shared list; Create only for those who shape it), then tabs for stays and visits,
 * open bills with what is due, and the credit and sessions this till could use. No amounts beyond those.
 */
export function DeskQuickView({ view: data, headingId, lens, onOpenBill, onOpenCustomer }: {
  /** pos.customers.customerQuickView's answer: undefined while it loads. */
  view: QuickView | null | undefined;
  /** The h2's id, which names the dialog. */
  headingId: string;
  lens: CustomerLens;
  /** Opens one of the customer's open bills in Checkout. */
  onOpenBill?: (orderId: Id<"orders">) => void;
  /** Opens another customer's quick view (a merged profile's kept one). */
  onOpenCustomer?: (customerId: Id<"customers">) => void;
}) {
  if (data === undefined) return <SkeletonRows label="Loading customer" rows={4} />;
  if (data === null) return <EmptyState compact>Customer not found. It may have been removed.</EmptyState>;
  if (data.status === "merged") {
    return (
      <section className="grid gap-3 rounded-xl border border-border p-4">
        <h2 id={headingId} className="text-xl font-semibold [overflow-wrap:anywhere]">{data.name}</h2>
        <p className="text-sm">This profile was merged into another customer.</p>
        {data.keptId && onOpenCustomer ? <Button className="justify-self-start" onClick={() => onOpenCustomer(data.keptId!)}>Open kept customer</Button>
          : <p className="text-sm text-muted-foreground">Search for the customer to find the kept profile.</p>}
      </section>
    );
  }
  if (data.status === "archived") {
    return (
      <section className="grid gap-2 rounded-xl border border-border p-4">
        <div className="flex flex-wrap items-center gap-2"><h2 id={headingId} className="text-xl font-semibold [overflow-wrap:anywhere]">{data.name}</h2><Badge variant="muted">Archived</Badge></div>
        <p className="text-sm text-muted-foreground">Archived customers can&apos;t be linked to a sale. A manager can restore them.</p>
      </section>
    );
  }
  return <ActiveDesk view={data} headingId={headingId} lens={lens} onOpenBill={onOpenBill} />;
}

function ActiveDesk({ view, headingId, lens, onOpenBill }: { view: Active; headingId: string; lens: CustomerLens; onOpenBill?: (orderId: Id<"orders">) => void }) {
  const id = useId();
  const toast = useToast();
  const tabs = deskTabs(lens);
  const [wanted, setTab] = useState<DeskTab | undefined>(undefined);
  const current = wanted && tabs.includes(wanted) ? wanted : tabs[0];
  const openBills = view.bills?.length ?? 0;
  const items = tabs.map((value) => ({ value, label: value === "bills" && openBills ? <>{LABEL[value]} <Badge variant="muted" className="ml-1">{openBills}</Badge></> : LABEL[value] }));
  let body: ReactNode = null;
  if (view.partial && ((current === "bills" && !view.bills) || (current === "balances" && !view.balances))) {
    body = <p role="status">Couldn&apos;t load this section. Check the customer in Checkout.</p>;
  } else if (current === "stays") body = <StaysAndVisits view={view} />;
  else if (current === "bills") body = <Bills bills={view.bills ?? []} onOpenBill={onOpenBill} />;
  else if (current === "balances") body = <Balances balances={view.balances} />;
  return (
    <div className="grid min-w-0 content-start gap-4">
      <header className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-4 gap-y-3">
        <span aria-hidden className="grid size-12 place-items-center rounded-full bg-muted text-base font-semibold">{initials(view.name)}</span>
        <div className="grid min-w-0 gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 id={headingId} className="text-2xl font-semibold [overflow-wrap:anywhere]">{view.name}</h2>
            <TierBadge tier={view.tier} />
          </div>
          <div className="flex flex-wrap items-center gap-x-3 text-sm text-muted-foreground">
            {view.phone || view.email ? <>
              {view.phone ? <a href={`tel:${view.phone}`} className={cn("rounded-sm text-foreground underline underline-offset-4 [overflow-wrap:anywhere]", TOUCH)}>{view.phone}</a> : null}
              {view.email ? <a href={`mailto:${view.email}`} className={cn("rounded-sm text-foreground underline underline-offset-4 [overflow-wrap:anywhere]", TOUCH)}>{view.email}</a> : null}
            </> : <span>{contactLabel(view.contact)}</span>}
          </div>
          <CustomerTagRow customerId={view._id} editable toast={toast} className="mt-1" />
        </div>
      </header>
      {tabs.length ? (
        <div className="grid gap-4">
          <SegmentedTabs label="Customer quick view" id={id} tabs={items} value={current ?? null} onValueChange={setTab} />
          <div {...tabPanelProps(id, current ?? "none")} tabIndex={-1} className="min-w-0 outline-none">{body}</div>
        </div>
      ) : null}
      {view.partial ? <p className="text-xs text-muted-foreground">Showing the latest few. There may be more.</p> : null}
      <Toast {...toast} />
    </div>
  );
}

const ROW = "flex min-h-11 flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2 text-sm";

function StaysAndVisits({ view }: { view: Active }) {
  const stays = view.stays ?? [];
  const visits = view.visits ?? [];
  if (!stays.length && !visits.length && view.partial) return <p role="status">No stays or visits found in the records checked.</p>;
  if (!stays.length && !visits.length) return <p className="text-sm text-muted-foreground">No current or upcoming stays or visits.</p>;
  return (
    <div className="grid gap-4">
      {stays.length ? (
        <section aria-label="Stays" className="grid gap-1">
          <h3 className="font-semibold">Stays</h3>
          <ul className="divide-y divide-border">{stays.map((stay) => (
            <li key={`${stay.checkIn}-${stay.checkOut}-${stay.villa}`} className={ROW}>
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{stay.villa}</span> · {stayDates(stay)}</span>
              <span className="text-muted-foreground">{stayStatusText({ status: stay.status, stayStatus: stay.checkedIn ? "checked_in" : null })}</span>
            </li>
          ))}</ul>
        </section>
      ) : null}
      {visits.length ? (
        <section aria-label="Visits" className="grid gap-1">
          <h3 className="font-semibold">Visits</h3>
          <ul className="divide-y divide-border">{visits.map((visit) => (
            <li key={`${visit.start}-${visit.service}`} className={ROW}>
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{visit.service}</span> · {staffDateTime(visit.start)}</span>
              <span className="text-muted-foreground">{VISIT_STATUS[visit.status]}</span>
            </li>
          ))}</ul>
        </section>
      ) : null}
    </div>
  );
}

function Bills({ bills, onOpenBill }: { bills: NonNullable<Active["bills"]>; onOpenBill?: (orderId: Id<"orders">) => void }) {
  if (!bills.length) return <p className="text-sm text-muted-foreground">No open bills at your branch.</p>;
  return (
    <ul aria-label="Open bills" className="divide-y divide-border">{bills.map((bill) => {
      const text = billText({ ...bill, due: bill.due ?? 0, updatedAt: 0 });
      return (
        <li key={bill._id} className={ROW}>
          <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{bill.title}</span>{text.note ? <span className="text-muted-foreground"> · {text.note}</span> : null}</span>
          <span className="flex items-center gap-2">
            <span className="tabular-nums">{bill.due === null ? text.amount : <>Due {text.amount}</>}</span>
            {onOpenBill ? <Button variant="outline" size="sm" className={TOUCH} onClick={() => onOpenBill(bill._id)}>Open<span className="sr-only"> {bill.title}</span></Button> : null}
          </span>
        </li>
      );
    })}</ul>
  );
}

function Balances({ balances }: { balances: Active["balances"] }) {
  if (!balances) return null;
  const { credit, creditMerging, packages } = balances;
  const nothing = !credit?.length && !packages.length && !creditMerging;
  return (
    <div className="grid gap-3">
      {creditMerging ? <p role="status" className="text-sm text-muted-foreground">Credit can be used once this guest&apos;s profile merge finishes.</p> : null}
      {nothing ? <p className="text-sm text-muted-foreground">No credit or package sessions to use at your branch.</p> : null}
      {credit?.length || packages.length ? (
        <ul aria-label="Usable balances" className="divide-y divide-border">
          {(credit ?? []).map((item) => (
            <li key={`credit-${item.branch}`} className={ROW}>
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">Credit</span> · {item.branch}</span>
              <span className="tabular-nums">{formatMoney(item.available)} available</span>
            </li>
          ))}
          {packages.map((item, index) => (
            <li key={`package-${index}`} className={ROW}>
              <span className="min-w-0 [overflow-wrap:anywhere]"><span className="font-medium">{item.name}</span> · {item.branch}</span>
              <span className="tabular-nums">{pluralize(item.sessions, "session")} left · until {staffDate(item.validThrough)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
