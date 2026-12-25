import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { pluralize } from "@/components/admin/admin-bulk";
import {
  changeText, hasMoney, moneyText, statusText, statusTone, transactionText, transactionWhen, type TransactionFilter, type TransactionRow,
} from "@/components/admin/customers/customer-transactions";
import { formatMoney } from "@/shared/format";
import { paperName, primaryPaper, type Paper, type Sort } from "./model";
import type { Target } from "./pieces/use-take-payment";

/**
 * One row for one thing. A receipt or bill takes in the visits and stays on it and the package, voucher
 * and credit changes it made; a package session goes with its visit. Nothing is left out and nothing is
 * in two rows. No figure is worked out anew: Paid is its members' Paid added up, Amount its bills'.
 */

export type About = FunctionReturnType<typeof api.pos.customerMoney.transactions>["about"][number];
export type Entry = {
  /** The head row's key. */
  key: string;
  /** Every row in it, in the list's order. */
  rows: readonly TransactionRow[];
  head: TransactionRow;
};

type Parent = Extract<TransactionRow, { kind: "bill" | "receipt" }>;
type Source = Extract<TransactionRow, { kind: "visit" | "stay" }>;
const isParent = (row: TransactionRow): row is Parent => row.kind === "bill" || row.kind === "receipt" && !row.voided;
const isSource = (row: TransactionRow): row is Source => row.kind === "visit" || row.kind === "stay";

export function joinRows(rows: readonly TransactionRow[], about: ReadonlyMap<string, About>): Entry[] {
  const group = new Map(rows.map((row) => [row.key, row.key]));
  const find = (key: string): string => {
    const up = group.get(key)!;
    if (up === key) return key;
    const top = find(up);
    group.set(key, top);
    return top;
  };
  const join = (a: TransactionRow, b: TransactionRow) => { group.set(find(a.key), find(b.key)); };
  const parents = new Map<string, Parent>(rows.filter(isParent).map((row) => [row.orderId, row]));
  const visits = new Map<string, Source>(), stays = new Map<string, Source>();
  for (const row of rows) {
    if (row.kind === "visit") visits.set(row.appointmentId, row);
    if (row.kind === "stay") stays.set(row.bookingId, row);
  }
  // Money in two currencies never shares a row.
  const sameMoney = (a: Parent, b: Source) => a.currency === b.currency;
  for (const row of rows) {
    const found = about.get(row.key);
    if (isSource(row) && row.onBill) {
      const bill = parents.get(row.onBill.orderId);
      if (bill && sameMoney(bill, row)) join(row, bill);
    }
    if (isParent(row)) {
      // A second bill for the same stay or visit (paid in parts); one not on any bill keeps its own row.
      for (const source of [...(found?.appointmentIds ?? []).map((id) => visits.get(id)), ...(found?.bookingIds ?? []).map((id) => stays.get(id))]) {
        if (source?.onBill && sameMoney(row, source)) join(source, row);
      }
    }
    if (!hasMoney(row)) {
      const owner = found?.appointmentId ? visits.get(found.appointmentId) : found?.orderId ? parents.get(found.orderId) : undefined;
      if (owner) join(row, owner);
    }
  }
  const members = new Map<string, TransactionRow[]>();
  for (const row of rows) {
    const top = find(row.key);
    const list = members.get(top);
    if (list) list.push(row);
    else members.set(top, [row]);
  }
  return [...members.values()].map((list) => {
    const head = list.find(isParent) ?? list.find(isSource) ?? list[0];
    return { key: head.key, rows: list, head };
  });
}

const sum = (values: readonly (number | null | undefined)[]) => {
  const found = values.filter((value): value is number => typeof value === "number");
  return found.length ? Math.round(found.reduce((total, value) => total + value, 0) * 100) / 100 : null;
};

/**
 * What the row costs and what was paid. A receipt's amount already includes the deposits taken before it;
 * an open bill's is what is left after them, so the deposits shown in this row's Paid are added back:
 * Amount − Paid stays what is due.
 */
export function entryMoney(entry: Entry): { currency: string; amount: number | null; paid: number | null } | null {
  const money = entry.rows.filter(hasMoney);
  if (!money.length) return null;
  const parents = money.filter(isParent);
  const sources = money.filter(isSource);
  const paid = sum(money.map((row) => row.paid));
  if (!parents.length) return { currency: money[0].currency, amount: sum(money.map((row) => row.amount)), paid };
  const owing = parents.filter((row) => row.kind === "bill");
  const deposits = Math.min(sum(owing.map((row) => row.kind === "bill" ? row.deposits : 0)) ?? 0, sum(sources.map((row) => row.paid)) ?? 0);
  const billed = sum(parents.map((row) => row.amount));
  return { currency: parents[0].currency, amount: billed === null ? null : sum([billed, deposits]), paid };
}

