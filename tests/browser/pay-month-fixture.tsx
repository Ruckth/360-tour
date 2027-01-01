import { shiftMonth } from "convex/shared/calendar";
import { dayPayAmount } from "convex/shared/staffPay/dayPay";
import { resortDateTime } from "convex/shared/time";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { PendingPayRequestItem } from "@/components/admin/staff-pay/ApproveLevelSheet";
import { PayScreen } from "@/components/admin/staff-pay/PayScreen";
import type { MonthPerson, MonthReport } from "@/components/admin/staff-pay/month-view";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { enableLiveNavigation } from "./navigation-mock";
import "@/app.css";

/*
 * Staff pay › Month in the first days of January 2027 (the spec sets the clock), with amounts up to seven figures.
 * What is pressed changes the sample's own data. Query parameters:
 *   month=2026-12          the month in the address, as the page keeps it
 *   last=open|closed|paid  where December stands (open: the page opens on it)
 *   request=1              one level-up with a higher salary waits for the owner
 *   theme=dark             the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
enableLiveNavigation();
const DEC = "2026-12", JAN = "2027-01", BY = "owner@example.com";
const CLOSED = resortDateTime("2027-01-03", "18:20");

type Line = MonthPerson["lines"][number];
const id = (text: string) => text as never;
const line = (key: string, amount: number, label: string, over: Partial<Line> = {}): Line => ({ lineId: id(key), kind: "adjustment", amount, label, fromClose: false, createdAt: 1, actor: BY, reason: "Agreed with the team", ...over });
type Seed = Partial<Pick<MonthPerson, "level" | "salary" | "floor" | "bonus" | "topUp" | "pendingTopUp" | "lines" | "earlier">> & { service?: number; product?: number; package?: number };
function person(name: string, color: string, { service = 0, product = 0, package: sold = 0, lines = [], ...over }: Seed): MonthPerson {
  return {
    staffId: id(`fx-${name.split(" ")[0]!.toLowerCase()}`), name, color, avatarUrl: null, onTeam: true, level: null, groupName: "Senior", floor: null,
    salary: { kind: "monthly", amount: 1_800_000, monthFigure: 1_800_000 }, commission: { service, product, package: sold, session: 0, stayAddon: 0 }, commissionTotal: service + product + sold,
    bonus: 0, topUp: 0, adjustments: 0, total: 0, underFloor: null, pendingTopUp: 0, pendingBonuses: [], earlier: [], paid: null, ...over, lines,
  };
}
/** A person's figures from their parts, as the server adds them up. */
const settled = (one: MonthPerson): MonthPerson => {
  const adjustments = one.lines.reduce((sum, row) => sum + (row.kind === "adjustment" ? row.amount : 0), 0);
  return { ...one, adjustments, total: (one.salary.monthFigure ?? 0) + one.commissionTotal + one.bonus + one.topUp + adjustments };
};
const GOLD = { id: "senior", name: "Senior", metal: "gold" } as const;
const team = () => [
  person("Kanya Srisuk-Wattanakul", "#336699", { level: GOLD, service: 123_456_789, product: 6_900, package: 112_500, bonus: 100_000, lines: [line("k1", 100_000, "Sell five packages before the year ends", { kind: "bonus" }), line("k2", 12_345, "Sunday cover"), line("k3", -50_000, "Advance on 20 December")] }),
  person("Bee Sukjai", "#0f766e", { service: 842_050, product: 12_000, earlier: [{ month: "2026-11", amount: -2_500 }] }),
  person("Mali Thongdee", "#b45309", { service: 310_000, salary: { kind: "daily", amount: 60_000, monthFigure: null } }),
  person("Nok Rattanakosin", "#7c3aed", { service: 95_000, salary: { kind: "none", amount: 0, monthFigure: 0 }, floor: 1_200_000, topUp: 1_105_000, pendingTopUp: 1_105_000 }),
  person("Fah", "#be123c", { service: -2_500, salary: { kind: "monthly", amount: 1_500_000, monthFigure: 1_500_000 } }),
];
const months = new Map<string, { status: MonthReport["status"]; people: MonthPerson[] }>([
  [DEC, { status: { state: "open", revision: 0 }, people: team() }],
  [JAN, { status: { state: "open", revision: 0 }, people: team().map((one) => ({ ...one, lines: [], bonus: 0, topUp: 0, pendingTopUp: 0, commission: { ...one.commission, service: 3_200, product: 0, package: 0 }, commissionTotal: 3_200, earlier: [] })) }],
]);
const of = (key: string) => months.get(key) ?? { status: { state: "paid" as const, revision: 3, paidAt: resortDateTime(`${shiftMonth(key, 1)}-05`, "10:00"), paidBy: "Ploy" }, people: [] };
const last = params.get("last") ?? "open";
const change = (key: string, next: (month: ReturnType<typeof of>) => Partial<ReturnType<typeof of>>) => { months.set(key, { ...of(key), ...next(of(key)) }); notifyFixtureStore(); };
const close = (key: string) => change(key, ({ status, people }) => ({ status: { state: "closed", revision: status.revision + 1, closedAt: CLOSED, closedBy: "Ploy" }, people: people.map((one) => ({ ...one, pendingTopUp: 0 })) }));
const pay = (key: string, who: (one: MonthPerson) => boolean, paid: MonthPerson["paid"]) => change(key, ({ status, people }) => {
  const next = people.map((one) => who(one) ? { ...one, paid } : one), all = next.every((one) => one.paid);
  return { people: next, status: { ...status, state: all ? "paid" : "closed", revision: status.revision + 1, ...(all ? { paidAt: CLOSED, paidBy: "Ploy" } : {}) } };
});
if (last !== "open") close(DEC);
if (last === "paid") pay(DEC, () => true, { at: CLOSED, by: "Ploy" });
const PAID = () => ({ at: Date.now(), by: "Ploy" });

