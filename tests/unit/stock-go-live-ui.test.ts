// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { GO_LIVE_FIX_HREF, StockGoLiveSheet } from "@/components/stock/StockGoLive";
import { StockGoLiveEntry } from "@/components/stock/StockGoLiveEntry";
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  failing: new Set<string>(),
  subscribed: new Set<string>(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  push: vi.fn(),
  select: vi.fn(async () => true),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (args === "skip") return undefined;
    state.subscribed.add(name);
    if (state.failing.has(name)) throw new Error(`${name} failed`);
    return state.queries[name];
  },
  useMutation: (ref: Parameters<typeof getFunctionName>[0]) => {
    const name = getFunctionName(ref);
    return (state.mutations[name] ??= vi.fn().mockResolvedValue({ status: "live" }));
  },
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: "resort", name: "Main resort" }, select: state.select }),
}));
vi.mock("@/platform/navigation", () => ({ useRouter: () => ({ push: state.push }) }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let host: HTMLDivElement;

const branches = [
  { branchId: "resort", name: "Main resort", sellMode: "warn", blockUnlocked: false, policyRevision: 2 },
  { branchId: "beach", name: "Beach shop", sellMode: "warn", blockUnlocked: false, policyRevision: 0 },
];
const ok = [
  { id: "newPayments", severity: "ok", fix: { kind: "checkoutRules" } },
  { id: "stockLead", severity: "ok", branchId: "resort", count: 1, fix: { kind: "stockRoles" } },
  { id: "activeProducts", severity: "ok", count: 42, fix: { kind: "products" } },
];
const warnings = [
  { id: "neverStocked", severity: "warning", branchId: "beach", count: 6, fix: { kind: "openingStock" } },
  { id: "noCost", severity: "warning", count: 14, fix: { kind: "costs" } },
];
const report = (checks: unknown[], live: unknown = null) => ({ settingsRevision: 4, products: "off", live, branches, checks });

function serve({ checks, access = { stockGoLive: null } }: { checks?: unknown; access?: unknown } = {}) {
  state.queries = { "commerce/stock:goLiveChecks": checks, "commerce/stock:access": access };
}
const render = async (node: ReturnType<typeof createElement>, role: ShellRole = "owner") =>
  act(async () => root.render(createElement(IntlProvider, { locale: "en", messages: commerce } as never, createElement(StaffAccessProvider, { access: staffAccessFor(role) }, node))));
const sheet = () => createElement(StockGoLiveSheet, { onClose: () => {} });
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label);
const click = async (node: Element | null | undefined) => { expect(node).toBeTruthy(); await act(async () => (node as HTMLElement).click()); };

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  state.failing.clear();
  state.subscribed.clear();
  state.mutations = {};
  state.push.mockClear();
  state.select.mockClear();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("go-live sheet", () => {
  it("shows the checks loading with Start selling off", async () => {
    serve({ checks: undefined });
    await render(sheet());
    expect(text()).toContain("Checking every branch…");
    expect(button("Start selling · Managers only")?.disabled).toBe(true);
  });

  it("lists blockers under Must fix with one fix each, and hides the start options", async () => {
    serve({ checks: report([
      { id: "newPayments", severity: "blocker", count: 1, fix: { kind: "checkoutRules" } },
      { id: "stockLead", severity: "blocker", branchId: "beach", count: 0, fix: { kind: "stockRoles" } },
      ...warnings, ok[2],
    ]) });
    await render(sheet());
    expect(document.querySelector("[data-testid=go-live-summary]")?.textContent).toBe("Checks · 2 blockers");
    const mustFix = document.querySelector("section[aria-label='Must fix']")!;
    expect(mustFix.textContent).toContain("Waiting for 1 till to reload.");
    expect(mustFix.textContent).toContain("Beach shop has no stock lead.");
    expect(document.querySelector("section[aria-label='Should fix']")?.textContent).toContain("Beach shop: 6 items never stocked");
    expect(document.querySelector("[data-testid=go-live-passed]")?.textContent).toContain("Ready · 1 check passed");
    expect(document.querySelector("[data-testid=go-live-options]")).toBeNull();
    expect(text()).toContain("Fix the 2 blockers to start.");
    expect(button("Start selling · Managers only")?.disabled).toBe(true);

    // A branch's fix switches to that branch, then opens the existing page.
    expect(mustFix.textContent).toContain("Give one in Balances › Branch stock access.");
    await click(button("Balances"));
    expect(state.select).toHaveBeenCalledWith("beach");
    expect(state.push).toHaveBeenCalledWith("/admin/stock/balances");
    await click(button("Checkout rules"));
    expect(state.push).toHaveBeenLastCalledWith("/admin/settings?tab=checkoutRules");
  });

  it("shows a check that couldn't finish as not ready, under a neutral title", async () => {
    serve({ checks: report([
      { id: "lotsMatch", severity: "blocker", branchId: "resort", unchecked: true, fix: { kind: "lots" } },
      { id: "noCost", severity: "warning", unchecked: true, fix: { kind: "costs" } },
    ]) });
    await render(sheet());
    expect(text()).toContain("Couldn't finish this check, so it doesn't count as ready.");
    expect(document.querySelector("[data-testid=check-lotsMatch]")?.textContent).toContain("Lot balances at Main resort");
    expect(document.querySelector("[data-testid=check-noCost]")?.textContent).toContain("Item costs");
    expect(text()).not.toContain("Every item has a cost");
    expect(text()).not.toContain("Lots match on hand");
    expect(button("Start selling · Managers only")?.disabled).toBe(true);
  });

  it("starts in one tap with the defaults filled when only warnings remain", async () => {
    // Beach shop is Off today: it still starts in Warn unless the owner picks otherwise.
    serve({ checks: { ...report([...warnings, ...ok]), branches: [branches[0], { ...branches[1], sellMode: "off" }] } });
    await render(sheet());
    expect(document.querySelector("[data-testid=go-live-summary]")?.textContent).toBe("Ready · 2 warnings");
    expect(text()).toContain("Warnings don't stop go-live.");
    const options = document.querySelector("[data-testid=go-live-options]")!;
    expect(options.textContent).toContain("Block after a whole-branch count");
    // Block is locked at both branches; Warn is chosen.
    const blocks = [...options.querySelectorAll<HTMLButtonElement>("button")].filter((node) => node.textContent === "Block");
    expect(blocks.map((node) => node.disabled)).toEqual([true, true]);
    expect((document.querySelector("input") as HTMLInputElement).value).toBe("Desk rehearsal");

    await click(button("Start selling · Managers only"));
    const goLive = state.mutations["commerce/stock:goLive"];
    expect(goLive).toHaveBeenCalledTimes(1);
    expect(goLive.mock.calls[0][0]).toMatchObject({
      settingsRevision: 4, products: "managers", reason: "Desk rehearsal",
      startModes: [{ branchId: "resort", expectedRevision: 2, sellMode: "warn" }, { branchId: "beach", expectedRevision: 0, sellMode: "warn" }],
    });
    expect(goLive.mock.calls[0][0].key).toMatch(/^golive-/);

    // Everyone changes the button text and what is sent.
    await click(button("Everyone"));
    await click(button("Start selling · Everyone"));
    expect(goLive.mock.calls[1][0]).toMatchObject({ products: "everyone" });
    expect(goLive.mock.calls[1][0].key).toBe(goLive.mock.calls[0][0].key);
  });

  it("shows each server refusal in the copy's words, never the server's, and keeps the sheet open", async () => {
    serve({ checks: report(ok) });
    const refusals: [Record<string, unknown>, string][] = [
      [{ code: "STALE_STOCK_POLICY" }, "A branch's stock mode changed elsewhere. Check the options again."],
      [{ code: "go_live_blocked", blockers: [] }, "Something still blocks stock selling."],
      [{ code: "go_live_branches" }, "The branches changed. Check the options again."],
      [{ code: "already_live" }, "Stock selling is already live."],
      [{ code: "stock_mode_locked", branchName: "Beach shop" }, "Count the whole Beach shop before using Block."],
      [{ code: "reason_too_long" }, "Keep the reason within 200 characters."],
      [{ code: "STALE_ADJUSTMENT_REVISION" }, "This changed on another screen."],
      [{ code: "PAYMENT_ROLLOUT_PENDING" }, "Switch to new payments and reload every till before enabling sales."],
      [{ code: "PRODUCT_SEARCH_NOT_READY" }, "Product search is still being prepared."],
      [{ code: "SOMETHING_NEW" }, "Couldn't start. Nothing was saved."],
    ];
    const goLive = vi.fn();
    for (const [data] of refusals) goLive.mockRejectedValueOnce(new ConvexError({ ...data, message: "server words" }));
    state.mutations["commerce/stock:goLive"] = goLive;
    await render(sheet());
    for (const [, words] of refusals) {
      await click(button("Start selling · Managers only"));
      const alert = document.querySelector("[role=alert]")?.textContent ?? "";
      expect(alert).toContain(words);
      expect(alert).not.toContain("server words");
    }
  });

  it("shows the setup history apart from the current Products level, with the tips left", async () => {
    const live = {
      status: "live", at: 1, by: "owner@example.com", products: "managers",
      startModes: [{ branchId: "resort", sellMode: "warn" }, { branchId: "beach", sellMode: "off" }],
    };
    serve({ checks: report([...warnings, ...ok], live) });
    await render(sheet());
    const history = document.querySelector("section[aria-label='Setup history']")!;
    expect(history.textContent).toContain("Products: Managers only");
    expect(history.textContent).toContain("Main resort: Warn");
    expect(history.textContent).toContain("Beach shop: Off");
    // Products was lowered in Checkout rules since: the current level shows on its own line.
    expect(document.querySelector("[data-testid=go-live-products-now]")?.textContent).toBe("Products at checkout now: Off");
    expect(text()).not.toContain("is live");
    expect(text()).toContain("14 items have no cost");
    expect(button("Start selling · Managers only")).toBeUndefined();

    serve({ checks: report(ok, live) });
    await render(sheet());
    expect(text()).toContain("Nothing left to set up.");
  });

  it("names the blockers for an inactive shop, unfinished search and many waiting tills", async () => {
    serve({ checks: report([
      { id: "sellingBranch", severity: "blocker", count: 0, fix: { kind: "branches" } },
      { id: "productSearch", severity: "blocker", fix: { kind: "products" } },
      { id: "newPayments", severity: "blocker", count: 32, atLeast: true, fix: { kind: "checkoutRules" } },
    ]) });
    await render(sheet());
    const mustFix = document.querySelector("section[aria-label='Must fix']")!;
    expect(mustFix.textContent).toContain("No branch is active. Activate one in Settings › Branches.");
    expect(mustFix.textContent).toContain("Product search is still being prepared. Try again in a few minutes.");
    // Search finishes on its own: no fix button.
    expect(document.querySelector("[data-testid=check-productSearch] button")).toBeNull();
    expect(mustFix.textContent).toContain("Waiting for 32+ tills to reload.");
    await click(button("Branches"));
    expect(state.push).toHaveBeenLastCalledWith("/admin/settings?tab=branches");
  });

  it("sends each fix to the page that fixes it", () => {
    expect(GO_LIVE_FIX_HREF).toEqual({
      branches: "/admin/settings?tab=branches",
      checkoutRules: "/admin/settings?tab=checkoutRules",
      stockRoles: "/admin/stock/balances",
      products: "/admin/stock/products",
      lots: "/admin/stock/expansion?view=lots",
      openingStock: "/admin/stock/balances",
      costs: "/admin/stock/purchasing?tab=receipts",
    });
  });

  it("shows the failed checks inside the sheet with a retry", async () => {
    serve({ checks: undefined });
    state.failing.add("commerce/stock:goLiveChecks");
    await render(sheet());
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Couldn't load the checks.");
    expect(button("Try again")).toBeTruthy();
  });

});

describe("go-live entry in the Stock header", () => {
  it("shows Set up stock selling to the owner until go-live, and opens the sheet", async () => {
    serve({ checks: report(ok) });
    await render(createElement(StockGoLiveEntry));
    await click(button("Set up stock selling"));
    // The sheet's code comes when it is opened.
    await vi.waitFor(() => expect(document.querySelector("[data-testid=go-live-sheet]")).toBeTruthy());
  });

  it("keeps the button while access loads, without loading the checks", async () => {
    serve({ checks: report(ok), access: undefined });
    await render(createElement(StockGoLiveEntry));
    expect(button("Set up stock selling")).toBeTruthy();
    expect(state.subscribed.has("commerce/stock:goLiveChecks")).toBe(false);
  });

  it("keeps the button when the access read fails", async () => {
    serve();
    state.failing.add("commerce/stock:access");
    await render(createElement(StockGoLiveEntry));
    expect(button("Set up stock selling")).toBeTruthy();
  });

  it("shows a plain Setup tips link after go-live, loading the checks only once it opens", async () => {
    serve({ checks: report(warnings, { status: "live" }), access: { stockGoLive: { at: 1 } } });
    await render(createElement(StockGoLiveEntry));
    expect(button("Set up stock selling")).toBeUndefined();
    expect(state.subscribed.has("commerce/stock:goLiveChecks")).toBe(false);
    await click(button("Setup tips"));
    await vi.waitFor(() => expect(state.subscribed.has("commerce/stock:goLiveChecks")).toBe(true));
  });

  it("shows nothing to other staff", async () => {
    serve({ checks: report(ok) });
    await render(createElement(StockGoLiveEntry), "manager");
    expect(host.textContent).toBe("");
  });
});

describe("go-live start options follow the server", () => {
  it("shows Products locked at Everyone when it is already there, and says what will happen", async () => {
    serve({ checks: { ...report(ok), products: "everyone" } });
    await render(sheet());
    expect(button("Start selling · Managers only")).toBeUndefined();
    expect(button("Managers only")?.disabled).toBe(true);
    expect(text()).toContain("Products is already Everyone. Lower it in Checkout rules.");
    await click(button("Start selling · Everyone"));
    expect(state.mutations["commerce/stock:goLive"].mock.calls[0][0]).toMatchObject({ products: "everyone" });
  });

  it("drops a choice made against an older revision back to its default", async () => {
    serve({ checks: report(ok) });
    await render(sheet());
    await click(button("Everyone"));
    const beach = () => document.querySelector("[aria-label='Start each branch in · Beach shop']")!;
    await click([...beach().querySelectorAll("button")].find((node) => node.textContent === "Off"));
    // Another owner sets Beach shop to Off and edits the checkout settings.
    serve({ checks: { ...report(ok), settingsRevision: 5, branches: [branches[0], { ...branches[1], sellMode: "off", policyRevision: 3 }] } });
    await render(sheet());
    expect(text()).toContain("Changed elsewhere. Check the options again.");
    await click(button("Start selling · Managers only"));
    expect(state.mutations["commerce/stock:goLive"].mock.calls[0][0]).toMatchObject({
      settingsRevision: 5, products: "managers",
      startModes: [{ branchId: "resort", expectedRevision: 2, sellMode: "warn" }, { branchId: "beach", expectedRevision: 3, sellMode: "warn" }],
    });
  });
});
