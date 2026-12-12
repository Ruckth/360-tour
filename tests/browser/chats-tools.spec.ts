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
async function openTool(page: Page, item: string) {
  await moreButton(page).click();
  await page.getByRole("menuitem", { name: item, exact: true }).click();
}
/** Every mounted dialog, hidden ones included, by title. */
const mountedDialogs = (page: Page) =>
  page.locator('[role="dialog"]').evaluateAll((dialogs) => dialogs.map((el) => document.getElementById(el.getAttribute("aria-labelledby") ?? "")?.textContent ?? "?"));
/** Lets a request the spec just answered finish rendering, before checking that nothing changed. */
const settle = (page: Page) => page.evaluate(() => new Promise((done) => setTimeout(done, 150)));
/** Answers the Start SMS request the fixture is holding. */
const finishStart = (page: Page, outcome: "resolve" | "reject") =>
  page.evaluate((outcome) => (window as unknown as { fixtureSmsStart: Record<string, () => void> }).fixtureSmsStart[outcome]!(), outcome);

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
        await openTool(page, item);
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

test("Start SMS opens the new chat and closes SMS", async ({ page }) => {
  await open(page);
  await openTool(page, "SMS follow-up");
  await page.getByRole("dialog", { name: "SMS pilot follow-ups" }).getByRole("button", { name: "Start SMS" }).click();
  await finishStart(page, "resolve");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Selected chat" }).getByRole("heading", { name: "Marta Silva", exact: true })).toBeVisible();
});

test("Start SMS finishing after SMS was closed leaves the next dialog and the open chat alone", async ({ page }) => {
  await open(page);
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /session=chat-anna/);
  await openTool(page, "SMS follow-up");
  const start = page.getByRole("dialog", { name: "SMS pilot follow-ups" }).getByRole("button", { name: "Start SMS" });
  await start.click();
  await expect(start).toBeDisabled();
  await page.keyboard.press("Escape");
  await openTool(page, "Chat quality");
  await expect(page.getByRole("dialog", { name: "Chat quality" })).toContainText("Automated answers");

  await finishStart(page, "resolve");
  await settle(page);
  expect(await mountedDialogs(page)).toEqual(["Chat quality"]);
  expect(await focusInside(page, "Chat quality")).toBe(true);
  await expect(page.locator("body")).toHaveAttribute("data-navigation", /session=chat-anna/);
});

for (const when of ["before", "after"] as const) {
  test(`Start SMS failing ${when} SMS is reopened shows no old alert and frees its buttons`, async ({ page }) => {
    await open(page);
    await openTool(page, "SMS follow-up");
    const sms = page.getByRole("dialog", { name: "SMS pilot follow-ups" });
    await sms.getByRole("textbox", { name: "Search consented SMS contacts" }).fill("Hana");
    await sms.getByRole("button", { name: "Start SMS" }).click();
    await page.keyboard.press("Escape");
    if (when === "before") await finishStart(page, "reject");
    await openTool(page, "SMS follow-up");
    if (when === "after") {
      await expect(sms.getByRole("button", { name: "Start SMS" })).toBeDisabled();
      await finishStart(page, "reject");
    }
    await settle(page);
    await expect(sms.getByRole("alert")).toHaveCount(0);
    await expect(sms.getByRole("button", { name: "Start SMS" })).toBeEnabled();
    // Draft fields and filters stay from one opening to the next.
    await expect(sms.getByRole("textbox", { name: "Search consented SMS contacts" })).toHaveValue("Hana");
  });
}

// A ⋯ dialog stays on top when the window crosses lg; the phone chat dialog waits for it to close.
for (const opener of ["SMS from ⋯", "Shortcuts from ?"] as const) {
  test(`narrowing to a phone with ${opener} open keeps it; closing it opens the chat with focus`, async ({ page }) => {
    await open(page);
    const pane = page.getByRole("region", { name: "Selected chat" });
    await expect(pane.getByRole("heading", { name: "Anna Müller", exact: true })).toBeVisible();
    await pane.getByRole("textbox").first().fill("A draft for Anna");
    let focused;
    if (opener === "SMS from ⋯") {
      await openTool(page, "SMS follow-up");
      focused = page.getByRole("dialog", { name: "SMS pilot follow-ups" }).getByRole("textbox", { name: "Search consented SMS contacts" });
      await focused.fill("Hana");
    } else {
      await chatList(page).locator('[data-session-id="chat-anna"] > button:first-child').focus();
      await page.keyboard.press("?");
      focused = page.getByRole("dialog", { name: "Keyboard shortcuts" }).getByRole("button", { name: "Close" });
      await focused.focus();
    }
    const title = opener === "SMS from ⋯" ? "SMS pilot follow-ups" : "Keyboard shortcuts";
    await expect(focused).toBeFocused();

    await page.setViewportSize(PHONE);
    await settle(page);
    expect(await mountedDialogs(page)).toEqual([title]);
    await expect(focused).toBeFocused();

    await page.keyboard.press("Escape");
    const chat = page.getByTestId("admin-chat-detail-dialog");
    await expect(chat).toBeVisible();
    expect(await mountedDialogs(page)).toEqual(["Chat details for Anna Müller"]);
    await expect.poll(() => chat.evaluate((el) => el.contains(document.activeElement))).toBe(true);
    await expect(chat.getByRole("textbox").first()).toHaveValue("A draft for Anna");
  });
}

test("widening to desktop with SMS open keeps it; closing it gives focus back to ⋯", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page);
  await openTool(page, "SMS follow-up");
  const search = page.getByRole("dialog", { name: "SMS pilot follow-ups" }).getByRole("textbox", { name: "Search consented SMS contacts" });
  await search.fill("Hana");

  await page.setViewportSize(DESKTOP);
  await settle(page);
  expect(await mountedDialogs(page)).toEqual(["SMS pilot follow-ups"]);
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("Hana");

  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(await mountedDialogs(page)).toEqual([]);
  await expect(moreButton(page)).toBeFocused();
});

test("on a phone, a chat opened from the queue gives focus back to its row after Back and after Escape", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await open(page);
  // Closing goes back in history. The fixture router keeps none, so record its pushes and let
  // history.back() return to the previous entry, as the app's router does.
  await page.evaluate(() => {
    type Router = { push: (href: string, options?: object) => Promise<void>; replace: (href: string, options?: object) => Promise<void> };
    const router = (window as unknown as { fixtureRouter: Router }).fixtureRouter;
    const entries: string[] = [];
    const push = router.push;
    router.push = (href, options) => {
      entries.push(document.body.dataset.navigation ?? `/admin/chats${location.search}`);
      return push(href, options);
    };
    history.back = () => {
      const previous = entries.pop();
      if (previous) void router.replace(previous);
    };
  });
  const chat = page.getByTestId("admin-chat-detail-dialog");
  for (const [id, close] of [["chat-somchai", "Back"], ["chat-anna", "Escape"]] as const) {
    const row = chatList(page).locator(`[data-session-id="${id}"] > button:first-child`);
    await row.click();
    await expect(chat).toBeVisible();
    if (close === "Back") await chat.getByRole("button", { name: "Back to chats" }).click();
    else await page.keyboard.press("Escape");
    await expect(chat).toBeHidden();
    await expect(row).toBeFocused();
  }
});
