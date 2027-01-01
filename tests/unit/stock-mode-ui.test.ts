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
import { StockSectionShell } from "@/components/stock/StockSectionNav";
import { StockSettingsSheet, type StockModeAccess } from "@/components/stock/StockSettingsSheet";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

const branchId = "branch_1" as Id<"branches">;
const samui = { id: branchId, key: "samui", name: "Koh Samui", slug: "koh-samui", state: "active" };
const mock = vi.hoisted(() => ({
  access: undefined as unknown,
  accessThrows: false,
  accessArgs: [] as unknown[],
  audience: undefined as { emailConfigured: boolean; count: number } | undefined,
  /** What the morning message would say now: text, null for nothing to report, undefined while it loads. */
  today: undefined as string | null | undefined,
  todayAsked: 0,
  branch: null as unknown,
  connection: { hasEverConnected: true, isWebSocketConnected: true },
  mutations: new Map<string, ReturnType<typeof vi.fn>>(),
}));

vi.mock("convex/react", () => ({
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args !== "skip" && getFunctionName(ref) === getFunctionName(api.commerce.stockDigest.audience)) return mock.audience;
    if (args !== "skip" && getFunctionName(ref) === getFunctionName(api.commerce.stockDigest.preview)) {
      mock.todayAsked += 1;
      return mock.today;
    }
    if (args === "skip" || getFunctionName(ref) !== getFunctionName(api.commerce.stock.access)) return undefined;
    mock.accessArgs.push(args);
    if (mock.accessThrows) throw new Error("access failed");
    return mock.access;
  },
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useConvexConnectionState: () => mock.connection,
  useMutation: (ref: FunctionReference<"mutation">) => {
    const name = getFunctionName(ref);
    if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
    return mock.mutations.get(name)!;
  },
}));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: mock.branch, branches: [mock.branch] }),
}));
vi.mock("@/components/stock/open-hold-count", () => ({ OpenHoldBadge: () => null }));
vi.mock("@/platform/navigation", () => ({
  useSelectedLayoutSegment: () => "balances",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  crossesSecretBoundary: () => false,
}));

