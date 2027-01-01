import { expect, test } from "@playwright/test";
import { Taps } from "./helpers/desk-taps";
import { at, bar, main, MALI, open, saves, THAI } from "./helpers/in-hand";

/*
 * The booking bar opened from a customer's own page: with them in it, their last massage at its length, and the rest of it in
 * one press. Ruth had a Thai massage with Mali nine days ago.
 */
test.use({ timezoneId: "Asia/Bangkok", contextOptions: { reducedMotion: "reduce" } });

for (const size of ["ipad", "phone"] as const) {
  test(`the calendar opens with the customer in the bar, and Book is the next tap (${size})`, async ({ page }) => {
    await open(page, size, "&new=1&customer=fxcust000002");
    await expect(bar(page)).toContainText("Ruth Sample");
    await expect(bar(page)).toContainText("3 sessions left");
    // What it read from the address is gone from it: a reload opens the calendar alone.
    expect(await page.evaluate(() => document.body.dataset.navigation)).not.toMatch(/customer=|new=1/);
    const t = new Taps(page);
    await t.tap(main(page), "Book");
    await expect.poll(() => saves(page)).toMatchObject([{ start: at(10), people: [{ serviceId: THAI, guestName: "Ruth Sample", customerId: "fxcust000002" }] }]);
    expect(t.summary()).toMatchObject({ taps: 1, typed: 0, scrolls: 0 });
  });
}

test("the same as last time, with the same therapist, is one press", async ({ page }) => {
  await open(page, "ipad", "&new=1&customer=fxcust000002");
  await bar(page).getByRole("button", { name: /last time/i }).click();
  await main(page).click();
  await expect.poll(() => saves(page)).toMatchObject([{ people: [{ staffId: MALI }] }]);
});

test("somebody who can't be opened any more: the bar opens as usual and asks who it is for; over a slow line too", async ({ page }) => {
  await open(page, "ipad", "&new=1&customer=fxcust999999");
  await expect(main(page)).toContainText("10:00");
  await expect(page.getByRole("searchbox", { name: "Name, phone or villa" })).toBeVisible();
  await open(page, "ipad", "&new=1&customer=fxcust000002&late=300");
  await expect(bar(page)).toContainText("Ruth Sample");
});
