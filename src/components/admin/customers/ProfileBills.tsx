import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { CreditCard } from "lucide-react";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import type { CustomerId } from "@/components/checkout/types";
import { customerCheckoutPath, orderPath } from "@/components/checkout/checkout-source";
import { InlineErrorBoundary } from "@/components/checkout/ErrorBoundary";
import { Button, ButtonLink } from "@/components/ui/button";
import { canOpenResortDesk } from "@/components/admin/admin-access";
import { useStaffAccess } from "@/components/admin/staff-access";
import { staffCalendarHref } from "@/lib/staff-links";
import { resortTodayIso } from "convex/shared/time";
import { resortDateLabel } from "./customer-value";
import Link from "@/platform/link";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { cn } from "@/lib/utils";
import { billText, type Unbilled, type Unpaid } from "./customer-history";
import { bookingPath } from "./customer-stays";
import { TOUCH } from "./customer-ui";
import { useKeptQuery } from "@/shared/convex/kept-queries";

const FIRST_BILL = { numItems: 1, cursor: null };

/**
 * Whether the customer has an open bill (an unpaid order with items): undefined while loading. "No" only when the read
 * is complete; a failed read throws to the nearest boundary, which offers a retry, never a new bill.
 */
function useHasOpenBills(customerId: CustomerId) {
  const bills = useKeptQuery(api.pos.customers.customerOpenBills, { customerId, paginationOpts: FIRST_BILL });
  return bills === undefined ? undefined : bills.page.length > 0 || !bills.isDone;
}

/** Open checkout: no open bill → a new sale with this customer as payer; any → choose a bill or start a new one. */
export function OpenCheckout({ customerId, onChoose }: { customerId: CustomerId; onChoose: () => void }) {
  return (
    <InlineErrorBoundary resetKey={customerId} message="Couldn't check this customer's bills." retryLabel="Retry checkout">
      <OpenCheckoutButton customerId={customerId} onChoose={onChoose} />
    </InlineErrorBoundary>
  );
}

function OpenCheckoutButton({ customerId, onChoose }: { customerId: CustomerId; onChoose: () => void }) {
  const hasBills = useHasOpenBills(customerId);
  const icon = <CreditCard aria-hidden className="size-4" />;
  if (hasBills === undefined) return <Button disabled>{icon} Open checkout</Button>;
  if (hasBills) return <Button onClick={onChoose}>{icon} Open checkout</Button>;
  return <ButtonLink href={customerCheckoutPath(customerId)}>{icon} Open checkout</ButtonLink>;
}

/** Every open bill with its bill total as Checkout lists it; Start a new bill unless the customer is archived. */
export function OpenBills({ customerId, canStart }: { customerId: CustomerId; canStart: boolean }) {
  const { results, status, loadMore } = usePaginatedQuery(api.pos.customers.customerOpenBills, { customerId }, { initialNumItems: 10 });
  if (status === "LoadingFirstPage") return <SkeletonRows label="Loading open bills" rows={2} />;
  return (
    <div className="grid gap-2">
      <ul className="grid max-h-80 gap-1 overflow-y-auto">
        {results.map((bill) => (
          <li key={bill._id}>
            <Link href={orderPath(bill._id)} className="flex min-h-11 items-center justify-between gap-3 rounded-md border border-border px-3 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring">
              <span className="font-medium">{bill.title}</span>
              <span className="text-right tabular-nums"><span className="text-xs text-muted-foreground">Bill total </span>{formatMoney(bill.total, bill.currency)} <span className="text-xs text-muted-foreground">· {staffDate(bill.updatedAt)}</span></span>
            </Link>
          </li>
        ))}
      </ul>
      {status === "CanLoadMore" || status === "LoadingMore" ? <Button variant="outline" disabled={status === "LoadingMore"} onClick={() => loadMore(10)}>Load more bills</Button> : null}
      {canStart ? <ButtonLink href={customerCheckoutPath(customerId)} variant="outline">Start a new bill</ButtonLink> : null}
    </div>
  );
}

/** Where an unpaid stay or visit is paid: its own page, for staff who can open it. */
export function useDebtHref() {
  const access = useStaffAccess();
  return (item: Unbilled) =>
    item.kind === "stay" ? (item.bookingId && canOpenResortDesk(access, "bookings") ? bookingPath(item.bookingId) : null)
      : item.appointmentId && access.capabilities.services ? staffCalendarHref({ date: resortTodayIso(item.at), appointmentId: item.appointmentId }) : null;
}

const DEBT_ROW = "flex items-center justify-between gap-2 px-1 text-sm";

/** Each stay and visit on no bill, by name, then each open bill, with what it still owes and a link to where it is paid. */
export function UnpaidBills({ unpaid, onChoose }: { unpaid: Unpaid; onChoose: () => void }) {
  const debtHref = useDebtHref();
  return (
    <div className="grid gap-1">
      <ul aria-label="Unpaid stays, visits and bills" className="grid max-h-48 divide-y divide-border overflow-y-auto">
        {unpaid.unbilled.map((item) => {
          const href = debtHref(item);
          const line = <>
            <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{item.title} <span className="font-normal text-muted-foreground">· {item.checkIn && item.checkOut ? `${resortDateLabel(item.checkIn)} → ${resortDateLabel(item.checkOut)}` : staffDate(item.at)}</span></span>
            <span className="tabular-nums">{formatMoney(item.owed, item.currency)}</span>
          </>;
          return (
            <li key={item.key}>
              {href ? <Link href={href} className={cn(DEBT_ROW, "hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", TOUCH, "min-h-10")}>{line}</Link> : <p className={cn(DEBT_ROW, "min-h-10")}>{line}</p>}
            </li>
          );
        })}
        {unpaid.bills.map((bill) => {
          const text = billText(bill);
          return (
            <li key={bill._id}>
              <Link href={orderPath(bill._id)} className={cn("flex items-center justify-between gap-2 px-1 text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring", TOUCH, "min-h-10")}>
                <span className="min-w-0 font-medium [overflow-wrap:anywhere]">{bill.title}{text.note ? ` · ${text.note}` : ""}</span>
                <span className="tabular-nums">{text.amount}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      {unpaid.bills.length ? <Button variant="link" className={cn("h-auto justify-self-start p-0 text-xs", TOUCH)} onClick={onChoose}>Choose open bill</Button> : null}
    </div>
  );
}
