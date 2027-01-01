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
import en from "../../messages/en.json";
import { registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Staff › Roster inside the real admin frame, on fixture data. Query parameters:
 *   date=YYYY-MM-DD   the week to open (the page's own ?date= deep link)
 *   lastBatch=1       a last change with Undo above the roster
 *   tab=services      the Services tab instead, with its List | Who does what switch
 */
const params = new URLSearchParams(location.search);
const branch = { id: "fx-samui" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" } as const;
const EMAIL = "ploy@auraliscove.co";
const access: StaffAccessView = {
  email: EMAIL, role: "manager", pendingInvitation: null, companyScope: false, branches: [branch], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: false, settings: false,
    bookings: true, services: true, customers: true, orders: true, chats: true,
    properties: true, roster: true, reports: true, marketing: false,
  },
};

// ?layout (layout suite): a long Latin name and a long Thai name.
const names = layoutMode ? [LONG.name, "Malee", LONG.thaiName] : ["Siriporn Chaiyaporn", "Malee", "Anan Wongsakul"];
const staff = names.map((name, i) => ({
  _id: `fxstaff${i}` as Id<"staff">, name, role: "Therapist", color: "teal", avatarUrl: null, status: "active" as const,
}));

// ?layout: a long service name too.
const services = [layoutMode ? LONG.title : "Thai massage", "Aromatherapy"].map((name, i) => ({
  _id: `fxservice${i}` as Id<"services">, _creationTime: 0, name, category: "Spa", durationMin: 60, bufferMin: 0,
  price: 150000, currency: "THB", staffIds: [staff[i]!._id], status: "active" as const,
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
    "services/admin:listStaff": () => staff,
    "services/admin:listServices": () => services,
  },
  mutations: {
    // The copy dialog's preview never answers, so the dialog opens and stays on "Checking…".
    "services/roster:copyWeek": () => new Promise(() => undefined),
  },
});

createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <StaffAccessProvider access={access}>
      <div data-fixture-ready="" className="contents">
        <AdminFrame userEmail={EMAIL}>
          <AdminStaffTabs>
            <AdminStaffBookingsView tab={params.get("tab") === "services" ? "services" : "roster"} />
          </AdminStaffTabs>
        </AdminFrame>
      </div>
    </StaffAccessProvider>
  </IntlProvider>,
);
