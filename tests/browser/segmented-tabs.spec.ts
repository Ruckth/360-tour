import { expect, test, type Page } from "@playwright/test";

/* The tab strip on a phone, with the web font held back until the strip has been placed. */
test.use({ viewport: { width: 360, height: 740 }, hasTouch: true });

const strip = (page: Page) => page.getByRole("navigation", { name: "Marketing pages" }).getByRole("list");
/** How far the current link stands from both sides of the strip, less the fade on a side with more links past it. */
const room = (page: Page) => strip(page).evaluate((list) => {
  const row = list.getBoundingClientRect(), tab = list.querySelector('[aria-current="page"]')!.getBoundingClientRect(), left = list.scrollLeft;
  return Math.min(tab.left - row.left - (left > 1 ? 16 : 0), row.right - tab.right - (list.scrollWidth - list.clientWidth - left > 1 ? 32 : 0));
});
const width = (page: Page) => strip(page).evaluate((list) => list.scrollWidth);

async function openBeforeTheFont(page: Page, section: string) {
  let arrive = () => {};
  const held = new Promise<void>((resolve) => { arrive = resolve; });
  await page.route(/\.woff2/, async (route) => { await held; await route.continue(); });
  await page.goto(`/tests/browser/marketing-nav.html?layout&path=/admin/marketing/${section}`);
  await expect.poll(() => room(page)).toBeGreaterThanOrEqual(-1);
  const narrow = await width(page);
  return async () => { arrive(); await expect.poll(() => width(page)).toBeGreaterThan(narrow); };
}

for (const section of ["campaigns", "affiliates"]) {
  test(`${section}: the current link is still in view after the web font made the links wider`, async ({ page }) => {
    const fontArrives = await openBeforeTheFont(page, section);
    await fontArrives();
    await expect.poll(() => room(page)).toBeGreaterThanOrEqual(-1);
  });
}

test("a strip somebody scrolled stays where they left it when the web font arrives", async ({ page }) => {
  const fontArrives = await openBeforeTheFont(page, "affiliates");
  await strip(page).evaluate((list) => { list.scrollLeft = 40; });
  await fontArrives();
  await page.waitForTimeout(300);
  expect(await strip(page).evaluate((list) => list.scrollLeft)).toBe(40);
});
