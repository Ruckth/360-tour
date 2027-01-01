import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { ProfitabilityScreen } from "@/components/admin/profitability/ProfitabilityScreen";
import { registerFixtureFunctions } from "./convex-mock";
import "./layout/fixture-mode";
import "@/app.css";

/*
 * Marketing › Profitability in a memory router (the screen reads router state).
 *
 * Without a scenario nothing answers the report view, so the report stays loading; the filters
 * render as they do on first load. Query parameters: theme=dark for the dark theme, and scenario=
 *   finance-copy  November 2026 has no monthly accounts and unclassified campaign spend: Finance
 *                 inputs opens on Monthly accounts for November and "Copy last month" has filled
 *                 October's amounts and campaign classes (still unticked, not confirmed).
 *   finance       the same report with Finance inputs just opened, before copying.
 *   identify      Revenue transactions for November: the editor to identify the customer of a visit
 *                 with no profile is open inside its row, with the same-phone profile chosen.
 *   identify-new  the same editor for a guest no profile matches: it points to Customers.
 *   filling       past visits are still being added up after an update; "Check again" finds the report ready.
 *   updating      three visits changed a moment ago; the next reading, a few seconds later, has them.
 *   notes         visits that could not be counted, and figures the nightly check corrected.
 * A scenario opens on November 2026 (it adds from= and to= to the address); each marks
 * <body data-scenario-ready> once it reaches its state.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const scenario = params.get("scenario");

const NOW = Date.UTC(2026, 11, 1, 3, 15);
const baht = (amount: number) => Math.round(amount * 100);
const costs = (staff: number, materials: number, tools: number) => ({ staff: baht(staff), materials: baht(materials), tools: baht(tools) });
const total = (count: number, revenue: number, cost: ReturnType<typeof costs>, missingCount = 0, coveredRevenue = revenue) => ({
  count, revenue: baht(revenue), coveredRevenue: baht(coveredRevenue), missingCount, costs: cost,
  gross: baht(coveredRevenue) - cost.staff - cost.materials - cost.tools,
});

const campaigns = [
  { id: "c-fb-nov", name: "November escape · Facebook ads" },
  { id: "c-google-brand", name: "Google search · brand" },
  { id: "c-line-oa", name: "LINE OA · weekend spa offer" },
  { id: "c-lobby-qr", name: "Lobby QR · spa menu" },
];
const october = {
  _id: "fm-2026-10", _creationTime: NOW - 20 * 86_400_000, month: "2026-10",
  campaignIds: ["c-fb-nov", "c-google-brand", "c-line-oa"], excludedCampaignIds: ["c-lobby-qr"],
  overhead: baht(186_400), otherExpenses: baht(24_350), tax: baht(31_200), otherIncome: baht(8_600),
  actor: "finance@tideglass.example", recordedAt: NOW - 20 * 86_400_000,
};

const services = [
  { id: "svc-thai", name: "Traditional Thai massage · 90 min" },
  { id: "svc-stone", name: "Hot stone massage · 60 min" },
  { id: "svc-transfer", name: "Airport transfer · Phuket" },
  { id: "svc-dinner", name: "Private beach dinner" },
];
const breakdown = [
  { id: "svc-thai", name: services[0].name, ...total(64, 140_800, costs(38_400, 6_400, 1_920)) },
  { id: "svc-stone", name: services[1].name, ...total(31, 74_400, costs(18_600, 7_750, 930)) },
  { id: "svc-transfer", name: services[2].name, ...total(22, 41_800, costs(13_200, 0, 6_600), 3, 36_100) },
  { id: "svc-dinner", name: services[3].name, ...total(9, 112_500, costs(27_000, 31_500, 4_500)) },
];
const summed = breakdown.reduce((sum, row) => ({
  count: sum.count + row.count, revenue: sum.revenue + row.revenue, coveredRevenue: sum.coveredRevenue + row.coveredRevenue,
  missingCount: sum.missingCount + row.missingCount, gross: sum.gross + row.gross,
  costs: { staff: sum.costs.staff + row.costs.staff, materials: sum.costs.materials + row.costs.materials, tools: sum.costs.tools + row.costs.tools },
}), { count: 0, revenue: 0, coveredRevenue: 0, missingCount: 0, gross: 0, costs: { staff: 0, materials: 0, tools: 0 } });
const spend = baht(58_900), unmappedSpend = baht(12_450);

/** Revenue transactions: the walk-in visit at the top has no customer profile yet. */
const walkIn = "appt-2611-0142";
const rows = [
  { id: walkIn, day: "2026-11-28", ref: "SPA-2611-0142", customer: "Natthaya S. (walk-in)", service: services[0].name, category: "Service", amount: baht(2_200), appointmentId: walkIn, currentCustomer: null },
  { id: "appt-2611-0139", day: "2026-11-27", ref: "SPA-2611-0139", customer: "Oliver Grant", service: services[1].name, category: "Service", amount: baht(2_400), appointmentId: "appt-2611-0139", currentCustomer: "cust-oliver" },
  { id: "appt-2611-0131", day: "2026-11-26", ref: "TRF-2611-0131", customer: "Mai Tanaka", service: services[2].name, category: "Service", amount: baht(1_900), appointmentId: "appt-2611-0131", currentCustomer: "cust-mai" },
  { id: "appt-2611-0127", day: "2026-11-25", ref: "DIN-2611-0127", customer: "Sophie Laurent", service: services[3].name, category: "Service", amount: baht(12_500), appointmentId: "appt-2611-0127", currentCustomer: "cust-sophie" },
  { id: "appt-2611-0118", day: "2026-11-24", ref: "SPA-2611-0118", customer: "Krit Wongsa", service: services[0].name, category: "Service", amount: baht(2_200), appointmentId: "appt-2611-0118", currentCustomer: "cust-krit" },
];

