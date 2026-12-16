import type { Id } from "convex/_generated/dataModel";

export function ProfileEarnings({ staffId }: { staffId: Id<"staff"> }) {
  return <p data-staff-id={staffId} className="text-sm text-muted-foreground">Coming soon.</p>;
}
