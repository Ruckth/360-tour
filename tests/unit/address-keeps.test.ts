// @vitest-environment happy-dom
// What an address keeps, and what it must not: a day left open overnight, typed work behind a link, a right that is gone.
import { IntlProvider } from "use-intl";
import commerce from "../../messages/commerce/en.json";
import { getFunctionName, type FunctionReference } from "convex/server";
import { api } from "convex/_generated/api";
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { StockProductsView } from "@/components/stock/StockProductsView";
import { useShownDate } from "@/components/admin/use-shown-date";
import { keep, readKept } from "@/lib/react/kept-for-tab";
import { releaseSession } from "@/lib/react/held-session";
import { preloadStockSheets } from "../support/preload-stock-sheets";

preloadStockSheets();

const mock = vi.hoisted(() => ({
  path: "/admin/stock/products",
  queries: new Map<string, unknown>(),
  params: new URLSearchParams(),
}));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: async () => undefined }),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => (args === "skip" ? undefined : mock.queries.get(getFunctionName(ref))),
  useQueries: (requests: Record<string, { query: FunctionReference<"query"> }>) =>
    Object.fromEntries(Object.entries(requests).map(([key, request]) => [key, mock.queries.get(getFunctionName(request.query))])),
  usePaginatedQuery: () => ({ results: [], status: "Exhausted", loadMore: vi.fn() }),
  useMutation: () => vi.fn(),
}));
vi.mock("@clerk/tanstack-react-start", () => ({ useAuth: () => ({}) }));
vi.mock("@/components/admin/staff-access", () => ({ useStaffAccess: () => ({ email: "desk@example.com", capabilities: {} }) }));
vi.mock("@/components/admin/branch/branch-context", () => ({
  useAdminBranch: () => ({ current: { id: "branch_1", key: "beach", name: "Beach shop", slug: "beach", state: "active" }, branches: [] }),
}));
vi.mock("@/platform/navigation", () => {
  const go = (href: string) => { mock.params = new URL(href, "http://x").searchParams; };
  return {
    useRouter: () => ({ push: go, replace: go, latestLocation: () => ({ pathname: mock.path, search: mock.params.toString() }) }),
    useSearchParams: () => mock.params, usePageSearchParams: () => mock.params, usePathname: () => mock.path, usePagePathname: () => mock.path,
  };
});

let root: Root;
const render = (node: ReactNode) => act(async () => root.render(
  createElement(IntlProvider, { locale: "en", messages: commerce, timeZone: "Asia/Bangkok" } as unknown as ComponentProps<typeof IntlProvider>, createElement(ConfirmProvider, null, node)),
));
const type = (input: HTMLInputElement, value: string) => act(async () => {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
});

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mock.queries.clear();
  mock.params = new URLSearchParams();
  sessionStorage.clear();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const Day = ({ tick }: { tick: number }) => createElement("output", { "data-tick": tick }, useShownDate("spa").day);
const shownDay = () => document.querySelector("output")?.textContent;

it("DATES: a calendar left on today overnight opens on the new today after a refresh", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-04T22:00:00+07:00"));
  await render(createElement(Day, { tick: 1 }));
  expect(shownDay()).toBe("2027-01-04");
  // Midnight passes; the page redraws (the calendar's minute clock).
  vi.setSystemTime(new Date("2027-01-05T00:01:00+07:00"));
  await render(createElement(Day, { tick: 2 }));
  // Morning: refresh.
  await act(async () => root.unmount());
  vi.setSystemTime(new Date("2027-01-05T07:00:00+07:00"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await render(createElement(Day, { tick: 3 }));
  expect(shownDay()).toBe("2027-01-05");
});

it("DATES: a day named by the address is kept when midnight passes", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-04T22:00:00+07:00"));
  mock.params = new URLSearchParams("date=2027-01-09");
  await render(createElement(Day, { tick: 1 }));
  vi.setSystemTime(new Date("2027-01-05T00:01:00+07:00"));
  await render(createElement(Day, { tick: 2 }));
  expect(shownDay()).toBe("2027-01-09");
});

const detail = (status: string) => ({
  product: { _id: "tote", name: "Tote bag", vatProfile: "standard", revision: status === "active" ? 1 : 2, status },
  variants: [{ _id: "v1", label: "One", price: 100, status }],
  hasMoreVariants: false,
});

it("RIGHTS: typed work in a product opened by its link survives a colleague archiving it", async () => {
  mock.params = new URLSearchParams("product=tote");
  mock.queries.set(getFunctionName(api.commerce.stock.access), { read: true, canManageProducts: true });
  mock.queries.set(getFunctionName(api.commerce.stock.listCategories), []);
  mock.queries.set(getFunctionName(api.commerce.stock.getProduct), detail("active"));
  await render(createElement(StockProductsView));
  await act(async () => { await vi.dynamicImportSettled(); });
  const name = document.querySelector<HTMLInputElement>("#prod-name")!;
  await type(name, "Tote bag, large");
  mock.queries.set(getFunctionName(api.commerce.stock.getProduct), detail("archived"));
  await render(createElement(StockProductsView));
  expect(document.querySelector<HTMLInputElement>("#prod-name")?.value).toBe("Tote bag, large");
});

it("RIGHTS: a product link this person may not edit, or an id that is no product, opens nothing and says so", async () => {
  mock.params = new URLSearchParams("product=tote");
  mock.queries.set(getFunctionName(api.commerce.stock.access), { read: true, canManageProducts: false });
  mock.queries.set(getFunctionName(api.commerce.stock.getProduct), detail("active"));
  await render(createElement(StockProductsView));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.body.textContent).toContain("That product can’t be opened.");
  mock.queries.set(getFunctionName(api.commerce.stock.getProduct), new Error("ArgumentValidationError"));
  await render(createElement(StockProductsView));
  expect(document.querySelector('[role="dialog"]')).toBeNull();
});

it("PERSONAL DATA: Sign out drops what was kept, and another person never reads it", () => {
  keep("search:spa", "desk@example.com", "Mali 0812345678");
  expect(readKept("search:spa", "other@example.com")).toBeNull();
  releaseSession();
  expect(sessionStorage.length).toBe(0);
});
