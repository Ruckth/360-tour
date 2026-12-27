import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDES } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { guidesToPlay, scriptOf } from "../guides/changed";

const guides = Object.values<Guide>(GUIDES), all = guides.map(({ id }) => id);
const played = (...changed: string[]) => guidesToPlay(changed, guides).map(({ id }) => id);
/** One of each part of the app, whatever changed. */
const OTHER_PARTS = ["marketing.coupon", "team.invite", "roster.change", "checkout.sell_voucher"];
const ONE_EACH = ["stock.write_off", ...OTHER_PARTS];

describe("which guides a pull request plays", () => {
  it.each(all)("%s has its script where the rule looks for it", (id) => {
    expect(existsSync(scriptOf(id))).toBe(true);
  });

  it("plays one of each part when no guide's files changed", () => {
    expect(played("convex/bookings/tables.ts", "README.md", "messages/visit/en.json")).toEqual(ONE_EACH);
  });

  it("adds the guides whose script or screen changed", () => {
    expect(played("convex/shared/guides/stockCount.ts")).toEqual(["stock.count", ...OTHER_PARTS]);
    expect(played("src/components/stock/CountSheet.tsx")).toEqual(["stock.count", ...OTHER_PARTS]);
    expect(played("src/components/admin/AdminSettingsForm.tsx")).toEqual(["stock.write_off", "marketing.coupon", "roster.change", "settings.phone", "checkout.sell_voucher"]);
    // Only the stock screens and Checkout read these words; the other parts still play one each.
    expect(played("messages/commerce/th.json")).toEqual([...all.filter((id) => id.startsWith("stock.")), ...OTHER_PARTS, "checkout.sell_package"]);
  });

  it.each([
    ["stock.count", "SendForReviewSheet"], ["stock.add_product", "ProductEditorSheet"], ["stock.receive_delivery", "ReceiveDeliverySheet"],
    ["stock.send_transfer", "CreateTransferSheet"], ["stock.send_transfer", "StockVariantPicker"], ["stock.trace_change", "MovementInspectSheet"], ["stock.write_off", "StockBalanceSheets"],
  ])("plays %s when a sheet it opens changed: %s", (id, sheet) => {
    const file = `src/components/stock/${sheet}.tsx`;
    expect(existsSync(file)).toBe(true);
    expect(played(file)).toContain(id);
  });

  it("plays every guide when something they all stand on changed", () => {
    for (const file of ["src/guides/engine/driver.ts", "src/guides/stage/index.html", "scripts/guide-stage.ts", "src/guides/sample/resort.ts", "src/components/admin/how-to/Walkthrough.tsx", "src/components/admin/AdminSidebar.tsx", "src/components/ui/button.tsx", "bun.lock"]) {
      expect(played(file), file).toEqual(all);
    }
  });
});
