import { expect, test, type Page } from "@playwright/test";

/*
 * Ask AI · the page on in-memory changes (ask-ai-fixture.tsx): the phone layout, focus after a new card, the
 * Tasks sheet's Escape, and Confirm then Undo with the keyboard alone. With chat=1 the AI chat is on: its phone
 * layout, tap targets, the composer above the tab bar, a reply with its card, quick replies and cards outside any chat.
 */
const PHONE = { width: 390, height: 844 };

async function open(page: Page, query = "") {
  // Resort midday, so "today", "Yesterday 23:48" and the other date forms never depend on when the suite runs.
  await page.clock.setFixedTime(new Date("2026-12-19T05:00:00Z"));
  await page.goto(`/tests/browser/ask-ai.html${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}

// The resort's own zone, whatever TZ the machine runs the suite in ("today" and "Yesterday" are read in the browser's zone).
test.use({ timezoneId: "Asia/Bangkok" });

const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

test.describe("phone", () => {
  test.use({ viewport: PHONE });

  for (const lang of ["en", "th"]) {
    test(`every card state fits 390 px without sideways scrolling (${lang})`, async ({ page }) => {
      await open(page, `?scenario=states&lang=${lang}`);
      expect(await page.locator('[role="group"][data-state]').count()).toBe(13);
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

  /** Every visible control on the page (or in the open sheet) shorter than 40 px. */
  const shortControls = (page: Page, scope = "body") => page.evaluate((selector) =>
    // The dialog's own X is the shared component's (44 px on any touch screen via pointer-coarse), so it is left out.
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);

  test("every control is at least 40 px tall on a phone: cards, Recent changes, an opened change and the Tasks sheet", async ({ page }) => {
    await open(page, "?scenario=states");
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "Recent changes" }).click();
    expect(await shortControls(page, "main")).toEqual([]);
    // "Show the undo" has a full touch target without making its row any taller than a plain one.
    const heights = await page.evaluate(() => {
      const row = (selector: string) => document.querySelector<HTMLElement>(selector)?.getBoundingClientRect().height ?? 0;
      const plain = [...document.querySelectorAll<HTMLElement>("section[aria-labelledby='ask-ai-recent-title'] li")].find((li) => !li.querySelector("button") && li.textContent?.includes("Expired"));
      return { undone: row("li[data-change='fx-undone']"), plain: plain?.getBoundingClientRect().height ?? 0 };
    });
    expect(heights.plain).toBeGreaterThan(0);
    expect(Math.abs(heights.undone - heights.plain)).toBeLessThanOrEqual(2);
    // "Show the undo" and its Back button.
    await page.getByRole("button", { name: "Show the undo" }).click();
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    expect(await shortControls(page, "main")).toEqual([]);
    await page.getByRole("button", { name: "Back" }).click();
    await expect(page.getByRole("button", { name: "Show the undo" })).toBeFocused();
    // The Tasks sheet: the list, then a task's form with its back arrow.
    await page.getByRole("button", { name: "Tasks", exact: true }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
    await page.getByRole("button", { name: /Resume waiting email/ }).click();
    expect(await shortControls(page, "[role=dialog]")).toEqual([]);
  });

  for (const [lang, width] of [["en", 390], ["th", 390], ["en", 320], ["th", 320]] as const) {
    test(`Recent changes rows with the longest dates and a long owner name keep every control on one line (${lang}, ${width} px)`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await open(page, `?scenario=long&lang=${lang}`);
      await page.getByRole("button", { name: lang === "en" ? "Recent changes" : "การเปลี่ยนแปลงล่าสุด" }).click();
      const rows = page.locator("section[aria-labelledby='ask-ai-recent-title'] li");
      expect(await rows.count()).toBeGreaterThanOrEqual(5);
      const report = await page.evaluate(() => {
        const list = document.querySelector("section[aria-labelledby='ask-ai-recent-title']")!;
        const problems: string[] = [];
        for (const li of list.querySelectorAll<HTMLElement>("li")) {
          const box = li.getBoundingClientRect();
          for (const el of li.querySelectorAll<HTMLElement>("button, span.rounded-full")) {
            const r = el.getBoundingClientRect();
            const label = el.getAttribute("aria-label") ?? el.textContent?.trim() ?? "";
            // One line: no taller than a 40 px control (a badge: its own one-line height).
            if (el.tagName === "BUTTON" && (r.height < 39.5 || r.height > 44)) problems.push(`${label} is ${Math.round(r.height)} px tall`);
            if (el.tagName !== "BUTTON" && r.height > 28) problems.push(`${label} wrapped (${Math.round(r.height)} px)`);
            if (r.right > box.right + 0.5 || r.left < box.left - 0.5) problems.push(`${label} leaves its row`);
          }
        }
        return problems;
      });
      expect(report).toEqual([]);
      expect(await overflow(page)).toBe(0);
      await expect(page.getByText(lang === "en" ? "Yesterday 23:48" : "เมื่อวาน 23:48").first()).toBeVisible();
    });
  }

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

test.describe("chat on a phone", () => {
  test.use({ viewport: PHONE });

  /** Every visible control in `scope` shorter than 40 px (the dialog's own X is the shared component's, left out). */
  const shortControls = (page: Page, scope = "main") => page.evaluate((selector) =>
    [...document.querySelectorAll<HTMLElement>(`${selector} button:not([data-slot="dialog-close"]), ${selector} a, ${selector} textarea[name="message"]`)]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 39.5)
      .map((el) => el.getAttribute("aria-label") ?? el.textContent?.trim()), scope);

  /** How far the composer's bottom edge reaches past the top of the phone tab bar (0 or less: it sits above it). */
  const composerOverTabBar = (page: Page) => page.evaluate(() => {
    const composer = document.querySelector<HTMLTextAreaElement>("textarea[name=message]")!.closest("form")!.getBoundingClientRect();
    const bar = document.querySelector("[data-fixture-tab-bar]")!.getBoundingClientRect();
    return composer.bottom - bar.top;
  });

  for (const lang of ["en", "th"]) {
    test(`a long chat fits 390 px, every control is at least 40 px, and the composer sits above the tab bar (${lang})`, async ({ page }) => {
      await open(page, `?chat=1&scenario=conversation&lang=${lang}`);
      await expect(page.locator("textarea[name=message]")).toBeVisible();
      await expect(page.locator('[role="group"][data-state]')).toHaveCount(1);
      expect(await overflow(page)).toBe(0);
      const wide = await page.evaluate(() => [...document.querySelectorAll("main li, main [data-state], main form")]
        .filter((el) => el.getBoundingClientRect().right > document.documentElement.clientWidth + 0.5).length);
      expect(wide).toBe(0);
      // The message box, Send, Tasks, the quick replies, Chats and New chat.
      expect(await shortControls(page)).toEqual([]);
      // The card sits right under the reply that names it.
      const card = await page.evaluate(() => {
        const items = [...document.querySelectorAll("main ol > li")];
        const reply = items.findIndex((li) => li.textContent?.includes("37 waiting emails"));
        return reply >= 0 && items[reply + 1]?.querySelector("[data-state]") !== null;
      });
      expect(card).toBe(true);
      // Pinned above the tab bar while the page scrolls, at the top and at the end.
      expect(await page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight)).toBe(true);
      expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);
      // The Chats list: both chats, full-size rows, inside the screen.
      await page.getByRole("button", { name: lang === "en" ? "Chats" : "รายการแชต" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog.locator("li")).toHaveCount(2);
      expect(await shortControls(page, "[role=dialog]")).toEqual([]);
      const box = (await dialog.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(PHONE.width);
      expect(await overflow(page)).toBe(0);
    });
  }

  test("a starter sends, the reply and its card arrive under it and are read out, and a quick reply keeps the keyboard in the box", async ({ page }) => {
    await open(page, "?chat=1");
    await expect(page.getByRole("button", { name: "Undo my last change" })).toBeVisible();
    expect(await shortControls(page)).toEqual([]);
    await page.getByRole("button", { name: "Resume the emails waiting after maintenance" }).click();
    await expect(page.locator("textarea[name=message]")).toBeFocused();
    await expect(page.locator('[role="status"][aria-label="Ask AI is replying…"]')).toBeVisible();
    const card = page.getByRole("group", { name: "Resume waiting email", exact: true });
    await expect(card).toBeVisible();
    await expect(page.locator('[aria-live="polite"]')).toHaveText("Ask AI: I prepared a card to resume the waiting emails. Check it, then press Confirm. New card: Resume waiting email");
    expect(await composerOverTabBar(page)).toBeLessThanOrEqual(0.5);

    await page.locator("textarea[name=message]").fill("Change the aloe gel SKU to ALOE-NEW");
    await page.keyboard.press("Enter");
    const choice = page.getByRole("button", { name: "Aloe gel 500 ml" });
    await expect(choice).toBeVisible();
    expect(await shortControls(page)).toEqual([]);
    await choice.click();
    await expect(page.locator("textarea[name=message]")).toBeFocused();
    await expect(page.locator("main ol > li").filter({ hasText: "Aloe gel 500 ml" })).toHaveCount(1);
    expect(await overflow(page)).toBe(0);
  });

  test("cards made outside any chat stay reachable above the conversation while they wait or run", async ({ page }) => {
    await open(page, "?chat=1&scenario=states");
    const outside = page.getByRole("region", { name: "Not in a chat" });
    await expect(outside).toBeVisible();
    // Two waiting and one running, from the Tasks menu before the chat was on.
    await expect(outside.locator("[data-state]")).toHaveCount(3);
    expect(await overflow(page)).toBe(0);
    expect(await shortControls(page)).toEqual([]);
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
