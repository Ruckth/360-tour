import { paidOnText } from "./site-guests/paid-on";
import { bookingBalance } from 'convex/shared/orderMath';
import { resolveNotify } from 'convex/shared/bookingMoney';

import { parseMoneyInput } from '@/lib/money-input';
import type { FunctionReturnType } from "convex/server";
import { staffDate } from "@/shared/format/dates";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import type { api } from "convex/_generated/api";
type AdminBooking = import("convex/server").FunctionReturnType<typeof import("convex/_generated/api").api.bookings.admin.listForAdmin>["bookings"][number];
import { addDaysIso, isoToDate } from "@/lib/booking/dates";
import { paymentLabel } from "./labels";
import { formatMoney } from "@/shared/format";
import { CALENDAR_TONE_COLORS, STATUS_TONES, TONES, statusMeta } from "./status-tones";

type ListData = FunctionReturnType<typeof api.bookings.admin.listForAdmin>;
export type AdminProperty = ListData["properties"][number];
export type DateBlock = ListData["dateBlocks"][number];

/** What the hotel calendar shows for a booking or block; labels and tones come from `labels.ts` / `status-tones.ts`. */
export type HotelStatus = "pending" | "confirmed" | "paid" | "cancelled" | "hostBlock" | "otaBlock";

/** Legend order. */
export const HOTEL_STATUSES: HotelStatus[] = ["pending", "confirmed", "paid", "cancelled", "hostBlock", "otaBlock"];

/** Label and tone, for `<StatusBadge {...hotelStatus(key)} />`. */
export const hotelStatus = (key: HotelStatus) => statusMeta("hotelBooking", key);

/** Calendar chip colour, the same hue as the badge. */
export const hotelStatusColor = (key: HotelStatus) => CALENDAR_TONE_COLORS[STATUS_TONES.hotelBooking[key]];

export function statusKey(booking: Pick<AdminBooking, "status" | "paymentStatus">): HotelStatus {
  if (booking.status === "cancelled") return "cancelled";
  if (booking.paymentStatus === "paid") return "paid";
  if (booking.status === "confirmed" || booking.status === "completed") return "confirmed";
  return "pending";
}

export function paymentText(booking: Pick<AdminBooking, "paymentStatus" | "paymentMethod" | "paidOn">) {
  return paidOnText(booking) ?? paymentLabel(booking.paymentStatus, booking.paymentMethod);
}

/** Nights in [start, end) as ISO dates. */
export function isoNights(start: string, end: string) {
  const nights: string[] = [];
  for (let day = start; day && day < end; day = addDaysIso(day, 1)) nights.push(day);
  return nights;
}

/** "Sat 14 Nov" for a stay date (with the year outside the current one). */
export function displayDate(iso: string) {
  return isoToDate(iso) ? staffDate(resortMidnight(iso), { weekday: true }) : iso;
}

/** "8–11 Jan", "30 Jan–2 Feb": arrival to departure in the fewest words. */
export function stayRange({ start, end }: { start: string; end: string }) {
  const to = staffDate(resortMidnight(end));
  return start.slice(0, 7) === end.slice(0, 7) ? `${Number(start.slice(8))}–${to}` : `${staffDate(resortMidnight(start))}–${to}`;
}

export function canEditBooking(booking: Pick<AdminBooking, "status" | "paymentStatus">) {
  return booking.status !== "cancelled";
}

/** Only a stay whose guest is not in the villa: one that began ends earlier (Leaving early), it is not cancelled. */
export const canCancelStay = (booking: { status: string; stayStatus?: string }) => booking.status !== "cancelled" && !booking.stayStatus;

export function canBookStaySpa(booking: Pick<AdminBooking, "status" | "paymentStatus" | "checkOut">) {
  return canEditBooking(booking) && booking.checkOut >= serverTodayIso();
}

type Due = { villaDue: number; spaDue: number; extrasDue?: number };

/** What the guest still has to pay: the villa, the stay's spa and its extras, at what the bill asks (stayDue). Every "due" on these screens. */
export const stayBalance = (booking: Due) => booking.villaDue + booking.spaDue + (booking.extrasDue ?? 0);

/** "Stay ฿X · Spa ฿Y · Extras ฿Z", the parts that owe something; nothing when it is the stay alone. */
export function dueParts({ stay, spa, extras = 0 }: { stay: number; spa: number; extras?: number }, currency: string) {
  if (!spa && !extras) return null;
  return [["Stay", stay], ["Spa", spa], ["Extras", extras]].flatMap(([label, amount]) => amount ? [`${label} ${formatMoney(Number(amount), currency)}`] : []).join(" · ");
}

