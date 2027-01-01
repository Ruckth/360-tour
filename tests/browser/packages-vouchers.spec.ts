import { expect, test } from "@playwright/test";

/* What guests still hold, on Packages & vouchers (packages-vouchers-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, computer: { width: 1440, height: 900 } };
const shots = process.env.STILL_OWED_SHOTS;

for (const [size, viewport] of Object.entries(SIZES)) test(`${size}: one bar in three parts, and nothing is cut off`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await page.clock.setFixedTime(new Date("2026-12-27T21:05:00+07:00"));
  await page.goto("/tests/browser/packages-vouchers.html");
  const owed = page.getByRole("region", { name: /^Still owed to guests/ });
  await expect(owed).toContainText("฿151,210.50");
  await expect(owed.getByRole("listitem")).toHaveText([
    /Gift vouchers.*฿18,450.*This month: sold ฿12,000 · used ฿3,550$/, /Package sessions.*117 sessions · ฿126,360.50.*sold ฿54,000 · used ฿22,680 · refunded ฿4,320$/, /Credit.*฿6,400.*sold ฿5,000 · used ฿1,600$/,
  ]);
  await expect(owed.locator("[data-slot=split-bar] > *")).toHaveCount(3);
  await expect(owed).toContainText("Goodwill, not counted above: ฿1,500 and 3 sessions");
  await expect(owed).toContainText("still hold ฿8,640");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(await owed.locator("li, p").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))).toEqual([]);
  if (!shots) return;
  for (const dark of [false, true]) {
    await page.evaluate((on) => document.documentElement.classList.toggle("dark", on), dark);
    await page.screenshot({ path: `${shots}/still-owed-${size}-${dark ? "dark" : "light"}.png`, fullPage: true, animations: "disabled" });
  }
});

test("says so when nothing is owed, when there is more, and shows nothing to who can't see amounts", async ({ page }) => {
  const owed = page.getByRole("region", { name: /^Still owed to guests/ });
  await page.goto("/tests/browser/packages-vouchers.html?owed=none");
  await expect(owed).toContainText("Nothing now.");
  await page.goto("/tests/browser/packages-vouchers.html?owed=more");
  await expect(owed).toContainText("At least ฿151,210.50");
  await page.goto("/tests/browser/packages-vouchers.html?owed=hidden");
  await expect(page.getByText("Expired, unused")).toBeVisible();
  await expect(owed).toHaveCount(0);
});

test("the package being typed shows how the till will share its price", async ({ page }) => {
  await page.goto("/tests/browser/packages-vouchers.html?packages=some");
  await page.getByRole("button", { name: "Change Gold Wellness" }).click();
  const split = page.getByTestId("package-split");
  await expect(split.getByRole("img")).toHaveAccessibleName("Gift voucher ฿500, Sessions ฿5,267.49, Products ฿1,132.51");
  await page.getByLabel("Price (฿)").fill("7900");
  await expect(split).toContainText("How the price is shared: ฿7,900.");
  await expect(split.getByRole("img")).toHaveAccessibleName("Gift voucher ฿500, Sessions ฿6,090.53, Products ฿1,309.47");
  // Half a part, or a number no package can hold: nothing to show, and the form stays.
  await page.getByLabel("How many").fill("99999999");
  await expect(split).toHaveCount(0);
  await page.getByLabel("How many").fill("1");
  await expect(split).toBeVisible();
});
