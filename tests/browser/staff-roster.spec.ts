import { expect, test, type Page } from "@playwright/test";

/* The phone roster on fixture data (staff-roster-fixture.tsx): no week's dates or staff names may widen the page. */
async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/staff-roster.html${query}`);
  await expect(page.getByRole("group", { name: "Day to edit" }).getByRole("button")).toHaveCount(7);
}
async function expectNoHorizontalPan(page: Page) {
  const overflow = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    body: document.body.scrollWidth - window.innerWidth,
  }));
  expect(overflow).toEqual({ page: 0, body: 0 });
}
async function expectBothViewsFit(page: Page) {
  await expectNoHorizontalPan(page);
  await page.getByRole("group", { name: "Roster view" }).getByRole("button", { name: "Week", exact: true }).click();
  await expect(page.getByRole("grid")).toBeVisible();
  await expectNoHorizontalPan(page);
}

// Weeks outside the current year, so labels always carry the year: single-digit days, two-digit days
// (D24 first failed on 8–14 Mar 2027), across two months and across two years.
const WEEKS = ["2099-03-02", "2099-03-09", "2099-03-30", "2099-12-28"];

for (const touch of [false, true]) {
  for (const width of [390, 320]) {
    test.describe(`${touch ? "touch " : ""}${width}px`, () => {
      test.use({ viewport: { width, height: 844 }, hasTouch: touch });

      for (const week of WEEKS) {
        test(`the week of ${week} stays within the screen`, async ({ page }) => {
          await open(page, `?date=${week}`);
          await expectBothViewsFit(page);
        });
      }

      test("a long staff name truncates instead of widening the day picker", async ({ page }) => {
        await open(page, "?date=2099-03-09&longName=1");
        await expectBothViewsFit(page);
      });
    });
  }
}

test.describe("touch week controls", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("keep 44px targets and the whole week label", async ({ page }) => {
    await open(page, "?date=2099-03-09");
    for (const name of ["Previous week", "Next week", /^Week of /]) {
      const box = (await page.getByRole("button", { name }).boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByRole("button", { name: /^Week of / })).toHaveText("9 – 15 Mar 2099");
  });
});
