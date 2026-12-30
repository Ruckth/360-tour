import { usePaginatedQuery } from "convex/react";
import { api } from "convex/_generated/api";
import { formatMoney } from "@/shared/format";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { staffDateTime } from "@/shared/format/dates";
import type { CustomerPage, OrderHistoryRow, OrderId } from "./types";
import { InlineErrorBoundary } from "./ErrorBoundary";
import { discountText } from "./discount-input";
import type { LineDiscount } from "convex/shared/orderMath";
import { HistoryDetails } from "./HistoryDetails";

/** When a history entry happened, as the admin shows every moment (staffDateTime in shared/format/dates.ts). */
export const historyTime = (at: number) => staffDateTime(at);
const labels: Record<string, string> = {
  line_added: "Item added",
  line_updated: "Item changed",
  line_removed: "Item removed",
  session_added: "Package session used",
  session_removed: "Package session taken off",
  cleared: "Order cleared",
  source_attached: "Booking attached",
  customer_merged: "Customer references merged",
  discarded: "Order discarded",
  restored: "Order restored",
  member_prices_updated: "Member prices updated",
  coupon_applied: "Coupon applied",
  coupon_removed: "Coupon removed",
  refund: "Refund recorded",
  trip_stay_linked: "Stay linked",
  trip_stay_unlinked: "Stay unlinked",
  seller_changed: "Seller changed",
  voucher_slip: "Gift slip opened",
  voucher_entered: "Gift voucher entered",
  voucher_taken_off: "Gift voucher taken off",
};
const fields: Record<string, string> = {
  name: "Item",
  detail: "Details",
  staffNote: "Note",
  flight: "Flight",
  kind: "Type",
  qty: "Quantity",
  unitPrice: "Unit price",
  currency: "Currency",
  deposit: "Paid in advance",
  staffId: "Staff reference",
  sellerId: "Seller reference",
  seller: "Seller",
  startAt: "Service date",
  serviceDate: "Date",
  serviceTime: "Time",
  serviceId: "Service reference",
  propertyId: "Villa reference",
  bookingId: "Stay reference",
  tripBookingId: "Stay reference",
  stayAddOnId: "Stay add-on reference",
  appointmentId: "Appointment reference",
  customerId: "Customer reference",
  status: "Status",
  guestName: "Guest",
  guestPhone: "Phone",
  guestEmail: "Email",
  hasItems: "Has items",
  itemCount: "Items",
  total: "Total",
  due: "Due",
  code: "Coupon",
  couponVersion: "Coupon version",
  couponDiscount: "Coupon share",
  voucher: "Gift voucher",
  package: "Package",
};

