// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Id } from "convex/_generated/dataModel";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { addDays } from "convex/shared/dates";
import type { AffiliateRow } from "convex/shared/marketingAffiliateTypes";
import { PROGRAMME_DEFAULTS } from "convex/shared/referralProgram";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import { AffiliatesScreen } from "@/components/admin/marketing/AffiliatesScreen";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { resortMonth, shortDate } from "@/components/admin/marketing/affiliates/programme-copy";

// Overview, Review and Settings read Convex (by function and args) and the page URL.
type Result = unknown | ((args: Record<string, unknown>) => unknown);
const backend = vi.hoisted(() => ({
  results: new Map<string, unknown>(),
  queried: [] as { name: string; args: unknown }[],
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
  history: [] as unknown[],
  search: "",
  replace: vi.fn(),
  /** One-off reads (`useConvex().query`), by function name. */
  fetch: vi.fn(),
}));
const fnName = (ref: unknown) => getFunctionName(ref as FunctionReference<"query">);
vi.mock("convex/react", () => ({
  useQuery: (ref: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = fnName(ref);
    backend.queried.push({ name, args });
    const result = backend.results.get(name) as Result;
    return typeof result === "function" ? result(args as Record<string, unknown>) : result;
  },
  usePaginatedQuery: () => ({ results: backend.history, status: "Exhausted", loadMore: vi.fn(), isLoading: false }),
  useConvex: () => ({ query: (ref: unknown, args: unknown) => backend.fetch(fnName(ref), args) }),
  useMutation: (ref: unknown) => {
    const name = fnName(ref);
    if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
    return backend.mutations.get(name);
  },
}));
vi.mock("@/platform/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/platform/navigation")>()),
  usePageSearchParams: () => new URLSearchParams(backend.search),
  useSearchParams: () => new URLSearchParams(backend.search),
  useRouter: () => ({ push: vi.fn(), replace: backend.replace, prefetch: vi.fn() }),
}));
vi.mock("@/components/ui/date-picker", async () => {
  const { createElement: element } = await import("react");
  return {
    // `size` is the picker's, not the input's.
    DatePicker: ({ value, onValueChange, ...props }: { value?: string; onValueChange?: (value: string) => void; size?: string }) =>
      element("input", { ...props, size: undefined, value: value ?? "", onChange: (event: { target: { value: string } }) => onValueChange?.(event.target.value) }),
  };
});

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;
beforeEach(() => {
  backend.results.clear();
  backend.queried = [];
  backend.mutations.clear();
  backend.history = [];
  backend.search = "";
  backend.replace.mockReset();
  backend.fetch.mockReset();
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const anna = "anna" as Id<"marketingAffiliates">;
const ben = "ben" as Id<"marketingAffiliates">;
const mali = "mali" as Id<"customers">;
const annaRow = {
  _id: anna, _creationTime: 0, name: "Anna", slug: "anna", campaignId: "c1", status: "active", canonicalPath: "/r/anna",
  campaignName: "Partners", linkStatus: "active", partnerType: "creator", coupons: [{ _id: "cp1", code: "ANNA10" }],
  summary: { pending: 1, approved: 0, rejected: 0, reversed: 0, approvedNet: 0, partial: false },
} as unknown as AffiliateRow;
const campaign = { _id: "c1", name: "Partners", status: "active" };
const current = (over: Record<string, unknown> = {}) => ({
  enabled: true, version: 3, inForceVersion: 3, settings: PROGRAMME_DEFAULTS, effectiveFrom: "2026-12-01", defaultsInUse: false,
  scheduled: [], canEdit: true, canEditMoney: true, ...over,
});
const overview = {
  enabled: true, month: "2026-12", partnerSales: 6_038_000, partnerBookings: 18, inviteSales: 980_000, inviteBookings: 2,
  owed: 450_000, guestCredit: 130_000, guestReleased: 13, needsDecision: { review: 2, prepicked: 1 }, partners: 3,
  top: [{ affiliateId: anna, name: "Anna", partnerType: "creator", ownRate: true, sales: 6_038_000, bookings: 18, owed: 450_000 }],
  partial: false,
};
const credit = (over: Record<string, unknown>) => ({
  _id: "credit1", _creationTime: 0, sourceKey: "booking:1", state: "pending", eligible: true, eligibleNet: 2_460_000, approvedNet: 0,
  revision: 4, createdAt: 0, updatedAt: 0, label: "Mali Srisuk", ref: "BK-1001", affiliateName: "Anna", stage: "review",
  payeeKind: "partner", expected: 0, releaseAt: null, completedAt: null, parts: [], prepicked: false, autoApproved: false, programVersion: 3,
  affiliateId: anna, payee: { kind: "partner", affiliateId: anna },
  snapshot: { capturedAt: 0, flags: ["affiliate_conflict"], affiliateId: anna, candidates: [] },
  candidates: [
    { affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true },
    { affiliateId: ben, name: "Ben", slug: "ben", origin: "coupon", eligible: true },
  ],
  flags: ["affiliate_conflict"],
  ...over,
});

function screenData({ on = true, ...over }: { on?: boolean; current?: unknown; lists?: Record<string, unknown[]> } = {}) {
  backend.results.set("marketing/affiliates:listAffiliates", { rows: [annaRow], partial: false, portalEnabled: true });
  backend.results.set("marketing/queries:listCampaignOptions", [campaign]);
  backend.results.set("marketing/queries:listCoupons", []);
  backend.results.set("marketing/queries:catalog", []);
  backend.results.set("marketing/affiliates:listCredits", { rows: [], partial: false });
  backend.results.set("marketing/affiliateOverview:overview", on ? overview : { enabled: false });
  backend.results.set("marketing/program:current", on ? over.current ?? current() : { ...current(), enabled: false });
  if (!on) backend.results.set("marketing/statements:run", { enabled: false, open: { periodFrom: "2026-12-01", periodTo: "2026-12-31", closesOn: "2027-01-05" }, run: null, periods: [], unpaidEarlier: [], withholdingEnabled: false });
  backend.results.set("marketing/referralLedger:stages", { enabled: on, stages: [{ stage: "review", count: 1, expected: 0 }], partial: false });
  backend.results.set("marketing/referralLedger:list", ({ stage }: Record<string, unknown>) => ({ rows: over.lists?.[stage as string] ?? [], partial: false }));
  backend.results.set("marketing/referralLedger:partnerBalances", {
    enabled: on, rows: [{ affiliateId: anna, name: "Anna", onHold: 200_000, payable: 250_000, paidThisYear: 1_000_000 }], partial: false,
  });
}
const show = (search = "") => {
  backend.search = search;
  return act(async () => root.render(createElement(ConfirmProvider, null, createElement(AffiliatesScreen))));
};
const text = () => document.body.textContent ?? "";
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === label || b.getAttribute("aria-label") === label);
const radio = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((item) => item.textContent === label)!;
const rowFor = (title: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[data-slot="row-action"]')].find((b) => b.textContent?.includes(title))!;
const settingRow = (id: string) => document.querySelector(`[data-setting="${id}"]`)!.closest<HTMLButtonElement>("button")!;
const toast = () => document.querySelector('[data-slot="toast"]')?.textContent ?? "";
const mutation = (name: string) => {
  if (!backend.mutations.has(name)) backend.mutations.set(name, vi.fn().mockResolvedValue(null));
  return backend.mutations.get(name)!;
};
const click = (element: Element | undefined) => act(async () => (element as HTMLElement).click());
async function type(element: Element, value: string) {
  const input = element as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("Overview shows the month in numbers, sends the decision row to Review and opens a top partner in place", async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T09:00:00+07:00") });
  const overrides = [{ affiliateId: anna, category: "stays" as const, rate: { kind: "percent" as const, bps: 1200 } }];
  screenData({ current: current({ settings: { ...PROGRAMME_DEFAULTS, partners: { ...PROGRAMME_DEFAULTS.partners, overrides } } }) });
  await show();
  expect(text()).toContain("December 2026 · 3 partners · 2 guest invites");
  const strip = document.querySelector('[data-slot="stat-strip"]')!;
  expect(strip.textContent).toContain("Partner sales");
  expect(strip.textContent).toContain("฿60,380");
  expect(strip.textContent).toContain("Owed to partners");
  expect(strip.textContent).toContain("฿4,500");
  expect(strip.textContent).toContain("Paid 5 Jan");
  expect(strip.textContent).toContain("13 invites stayed");
  // Today's partner list stays below.
  expect(text()).toContain("Referral partners");

  await click(rowFor("2 bookings need a decision"));
  expect(backend.replace).toHaveBeenLastCalledWith("/admin/marketing/affiliates?tab=review", { scroll: false });

  const top = rowFor("Creators · own rate · 18 bookings");
  await click(top);
  expect(top.getAttribute("aria-expanded")).toBe("true");
  expect(text()).toContain("Own rateStays 12% · spa 10%");
  expect(text()).toContain("ANNA10");
  expect(text()).toContain("฿2,000 on hold · ฿2,500 payable · ฿10,000 paid this year");
  await click(button("Open partner"));
  expect(text()).toContain("Edit Anna");

  expect(backend.queried.find((q) => q.name === "marketing/affiliateOverview:overview")?.args).toEqual({ month: resortMonth() });
  await click(radio("Last month"));
  expect(backend.queried.filter((q) => q.name === "marketing/affiliateOverview:overview").at(-1)?.args).toEqual({ month: resortMonth(1) });
});

it("asks the Overview for the resort month, which turns at resort midnight", () => {
  const newYear = resortMidnight("2027-01-01");
  expect(resortMonth(0, newYear - 1)).toBe("2026-12");
  expect(resortMonth(0, newYear)).toBe("2027-01");
  expect(resortMonth(1, newYear)).toBe("2026-12");
  expect(resortMonth(1, resortMidnight("2027-03-01") - 1)).toBe("2027-01");
});

it("Review: a conflict is credited to the reviewer's pick, and Undo moves it back to the frozen pick", async () => {
  screenData({ lists: { review: [credit({})] } });
  await show("tab=review");
  expect(text()).toContain("Needs a decision");
  const row = rowFor("BK-1001");
  expect(row.textContent).toContain("Ben (code), Anna (link)");
  // A reviewer finds the first waiting row open.
  expect(row.getAttribute("aria-expanded")).toBe("true");
  // Pre-selected by the frozen pick (Anna's link), in the claim order (code first).
  expect([...document.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(["Ben (code)", "Anna (link)"]);
  expect(radio("Anna (link)").getAttribute("aria-checked")).toBe("true");
  await click(radio("Ben (code)"));
  await click(button("Credit my pick"));
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).toHaveBeenCalledWith({
    creditId: "credit1", decision: "approved", reason: "Picked Ben (code)", expectedRevision: 4, affiliateId: ben,
  });
  expect(text()).toContain("Credited to Ben");
  await click(button("Undo"));
  expect(mutation("marketing/commands/changeCreditPick:changeCreditPick")).toHaveBeenCalledWith({
    creditId: "credit1", expectedRevision: 5, pick: { kind: "partner", affiliateId: anna }, reason: "Undo",
  });
});

const withGuest = (over: Record<string, unknown> = {}) => credit({
  candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }],
  snapshot: { capturedAt: 0, flags: ["affiliate_conflict"], affiliateId: anna, candidates: [], invite: { customerId: mali, code: "MALI", firstName: "Mali", via: "link", eligible: true } },
  ...over,
});

it("Review: the inviting guest picked over a partner is credited in one call, and Undo moves it back", async () => {
  screenData({ lists: { review: [withGuest()] } });
  await show("tab=review");
  expect([...document.querySelectorAll('[role="radio"]')].map((r) => r.textContent)).toEqual(["Anna (link)", "Mali (invite)"]);
  await click(radio("Mali (invite)"));
  await click(button("Credit my pick"));
  const decide = mutation("marketing/commands/reviewCredit:reviewCredit");
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide).toHaveBeenCalledWith({ creditId: "credit1", decision: "approved", reason: "Picked Mali (invite)", expectedRevision: 4, pick: "guest" });
  const change = mutation("marketing/commands/changeCreditPick:changeCreditPick");
  expect(change).not.toHaveBeenCalled();
  expect(toast()).toContain("Credited to Mali");
  await click(button("Undo"));
  expect(change).toHaveBeenCalledWith({ creditId: "credit1", expectedRevision: 5, pick: { kind: "partner", affiliateId: anna }, reason: "Undo" });
});