const mutationNamed = (ref: FunctionReference<"mutation">) => {
  const name = getFunctionName(ref);
  if (!mock.mutations.has(name)) mock.mutations.set(name, vi.fn());
  return mock.mutations.get(name)!;
};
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
/** The live access already carries the change, so the sheet needs no Reload; tap it if it's still there. */
const reloadIfOffered = () => act(async () => button("Reload")?.click());
function type(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const access = (over: Partial<StockModeAccess & { read: boolean }> = {}): StockModeAccess & { read: boolean } => ({
  read: true, sellMode: "warn", blockUnlocked: false, canChangeMode: true, policyRevision: 3, countRecountUnits: 4, morningDigest: true, ...over,
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.access = undefined;
  mock.accessThrows = false;
  mock.accessArgs = [];
  mock.audience = undefined;
  mock.branch = samui;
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

  it("is passive for other stock roles, and screen readers hear the sentence once", async () => {
    mock.access = access({ canChangeMode: false });
    await render(createElement(StockModeChip));
    expect(chip()!.querySelector("button")).toBeNull();
    const passive = chip()!.querySelector<HTMLElement>("[tabindex='0']")!;
    expect(passive.getAttribute("role")).toBe("img");
    expect(passive.getAttribute("aria-label")).toBe(
      "Stock mode: Warn. Sell when short and add it to Needs attention. Only the owner can change the stock mode.",
    );
    expect(chip()!.querySelector(".sr-only")).toBeNull();
    // The tooltip repeats the help for sighted users only; it doesn't describe the chip a second time.
    await act(async () => passive.focus());
    expect(passive.hasAttribute("aria-describedby")).toBe(false);
  });

  it("is hidden from staff with no stock role", async () => {
    mock.access = access({ read: false, canChangeMode: false });
    await render(createElement(StockModeChip));
    expect(chip()).toBeNull();
  });

  it("dims offline, says from when it is, and can't be opened", async () => {
    mock.access = access();
    mock.connection = { hasEverConnected: true, isWebSocketConnected: false };
    await render(createElement(StockModeChip));
    const owner = chip()!.querySelector("button")!;
    expect(chip()!.hasAttribute("data-offline")).toBe(true);
    expect(owner.disabled).toBe(true);
    // The line at the top of the page gives the time, once (ConnectionStrip).
    expect(owner.textContent).toBe("Stock mode: Warn");
    expect(owner.getAttribute("aria-label")).toMatch(/Connection lost\. Showing what was loaded at \d\d:\d\d\./);
    await click(owner);
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
  });

  it("starts again for another branch: the open sheet closes and the new branch is read", async () => {
    mock.access = access();
    await render(createElement(StockModeChip));
    await click(chip()!.querySelector("button")!);
    await click(modeItem("Off"));
    mock.branch = { ...samui, id: "branch_2", key: "phangan", name: "Koh Phangan", slug: "koh-phangan" };
    await render(createElement(StockModeChip));
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
    expect(mock.accessArgs.at(-1)).toEqual({ branchId: "branch_2" });
    await click(chip()!.querySelector("button")!);
    expect(document.body.textContent).toContain("Koh Phangan · Owner only");
    expect(modeItem("Warn").getAttribute("data-state")).toBe("on");
  });

  it("resets the choice and the reason when the sheet is closed and opened again", async () => {
    mock.access = access();
    await render(createElement(StockModeChip));
    await click(chip()!.querySelector("button")!);
    await click(modeItem("Off"));
    await click(button("Busy event, sell first")!);
    await click(button("Cancel")!);
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
    await click(chip()!.querySelector("button")!);
    expect(modeItem("Warn").getAttribute("data-state")).toBe("on");
    expect(document.body.textContent).not.toContain("Why loosen the mode?");
    await click(modeItem("Off"));
    expect(document.querySelector<HTMLInputElement>('[data-testid="stock-settings"] input')!.value).toBe("");
  });

  it("keeps Cancel working, and Save off, when the connection drops with the sheet open", async () => {
    mock.access = access();
    await render(createElement(StockModeChip));
    await click(chip()!.querySelector("button")!);
    await click(modeItem("Off"));
    await click(button("Busy event, sell first")!);
    mock.connection = { hasEverConnected: true, isWebSocketConnected: false };
    await render(createElement(StockModeChip));
    expect(document.body.textContent).toContain("Connection lost. You can save once you are back online.");
    expect(button("Save")!.disabled).toBe(true);
    await click(button("Save")!);
    expect(setStockMode()).not.toHaveBeenCalled();
    expect(button("Cancel")!.disabled).toBe(false);
    await click(button("Cancel")!);
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
  });

  it("lets Cancel close a save the lost connection left waiting", async () => {
    mock.access = access({ blockUnlocked: true });
    setStockMode().mockReturnValue(new Promise(() => {}));
    await render(createElement(StockModeChip));
    await click(chip()!.querySelector("button")!);
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(button("Cancel")!.disabled).toBe(true);
    mock.connection = { hasEverConnected: true, isWebSocketConnected: false };
    await render(createElement(StockModeChip));
    expect(button("Cancel")!.disabled).toBe(false);
    await click(button("Cancel")!);
    expect(document.querySelector('[data-testid="stock-settings"]')).toBeNull();
  });
});

describe("stock section", () => {
  it("keeps the Stock pages and the page itself when the mode chip fails", async () => {
    mock.accessThrows = true;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await render(createElement(StockSectionShell, null, "Branch stock balances"));
    error.mockRestore();
    expect(document.querySelector('nav[aria-label="Stock pages"]')).not.toBeNull();
    expect(document.body.textContent).toContain("Branch stock balances");
    expect(chip()).toBeNull();
  });
});

describe("stock settings sheet", () => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const sheet = (over: Partial<StockModeAccess> = {}) =>
    render(createElement(StockSettingsSheet, { branchId, branchName: "Koh Samui", access: { ...access(), ...over }, offline: false, onClose, onSaved }));

  beforeEach(() => {
    onSaved.mockReset();
    onClose.mockReset();
  });

  it("keeps Block disabled until a whole-branch count, and says why", async () => {
    await sheet();
    expect(modeItem("Block").disabled).toBe(true);
    expect(document.querySelector('[data-testid="stock-mode-locked"]')!.textContent).toBe("Count the whole Koh Samui to use Block.");
    await sheet({ blockUnlocked: true });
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

  it("asks for a reason to loosen Block to Warn", async () => {
    setStockMode().mockResolvedValue(8);
    await sheet({ sellMode: "block", blockUnlocked: true, policyRevision: 7 });
    await click(modeItem("Warn"));
    expect(document.body.textContent).toContain("Why loosen the mode?");
    expect(document.body.textContent).not.toContain("Short sales will no longer be flagged");
    await click(button("Save")!);
    expect(document.body.textContent).toContain("Choose a reason first.");
    expect(setStockMode()).not.toHaveBeenCalled();
    await click(button("Count is out of date")!);
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenCalledWith({ branchId, sellMode: "warn", expectedRevision: 7, reason: "Count is out of date" });
  });

  it("caps the reason at the server's length", async () => {
    await sheet();
    await click(modeItem("Off"));
    expect(document.querySelector<HTMLInputElement>('[data-testid="stock-settings"] input')!.maxLength).toBe(200);
  });

  it("says when Off loses the warnings and that balances can go below zero", async () => {
    await sheet();
    await click(modeItem("Off"));
    expect(document.body.textContent).toContain(
      "Short sales will no longer be flagged at Koh Samui. Balances can go below zero without anyone being told.",
    );
  });

  it("drops the choice when another owner changes the mode, and saves nothing until the owner picks again", async () => {
    setStockMode()
      .mockRejectedValueOnce(new ConvexError({ code: "STALE_STOCK_POLICY", message: "This branch policy changed. Reload and try again." }))
      .mockResolvedValueOnce(6);
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("This branch policy changed. Reload and try again.");
    // Another owner switched the branch to Off meanwhile: the live access now carries revision 5.
    await sheet({ blockUnlocked: true, sellMode: "off", policyRevision: 5 });
    await reloadIfOffered();
    expect(document.body.textContent).toContain("Changed to Off elsewhere. Choose again.");
    expect(modeItem("Off").getAttribute("data-state")).toBe("on");
    expect(button("Save")!.disabled).toBe(true);
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenCalledTimes(1);
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenLastCalledWith({ branchId, sellMode: "block", expectedRevision: 5 });
  });

  it("clears a typed reason when the mode changes elsewhere", async () => {
    await sheet({ sellMode: "block", blockUnlocked: true });
    await click(modeItem("Off"));
    await click(button("Busy event, sell first")!);
    await sheet({ sellMode: "warn", blockUnlocked: true, policyRevision: 4 });
    expect(document.body.textContent).toContain("Changed to Warn elsewhere. Choose again.");
    expect(modeItem("Warn").getAttribute("data-state")).toBe("on");
    await click(modeItem("Off"));
    expect(document.querySelector<HTMLInputElement>('[data-testid="stock-settings"] input')!.value).toBe("");
    expect(document.body.textContent).not.toContain("Choose a reason first.");
  });

  it("keeps the choice when only the revision moved, and saves with the new one", async () => {
    setStockMode()
      .mockRejectedValueOnce(new ConvexError({ code: "STALE_STOCK_POLICY", message: "This branch policy changed. Reload and try again." }))
      .mockResolvedValueOnce(6);
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    // A purchasing policy save moved the shared revision; the mode is still Warn.
    await sheet({ blockUnlocked: true, policyRevision: 5 });
    await reloadIfOffered();
    expect(document.body.textContent).not.toContain("elsewhere");
    expect(modeItem("Block").getAttribute("data-state")).toBe("on");
    await click(button("Save")!);
    expect(setStockMode()).toHaveBeenLastCalledWith({ branchId, sellMode: "block", expectedRevision: 5 });
  });

  it("offers Reload for a stale save and keeps the server's words", async () => {
    setStockMode().mockRejectedValueOnce(new ConvexError({ code: "STALE_STOCK_POLICY", message: "This branch policy changed. Reload and try again." }));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(document.querySelector('[role="alert"]')!.textContent).toContain("This branch policy changed. Reload and try again.");
    await click(button("Reload")!);
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("says the mode saved and the recount rule didn't when only the rule save fails", async () => {
    setStockMode().mockResolvedValue(4);
    const setCountRule = mutationNamed(api.commerce.stockCount.setCountRule).mockRejectedValue(new Error("offline"));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await act(async () => type(document.querySelector<HTMLInputElement>("#count-rule")!, "6"));
    await click(button("Save")!);
    expect(setCountRule).toHaveBeenCalledWith({ branchId, units: 6, expectedRevision: 4 });
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Koh Samui: Block is saved. The recount rule wasn't saved, so it's still 4+ units. Try again.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names both changes when the mode and the recount rule both save", async () => {
    setStockMode().mockResolvedValue(4);
    mutationNamed(api.commerce.stockCount.setCountRule).mockResolvedValue(5);
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await act(async () => type(document.querySelector<HTMLInputElement>("#count-rule")!, "1"));
    await click(button("Save")!);
    expect(onSaved).toHaveBeenCalledWith("Koh Samui: Block · applies to new payments now. Recount rule is now 1+ unit.");
  });

  it("shows the existing refusal copy for a server refusal", async () => {
    setStockMode().mockRejectedValue(new ConvexError({ code: "stock_mode_locked", message: "Count the whole Koh Samui before using Block.", branchName: "Koh Samui" }));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(button("Save")!);
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Count the whole Koh Samui before using Block.");
    expect(button("Reload")).toBeUndefined();
  });
});

describe("morning stock digest switch", () => {
  const onSaved = vi.fn();
  const onClose = vi.fn();
  const sheet = (over: Partial<StockModeAccess> = {}) =>
    render(createElement(StockSettingsSheet, { branchId, branchName: "Koh Samui", access: { ...access(), ...over }, offline: false, onClose, onSaved }));
  const digestSwitch = () => document.querySelector<HTMLInputElement>("#stock-digest")!;
  const setMorningDigest = () => mutationNamed(api.commerce.stockDigest.setMorningDigest);

  beforeEach(() => {
    onSaved.mockReset();
    onClose.mockReset();
  });

  it("shows the branch's switch, on by default, with what it sends and when", async () => {
    await sheet();
    expect(digestSwitch().getAttribute("role")).toBe("switch");
    expect(digestSwitch().checked).toBe(true);
    const label = document.querySelector("#stock-digest-label")!;
    expect(label.textContent).toBe("Morning stock digest");
    expect(label.closest("h3")).not.toBeNull();
    expect(label.closest("section")!.getAttribute("aria-labelledby")).toBe("stock-digest-label");
    expect(document.querySelector("#stock-digest-help")!.textContent).toBe(
      "Every day at 08:00, stock leads and buyers at Koh Samui get an email, and the staff LINE a message, about low stock and expiring lots. Nothing is sent on days with nothing to report.",
    );
    expect(digestSwitch().getAttribute("aria-describedby")).toBe("stock-digest-help");
    expect(button("Save")!.disabled).toBe(true);
  });

  it("says how many people get the email, or that nobody can", async () => {
    mock.audience = { emailConfigured: true, count: 3 };
    await sheet();
    expect(document.querySelector("#stock-digest-audience")!.textContent).toBe("Goes to 3 people");
    expect(digestSwitch().getAttribute("aria-describedby")).toBe("stock-digest-help stock-digest-audience");
    mock.audience = { emailConfigured: true, count: 1 };
    await sheet();
    expect(document.querySelector("#stock-digest-audience")!.textContent).toBe("Goes to 1 person");
    mock.audience = { emailConfigured: true, count: 0 };
    await sheet();
    expect(document.querySelector("#stock-digest-audience")!.textContent).toBe("No stock lead or buyer at Koh Samui has an email yet");
    // A site without email set up says so, rather than counting people who would get nothing.
    mock.audience = { emailConfigured: false, count: 0 };
    await sheet();
    expect(document.querySelector("#stock-digest-audience")!.textContent).toBe("Email isn't set up on this site, so nobody gets this report by email.");
  });

  it("draws today's message in the server's words, asked for only once it is opened", async () => {
    mock.today = "Morning stock report · Koh Samui\nLow: reorder soon (1)";
    mock.todayAsked = 0;
    await sheet();
    expect(mock.todayAsked).toBe(0);
    const fold = [...document.querySelectorAll("details")].find((item) => item.querySelector("summary")!.textContent === "See today's message")!;
    const open = (next: boolean) => act(async () => { fold.open = next; fold.dispatchEvent(new Event("toggle")); });
    await open(true);
    expect(document.querySelector('[data-testid="digest-today"]')!.textContent).toBe(mock.today);
    await open(false);
    expect(document.querySelector('[data-testid="digest-today"]')).toBeNull();
    mock.today = null;
    await open(true);
    expect(fold.textContent).toContain("Nothing to send today.");
  });

  it("shows the switch off for a branch that turned it off", async () => {
    await sheet({ morningDigest: false });
    expect(digestSwitch().checked).toBe(false);
  });

  it("turns it off with the revision it read, and says so", async () => {
    setMorningDigest().mockResolvedValue(4);
    await sheet();
    await click(digestSwitch());
    expect(digestSwitch().checked).toBe(false);
    await click(button("Save")!);
    expect(setMorningDigest()).toHaveBeenCalledWith({ branchId, enabled: false, expectedRevision: 3 });
    expect(setStockMode()).not.toHaveBeenCalled();
    expect(onSaved).toHaveBeenCalledWith("Koh Samui: morning stock digest is off");
    expect(onClose).toHaveBeenCalled();
  });

  it("saves after the mode, on the revision the mode save returned", async () => {
    setStockMode().mockResolvedValue(4);
    setMorningDigest().mockResolvedValue(5);
    await sheet({ blockUnlocked: true, morningDigest: false });
    await click(modeItem("Block"));
    await click(digestSwitch());
    await click(button("Save")!);
    expect(setMorningDigest()).toHaveBeenCalledWith({ branchId, enabled: true, expectedRevision: 4 });
    expect(onSaved).toHaveBeenCalledWith("Koh Samui: stock settings saved");
  });

  it("says the other changes stuck when only the digest save fails", async () => {
    setStockMode().mockResolvedValue(4);
    setMorningDigest().mockRejectedValue(new Error("offline"));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await click(digestSwitch());
    await click(button("Save")!);
    expect(document.querySelector('[role="alert"]')!.textContent).toBe("Koh Samui: your other changes are saved, but the morning stock digest isn't. Try again.");
    expect(onSaved).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("names the recount rule and the digest when both fail after the mode saved", async () => {
    setStockMode().mockResolvedValue(4);
    mutationNamed(api.commerce.stockCount.setCountRule).mockRejectedValue(new Error("offline"));
    await sheet({ blockUnlocked: true });
    await click(modeItem("Block"));
    await act(async () => type(document.querySelector<HTMLInputElement>("#count-rule")!, "6"));
    await click(digestSwitch());
    await click(button("Save")!);
    expect(setMorningDigest()).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')!.textContent).toBe(
      "Koh Samui: Block is saved. The recount rule and the morning stock digest weren't saved. Try again.",
    );
    expect(onSaved).not.toHaveBeenCalled();
  });

  it("follows a change made elsewhere when the owner hasn't touched the switch", async () => {
    await sheet();
    await sheet({ morningDigest: false, policyRevision: 4 });
    expect(digestSwitch().checked).toBe(false);
    expect(button("Save")!.disabled).toBe(true);
  });

  it("reads the change in history as On and Off", () => {
    expect(historyChanges({ before: { morningDigest: true }, after: { morningDigest: false } })).toEqual([
      { field: "morningDigest", label: "Morning stock digest", before: "On", after: "Off" },
    ]);
  });
});

describe("stock mode history", () => {
  it("reads a mode change in words", () => {
    expect(historyChanges({ before: { sellMode: "warn" }, after: { sellMode: "off" } })).toEqual([
      { field: "sellMode", label: "Stock mode", before: "Warn", after: "Off" },
    ]);
  });

  it("names the recount rule", () => {
    expect(historyChanges({ before: { countRecountUnits: 4 }, after: { countRecountUnits: 6 } })).toEqual([
      { field: "countRecountUnits", label: "Recount rule", before: "4", after: "6" },
    ]);
  });
});
