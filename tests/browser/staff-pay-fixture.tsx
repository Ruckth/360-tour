import type { Id } from "convex/_generated/dataModel";
import { addDays } from "convex/shared/dates";
import { PAY_DEFAULTS, SYSTEM_GROUP_ID, SALE_TYPES, type PayProgramme, type Rate, type SaleType } from "convex/shared/staffPay/programme";
import { amountThrough, byType, dailySeries, samePointLastMonth, typeSubtitle } from "convex/shared/staffPay/profile";
import { resortDateTime, resortMidnight } from "convex/shared/time";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { PayScreen } from "@/components/admin/staff-pay/PayScreen";
import { StaffProfile } from "@/components/admin/staff-pay/StaffProfile";
import { UnsavedChangesBlocker } from "@/hooks/use-unsaved-guard";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { enableLiveNavigation } from "./navigation-mock";
import "@/app.css";

/*
 * The owner's pay settings and one person's profile on 16 December 2026 (the spec sets the clock). The profile's figures
 * come from the pay rules' own sums over one list of paid lines. Query parameters:
 *   section=groups|levels|rules  Pay, on that section
 *   page=profile                 a person's profile instead
 *   long                         a long name and seven-figure amounts
 *   empty                        the profile of somebody who earned nothing yet
 *   noServices                   no treatment or package to take an example from
 *   theme=dark                   the dark theme
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
enableLiveNavigation();
const TODAY = "2026-12-16", BY = "owner@example.com", long = params.has("long");
const id = (text: string) => text as never;
const pct = (bps: number): Rate => ({ kind: "percent", bps }), fixed = (amount: number): Rate => ({ kind: "fixed", amount }), none: Rate = { kind: "none" };
const NAME = long ? "Kanya Srisuk-Wattanakulchaiyaporn" : "Kanya Srisuk";
const staffId = "fxstaff-kanya" as Id<"staff">;

let programme: PayProgramme = {
  ...structuredClone(PAY_DEFAULTS),
  levels: [
    { id: "trainee", name: "Trainee", metal: "bronze", salary: 1_200_000, groupId: "therapist" },
    { id: "therapist", name: "Therapist", metal: "silver", salary: 1_500_000, groupId: "therapist" },
    { id: "senior", name: "Senior", metal: "gold", salary: 1_800_000, groupId: "senior" },
  ],
  groups: [
    { id: SYSTEM_GROUP_ID, name: "No commission", system: true, rates: PAY_DEFAULTS.groups[0]!.rates, overrides: [] },
    { id: "therapist", name: "Therapist", rates: { service: pct(1_000), product: pct(1_000), package: pct(500), session: fixed(10_000), stayAddon: none },
      overrides: [{ saleType: "service", scope: "item", refId: "fxsv-ritual", label: "Signature lemongrass and warm sea salt ritual", rate: fixed(35_000) }] },
    { id: "senior", name: "Senior", rates: { service: pct(1_500), product: pct(1_000), package: pct(800), session: pct(1_000), stayAddon: pct(500) }, overrides: [] },
  ],
  rules: [
    { id: "therapist-senior", kind: "up", fromLevelId: "therapist", toLevelId: "senior", match: "all", months: 3, groupChange: "auto",
      conditions: [{ metric: "serviceSales", op: "gte", value: 6_000_000 }, { metric: "rebookRate", op: "gte", value: 4_000 }] },
    { id: "keep-senior", kind: "keep", levelId: "senior", match: "all", graceMonths: 1, conditions: [{ metric: "serviceSales", op: "gte", value: 4_500_000 }] },
  ],
  challenges: [{ id: "dec-packages", month: "2026-12", title: "Sell 5 packages", metric: "packagesSold", target: 5, amount: 100_000, who: { kind: "everyone" }, mode: "each" }],
};
let version = 3;

// Paid lines of this month and last month: what each sale counted and earned.
type Entry = { _id: string; saleType: SaleType; label: string; base: number; amount: number; units: number; eventAt: number; rate: Rate; receiptNumber: number };
const sale = (day: number, saleType: SaleType, base: number, amount: number, rate: Rate, label: string, month = "2026-12"): Entry => ({
  _id: `${month}-${day}-${saleType}`, saleType, label, base, amount, units: 1, rate, receiptNumber: 1180 + day, eventAt: resortDateTime(`${month}-${String(day).padStart(2, "0")}`, "15:00"),
});
const scale = long ? 1_000 : 1;
const DAYS = [1, 2, 4, 5, 6, 8, 9, 11, 12, 13, 15, 16];
const december: Entry[] = params.has("empty") ? [] : [
  ...DAYS.map((day, i) => sale(day, "service", 140_187 + i * 31_215 * scale, 14_019 + Math.round(i * 3_121.5) * scale, pct(1_000), "Thai massage · 90 min")),
  sale(3, "product", 64_486, 6_449, pct(1_000), "Lemongrass oil"),
  sale(10, "package", 1_121_495, 56_075, pct(500), "Ten massage package"),
  sale(7, "session", 168_224, 10_000, fixed(10_000), "Aromatherapy · package session"),
  sale(14, "session", 168_224, 10_000, fixed(10_000), "Aromatherapy · package session"),
];
const november: Entry[] = Array.from({ length: 24 }, (_, i) => sale(i + 2, "service", 180_000, 18_000 + i * 700, pct(1_000), "Thai massage · 60 min", "2026-11"));
const totals = byType(december);
const record = <T,>(pick: (type: SaleType) => T) => Object.fromEntries(SALE_TYPES.map((type) => [type, pick(type)])) as Record<SaleType, T>;
const commissionTotal = december.reduce((sum, entry) => sum + entry.amount, 0);
const payLines = params.has("empty") ? [] : [
  { id: "l1", kind: "adjustment", label: "Sunday cover", amount: 50_000, reason: "Extra shift on 6 December" },
  { id: "l2", kind: "adjustment", label: "Advance", amount: -20_000, reason: "Paid in cash on the 10th" },
];
const adjustments = payLines.reduce((sum, line) => sum + line.amount, 0);
const therapist = programme.levels[1]!, senior = programme.levels[2]!;
const person = { _id: staffId, name: NAME, role: "Therapist", color: "#c2410c", avatarUrl: null, status: "active", workingHours: [], breaks: [], createdAt: 0, updatedAt: 0 };
const planRow = (rowId: string, effectiveFrom: string, change: object, reason: string) => ({ rowId, effectiveFrom, recordedAt: resortMidnight("2026-12-01"), change, source: "manual", reason, writtenConsent: false, status: "active", actor: BY });
const services = params.has("noServices") ? [] : [
  { _id: "fxsv-ritual", _creationTime: 0, name: "Signature lemongrass and warm sea salt ritual", category: "Rituals", durationMin: 120, bufferMin: 15, price: 450_000, currency: "THB", staffIds: [staffId], status: "active", options: [{ durationMin: 120, price: 450_000 }] },
  { _id: "fxsv-thai", _creationTime: 0, name: "Thai massage", category: "Massage", durationMin: 60, bufferMin: 15, price: 180_000, currency: "THB", staffIds: [staffId], status: "active", options: [{ durationMin: 60, price: 180_000 }, { durationMin: 90, price: 250_000 }] },
  { _id: "fxsv-aroma", _creationTime: 0, name: "Aromatherapy", category: "Massage", durationMin: 90, bufferMin: 15, price: 290_000, currency: "THB", staffIds: [staffId], status: "active", options: [{ durationMin: 90, price: 290_000 }] },
];

registerFixtureFunctions({
  queries: {
    "services/pay/programme:current": () => ({
      enabled: true, version, inForceVersion: version, programme, effectiveFrom: "2026-12-01", defaultsInUse: false,
      scheduled: [{ version: version + 1, effectiveFrom: "2027-01-01", effectiveAt: resortMidnight("2027-01-01"), reason: "Yearly review", changes: [{ path: "groups.senior.rates", before: "Services 15%", after: "Services 16%" }] }],
      usage: { levels: { trainee: 1, therapist: 3, senior: 1 }, groups: { therapist: 4, senior: 1, none: 1 } },
    }),
    "services/pay/programme:history": () => [{ version, savedByEmail: BY, savedAt: resortMidnight("2026-12-01"), effectiveFrom: "2026-12-01", status: "active", reason: "First rates", changes: [{ path: "groups.therapist.rates", before: "Services None", after: "Services 10%" }] }],
    "services/pay/plans:team": () => [{ staffId, name: NAME, avatarUrl: null, color: "#c2410c", role: "Therapist", status: "active", hireDate: "2025-03-03", next: null, loginEmail: "kanya@example.com",
      current: { levelId: "therapist", groupId: "therapist", followsLevel: true, salary: { kind: "monthly", amount: 1_500_000 }, floor: null, latestRowId: null, cancellations: 0, levelName: "Therapist", groupName: "Therapist" } }],
    "services/admin:listServices": () => services,
    "commerce/packages:packages": () => ({ packages: params.has("noServices") ? [] : [{
      packageId: id("fxpk-three"), name: "Three Thai massages", price: 480_000, days: 180, allowTransfer: true, onSale: true, revision: 1, switch: "sessionPackages", alone: [null],
      parts: [{ kind: "session", contentKey: "s", units: 3, serviceIds: ["fxsv-thai"], services: ["Thai massage"], gone: [], durationMins: [60], referenceUnitPrice: null }],
    }] }),
    "pos/memberships:listPlans": () => ({ plans: [] }),
    "services/admin:listStaff": () => [person],
    "services/pay/profile:profile": () => ({
      enabled: true, found: true, business: "Auralis Cove Retreat", today: TODAY,
      header: { name: NAME, avatarUrl: null, color: person.color, role: person.role, hireDate: "2025-03-03", tenureText: "1 yr 9 mo", loginEmail: "kanya@example.com" },
      level: {
        current: { id: therapist.id, name: therapist.name, metal: therapist.metal }, since: "2025-06-01",
        ladder: programme.levels.map(({ id: key, name, metal }) => ({ id: key, name, metal })), heldIndex: 1,
        next: { id: senior.id, name: senior.name, metal: senior.metal }, monthsMet: 2, monthsNeeded: 3, settling: false, partial: false,
        conditions: [
          { id: "serviceSales", label: "Service sales", op: "gte", target: 6_000_000, now: 4_210_000, unit: "money", met: false },
          { id: "rebookRate", label: "Rebook rate", op: "gte", target: 4_000, now: 4_200, unit: "percent", met: true },
        ],
        note: "If December meets these conditions, Senior starts on 1 Feb (checked on the 3rd of next month).",
      },
      month: {
        month: "2026-12", salary: { kind: "monthly", amount: 1_500_000, monthFigure: 1_500_000 }, commission: record((type) => totals[type].amount), commissionTotal,
        counts: record((type) => totals[type].units), bonus: 0, topUp: 0, adjustments, paySoFar: 1_500_000 + commissionTotal + adjustments,
        lastMonthSamePoint: amountThrough(november, samePointLastMonth(TODAY)),
        challenge: [{ id: "dec", title: "Sell 5 packages", month: "2026-12", metric: "packagesSold", unit: "count", mode: "each", value: 1, target: 5, amount: 100_000, met: false, partial: false, final: false }],
      },
      payLines, lastMonth: { month: "2026-11", total: 2_400_000, status: "paid" }, daily: dailySeries([...november, ...december], TODAY),
      rates: { groupId: "therapist", groupName: "Therapist", rates: programme.groups[1]!.rates, overrides: programme.groups[1]!.overrides.map(({ saleType, label, rate }) => ({ saleType, label, rate })) },
      subtitles: record((type) => typeSubtitle(type, totals[type].units, totals[type].base)), partial: false,
    }),
    "services/pay/commission:personLines": (args) => ({ enabled: true, partial: false, lines: december.filter((entry) => entry.saleType === (args as { saleType: SaleType }).saleType)
      .map(({ eventAt, ...entry }) => ({ ...entry, orderId: id(`fxorder-${entry._id}`), confirmationCode: null, day: addDays("2026-12-01", Math.floor((eventAt - resortMidnight("2026-12-01")) / 86_400_000)) })) }),
    "services/pay/profile:history": () => ({ enabled: true, rows: [
      { key: "b", date: "2027-01-01", what: "Salary ฿15,000 → ฿18,000", why: `Level-up · ${BY}`, scheduled: true },
      { key: "a", date: "2026-03-01", what: "Salary ฿14,000 → ฿15,000", why: `Yearly review · ${BY}`, scheduled: false },
      { key: "hired", date: "2025-03-03", what: "Started as Trainee", why: "Hire date", scheduled: false },
    ] }),
    "services/pay/plans:forStaff": () => ({
      staff: { staffId, name: NAME, avatarUrl: null, color: person.color, role: person.role, status: "active", hireDate: "2025-03-03", loginEmail: "kanya@example.com" },
      current: { levelId: "therapist", groupId: "therapist", followsLevel: true, salary: { kind: "monthly", amount: 1_500_000 }, floor: 1_200_000, latestRowId: "fxrow-a", cancellations: 0, levelName: "Therapist", groupName: "Therapist" },
      rows: [planRow("fxrow-a", "2026-03-01", { salary: { kind: "monthly", amount: 1_500_000 } }, "Yearly review")],
      scheduled: [planRow("fxrow-b", "2027-01-01", { salary: { kind: "monthly", amount: 1_800_000 } }, "Level-up")],
    }),
  },
  mutations: {
    "services/pay/programme:save": (args) => { programme = (args as { programme?: PayProgramme }).programme ?? programme; version += 1; notifyFixtureStore(); return { version, rowId: `fx-${version}` }; },
  },
});

createRoot(document.getElementById("root")!).render(
  <ConfirmProvider>
    <UnsavedChangesBlocker />
    <div className="min-h-dvh bg-background text-foreground">
      <main className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6" data-fixture-ready=""><h1 className="sr-only">Team</h1>{params.get("page") === "profile" ? <StaffProfile staffId={staffId} /> : <PayScreen />}</main>
    </div>
  </ConfirmProvider>,
);
