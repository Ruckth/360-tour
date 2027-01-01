import type { Id } from "convex/_generated/dataModel";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { resortTodayIso } from "convex/shared/time";
import { addDaysIso } from "@/lib/booking/dates";
import { createRoot } from "react-dom/client";
import { AdminTodayView } from "@/components/admin/AdminTodayView";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { Overview } from "@/components/admin/profitability/ProfitOverview";
import type { Report } from "@/components/admin/profitability/report-model";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Admin rows with links or buttons beside them that no fuller fixture renders, for the layout
 * suite's Row checks. An owner with company scope sees every tile and each guest's profile.
 * Query parameters:
 *   part=today    Today: two arrivals, the first linked to a gold-tier profile (View customer)
 *   part=profit   Profitability's metric cards, with October's monthly accounts unconfirmed
 *   scenario=today-extras   the first arrival has breakfast to pay and a dinner a company pays
 *   scenario=today-marketing   Today with the marketing line: 2 referrals to decide, 1 coupon ending
 *   theme=dark    dark app theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const access: StaffAccessView = {
  email: "narin@auraliscove.co", role: "owner", pendingInvitation: null, companyScope: true, branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: true, settings: true, bookings: true, services: true, customers: true,
    orders: true, chats: true, properties: true, roster: true, reports: true, marketing: true,
  },
};

const today = resortTodayIso(Date.now());
const stay = (id: string, guestName: string, owed: number) => ({
  _id: id as Id<"bookings">, guestName, checkIn: today, checkOut: addDaysIso(today, 2),
  status: "confirmed", paymentStatus: "pending", owed, villaDue: owed, spaDue: owed ? 120_000 : 0, spaApart: 0, currency: "THB", propertyId: "villa1",
});
const extras = params.get("scenario") === "today-extras" ? { extrasDue: 140_000, extras: [
  { lineId: "breakfast", orderId: "bill-12", order: "Order #12", name: "Breakfast", qty: 4, amount: 140_000, paid: false, note: "One guest has a nut allergy" },
  { lineId: "dinner", orderId: "bill-13", order: "Order #13", name: "Beach dinner", qty: 2, paid: false, elsewhere: "payer", payer: "Example Travel Company", date: today, time: "19:00" },
] } : {};
registerFixtureFunctions({
  queries: {
    "bookings/admin:listForAdmin": () => ({ complete: true, properties: [], blocks: [], dateBlocks: [], bookings: [{ ...stay("fxbkg000001", layoutMode ? LONG.name : "Maya Lin", 2_600_000), ...extras }, stay("fxbkg000002", "Ken Tanaka", 0)] }),
    "services/admin:listSchedule": () => ({ appointments: [] }),
    "messaging/adminChat:queueCounts": () => ({ waiting: 0, inProgress: 0 }),
    "pos/customerFollowUps:chaseDueCount": () => ({ count: 0, more: false }),
    "bookings/guestLinks:arrivalCustomers": () => [{ bookingId: "fxbkg000001", customerId: "fxcust000001", tier: "gold" }],
    "bookings/guestLinks:todayCustomerLinks": () => [{ bookingId: "fxbkg000001", customerId: "fxcust000001", tier: "gold" }],
    ...(params.get("scenario") === "today-marketing"
      ? { "marketing/touchpoints:todayLine": () => ({ referralsToDecide: 2, referralsCapped: false, couponsEnding: 1, couponsCapped: false }) }
      : {}),
  },
});

const report = {
  summary: {
    revenue: 1_250_000_00, coveredRevenue: 1_100_000_00, missingCount: 2, gross: 640_000_00, costs: { staff: 300_000_00, materials: 120_000_00, tools: 40_000_00 },
    net: null, ltv: 18_500_00, cac: 2_400_00, customerCount: 64, newCount: 21, spend: 50_400_00, unmappedSpend: 0, count: 212, anonymous: 3,
  },
  breakdown: [], missingMonths: ["2026-10"], expenses: [],
} as unknown as Report;

createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}>
    <main className="min-h-dvh bg-background text-foreground" data-fixture-ready="">
      {params.get("part") === "profit"
        ? <div className="mx-auto grid max-w-5xl gap-4 p-4"><Overview report={report} href={() => "/admin/marketing/profitability"} narrowed={false} openMonth={() => {}} /></div>
        : <AdminTodayView />}
    </main>
  </StaffAccessProvider>,
);
