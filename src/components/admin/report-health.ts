import type { ReportHealth } from "convex/shared/marketingReport";
import { formatMoney } from "@/shared/format";
import { staffDate } from "@/shared/format/dates";
import { pluralize } from "./admin-bulk";

/** What stands beside figures that are kept ready (convex/marketing/private/reportHealth), most important first. */
export type HealthNote = { key: string; title: string; text: string; lines?: string[]; warning?: boolean };

export const NOT_READY = { title: "Getting your figures ready", text: "Every past sale has to be added up once after an update. This usually takes a few minutes, at the latest until tomorrow morning. Sales and receipts aren’t affected." } as const;

/** Corrections listed; the server sends one more when there are more. */
const LISTED = 20;

export function healthNotes({ late, updating, fixes }: ReportHealth): HealthNote[] {
  const named = late.flatMap((sale) => (sale.title ? [sale.title] : []));
  const notes: HealthNote[] = [];
  if (late.length)
    notes.push({
      key: "late", warning: true, title: `${pluralize(late.length, "sale")} ${late.length === 1 ? "is" : "are"} not up to date`,
      text: `The last change on ${named.length === late.length ? named.join(", ") : late.length === 1 ? "this sale" : "these sales"} isn’t counted here yet. It is tried again every night.`,
    });
  if (updating)
    notes.push({ key: "updating", title: "Figures are being updated", text: `${pluralize(updating, "sale")} changed a moment ago and ${updating === 1 ? "is" : "are"} being added now.` });
  if (fixes.length)
    notes.push({
      key: "fixes", title: fixes.length > LISTED ? `More than ${LISTED} figures were corrected` : `${pluralize(fixes.length, "figure")} ${fixes.length === 1 ? "was" : "were"} corrected`,
      text: "The nightly check found a difference from the receipts and put it right.",
      lines: fixes.slice(0, LISTED).map(({ title, was, now, at }) => `${staffDate(at)}: ${title ?? "A sale"}, ${was === now ? `${formatMoney(now)} on another date or with other details` : `${formatMoney(was)} → ${formatMoney(now)}`}`),
    });
  return notes;
}
