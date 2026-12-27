import type { ReportHealth } from "convex/shared/marketingReport";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { pluralize } from "./admin-bulk";

/** What stands beside figures that are kept ready (convex/marketing/private/reportHealth), most important first. */
export type HealthNote = { key: string; title: string; text: string; lines?: string[]; warning?: boolean };

/** What a report's figures are made of. Its corrected amounts are explained when they aren't what a receipt says. */
type Counted = { one: string; many: string; past: string; safe: string; difference: string };
const SALES: Counted = { one: "sale", many: "sales", past: "sale", safe: "Sales and receipts", difference: "from the receipts and put it right." };
export const VISITS: Counted = { one: "visit or fee", many: "visits and fees", past: "visit", safe: "Visits and receipts", difference: "from the records and put it right. The amounts are revenue before VAT, less the costs recorded on the visit." };

export const notReadyNote = ({ past, safe }: Counted = SALES) => ({ title: "Getting your figures ready", text: `Every past ${past} has to be added up once after an update. This usually takes a few minutes, at the latest until tomorrow morning. ${safe} aren’t affected.` });

/** Corrections listed; the server sends one more when there are more. */
const LISTED = 20;

export function healthNotes({ late, updating, fixes }: ReportHealth, { one, many, difference }: Counted = SALES): HealthNote[] {
  const named = late.flatMap((sale) => (sale.title ? [sale.title] : []));
  const notes: HealthNote[] = [];
  if (late.length)
    notes.push({
      key: "late", warning: true, title: `${pluralize(late.length, one, many)} ${late.length === 1 ? "is" : "are"} not up to date`,
      text: `The last change on ${named.length === late.length ? named.join(", ") : late.length === 1 ? `this ${one}` : `these ${many}`} isn’t counted here yet. It is tried again every night.`,
    });
  if (updating)
    notes.push({ key: "updating", title: "Figures are being updated", text: `${pluralize(updating, one, many)} changed a moment ago and ${updating === 1 ? "is" : "are"} being added now.` });
  if (fixes.length)
    notes.push({
      key: "fixes", title: fixes.length > LISTED ? `More than ${LISTED} figures were corrected` : `${pluralize(fixes.length, "figure")} ${fixes.length === 1 ? "was" : "were"} corrected`,
      text: `The nightly check found a difference ${difference}`,
      lines: fixes.slice(0, LISTED).map(({ title, was, now, at }) => `${staffDate(at)}: ${title ?? `A ${one}`}, ${was === now ? `${formatMoney(now)} on another date or with other details` : `${formatMoney(was)} → ${formatMoney(now)}`}`),
    });
  return notes;
}