/** What the report says about how complete it is, for this reading of it. */
let opened = 0;
const health = () => ({
  ready: true, checkedAt: NOW - 6 * 3_600_000,
  updating: scenario === "updating" && opened < 2 ? 3 : 0,
  late: scenario === "notes" ? [{ title: services[0].name }, { title: "Order #142" }] : [],
  fixes: scenario === "notes" ? [
    { title: services[1].name, was: baht(2_100), now: baht(2_400), at: NOW - 2 * 86_400_000 },
    { title: "Order #97", was: baht(500), now: 0, at: NOW - 5 * 86_400_000 },
  ] : [],
});

function report(detail: boolean) {
  return {
    asOf: NOW,
    health: health(),
    summary: {
      ...summed,
      net: null, ltv: null, cac: baht(1_964), customerCount: 118, newCount: 30, lifetime: baht(1_284_600),
      spend, unmappedSpend, anonymous: 7,
    },
    breakdown,
    expenses: [
      { kind: "Marketing", amount: -spend },
      { kind: "Unmapped spend", amount: -unmappedSpend },
    ],
    excludedCurrency: 0,
    missingMonths: ["2026-11"],
    unmappedMonths: ["2026-11"],
    services,
    sources: ["Facebook", "Google", "LINE", "Lobby QR"],
    detail: detail ? {
      value: summed.revenue, categories: ["Service", "Fee"], sum: summed.revenue, people: 118, displayedRatio: null,
      count: 126, page: 0, pageSize: 25, rows,
    } : null,
  };
}

