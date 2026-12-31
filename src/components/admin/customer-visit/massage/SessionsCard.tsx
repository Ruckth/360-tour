import { api } from "convex/_generated/api";
import { lastUsableAt } from "convex/shared/commerce";
import type { Id } from "convex/_generated/dataModel";
import { SkeletonRows } from "@/components/admin/admin-bulk";
import { formatDate } from "@/shared/format/dates";
import { CardShell } from "../health/ui/common";
import { useAboutToday } from "../load/use-about-today";
import type { VisitCardProps } from "../types";

/** Package sessions left. Read only: using one stays in Checkout. */
function Packages({ customerId, hideEmpty }: { customerId: Id<"customers">; hideEmpty: boolean }) {
  const data = useAboutToday(api.visits.care.packages, { customerId });
  if (data && !data.packages.length && hideEmpty) return null;
  return (
    <CardShell title="Sessions left">
      {!data ? <SkeletonRows label="Loading sessions" rows={2} /> : !data.packages.length ? <p className="text-sm text-muted-foreground">No package sessions.</p> : (
        <ul className="grid min-w-0 gap-3">
          {data.packages.map((item, index) => (
            <li key={index} className="grid min-w-0 gap-0.5">
              <p><span className="text-2xl font-semibold tabular-nums">{item.left}</span> <span className="text-sm text-muted-foreground">of {item.total}</span></p>
              <p className="text-sm break-words">{item.name}{item.at ? ` at ${item.at}` : ""}. Use by {formatDate(lastUsableAt(item.until))}.</p>
              {item.left === 1 ? <p className="text-sm font-medium">Last session.</p> : null}
            </li>
          ))}
        </ul>
      )}
      {data?.more ? <p className="text-xs text-muted-foreground">There are more packages. See Money.</p> : null}
    </CardShell>
  );
}

export default function SessionsCard({ visit, customerId }: VisitCardProps) {
  return customerId ? <Packages customerId={customerId} hideEmpty={visit.hideEmpty} /> : null;
}
