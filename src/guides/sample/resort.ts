import type { Id } from "convex/_generated/dataModel";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import type { StaffAccessView } from "@/components/admin/admin-access";

/**
 * The one invented resort every sample screen is about: its branches, people, shop items and business profile. Made from
 * the app's own types, with invented names only. A scene takes what it shows and changes its own copy.
 * Dates count from the frame's fixed clock, so call `daysAgo` while the scene is being made.
 */
export const DAY = 86_400_000;
export const daysAgo = (days: number) => Date.now() - days * DAY;

/** Its name says it is a sample: people may see one step, or one picture, and nothing around it. */
export const BUSINESS = "Sample Bay Resort";
export const sampleBranch = () => ({ id: "gbranch" as Id<"branches">, name: "Koh Samui", key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, state: "active" as const });
/** A second branch, for jobs that need two. */
export const sampleOtherBranch = () => ({ id: "gbranch-palmcove" as Id<"branches">, name: "Palm Cove", key: "palm-cove", slug: "palm-cove", state: "active" as const });

/** The sample person every guide is signed in as, and their colleagues' addresses. */
export const EMAIL = "ploy@example.com";
export const COLLEAGUE = { mali: "mali@example.com", narin: "narin@example.com", somchai: "somchai@example.com" };

/** "manager" is a branch manager, "owner" the company owner. */
export const sampleStaff = (role: "owner" | "manager"): StaffAccessView => ({
  email: EMAIL, role, pendingInvitation: null, companyScope: role === "owner",
  branches: [sampleBranch()],
  stockBranchIds: [sampleBranch().id],
  marketingInvitation: null, marketingRole: role === "owner" ? "manager" : null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: role === "owner", settings: role === "owner", bookings: true, services: true,
    customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: role === "owner",
    stock: true, stockCosts: true,
  },
});

/** The shop's items. Prices are in satang. */
const ITEMS = {
  oil: { productName: "Lemongrass massage oil", label: "250 ml", sku: "OIL-LG-250", price: 68_000 },
  robe: { productName: "Spa robe", label: "White / M", sku: "ROBE-WM", price: 185_000 },
  aloe: { productName: "Aloe gel", label: "200 ml", sku: "ALOE-200", price: 42_000 },
  towel: { productName: "Bamboo towel", label: "Bath", sku: "TOWEL-B", price: 59_000 },
  candle: { productName: "Sandalwood candle", label: "180 g", sku: "CANDLE-SW", price: 75_000 },
  toner: { productName: "Rose water toner", label: "100 ml", sku: "TONER-R100", price: 52_000 },
};
export type SampleItem = keyof typeof ITEMS;
export const sampleItem = (item: SampleItem) => ({
  ...ITEMS[item], variantId: `gvariant-${item}` as Id<"productVariants">, productId: `gproduct-${item}` as Id<"products">,
});
/** An item as the stock lists show it. */
export const sampleStockRow = (item: SampleItem, onHand: number) => ({
  ...sampleItem(item), status: "active" as const, onHand, onOrder: 0, revision: 1, needsRecount: false, hasBalance: true, lotTracked: false,
});
