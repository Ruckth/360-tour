import type { FunctionReturnType } from "convex/server";
import type { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { changedSince, COUNT_LATE_MS } from "convex/shared/cashCount";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { RESORT_BRANCH_KEY } from "convex/shared/resortBranch";
import { resortTodayIso } from "convex/shared/time";
import { createRoot } from "react-dom/client";
import { IntlProvider } from "use-intl";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { AdminFrame } from "@/components/admin/AdminShell";
import { CashCountView } from "@/components/admin/cash-count/CashCountView";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { addDaysIso } from "@/lib/booking/dates";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import en from "../../messages/en.json";
import "@/app.css";

/*
 * The end-of-day count on fixture data, with the server's own rules in short. Query parameters:
 *   role=till|manager   a cashier with only the till (the default), or a manager
 *   seen=1              a colleague counted already today
 *   path=               the address the page thinks it has
 * `fixture-late-sale` adds a cash sale and a refund, as if taken after the count.
 */
type Day = NonNullable<FunctionReturnType<typeof api.pos.cashCounts.day>>;
type Method = NonNullable<Day["expected"]>["methods"];
const params = new URLSearchParams(location.search), manager = params.get("role") === "manager", me = manager ? "nok@example.com" : "ploy@example.com";
const today = resortTodayIso(), yesterday = addDaysIso(today, -1);
let methods: Method = [
  { method: "transfer", in: 1_200_000, out: 0 }, { method: "cash", in: 1_175_000, out: 25_000 }, { method: "promptpay", in: 2_340_000, out: 0 }, { method: "card", in: 4_815_050, out: 120_000 }, { method: "stripe", in: 2_890_000, out: 0 },
];
type Saved = { id: string; day: string; by: string; at: number; counted: number; float: number; methods: Method; left?: number; note?: string };
const counts: Saved[] = [{ id: "count0", day: yesterday, by: "nok@example.com", at: Date.now() - 86_400_000, counted: 980_000, float: 100_000, methods: [{ method: "cash", in: 880_000, out: 0 }], left: 100_000, note: "Rest to the bank" }];
if (params.get("seen")) counts.unshift({ id: "count1", day: today, by: "mint@example.com", at: Date.now() - 3_600_000, counted: 1_234_000, float: 100_000, methods });
const id = (value: string) => value as Id<"cashCounts">;

registerFixtureFunctions({
  queries: {
    "pos/cashCounts:day": (args): Day => {
      const { day } = args as { day: string };
      const of = counts.filter((one) => one.day === day), before = counts.find((one) => one.day < day), now = day === resortTodayIso() || day === today ? methods : counts.find((one) => one.day === day)?.methods ?? [];
      const open = manager || of.some((one) => one.by === me), start = of[0] ? { amount: of[0].float, day } : before ? { amount: before.left ?? before.counted, day: before.day } : null;
      return {
        otherDays: manager, start, expected: open ? { methods: now, stillAdding: false, partial: false, otherCurrency: false, otherBranches: false } : null,
        counts: of.map(({ id: key, at, by, ...one }) => ({ _id: id(key), at, by, mine: by === me, ...(open ? { figures: { ...one, changed: changedSince(one.methods, now) } } : {}) })),
      };
    },
  },
  mutations: {
    "pos/cashCounts:count": (args) => {
      const { day, counted, float } = args as { day: string; counted: number; float: number };
      if (!manager && day < resortTodayIso(Date.now() - COUNT_LATE_MS)) throw Object.assign(new Error("over"), { data: { code: "COUNT_DAY_OVER", message: "That day is over. A manager can still count it." } });
      counts.unshift({ id: `count${counts.length + 1}`, day, by: me, at: Date.now(), counted, float, methods });
      return id("count2");
    },
    "pos/cashCounts:describe": (args) => {
      const { countId, note, left } = args as { countId: string; note: string | null; left: number | null };
      Object.assign(counts.find((one) => one.id === countId)!, { note: note ?? undefined, left: left ?? undefined });
      return null;
    },
  },
});
window.addEventListener("fixture-late-sale", () => {
  methods = methods.map((sum) => sum.method === "cash" ? { ...sum, in: sum.in + 30_000, out: sum.out + 5_000 } : sum);
  notifyFixtureStore();
});

const access: StaffAccessView = {
  email: me, role: manager ? "manager" : "cashier", companyScope: false, branches: [{ id: "fx-samui" as Id<"branches">, key: RESORT_BRANCH_KEY, slug: RESORT_BRANCH_KEY, name: "Koh Samui", state: "active" }],
  pendingInvitation: null, marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: manager, operations: manager, manageTeam: false, settings: manager, bookings: manager, services: manager, customers: false, orders: manager, chats: manager,
    properties: manager, roster: manager, reports: manager, marketing: false,
  },
};
createRoot(document.getElementById("root")!).render(
  <IntlProvider locale="en" timeZone="Asia/Bangkok" messages={en}>
    <StaffAccessProvider access={access}><ConfirmProvider><AdminFrame userEmail={me}><CashCountView /></AdminFrame></ConfirmProvider></StaffAccessProvider>
  </IntlProvider>,
);
