import type { api } from "convex/_generated/api";
import { resortDateLabel } from "convex/shared/time";
import type { FunctionReturnType } from "convex/server";
import Link from "@/platform/link";
import { orderPath, receiptPath } from "@/components/checkout/checkout-source";
import { formatMoney } from "@/shared/format";
import { TOUCH } from "./customers/customer-ui";

type Extra = NonNullable<FunctionReturnType<typeof api.bookings.admin.getForAdmin>>["extras"][number];

const named = ({ name, qty }: Extra) => qty > 1 ? `${name} × ${qty}` : name;
/** "14 Nov, 14:30 · TG 208 · No nuts": when a ride is, its flight and the desk's note. */
const about = ({ date, time, flight, note }: Extra) => [[date && resortDateLabel(date, { year: false }), time].filter(Boolean).join(", "), flight, note].filter(Boolean).join(" · ");

/** Breakfast, a pick-up and other extras sold for this stay: how many, when, the note, and whether they are paid. */
export function StayExtras({ extras }: { extras: readonly Extra[] }) {
  if (!extras.length) return null;
  return (
    <section aria-labelledby="stay-extras" className="grid gap-1 text-sm">
      <h3 id="stay-extras" className="font-medium">Extras</h3>
      <ul className="divide-y divide-border">
        {extras.map((extra) => (
          <li key={extra.lineId} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3 py-2">
            <div className="min-w-0">
              <p className="wrap-anywhere">{named(extra)}</p>
              {about(extra) ? <p className="text-xs text-muted-foreground wrap-anywhere">{about(extra)}</p> : null}
            </div>
            <div className="text-end">
              <p className="tabular-nums">{formatMoney(extra.amount, "THB")}</p>
              <Link className={`inline-flex items-center text-xs text-muted-foreground underline underline-offset-4 ${TOUCH}`} href={extra.paid ? receiptPath(extra.orderId) : orderPath(extra.orderId)}>{extra.paid ? "Paid" : "Not paid"} · {extra.order}</Link>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The same on an arrival's row on Today, a line each. */
export function ArrivalExtras({ extras = [] }: { extras?: readonly Extra[] }) {
  return extras.map((extra) => (
    <span key={extra.lineId} className="block text-xs text-muted-foreground wrap-anywhere">
      {[named(extra), about(extra), extra.paid ? "Paid" : "Not paid"].filter(Boolean).join(" · ")}
    </span>
  ));
}
