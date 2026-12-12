import { expect, test, type Locator } from "@playwright/test";

/*
 * L4a · The shared sheet's × (sheet-close-fixture.tsx). Given a header, the × sits beside the title
 * in the header's own column, clear of a long title, and the description runs full width below it.
 * Focus still starts where Radix starts it with the corner ×: the first field (links skipped), or
 * the × when nothing else can take it. Hiding the × leaves the header as it was. Without a header
 * the corner × stays. Always exactly one × or none, never two.
 */
const box = async (locator: Locator) => {
  const b = await locator.boundingBox();
  if (!b) throw new Error("expected a visible box");
  return { left: Math.round(b.x), right: Math.round(b.x + b.width), top: Math.round(b.y), bottom: Math.round(b.y + b.height), height: Math.round(b.height) };
};

for (const vp of [{ width: 390, height: 844, hasTouch: true }, { width: 1280, height: 800, hasTouch: false }]) {
  test.describe(`${vp.width}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.hasTouch });

    test("sheet close: one × beside the title, none while hidden, the corner one without a header", async ({ page }) => {
      await page.goto("/tests/browser/sheet-close.html?layout");
      const sheet = page.getByRole("dialog");
      const close = sheet.getByRole("button", { name: "Close", exact: true });
      const header = sheet.locator("[data-slot=sheet-header]");
      const name = sheet.getByRole("textbox", { name: "Name" });

      const withHeader = page.getByRole("button", { name: "Open with header" });
      await withHeader.click();
      await expect(close).toHaveCount(1);
      await expect(header.locator("> [data-slot=sheet-close]")).toHaveCount(1);
      await expect(name).toBeFocused();
      const [title, description, x] = await Promise.all([box(sheet.getByRole("heading")), box(header.locator("p")), box(close)]);
      expect(title.right, "the title ends before the ×").toBeLessThanOrEqual(x.left);
      expect(description.top, "the description starts below the ×").toBeGreaterThanOrEqual(x.bottom);
      expect(description.right, "and runs under it, full width").toBeGreaterThan(x.left);

      // Hiding the × moves nothing: its space stays.
      const before = { header: (await box(header)).height, field: (await box(name)).top };
      await sheet.getByRole("button", { name: "Save", exact: true }).click();
      await expect(close).toHaveCount(0);
      expect({ header: (await box(header)).height, field: (await box(name)).top }).toEqual(before);
      await sheet.getByRole("button", { name: "Finish saving", exact: true }).click();
      await expect(close).toHaveCount(1);
      expect({ header: (await box(header)).height, field: (await box(name)).top }).toEqual(before);
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(withHeader).toBeFocused();

      // Radix's own start: links are skipped; with nothing else to focus, the × takes focus.
      await page.getByRole("button", { name: "Open with a link first" }).click();
      await expect(name).toBeFocused();
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Open with text only" }).click();
      await expect(close).toBeFocused();
      await page.keyboard.press("Escape");

      await page.getByRole("button", { name: "Open without header" }).click();
      await expect(close).toHaveCount(1);
      await expect(header).toHaveCount(0);
      await expect(name).toBeFocused();
      await sheet.getByRole("button", { name: "Save", exact: true }).click();
      await expect(close).toHaveCount(0);
      await sheet.getByRole("button", { name: "Finish saving", exact: true }).click();
      await close.click();
      await expect(sheet).toBeHidden();
    });
  });
}
