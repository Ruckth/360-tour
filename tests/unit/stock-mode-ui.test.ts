// @vitest-environment happy-dom
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { ConvexError } from "convex/values";
import { api } from "convex/_generated/api";
import type { Id } from "convex/_generated/dataModel";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { historyChanges } from "@/components/admin/RecordHistoryPanel";
import { StockModeChip } from "@/components/stock/StockModeChip";
import { StockSettingsSheet, type StockModeAccess } from "@/components/stock/StockSettingsSheet";

const branchId = "branch_1" as Id<"branches">;
const mock = vi.hoisted(() => ({
  access: undefined as unknown,
  connection: { hasEverConnected: true, isWebSocketConnected: true },
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args !== "skip" && getFunctionName(ref) === getFunctionName(api.commerce.stock.access) ? mock.access : undefined,
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useConvexConnectionState: () => mock.connection,
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
    return mock.mutations.get(name)!;
  },
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: branchId, key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" } }),
}));

const setStockMode = () => {
  const name = getFunctionName(api.commerce.stock.setStockMode);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
  return mock.mutations.get(name)!;
};

let root: Root;
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } satisfies ComponentProps<typeof IntlProvider>;
const wrap = (node: ReactNode) => createElement(IntlProvider, intl, node);
const render = (node: ReactNode) => act(async () => root.render(wrap(node)));
const chip = () => document.querySelector<HTMLElement>('[data-testid="stock-mode-chip"]');
const button = (name: string) => [...document.querySelectorAll("button")].find((item) => item.textContent?.trim().startsWith(name));
const modeItem = (mode: string) => [...document.querySelectorAll<HTMLButtonElement>('[data-testid="stock-settings"] button')].find((item) => item.textContent?.startsWith(mode))!;
const click = (element: HTMLElement) => act(async () => element.click());
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const access = (over: Partial<StockModeAccess & { read: boolean }> = {}): StockModeAccess & { read: boolean } => ({
  read: true, sellMode: "warn", blockUnlocked: false, canChangeMode: true, policyRevision: 3, ...over,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.access = undefined;
  mock.connection = { hasEverConnected: true, isWebSocketConnected: true };
  mock.mutations.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("stock mode chip", () => {
  it.each([
    ["off", "Stock mode: Off. Sell normally. Movements are still recorded.", "bg-slate-100"],
    ["warn", "Stock mode: Warn. Sell when short and add it to Needs attention.", "bg-amber-50"],
    ["block", "Stock mode: Block. Can't sell more than is sellable.", "bg-red-50"],
  ])("names the %s mode in a full sentence, in its StatusBadge tone", async (sellMode, sentence, tone) => {
    mock.access = access({ sellMode: sellMode as StockModeAccess["sellMode"] });
    await render(createElement(StockModeChip));
    const owner = chip()!.querySelector("button")!;
    expect(owner.getAttribute("aria-label")).toBe(sentence);
    expect(owner.getAttribute("aria-haspopup")).toBe("dialog");
    expect(owner.querySelector("span")!.className).toContain(tone);
  });

  it("opens Stock settings from the owner's chip", async () => {
    mock.access = access();
    await render(createElement(StockModeChip));
    await click(chip()!.querySelector("button")!);
    expect(document.querySelector('[data-testid="stock-settings"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Koh Samui · Owner only");
  });

  it("is passive for other stock roles, with the sentence for screen readers", async () => {
    mock.access = access({ canChangeMode: false });
    await render(createElement(StockModeChip));
    expect(chip()!.querySelector("button")).toBeNull();
    expect(chip()!.querySelector(".sr-only")!.textContent).toBe(
      "Stock mode: Warn. Sell when short and add it to Needs attention. Only the owner can change the stock mode.",
    );
    expect(chip()!.querySelector("[tabindex='0']")).not.toBeNull();
  });

  it("is hidden from staff with no stock role", async () => {
    mock.access = access({ read: false, canChangeMode: false });
    await render(createElement(StockModeChip));
    expect(chip()).toBeNull();
  });

  it("dims offline, shows when it was read, and can't be opened", async () => {
    mock.access = access();
    mock.connection = { hasEverConnected: true, isWebSocketConnected: false };
    await render(createElement(StockModeChip));
    const owner = chip()!.querySelector("button")!;
    expect(chip()!.hasAttribute("data-offline")).toBe(true);
    expect(owner.disabled).toBe(true);
    expect(owner.textContent).toMatch(/Stock mode: Warn · as of \d\d:\d\d/);
    expect(owner.getAttribute("aria-label")).toMatch(/Connection lost\. Showing what was loaded at \d\d:\d\d\./);
    await click(owner);
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
  });
});

describe("stock settings sheet", () => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const sheet = (over: Partial<StockModeAccess> = {}) =>
    render(createElement(StockSettingsSheet, { branchId, branchName: "Koh Samui", access: { ...access(), ...over }, onClose, onSaved }));

  beforeEach(() => {
    onSaved.mockReset();
    onClose.mockReset();
  });

  it("keeps Block disabled until a whole-branch count, and says why", async () => {
    await sheet();
    expect(modeItem("Block").disabled).toBe(true);
    expect(document.querySelector('[data-testid="stock-mode-locked"]')!.textContent).toBe("Count the whole Koh Samui to use Block.");
    await render(createElement(StockSettingsSheet, { branchId, branchName: "Koh Samui", access: { ...access(), blockUnlocked: true }, onClose, onSaved }));
    expect(modeItem("Block").disabled).toBe(false);
    expect(document.querySelector('[data-testid="stock-mode-locked"]')).toBeNull();
  });

  it("tightens without a reason and saves with the revision it read", async () => {
    setStockMode().mockResolvedValue(4);
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    expect(document.body.textContent).not.toContain("Why loosen the mode?");
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenCalledWith({ branchId, sellMode: "block", expectedRevision: 3 });
    expect(onSaved).toHaveBeenCalledWith("Koh Samui: Block · applies to new payments now");
    expect(onClose).toHaveBeenCalled();
  });

  it("asks for a reason only when loosening, and sends it", async () => {
    setStockMode().mockResolvedValue(4);
    await sheet();
    await click(modeItem("Off"));
    expect(document.body.textContent).toContain("Why loosen the mode?");
    expect(document.body.textContent).toContain("Short sales will no longer be flagged at Koh Samui.");
    await click(button("Save")!);
    expect(document.body.textContent).toContain("Choose a reason first.");
    expect(setStockMode()).not.toHaveBeenCalled();
    await click(button("Busy event, sell first")!);
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenCalledWith({ branchId, sellMode: "off", expectedRevision: 3, reason: "Busy event, sell first" });
  });

  it("takes a typed reason as Other", async () => {
    setStockMode().mockResolvedValue(4);
    await sheet();
    await click(modeItem("Off"));
    await act(async () => type(document.querySelector<HTMLInputElement>('[data-testid="stock-settings"] input')!, "  Till is being moved  "));
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenCalledWith({ branchId, sellMode: "off", expectedRevision: 3, reason: "Till is being moved" });
  });

  it("shows the server's stale copy and saves again with the reloaded revision", async () => {
    setStockMode()
      .mockRejectedValueOnce(new ConvexError({ code: "STALE_STOCK_POLICY", message: "This branch policy changed. Reload and try again." }))
      .mockResolvedValueOnce(6);
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    const alert = document.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain("This branch policy changed. Reload and try again.");
    expect(onSaved).not.toHaveBeenCalled();
    // Another owner saved meanwhile: the live access now carries revision 5.
    await render(createElement(StockSettingsSheet, { branchId, branchName: "Koh Samui", access: { ...access(), blockUnlocked: true, policyRevision: 5 }, onClose, onSaved }));
    await click(button("Reload")!);
    expect(document.querySelector('[role="alert"]')).toBeNull();
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenLastCalledWith({ branchId, sellMode: "block", expectedRevision: 5 });
  });

  it("shows the existing refusal copy for a server refusal", async () => {
    setStockMode().mockRejectedValue(new ConvexError({ code: "stock_mode_locked", message: "Count the whole Koh Samui before using Block." }));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Count the whole branch before using Block.");
    expect(button("Reload")).toBeUndefined();
  });
});

describe("stock mode history", () => {
  it("reads a mode change in words", () => {
    expect(historyChanges({ before: { sellMode: "warn" }, after: { sellMode: "off" } })).toEqual([
      { field: "sellMode", label: "Stock mode", before: "Warn", after: "Off" },
    ]);
  });
});
