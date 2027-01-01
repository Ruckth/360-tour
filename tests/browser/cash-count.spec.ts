import { expect, test, type Page } from "@playwright/test";

/* The end-of-day count as a cashier and a manager see it (cash-count-fixture.tsx). */
test.use({ timezoneId: "Asia/Bangkok" });
const SIZES = { phone: { width: 390, height: 844 }, tablet: { width: 820, height: 1180 }, computer: { width: 1440, height: 900 } };
const shots = process.env.CASH_COUNT_SHOTS;
const EVENING = "2026-12-27T21:05:00+07:00";
const open = async (page: Page, query = "", at = EVENING) => {
  await page.clock.setFixedTime(new Date(at));
  await page.goto(`/tests/browser/cash-count.html?path=/admin/cash-count&${query}`);
};
const count = (page: Page) => page.getByRole("form", { name: "Count the drawer" });
const drawer = (page: Page) => page.getByLabel("Cash in the drawer");

for (const [size, viewport] of Object.entries(SIZES)) test.describe(size, () => {
  test.use({ viewport, hasTouch: size !== "computer" });

  /** Nothing scrolls sideways or is cut off and, on a phone, everything is big enough for a finger. */
  const look = async (page: Page, name: string) => {
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    expect(await page.locator("main dd, main dt, main li, main h2").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent))).toEqual([]);
    if (size === "phone") expect(await page.locator("main").locator("button:visible, a:visible, input:visible:not([aria-hidden=true])").evaluateAll((all) =>
      all.filter((one) => (one.parentElement!.matches("form div.flex") ? one.parentElement! : one).getBoundingClientRect().height < 43.5).map((one) => `${one.textContent || one.id} ${Math.round(one.getBoundingClientRect().height)}`))).toEqual([]);
    if (!shots) return;
    for (const colorScheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme });
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), colorScheme === "dark");
      await page.screenshot({ path: `${shots}/count-${name}-${size}-${colorScheme}.png`, fullPage: true, animations: "disabled" });
    }
    await page.emulateMedia({ colorScheme: "light" });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
  };

  test("a cashier counts first, then sees what should have been there", async ({ page }) => {
    await open(page);
    await expect(page.getByRole("heading", { name: "End-of-day count" })).toBeVisible();
    await expect(page.getByLabel("Change that was in it at the start of the day")).toHaveValue("1000");
    await expect(page.getByText("What the count on Sat 26 Dec left.")).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Expected");
    await expect(page.getByRole("main")).not.toContainText("PromptPay");
    await look(page, "1-empty");

    await drawer(page).fill("12,340");
    await page.getByRole("button", { name: "Save the count" }).click();
    // 1,000 at the start + 11,750 in - 250 back.
    await expect(page.getByRole("heading", { name: "฿160 short" })).toBeFocused();
    await expect(page.getByRole("region", { name: "Count" })).toContainText(/Counted.*฿12,340.*Expected.*฿12,500/);
    await expect(page.getByRole("region", { name: "Compare with the bank and the card machine" })).toContainText(/PromptPay.*฿23,400.*Card.*฿46,950.50.*Transfer.*฿12,000/);
    await page.getByLabel("Note").fill("Two bills of 80 paid from the drawer for ice");
    await page.getByLabel("Left in the drawer for the next day").fill("1000");
    await page.getByRole("button", { name: "Save the note" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event("fixture-late-sale")));
    await expect(page.getByText("Cash: ฿300 more in, ฿50 more given back")).toBeVisible();
    await expect(page.getByRole("heading", { name: "฿160 short" })).toBeVisible();
    await look(page, "2-counted");

    await page.getByRole("button", { name: "Count again" }).click();
    await drawer(page).fill("12750");
    await page.getByRole("button", { name: "Save the count" }).click();
    await expect(page.getByRole("heading", { name: "Nothing missing" })).toBeFocused();
    await expect(page.getByRole("region", { name: "Corrected counts" })).toContainText("฿12,340 counted, ฿12,500 expected: ฿160 short");
    await look(page, "3-again");
  });

  test("a manager sees what is expected before anybody counted, and goes to another day", async ({ page }) => {
    await open(page, "role=manager");
    await expect(page.getByText("Expected in the drawer: ฿12,500")).toBeVisible();
    await look(page, "4-manager");
    await page.getByRole("button", { name: /^Day: Sun 27 Dec/ }).click();
    await page.getByRole("button", { name: /26 December|December 26/ }).click();
    await expect(page.getByRole("heading", { name: "Nothing missing" })).toBeVisible();
    await expect(page.getByText("Rest to the bank")).toBeVisible();
  });
});

test("a colleague's count stays closed until this cashier counted too", async ({ page }) => {
  await open(page, "seen=1");
  await expect(page.getByText("Mint counted at 20:05. Your count corrects it; both stay.")).toBeVisible();
  await expect(page.getByRole("main")).not.toContainText("12,340");
});

test("says what to type, and asks before typed amounts are lost", async ({ page }) => {
  await open(page, "role=manager");
  await drawer(page).fill("12.345");
  await page.getByRole("button", { name: "Save the count" }).click();
  await expect(count(page).getByRole("alert")).toHaveText("Type the amount in baht, for example 1250 or 1250.50.");
  await expect(drawer(page)).toBeFocused();
  await page.getByRole("button", { name: /^Day: Sun 27 Dec/ }).click();
  await page.getByRole("button", { name: /26 December|December 26/ }).click();
  await page.getByRole("alertdialog").or(page.getByRole("dialog")).getByRole("button", { name: /keep|stay/i }).click();
  await expect(drawer(page)).toHaveValue("12.345");
});

const LATE = "It is past midnight. This count is for Thu 31 Dec 2026: leave out cash taken after midnight.";
for (const role of ["till", "manager"]) test(`${role}: saves the evening's count after midnight, and it stays on screen`, async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-31T23:59:30+07:00") });
  await page.goto(`/tests/browser/cash-count.html?path=/admin/cash-count&role=${role}`);
  await drawer(page).fill("9000");
  await expect(page.getByText("It is past midnight")).toHaveCount(0);
  await page.clock.runFor(60_000);
  await expect(page.getByText(LATE)).toBeVisible();
  await page.getByRole("button", { name: "Save the count" }).click();
  // 1,000 at the start + 11,750 in - 250 back.
  await expect(page.getByRole("heading", { name: "฿3,500 short" })).toBeFocused();
  await expect(page.getByText("Thu 31 Dec 2026", { exact: true })).toBeVisible();
  await page.getByLabel("Note").fill("Counted late");
  await page.getByRole("button", { name: "Save the note" }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Note")).toHaveValue("Counted late");
});

test("a cashier's page is the evening before until 06:00, then the new day; what was typed stays and is a manager's", async ({ page }) => {
  await page.clock.install({ time: new Date("2027-01-01T05:58:30+07:00") });
  await page.goto("/tests/browser/cash-count.html?path=/admin/cash-count");
  await expect(page.getByText(LATE)).toBeVisible();
  await drawer(page).fill("9000");
  await page.clock.runFor(120_000);
  await page.getByRole("button", { name: "Save the count" }).click();
  await expect(count(page).getByRole("alert")).toHaveText("That day is over. A manager can still count it.");
  await expect(drawer(page)).toHaveValue("9000");
  await drawer(page).fill("");
  await expect(page.getByText("Fri 1 Jan", { exact: true })).toBeVisible();
  await expect(page.getByText("It is past midnight")).toHaveCount(0);
});
