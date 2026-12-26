import type { Id } from "convex/_generated/dataModel";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import type { StaffAccessView } from "@/components/admin/admin-access";

export const BRANCH = { id: "gbranch" as Id<"branches">, name: "Koh Samui" };
export const EMAIL = "ploy@example.com";

/** The sample person every guide is signed in as. */
export const access = (role: "owner" | "manager"): StaffAccessView => ({
  email: EMAIL, role, pendingInvitation: null, companyScope: role === "owner",
  branches: [{ ...BRANCH, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, state: "active" }],
  stockBranchIds: [BRANCH.id],
  marketingInvitation: null, marketingRole: role === "owner" ? "manager" : null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: role === "owner", settings: role === "owner", bookings: true, services: true,
    customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: role === "owner",
  },
});
