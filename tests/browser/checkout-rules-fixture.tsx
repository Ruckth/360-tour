import { checkPlanTerms, membershipBenefit, type PlanTerms } from "convex/shared/membership";
import { mergeSiteSettings } from "convex/shared/siteSettings";
import { DEFAULT_CASHIER_RULES } from "convex/shared/staffTypes";
import { ConvexError } from "convex/values";
import { createRoot } from "react-dom/client";
import { AdminRail, AdminTabBar } from "@/components/admin/AdminNav";
import { AdminSettingsView } from "@/components/admin/AdminSettingsView";
import { AdminSidebar } from "@/components/admin/AdminSidebar";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import type { StaffAccessView } from "@/components/admin/admin-access";
import { DEFAULT_TERMS } from "@/components/admin/checkout-rules/TermsForm";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { SidebarInset, SidebarProvider } from "@/components/ui/sidebar";
import { enableLiveNavigation } from "./navigation-mock";
import { notifyFixtureStore, registerFixtureFunctions } from "./convex-mock";
import { layoutMode } from "./layout/fixture-mode";
import { LONG } from "./layout/long-data";
import "@/app.css";

/*
 * Settings › Checkout rules in the admin shell, on an in-memory server that refuses the way
 * convex/commerce/settings.ts and tills.ts do. Query parameters:
 *   role=owner|manager         who is signed in (owner by default)
 *   tills=none                 no device has opened Checkout yet (two have, by default; this is the first)
 *   theme=dark                 dark app theme
 * window.fixture: openPayment(on) starts or finishes a payment on the second till; otherScreen()
 * saves a rule change from another screen.
 */
const params = new URLSearchParams(location.search);
document.documentElement.classList.toggle("dark", params.get("theme") === "dark");
const role = params.get("role") === "manager" ? "manager" : "owner";
const now = Date.UTC(2026, 10, 21, 3, 30);

const access: StaffAccessView = {
  // ?layout: a long address, which Settings › Email shows as the preview's test recipient.
  email: layoutMode ? LONG.email : role === "owner" ? "narin@auraliscove.co" : "ploy@auraliscove.co", role, pendingInvitation: null, companyScope: role === "owner", branches: [], marketingInvitation: null, marketingRole: null, cashierRules: DEFAULT_CASHIER_RULES,
  capabilities: {
    checkout: true, approve: true, operations: true, manageTeam: role === "owner", settings: role === "owner",
    bookings: true, services: true, customers: true, orders: true, chats: true, properties: true, roster: true, reports: true, marketing: role === "owner",
  },
};

type Switch = "off" | "managers" | "everyone";
type Plan = PlanTerms & { _id: string; archived: boolean };
const plans: Plan[] = [{
  _id: "plan-gold", name: "Gold", price: 250000, durationMonths: 12, discountPercent: 1000, categories: ["services"], archived: false,
}];
let planSequence = 0;
const server = {
  revision: 2,
  terms: { ...DEFAULT_TERMS },
  switches: { products: "off", vouchers: "off", sessionPackages: "off", mixedPackages: "off", credit: "off", memberships: "off" } as Record<string, Switch>,
  tills: params.get("tills") === "none" ? [] : [
    { tillId: "till-desk", label: "Till DESK0001", since: now - 300_000 },
    { tillId: "till-pool", label: "Till POOL0002", since: now - 600_000 },
  ],
  payingOn: null as string | null,
  keys: new Map<string, string>(),
  history: [] as HistoryRow[],
};
type Scalar = string | number | boolean | null;
type HistoryRow = { entryId: string; at: number; fact: { key: string }; balance: null; staff: { actorName: string; reason: string; reasonText: string }; changes: { field: string; before: Scalar; after: Scalar }[] };
/** Each changed rule before → after, as commerce/history.staffPage shapes a settings row. */
function changesOf(before: Record<string, unknown>, patch: Record<string, unknown>, prefix = ""): HistoryRow["changes"] {
  return Object.entries(patch).flatMap(([field, value]) => typeof value === "object" && value !== null
    ? changesOf(before[field] as Record<string, unknown>, value as Record<string, unknown>, `${field}.`)
    : before[field] === value ? [] : [{ field: `${prefix}${field}`, before: before[field] as Scalar, after: value as Scalar }]);
}

