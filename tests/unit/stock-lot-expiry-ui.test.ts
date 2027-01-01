// @vitest-environment happy-dom
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import { resortMidnight, resortTodayIso } from "convex/shared/time";
import type { StockExpiryWindow } from "convex/shared/commerce/stock";
import { act, createElement, useState, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { IntlProvider } from "use-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import commerce from "../../messages/commerce/en.json";
import { LotExpiryNotice } from "@/components/stock/ReceiveDeliverySections";
import { BranchExpiry, StockExpansionView } from "@/components/stock/StockExpansionView";
import { lotExpiryCheck } from "@/components/stock/stock-format";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

// Lot expiry list (tab counts, "Sells first") and the short-date warning on receive.
const mockConvex = vi.hoisted(() => ({
  query: vi.fn<(name: string, args: unknown) => unknown>(() => undefined),
  paginated: vi.fn<(name: string, args: unknown) => { results: unknown[]; status: string; loadMore: () => void }>(() => ({
    results: [], status: "Exhausted", loadMore: () => undefined,
  })),
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mockConvex.query(getFunctionName(ref), args)),
  usePaginatedQuery: (ref: FunctionReference<"query">, args: unknown) =>
    args === "skip" ? { results: [], status: "Exhausted", loadMore: vi.fn() } : mockConvex.paginated(getFunctionName(ref), args),
  useMutation: () => vi.fn(),
}));
const page = vi.hoisted(() => ({ search: "", replace: vi.fn(), push: vi.fn() }));
// The admin frame mounts the provider around every screen.
vi.mock("@/components/admin/ConfirmDialog", () => ({ useConfirm: () => vi.fn() }));
vi.mock("@/platform/navigation", () => ({
  usePathname: () => "/admin/stock/expansion",
  useSearchParams: () => new URLSearchParams(page.search),
  useRouter: () => ({ push: page.push, replace: page.replace }),
}));
vi.mock("@/components/admin/branch/branch-context", () => {
  const branch = { id: "branch_1", name: "Koh Samui" };
  return { useAdminBranch: () => ({ current: branch, branches: [branch] }) };
});

const DAY = 86_400_000;
/** The list on a page: the window lives with the page (its `expiry` param), here in state. */
function Expiry({ initial = "month", onSelect = vi.fn() }: { initial?: StockExpiryWindow; onSelect?: (id: Id<"productVariants">) => void }) {
  const [window, setWindow] = useState<StockExpiryWindow>(initial);
  return createElement(BranchExpiry, { branchId: "branch_1" as Id<"branches">, initiallyOpen: true, window, onWindowChange: setWindow, onSelect, onSaved: vi.fn() });
}
const intl = { locale: "en", messages: commerce, timeZone: "Asia/Bangkok", children: null } as const;
let root: Root;
let host: HTMLDivElement;
const render = (node: ReactNode) => act(async () => root.render(createElement(IntlProvider, intl, node)));
const text = () => document.body.textContent ?? "";

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  mockConvex.query.mockReset();
  mockConvex.paginated.mockReset();
  page.search = "";
  page.replace.mockReset();
});

describe("receiving lot expiry check", () => {
  const now = resortMidnight(resortTodayIso()) + 9 * 60 * 60 * 1000;
  const inDays = (days: number) => resortTodayIso(now + days * DAY);

  it("flags earlier days as expired, warns from today up to 30 days ahead and stays quiet after that", () => {
    expect(lotExpiryCheck(inDays(-1), now)).toEqual({ kind: "expired" });
    // Good through its printed day, to the last minute of it.
    expect(lotExpiryCheck(inDays(0), now)).toEqual({ kind: "short", days: 0 });
    expect(lotExpiryCheck(inDays(0), now + 14 * 3_600_000 + 59 * 60_000)).toEqual({ kind: "short", days: 0 });
    expect(lotExpiryCheck(inDays(0), now + 15 * 3_600_000)).toEqual({ kind: "expired" });
    expect(lotExpiryCheck(inDays(1), now)).toEqual({ kind: "short", days: 1 });
    expect(lotExpiryCheck(inDays(30), now)).toEqual({ kind: "short", days: 30 });
    expect(lotExpiryCheck(inDays(31), now)).toBeNull();
    expect(lotExpiryCheck("", now)).toBeNull();
  });

  it("shows the short-date warning and the already-expired message under the picker", async () => {
    await render(createElement(LotExpiryNotice, { date: inDays(12), now }));
    expect(text()).toBe("This lot expires in 12 days. Check the date on the box. If it's right, you can still receive it.");
    await render(createElement(LotExpiryNotice, { date: inDays(0), now }));
    expect(text()).toBe("This lot expires today. Check the date on the box. If it's right, you can still receive it.");
    await render(createElement(LotExpiryNotice, { date: inDays(-1), now }));
    expect(text()).toBe("This lot has already expired. Check the date on the box.");
    await render(createElement(LotExpiryNotice, { date: inDays(90), now }));
    expect(text()).toBe("");
    // The live region stays mounted, so a warning that appears later is announced.
    expect(document.querySelector('[role="status"]')).not.toBeNull();
  });
});

