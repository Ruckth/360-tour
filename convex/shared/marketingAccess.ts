import type { Doc } from '../_generated/dataModel';

export type MarketingRole = Doc<"marketingGrants">["role"];

export type MarketingPermission =
  | "view"
  | "draft"
  | "publish"
  | "serviceFinance"
  | "spend"
  | "partners"
  | "reviewCredits"
  | "manageAccess"
  | "programme"
  | "payouts";

export function marketingCapabilities(role: MarketingRole | "admin" | null) {
  return {
    view: role !== null,
    draft: role === "admin" || role === "manager" || role === "marketer",
    publish: role === "admin" || role === "manager",
    serviceFinance: role === "admin" || role === "finance",
    spend: role === "admin" || role === "manager" || role === "finance",
    partners: role === "admin" || role === "manager",
    reviewCredits: role === "admin" || role === "finance",
    manageAccess: role === "admin",
    /** Affiliate programme money and owner rules (owner-only). */
    programme: role === "admin",
    /** Affiliate statements, withholding and payouts. */
    payouts: role === "admin" || role === "finance",
  };
}
