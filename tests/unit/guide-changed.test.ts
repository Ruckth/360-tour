import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDES } from "convex/shared/guides";
import type { Guide } from "convex/shared/guides/types";
import { guidesToPlay, scriptOf } from "../guides/changed";

const guides = Object.values<Guide>(GUIDES), all = guides.map(({ id }) => id);
const played = (...changed: string[]) => guidesToPlay(changed, guides).map(({ id }) => id);
/** One of each part of the app, whatever changed. */
const ONE_EACH = ["stock.write_off", "settings.phone"];

describe("which guides a pull request plays", () => {
  it.each(all)("%s has its script where the rule looks for it", (id) => {
    expect(existsSync(scriptOf(id))).toBe(true);
  });

  it("plays one of each part when no guide's files changed", () => {
    expect(played("convex/bookings/tables.ts", "README.md", "messages/visit/en.json")).toEqual(ONE_EACH);
  });

  it("adds the guides whose script or screen changed", () => {
    expect(played("convex/shared/guides/stockCount.ts")).toEqual(["stock.count", "settings.phone"]);
    expect(played("src/components/stock/CountSheet.tsx")).toEqual(["stock.count", "settings.phone"]);
    expect(played("src/components/admin/AdminSettingsForm.tsx")).toEqual(ONE_EACH);
    expect(played("messages/commerce/th.json")).toEqual(all);
  });

  it("plays every guide when something they all stand on changed", () => {
    for (const file of ["src/guides/engine/driver.ts", "src/guides/stage/index.html", "scripts/guide-stage.ts", "src/guides/sample/resort.ts", "src/components/admin/AdminSidebar.tsx", "src/components/ui/button.tsx", "bun.lock"]) {
      expect(played(file), file).toEqual(all);
    }
  });
});
