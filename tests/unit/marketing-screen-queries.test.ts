// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { getFunctionName, type FunctionReference } from "convex/server";
import type { Id } from "convex/_generated/dataModel";
import type { ListResults } from "convex/shared/marketingResults";
import { marketingCapabilities } from "convex/shared/marketingAccess";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfirmProvider } from "@/components/admin/ConfirmDialog";
import { clearListResultsCache } from "@/components/admin/marketing/list-results-cache";
import { MarketingAccessProvider } from "@/components/admin/marketing/MarketingAccess";
import { MarketingCouponsScreen, MarketingLinksScreen } from "@/components/admin/marketing/MarketingScreens";
import type { CouponRow } from "@/components/admin/marketing/types";

const mocks = vi.hoisted(() => ({
  useQuery: vi.fn(),
  mutation: vi.fn(),
  client: { query: vi.fn() },
  couponsProps: null as { net?: unknown } | null,
}));
vi.mock("convex/react", async (importOriginal) => ({
  ...await importOriginal<typeof import("convex/react")>(),
  useQuery: mocks.useQuery,
  useConvex: () => mocks.client,
  useMutation: () => mocks.mutation,
}));
vi.mock("@/platform/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/components/admin/marketing/LinksView", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/admin/marketing/LinksView")>(),
  LinksView: () => createElement("p", null, "Links"),
}));
vi.mock("@/components/admin/marketing/CouponsView", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/components/admin/marketing/CouponsView")>(),
  CouponsView: (props: { net?: unknown }) => {
    mocks.couponsProps = props;
    return createElement("p", null, "Coupons");
  },
}));

const coupon = {
  _id: "k1" as Id<"coupons">,
  _creationTime: 0,
  code: "SAVE10",
  status: "active",
  currentVersion: 1,
  used: 0,
  discountGranted: 0,
  createdAt: 0,
  updatedAt: 0,
  updatedByEmail: "owner@example.com",
  rules: {
    _id: "v1" as Id<"couponVersions">,
    _creationTime: 0,
    couponId: "k1" as Id<"coupons">,
    version: 1,
    benefit: { kind: "percent", percent: 1000 },
    scope: "accommodation",
    createdAt: 0,
    createdByEmail: "owner@example.com",
  },
} as CouponRow;

let root: Root;
let host: HTMLDivElement;

function wrap(node: ReactNode) {
  return createElement(
    MarketingAccessProvider,
    { value: { email: "owner@example.com", role: "admin", capabilities: marketingCapabilities("admin"), pendingInvitation: null } },
    createElement(ConfirmProvider, null, node),
  );
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  clearListResultsCache();
  mocks.useQuery.mockReset();
  mocks.client.query.mockReset();
  mocks.couponsProps = null;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const listLinksArgs = () =>
  mocks.useQuery.mock.calls
    .filter((call) => getFunctionName(call[0] as FunctionReference<"query">) === "marketing/queries:listLinks")
    .map((call) => call[1]);

describe("Marketing screen listLinks arguments and coupon net adapter", () => {
  it("subscribes Links to all links ({}) and Coupons to coupon links ({ withCoupon: true })", async () => {
    mocks.useQuery.mockReturnValue([]);
    await act(async () => root.render(wrap(createElement(MarketingLinksScreen))));
    expect(listLinksArgs()).toEqual([{}]);

    mocks.useQuery.mockClear();
    await act(async () => root.render(wrap(createElement(MarketingCouponsScreen))));
    expect(listLinksArgs()).toEqual([{ withCoupon: true }]);
  });

  it("skips listResults when Coupons is empty and returns ready with no rows", async () => {
    mocks.useQuery.mockImplementation((ref: FunctionReference<"query">) =>
      getFunctionName(ref) === "marketing/queries:listCoupons" ? [] : undefined);
    await act(async () => root.render(wrap(createElement(MarketingCouponsScreen))));
    expect(mocks.client.query).not.toHaveBeenCalled();
    expect(mocks.couponsProps?.net).toMatchObject({ status: "ready", truncated: false, rows: [] });
  });

  it("maps loading, ready (bookings -> paidStays) and error states for coupon net", async () => {
    let finish!: (value: ListResults) => void;
    mocks.client.query.mockImplementationOnce(() => new Promise<ListResults>((resolve) => { finish = resolve; }));
    mocks.useQuery.mockImplementation((ref: FunctionReference<"query">) =>
      getFunctionName(ref) === "marketing/queries:listCoupons" ? [coupon] : []);
    await act(async () => root.render(wrap(createElement(MarketingCouponsScreen))));
    expect(mocks.couponsProps?.net).toEqual({ status: "loading" });

    await act(async () => finish({
      from: "2026-11-21",
      to: "2026-12-20",
      truncated: true,
      ready: true,
      behind: 0,
      campaigns: [],
      links: [],
      coupons: [{ id: coupon._id, bookings: 3, net: 450000 }],
    }));
    expect(mocks.couponsProps?.net).toEqual({
      status: "ready",
      from: "2026-11-21",
      to: "2026-12-20",
      truncated: true,
      ready: true,
      behind: 0,
      rows: [{ couponId: coupon._id, paidStays: 3, net: 450000 }],
    });

    await act(async () => root.unmount());
    root = createRoot(host);
    clearListResultsCache();
    mocks.client.query.mockRejectedValueOnce(new Error("offline"));
    await act(async () => root.render(wrap(createElement(MarketingCouponsScreen))));
    expect(mocks.couponsProps?.net).toEqual({ status: "error" });
  });
});
