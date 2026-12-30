import type { api } from "convex/_generated/api";
import { resortDateLabel } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import Link from "@/platform/link";
import type { AppHref } from "@/platform/href";
import { orderPath, receiptPath } from "@/components/checkout/checkout-source";
import { formatMoney } from "@/shared/format";
import { TOUCH } from "./customers/customer-ui";

type Stay = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>;
type Extra = Stay["extras"][number];

const named = ({ name, qty }: Extra) => qty > 1 ? `${name} × ${qty}` : name;
/** "14 Nov, 14:30 · TG 208 · No nuts": when a ride is, its flight and the desk's note. */
const about = ({ date, time, flight, note }: Extra) => [[date && resortDateLabel(date, { year: false }), time].filter(Boolean).join(", "), flight, note].filter(Boolean).join(" · ");
/** "Not paid" and whose bill it is on when that may be somebody else, or who pays when it isn't this stay. */
const settled = ({ paid, payer, elsewhere, onBill }: Extra) => paid ? payer ? `Paid by ${payer}` : "Paid"
  : payer ? `To be paid by ${payer}` : elsewhere === "stay" ? "To be paid with another stay" : elsewhere ? "To be paid by someone else" : onBill ? `Not paid, on the bill of ${onBill}` : "Not paid";

function Row({ title, detail, amount, href, state }: { title: string; detail?: string; amount?: number; href: AppHref; state: string }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_minmax(0,auto)] items-start gap-3 py-2">
      <div className="min-w-0">
        <p className="wrap-anywhere">{title}</p>
        {detail ? <p className="text-xs text-muted-foreground wrap-anywhere">{detail}</p> : null}
      </div>
      <div className="min-w-0 max-w-44 text-end">
        {amount === undefined ? null : <p className="tabular-nums">{formatMoney(amount, "THB")}</p>}
        <Link className={`inline-flex items-center text-xs text-muted-foreground underline underline-offset-4 wrap-anywhere ${TOUCH}`} href={href}>{state}</Link>
      </div>
    </li>
  );
}

/**
 * Breakfast, a pick-up and other extras for this stay's guests: how many, when, the note, and who paid or still has to. Only what
 * Balance due counts has an unpaid amount; what this stay owes for another one is a row of its own, so the two add up.
 */
export function StayExtras({ extras, forOthers = [], complete = true }: { extras: readonly Extra[]; forOthers?: Stay["extrasForOthers"]; complete?: boolean }) {
  if (!extras.length && !forOthers.length && complete) return null;
  return (
    <section aria-labelledby="stay-extras" className="grid gap-1 text-sm">
      <h3 id="stay-extras" className="font-medium">Extras</h3>
      <ul className="divide-y divide-border">
        {extras.map((extra) => (
          <Row key={extra.lineId} title={named(extra)} detail={about(extra)} amount={extra.amount} href={extra.paid ? receiptPath(extra.orderId) : orderPath(extra.orderId)} state={`${settled(extra)} · ${extra.order}`} />
        ))}
        {forOthers.map((bill) => <Row key={bill.orderId} title="For another stay" amount={bill.amount} href={orderPath(bill.orderId)} state={`Not paid · ${bill.order}`} />)}
      </ul>
      {complete ? null : <p className="text-xs text-muted-foreground">Too many bills to show all extras here.</p>}
    </section>
  );
}

/** The same on an arrival's row on Today, a line each. */
export function ArrivalExtras({ extras = [] }: { extras?: readonly Extra[] }) {
  return extras.map((extra) => (
    <span key={extra.lineId} className="block text-xs text-muted-foreground wrap-anywhere">
      {[named(extra), about(extra), settled(extra)].filter(Boolean).join(" · ")}
    </span>
  ));
}
