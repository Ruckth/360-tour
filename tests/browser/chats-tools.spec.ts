import { expect, test, type Page } from "@playwright/test";

/*
 * L6 · The Chats header: "Chats" and one ⋯ menu with Chat quality, SMS follow-up and Shortcuts.
 * The dialogs are siblings the page controls, so they outlive the menu that opened them, and focus
 * goes back to ⋯ when they close. The list keeps its 22rem column; phones keep the chat dialog.
 */
const DESKTOP = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const TOOLS = [
  { item: "Chat quality", dialog: "Chat quality", shows: "Automated answers" },
  { item: "SMS follow-up", dialog: "SMS pilot follow-ups", shows: "Consented contacts" },
  { item: "Shortcuts", dialog: "Keyboard shortcuts", shows: "Next chat" },
] as const;

test.use({ viewport: DESKTOP });

let pageErrors: string[] = [];
test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
});
test.afterEach(() => expect(pageErrors).toEqual([]));

async function open(page: Page) {
  await page.goto("/tests/browser/chats.html?path=/admin/chats");
  await page.locator("[data-fixture-ready]").waitFor();
}
const chatList = (page: Page) => page.getByRole("complementary", { name: "Chat list" });
const moreButton = (page: Page) => chatList(page).getByRole("button", { name: "More chat tools", exact: true });
const focusInside = (page: Page, name: string) =>
  page.getByRole("dialog", { name, exact: true }).evaluate((dialog) => dialog.contains(document.activeElement));

/** How far the list and anything in it reach past the list's own right edge, in px. */
const listSpill = (page: Page) =>
  chatList(page).evaluate((aside) => {
    const edge = aside.getBoundingClientRect().right;
    const rows = [aside.querySelector("h2")!.parentElement!, ...aside.querySelectorAll("[data-session-id]")];
    return {
      width: Math.round(aside.getBoundingClientRect().width),
      scroll: aside.scrollWidth - aside.clientWidth,
      spill: Math.max(0, ...rows.map((row) => Math.round(row.getBoundingClientRect().right - edge))),
    };
  });

test("each ⋯ item opens its dialog; Escape closes it, focus returns to ⋯ and it opens again", async ({ page }) => {
  await open(page);
  const more = moreButton(page);
  for (const { item, dialog, shows } of TOOLS) {
    // First by pointer, then by keyboard from ⋯, where the first close left focus.
    for (const via of ["pointer", "keyboard"] as const) {
      if (via === "pointer") {
        await more.click();
        await page.getByRole("menuitem", { name: item, exact: true }).click();
      } else {
        await expect(more).toBeFocused();
        await page.keyboard.press("Enter");
        await page.getByRole("menuitem", { name: item, exact: true }).press("Enter");
      }
      await expect(page.getByRole("dialog", { name: dialog, exact: true })).toContainText(shows);
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect.poll(() => focusInside(page, dialog)).toBe(true);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await expect(more).toBeFocused();
    }
  }
});

test("? still opens Shortcuts and gives focus back to where it was", async ({ page }) => {
  await open(page);
  const row = chatList(page).locator("[data-session-id] > button").first();
  await row.focus();
  await page.keyboard.press("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(row).toBeFocused();
});

test("on touch, ⋯ leaves out Shortcuts", async ({ browser }) => {
  const context = await browser.newContext({ viewport: PHONE, hasTouch: true });
  const page = await context.newPage();
  await open(page);
  await moreButton(page).click();
  await expect(page.getByRole("menu", { name: "More chat tools" }).getByRole("menuitem")).toHaveText(["Chat quality", "SMS follow-up"]);
  await context.close();
});

test("1280 → 390 → 1280: the list stays in its column and phones open the chat in a dialog", async ({ page }) => {
  await open(page);
  const pane = page.getByRole("region", { name: "Selected chat" });
  const chat = page.getByTestId("admin-chat-detail-dialog");
  // Desktop opens the newest chat beside the list.
  await expect(pane.getByRole("heading", { name: "Anna Müller", exact: true })).toBeVisible();
  expect(await listSpill(page)).toEqual({ width: 352, scroll: 0, spill: 0 });

  // On a phone the open chat moves into its dialog; Back shows the queue.
  await page.setViewportSize(PHONE);
  await expect(chat).toBeVisible();
  await chat.getByRole("button", { name: "Back to chats" }).click();
  await expect(chat).toBeHidden();
  await expect(page.getByRole("heading", { name: "Chats", level: 2, exact: true })).toBeVisible();
  expect(await listSpill(page)).toMatchObject({ scroll: 0, spill: 0 });
  // ⋯ still opens its dialogs at phone width and takes focus back.
  await moreButton(page).click();
  await page.getByRole("menuitem", { name: "SMS follow-up", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "SMS pilot follow-ups" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(moreButton(page)).toBeFocused();
  // A chat opened from the queue opens in the dialog. (Closing it goes back in history, which the
  // fixture's router doesn't record, so this spec closes the dialog by widening the window instead.)
  await chatList(page).getByRole("button", { name: /^Website · Anna Müller/ }).click();
  await expect(chat).toBeVisible();

  // Back on desktop the open chat returns to the pane beside the list.
  await page.setViewportSize(DESKTOP);
  await expect(chat).toBeHidden();
  await expect(pane.getByRole("heading", { name: "Anna Müller", exact: true })).toBeVisible();
  expect(await listSpill(page)).toEqual({ width: 352, scroll: 0, spill: 0 });
});