function report(key: string): MonthReport {
  const { status, people } = of(key), rows = people.map(settled).sort((a, b) => b.total - a.total);
  const sum = (pick: (one: MonthPerson) => number) => rows.reduce((total, one) => total + pick(one), 0);
  return {
    enabled: true, month: key, today: "2027-01-04", currentMonth: JAN, closable: status.state === "open" && key < JAN, status,
    totals: { commission: sum((one) => one.commissionTotal), salaries: sum((one) => one.salary.monthFigure ?? 0), bonusesTopUps: sum((one) => one.bonus + one.topUp), adjustments: sum((one) => one.adjustments), total: sum((one) => one.total),
      onSalary: rows.filter((one) => one.salary.monthFigure).length, rated: rows.filter((one) => one.salary.monthFigure === null).length },
    challenges: null, challengeWarnings: [], people: rows, partial: false,
  };
}
const add = (month: string, staffIds: string[], row: Pick<Line, "amount" | "label" | "reason" | "origin">) =>
  change(month, ({ people }) => ({ people: people.map((one) => staffIds.includes(one.staffId) ? { ...one, lines: [...one.lines, line(`${one.staffId}-${one.lines.length}`, row.amount, row.label, row)] } : one) }));

type Args = { month: string; staffId: string; staffIds: string[]; amount: number; label: string; reason: string; stretches: { rate: number; quantity: number }[]; paidAt: number };
const args = (given: unknown) => given as Args;
const sellers = ["Lemongrass oil", "Signature warm sea salt ritual gift card", "Ten massage package"].map((name, index) => ({ orderId: id(`fx-order-${index}`), lineId: id(`fx-line-${index}`), name, amount: [45_000, 350_000, 1_250_000][index]!, receiptNumber: 1042 + index }));

const RATES = { service: { kind: "percent", bps: 1_200 }, product: { kind: "none" }, package: { kind: "percent", bps: 800 }, session: { kind: "fixed", amount: 12_000 }, stayAddon: { kind: "none" } } as const;
const levelUp: PendingPayRequestItem = {
  request: { _id: id("fx-request"), _creationTime: 1, staffId: id("fx-bee"), kind: "level_up", ruleId: "therapist-senior", fromLevelId: "therapist", toLevelId: "senior", effectiveFrom: `${JAN}-01`,
    months: [["2026-10", 6_420_000, 4_200], ["2026-11", 6_690_000, 4_500], [DEC, 6_130_000, 4_400]].map(([month, serviceSales, rebookRate]) => ({ month: String(month), values: { serviceSales: Number(serviceSales), rebookRate: Number(rebookRate) }, met: true })),
    groupChange: "auto", applied: true, salary: { current: 1_500_000, suggested: 1_800_000 }, status: "pending", programmeVersion: 1, createdAt: 1 },
  staff: { name: "Bee Sukjai", avatarUrl: null, color: "#0f766e" },
  fromLevel: { id: "therapist", name: "Therapist", metal: "silver" }, toLevel: { id: "senior", name: "Senior", metal: "gold", salary: 1_800_000 },
  group: { from: { id: "therapist", name: "Therapist", rates: RATES }, to: { id: "senior", name: "Senior", rates: RATES }, follows: true },
  ruleMetrics: ["serviceSales", "rebookRate"], monthsText: "Oct, Nov and Dec", monthsShortText: "Oct, Nov, Dec", startDate: `${JAN}-01`, liveSalary: 1_500_000,
};