it("Review: a decision that fails says why in the Toast, even once its row has left the list", async () => {
  screenData({ lists: { review: [withGuest()] } });
  mutation("marketing/commands/reviewCredit:reviewCredit").mockRejectedValueOnce(
    new ConvexError({ code: "refused", message: "Credit changed; refresh before reviewing" }),
  );
  await show("tab=review");
  await click(radio("Mali (invite)"));
  await click(button("Credit my pick"));
  // Someone else decided it meanwhile: the list no longer has it.
  backend.results.set("marketing/referralLedger:list", { rows: [], partial: false });
  await show("tab=review");
  expect(document.querySelector('[data-slot="row-action"]')).toBeNull();
  expect(toast()).toContain("Credit changed; refresh before reviewing");
  await click(button("Close notice"));
  expect(toast()).toBe("");
});

it("Review: Nobody and No credit can be undone, which sends the credit back to Review", async () => {
  const self = credit({
    _id: "credit2", ref: "BK-2002", flags: ["self_referral"], payee: { kind: "guest", customerId: mali }, payeeKind: "guest", affiliateId: undefined, candidates: [],
    snapshot: { capturedAt: 0, flags: ["self_referral"], candidates: [], invite: { customerId: mali, code: "MALI", firstName: "Mali", via: "link", eligible: true } },
  });
  screenData({ lists: { review: [credit({}), self] } });
  await show("tab=review");
  const reopen = mutation("marketing/commands/reopenCredit:reopenCredit");
  await click(button("Nobody"));
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).toHaveBeenLastCalledWith({
    creditId: "credit1", decision: "rejected", reason: "Nobody gets this sale", expectedRevision: 4,
  });
  expect(toast()).toContain("No commission on this sale");
  await click(button("Undo"));
  expect(reopen).toHaveBeenCalledWith({ creditId: "credit1", expectedRevision: 5, reason: "Undo" });

  await click(rowFor("BK-2002"));
  await click(button("Same phone number"));
  await click(button("No credit"));
  expect(toast()).toContain("No credit for Mali");
  await click(button("Undo"));
  expect(reopen).toHaveBeenLastCalledWith({ creditId: "credit2", expectedRevision: 5, reason: "Undo" });
});

