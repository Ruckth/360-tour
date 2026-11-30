import type { Tier } from "convex/shared/customerValue";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export const TIER_LABEL: Record<Tier, string> = { none: "No tier", bronze: "Bronze", silver: "Silver", gold: "Gold", platinum: "Platinum" };

/** The earned tier as a small badge; nothing for a customer with no tier yet. Never says VIP. */
export function TierBadge({ tier, className }: { tier: Tier | null | undefined; className?: string }) {
  if (!tier || tier === "none") return null;
  const top = tier === "gold" || tier === "platinum";
  return <Badge variant={top ? "gold" : "outline"} className={cn("px-2 py-0.5", className)} title={`${TIER_LABEL[tier]} tier`}>{TIER_LABEL[tier]}</Badge>;
}
