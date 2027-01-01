import { expect, test, type Page } from "@playwright/test";

/* Back closes a villa's 360 tour and the guest stays on the villa (room-detail-fixture.tsx, in-page addresses). */
const FIXTURE = "/tests/browser/room-detail.html";
const VILLA = "/rooms/fixture-villa";
const tour = (page: Page) => page.getByRole("dialog");
const address = (page: Page) => page.evaluate(() => new URL(location.href).searchParams.get("path"));
const steps = (page: Page) => page.evaluate(() => history.length);

test("Back closes the tour; Close goes back over the same step", async ({ page }) => {
  await page.goto(`${FIXTURE}?path=${VILLA}`);
  const open = page.getByRole("button", { name: /360/ }).first();
  const before = await steps(page);
  await open.click();
  await expect(tour(page)).toBeVisible();
  expect(await address(page)).toBe(`${VILLA}?tour=1`);
  await page.goBack();
  await expect(tour(page)).toHaveCount(0);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await address(page)).toBe(VILLA);
  for (let i = 0; i < 2; i++) {
    await open.click();
    await expect(tour(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(tour(page)).toHaveCount(0);
    await expect.poll(() => address(page)).toBe(VILLA);
  }
  // One step ahead (Forward to the tour), however often it was opened.
  expect(await steps(page)).toBe(before + 1);
});

test("a page opened on the tour closes it in place", async ({ page }) => {
  await page.goto(`${FIXTURE}?path=${encodeURIComponent(`${VILLA}?tour=1`)}`);
  await expect(tour(page)).toBeVisible();
  const before = await steps(page);
  await page.keyboard.press("Escape");
  await expect(tour(page)).toHaveCount(0);
  await expect.poll(() => address(page)).toBe(VILLA);
  expect(await steps(page)).toBe(before);
});