it("Review: a possible self-invite needs a reason, and pre-picked credits change only with one", async () => {
  const self = credit({
    _id: "credit2", flags: ["self_referral"], payee: { kind: "guest", customerId: mali }, payeeKind: "guest", affiliateId: undefined, candidates: [],
    snapshot: { capturedAt: 0, flags: ["self_referral"], candidates: [], invite: { customerId: mali, code: "MALI", firstName: "Mali", via: "link", eligible: true } },
  });
  const picked = credit({ _id: "credit3", ref: "BK-2002", stage: "on_hold", prepicked: true, revision: 7 });
  screenData({ lists: { review: [self], on_hold: [picked] } });
  await show("tab=review");
  expect(text()).toContain("Self-invite?");
  await click(button("Allow credit"));
  expect(text()).toContain("Add a reason");
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).not.toHaveBeenCalled();
  await click(button("Guest confirmed a friend"));
  await click(button("Allow credit"));
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).toHaveBeenCalledWith({
    creditId: "credit2", decision: "approved", reason: "Guest confirmed a friend", expectedRevision: 4, pick: "guest",
  });
  expect(text()).toContain("Credited to Mali");

  expect(text()).toContain("Pre-picked automatically");
  await click(rowFor("BK-2002"));
  await click(radio("Ben (code)"));
  await click(button("Change"));
  expect(mutation("marketing/commands/changeCreditPick:changeCreditPick")).not.toHaveBeenCalled();
  await click(button("Partner confirmed"));
  await click(button("Change"));
  expect(mutation("marketing/commands/changeCreditPick:changeCreditPick")).toHaveBeenCalledWith({
    creditId: "credit3", expectedRevision: 7, pick: { kind: "partner", affiliateId: ben }, reason: "Partner confirmed",
  });
});

