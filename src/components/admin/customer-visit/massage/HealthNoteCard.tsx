import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { warningActive } from "convex/shared/visitSteps";
import { resortTodayIso } from "convex/shared/time";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { formatDate } from "@/shared/format/dates";
import { CardShell, RULE_WORDS } from "../health/ui/common";
import { useAboutToday } from "../load/use-about-today";
import type { VisitCardProps } from "../types";

/** What the health check means for this treatment: the rule and who set it, never a result. */
function Rules({ customerId, hideEmpty }: { customerId: Id<"customers">; hideEmpty: boolean }) {
  // As the header asks, so it is one read; here the newest comes first.
  const list = useAboutToday(api.visits.warnings.list, { customerId, today: true });
  const today = resortTodayIso();
  const rules = list?.warnings.flatMap((row) => row.rule && warningActive({ open: true, from: row.from, until: row.until ?? undefined }, today) ? [{ ...row, rule: row.rule }] : [])
    .sort((a, b) => b.at - a.at);
  if (rules && !rules.length && hideEmpty) return null;
  return (
    <CardShell title="From the health check">
      {!rules ? <SkeletonRows label="Loading" rows={2} /> : !rules.length ? <p className="text-sm text-muted-foreground">Nothing that changes the treatment.</p> : (
        <ul className="grid min-w-0 gap-2">
          {rules.map((row) => (
            <li key={row.id} className="grid min-w-0 gap-0.5">
              <p className="text-sm font-semibold">{RULE_WORDS[row.rule]}</p>
              <p className="text-xs text-muted-foreground">{row.by}, {formatDate(row.from)}{row.until ? `. Until ${formatDate(row.until)}` : ""}</p>
            </li>
          ))}
        </ul>
      )}
    </CardShell>
  );
}

export default function HealthNoteCard({ visit, customerId, permissions }: VisitCardProps) {
  return customerId && permissions.includes("care") ? <Rules customerId={customerId} hideEmpty={visit.hideEmpty} /> : null;
}
