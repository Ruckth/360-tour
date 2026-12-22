import type { MarketingPermission, MarketingRole } from '../shared/marketingAccess';
import { refuse } from '../shared/refuse';

/** Who makes a Marketing change: `ctx.marketing` on the screens, marketingAccessForStaff on an Ask AI card. */
export type MarketingActor = { email: string; role: MarketingRole | "admin" | null; capabilities: Record<MarketingPermission, boolean> };

/** The refusal requireMarketingPermission gives, for an actor already resolved. */
export function requireActorPermission(actor: Pick<MarketingActor, "capabilities">, permission: MarketingPermission) {
  if (!actor.capabilities[permission]) refuse("not_authorized", "Not authorized");
}

export function requireEditableDraft(
  access: { role: MarketingRole | "admin" | null },
  existing: { status: string } | null,
) {
  if (access.role === "marketer" && existing && existing.status !== "draft")
    refuse("refused", "Marketers may edit drafts only");
}
