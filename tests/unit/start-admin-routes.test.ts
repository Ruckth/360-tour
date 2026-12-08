import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {} from "@/start-app/routeTree.gen";
import {
  isStartClerkConfigured,
  loadCommerceMessages,
  loadStartAdminCommerceData,
  loadStartAdminLayoutData,
  resolveStartCheckoutPreviewAccess,
} from "@/start-app/admin/admin-layout.server";
import {
  buildAdminHead,
  isServerFnRpcRequest,
  resolveAdminRedirect,
  resolveMarketingAccessRedirect,
  validateAdminLayoutInput,
  validateAdminSettingsSearch,
} from "@/start-app/admin/admin-route";

const root = process.cwd();

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

describe("Start admin routes and bundle boundaries", () => {
  it("contains zero Next.js framework imports across all Start admin routes and helpers", () => {
    const startAdminFiles = [
      ...listFiles(resolve(root, "src/start-app/admin")),
      ...listFiles(resolve(root, "src/start-app/routes")).filter((file) =>
        relative(resolve(root, "src/start-app/routes"), file).startsWith("admin"),
      ),
    ];

    expect(startAdminFiles.length).toBeGreaterThanOrEqual(28);
    const forbidden = /from\s+["'](?:next(?:\/|$)|next-intl(?:\/|$)|@(?:clerk|sentry)\/nextjs(?:\/|$))/;
    for (const file of startAdminFiles) {
      const source = readFileSync(file, "utf8");
      expect(source, `Forbidden Next import in ${relative(root, file)}`).not.toMatch(forbidden);
    }
  });

  it("keeps server-only commerce dictionaries and heavy screens out of admin.tsx static imports", () => {
    const layoutSource = readFileSync(resolve(root, "src/start-app/routes/admin.tsx"), "utf8");
    const staticImports = layoutSource
      .split("\n")
      .filter((line) => /^\s*import\s+/.test(line) && !/^\s*import\s+type\s+/.test(line))
      .join("\n");

    expect(staticImports).not.toContain("admin-layout.server");
    expect(staticImports).not.toContain("messages/commerce");
    for (const heavyScreen of [
      "ChatsView",
      "CheckoutView",
      "CheckoutPreview",
      "AdminBookingsView",
      "AdminStaffBookingsView",
      "AdminPropertyEditor",
      "AdminPropertiesView",
      "AdminSettingsView",
      "DashboardScreen",
      "AffiliatesScreen",
      "MarketingScreens",
      "ReceiptView",
    ]) {
      expect(staticImports).not.toContain(heavyScreen);
    }
    expect(layoutSource).toContain('import("../admin/admin-layout.server")');
  });

  it("keeps CheckoutPreview and fixture data out of the live /admin/checkout route entry", () => {
    const checkoutRouteSource = readFileSync(
      resolve(root, "src/start-app/routes/admin.checkout.index.tsx"),
      "utf8",
    );
    expect(checkoutRouteSource).not.toContain("CheckoutPreview");
    expect(checkoutRouteSource).not.toContain("fixture-backend");
    expect(checkoutRouteSource).not.toContain("messages/commerce");

    const sharedCheckoutPageSource = readFileSync(
      resolve(root, "src/components/checkout/AdminCheckoutPage.tsx"),
      "utf8",
    );
    expect(sharedCheckoutPageSource).toContain('from "@/platform/navigation"');
    expect(sharedCheckoutPageSource).not.toContain('from "next/navigation"');
  });
});

describe("start admin route helpers and server logic", () => {
  it("validates layout loader inputs, viewport head metadata, and settings search params", () => {
    expect(validateAdminLayoutInput({ locale: "en" })).toEqual({ locale: "en" });
    expect(validateAdminLayoutInput({ locale: "th" })).toEqual({ locale: "th" });
    expect(() => validateAdminLayoutInput(null)).toThrow("Invalid admin layout request");
    expect(() => validateAdminLayoutInput({ locale: "zz" })).toThrow("Unsupported admin locale");

    const head = buildAdminHead();
    expect(head.meta).toEqual([
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", media: "(prefers-color-scheme: light)", content: "#ffffff" },
      { name: "theme-color", media: "(prefers-color-scheme: dark)", content: "#0b0f17" },
      { title: "Admin" },
    ]);
    // Each page has its own tab title: its sub-page, then its section; a page the sidebar doesn't list, its own name.
    const title = (routeId: string, pathname: string, search: object = {}) => buildAdminHead({ routeId, pathname, search }).meta.at(-1);
    expect(title("/admin/hotel", "/admin/hotel")).toEqual({ title: "Hotel bookings · Admin" });
    expect(title("/admin/marketing/coupons/", "/admin/marketing/coupons")).toEqual({ title: "Coupons · Marketing · Admin" });
    expect(title("/admin/settings", "/admin/settings", { tab: "team" })).toEqual({ title: "Team · Settings · Admin" });
    expect(title("/admin/staff/$tab", "/admin/staff/roster")).toEqual({ title: "Roster · Staff bookings · Admin" });
    expect(title("/admin/receipt/$orderId", "/admin/receipt/order-1")).toEqual({ title: "Receipt · Admin" });
    expect(title("/admin/marketing/coupons/$id", "/admin/marketing/coupons/c1")).toEqual({ title: "Coupon · Admin" });
    expect(title("/admin/customers/$id", "/admin/customers/k1")).toEqual({ title: "Customer · Admin" });
    expect(title("/admin/stock/purchasing/orders/$id", "/admin/stock/purchasing/orders/po1")).toEqual({ title: "Purchase order · Admin" });

    expect(validateAdminSettingsSearch({ tab: "team", extra: "1" })).toEqual({ tab: "team", extra: "1" });
    expect(validateAdminSettingsSearch({ tab: "" })).toEqual({ tab: "" });
    expect(isServerFnRpcRequest(new Request("https://example.test/_serverFn/loadStartAdmin"))).toBe(true);
    expect(isServerFnRpcRequest(new Request("https://example.test/admin/chats"))).toBe(false);
  });

  it.each([
    ["/admin", { to: "/admin/today", replace: true, statusCode: 307 }],
    ["/admin/", { to: "/admin/today", replace: true, statusCode: 307 }],
    ["/admin/chat", { to: "/admin/chats", replace: true, statusCode: 307 }],
    ["/admin/unknown", { to: "/admin/chats", replace: true, statusCode: 307 }],
    ["/admin/staff", { to: "/admin/staff/$tab", params: { tab: "calendar" }, replace: true, statusCode: 307 }],
    ["/admin/staff/unknown", null],
    ["/admin/marketing", { to: "/admin/marketing/dashboard", replace: true, statusCode: 307 }],
    ["/admin/marketing/", { to: "/admin/marketing/dashboard", replace: true, statusCode: 307 }],
    ["/admin/marketing/unknown", null],
    ["/admin/receipt", { to: "/admin/chats", replace: true, statusCode: 307 }],
    ["/admin/chats", null],
    ["/admin/checkout", null],
    ["/admin/checkout/preview", null],
    ["/admin/customers", null],
    ["/admin/customers/k57abc", null],
    ["/admin/hotel", null],
    ["/admin/leads", null],
    ["/admin/questions", null],
    ["/admin/properties", null],
    ["/admin/properties/prop-1", null],
    ["/admin/receipt/order-1", null],
    ["/admin/settings", null],
    ["/admin/staff/calendar", null],
    ["/admin/staff/roster", null],
    ["/admin/staff/staff", null],
    ["/admin/staff/services", null],
    ["/admin/marketing/dashboard", null],
    ["/admin/marketing/campaigns", null],
    ["/admin/marketing/links", null],
    ["/admin/marketing/coupons", null],
    ["/admin/marketing/coupons/new", null],
    ["/admin/marketing/affiliates", null],
    ["/admin/marketing/access", null],
    ["/admin/stock", { to: "/admin/stock/balances", replace: true, statusCode: 307 }],
    ["/admin/stock/", { to: "/admin/stock/balances", replace: true, statusCode: 307 }],
    ["/admin/stock/unknown", { to: "/admin/chats", replace: true, statusCode: 307 }],
    ["/admin/stock/balances", null],
    ["/admin/stock/activity", null],
    ["/admin/stock/products", null],
    ["/admin/stock/purchasing", null],
    ["/admin/stock/purchasing/requests/req-1", null],
    ["/admin/stock/purchasing/orders/po-1", null],
    ["/admin/stock/purchasing/receipts/gr-1", null],
    ["/admin/stock/expansion", null],
  ] as const)("maps %s redirect via common adminRedirectPath", (pathname, expected) => {
    expect(resolveAdminRedirect(pathname)).toEqual(expected);
  });

  it("redirects /admin/marketing/access to Settings Team with the Marketing roles selected", () => {
    expect(resolveMarketingAccessRedirect()).toEqual({
      to: "/admin/settings",
      search: { tab: "team", people: "marketing" },
      replace: true,
      statusCode: 307,
    });
  });

  it("checks Clerk configuration across VITE/NEXT/PUBLIC keys and loads per-locale commerce messages", async () => {
    expect(isStartClerkConfigured({})).toBe(false);
    expect(isStartClerkConfigured({ VITE_CLERK_PUBLISHABLE_KEY: "pk_test_placeholder", CLERK_SECRET_KEY: "sk_test_1" })).toBe(false);
    expect(isStartClerkConfigured({ VITE_CLERK_PUBLISHABLE_KEY: "pk_test_real" })).toBe(false);
    expect(isStartClerkConfigured({ VITE_CLERK_PUBLISHABLE_KEY: "pk_test_real", CLERK_SECRET_KEY: "sk_test_1" })).toBe(true);
    expect(isStartClerkConfigured({ NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_real", CLERK_SECRET_KEY: "sk_test_1" })).toBe(true);
    expect(isStartClerkConfigured({ PUBLIC_CLERK_PUBLISHABLE_KEY: "pk_test_real", CLERK_SECRET_KEY: "sk_test_1" })).toBe(true);

    expect(await loadStartAdminLayoutData({ locale: "en" }, {})).toEqual({ clerkConfigured: false });

    const configured = await loadStartAdminLayoutData(
      { locale: "en" },
      { VITE_CLERK_PUBLISHABLE_KEY: "pk_test_real", CLERK_SECRET_KEY: "sk_test_1" },
    );
    expect(configured.clerkConfigured).toBe(true);
    if (!configured.clerkConfigured) throw new Error("expected configured");
    expect(configured.locale).toBe("en");
    expect(configured).not.toHaveProperty("commerce");

    const thCommerce = await loadCommerceMessages("th");
    expect(thCommerce).toHaveProperty("Commerce");
    expect(thCommerce).toHaveProperty("PosCouponScan");
  });

  it("serves commerce copy only to a request with a trusted Clerk user and session", async () => {
    const setResponseHeader = vi.fn();
    for (const auth of [
      { userId: null, sessionId: null },
      { userId: "user_fixture", sessionId: null },
      { userId: null, sessionId: "sess_fixture" },
    ]) {
      expect(await loadStartAdminCommerceData({ locale: "th" }, {
        getAuth: async () => auth, setResponseHeader,
      })).toBeNull();
    }
    expect(await loadStartAdminCommerceData({ locale: "th" }, {
      getAuth: async () => ({ userId: "user_fixture", sessionId: "sess_fixture" }), setResponseHeader,
    })).toEqual(await loadCommerceMessages("th"));
    expect(setResponseHeader.mock.calls).toEqual(Array.from({ length: 4 }, () => ["Cache-Control", "private, no-store"]));
  });

  it("gates /admin/checkout/preview to development/preview and stamps 404 only on document SSR", () => {
    const previewStatus = vi.fn();
    expect(
      resolveStartCheckoutPreviewAccess({
        getRequest: () => new Request("https://example.test/admin/checkout/preview"),
        setResponseStatus: previewStatus,
        env: { NODE_ENV: "production", VERCEL_ENV: "preview" },
      }),
    ).toEqual({ enabled: true });
    expect(previewStatus).not.toHaveBeenCalled();

    const prodDocStatus = vi.fn();
    expect(
      resolveStartCheckoutPreviewAccess({
        getRequest: () => new Request("https://example.test/admin/checkout/preview"),
        setResponseStatus: prodDocStatus,
        env: { NODE_ENV: "production", VERCEL_ENV: "production" },
      }),
    ).toEqual({ enabled: false });
    expect(prodDocStatus).toHaveBeenCalledWith(404, "Not Found");

    const prodRpcStatus = vi.fn();
    expect(
      resolveStartCheckoutPreviewAccess({
        getRequest: () => new Request("https://example.test/_serverFn/loadStartCheckoutPreview"),
        setResponseStatus: prodRpcStatus,
        env: { NODE_ENV: "production", VERCEL_ENV: "production" },
      }),
    ).toEqual({ enabled: false });
    expect(prodRpcStatus).not.toHaveBeenCalled();
  });
});

describe("start admin route lifecycle with mocked TanStack Start runtime", () => {
  const getRequest = vi.fn();
  const setResponseStatus = vi.fn();

  beforeEach(() => {
    vi.resetModules();
    getRequest.mockReset();
    setResponseStatus.mockReset();
    getRequest.mockReturnValue(new Request("https://example.test/admin/checkout/preview"));

    vi.doMock("@tanstack/react-router", () => ({
      createFileRoute: (id: string) => (options: Record<string, unknown>) => ({
        id,
        options,
        useLoaderData: () => undefined,
        useParams: () => ({}),
        useRouteContext: () => ({}),
      }),
      Outlet: () => null,
      Navigate: () => null,
      notFound: (payload?: Record<string, unknown>) => ({ __notFound: true, ...(payload ?? {}) }),
      redirect: (payload: Record<string, unknown>) => ({ __redirect: true, ...payload }),
      useRouter: () => ({ invalidate: vi.fn() }),
    }));

    vi.doMock("@tanstack/react-start", () => ({
      createServerFn: () => ({
        validator: (validate: (input: unknown) => unknown) => ({
          handler:
            (fn: (ctx: { data: unknown }) => Promise<unknown>) =>
            async ({ data }: { data: unknown }) =>
              fn({ data: validate(data) }),
        }),
        handler: (fn: () => Promise<unknown>) => async () => fn(),
      }),
    }));

    vi.doMock("@tanstack/react-start/server", () => ({
      getRequest,
      setResponseStatus,
    }));

    vi.doMock("@/components/admin/AdminShell", () => ({
      AdminShell: () => null,
    }));
    vi.doMock("@/components/admin/AdminStaffBookingsView", () => ({
      AdminStaffTabs: () => null,
      AdminStaffBookingsView: () => null,
    }));
    vi.doMock("@/components/checkout/CheckoutPreview", () => ({
      CheckoutPreview: () => null,
    }));
  });

  afterEach(() => {
    vi.doUnmock("@tanstack/react-router");
    vi.doUnmock("@tanstack/react-start");
    vi.doUnmock("@tanstack/react-start/server");
    vi.doUnmock("@/components/admin/AdminShell");
    vi.doUnmock("@/components/admin/AdminStaffBookingsView");
    vi.doUnmock("@/components/checkout/CheckoutPreview");
    vi.unstubAllEnvs();
  });

  it("enforces admin.tsx redirects, Clerk gate loader, and viewport head", async () => {
    vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_test_real");
    vi.stubEnv("CLERK_SECRET_KEY", "sk_test_real");

    const mod = await import("@/start-app/routes/admin");
    const route = mod.Route as unknown as {
      id: string;
      options: {
        beforeLoad: (args: { location: { pathname: string } }) => void;
        loader: (args: { location: { pathname: string } }) => Promise<{ clerkConfigured: boolean; locale?: string; commerce?: Record<string, unknown> }>;
        head: (context: { matches: Array<{ routeId: string; pathname: string; search: object }> }) => { meta: Array<Record<string, string>> };
        staleTime?: number;
      };
    };

    expect(route.id).toBe("/admin");
    expect(() => route.options.beforeLoad({ location: { pathname: "/admin" } })).toThrow();
    try {
      route.options.beforeLoad({ location: { pathname: "/admin/staff" } });
    } catch (thrown) {
      expect(thrown).toEqual({
        __redirect: true,
        to: "/admin/staff/$tab",
        params: { tab: "calendar" },
        replace: true,
        statusCode: 307,
      });
    }

    expect(() => route.options.beforeLoad({ location: { pathname: "/admin/chats" } })).not.toThrow();
    const loaded = await route.options.loader({ location: { pathname: "/admin/chats" } });
    expect(loaded.clerkConfigured).toBe(true);
    expect(loaded.locale).toBe("en");
    expect(loaded).not.toHaveProperty("commerce");
    const head = route.options.head({ matches: [{ routeId: "__root__", pathname: "/", search: {} }, { routeId: "/admin/chats", pathname: "/admin/chats", search: {} }] });
    expect(head.meta[0]).toEqual({
      name: "viewport",
      content: "width=device-width, initial-scale=1, viewport-fit=cover",
    });
    // The title names the deepest match: the page that renders.
    expect(head.meta.at(-1)).toEqual({ title: "Chats · Admin" });
    // Layout config never changes between admin pages, so opening one never refetches it.
    expect(route.options.staleTime).toBe(Infinity);
  });

  it("sends old ?tab=admins and ?bill= links to their current address before the page renders", async () => {
    // No page effect rewrites these: a page still on screen must never write the URL while another loads.
    vi.doMock("@/components/admin/AdminSettingsView", () => ({ AdminSettingsView: () => null }));
    vi.doMock("@/components/checkout/AdminCheckoutPage", () => ({ default: () => null }));
    const thrown = (run: () => void) => {
      try {
        run();
      } catch (error) {
        return error;
      }
      return undefined;
    };
    try {
      const settings = (await import("@/start-app/routes/admin.settings")).Route as unknown as {
        options: { beforeLoad: (args: { search: { tab?: string; people?: string } }) => void };
      };
      expect(thrown(() => settings.options.beforeLoad({ search: { tab: "admins" } }))).toEqual({
        __redirect: true, to: "/admin/settings", search: { tab: "team" }, replace: true, statusCode: 307,
      });
      // Only the tab changes: the link's other params stay.
      expect(thrown(() => settings.options.beforeLoad({ search: { tab: "admins", people: "marketing" } }))).toMatchObject({
        search: { tab: "team", people: "marketing" },
      });
      expect(thrown(() => settings.options.beforeLoad({ search: { tab: "team" } }))).toBeUndefined();
      expect(thrown(() => settings.options.beforeLoad({ search: {} }))).toBeUndefined();

      const checkout = (await import("@/start-app/routes/admin.checkout.index")).Route as unknown as {
        options: { beforeLoad: (args: { location: { searchStr: string; search: Record<string, unknown> } }) => void };
      };
      const at = (searchStr: string) => ({ location: { searchStr, search: Object.fromEntries(new URLSearchParams(searchStr)) } });
      expect(thrown(() => checkout.options.beforeLoad(at("?bill=k17billbbb0001")))).toEqual({
        __redirect: true, to: "/admin/checkout", search: { order: "k17billbbb0001" }, replace: true, statusCode: 307,
      });
      // Only `bill` becomes `order`, in its place: the link's other params stay.
      const kept = thrown(() => checkout.options.beforeLoad(at("?timing=1&bill=k17billbbb0001&ref=sms"))) as { search: object };
      expect(Object.entries(kept.search)).toEqual([["timing", "1"], ["order", "k17billbbb0001"], ["ref", "sms"]]);
      for (const searchStr of ["", "?order=k17orderbb0001", "?bill=k17billbbb0001&order=k17orderbb0001", "?bill=bad"]) {
        // A current link, or one the page explains as invalid, stays as it is.
        expect(thrown(() => checkout.options.beforeLoad(at(searchStr))), searchStr).toBeUndefined();
      }
    } finally {
      vi.doUnmock("@/components/admin/AdminSettingsView");
      vi.doUnmock("@/components/checkout/AdminCheckoutPage");
    }
  });

  it("handles /admin/marketing/access, /admin/staff/$tab, /admin/$, and /admin/checkout/preview guards", async () => {
    const accessMod = await import("@/start-app/routes/admin.marketing.access");
    const accessRoute = accessMod.Route as unknown as {
      options: { beforeLoad?: () => void; component: () => { props: unknown } };
    };
    expect(accessRoute.options.beforeLoad).toBeUndefined();
    expect(accessRoute.options.component().props).toMatchObject({
      to: "/admin/settings",
      search: { tab: "team", people: "marketing" },
      replace: true,
    });

    const staffMod = await import("@/start-app/routes/admin.staff.$tab");
    const staffRoute = staffMod.Route as unknown as {
      options: { beforeLoad: (args: { params: { tab: string } }) => { tab: string } };
    };
    expect(staffRoute.options.beforeLoad({ params: { tab: "roster" } })).toEqual({ tab: "roster" });
    let caughtBadTab: unknown;
    try {
      staffRoute.options.beforeLoad({ params: { tab: "bogus" } });
    } catch (thrown) {
      caughtBadTab = thrown;
    }
    // N06: a stale staff sub-page stays in Staff bookings; its not-found screen offers the section's pages.
    expect(caughtBadTab).toEqual({ __notFound: true });

    const splatMod = await import("@/start-app/routes/admin.$");
    const splatRoute = splatMod.Route as unknown as {
      options: { beforeLoad: (args: { location: { pathname: string } }) => void };
    };
    let caughtTypo: unknown;
    try {
      splatRoute.options.beforeLoad({ location: { pathname: "/admin/chat" } });
    } catch (thrown) {
      caughtTypo = thrown;
    }
    expect(caughtTypo).toEqual({
      __redirect: true,
      to: "/admin/chats",
      replace: true,
      statusCode: 307,
    });
    let caughtDeep404: unknown;
    try {
      splatRoute.options.beforeLoad({ location: { pathname: "/admin/chats/nonexistent" } });
    } catch (thrown) {
      caughtDeep404 = thrown;
    }
    expect(caughtDeep404).toEqual({ __notFound: true });

    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VERCEL_ENV", "production");
    const previewMod = await import("@/start-app/routes/admin.checkout.preview");
    const previewRoute = previewMod.Route as unknown as {
      options: { loader: () => Promise<{ enabled: boolean }> };
    };
    await expect(previewRoute.options.loader()).rejects.toEqual({ __notFound: true });
    expect(setResponseStatus).toHaveBeenCalledWith(404, "Not Found");

    vi.stubEnv("VERCEL_ENV", "preview");
    await expect(previewRoute.options.loader()).resolves.toEqual({ enabled: true });
  });
});