const tickBox = (ref: string) => document.querySelector<HTMLInputElement>(`input[type="checkbox"][aria-label="Select ${ref}"]`)!;
const bulkBar = () => document.querySelector<HTMLElement>('[data-testid="review-bulk-bar"]');
const selfInvite = (id: string, ref: string, over: Record<string, unknown> = {}) => credit({
  _id: id, ref, flags: ["self_referral"], payee: { kind: "guest", customerId: mali }, payeeKind: "guest", affiliateId: undefined, candidates: [],
  snapshot: { capturedAt: 0, flags: ["self_referral"], candidates: [], invite: { customerId: mali, code: "MALI", firstName: "Mali", via: "link", eligible: true } },
  ...over,
});

it("Review: rows with the same flag are ticked and decided together with one reason, and Undo sends them all back", async () => {
  const rows = [
    credit({}),
    // Frozen to Ben (his code came first).
    credit({ _id: "credit4", ref: "BK-1004", revision: 2, payee: { kind: "partner", affiliateId: ben }, affiliateId: ben }),
    selfInvite("credit5", "BK-2005"),
    selfInvite("credit6", "BK-2006"),
  ];
  screenData({ lists: { review: rows } });
  const done = [{ creditId: "credit1", expectedRevision: 5 }, { creditId: "credit4", expectedRevision: 3 }];
  mutation("marketing/commands/decideCredits:decideCredits").mockResolvedValue({ done, failed: [] });
  mutation("marketing/commands/decideCredits:undoDecisions").mockResolvedValue({ done, failed: [] });
  await show("tab=review");
  expect(bulkBar()).toBeNull();
  // Each two-claim row says who its claim order picked: the one a batch approval credits.
  expect(rowFor("BK-1001").textContent).toContain("Ben (code), Anna (link) → Anna");
  expect(rowFor("BK-1004").textContent).toContain("→ Ben");
  await click(tickBox("BK-1001"));
  expect(bulkBar()!.textContent).toContain("1 selected");
  expect(bulkBar()!.textContent).toContain("Two claim it");
  // A ticked row closes the open one; another flag can't join this batch.
  expect(rowFor("BK-1001").getAttribute("aria-expanded")).toBe("false");
  expect(tickBox("BK-2005").disabled).toBe(true);
  await click(button("Select all 2"));
  expect(bulkBar()!.textContent).toContain("2 selected");
  expect(tickBox("BK-1004").checked).toBe(true);
  expect(bulkBar()!.querySelector('[data-testid="bulk-picks"]')!.textContent).toBe("Credit 2 picks: Anna ×1, Ben ×1");

  await click(button("Credit 2 picks"));
  expect(bulkBar()!.textContent).toContain("Add a reason");
  const decide = mutation("marketing/commands/decideCredits:decideCredits");
  expect(decide).not.toHaveBeenCalled();
  await click(button("Claim order is right"));
  await click(button("Credit 2 picks"));
  expect(decide).toHaveBeenCalledWith({
    items: [{ creditId: "credit1", expectedRevision: 4 }, { creditId: "credit4", expectedRevision: 2 }],
    group: "two_claim", decision: "approved", reason: "Claim order is right",
  });
  // The single path is untouched.
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).not.toHaveBeenCalled();
  expect(bulkBar()).toBeNull();
  expect(toast()).toContain("2 sales credited to the claim order's pick");
  await click(button("Undo"));
  expect(mutation("marketing/commands/decideCredits:undoDecisions")).toHaveBeenCalledWith({ items: done });
});

it("Review: a bulk decision names the credits it couldn't save, and ticks of another flag stay off", async () => {
  screenData({ lists: { review: [credit({}), selfInvite("credit5", "BK-2005"), selfInvite("credit6", "BK-2006", { revision: 9 })] } });
  mutation("marketing/commands/decideCredits:decideCredits").mockResolvedValue({
    done: [{ creditId: "credit5", expectedRevision: 5 }],
    failed: [{ creditId: "credit6", message: "Credit changed; refresh before reviewing" }],
  });
  await show("tab=review");
  // A lone conflict has nothing to be decided with.
  expect(document.querySelector('input[aria-label="Select BK-1001"]')).toBeNull();
  await click(tickBox("BK-2005"));
  await click(tickBox("BK-2006"));
  expect(bulkBar()!.textContent).toContain("Self-invite?");
  await click(button("Same phone number"));
  await click(button("No credit for 2"));
  expect(mutation("marketing/commands/decideCredits:decideCredits")).toHaveBeenCalledWith({
    items: [{ creditId: "credit5", expectedRevision: 4 }, { creditId: "credit6", expectedRevision: 9 }],
    group: "self_referral", decision: "rejected", reason: "Same phone number",
  });
  expect(toast()).toContain("No credit on 1 sale · 1 not saved: Credit changed; refresh before reviewing");
});

it("Review: a ticked row with nobody picked can't be approved in a batch, only refused", async () => {
  const nobody = { payee: { kind: "none" }, payeeKind: "none", affiliateId: undefined };
  screenData({ lists: { review: [credit({ ...nobody, flags: ["device_limit"], candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }] }),
    credit({ _id: "credit7", ref: "BK-1007", flags: ["device_limit"], candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }] })] } });
  await show("tab=review");
  await click(tickBox("BK-1001"));
  await click(tickBox("BK-1007"));
  expect(bulkBar()!.textContent).toContain("Nobody is picked on BK-1001: decide it on its own.");
  expect(button("Allow 2 credits")!.disabled).toBe(true);
  expect(button("No credit for 2")!.disabled).toBe(false);
});

