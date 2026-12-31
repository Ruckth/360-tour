import { expect, test } from "@playwright/test";

/** Breakfast and other extras on an arrival's row on Today, with who pays when it isn't the stay (admin-rows-fixture.tsx). */
for (const [name, viewport] of [["phone", { width: 390, height: 844 }], ["computer", { width: 1280, height: 900 }]] as const) {
  test(`an arrival names its extras and who pays them (${name})`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.goto("/tests/browser/admin-rows.html?part=today&scenario=today-extras");
    const row = page.getByRole("region", { name: "Arrivals" }).getByRole("listitem").filter({ hasText: "Maya Lin" });
    await expect(row).toContainText("Breakfast × 4 · One guest has a nut allergy · Not paid");
    await expect(row).toContainText("19:00 · To be paid by Example Travel Company");
    // The villa, its spa and the breakfast; the dinner is the company's.
    await expect(row).toContainText("฿28,600 due");
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath(`today-extras-${name}.png`) });
  });
}