describe("lot expiry list", () => {
  it("shows bounded tab counts, the till's next lot and no value column", async () => {
    mockConvex.query.mockImplementation((name) => (name === "commerce/stockExpansion:branchExpiryCounts" ? { expired: 101, week: 2, month: 3 } : undefined));
    mockConvex.paginated.mockImplementation(() => ({
      status: "Exhausted", loadMore: vi.fn(), results: [
        { _id: "row_1", variantId: "variant_1", name: "Sunscreen SPF50", label: "50 ml", code: "L-0390", expiresAt: Date.now() + 15 * DAY, onHand: 9, expired: false, sellsFirst: true },
        { _id: "row_2", variantId: "variant_1", name: "Sunscreen SPF50", label: "50 ml", code: "L-0398", expiresAt: Date.now() + 20 * DAY, onHand: 5, expired: false, sellsFirst: false },
      ],
    }));
    const onSelect = vi.fn();
    await render(createElement(Expiry, { onSelect }));
    expect(text()).toContain("Lot expiry");
    expect(commerce.Commerce.stock.lots.expiry.empty).toBe("No lots with stock expire within this window.");
    const tabs = [...document.querySelectorAll('[role="tab"]')].map((tab) => tab.textContent);
    expect(tabs).toEqual(["Expired 100+", "Next 7 days 2", "Next 30 days 3"]);
    expect(mockConvex.paginated).toHaveBeenLastCalledWith("commerce/stockExpansion:branchExpiry", { branchId: "branch_1", window: "month" });
    const rows = [...document.querySelectorAll("li")];
    expect(rows[0]!.textContent).toContain("Sells first");
    expect(rows[1]!.textContent).not.toContain("Sells first");
    expect(text()).not.toContain("฿");

    await act(async () => (document.querySelector('[role="tab"]') as HTMLElement).click());
    expect(mockConvex.paginated).toHaveBeenLastCalledWith("commerce/stockExpansion:branchExpiry", { branchId: "branch_1", window: "expired" });
  });

  it("opens on the window the page's link names, and keeps the link in step as staff change tabs", async () => {
    mockConvex.query.mockImplementation((name) => (name === "commerce/stockExpansion:branchExpiryCounts" ? { expired: 1, week: 2, month: 3 }
      : name === "commerce/stock:access" ? { read: true, requester: false } : undefined));
    mockConvex.paginated.mockImplementation(() => ({ status: "Exhausted", loadMore: vi.fn(), results: [] }));
    page.search = "view=lots&expiry=week";
    await render(createElement(StockExpansionView));
    expect(mockConvex.paginated).toHaveBeenLastCalledWith("commerce/stockExpansion:branchExpiry", { branchId: "branch_1", window: "week" });
    const tab = (label: string) => [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((item) => item.textContent?.startsWith(label))!;
    expect(tab("Next 7 days").getAttribute("aria-selected")).toBe("true");

    await act(async () => tab("Expired").click());
    expect(page.replace).toHaveBeenLastCalledWith("/admin/stock/expansion?view=lots&expiry=expired", { scroll: false });
    // Next 30 days is the list's own default: the param goes.
    await act(async () => tab("Next 30 days").click());
    expect(page.replace).toHaveBeenLastCalledWith("/admin/stock/expansion?view=lots", { scroll: false });
  });

  it("offers Fix date on a real lot to those who may correct it", async () => {
    let canCorrect = true;
    mockConvex.query.mockImplementation((name) => (name === "commerce/stockExpansion:branchExpiryCounts" ? { expired: 0, week: 0, month: 2, canCorrect } : undefined));
    mockConvex.paginated.mockImplementation(() => ({
      status: "Exhausted", loadMore: vi.fn(), results: [
        { _id: "row_1", lotId: "lot_1", variantId: "variant_1", name: "Sunscreen SPF50", label: "50 ml", code: "L-0390", expiresAt: Date.now() + 15 * DAY, onHand: 9, expired: false, sellsFirst: true, unidentified: false },
        { _id: "row_2", lotId: "lot_2", variantId: "variant_1", name: "Sunscreen SPF50", label: "50 ml", code: "Pre-tracking stock (verify lot)", expiresAt: 1, onHand: 5, expired: true, sellsFirst: false, unidentified: true },
      ],
    }));
    await render(createElement(Expiry));
    const fix = [...document.querySelectorAll<HTMLButtonElement>('[aria-label^="Fix date"]')];
    expect(fix.map((item) => item.getAttribute("aria-label"))).toEqual(["Fix date · L-0390"]);
    await act(async () => fix[0]!.click());
    expect(document.querySelector('[data-testid="fix-expiry"]')).not.toBeNull();
    expect(mockConvex.query).toHaveBeenCalledWith("commerce/stockLots:previewLotCorrection", { branchId: "branch_1", lotId: "lot_1" });
    canCorrect = false;
    await act(async () => root.render(null));
    await render(createElement(Expiry));
    expect(document.querySelector('[aria-label^="Fix date"]')).toBeNull();
  });

  it("names the placeholder lot instead of its code and placeholder date", async () => {
    mockConvex.query.mockImplementation((name) => (name === "commerce/stockExpansion:branchExpiryCounts" ? { expired: 1, week: 0, month: 0 } : undefined));
    mockConvex.paginated.mockImplementation(() => ({
      status: "Exhausted", loadMore: vi.fn(), results: [
        { _id: "row_1", variantId: "variant_1", name: "Sunscreen SPF50", label: "50 ml", code: "Pre-tracking stock (verify lot)", expiresAt: 1, onHand: 2, expired: true, sellsFirst: false, unidentified: true },
      ],
    }));
    await render(createElement(Expiry));
    const row = document.querySelector("li")!.textContent!;
    expect(row).toContain(commerce.Commerce.stock.lots.unidentified);
    expect(row).toContain("2 on hand");
    expect(row).not.toContain("Pre-tracking stock");
    expect(row).not.toContain("1970");
    expect(row).not.toContain("Expired");
  });
});