it("Review: a row with two reasons, or money moved on it, is decided on its own; the bar drops its reason when it closes", async () => {
  const device = (id: string, ref: string, over: Record<string, unknown> = {}) => credit({
    _id: id, ref, flags: ["device_limit"], candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }],
    snapshot: { capturedAt: 0, flags: ["device_limit"], affiliateId: anna, candidates: [] }, ...over,
  });
  screenData({ lists: { review: [
    device("credit1", "BK-1001"),
    device("credit2", "BK-1002"),
    device("credit3", "BK-1003", { moneyMoved: true }),
    device("credit4", "BK-1004", { flags: ["device_limit", "referral_claimed_slug"] }),
    credit({ _id: "credit5", ref: "BK-1005", flags: [], candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }], moneyMoved: true }),
  ] } });
  await show("tab=review");
  expect(rowFor("BK-1003").textContent).toContain("Busy device · Money moved");
  expect(rowFor("BK-1004").textContent).toContain("Link name typed, no visit · Busy device");
  expect(rowFor("BK-1005").textContent).toContain("Money moved");
  for (const ref of ["BK-1003", "BK-1004", "BK-1005"]) expect(document.querySelector(`input[aria-label="Select ${ref}"]`)).toBeNull();
  await click(tickBox("BK-1001"));
  // Only the one other plain Busy device row can join.
  expect(button("Select all 2")).toBeDefined();
  await click(button("Different guests"));
  expect(document.querySelector<HTMLInputElement>("#bulk-reason")!.value).toBe("Different guests");
  expect(bulkBar()!.querySelector('[data-testid="bulk-picks"]')!.textContent).toBe("Allow 1 credit: Anna ×1");
  await click(tickBox("BK-1001"));
  expect(bulkBar()).toBeNull();
  await click(tickBox("BK-1002"));
  expect(document.querySelector<HTMLInputElement>("#bulk-reason")!.value).toBe("");
});

it("Review tab counts the referrals that need a decision", async () => {
  screenData();
  backend.results.set("marketing/affiliateOverview:needsDecision", { count: 4, more: false });
  await show();
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"], a, button')].find((item) => item.textContent?.startsWith("Review"))!;
  expect(tab.querySelector('[data-slot="count-badge"]')?.getAttribute("data-count")).toBe("4");
  expect(tab.textContent).toContain("4 to decide");
  backend.results.set("marketing/affiliateOverview:needsDecision", { count: 0, more: false });
  await show();
  expect(document.querySelector('[data-slot="count-badge"]')).toBeNull();
});

it("Overview's decision line shows the badges' count, 99+ past the cap", async () => {
  screenData();
  backend.results.set("marketing/affiliateOverview:needsDecision", { count: 99, more: true });
  await show();
  const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"], a, button')].find((item) => item.textContent?.startsWith("Review"))!;
  expect(tab.querySelector('[data-slot="count-badge"]')?.getAttribute("data-count")).toBe("99+");
  expect(rowFor("99+ bookings need a decision")).toBeDefined();
  backend.results.set("marketing/affiliateOverview:needsDecision", { count: 1, more: false });
  await show();
  expect(rowFor("1 booking needs a decision")).toBeDefined();
});

it("Settings: a money row needs a reason, saves with its start date, shows as planned with ×, and Undo undoes it", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 4 });
  await show("tab=settings");
  expect(text()).toContain("Programme settings");
  await click(settingRow("hold"));
  await click(button("Raise hold"));
  await click(button("Save"));
  expect(text()).toContain("Add a reason: it goes into History.");
  expect(save).not.toHaveBeenCalled();

  const starts = addDays(resortTodayIso(), 10);
  await click(button("Season change"));
  await type(document.querySelector('[aria-label="Starts on"]')!, starts);
  await click(button("Save"));
  expect(save).toHaveBeenCalledWith({
    expectedVersion: 3, expectedInForce: 3, reason: "Season change", effectiveFrom: starts,
    settings: { ...PROGRAMME_DEFAULTS, payouts: { ...PROGRAMME_DEFAULTS.payouts, holdDays: 15 } },
  });
  await click(button("Undo hold"));
  expect(mutation("marketing/program:undo")).toHaveBeenCalledWith({ version: 4 });

  // The planned change shows on its row with ×, which cancels it.
  backend.results.set("marketing/program:current", current({
    version: 4,
    scheduled: [{ version: 4, effectiveFrom: starts, effectiveAt: resortMidnight(starts), reason: "Season change", changes: [{ path: "payouts.holdDays", before: "14 days", after: "15 days" }] }],
  }));
  await show("tab=settings");
  expect(settingRow("hold").closest("li")!.textContent).toContain(`From ${shortDate(starts)}: 15 days`);
  await click(button(`Cancel the change planned for ${shortDate(starts)}`));
  expect(mutation("marketing/program:cancelScheduled")).toHaveBeenCalledWith({ version: 4 });
});