registerFixtureFunctions({
  queries: {
    "services/pay/months:report": (given) => report(args(given).month ?? (of(DEC).status.state === "open" ? DEC : JAN)),
    "services/pay/months:counting": (given) => args(given).month === DEC ? { spans: [{ from: resortDateTime(`${DEC}-01`, "00:00"), to: resortDateTime(`${DEC}-05`, "03:00") }], missing: 7, more: false } : null,
    "services/pay/months:dayPay": (given) => args(given).staffId !== "fx-mali" || of(DEC).status.state !== "open" ? null : {
      stretches: [{ from: `${DEC}-01`, to: `${DEC}-31`, unit: "day", rate: 60_000, rostered: 1800, off: 200, quantity: 1600 }], unknown: 2,
      added: of(DEC).people.some((one) => one.lines.some((row) => row.origin === "roster")) },
    "services/pay/commission:alerts": () => ({ enabled: true, missingSeller: sellers, moreSellers: false, missingTherapist: [], moreTherapists: false, noCommission: [], rateNone: 0, partial: false, health: { ready: true, updating: 0, late: [], fixes: [] } }),
    "services/pay/levels:challenges": () => ({ enabled: true, challenges: [] }),
    "services/pay/levels:pending": () => ({ enabled: true, requests: params.get("request") === "1" ? [levelUp] : [] }),
    // Fah has no LINE or email; `?tell=off`: My pay is not open to staff.
    "notifications/staff:payTelling": () => params.get("tell") === "off" ? null : { unreached: of(DEC).people.filter((one) => one.name === "Fah" && !one.paid).map((one) => one.staffId) },
    "pos/catalog:stableCatalog": () => ({ staff: team().map((one) => ({ _id: one.staffId, name: one.name, color: one.color })), viewerStaffId: null }),
  },
  mutations: {
    "services/pay/months:close": () => { close(DEC); return { revision: of(DEC).status.revision }; },
    "services/pay/months:reopen": () => { change(DEC, ({ status }) => ({ status: { state: "open", revision: status.revision + 1 } })); return { revision: of(DEC).status.revision }; },
    "services/pay/months:markPaid": () => { pay(DEC, (one) => !one.paid, PAID()); return { revision: of(DEC).status.revision }; },
    "services/pay/months:undoPaid": () => { pay(DEC, () => true, null); return { revision: of(DEC).status.revision }; },
    "services/pay/months:markPersonPaid": (given) => { pay(DEC, (one) => one.staffId === args(given).staffId, PAID()); return { paidAt: Date.now(), monthPaid: of(DEC).status.state === "paid" }; },
    "services/pay/months:undoPersonPaid": (given) => { pay(DEC, (one) => one.staffId === args(given).staffId, null); return null; },
    "services/pay/months:addAdjustment": (given) => { add(args(given).month, [args(given).staffId], args(given)); return "fx-new"; },
    "services/pay/months:addAdjustments": (given) => { add(args(given).month, args(given).staffIds, args(given)); return { added: args(given).staffIds.length }; },
    "services/pay/months:addDayPayLine": (given) => {
      const [row] = args(given).stretches;
      add(args(given).month, [args(given).staffId], { amount: dayPayAmount(row!), label: `Day pay · ${row!.quantity / 100} days`, reason: "From the roster", origin: "roster" });
      return "fx-day-pay";
    },
    "pos/commands/changePaidSeller:changePaidSellers": () => null,
  },
});

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <UnsavedChangesBlocker />
    <div className="min-h-dvh bg-background text-foreground">
      <main className="mx-auto w-full max-w-5xl px-4 py-6" data-fixture-ready=""><h1 className="sr-only">Team</h1><PayScreen /></main>
    </div>
  </ConfirmProvider>,
);
