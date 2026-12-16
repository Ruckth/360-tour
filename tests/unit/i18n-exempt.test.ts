import { describe, expect, it } from "vitest";
import { bypassesI18n } from "@/lib/i18n-exempt";

describe("proxy i18n exemptions", () => {
  it.each(["/display", "/display/", "/admin/checkout", "/api/chat", "/sign-in", "/__clerk/x", "/partners", "/partners/join/x", "/service-fulfillment", "/my-pay"])("skips next-intl for %s", (path) => {
    expect(bypassesI18n(path)).toBe(true);
  });

  it.each(["/", "/booking", "/th/display", "/displays", "/displayed", "/dev", "/partnership", "/th/partners", "/th/my-pay", "/my-payments"])("localizes %s", (path) => {
    expect(bypassesI18n(path)).toBe(false);
  });
});