it("Settings: a manager sees money and owner rows read-only but toggles a sharing row; unsupported options explain why", async () => {
  screenData({ current: current({ canEditMoney: false }) });
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 4 });
  await show("tab=settings");
  expect(settingRow("hold").disabled).toBe(true);
  expect(settingRow("showDates").disabled).toBe(true);
  expect(text()).toContain("You can change sharing and portal rows.");
  const mediaKit = () => settingRow("mediaKit");
  expect(mediaKit().getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelectorAll('[role="switch"]')).toHaveLength(0);
  await click(mediaKit());
  expect(save).toHaveBeenLastCalledWith({
    expectedVersion: 3, expectedInForce: 3, settings: { ...PROGRAMME_DEFAULTS, portal: { ...PROGRAMME_DEFAULTS.portal, mediaKit: false } },
  });
  expect(mediaKit().getAttribute("aria-pressed")).toBe("false");
  // The next save builds on the one before, before the query catches up.
  save.mockResolvedValueOnce({ version: 5 });
  await click(mediaKit());
  expect(save).toHaveBeenLastCalledWith({ expectedVersion: 4, expectedInForce: 4, settings: PROGRAMME_DEFAULTS });

  screenData();
  await show("tab=settings");
  await click(settingRow("credit"));
  expect(button("Why Stays is unavailable")).toBeDefined();
  await click(settingRow("selfChecks"));
  expect(button("Why Same card is unavailable")).toBeDefined();
  await click(settingRow("joining"));
  expect(button("Why public apply form is unavailable")).toBeDefined();
});

it("Settings: a save someone else beat says so and loads the current settings", async () => {
  screenData();
  mutation("marketing/program:save").mockRejectedValueOnce(
    new ConvexError({ code: "STALE_PROGRAMME", message: "These settings changed. Load the current settings and try again." }),
  );
  await show("tab=settings");
  await click(settingRow("mediaKit"));
  expect(text()).toContain("Settings changed, reload");
  expect(text()).toContain("These settings changed · Load current settings");
  backend.fetch.mockResolvedValue(current({ version: 5, inForceVersion: 5, settings: { ...PROGRAMME_DEFAULTS, invites: { ...PROGRAMME_DEFAULTS.invites, capPerYear: 12 } } }));
  await click(button("Load current settings"));
  expect(backend.fetch).toHaveBeenCalledWith("marketing/program:current", {});
  expect(text()).not.toContain("These settings changed");
  expect(settingRow("cap").textContent).toContain("Up to 12 rewards per guest a year");
  mutation("marketing/program:save").mockResolvedValueOnce({ version: 6 });
  await click(settingRow("mediaKit"));
  expect(mutation("marketing/program:save")).toHaveBeenLastCalledWith(expect.objectContaining({ expectedVersion: 5, expectedInForce: 5 }));
});

it("Settings: a scheduled change that starts while the page is open is fetched again, and our older copy gives way", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 4 });
  await show("tab=settings");
  // The owner plans a longer hold for tomorrow; the page keeps showing today's rule.
  await click(settingRow("hold"));
  await click(button("Raise hold"));
  await click(button("Season change"));
  await type(document.querySelector('[aria-label="Starts on"]')!, addDays(resortTodayIso(), 1));
  await click(button("Save"));
  expect(settingRow("hold").textContent).toContain("Commission is approved 14 days after");
  // Tomorrow: the subscription still holds yesterday's answer (its start is due), so the page reads it again.
  const started = { ...PROGRAMME_DEFAULTS, payouts: { ...PROGRAMME_DEFAULTS.payouts, holdDays: 15 } };
  backend.fetch.mockResolvedValue(current({ version: 4, inForceVersion: 4, settings: started }));
  backend.results.set("marketing/program:current", current({
    version: 4,
    scheduled: [{ version: 4, effectiveFrom: resortTodayIso(), effectiveAt: Date.now() - 1000, reason: "Season change", changes: [{ path: "payouts.holdDays", before: "14 days", after: "15 days" }] }],
  }));
  await show("tab=settings");
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(backend.fetch).toHaveBeenCalledWith("marketing/program:current", {});
  expect(settingRow("hold").textContent).toContain("Commission is approved 15 days after");
  save.mockResolvedValueOnce({ version: 5 });
  await click(settingRow("mediaKit"));
  expect(save).toHaveBeenLastCalledWith({
    expectedVersion: 4, expectedInForce: 4, settings: { ...started, portal: { ...started.portal, mediaKit: false } },
  });
});

it("Settings: a quick double click on a toggle row ends where it started, each save building on the last", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValueOnce({ version: 4 }).mockResolvedValueOnce({ version: 5 });
  await show("tab=settings");
  await act(async () => {
    settingRow("mediaKit").click();
    settingRow("mediaKit").click();
  });
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[0]![0]).toMatchObject({ expectedVersion: 3, settings: { portal: { mediaKit: false } } });
  expect(save.mock.calls[1]![0]).toEqual({ expectedVersion: 4, expectedInForce: 4, settings: PROGRAMME_DEFAULTS });
  expect(settingRow("mediaKit").getAttribute("aria-pressed")).toBe("true");
  expect(text()).not.toContain("Nothing changed");
});

it("Settings: holding + on a stepper row saves once the steps pause, or when another row opens", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 4 });
  await show("tab=settings");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await click(settingRow("bookWithin"));
  for (let step = 0; step < 3; step++) await click(button("Raise booking window"));
  expect(save).not.toHaveBeenCalled();
  await act(async () => {
    vi.advanceTimersByTime(1000);
  });
  expect(save).toHaveBeenCalledTimes(1);
  expect(save).toHaveBeenLastCalledWith({
    expectedVersion: 3, expectedInForce: 3, settings: { ...PROGRAMME_DEFAULTS, invites: { ...PROGRAMME_DEFAULTS.invites, bookWithinDays: 33 } },
  });

  save.mockResolvedValue({ version: 5 });
  await click(settingRow("device"));
  await click(button("Raise bookings a week"));
  await click(button("Raise bookings a week"));
  await click(settingRow("hold"));
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1]![0]).toMatchObject({ expectedVersion: 4, settings: { attribution: { deviceLimit: 5 }, invites: { bookWithinDays: 33 } } });
});

