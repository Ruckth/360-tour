import { expect, test, type Page } from "@playwright/test";

/* The camera of the files page, with the browser's own made-up video: no real camera, no real person. */
type Fixture = { visitFixture: { as(person: string, href: string): void; customers: Record<string, string> } };
const noSideways = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const tiles = (page: Page) => page.getByRole("button", { name: /photo/i }).filter({ has: page.locator("img") });

test.use({
  hasTouch: true, viewport: { width: 390, height: 844 }, permissions: ["camera"],
  launchOptions: { args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] },
});

async function openFiles(page: Page) {
  await page.goto("/tests/browser/customer-visit.html?path=/admin/today&switches=all");
  await page.waitForSelector("[data-fixture-ready]");
  await page.evaluate(() => {
    const fixture = (window as unknown as Fixture).visitFixture;
    fixture.as("owner", `/admin/customers/${fixture.customers.somchai}?tab=files`);
  });
}

test("takes a photo, then lines the next one up with it", async ({ page }) => {
  await openFiles(page);
  await page.getByRole("button", { name: "Take photos" }).tap();
  const camera = page.getByRole("dialog", { name: "Take photos" });
  await camera.getByRole("button", { name: "Take photo" }).tap();
  await camera.getByRole("button", { name: "Save photo" }).tap();
  // "Saving…" takes a while on a busy machine: the photo is made smaller first.
  await expect(tiles(page)).toHaveCount(1, { timeout: 20_000 });
  await page.getByRole("button", { name: "Take photos" }).tap();
  await expect(camera.getByText(/Line up with the faint photo from/)).toBeVisible();
  await expect(camera.getByTestId("outline")).toBeVisible();
  await expect(camera.getByRole("button", { name: "Take photo" })).toBeInViewport();
  expect(await noSideways(page)).toBe(true);
});