const detailPage = scenario === "identify" || scenario === "identify-new";
if (scenario) registerFixtureFunctions({
  queries: {
    "marketing/profitViews:sourceStatus": () => "ready",
    "marketing/profitability:report": () => report(detailPage),
    "marketing/profitability:financeInputs": (args) => {
      const { month } = args as { month: string };
      return {
        services, campaigns,
        statement: month === "2026-10" ? october : null,
        previousStatement: month > "2026-10" ? october : null,
        schedule: null, nextScheduleFrom: null,
      };
    },
    "marketing/profitability:suggestCustomers": () => scenario === "identify-new" ? [] : [
      { id: "cust-natthaya", name: "Natthaya Srisuk", phoneEnding: "4821", match: "phone" },
      { id: "cust-natthaya-b", name: "Natthaya Boonmee", phoneEnding: "0937", match: "similar" },
    ],
    "marketing/profitability:findCustomers": (args) => {
      const name = String((args as { name: string }).name).toLowerCase();
      return [
        { id: "cust-natthaya", name: "Natthaya Srisuk", phoneEnding: "4821" },
        { id: "cust-natthaya-b", name: "Natthaya Boonmee", phoneEnding: "0937" },
        { id: "cust-nattapong", name: "Nattapong Chaiyasit", phoneEnding: "5510" },
      ].filter(c => c.name.toLowerCase().includes(name));
    },
  },
  mutations: {
    "marketing/profitViews:openView": () => { opened++; return scenario === "filling" && opened < 2 ? null : "view-2026-11"; },
    "marketing/profitability:prepareTransactions": () => "prepared-2026-11",
    // Each write is kept on <body data-record-month> / <body data-identify-customer> for the spec.
    "marketing/profitability:recordMonth": (args) => {
      document.body.dataset.recordMonth = JSON.stringify(args);
      return "fm-2026-11";
    },
    "marketing/profitability:identifyCustomer": (args) => {
      document.body.dataset.identifyCustomer = JSON.stringify(args);
      return null;
    },
  },
});

/** Waits for `find` to return something. */
async function until<T>(find: () => T | null | undefined, what: string) {
  for (let tries = 0; tries < 400; tries++) {
    const found = find();
    if (found) return found;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error(`Fixture never showed ${what}`);
}
/** Clicks the button named `label` once it renders. */
async function press(label: string) {
  const button = await until(() => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === label && !b.disabled), label);
  button.click();
}
async function reach() {
  if (scenario === "filling") {
    await until(() => [...document.querySelectorAll("button")].find(b => b.textContent?.trim() === "Check again"), "the wait message");
    document.body.dataset.scenarioReady = "";
    return;
  }
  // Finance inputs opens on the month waiting for accounts once the report has loaded.
  await until(() => [...document.querySelectorAll("[role=status]")].find(s => s.textContent?.startsWith("Updated")), "the loaded report");
  if (scenario === "finance" || scenario === "finance-copy") {
    await press("Finance inputs");
    if (scenario === "finance-copy") await press("Copy last month");
  }
  if (detailPage) await press("Identify customer");
  document.body.dataset.scenarioReady = "";
}

// The screen reads the page address (navigation-mock.ts): a scenario opens on November 2026.
const dated = !scenario || params.has("from");
if (!dated) {
  params.set("from", "2026-11-01");
  params.set("to", "2026-11-30");
  if (detailPage) params.set("metric", "revenue");
  location.replace(`?${params}`);
}
const entry = detailPage ? "/admin/marketing/profitability/transactions" : "/admin/marketing/profitability";
const page = <div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6" data-fixture-ready=""><ProfitabilityScreen detailPage={detailPage} /></div>;
if (scenario) document.title = "Profitability · Marketing";
const root = createRootRoute({
  component: () => (
    <ConfirmProvider>
      {/* AdminShell supplies the page's main landmark and heading; a scenario shows the whole page. */}
      {scenario ? <main><h1 className="sr-only">Marketing</h1>{page}</main> : page}
    </ConfirmProvider>
  ),
});
const router = createRouter({ routeTree: root, history: createMemoryHistory({ initialEntries: [entry] }) });
if (dated) {
  createRoot(document.getElementById("root")!).render(<RouterProvider router={router} />);
  if (scenario) void reach();
}