const WORST = ["check", "unread", "paying", "unpaid", "partRefunded", "refunded", "paid"] as const;
export type EntryStatus = { text: string; tone: ReturnType<typeof statusTone> };
/** Where the row stands: its bills' worst, else its visit's or stay's own. */
export function entryStatus(entry: Entry): EntryStatus | null {
  const parents = entry.rows.filter(isParent);
  if (parents.length > 1 || parents.length && parents[0].status === "partRefunded") {
    const refunded = sum(parents.map((row) => row.kind === "receipt" ? row.refunded : 0));
    const some = parents.some((row) => row.status === "partRefunded" || row.status === "refunded") && !parents.every((row) => row.status === "refunded");
    const worst = [...parents].sort((a, b) => WORST.indexOf(a.status as (typeof WORST)[number]) - WORST.indexOf(b.status as (typeof WORST)[number]))[0];
    if (some && !["check", "unread", "paying", "unpaid"].includes(worst.status)) return { text: refunded ? `${formatMoney(refunded, parents[0].currency)} refunded` : "Part refunded", tone: "part" };
    return { text: statusText(worst)!, tone: statusTone(worst.status) };
  }
  const row: TransactionRow | undefined = parents.at(0) ?? entry.rows.find(isSource) ?? entry.rows.find(hasMoney);
  if (!row || !hasMoney(row)) return null;
  if (row.status === "package") return { text: "Session used", tone: "quiet" };
  // A visit that has arrived is not "Upcoming".
  if (row.kind === "visit" && (row.status === "upcoming" || row.status === "noPayment") && (row.visitStatus === "arrived" || row.visitStatus === "in_service")) {
    return { text: row.visitStatus === "arrived" ? "Arrived" : "In service", tone: "quiet" };
  }
  return { text: statusText(row)!, tone: statusTone(row.status) };
}

const sourceTitle = (row: Source) => row.kind === "stay" ? `${transactionText(row).title}, ${pluralize(row.nights, "night")}` : row.service;

/** What it was: the visit or stay, or every thing on the receipt by name. */
export function entryTitle(entry: Entry, about: ReadonlyMap<string, About>) {
  const sources = entry.rows.filter(isSource);
  const named = [...new Set(entry.rows.filter(isParent).flatMap((row) => about.get(row.key)?.what ?? []))];
  if (sources.length === 1 && named.length <= 1) return sourceTitle(sources[0]);
  const things = named.length ? named : sources.map(sourceTitle);
  if (!things.length) return transactionText(entry.head).title;
  return things.length > 3 ? `${things.slice(0, 2).join(", ")} and ${things.length - 2} more` : things.join(", ");
}

const METHODS: Record<string, string> = {
  cash: "cash", card: "card", promptpay: "PromptPay", transfer: "transfer", stripe: "card online", provider: "online", order: "on the bill", voucher: "voucher", other: "other", unrecorded: "not recorded",
};

