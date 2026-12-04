import { describe, expect, it } from "vitest";
import {
  accountBookingHref,
  accountEntryHref,
  accountHref,
  backSection,
  safeReturnPath,
  sectionForPath,
  shopReturnHref,
} from "@/lib/account/account-links";
import { usesFloatingChatOnMobile } from "@/lib/chat/navigation";

describe("guest account return path", () => {
  it("keeps same-site shop pages and drops anything that could leave the shop", () => {
    expect(safeReturnPath("/rooms/pool-villa?unit=1#tour")).toBe("/rooms/pool-villa?unit=1#tour");
    expect(safeReturnPath("/th/services")).toBe("/services");
    for (const bad of ["https://evil.test", "//evil.test", "/\\evil.test", "javascript:alert(1)", "rooms", "/x\nSet-Cookie", "", 42, undefined]) {
      expect(safeReturnPath(bad), String(bad)).toBeUndefined();
    }
    for (const notShop of ["/account", "/account/points", "/th/account/wallet", "/admin/customers", "/sign-in", "/api/x"]) {
      expect(safeReturnPath(notShop), notShop).toBeUndefined();
    }
    expect(safeReturnPath(`/${"a".repeat(400)}`)).toBeUndefined();
    expect(safeReturnPath("/th//outside.example")).toBeUndefined();
    expect(safeReturnPath("/th/rooms/%2e%2e/admin")).toBeUndefined();
    expect(safeReturnPath("/booking/success?token=private")).toBeUndefined();
    expect(accountEntryHref("/th/booking/pay", "th", "token=private")).toBe("/th/account");
    expect(safeReturnPath("/booking?unit=villa&token=private&accessToken=private&email=a%40example.com")).toBe("/booking?unit=villa");
  });

  it("localizes account links and carries the shop page between sections", () => {
    expect(accountHref("points", "en")).toBe("/account/points");
    expect(accountHref("points", "th", "/rooms/pool-villa")).toBe("/th/account/points?from=%2Frooms%2Fpool-villa");
    expect(accountHref("wallet", "ja", "https://evil.test")).toBe("/ja/account/wallet");
    expect(accountEntryHref("/de/services", "de", "category=spa")).toBe("/de/account?from=%2Fservices%3Fcategory%3Dspa");
    expect(shopReturnHref("/services", "fr")).toBe("/fr/services");
    expect(shopReturnHref("//evil.test", "fr")).toBe("/fr");
  });

  it("opens a booking from Points or Wallet and returns there", () => {
    expect(accountBookingHref("stay:k/1", "en", undefined, "points")).toBe("/account/bookings/stay%3Ak%2F1?back=points");
    expect(accountBookingHref("svc:2", "th", "/services", "bookings")).toBe("/th/account/bookings/svc%3A2?from=%2Fservices");
    expect(backSection("points")).toBe("points");
    expect(backSection("admin")).toBe("bookings");
    expect(backSection(null)).toBe("bookings");
  });

  it("marks the right tab, including booking detail under Bookings", () => {
    expect(sectionForPath("/account")).toBe("overview");
    expect(sectionForPath("/th/account/")).toBe("overview");
    expect(sectionForPath("/account/bookings/stay:1")).toBe("bookings");
    expect(sectionForPath("/ko/account/settings")).toBe("settings");
  });

  it("keeps the floating chat launcher off account pages, which have a bottom tab bar on phones", () => {
    expect(usesFloatingChatOnMobile("/account")).toBe(false);
    expect(usesFloatingChatOnMobile("/th/account/points")).toBe(false);
    expect(usesFloatingChatOnMobile("/services")).toBe(true);
  });
});
