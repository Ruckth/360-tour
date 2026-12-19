import { expect, test, type Page } from "@playwright/test";

/*
 * Ask AI · the page on in-memory changes (ask-ai-fixture.tsx): the phone layout, focus after a new card, the
 * Tasks sheet's Escape, and Confirm then Undo with the keyboard alone.
 */
const PHONE = { width: 390, height: 844 };

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/ask-ai.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  for (const lang of ["en", "th"]) {
    test(`every card state fits 390 px without sideways scrolling (${lang})`, async ({ page }) => {
      await open(page, `?scenario=states&lang=${lang}`);
      expect(await page.locator('[role="group"][data-state]').count()).toBe(12);
      expect(await overflow(page)).toBe(0);
      // Each card and its rows stay inside the screen.
      const wide = await page.evaluate(() => [...document.querySelectorAll("[data-state]")].filter((card) => card.getBoundingClientRect().right > document.documentElement.clientWidth).length);
      expect(wide).toBe(0);
      // No value is clipped by its card: every row's content stays inside the row.
      const clipped = await page.evaluate(() => [...document.querySelectorAll("dd *")].filter((el) => el.getBoundingClientRect().right > (el.closest("dd")!.getBoundingClientRect().right + 1)).length);
      expect(clipped).toBe(0);
      await page.getByRole("button", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" }).click();
      await expect(page.getByRole("heading", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" })).toBeVisible();
      expect(await overflow(page)).toBe(0);
    });
  }

  test("buttons are at least 40 px tall on a phone", async ({ page }) => {
    await open(page, "?scenario=states");
    const short = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>("[data-state] button, main > div > div button")].filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5).map((el) => el.textContent?.trim()));
    expect(short).toEqual([]);
  });

  test("the Tasks menu is a bottom sheet that fits the screen", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Tasks" }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    const box = (await dialog.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
    expect(box.y + box.height).toBeLessThanOrEqual(PHONE.height);
    expect(await overflow(page)).toBe(0);
  });
});

test.describe("keyboard and focus", () => {
  test.use({ viewport: { width: 1180, height: 820 } });

  test("Escape closes the Tasks sheet and focus returns to the button that opened it", async ({ page }) => {
    await open(page);
    const tasks = page.getByRole("button", { name: "Tasks", exact: true });
    await tasks.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Tasks" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(tasks).toBeFocused();
  });

  test("a new card takes focus, and Confirm then Undo work from the keyboard alone", async ({ page }) => {
    await open(page, "?undo=1");
    await page.getByRole("button", { name: "Tasks", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: /Resume waiting email/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toContainText("restarts inbound emails");
    await page.getByRole("button", { name: "Prepare card" }).focus();
    await page.keyboard.press("Enter");

    // The new card holds focus; Tab reaches Edit, Cancel, then Confirm.
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await expect(card).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Edit" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");

    // The buttons give way to a focused receipt.
    const receipt = card.getByRole("status").filter({ hasText: "Confirmed" });
    await expect(receipt).toBeFocused();
    await expect(receipt).toHaveText(/Confirmed \d\d:\d\d by you/);

    // Undo prepares an undo card, which takes focus; Confirm undo marks the original undone.
    await page.getByRole("button", { name: "Undo", exact: true }).first().focus();
    await page.keyboard.press("Enter");
    const undoCard = page.getByRole("group", { name: /^Undo · Resume waiting email/ });
    await expect(undoCard).toBeFocused();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await expect(undoCard.getByRole("button", { name: "Confirm undo" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.locator('[data-state="undone"]')).toHaveCount(1);
  });

  test("Cancel with a reason keeps the reason on the card", async ({ page }) => {
    await open(page);
    await page.getByRole("button", { name: "Open Tasks" }).click();
    await page.getByRole("button", { name: /Resume waiting email/ }).click();
    await page.getByRole("button", { name: "Prepare card" }).click();
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await card.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(card.getByLabel("Reason (optional)")).toBeFocused();
    await page.keyboard.type("wrong day");
    await card.getByRole("button", { name: "Confirm cancel" }).click();
    await expect(card).toContainText("Reason: wrong day");
    await expect(card).toContainText("Nothing was run");
  });
});