/** Under the title: the numbers of its papers and how it was paid. */
export function entryDetail(entry: Entry, about: ReadonlyMap<string, About>, papers: ReadonlyMap<string, readonly Paper[]>) {
  const parents = entry.rows.filter(isParent);
  const numbers = parents.map((row) => {
    const paper = primaryPaper(papers.get(row.key) ?? []);
    return paper ? paperName(paper) : row.title;
  });
  if (!parents.length) {
    for (const row of entry.rows) {
      const paper = primaryPaper(papers.get(row.key) ?? []);
      if (paper) numbers.push(paperName(paper));
      else if (hasMoney(row) && row.onBill) numbers.push(`On ${row.onBill.title}`);
      else if (row.kind === "receipt") numbers.push(row.title, transactionText(row).detail);
      else if (!hasMoney(row)) numbers.push(transactionText(row).detail);
    }
  }
  const methods = [...new Set(entry.rows.flatMap((row) => about.get(row.key)?.methods ?? []))].map((method) => METHODS[method] ?? method);
  const text = [...new Set(numbers), ...methods].filter(Boolean).join(", ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const entryWhen = (entry: Entry) => transactionWhen(entry.head);

/**
 * The Amount and Paid cells. Paid only when it says something the amount doesn't. A row with no amount of
 * its own (a stay on somebody else's bill) shows what was paid; a package session says so.
 */
export function entryCells(entry: Entry): { amount: string | null; paid: string | null } {
  const money = entryMoney(entry);
  if (!money) return { amount: changeText(entry.head), paid: null };
  const source = entry.rows.find(isSource);
  if (source?.status === "package" && !entry.rows.some(isParent)) return { amount: "Package", paid: money.paid ? `Paid ${moneyText(money.paid, money.currency)}` : null };
  const shown = money.amount ?? (money.paid || null);
  return {
    amount: shown === null ? null : moneyText(shown, money.currency),
    paid: money.amount !== null && money.paid && money.paid !== money.amount ? `Paid ${moneyText(money.paid, money.currency)}` : null,
  };
}

/** Each entry's papers, oldest first. */
export const entryPapers = (entry: Entry, papers: ReadonlyMap<string, readonly Paper[]>) =>
  [...new Map(entry.rows.flatMap((row) => papers.get(row.key) ?? []).map((paper) => [JSON.stringify(paper.ref), paper])).values()].sort((a, b) => a.at - b.at);

const KINDS: Record<Exclude<TransactionFilter, "all">, (row: TransactionRow) => boolean> = {
  stays: (row) => row.kind === "stay",
  spa: (row) => row.kind === "visit",
  bills: (row) => row.kind === "bill" || row.kind === "receipt",
  credit: (row) => row.kind === "package" || row.kind === "voucher" || row.kind === "credit",
  unpaid: (row) => row.kind === "bill" && row.inUnpaid,
};
export const inFilter = (entry: Entry, filter: TransactionFilter) => filter === "all" || entry.rows.some(KINDS[filter]);

/** Every word of the search is somewhere in the row or in what it holds. */
export function entryMatches(entry: Entry, about: ReadonlyMap<string, About>, papers: ReadonlyMap<string, readonly Paper[]>, search: string) {
  const cells = entryCells(entry);
  const haystack = [
    entryTitle(entry, about), entryDetail(entry, about, papers), entryWhen(entry), entryStatus(entry)?.text, cells.amount, cells.paid,
    ...entry.rows.flatMap((row) => [
      transactionText(row).title, transactionText(row).detail, transactionWhen(row), hasMoney(row) && typeof row.amount === "number" ? moneyText(row.amount, row.currency) : "",
      ...about.get(row.key)?.what ?? [],
    ]),
    ...entryPapers(entry, papers).map(paperName),
  ].join(" ").toLowerCase().replaceAll(",", "");
  return search.toLowerCase().replaceAll(",", "").split(/\s+/).every((word) => haystack.includes(word));
}

/** `date` keeps the server's own order: what is coming up first, then newest. */
export function sortEntries(entries: readonly Entry[], sort: Sort, about: ReadonlyMap<string, About>): readonly Entry[] {
  if (sort === "date") return entries;
  const amount = (entry: Entry) => { const money = entryMoney(entry); return money?.amount ?? money?.paid ?? -1; };
  return [...entries].sort((a, b) => sort === "amount" ? amount(b) - amount(a)
    : sort === "what" ? entryTitle(a, about).localeCompare(entryTitle(b, about))
      : (entryStatus(a)?.text ?? "").localeCompare(entryStatus(b)?.text ?? ""));
}

/** What money can be given back for on a row, or null. A visit or stay on a bill gives it back from that bill. */
export function refundOf(row: TransactionRow): Target | null {
  if (!hasMoney(row) || row.status === "refunded" || !row.paid || row.paid <= 0) return null;
  if (row.kind === "receipt") return row.voided ? null : { orderId: row.orderId };
  if (row.onBill) return null;
  if (row.kind === "visit") return { appointmentId: row.appointmentId };
  return row.kind === "stay" ? { bookingId: row.bookingId } : null;
}

/**
 * A visit's or stay's payments without those of a bill that is in the same row: that bill lists them
 * itself, and nothing is told twice.
 */
export function ownPayments<P extends { onBill: { orderId: string } | null }>(entry: Entry, row: TransactionRow, payments: readonly P[]) {
  if (!isSource(row)) return payments;
  const here = billsIn(entry);
  return payments.filter((payment) => !payment.onBill || !here.has(payment.onBill.orderId));
}

/** The bills in this row. */
export const billsIn = (entry: Entry) => new Set<string>(entry.rows.filter(isParent).map((parent) => parent.orderId));
