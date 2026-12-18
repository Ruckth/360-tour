import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ADMIN_NAV,
  activeAdminSubLink,
  adminMarketingPath,
  adminNavItem,
  adminPagePath,
  adminPageTitle,
  adminRedirectPath,
  adminStaffTabPath,
  isAdminMarketingPage,
  isAdminStaffTab,
  searchAdminNav,
  type AdminHref,
  type AdminNavLink,
  type StaffTabHref,
} from "@/components/admin/admin-routes";

describe("admin routes", () => {
  it.each([
    ["/admin/chats", "Chats"],
    ["/admin/hotel", "Hotel bookings"],
    ["/admin/hotel/stay-addons", "Hotel bookings"],
    ["/admin/staff/calendar", "Staff bookings"],
    ["/admin/staff/staff", "Staff bookings"],
    ["/admin/staff/services", "Staff bookings"],
    ["/admin/staff/addons", "Staff bookings"],
    ["/admin/checkout", "Checkout"],
    ["/admin/receipt/abc123", "Checkout"],
    ["/admin/stock/balances", "Stock"],
    ["/admin/stock/activity", "Stock"],
    ["/admin/stock/valuation", "Stock"],
    ["/admin/stock/products", "Stock"],
    ["/admin/stock/purchasing", "Stock"],
    ["/admin/stock/purchasing/orders/abc123", "Stock"],
    ["/admin/stock/expansion", "Stock"],
    ["/admin/questions", "Business facts"],
    ["/admin/properties", "Properties"],
    ["/admin/properties/abc123", "Properties"],
    ["/admin/leads", "Leads"],
    ["/admin/marketing/dashboard", "Marketing"],
    ["/admin/marketing/campaigns", "Marketing"],
    ["/admin/marketing/links", "Marketing"],
    ["/admin/marketing/coupons", "Marketing"],
    ["/admin/marketing/coupons/abc123", "Marketing"],
    ["/admin/settings", "Settings"],
  ] as const)("maps %s to the %s sidebar item", (path, label) => {
    expect(adminNavItem(path)?.label).toBe(label);
  });

  it.each(["/admin", "/admin/chat", "/admin/other"])("has no sidebar item for %s", (path) =>
    expect(adminNavItem(path)).toBeUndefined(),
  );

  it.each([
    ["/admin", "/admin/today"],
    ["/admin/chat", "/admin/chats"],
    ["/admin/unknown", "/admin/chats"],
    ["/admin/staff", "/admin/staff/calendar"],
    ["/admin/staff/unknown", null],
    ["/admin/chats", null],
    ["/admin/hotel", null],
    ["/admin/hotel/stay-addons", null],
    ["/admin/staff/services", null],
    ["/admin/staff/roster", null],
    ["/admin/properties", null],
    ["/admin/properties/abc123", null],
    ["/admin/checkout", null],
    ["/admin/receipt/abc123", null],
    ["/admin/receipt", "/admin/chats"],
    ["/admin/marketing", "/admin/marketing/dashboard"],
    ["/admin/marketing/", "/admin/marketing/dashboard"],
    ["/admin/marketing/unknown", null],
    ["/admin/marketing/dashboard", null],
    ["/admin/marketing/campaigns", null],
    ["/admin/marketing/links", null],
    ["/admin/marketing/coupons", null],
    ["/admin/marketing/coupons/abc123", null],
    ["/admin/stock", "/admin/stock/balances"],
    ["/admin/stock/", "/admin/stock/balances"],
    ["/admin/stock/unknown", "/admin/chats"],
    ["/admin/stock/balances", null],
    ["/admin/stock/activity", null],
    ["/admin/stock/valuation", null],
    ["/admin/stock/products", null],
    ["/admin/stock/purchasing", null],
    ["/admin/stock/purchasing/orders/po-1", null],
    ["/admin/stock/expansion", null],
  ] as const)("redirects %s to %s", (path, target) => {
    expect(adminRedirectPath(path)).toBe(target);
  });

  it("validates staff tabs and builds their paths", () => {
    expect(isAdminStaffTab("calendar")).toBe(true);
    expect(isAdminStaffTab("services")).toBe(true);
    expect(isAdminStaffTab("roster")).toBe(true);
    expect(isAdminStaffTab("other")).toBe(false);
    expect(adminStaffTabPath("calendar")).toBe("/admin/staff/calendar");
    expect(adminStaffTabPath("staff")).toBe("/admin/staff/staff");
    expect(adminStaffTabPath("services")).toBe("/admin/staff/services");
    expect(isAdminStaffTab("addons")).toBe(true);
    expect(adminStaffTabPath("addons")).toBe("/admin/staff/addons");
  });

  it("lists the marketing pages in order and builds their paths", () => {
    const marketing = ADMIN_NAV.find((item) => item.label === "Marketing")!;
    expect(marketing.href).toBe("/admin/marketing/dashboard");
    expect(marketing.children?.map((child) => [child.label, child.href])).toEqual([
      ["Dashboard", "/admin/marketing/dashboard"],
      ["Profitability", "/admin/marketing/profitability"],
      ["Campaigns", "/admin/marketing/campaigns"],
      ["Links & QR", "/admin/marketing/links"],
      ["Coupons", "/admin/marketing/coupons"],
      ["Affiliates", "/admin/marketing/affiliates"],
    ]);
    expect(isAdminMarketingPage("coupons")).toBe(true);
    expect(isAdminMarketingPage("affiliates")).toBe(true);
    expect(isAdminMarketingPage("access")).toBe(true);
    expect(isAdminMarketingPage("dashboard")).toBe(true);
    expect(isAdminMarketingPage("reports")).toBe(false);
    expect(adminMarketingPath("campaigns")).toBe("/admin/marketing/campaigns");
  });

  describe("sidebar search", () => {
    const shown = (query: string) =>
      searchAdminNav(query).map((item) => [item.label, item.children?.map((child) => child.label) ?? []]);

    it("shows every section with its sub-pages when empty", () => {
      expect(searchAdminNav("  ")).toHaveLength(ADMIN_NAV.length);
    });

    it("finds sub-pages by label or keyword and keeps their section", () => {
      expect(shown("roster")).toEqual([["Staff bookings", ["Roster"]]]);
      expect(shown("hot stones")).toEqual([["Staff bookings", ["Add-ons"]]]);
      expect(shown("stay add-ons")).toEqual([["Hotel bookings", ["Stay add-ons"]]]);
      expect(shown("whatsapp")).toEqual([["Settings", ["Channels"]]]);
      expect(shown("coupon")).toEqual([["Marketing", ["Coupons"]]]);
      expect(shown("qr")).toEqual([["Marketing", ["Links & QR"]]]);
      expect(shown("roas")).toEqual([["Marketing", ["Dashboard"]]]);
    });

    it("finds a section by its own name without listing unmatched sub-pages", () => {
      expect(shown("lead")).toEqual([["Leads", []]]);
      expect(shown("settings")).toEqual([["Settings", []]]);
    });

    it("finds checkout by its POS keywords", () => {
      expect(shown("till")).toEqual([["Checkout", []]]);
      expect(shown("pos")).toEqual([["Checkout", []]]);
    });

    it("puts named pages ahead of earlier keyword and partial-label matches", () => {
      // D25: Team means account access; therapist profiles are found as Therapists or by "staff".
      expect(shown("team")).toEqual([["Settings", ["Team"]]]);
      expect(shown("therapist")).toEqual([["Staff bookings", ["Therapists"]]]);
      expect(shown("business")[0]).toEqual(["Settings", ["Business"]]);
    });

    it("matches a section with its child name or keyword within the allowed navigation", () => {
      expect(shown(" Settings   Team ")).toEqual([["Settings", ["Team"]]]);
      expect(shown("marketing qr")).toEqual([["Marketing", ["Links & QR"]]]);
      expect(searchAdminNav("settings team", ADMIN_NAV.filter((section) => section.label !== "Settings"))).toEqual([]);
    });

    it("returns nothing for no match", () => {
      expect(searchAdminNav("zzz")).toEqual([]);
    });
  });

  describe("active sub-page", () => {
    const hotel = ADMIN_NAV.find((item) => item.label === "Hotel bookings")!;
    const staff = ADMIN_NAV.find((item) => item.label === "Staff bookings")!;
    const settings = ADMIN_NAV.find((item) => item.label === "Settings")!;
    const marketing = ADMIN_NAV.find((item) => item.label === "Marketing")!;

    it("matches Hotel bookings sub-pages from the path and keeps /admin/hotel active with query params", () => {
      expect(hotel.children?.map((child) => [child.label, child.href])).toEqual([
        ["Bookings", "/admin/hotel"],
        ["Stay add-ons", "/admin/hotel/stay-addons"],
      ]);
      expect(activeAdminSubLink(hotel, "/admin/hotel", null)).toBe("/admin/hotel");
      expect(activeAdminSubLink(hotel, "/admin/hotel/stay-addons", null)).toBe("/admin/hotel/stay-addons");
      expect(activeAdminSubLink(hotel, "/admin/hotel/stay-addons/to-prepare", null)).toBe("/admin/hotel/stay-addons");
      expect(adminPageTitle("/admin/hotel", null)).toBe("Bookings · Hotel bookings · Admin");
      expect(adminPageTitle("/admin/hotel/stay-addons", null)).toBe("Stay add-ons · Hotel bookings · Admin");
      expect(adminPageTitle("/admin/hotel/stay-addons/to-prepare", null)).toBe("Stay add-ons · Hotel bookings · Admin");
    });

    it("matches the staff tab from the path", () => {
      expect(activeAdminSubLink(staff, "/admin/staff/roster", null)).toBe("/admin/staff/roster");
      expect(activeAdminSubLink(staff, "/admin/staff/addons", null)).toBe("/admin/staff/addons");
    });

    it("matches the settings tab from ?tab and falls back to the default tab", () => {
      expect(activeAdminSubLink(settings, "/admin/settings", "channels")).toBe("/admin/settings?tab=channels");
      expect(activeAdminSubLink(settings, "/admin/settings", null)).toBe("/admin/settings");
      expect(activeAdminSubLink(settings, "/admin/settings", "bogus")).toBe("/admin/settings");
    });

    it("keeps a list page active on its detail pages", () => {
      expect(activeAdminSubLink(marketing, "/admin/marketing/links", null)).toBe("/admin/marketing/links");
      expect(activeAdminSubLink(marketing, "/admin/marketing/dashboard", null)).toBe("/admin/marketing/dashboard");
      expect(activeAdminSubLink(marketing, "/admin/marketing/coupons/abc123", null)).toBe("/admin/marketing/coupons");
      expect(activeAdminSubLink(marketing, "/admin/marketing/couponsx", null)).toBeUndefined();
    });
  });

  // Checked by `bun run typecheck`: nav hrefs are typed against the generated route tree.
  it("accepts only hrefs of registered routes, so renaming a route fails typecheck instead of the sidebar", () => {
    const links: AdminNavLink[] = [
      { href: "/admin/hotel?panel=ota-calendars", label: "OTA calendars" },
      { href: "/admin/customers/customer-1", label: "A customer" },
      // @ts-expect-error "/admin/hotels" is no registered route.
      { href: "/admin/hotels", label: "Hotel bookings" },
      // @ts-expect-error The catch-all "/admin/$" route names no page.
      { href: "/admin/anything", label: "Anything" },
      { href: "/admin/staff/roster?date=2026-12-05", label: "Roster" },
      // @ts-expect-error "typo" is no Staff bookings tab, though "/admin/staff/$tab" takes any segment.
      { href: "/admin/staff/typo", label: "Typo" },
    ];
    expect(links).toHaveLength(6);
  });

  it("narrows Staff bookings hrefs from the registered route, so a bad tab and a renamed route both fail typecheck", () => {
    const hrefs: AdminHref[] = [
      "/admin/staff/services",
      "/admin/staff/calendar?date=2026-12-05",
      // @ts-expect-error "typo" is no Staff bookings tab.
      "/admin/staff/typo",
      // @ts-expect-error Nor with a query.
      "/admin/staff/typo?date=2026-12-05",
    ];
    // Were "/admin/staff/$tab" renamed, the tabs would name no route, even when it stays under /admin/staff.
    // @ts-expect-error Renamed to "/admin/spa/$tab".
    const renamed: StaffTabHref<"/admin/hotel" | "/admin/spa/$tab"> = "/admin/staff/calendar";
    // @ts-expect-error Moved to "/admin/staff/schedule/$tab".
    const moved: StaffTabHref<"/admin/hotel" | "/admin/staff/schedule/$tab"> = "/admin/staff/calendar";
    const registered: StaffTabHref<"/admin/hotel" | "/admin/staff/$tab"> = "/admin/staff/calendar";
    expect([...hrefs, renamed, moved, registered]).toHaveLength(7);
  });

  it.each([
    ["/admin", "/admin/today"],
    ["/admin/stock", "/admin/stock/balances"],
    ["/admin/staff", "/admin/staff/calendar"],
    ["/admin/marketing", "/admin/marketing/dashboard"],
    // Pages, unknown sections (sent to Chats, but not Chats) and other sites' paths name themselves.
    ["/admin/today", "/admin/today"],
    ["/admin/staff/roster", "/admin/staff/roster"],
    ["/admin/typo", "/admin/typo"],
    ["/admin/receipt", "/admin/receipt"],
    ["/rooms", "/rooms"],
  ])("names the page %s opens: %s", (pathname, page) => {
    expect(adminPagePath(pathname)).toBe(page);
  });

  it("accounts for the Hotel tab strip height in AdminBookingsView when data-hotel-pages is absent", () => {
    const bookingsSource = readFileSync(resolve(process.cwd(), "src/components/admin/AdminBookingsView.tsx"), "utf8");
    expect(bookingsSource).toContain(
      "h-[calc(100dvh-16rem)] xl:group-has-[[data-hotel-pages]]/sidebar-wrapper:h-[calc(100dvh-13rem)]",
    );
  });

  it("code-splits Hotel bookings and Stay add-ons routes into separate entry files", () => {
    const layoutSource = readFileSync(resolve(process.cwd(), "src/start-app/routes/admin.hotel.tsx"), "utf8");
    const indexSource = readFileSync(resolve(process.cwd(), "src/start-app/routes/admin.hotel.index.tsx"), "utf8");
    const addOnsSource = readFileSync(resolve(process.cwd(), "src/start-app/routes/admin.hotel.stay-addons.tsx"), "utf8");
    const hotelRouteSource = readFileSync(resolve(process.cwd(), "src/start-app/admin/StartAdminHotelRoute.tsx"), "utf8");

    expect(layoutSource).not.toContain("AdminBookingsView");
    expect(layoutSource).not.toContain("StayAddOnsCatalogueView");
    expect(indexSource).not.toContain("StayAddOnsCatalogueView");
    expect(hotelRouteSource).not.toContain("StayAddOnsCatalogueView");
    expect(addOnsSource).toContain("StayAddOnsCatalogueView");
    expect(addOnsSource).not.toContain("AdminBookingsView");
  });
});
