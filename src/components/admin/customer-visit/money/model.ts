import type { api } from "convex/_generated/api";
import type { FunctionReturnType } from "convex/server";
import { PAPER_TITLES } from "@/components/receipt/paper-words";
import type { TransactionRow } from "@/components/admin/customers/customer-transactions";

/** The Money tab's own rules: which papers belong to which row, where a paper was last sent, and how rows are searched and ordered. */

export type Paper = FunctionReturnType<typeof api.pos.taxDocuments.list>["papers"][number];
export type MoneyRow = Extract<TransactionRow, { kind: "stay" | "bill" | "receipt" | "visit" }>;

const sourceKey = (source: Paper["source"]) => !source ? null : "orderId" in source ? `o:${source.orderId}` : "appointmentId" in source ? `a:${source.appointmentId}` : `b:${source.bookingId}`;

function rowSource(row: TransactionRow) {
  switch (row.kind) {
    case "receipt": case "bill": return `o:${row.orderId}`;
    case "visit": return `a:${row.appointmentId}`;
    case "stay": return `b:${row.bookingId}`;
    default: return null;
  }
}

/** Each row's papers, oldest first, so a refund stands after its receipt. */
export function papersByRow(rows: readonly TransactionRow[], papers: readonly Paper[]) {
  const bySource = new Map<string, Paper[]>();
  for (const paper of [...papers].sort((a, b) => a.at - b.at)) {
    const key = sourceKey(paper.source);
    if (key) bySource.set(key, [...bySource.get(key) ?? [], paper]);
  }
  return new Map(rows.map((row) => [row.key, bySource.get(rowSource(row) ?? "") ?? []]));
}

/** The paper to hand over for a row: the tax invoice that counts, else the receipt, else the invoice. */
export function primaryPaper(papers: readonly Paper[]) {
  const live = papers.filter((paper) => paper.status === "issued");
  return (["taxInvoice", "receipt", "invoice"] as const).map((kind) => [...live].reverse().find((paper) => paper.kind === kind)).find(Boolean);
}

export const paperName = (paper: Pick<Paper, "kind" | "number">) => `${PAPER_TITLES[paper.kind][0]} ${paper.number ?? ""}`.trim();

export type SendAddress = { way: "email" | "whatsapp"; to: string };
/** Where the last paper went, else what the paper says about its buyer. */
export function sendAddress(paper: Paper, all: readonly Paper[]): SendAddress | null {
  const last = all.flatMap((one) => one.events).filter((event) => event.kind === "sent" && event.to && ["email", "whatsapp", "sms"].includes(event.channel ?? "")).sort((a, b) => b.at - a.at)[0];
  if (last) return { way: last.channel === "email" ? "email" : "whatsapp", to: last.to! };
  if (paper.buyer?.email) return { way: "email", to: paper.buyer.email };
  return paper.buyer?.phone ? { way: "whatsapp", to: paper.buyer.phone } : null;
}

export const addressWords = ({ way, to }: SendAddress) => way === "email" ? `email ${to}` : `WhatsApp ${to}`;

export const SORTS = [
  { value: "date", label: "Date" }, { value: "amount", label: "Amount" }, { value: "what", label: "What" }, { value: "status", label: "Status" },
] as const;
export type Sort = (typeof SORTS)[number]["value"];

/** `?doc=`: one paper. A tax paper and a plain receipt live in different tables. */
export const docParam = (ref: Paper["ref"]) => "documentId" in ref ? `d_${ref.documentId}` : `s_${ref.snapshotId}`;
export function paperRefOf(doc: string | undefined): Paper["ref"] | null {
  const match = doc?.match(/^([ds])_([A-Za-z0-9]+)$/);
  if (!match) return null;
  return (match[1] === "d" ? { documentId: match[2] } : { snapshotId: match[2] }) as Paper["ref"];
}