/** Business fields only. Unknown metadata is never dumped into the UI. Empty strings are explicit. */
export function HistoryValues({
  value,
  previous,
}: {
  value: unknown;
  previous?: unknown;
}) {
  if (!value || typeof value !== "object") return null;
  const row = { ...(value as Record<string, unknown>) };
  if (previous && typeof previous === "object")
    for (const key of Object.keys(previous)) {
      if (
        (key in fields || key === "discount" || key === "priceOverride") &&
        !Object.hasOwn(row, key)
      )
        row[key] = null;
    }
  const lines = Array.isArray(row.lines) ? row.lines : [];
  return (
    <div className="grid gap-1 text-xs [overflow-wrap:anywhere]">
      {Object.entries(fields)
        .filter(([key]) => Object.hasOwn(row, key))
        .map(([key, label]) => {
          const value = row[key];
          const formatted =
            value === null || value === undefined || value === ""
              ? "Cleared"
              : typeof value === "boolean"
                ? value
                  ? "Yes"
                  : "No"
                : typeof value === "number" && key === "startAt"
                  ? historyTime(value)
                  : typeof value === "number" && key === "couponVersion"
                    ? `v${value}`
                  : typeof value === "number" &&
                      ["unitPrice", "deposit", "total", "due", "couponDiscount"].includes(key)
                    ? formatMoney(value)
                    : String(value);
          return (
            <p key={key}>
              <span className="font-medium">{label}:</span> {formatted}
            </p>
          );
        })}
      {row.discount === null ? <p>Discount: Cleared</p> : null}
      {/* A coupon event's saving; a row's discount is an object (amount or percent). */}
      {typeof row.discount === "number" ? (
        <p>
          <span className="font-medium">Discount:</span> {formatMoney(row.discount)}
        </p>
      ) : null}
      {row.priceOverride === null ? <p>Price override: Cleared</p> : null}
      {row.discount && typeof row.discount === "object" ? (
        <p>
          Discount: {(row.discount as LineDiscount).type === "percent" ? discountText(row.discount as LineDiscount) : formatMoney((row.discount as LineDiscount).value)}
        </p>
      ) : null}
      {row.priceOverride && typeof row.priceOverride === "object" ? (
        <p>
          Price override:{" "}
          {formatMoney(
            Number((row.priceOverride as Record<string, unknown>).price),
          )}{" "}
          · {String((row.priceOverride as Record<string, unknown>).note ?? "")}
        </p>
      ) : null}
      {lines.length ? (
        <ul className="grid gap-2">
          {lines.map((line, index) => (
            <li key={index}>
              <HistoryValues value={line} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export function OrderHistory({ orderId }: { orderId: OrderId }) {
  return (
    <HistoryDetails orderId={orderId} title="History">
      <OrderHistoryList orderId={orderId} />
    </HistoryDetails>
  );
}

/**
 * The paged item changes on their own, for a tab inside another history (the receipt's Items).
 * `intro` false leaves out the explanation, where the surrounding history states it.
 */
export function OrderHistoryList({ orderId, intro = true }: { orderId: OrderId; intro?: boolean }) {
  return (
    <InlineErrorBoundary
      resetKey={orderId}
      message="Couldn't load order history. Retry to continue."
    >
      <HistoryPage orderId={orderId} intro={intro} />
    </InlineErrorBoundary>
  );
}
function HistoryPage({ orderId, intro }: { orderId: OrderId; intro: boolean }) {
  const page = usePaginatedQuery(api.pos.orders.orderHistory, { orderId }, { initialNumItems: 20 });
  return <HistoryPageContent page={page} intro={intro} />;
}

function HistoryPageContent({ page, intro }: { page: CustomerPage<OrderHistoryRow>; intro: boolean }) {
  return (
    <section aria-label="Order history" className="grid gap-3 pb-3">
      {intro ? (
        <p className="text-xs text-muted-foreground">
          Newly recorded item changes, including removed contents. Earlier changes
          may not have been recorded. All times are Bangkok time.
        </p>
      ) : null}
      {page.status === "LoadingFirstPage" ? (
        <Spinner label="Loading order history" />
      ) : null}
      {!page.results.length && page.status === "Exhausted" ? (
        <p className="text-sm text-muted-foreground">
          No recorded item changes.
        </p>
      ) : null}
      <ol className="grid gap-4">
        {page.results.map((entry) => (
          <li
            key={entry._id}
            className="grid gap-1 border-b border-border pb-3"
          >
            <p className="font-medium">
              {labels[entry.kind] ?? entry.kind.replaceAll("_", " ")}
            </p>
            <p className="text-xs text-muted-foreground">
              {entry.actor} · Recorded {historyTime(entry.recordedAt)}
              <br />
              Effective {historyTime(entry.effectiveAt)}
            </p>
            {entry.reason ? <p>{entry.reason}</p> : null}
            {/* A POS line refund: its amount is satang, unlike the other entries' baht. */}
            {entry.kind === "refund" && entry.after && typeof entry.after === "object" && typeof (entry.after as { amount?: unknown }).amount === "number" ? (
              <p className="text-xs">{formatMoney((entry.after as { amount: number }).amount, String((entry.after as { currency?: unknown }).currency ?? "THB"))}</p>
            ) : null}
            {entry.before !== undefined ? (
              <div>
                <p className="text-xs font-semibold">
                  Before{entry.kind === "cleared" ? " · removed contents" : ""}
                </p>
                <HistoryValues value={entry.before} />
              </div>
            ) : null}
            {entry.after !== undefined && entry.kind !== "refund" ? (
              <div>
                <p className="text-xs font-semibold">After</p>
                <HistoryValues value={entry.after} previous={entry.before} />
              </div>
            ) : null}
          </li>
        ))}
      </ol>
      {page.status === "CanLoadMore" || page.status === "LoadingMore" ? (
        <Button
          variant="outline"
          disabled={page.status === "LoadingMore"}
          onClick={() => page.loadMore(20)}
        >
          {page.status === "LoadingMore"
            ? "Loading older changes…"
            : "Load older order changes"}
        </Button>
      ) : null}
    </section>
  );
}
