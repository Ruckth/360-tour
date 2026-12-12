import { expect, test } from "@playwright/test";

/*
 * L4a · The shared sheet's × (sheet-close-fixture.tsx). Given a header, the × sits in the header's
 * own column, clear of a long title, and focus still starts on the first field; while it is hidden
 * there is none. Without a header the corner × stays. Always exactly one × or none, never two.
 */
for (const vp of [{ width: 390, height: 844, hasTouch: true }, { width: 1280, height: 800, hasTouch: false }]) {
  test.describe(`${vp.width}px`, () => {
    test.use({ viewport: { width: vp.width, height: vp.height }, hasTouch: vp.hasTouch });

    test("sheet close: one × in the header column, none while hidden, the corner one without a header", async ({ page }) => {
      await page.goto("/tests/browser/sheet-close.html?layout");
      const sheet = page.getByRole("dialog");
      const close = sheet.getByRole("button", { name: "Close", exact: true });

      const withHeader = page.getByRole("button", { name: "Open with header" });
      await withHeader.click();
      await expect(close).toHaveCount(1);
      await expect(sheet.locator("[data-slot=sheet-header] > [data-slot=sheet-close]")).toHaveCount(1);
      await expect(sheet.getByRole("textbox", { name: "Name" })).toBeFocused();
      const [title, x] = await Promise.all([sheet.getByRole("heading").boundingBox(), close.boundingBox()]);
      expect(Math.round(title!.x + title!.width), "the title ends before the ×").toBeLessThanOrEqual(Math.round(x!.x));

      await sheet.getByRole("button", { name: "Save", exact: true }).click();
      await expect(close).toHaveCount(0);
      await sheet.getByRole("button", { name: "Finish saving", exact: true }).click();
      await expect(close).toHaveCount(1);
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await expect(withHeader).toBeFocused();

      await page.getByRole("button", { name: "Open without header" }).click();
      await expect(close).toHaveCount(1);
      await expect(sheet.locator("[data-slot=sheet-header]")).toHaveCount(0);
      await expect(sheet.getByRole("textbox", { name: "Name" })).toBeFocused();
      await sheet.getByRole("button", { name: "Save", exact: true }).click();
      await expect(close).toHaveCount(0);
      await sheet.getByRole("button", { name: "Finish saving", exact: true }).click();
      await close.click();
      await expect(sheet).toBeHidden();
    });
  });
}
