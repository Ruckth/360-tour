import type { MarketingRole } from '../shared/marketingAccess';
import { refuse } from '../shared/refuse';

export function requireEditableDraft(
  access: { role: MarketingRole | "admin" | null },
  existing: { status: string } | null,
) {
  if (access.role === "marketer" && existing && existing.status !== "draft")
    refuse("refused", "Marketers may edit drafts only");
}
