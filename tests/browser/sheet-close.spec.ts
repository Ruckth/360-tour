import { expect, test, type Locator } from "@playwright/test";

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
      const closeSlot = header.locator("> [data-slot=sheet-close]");
      const heading = sheet.getByRole("heading");
      const name = sheet.getByRole("textbox", { name: "Name" });
      const save = sheet.getByRole("button", { name: "Save", exact: true });
      const finish = sheet.getByRole("button", { name: "Finish saving", exact: true });

      const withHeader = page.getByRole("button", { name: "Open with header" });
      await withHeader.click();
      await expect(close).toHaveCount(1);
      await expect(closeSlot).toHaveCount(1);
      await expect(name).toBeFocused();
      const [title, description, x] = await Promise.all([box(heading), box(header.locator("p")), box(close)]);
      expect(title.right, "the title ends before the ×").toBeLessThanOrEqual(x.left);
      expect(description.top, "the description starts below the ×").toBeGreaterThanOrEqual(x.bottom);
      expect(description.right, "and runs under it, full width").toBeGreaterThan(x.left);

      // Hiding the × moves nothing. At 1280 a lost × column wouldn't change the title's line count, so pin its right edge too.
      const layout = async () => ({
        titleRight: (await box(heading)).right,
        headerHeight: (await box(header)).height,
        fieldTop: (await box(name)).top,
      });
      const before = await layout();
      await save.click();
      await expect(close).toHaveCount(0);
      expect(await layout()).toEqual(before);
      expect(await box(closeSlot)).toEqual(x);
      await finish.click();
      await expect(close).toHaveCount(1);
      expect(await layout()).toEqual(before);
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
      await save.click();
      await expect(close).toHaveCount(0);
      await finish.click();
      await close.click();
      await expect(sheet).toBeHidden();
    });
  });
}
