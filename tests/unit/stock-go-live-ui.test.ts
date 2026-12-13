// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { StaffAccessProvider } from "@/components/admin/staff-access";
import { StockGoLiveEntry, StockGoLiveSheet } from "@/components/stock/StockGoLive";
import { staffAccessFor, type ShellRole } from "./admin-shell-convex";

const state = vi.hoisted(() => ({
  queries: {} as Record<string, unknown>,
  failing: new Set<string>(),
  mutations: {} as Record<string, ReturnType<typeof vi.fn>>,
  push: vi.fn(),
  select: vi.fn(async () => true),
}));
vi.mock("convex/react", () => ({
  useQuery: (ref: Parameters<typeof getFunctionName>[0], args: unknown) => {
    const name = getFunctionName(ref);
    if (args === "skip") return undefined;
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
  act(async () => root.render(createElement(StaffAccessProvider, { access: staffAccessFor(role) }, node)));
const sheet = (canStart = true) => createElement(StockGoLiveSheet, { canStart, onClose: () => {} });
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("button")].find((node) => node.textContent?.trim() === label);
const click = async (node: Element | null | undefined) => { expect(node).toBeTruthy(); await act(async () => (node as HTMLElement).click()); };

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  state.failing.clear();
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
    await click(button("Give a role"));
    expect(state.select).toHaveBeenCalledWith("beach");
    expect(state.push).toHaveBeenCalledWith("/admin/stock/balances");
    await click(button("Checkout rules"));
    expect(state.push).toHaveBeenLastCalledWith("/admin/settings?tab=checkoutRules");
  });

  it("shows a check that couldn't finish as not ready", async () => {
    serve({ checks: report([{ id: "lotsMatch", severity: "blocker", branchId: "resort", unchecked: true, fix: { kind: "lots" } }]) });
    await render(sheet());
    expect(text()).toContain("Couldn't finish this check, so it doesn't count as ready.");
    expect(button("Start selling · Managers only")?.disabled).toBe(true);
  });

  it("starts in one tap with the defaults filled when only warnings remain", async () => {
    serve({ checks: report([...warnings, ...ok]) });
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

  it("shows the server's refusal and keeps the sheet open", async () => {
    serve({ checks: report(ok) });
    state.mutations["commerce/stock:goLive"] = vi.fn()
      .mockRejectedValueOnce(new ConvexError({ code: "STALE_STOCK_POLICY", message: "This branch policy changed. Reload and try again." }))
      .mockRejectedValueOnce(new ConvexError({ code: "go_live_blocked", blockers: [] }));
    await render(sheet());
    await click(button("Start selling · Managers only"));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("This branch policy changed. Reload and try again.");
    await click(button("Start selling · Managers only"));
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Something still blocks stock selling.");
  });

  it("shows the result once live, with the setup tips left", async () => {
    serve({ checks: report([...warnings, ...ok], {
      status: "live", at: 1, by: "owner@example.com", products: "managers",
      startModes: [{ branchId: "resort", sellMode: "warn" }, { branchId: "beach", sellMode: "off" }],
    }) });
    await render(sheet());
    expect(text()).toContain("Stock selling is live · Products: Managers only");
    expect(text()).toContain("Main resort: Warn");
    expect(text()).toContain("Beach shop: Off");
    expect(text()).toContain("14 items have no cost");
    expect(button("Start selling · Managers only")).toBeUndefined();
  });

  it("shows the failed checks inside the sheet with a retry", async () => {
    serve({ checks: undefined });
    state.failing.add("commerce/stock:goLiveChecks");
    await render(sheet());
    expect(document.querySelector("[role=alert]")?.textContent).toContain("Couldn't load the checks.");
    expect(button("Try again")).toBeTruthy();
  });

  it("is read-only for anyone but the owner", async () => {
    serve({ checks: report(ok) });
    await render(sheet(false), "manager");
    expect(text()).toContain("Only the owner can start stock selling.");
    expect(button("Start selling · Managers only")).toBeUndefined();
  });
});

describe("go-live entry in the Stock header", () => {
  it("shows Set up stock selling to the owner until go-live, and opens the sheet", async () => {
    serve({ checks: report(ok) });
    await render(createElement(StockGoLiveEntry));
    await click(button("Set up stock selling"));
    expect(document.querySelector("[data-testid=go-live-sheet]")).toBeTruthy();
  });

  it("keeps the button when the access read fails", async () => {
    serve();
    state.failing.add("commerce/stock:access");
    await render(createElement(StockGoLiveEntry));
    expect(button("Set up stock selling")).toBeTruthy();
  });

  it("shows only the setup tips after go-live, and nothing without warnings", async () => {
    serve({ checks: report([...warnings, ...ok], { status: "live" }), access: { stockGoLive: { at: 1, by: "owner@example.com" } } });
    await render(createElement(StockGoLiveEntry));
    expect(button("Set up stock selling")).toBeUndefined();
    expect(button("2 setup tips")).toBeTruthy();
    serve({ checks: report(ok, { status: "live" }), access: { stockGoLive: { at: 1, by: "owner@example.com" } } });
    await render(createElement(StockGoLiveEntry));
    expect(button("2 setup tips")).toBeUndefined();
  });

  it("shows nothing to other staff", async () => {
    serve({ checks: report(ok) });
    await render(createElement(StockGoLiveEntry), "manager");
    expect(host.textContent).toBe("");
  });
});
