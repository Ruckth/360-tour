import { describe, expect, it } from "vitest";
import { staticImports } from "../support/static-imports";

const HOME = "src/start-app/routes/{-$locale}.index.tsx";
const ROOT = "src/start-app/routes/__root.tsx";
// __root.tsx loads the guest header, footer and chat button with import() on every guest page, which the walker does not follow.
const SHELL = "src/components/global/SiteShell.tsx";

/** Guest pay code and the policy panels (W10a-1) belong to their own routes, never to Home or the root shell. */
const offHome = (file: string) =>
  file.startsWith("src/components/pay/")
  || file.startsWith("convex/pos/guestPay")
  || /\/(GoodToKnow|FaqView)\.tsx$/.test(file);

describe("Home and root shell import graph (WIRE-2 T7)", () => {
  it.each([HOME, ROOT, SHELL])("%s statically reaches no pay code, GoodToKnow or FaqView", (entry) => {
    expect(staticImports(entry).files.filter(offHome)).toEqual([]);
  });

  it("does find them from the routes that own them, so the walk above cannot pass by missing them", () => {
    expect(staticImports(SHELL).files).toContain("src/components/global/SiteFooter.tsx");
    expect(staticImports("src/start-app/routes/{-$locale}.rooms.$id.tsx").files).toContain("src/components/policies/GoodToKnow.tsx");
    expect(staticImports("src/start-app/routes/{-$locale}.booking.index.tsx").files).toContain("src/components/policies/GoodToKnow.tsx");
    expect(staticImports("src/start-app/routes/{-$locale}.trip.$token.tsx").files).toContain("src/components/policies/GoodToKnow.tsx");
    expect(staticImports("src/start-app/routes/{-$locale}.faq.tsx").files).toContain("src/components/faq/FaqView.tsx");
    expect(staticImports("src/start-app/routes/{-$locale}.pay.$token.tsx").files.some((file) => file.startsWith("src/components/pay/"))).toBe(true);
  });
});
