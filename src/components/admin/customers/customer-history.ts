import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { TAGS_PER_CUSTOMER } from "convex/shared/customerTags";
import { pluralize } from "@/components/admin/admin-bulk";
import { formatDate, formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { stayDates, stayStatusText } from "./customer-stays";

type TimelinePage = FunctionReturnType<typeof api.pos.customerHistory.customerTimeline>;
export type TimelineEvent = TimelinePage["events"][number];
export type Balances = FunctionReturnType<typeof api.pos.customerHistory.customerBalances>;
export type LedgerItem = Balances["items"][number];
export type Unpaid = FunctionReturnType<typeof api.pos.customerHistory.customerUnpaid>;

const SESSION_CHANGES: Record<string, string> = {
  issue: "Package bought", use: "Session used", restore: "Session given back", no_show: "Session used for a no-show",
  waive: "No-show forgiven", transfer: "Transferred", expire: "Ended", cancel: "Cancelled", cancel_reversed: "Cancellation undone", edit: "Changed",
};
const VOUCHER_CHANGES: Record<string, string> = {
  issue: "Voucher bought", spend: "Voucher used", refund_credit: "Refund added", revoke: "Voucher revoked", disable: "Voucher turned off",
  reissue: "New code issued", expire: "Voucher ended", edit: "Voucher changed", transfer: "Transferred",
};
const CREDIT_CHANGES: Record<string, string> = {
  issue: "Credit bought", spend: "Credit used", refund_credit: "Refund added to credit", revoke: "Credit reversed", transfer: "Moved by a merge",
};
const PROFILE_CHANGES: Record<string, string> = { created: "Profile created", edited: "Profile edited", archived: "Profile archived", restored: "Profile restored" };

const sessions = (count: number) => pluralize(count, "session");

/** One history row in plain words: a title, a detail line, and the amount when it has one. */
export function eventText(event: TimelineEvent): { title: string; detail: string; amount: string | null } {
  switch (event.kind) {
    case "stay":
      return { title: `Stay at ${event.property}`, detail: `${stayDates(event)} · ${pluralize(event.nights, "night")} · ${stayStatusText(event)}`, amount: null };
    case "receipt":
      return {
        title: event.title,
        detail: event.voided ? (event.noMoneyReceived ? "Voided · no money received" : "Voided")
          : event.refunded === null ? "Paid · refunds couldn't be read here" : event.refunded > 0 ? `Paid · ${formatMoney(event.refunded, event.currency)} refunded` : "Paid",
        amount: formatMoney(event.total, event.currency),
      };
    case "visit":
      return { title: event.service, detail: `With ${event.staff} · ${event.status === "no_show" ? "No-show" : "Completed"}`, amount: null };
    case "package":
      return { title: event.label, detail: `${SESSION_CHANGES[event.change] ?? "Changed"} · ${event.before} → ${sessions(event.after)} left`, amount: null };
    case "voucher":
      return { title: event.label, detail: `${VOUCHER_CHANGES[event.change] ?? "Voucher changed"} · ${formatMoney(event.before)} → ${formatMoney(event.after)} left`, amount: null };
    case "credit": {
      const change = event.change === "edit" ? (event.after >= event.before ? "Credit added" : "Credit removed") : CREDIT_CHANGES[event.change] ?? "Credit changed";
      return { title: event.label, detail: [`${change} · ${formatMoney(event.before)} → ${formatMoney(event.after)} left`, event.reason].filter(Boolean).join(" · "), amount: null };
    }
    case "link": {
      const how = event.source === "auto" ? " from matching contact" : event.source === "staff" ? " by staff" : "";
      const title = !event.linkedHere ? "Stay unlinked" : event.change === "merged" ? "Stay moved here by a merge" : `Stay linked${how}`;
      return { title, detail: `${event.property} · ${stayDates(event)}`, amount: null };
    }
    case "profile":
      return { title: profileTitle(event), detail: profileDetail(event), amount: null };
    case "chat":
      return { title: `${CHANNELS[event.channel]} chat started`, detail: [event.name, "Linked by staff"].filter(Boolean).join(" · "), amount: null };
  }
}

/** A chat channel's name as staff know it. */
export const CHANNELS = { web: "Website", whatsapp: "WhatsApp", line: "LINE", facebook: "Messenger", instagram: "Instagram", email: "Email", sms: "SMS" } as const;

/** A merge row names the other profile; on a profile merged into this one, it names that profile too. */
function profileTitle(event: Extract<TimelineEvent, { kind: "profile" }>) {
  const other = event.other;
  const here = event.from ?? "this profile";
  if (event.change === "merge_started") return other ? (other.into ? `Merge into ${other.name} started` : `Merge of ${other.name} into ${here} started`) : "Merge started";
  if (event.change === "merged") return other ? (other.into ? `Merged into ${other.name}` : `${other.name} merged into ${here}`) : "Merge finished";
  // Tags (Customers redesign PR 2): the tag's name as it was then.
  const tag = event.tags?.[0];
  if (event.change === "tag_added") return tag ? `Tag ${tag} added` : "Tag added";
  if (event.change === "tag_removed") return tag ? `Tag ${tag} removed` : "Tag removed";
  if (event.change === "tags_not_moved") return `${pluralize(event.tags?.length ?? 0, "tag")} not moved by the merge`;
  return PROFILE_CHANGES[event.change] ?? "Profile changed";
}

function profileDetail(event: Extract<TimelineEvent, { kind: "profile" }>) {
  if (event.change === "merged" && event.movedOrders !== null) return movedText(event.movedOrders, event.movedStays);
  if (event.change === "tags_not_moved") return `${event.tags?.join(", ") ?? ""} · the kept customer already had ${TAGS_PER_CUSTOMER} tags`;
  return "";
}

function movedText(orders: number, stays: number | null) {
  return stays === null ? `${pluralize(orders, "order")} moved` : `${pluralize(orders, "order")} and ${pluralize(stays, "stay")} moved`;
}

/** "November 2026": the timeline's month heading, in resort time. */
const monthOf = (at: number) => formatDate(at, { style: "monthYear" });

/** Consecutive events grouped by resort month, newest first as the server sent them. */
export function byMonth(events: readonly TimelineEvent[]) {
  const groups: { month: string; events: TimelineEvent[] }[] = [];
  for (const event of events) {
    const month = monthOf(event.at);
    const last = groups.at(-1);
    if (last?.month === month) last.events.push(event);
    else groups.push({ month, events: [event] });
  }
  return groups;
}

const STATE_LABELS: Record<LedgerItem["state"], string> = { active: "Active", paused: "Paused", held: "Held for a return", expired: "Ended", used: "Used up", disabled: "Turned off" };

/**
 * A ledger row in plain words: what is left, when it ends, and when it was last used. `creditUsable`:
 * Checkout takes credit now; until then credit is "Recorded", not "Available".
 */
export function ledgerText(item: LedgerItem, creditUsable = false) {
  const credit = item.kind === "credit";
  const left = credit ? `${formatMoney(item.balance)} ${creditUsable ? "available" : "recorded"}` : item.kind === "voucher" ? `${formatMoney(item.balance)} of ${formatMoney(item.total)} left`
    // Goodwill sessions come on top of the ones sold.
    : item.balance > item.total ? `${sessions(item.balance)} left` : `${item.balance} of ${sessions(item.total)} left`;
  const ends = item.validThrough === null ? "No end date" : `${item.state === "expired" ? "Ended" : "Valid through"} ${staffDate(item.validThrough)}`;
  const used = item.lastUsedAt === null ? "Not used yet" : `Last used ${staffDate(item.lastUsedAt)}`;
  const state = credit && item.state === "active" ? (creditUsable ? "Available" : "Recorded") : STATE_LABELS[item.state];
  return { left, ends, used, state };
}

/** The Balances tile's hint: what can be used now, without suggesting vouchers or sessions can't when only credit is waiting. */
export function balancesHint(summary: Balances["summary"]) {
  const others = summary.voucherBalance > 0 || summary.sessions > 0;
  if (!summary.creditBalance) return others ? "Vouchers and package sessions that can be used now" : "No packages, vouchers or credit that can be used now";
  if (summary.creditUsable) return "Vouchers, credit and package sessions that can be used now";
  return others ? "Vouchers and package sessions can be used now. Credit can't be used at Checkout yet." : "Recorded credit. It can't be used at Checkout yet.";
}

/** The Money card's Balances line: "฿1,700 in vouchers · ฿500 credit · 6 sessions", or null when nothing is usable. */
export function balancesText(summary: Balances["summary"]) {
  const parts = [
    summary.voucherBalance ? `${formatMoney(summary.voucherBalance)} in vouchers` : "",
    summary.creditBalance ? `${formatMoney(summary.creditBalance)} credit` : "",
    summary.sessions ? sessions(summary.sessions) : "",
  ].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}

const notAdded = (count: number) => (count === 1 ? "it isn't" : "they aren't");

/** Why the Unpaid amount may not be the whole story, in plain words. */
export function unpaidNotes(unpaid: Unpaid) {
  return [
    unpaid.moreBills && "Only the latest 20 open bills are added up.",
    unpaid.checkPayment && `${pluralize(unpaid.checkPayment, "bill has", "bills have")} a payment to check in Checkout, so ${notAdded(unpaid.checkPayment)} added up.`,
    unpaid.awaitingApproval && `${pluralize(unpaid.awaitingApproval, "bill is", "bills are")} waiting for a manager's approval, so ${notAdded(unpaid.awaitingApproval)} added up.`,
    unpaid.couponReview && `${pluralize(unpaid.couponReview, "bill has", "bills have")} a coupon to check in Checkout, so ${notAdded(unpaid.couponReview)} added up.`,
    unpaid.reviewRows && `${pluralize(unpaid.reviewRows, "bill has", "bills have")} an item that changed since it was added (a stay, appointment, product or package). Update ${unpaid.reviewRows === 1 ? "it" : "them"} in Checkout; until then ${notAdded(unpaid.reviewRows)} added up.`,
    unpaid.unchecked && `${pluralize(unpaid.unchecked, "bill", "bills")} couldn't be checked here, so ${notAdded(unpaid.unchecked)} added up.`,
    unpaid.moreUnbilled && "There are more unpaid stays or visits than are added up here.",
    unpaidByCurrency(unpaid).length > 1 && "Bills in different currencies are shown separately, never added together.",
  ].filter((note): note is string => Boolean(note));
}

type Bill = Unpaid["bills"][number];
/** A stay or visit that is owed but on no bill yet. */
export type Unbilled = Unpaid["unbilled"][number];

/** Anything owed or to check: bills, and stays and visits on no bill. */
export const owesSomething = (unpaid: Unpaid) => unpaid.bills.length > 0 || unpaid.unbilled.length > 0;

/** A bill Checkout can take payment on as it stands, so its amount is known. */
const priced = (bill: Bill) => bill.state === "due" || bill.state === "paying";

/** What payable bills, stays and visits owe per currency, THB first, never added across currencies. */
function unpaidByCurrency(unpaid: Unpaid) {
  const totals = new Map<string, { due: number; count: number }>();
  for (const { currency, due } of [...unpaid.bills.filter(priced), ...unpaid.unbilled.map((item) => ({ currency: item.currency, due: item.owed }))]) {
    const total = totals.get(currency) ?? { due: 0, count: 0 };
    totals.set(currency, { due: total.due + due, count: total.count + 1 });
  }
  return [...totals].map(([currency, total]) => ({ currency, ...total })).sort((a, b) => Number(b.currency === "THB") - Number(a.currency === "THB") || a.currency.localeCompare(b.currency));
}

/**
 * The Unpaid tile's figure and line: what the payable bills owe in their own currency ("US$120", never
 * "฿0" for a foreign bill); with several currencies, the bill count leads and each currency's subtotal
 * follows. When none can be paid as they stand, how many need checking instead of "฿0".
 */
export function unpaidHeadline(unpaid: Unpaid) {
  const toCheck = unpaid.checkPayment + unpaid.awaitingApproval + unpaid.couponReview + unpaid.reviewRows + unpaid.unchecked;
  if (!owesSomething(unpaid)) return { value: formatMoney(0), hint: "No open bills" };
  const totals = unpaidByCurrency(unpaid);
  const payable = totals.reduce((sum, total) => sum + total.count, 0);
  if (!payable) return { value: "To check", hint: `${pluralize(Math.max(toCheck, unpaid.bills.length), "open bill needs", "open bills need")} checking in Checkout` };
  const rest = `${toCheck ? `, ${toCheck} more to check` : ""}${unpaid.moreBills ? " (latest 20)" : ""}`;
  // A stay or visit is owed by name; bills keep their count.
  const names = unpaid.unbilled.slice(0, 2).map((item) => item.title), others = unpaid.unbilled.length - names.length, bills = payable - unpaid.unbilled.length;
  const across = names.length ? [...names, others || unpaid.moreUnbilled ? `${others || "some"} more` : "", bills ? pluralize(bills, "open bill") : ""].filter(Boolean).join(", ") : `Across ${pluralize(payable, "open bill")}`;
  const amounts = totals.map((total) => formatMoney(total.due, total.currency));
  if (totals.length === 1) return { value: amounts[0], hint: `${across}${rest}` };
  return { value: names.length ? `${payable} unpaid` : pluralize(payable, "open bill"), hint: `${amounts.join(" · ")}${rest}` };
}

/** A bill's line on the Money card: why it isn't added up, or what it owes. */
export function billText(bill: Bill) {
  switch (bill.state) {
    case "checkPayment": return { note: "Check payment", amount: "In Checkout" };
    case "awaitingApproval": return { note: "Waiting for approval", amount: "In Checkout" };
    case "couponReview": return { note: "Coupon needs review", amount: "In Checkout" };
    case "reviewRows": return { note: "Rows changed", amount: "In Checkout" };
    case "unchecked": return { note: "Not checked", amount: "In Checkout" };
    case "paying": return { note: "Paying", amount: formatMoney(bill.due, bill.currency) };
    default: return { note: null, amount: formatMoney(bill.due, bill.currency) };
  }
}