function refuse(code: string, message: string): never {
  throw new ConvexError({ code, message });
}
/** The shared checks of every settings edit: request key, reason and revision. */
function edit(args: { expectedRevision: number; clientKey: string; reason: string }, payload: unknown, apply: () => void) {
  const fingerprint = JSON.stringify(payload);
  const seen = server.keys.get(args.clientKey);
  if (seen !== undefined) {
    if (seen !== fingerprint) refuse("ADJUSTMENT_KEY_CONFLICT", "This request key was used for a different edit.");
    return { status: "applied", revision: server.revision, adjustmentId: "adj" };
  }
  if (!args.reason.trim()) refuse("INVALID_ADJUSTMENT_REASON", "Choose a reason and describe it when selecting Other.");
  if (args.expectedRevision !== server.revision) refuse("STALE_ADJUSTMENT_REVISION", "This record changed. Review the edit again.");
  const before = { terms: { ...server.terms }, switches: { ...server.switches } };
  apply();
  const { terms, switches } = (payload ?? {}) as { terms?: Record<string, unknown>; switches?: Record<string, unknown> };
  server.history.unshift({
    entryId: `adj-${server.revision + 1}`, at: Date.now(), fact: { key: "rulesChanged" }, balance: null,
    staff: { actorName: access.email ?? "", reason: "other", reasonText: args.reason },
    changes: [...changesOf(before.terms, terms ?? {}), ...changesOf(before.switches, switches ?? {}, "saleSwitches.")],
  });
  server.revision += 1;
  server.keys.set(args.clientKey, fingerprint);
  return { status: "applied", revision: server.revision, adjustmentId: `adj-${server.revision}` };
}

registerFixtureFunctions({
  queries: {
    "settings/settings:get": () => ({ ...mergeSiteSettings(null), revision: 0 }),
    "settings/settings:setupChecklist": () => undefined,
    "pos/staffApprovals:pending": () => ({ count: 0, list: [] }),
    "commerce/settings:getRules": () => ({
      revision: server.revision, terms: server.terms, switches: server.switches,
      canEdit: role === "owner", settingsId: server.revision ? "settings-1" : null,
    }),
    "pos/loyalty:program": () => ({ program: null, canEdit: role === "owner" }),
    "pos/memberships:listPlans": () => ({
      plans: [...plans].sort((a, b) => Number(a.archived) - Number(b.archived)).map(plan => ({ ...plan, benefit: membershipBenefit(plan) })),
      canEdit: role === "owner",
    }),
    "commerce/history:staffPage": () => [...server.history],
    "commerce/settings:getAccess": () => ({
      settingsRevision: server.revision, switches: server.switches, canSell: {}, branches: [], till: { tillId: "till-desk", retired: false },
    }),
    "commerce/tills:list": () => ({ tills: [...server.tills], more: false }),
  },
  mutations: {
    "pos/memberships:createPlan": (draft: PlanTerms) => {
      if (role !== "owner") refuse("NOT_AUTHORIZED", "Only the owner can add membership plans.");
      const _id = `plan-${++planSequence}`;
      plans.unshift({ ...checkPlanTerms(draft), _id, archived: false });
      return _id;
    },
    "pos/memberships:setPlanArchived": ({ planId, archived }: { planId: string; archived: boolean }) => {
      if (role !== "owner") refuse("NOT_AUTHORIZED", "Only the owner can change membership plans.");
      const plan = plans.find(row => row._id === planId);
      if (!plan) refuse("NOT_FOUND", "Plan not found.");
      plan.archived = archived;
      return null;
    },
    "commerce/settings:updateRules": ({ terms, switches, ...args }: { expectedRevision: number; clientKey: string; reason: string; terms?: object; switches?: Record<string, Switch> }) =>
      edit(args, { terms, switches }, () => {
        server.terms = { ...server.terms, ...terms };
        server.switches = { ...server.switches, ...switches };
      }),
    "commerce/tills:retire": ({ tillId, reason }: { tillId: string; reason: string }) => {
      if (!reason.trim()) refuse("INVALID_ADJUSTMENT_REASON", "Enter a reason (1–500 characters).");
      if (server.payingOn === tillId) refuse("PAYMENTS_STILL_OPEN", "Finish this till’s open payments before retiring it.");
      server.tills = server.tills.filter((till) => till.tillId !== tillId);
      return null;
    },
  },
});

Object.assign(window, {
  fixture: {
    openPayment(on: boolean) { server.payingOn = on ? "till-pool" : null; },
    otherScreen() { server.terms = { ...server.terms, voucherValidityDays: 90 }; server.revision += 1; notifyFixtureStore(); },
    switches() { return server.switches; },
  },
});

localStorage.setItem("checkout.tillId", "till-desk");
enableLiveNavigation();
createRoot(document.getElementById("root")!).render(
  <StaffAccessProvider access={access}>
    <ConfirmProvider>
      <SidebarProvider className="min-h-dvh bg-background text-foreground" data-fixture-ready="">
        <AdminSidebar userEmail={access.email ?? undefined} />
        <AdminRail />
        <SidebarInset className="min-h-0 min-w-0">
          <header className="flex min-h-16 items-center border-b border-border px-4"><h1 className="font-serif text-2xl font-semibold">Settings</h1></header>
          <main className="flex-1"><AdminSettingsView /></main>
          <AdminTabBar />
        </SidebarInset>
      </SidebarProvider>
    </ConfirmProvider>
  </StaffAccessProvider>,
);
