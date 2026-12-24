import { useQuery } from "convex/react";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { LIST, fullDate } from "./staff-pay-copy";

/** Every level, commission group, salary and guaranteed-minimum change, decided level requests and the hire date. Changes still to come say "Scheduled". */
export function ProfileHistory({ staffId }: { staffId: Id<"staff"> }) {
  const history = useQuery(api.services.pay.profile.history, { staffId });
  return (
    <section aria-labelledby="profile-history" className="grid gap-2">
      <h3 id="profile-history" className="flex items-center gap-1.5 text-sm font-semibold">
        <History aria-hidden className="size-4 text-muted-foreground" />History
      </h3>
      {history === undefined ? <Spinner label="Loading history" />
        : !history.enabled ? null
          : (
            <ul className={LIST}>
              {history.rows.map((row) => (
                <li key={row.key} className="flex items-start gap-3 px-3 py-2.5 text-sm sm:px-4">
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium [overflow-wrap:anywhere]">
                      {row.what}
                      {row.scheduled ? <Badge variant="outline" className="ml-1.5">Scheduled</Badge> : null}
                    </span>
                    <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">{row.why}</span>
                  </span>
                  <span className="shrink-0 text-xs whitespace-nowrap text-muted-foreground">{fullDate(row.date)}</span>
                </li>
              ))}
            </ul>
          )}
    </section>
  );
}
