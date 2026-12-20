import type { CustomerLens } from "convex/shared/customerLens";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { formatMoney } from "@/shared/format";
import { cn } from "@/lib/utils";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { balancesText, unpaidHeadline, unpaidNotes } from "./customer-history";
import { resortDateLabel, spendQualifiers, stayStatusLabel } from "./customer-value";
import type { ProfileData } from "./use-profile-data";

type Money = FunctionReturnType<typeof api.pos.customers.customerMoney>;

/** Why the spend may be incomplete, in plain words. */
function partialNotes(money: Money) {
  const { partial } = money;
  return [
    partial.merging && "A merge into this profile is still moving orders.",
    // At 100 receipts the cap was reached; below it, a capped read of voids may still hide older receipts.
    partial.olderOrders && (money.receiptsCounted >= 100 ? "POS spend counts only the latest 100 receipts." : "Older receipts may be missing from this total."),
    partial.refundRecords && "Some refunds or stay payments on a receipt aren't counted.",
    partial.otherCurrency && "Orders in other currencies aren't counted.",
  ].filter((note): note is string => Boolean(note));
}

type Item = { label: string; value: ReactNode; tone?: "warn" };

/**
 * The profile's one strip of numbers (Customers redesign PR 5). Each item comes from the lens:
 * lifetime spend needs `money`; Unpaid and Credit & vouchers need `due`; the stay items need `stays`.
 * An item the viewer can't see isn't drawn, and the others close the gap. Loading shows "…".
 */
export function profileStatItems(lens: CustomerLens, data: ProfileData): Item[] {
  const { value, unpaid, balances, today } = data;
  const counted = value?.counted ? value : null;
  const pending = "…";
  const items: (Item | false)[] = [
    lens.money && { label: "Lifetime spend", value: value === undefined ? pending : counted ? (
      <>{formatMoney(counted.spend)}{spendQualifiers(counted).map((mark) => (
        <Badge key={mark.label} variant="muted" title={mark.why} className="ml-1.5 align-middle text-xs font-normal">{mark.label}<span className="sr-only">: {mark.why}</span></Badge>
      ))}</>
    ) : "Updating…" },
    (lens.due || lens.money) && { label: "Unpaid", value: unpaid === undefined ? pending : unpaidHeadline(unpaid).value, tone: unpaid?.bills.length ? "warn" : undefined },
    lens.due && { label: "Credit & vouchers", value: balances === undefined ? pending : balancesText(balances.summary) ?? "None" },
    lens.stays && { label: "Stays", value: value === undefined ? pending : counted ? String(counted.stays) : "—" },
    lens.stays && { label: "Last stay", value: value === undefined ? pending : counted?.lastStay ? resortDateLabel(counted.lastStay) : "—" },
    lens.stays && { label: "Now / next", value: value === undefined ? pending : stayStatusLabel(counted, today) ?? "—" },
  ];
  return items.filter((item): item is Item => item !== false);
}

export function ProfileStats({ lens, data, className }: { lens: CustomerLens; data: ProfileData; className?: string }) {
  const items = profileStatItems(lens, data);
  if (!items.length) return null;
  const notes = [...(lens.money && data.money ? partialNotes(data.money) : []), ...(lens.due && data.unpaid ? unpaidNotes(data.unpaid) : [])];
  return (
    <div className={cn("grid gap-2", className)}>
      <dl aria-label="Customer numbers" className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9.5rem),1fr))] gap-px overflow-hidden rounded-lg border border-border bg-border">
        {items.map((item) => (
          <div key={item.label} className="grid min-w-0 content-start gap-0.5 bg-background px-3 py-2.5">
            <dt className="text-xs text-muted-foreground">{item.label}</dt>
            <dd className={cn("text-lg font-semibold leading-tight tabular-nums [overflow-wrap:anywhere]", item.tone === "warn" && "text-destructive")}>{item.value}</dd>
          </div>
        ))}
      </dl>
      {notes.length ? (
        <ul aria-label="About these totals" className="grid gap-1 text-xs text-muted-foreground">
          {notes.map((note) => <li key={note}>{note}</li>)}
        </ul>
      ) : null}
    </div>
  );
}
