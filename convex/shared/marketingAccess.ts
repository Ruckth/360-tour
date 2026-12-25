import type { Doc } from '../_generated/dataModel';
import { customerPermissionsFor, type CustomerPermission } from './customerPermissions';

export type MarketingRole = Doc<"marketingGrants">["role"];

export type MarketingPermission =
  | "view"
  /** Reports, results and credits: any figure of what was sold or earned. */
  | "sales"
  | "draft"
  | "publish"
  | "serviceFinance"
  | "spend"
  | "partners"
  | "reviewCredits"
  | "manageAccess"
  | "programme"
  | "payouts";

/**
 * What someone's own staff list leaves of their Marketing access, whatever grant they hold: no sales,
 * spend or finance without `money`, no guest or partner details without `openAll`. Nothing changes for
 * an owner, for staff without a list and for Marketing accounts that are not staff.
 */
export type MarketingLimits = { money: boolean; personal: boolean };
export function marketingLimits(staff: { role: "owner" | "manager" | "cashier" | null; customerAccess?: readonly CustomerPermission[] } | null): MarketingLimits {
  if (!staff || staff.role === "owner" || !staff.customerAccess) return { money: true, personal: true };
  const list = customerPermissionsFor(staff.role, staff.customerAccess);
  return { money: list.includes("money"), personal: list.includes("openAll") };
}

export function marketingCapabilities(role: MarketingRole | "admin" | null, { money, personal }: MarketingLimits = { money: true, personal: true }) {
  const finance = money ? role : null;
  return {
    view: role !== null,
    sales: finance !== null,
    draft: role === "admin" || role === "manager" || role === "marketer",
    publish: role === "admin" || role === "manager",
    /** Service profit with the customers' names. */
    serviceFinance: personal && (finance === "admin" || finance === "finance"),
    spend: finance === "admin" || finance === "manager" || finance === "finance",
    partners: role === "admin" || role === "manager",
    reviewCredits: finance === "admin" || finance === "finance",
    manageAccess: role === "admin",
    /** Affiliate programme money and owner rules (owner-only). */
    programme: finance === "admin",
    /** Affiliate statements, withholding and payouts. */
    payouts: finance === "admin" || finance === "finance",
  };
}
