import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import type { Range } from "convex/shared/schedule";
import { resortDateTime } from "convex/shared/time";
import { timeUse } from "convex/shared/timeUse";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { IntlProvider } from "use-intl";
import { createRoot } from "react-dom/client";
import { AdminFrame } from "@/components/admin/AdminShell";
import { AdminStaffBookingsView } from "@/components/admin/AdminStaffBookingsView";
import { AdminStaffTabs } from "@/components/admin/AdminStaffTabs";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import commerceEn from "../../messages/commerce/en.json";
import en from "../../messages/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Staff › Roster inside the real admin frame, on fixture data. Query parameters:
 *   date=YYYY-MM-DD   the week to open (the page's own ?date= deep link)
 *   lastBatch=1       a last change with Undo above the roster
 *   tab=services|staff|addons  that tab instead: Services with its List | Who does what switch, Therapists, or Add-ons
 *   role=owner        signed in as the owner, who also manages sign-ins (a manager by default)
 *   theme=dark        the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const owner = params.get("role") === "owner";
const tab = (["services", "staff", "addons"] as const).find((value) => value === params.get("tab")) ?? "roster";
const branch = { id: "fx-samui" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" } as const;
const EMAIL = "ploy@auraliscove.co";
const access: StaffAccessView = {
  email: EMAIL, role: owner ? "owner" : "manager", pendingInvitation: null, companyScope: false, branches: [branch], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: owner, settings: owner,
    bookings: true, services: true, customers: true, orders: true, chats: true,
    properties: true, roster: true, reports: true, marketing: false,
  },
};

// ?layout (layout suite): a long Latin name and a long Thai name.
const names = layoutMode ? [LONG.name, "Malee", LONG.thaiName] : ["Siriporn Chaiyaporn", "Malee", "Anan Wongsakul"];
const staff = names.map((name, i) => ({
  _id: `fxstaff${i}` as Id<"staff">, name, role: "Therapist", color: "teal", avatarUrl: null, status: "active" as const, updatedAt: 1,
  workingHours: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: "09:00", end: "17:00" })),
  breaks: [1, 2, 3, 4, 5].map((weekday) => ({ weekday, start: "12:00", end: "13:00", label: "Lunch" })),
}));
const archivedStaff = { ...staff[1]!, _id: "fxstaff9" as Id<"staff">, name: "Dao Kaewmanee", status: "archived" as const };

// ?layout: a long service name too.
const services = [layoutMode ? LONG.title : "Thai massage", "Aromatherapy"].map((name, i) => ({
  _id: `fxservice${i}` as Id<"services">, _creationTime: 0, name, category: "Spa", durationMin: 60, bufferMin: 0,
  price: 150000, currency: "THB", staffIds: [staff[i]!._id], status: "active" as const,
}));
const addOns = [["Hot stones", 50000, 15], ["Oil upgrade", 30000, 0], ["Foot scrub", 45000, 20]].map(([name, price, durationMin], i) => ({
  _id: `fxaddon${i}`, _creationTime: 0, name, price, currency: "THB", durationMin, categories: i < 2 ? ["Spa"] : [], serviceIds: i < 2 ? [] : [services[0]!._id],
  status: i === 2 && !params.has("allOffered") ? "archived" : "active", createdAt: 0, updatedAt: 0,
}));

registerFixtureFunctions({
  queries: {
    "services/cover:needsCover": () => ({ more: false, rows: layoutMode ? [] : [10, 14].map((at, i) => ({ appointmentId: `fxaway${i}`, staffId: staff[0]!._id, start: resortDateTime("2026-11-13", `${at}:00`), until: resortDateTime("2026-11-13", `${at + 1}:00`) })) }),
    "services/roster:getWeek": (args) => {
      const { weekStart } = args as { weekStart: string };
      const dates = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
      const hour = (date: string, at: number) => resortDateTime(date, `${String(at).padStart(2, "0")}:00`);
      return {
        dates,
        // Person n has n+1 hours booked on each of the first five days, so the bars differ.
        time: staff.map(({ _id }, n) => ({
          staffId: _id,
          ...timeUse(
            [hour(weekStart, 0), hour(addDays(weekStart, 7), 0)],
            dates.slice(0, 6).map((date) => [hour(date, 9), hour(date, 17)]),
            [[hour(dates[3], 0), hour(addDays(dates[3], 1), 0)], ...dates.map((date): Range => [hour(date, 12), hour(date, 13)])],
            dates.slice(0, 5).map((date) => ({ start: hour(date, 9), end: hour(date, 10 + (n % 3)), blockedUntil: hour(date, 10 + (n % 3)) + 900_000 })),
          ),
        })),
        staff: staff.map(({ _id, name, role, color, avatarUrl }) => ({ _id, name, role, color, avatarUrl })),
        cells: staff.flatMap((person) => dates.map((date, col) => ({
          staffId: person._id, date,
          shifts: col === 6 ? [] : [{ start: "09:00", end: "17:00" }],
          breaks: col === 6 ? [] : [{ start: "12:00", end: "13:00", label: "Lunch" }],
          note: null, override: col === 4, patternHistoryKnown: true, patternKnownFrom: null,
          appointments: col === 2 ? 3 : 0, timeOff: col === 3 ? ["Annual leave"] : [],
        }))),
        lastBatch: params.has("lastBatch")
          ? { batchId: "fxbatch" as Id<"rosterBatches">, label: "Morning on 21 cells", createdAt: 0, status: "done", running: false, undoing: false }
          : null,
      };
    },
    "services/admin:listStaff": () => tab === "staff" ? [...staff, archivedStaff] : staff,
    "services/admin:listServices": () => services,
    "services/admin:countUpcomingAppointments": () => 3,
    "services/admin:upcomingOptionUsage": () => [{ durationMin: 60, count: 2 }],
    "services/admin:serviceSupplies": () => ({ lines: [{ variantId: "fxoil", productName: "Lemongrass oil", label: "1 litre", sku: "OIL-1", unit: "ml", active: true, quantity: 30 }] }),
    "services/admin:listTimeOffPage": (args) => (args as { range: string }).range === "upcoming" ? [
      { _id: "fxoff1", staffId: staff[0]!._id, start: resortDateTime("2026-11-20", "00:00"), end: resortDateTime("2026-11-23", "00:00"), label: "Annual leave" },
      { _id: "fxoff2", staffId: staff[0]!._id, start: resortDateTime("2026-12-02", "13:00"), end: resortDateTime("2026-12-02", "17:00"), label: "Training" },
    ] : [],
    "services/addOns:listAddOns": () => addOns,
    "services/intake:linkedAccounts": () => [{ staffId: staff[0]!._id, email: "siriporn@example.com" }],
    "auth/staffAccess:listPeople": () => [],
    "notifications/lineLinks:status": () => ({ linkedAt: null, ready: true }),
  },
  mutations: {
    // The copy dialog's preview never answers, so the dialog opens and stays on "Checking…".
    "services/roster:copyWeek": () => new Promise(() => undefined),
  },
});

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={{ ...en, ...commerceEn }}>
    <StaffAccessProvider access={access}>
      <div data-fixture-ready="" className="contents">
        <AdminFrame userEmail={EMAIL}>
          <AdminStaffTabs>
            <AdminStaffBookingsView tab={tab} />
          </AdminStaffTabs>
        </AdminFrame>
      </div>
    </StaffAccessProvider>
  </IntlProvider>,
);