it("Settings: a row holding two settings shows each scheduled change with its own ×", async () => {
  const first = addDays(resortTodayIso(), 5);
  const second = addDays(resortTodayIso(), 20);
  screenData({ current: current({
    version: 5,
    scheduled: [
      { version: 4, effectiveFrom: first, effectiveAt: Date.now() + 5 * 86_400_000, reason: "Pay sooner", changes: [{ path: "payouts.schedule", before: "monthly", after: "every two weeks" }] },
      { version: 5, effectiveFrom: second, effectiveAt: Date.now() + 20 * 86_400_000, reason: "Month end", changes: [{ path: "payouts.payday", before: "the 5th", after: "the 10th" }, { path: "payouts.holdDays", before: "14 days", after: "21 days" }] },
    ],
  }) });
  await show("tab=settings");
  const payday = settingRow("payday").closest("li")!;
  expect(payday.textContent).toContain(`From ${shortDate(first)}: every two weeks`);
  expect(payday.textContent).toContain(`From ${shortDate(second)}: the 10th`);
  expect(payday.textContent).not.toContain("21 days");
  expect(payday.textContent).toContain("2 changes planned");
  expect(settingRow("hold").closest("li")!.textContent).toContain(`From ${shortDate(second)}: 21 days`);
  await click(payday.querySelector(`[aria-label="Cancel the change planned for ${shortDate(second)}"]`)!);
  expect(mutation("marketing/program:cancelScheduled")).toHaveBeenCalledWith({ version: 5 });
});

it("Settings: every self-invite check can be switched off", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValueOnce({ version: 4 }).mockResolvedValueOnce({ version: 5 });
  await show("tab=settings");
  await click(settingRow("selfChecks"));
  await click(button("Same email"));
  expect(button("Same phone")!.disabled).toBe(false);
  await click(button("Same phone"));
  expect(save).toHaveBeenLastCalledWith({
    expectedVersion: 4, expectedInForce: 4,
    settings: { ...PROGRAMME_DEFAULTS, attribution: { ...PROGRAMME_DEFAULTS.attribution, selfChecks: { email: false, phone: false, card: false } } },
  });
  expect(settingRow("selfChecks").textContent).toContain("Off: self-invites aren't checked");
});