/** Visits of another day staff put on the stay's bill: it asks for them, though nobody owes them yet. */
export const bookedAhead = <T extends { due: number; counted: boolean }>(booking: { stillBooked?: readonly T[] }) => (booking.stillBooked ?? []).filter((visit) => !visit.counted);

/** What Take payment's bill asks: the balance without what is paid on an appointment or a bill of its own, and with those booked ahead (BookedOnBill names them). */
export function checkoutDue(booking: Due & { spaApart: number; extrasApart?: number; stillBooked?: readonly { due: number; counted: boolean }[] }) {
  const owed = stayBalance(booking) - booking.spaApart - (booking.extrasApart ?? 0);
  return owed > 0 ? bookedAhead(booking).reduce((sum, visit) => sum + visit.due, owed) : 0;
}

/** What these stays still have to pay together, one amount per currency. */
export function balanceTotals(bookings: readonly (Parameters<typeof stayBalance>[0] & { currency: string })[]) {
  const totals = new Map<string, number>();
  for (const booking of bookings) totals.set(booking.currency, (totals.get(booking.currency) ?? 0) + stayBalance(booking));
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, text: formatMoney(amount, currency) }));
}

/** Net money the guest has paid, or undefined when nothing was ever received (no balance preview then). Deposits count. */
export function paidForPreview(booking: Parameters<typeof bookingBalance>[0]) {
  const money = bookingBalance(booking);
  return money.gross > 0 || (booking.providerRefundWaived ?? 0) > 0 ? money.paid : undefined;
}

/** Amount still owed (positive) or owed back to the guest (negative) after an edit. */
export function balanceText(total: number, booking: Parameters<typeof bookingBalance>[0], currency: string) {
  const balance = bookingBalance({ ...booking, total }).owed;
  if (balance > 0) return { text: `Balance due ${formatMoney(balance, currency)}`, tone: TONES.warning.text };
  if (balance < 0) return { text: `Credit ${formatMoney(-balance, currency)}`, tone: TONES.success.text };
  return null;
}

/** How money was received or given back, as staff read it. */
export const MONEY_METHOD_LABELS: Record<string, string> = {
  cash: "Cash",
  promptpay: "PromptPay",
  card: "Card",
  transfer: "Transfer",
  other: "Other",
  stripe: "Stripe",
  provider: "Online payment",
  order: "Checkout order",
  unrecorded: "Method not recorded",
};

export const PAYMENT_ORIGIN_LABELS: Record<string, string> = {
  manual: "Recorded on the booking",
  pos: "Paid at checkout",
  online: "Paid online",
};

/** Methods staff choose for a desk payment, and for a refund (Stripe = refunded in the Stripe dashboard). */
/** Said under a stay search that could not read every old stay for a middle part. */
export const OLDER_STAYS = "Older stays are found only by the start of a name or email, a code or a phone number.";

export const DESK_PAYMENT_METHODS = ["cash", "promptpay", "card", "transfer", "other"] as const;
export const REFUND_METHODS = ["cash", "promptpay", "card", "transfer", "stripe", "other"] as const;
export type DeskPaymentMethod = (typeof DESK_PAYMENT_METHODS)[number];
export type RefundMethod = (typeof REFUND_METHODS)[number];

/** One attempt key per dialog: a retry after a dropped connection is recorded once. */
export function newAttemptKey(prefix: string) {
  return `${prefix}-${crypto.randomUUID()}`;
}

/** Today as the server's booking calendar date (the resort day), which decides the email default. */
export function serverTodayIso() {
  return resortTodayIso(Date.now());
}

/** The server's default for emailing the guest about a change to this stay. */
export function notifyDefault(stay: { checkIn: string; guestEmailsOff?: boolean }) {
  return resolveNotify(undefined, stay);
}

/** A typed amount in whole satang, or null. */
export function parseAmount(text: string): number | null {
  const value = parseMoneyInput(text);
  return Number.isFinite(value) ? value : null;
}

/**
 * Who did something, as staff read it: records keep the sign-in email, so show the part before
 * the @ ("ploy"), or the value as stored when it is already a name ("Guest, in chat").
 */
export function staffLabel(actor: string | undefined) {
  if (!actor) return "";
  const at = actor.indexOf("@");
  return at > 0 ? actor.slice(0, at) : actor;
}

export function payLink(bookingId: string, accessToken: string) {
  return `${window.location.origin}/booking/pay?bookingId=${bookingId}&token=${accessToken}`;
}

export { stayConflicts } from 'convex/shared/overlap';
