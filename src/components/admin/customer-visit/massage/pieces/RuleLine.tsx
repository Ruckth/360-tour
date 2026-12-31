import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import type { CustomerPermission } from "convex/shared/customerPermissions";
import { useAboutToday } from "../../load/use-about-today";

/** A doctor's rule that runs today, without any reason: all that someone who treats needs to see. */
export default function RuleLine({ customerId, permissions }: { customerId: Id<"customers">; permissions: readonly CustomerPermission[] }) {
  const rules = useAboutToday(api.visits.warnings.rules, permissions.includes("treat") ? { customerId } : "skip");
  if (!rules?.hold && !rules?.gentle) return null;
  return <p role="status" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm font-semibold">{rules.hold ? "Ask the doctor before treatment" : "Gentle pressure only"}</p>;
}