it("Settings: a share message or tax ID that can't be saved keeps its editor open, and the draft, until fixed or discarded", async () => {
  screenData();
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 4 });
  await show("tab=settings");
  await click(settingRow("message"));
  const message = () => document.querySelector<HTMLTextAreaElement>('[aria-label="Share message in English"]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message()!, "Come stay {nope}");
    message()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(settingRow("channels"));
  expect(message()?.value).toBe("Come stay {nope}");
  expect(text()).toContain("only {name}, {offer}, {resort} and {link} can be filled in");
  expect(save).not.toHaveBeenCalled();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(message()!, "Come stay with {name}");
    message()!.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await click(settingRow("channels"));
  expect(save).toHaveBeenLastCalledWith(expect.objectContaining({
    settings: { ...PROGRAMME_DEFAULTS, invites: { ...PROGRAMME_DEFAULTS.invites, message: { ...PROGRAMME_DEFAULTS.invites.message, en: "Come stay with {name}" } } },
  }));
  expect(message()).toBeNull();
  expect(settingRow("channels").getAttribute("aria-expanded")).toBe("true");

  await click(settingRow("taxId"));
  await type(document.querySelector('[aria-label="Tax ID"]')!, "12345");
  await click(settingRow("taxId"));
  expect(document.querySelector<HTMLInputElement>('[aria-label="Tax ID"]')?.value).toBe("12345");
  expect(text()).toContain("The resort's tax ID is 13 digits with a valid check digit.");
  await click(button("Discard changes"));
  expect(document.querySelector('[aria-label="Tax ID"]')).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it("Settings History lists saves newest first with reason and before → after", async () => {
  screenData();
  backend.history = [
    {
      version: 3, savedAt: Date.UTC(2026, 11, 10, 3), savedByEmail: "owner@example.com", reason: "Season change", reasonHidden: false,
      changes: [{ path: "payouts.holdDays", before: "14 days", after: "21 days" }], money: true, effectiveFrom: "2026-12-10",
      effectiveAt: Date.UTC(2026, 11, 10, 3), status: "active",
    },
    {
      version: 2, savedAt: Date.UTC(2026, 11, 9, 3), savedByEmail: "Staff", reason: null, reasonHidden: true,
      changes: [{ path: "portal.mediaKit", before: "On", after: "Off" }], money: false, effectiveFrom: "2026-12-09",
      effectiveAt: Date.UTC(2026, 11, 9, 3), status: "undone",
    },
  ];
  await show("tab=settings");
  const history = document.querySelector('[data-section="history"]')!.textContent!;
  expect(history).toContain("Hold");
  expect(history).toContain("Season change");
  expect(history).toContain("14 days → 21 days");
  expect(history).toContain("Media kit · Undone");
  expect(history).toContain("Reason hidden");
  expect(history.indexOf("Hold")).toBeLessThan(history.indexOf("Media kit"));
});

it("Settings History: with the defaults in use the owner saves them with a reason; Undo undoes it; others see the notice only", async () => {
  screenData({ current: current({ version: 0, inForceVersion: 0, defaultsInUse: true }) });
  const save = mutation("marketing/program:save");
  save.mockResolvedValue({ version: 1 });
  await show("tab=settings");
  const notice = () => document.querySelector('[data-testid="defaults-in-use"]');
  expect(notice()?.textContent).toContain("Defaults in use");
  await click(button("Save defaults")!);
  await click(button("Save")!);
  expect(notice()?.textContent).toContain("Add a reason: it goes into History.");
  expect(save).not.toHaveBeenCalled();
  await click(button("Record before launch")!);
  await click(button("Save")!);
  expect(save).toHaveBeenCalledWith({
    expectedVersion: 0, expectedInForce: 0, settings: PROGRAMME_DEFAULTS, reason: "Record before launch", adoptDefaults: true,
  });
  // Our save is in force at once: the notice goes before the subscription catches up.
  expect(notice()).toBeNull();
  await click(button("Undo defaults")!);
  expect(mutation("marketing/program:undo")).toHaveBeenCalledWith({ version: 1 });
  expect(notice()?.textContent).toContain("Defaults in use");

  // A saved defaults version reads as such in History.
  backend.history = [{
    version: 1, savedAt: Date.UTC(2026, 11, 10, 3), savedByEmail: "owner@example.com", reason: "Record before launch", reasonHidden: false,
    changes: [], money: false, effectiveFrom: "2026-12-10", effectiveAt: Date.UTC(2026, 11, 10, 3), status: "active",
  }];
  backend.results.set("marketing/program:current", current({ version: 1, inForceVersion: 1 }));
  await show("tab=settings");
  expect(notice()).toBeNull();
  expect(document.querySelector('[data-section="history"]')!.textContent).toContain("Defaults saved");

  // A manager reads the notice without the button.
  backend.results.set("marketing/program:current", current({ version: 0, inForceVersion: 0, defaultsInUse: true, canEditMoney: false }));
  await show("tab=settings");
  expect(notice()?.textContent).toContain("Defaults in use");
  expect(button("Save defaults")).toBeUndefined();
});

it("Settings: a link to #guest-invites lands on the Guest invites section once the settings load", async () => {
  screenData();
  const scrolled: Element[] = [];
  const spy = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(function (this: HTMLElement) {
    scrolled.push(this);
  });
  try {
    window.history.replaceState(null, "", "/admin/marketing/affiliates?tab=settings#guest-invites");
    backend.results.set("marketing/program:current", undefined);
    await show("tab=settings");
    expect(scrolled).toEqual([]);
    backend.results.set("marketing/program:current", current());
    await show("tab=settings");
    const section = document.getElementById("guest-invites");
    expect(section?.getAttribute("data-section")).toBe("invites");
    expect(scrolled).toEqual([section]);

    // Without the hash the page stays at the top.
    window.history.replaceState(null, "", "/admin/marketing/affiliates?tab=settings");
    act(() => root.unmount());
    root = createRoot(host);
    scrolled.length = 0;
    await show("tab=settings");
    expect(scrolled).toEqual([]);
  } finally {
    spy.mockRestore();
    window.history.replaceState(null, "", "/");
  }
});

it("with the programme switched off, each tab is today's", async () => {
  screenData({ on: false });
  await show();
  expect(text()).toContain("Partners who send you guests, the referrals to review, and what they are owed.");
  expect(document.querySelector('[data-slot="stat-strip"]')).toBeNull();
  expect(text()).toContain("Referral partners");
  await show("tab=review");
  expect(text()).not.toContain("Needs a decision");
  expect(document.querySelector("#affiliate-filter")).not.toBeNull();
  expect(backend.queried.some((q) => q.name === "marketing/referralLedger:list")).toBe(false);
  // No server names to read: what is off, whom to ask, and the name folded away (362, 342).
  for (const tab of ["settings", "payouts"]) {
    await show(`tab=${tab}`);
    expect(text()).toContain("The affiliate programme is off");
    expect(text()).toContain("Ask the person who looks after your website.");
    const details = document.querySelector("details:has(code)")!;
    expect(details.querySelector("summary")!.textContent).toBe("Technical details");
    expect(details.hasAttribute("open")).toBe(false);
    expect(text().replace(details.textContent!, "")).not.toContain("_ENABLED");
  }
});

it("Review: a referral captured while the programme was off is decided on its own, with no Undo, and not approved before it is paid", async () => {
  const manual = (over: Record<string, unknown>) => credit({
    manual: true, payee: undefined, payeeKind: null, programVersion: null, flags: [], snapshot: { capturedAt: 0, flags: [], affiliateId: anna, candidates: [] },
    candidates: [{ affiliateId: anna, name: "Anna", slug: "anna", origin: "link", eligible: true }],
    ...over,
  });
  screenData({ lists: { review: [manual({}), manual({ _id: "credit2", ref: "BK-2002", eligible: false, eligibleNet: 0 })] } });
  await show("tab=review");
  expect(rowFor("BK-1001").textContent).toContain("Manual review");
  expect(document.querySelector('input[aria-label="Select BK-1001"]')).toBeNull();
  await click(button("Checked the booking"));
  await click(button("Allow credit"));
  expect(mutation("marketing/commands/reviewCredit:reviewCredit")).toHaveBeenCalledWith({
    creditId: "credit1", decision: "approved", reason: "Checked the booking", expectedRevision: 4, affiliateId: anna,
  });
  expect(toast()).toContain("Credited to Anna");
  expect(button("Undo")).toBeUndefined();
  await click(rowFor("BK-2002"));
  if (rowFor("BK-2002").getAttribute("aria-expanded") !== "true") await click(rowFor("BK-2002"));
  expect(text()).toContain("Not eligible for approval yet");
  expect(button("Allow credit")!.disabled).toBe(true);
  expect(button("No credit")!.disabled).toBe(false);
});
