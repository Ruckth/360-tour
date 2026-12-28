import { expect, test } from "@playwright/test";

/* Parts fetched late, with their file refused and then allowed, in the built fixture. */
const open = (query: string) => `/tests/browser/customer-visit.html?${query}`;

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

test("a camera that didn't arrive says so in its own place, and Try again really fetches it", async ({ page }) => {
  let blocked = true;
  const asked: string[] = [];
  await page.route(/\/CameraPanel-[^/]*\.js/, (route) => { asked.push(route.request().url()); return blocked ? route.abort() : route.continue(); });
  await page.goto(open("switches=health&as=nurse&path=/admin/customers/somchai"));
  const files = page.getByRole("region", { name: "Photos and files", exact: true });
  // Asked for while the page is idle, before anybody taps.
  await expect.poll(() => asked.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await files.getByRole("button", { name: "Take photos" }).tap({ timeout: 30_000 });
  const waiting = page.getByRole("dialog", { name: "Opening camera" });
  await expect(waiting.getByRole("alert")).toContainText("Couldn’t load this.");
  // The card under it is still there.
  await expect(files.getByText(/Couldn.t show/)).toHaveCount(0);
  const before = asked.length;
  blocked = false;
  await waiting.getByRole("button", { name: "Try again" }).tap();
  await expect(page.getByRole("dialog", { name: "Take photos" })).toBeVisible();
  expect(asked.length).toBeGreaterThan(before);
});

test("Checkout works without the way back when that file didn't arrive", async ({ page }) => {
  await page.route(/\/ReturnToCustomer-[^/]*\.js/, (route) => route.abort());
  await page.goto(open(`switches=all&path=${encodeURIComponent("/admin/customers/james?tab=money")}`));
  await page.getByTestId("to-pay-row").getByRole("button", { name: "Take payment" }).tap({ timeout: 30_000 });
  await expect(page.getByText("29,400").first()).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await expect(page.getByRole("link", { name: "Back to customer" })).toHaveCount(0);
  await expect(page.getByText("This view could not load")).toHaveCount(0);
  await expect(page.getByText("29,400").first()).toBeVisible();
});

for (const [tab, part, shows] of [["money", "MoneyTab", "To pay"], ["files", "FilesTab", "Take photos"]] as const) {
  test(`a whole ${tab} tab that didn't arrive keeps the tab's padding, and Try again draws it without a reload`, async ({ page }) => {
    // Most browsers keep a failed file for as long as the page lives; newer Chrome fetches it again. So its own address
    // stays refused here, and only a new one can bring the part.
    let blocked = true;
    const asked: string[] = [];
    await page.route(new RegExp(`/${part}-[^/]*\\.js`), (route) => {
      const url = route.request().url();
      asked.push(url);
      return blocked || !url.includes("?again=") ? route.abort() : route.continue();
    });
    await page.goto(open(`switches=all&path=${encodeURIComponent(`/admin/customers/nicha?tab=${tab}`)}`));
    const alert = page.getByRole("alert").filter({ hasText: "Couldn’t load this." });
    await expect(alert).toBeVisible({ timeout: 30_000 });
    const tabs = (await page.getByRole("navigation", { name: "Customer page" }).boundingBox())!;
    expect((await alert.boundingBox())!.x).toBeCloseTo(tabs.x, 0);
    await page.evaluate(() => { (window as unknown as { kept: boolean }).kept = true; });
    const before = asked.length;
    blocked = false;
    await alert.getByRole("button", { name: "Try again" }).tap();
    await expect(page.getByText(shows).first()).toBeVisible();
    await expect(alert).toHaveCount(0);
    // A new address, and the same page as before.
    expect(asked.slice(before).some((url) => url.includes("?again="))).toBe(true);
    expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);
  });
}
