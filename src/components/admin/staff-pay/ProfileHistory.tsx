import type { Id } from "convex/_generated/dataModel";

export function ProfileHistory({ staffId }: { staffId: Id<"staff"> }) {
  return <p data-staff-id={staffId} className="text-sm text-muted-foreground">Coming soon.</p>;
}
