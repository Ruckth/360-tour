import type { api } from "convex/_generated/api";
import type { FunctionArgs, FunctionReturnType } from "convex/server";
import { pluralize } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/shared/format";
import { staffDate, staffDateTime } from "@/shared/format/dates";
import { eventText } from "./customer-history";
import { stayDates, stayStatusText } from "./customer-stays";
import { resortDateLabel } from "./customer-value";

type Page = FunctionReturnType<typeof api.pos.customerHistory.customerTransactions>;
export type TransactionRow = Page["rows"][number];
export type TransactionKind = NonNullable<FunctionArgs<typeof api.pos.customerHistory.customerTransactions>["kind"]>;
export type TransactionFilter = TransactionKind | "all";
export type PaymentRow = FunctionReturnType<typeof api.pos.customerHistory.customerTransactionPayments>["payments"][number];
type MoneyRow = Extract<TransactionRow, { kind: "stay" | "bill" | "receipt" | "visit" }>;
type Status = MoneyRow["status"];

/** The Transactions filters, in the order staff see them. */
export const TRANSACTION_FILTERS: readonly { value: TransactionFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "stays", label: "Stays" },
  { value: "spa", label: "Spa" },
  { value: "bills", label: "Bills" },
  { value: "credit", label: "Packages" },
  { value: "unpaid", label: "Unpaid" },
];

export const hasMoney = (row: TransactionRow): row is MoneyRow => row.kind === "stay" || row.kind === "bill" || row.kind === "receipt" || row.kind === "visit";

/** Rows whose payments and refunds can be opened: the money rows, for viewers who see amounts. */
export const opensPayments = (row: TransactionRow) => hasMoney(row) && row.status !== "unread";

const VISIT_STATUS = { booked: "Booked", arrived: "Arrived", in_service: "In service", completed: "Completed", cancelled: "Cancelled", no_show: "No-show" } as const;
const BILL_STATE = {
  due: "Open bill", paying: "Payment in progress", checkPayment: "Payment to check in Checkout", awaitingApproval: "Waiting for a manager's approval",
  couponReview: "Coupon to check in Checkout", reviewRows: "An item changed since it was added", unchecked: "Couldn't be checked here",
} as const;
const STATUS: Record<Status, string> = {
  paid: "Paid", deposit: "Part paid", partRefunded: "Part refunded", refunded: "Refunded", void: "Voided", unpaid: "Unpaid", paying: "Paying", check: "To check",
  onBill: "On bill", upcoming: "Upcoming", noPayment: "No payment recorded", cancelled: "Cancelled", noShow: "No-show", package: "Package", unread: "Couldn't be read",
  billVoided: "Bill voided",
};

/** A row's What column: a title and a detail line. Package, voucher and credit rows read as on the timeline. */
export function transactionText(row: TransactionRow): { title: string; detail: string } {
  switch (row.kind) {
    case "stay":
      return { title: `Stay at ${row.property}`, detail: `${stayDates(row)} · ${pluralize(row.nights, "night")} · ${stayStatusText({ status: row.bookingStatus, stayStatus: row.stayStatus })}` };
    case "bill": {
      // Its Amount is after deposits: those show as Paid on their own stay and visit rows.
      const deposits = typeof row.deposits === "number" && row.deposits > 0 ? `after ${formatMoney(row.deposits, row.currency)} in deposits` : "";
      const counted = row.inUnpaid || row.status !== "unpaid" ? "" : "not added to Unpaid (other currency)";
      return { title: row.title, detail: [BILL_STATE[row.billState], deposits, counted].filter(Boolean).join(" · ") };
    }
    case "receipt":
      return { title: row.title, detail: row.voided ? (row.noMoneyReceived ? "Voided · no money received" : "Voided") : "Receipt" };
    case "visit":
      return { title: row.service, detail: `With ${row.staff} · ${VISIT_STATUS[row.visitStatus]}` };
    default: {
      const text = eventText(row);
      return { title: text.title, detail: text.detail };
    }
  }
}

/** When a row happened, as one date format everywhere: a stay's check-in day, otherwise the day it was recorded ("9 Jan", "6 Nov 2025"). */
export function transactionWhen(row: TransactionRow) {
  return row.kind === "stay" ? resortDateLabel(row.checkIn) : staffDate(row.at);
}

/**
 * The Status column. An open bill shows what is due when amounts are hidden (the server keeps `due`
 * for every viewer); a stay or visit on a bill names the bill.
 */
export function statusText(row: TransactionRow): string | null {
  if (!hasMoney(row)) return null;
  if (row.kind === "bill" && row.status === "unpaid" && !("amount" in row) && typeof row.due === "number") return `Due ${formatMoney(row.due, row.currency)}`;
  if (row.kind === "receipt" && row.status === "partRefunded" && typeof row.refunded === "number" && row.refunded > 0) return `${formatMoney(row.refunded, row.currency)} refunded`;
  return STATUS[row.status];
}

/** The tint of a status: green when settled, amber when part way or to check, red when owed, grey otherwise. */
export function statusTone(status: Status): "paid" | "part" | "owed" | "quiet" {
  if (status === "paid") return "paid";
  if (status === "unpaid") return "owed";
  if (status === "deposit" || status === "partRefunded" || status === "paying" || status === "check" || status === "unread" || status === "billVoided") return "part";
  return "quiet";
}

/**
 * The Amount cell of a row that has no bill of its own: what a credit or voucher change added or took
 * ("+฿2,000", "−฿500") and how many sessions a package change moved ("+3 sessions"). Null for the rest.
 */
export function changeText(row: TransactionRow): string | null {
  if (row.kind === "credit" || row.kind === "voucher") {
    const delta = row.after - row.before;
    return `${delta < 0 ? "\u2212" : "+"}${formatMoney(Math.abs(delta))}`;
  }
  if (row.kind === "package") {
    const delta = row.after - row.before;
    return `${delta < 0 ? "\u2212" : "+"}${pluralize(Math.abs(delta), "session")}`;
  }
  return null;
}

/** A money cell: the amount in its own currency, or a dash when the row has none of its own. */
export function moneyText(value: number | null | undefined, currency: string) {
  return value === null || value === undefined ? "—" : formatMoney(value, currency);
}

/** True when a row is in a currency the totals leave out. */
export const otherCurrency = (row: TransactionRow) => hasMoney(row) && row.currency !== "THB";

const METHODS: Record<string, string> = {
  cash: "Cash", card: "Card", promptpay: "PromptPay", transfer: "Bank transfer", stripe: "Card online", provider: "Online", order: "On the bill",
  voucher: "Voucher", other: "Other", unrecorded: "Not recorded",
};

/** One payment or refund under a row, in plain words. */
export function paymentText(payment: PaymentRow, currency: string) {
  const method = METHODS[payment.method] ?? payment.method;
  const what = payment.type === "refund" ? `Refund · ${method}` : method;
  const notes = [
    payment.cancelled ? "Cancelled" : "",
    payment.refunded > 0 ? `${formatMoney(payment.refunded, currency)} refunded` : "",
    payment.onBill ? `On ${payment.onBill.title}` : "",
    payment.note ?? "",
  ].filter(Boolean);
  return { when: staffDateTime(payment.at), what, detail: notes.join(" · "), amount: formatMoney(payment.type === "refund" ? -payment.amount : payment.amount, currency) };
}
