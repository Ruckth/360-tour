import type { AppHref, Href } from "@/platform/href";
import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { CHANNEL_LABELS, type ConsentChannel } from "convex/shared/customerConsent";
import { pluralize } from "@/components/admin/admin-bulk";
import { formatMoney } from "@/shared/format";
import { orderPath } from "@/components/checkout/checkout-source";
import type { ChaseFilter } from "./customer-ui";
import { resortDateLabel } from "./customer-value";

export type ChaseQueuePage = FunctionReturnType<typeof api.pos.customerFollowUps.chaseQueue>;
export type ChaseRow = ChaseQueuePage["page"][number];
export type ChaseItem = ChaseRow["item"];
export type ChaseCardData = NonNullable<FunctionReturnType<typeof api.pos.customerFollowUps.customerChase>>;

export const FILTER_LABELS: Record<ChaseFilter, string> = { all: "All", dueNow: "Due now", balances: "Balances", expiring: "Expiring", followUps: "Follow-ups", outreach: "Outreach" };

/** The To chase view in the directory: `?view=chase`, with `&filter=` for one reason. */
export const chasePath = (filter: ChaseFilter = "all"): AppHref => (filter === "all" ? "/admin/customers?view=chase" : `/admin/customers?view=chase&filter=${filter}`);

const OUTCOMES = [
  { value: "sent", label: "Message sent" },
  { value: "reached", label: "Reached" },
  { value: "no_answer", label: "No answer" },
  { value: "left_message", label: "Left a message" },
  { value: "paid", label: "Paid" },
  { value: "not_interested", label: "Not interested" },
  { value: "other", label: "Other" },
] as const;
export type Outcome = (typeof OUTCOMES)[number]["value"];
const outcomeLabel = (value: Outcome) => OUTCOMES.find((outcome) => outcome.value === value)?.label ?? "Other";

/** The outcomes an item offers: outreach is a message staff send (never Paid); the rest are chased, never "sent". */
export const outcomesFor = (kind: ChaseItem["kind"]) => OUTCOMES.filter((outcome) => (kind === "outreach" ? outcome.value !== "paid" : outcome.value !== "sent"));

/** "Email, LINE", or null for none. */
function channelsText(channels: readonly ConsentChannel[] | null) {
  return channels?.length ? channels.map((channel) => CHANNEL_LABELS[channel]).join(", ") : null;
}

/** "Overdue · 28 Nov", "Today", "2 Dec". */
export function dueText(item: Pick<ChaseItem, "due" | "dueState">) {
  if (item.dueState === "today") return "Today";
  return item.dueState === "overdue" ? `Overdue · ${resortDateLabel(item.due)}` : resortDateLabel(item.due);
}

const BILLS_ONLY = "Checkout balance";

/**
 * The reason with its amount or date: "Checkout balance · ฿8,500 across 2 bills", "Stay at Pool Villa · ฿29,400", "Spa gift ends · last day 5 Dec".
 * `amount: false`: the visit page, where "To pay" is the one figure owed (this one counts open bills only).
 */
export function reasonText(item: Pick<ChaseItem, "kind" | "reason" | "amount" | "date" | "count">, { amount = true } = {}) {
  // Named after the stay or visit owed first, when it is on no bill; the rest are "more unpaid".
  if (item.kind === "balance" && item.reason !== BILLS_ONLY) return `${item.reason}${amount ? ` · ${formatMoney(item.amount ?? 0)}` : ""}${item.count > 1 ? `, with ${item.count - 1} more unpaid` : ""}`;
  if (item.kind === "balance" && !amount) return item.count > 1 ? `${item.reason}, ${pluralize(item.count, "bill")}` : item.reason;
  if (item.kind === "balance") return `${item.reason} · ${formatMoney(item.amount ?? 0)}${item.count > 1 ? ` across ${pluralize(item.count, "bill")}` : ""}`;
  if (item.kind === "expiring") return `${item.reason} · last day ${item.date ? resortDateLabel(item.date) : "soon"}${item.count > 1 ? ` (${item.count - 1} more ending soon)` : ""}`;
  return item.reason;
}

/** Who has it: "You", their name, or "Unassigned". */
export const ownerText = (item: Pick<ChaseItem, "owner" | "mine">) => (item.mine ? "You" : item.owner ?? "Unassigned");

/** Outreach: the channels the guest agreed to, or that there are none now. */
export function outreachNote(item: Pick<ChaseItem, "kind" | "channels">) {
  if (item.kind !== "outreach") return null;
  const channels = channelsText(item.channels);
  return channels ? `Agreed to: ${channels}` : "No channel agreed now. Record consent first.";
}

/** The one next action a row offers: open the bill or what is unpaid, view the ledger, or log what happened. */
export function nextAction(item: Pick<ChaseItem, "kind" | "billId">, profileHref?: AppHref): { label: string; href: Href } | { label: string; href: null } {
  // Nothing on a bill yet: the customer's Unpaid list opens the stay or visit it is paid from.
  if (item.kind === "balance") return item.billId ? { label: "Open checkout", href: orderPath(item.billId) } : { label: "See unpaid", href: profileHref ? `${profileHref}#unpaid` : "#unpaid" };
  if (item.kind === "expiring") return { label: "View ledger", href: profileHref ? `${profileHref}#packages` : "#packages" };
  return { label: "Log outcome", href: null };
}

/** The last outcome in a line: "No answer · Rang twice · Mali", "Message sent · LINE · Mali". */
export function lastOutcomeText(item: Pick<ChaseItem, "lastOutcome">) {
  const last = item.lastOutcome;
  if (!last) return null;
  return [outcomeLabel(last.kind), last.channel ? CHANNEL_LABELS[last.channel] : null, last.note, last.by].filter(Boolean).join(" · ");
}

/** What a chase write sends back: the item, and the task and revision the screen showed (null: no task yet). */
export function itemRef(item: Pick<ChaseItem, "kind" | "key" | "followUpId" | "revision">) {
  // Outreach is addressed by what it is about (its key), as balances and expiries by their kind.
  const ref = item.kind === "manual" ? { kind: "manual" as const, followUpId: item.followUpId! } : item.kind === "outreach" ? { kind: "outreach" as const, key: item.key } : { kind: item.kind };
  return { item: ref, expected: item.followUpId && item.revision !== null ? { taskId: item.followUpId, revision: item.revision } : null };
}
