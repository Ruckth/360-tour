import { expect, test, type Page } from "@playwright/test";

/*
 * Marketing where staff already are (brief D): each fixture `?scenario=` opens straight on its state,
 * on a desktop and a 390px phone. Clicks, as staff count them:
 *   send a coupon in a chat reply   before 7 (Marketing, Coupons, find it, copy, back to Chats, find the chat, paste)
 *                                   → 2: Insert › Coupon… › SONGKRAN15 (hover opens Coupon… with a mouse; 3 taps on a phone)
 *   ask for a Google review         before ✕ (no link anywhere at the desk) → 1: Copy review link on To chase
 *   find a coupon from anywhere     before 3+ (Marketing, Coupons, search) → 2: type in sidebar search, open the result
 */
const DESKTOP = { width: 1280, height: 800 } as const;
const PHONE = { width: 390, height: 844 } as const;

test.use({ permissions: ["clipboard-read", "clipboard-write"] });

let pageErrors: string[] = [];
test.beforeEach(({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
});
test.afterEach(() => expect(pageErrors).toEqual([]));

/** Opens a fixture page on a scenario and, when it plays steps (opens a menu, types), waits for them. */
async function scenario(page: Page, path: string, { plays = true } = {}) {
  await page.goto(`/tests/browser/${path}`);
  await page.locator("[data-fixture-ready]").first().waitFor({ state: "attached" });
  if (!plays) return;
  await page.waitForFunction(() => "scenarioReady" in document.body.dataset || "scenarioError" in document.body.dataset);
  expect(await page.evaluate(() => document.body.dataset.scenarioError ?? null)).toBeNull();
}
const fits = (page: Page, width: number) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
const sentCalls = (page: Page) => page.evaluate(() => (window as unknown as { fixtureCalls: Array<[string, unknown]> }).fixtureCalls.map(([name]) => name));

// On a phone the chat is a modal dialog, which turns off pointer events on <body>: the Insert menu
// and its submenus mount inside it. Real taps (no force, no dispatchEvent), so a menu that only looks
// open fails here.
test.describe("phone, real taps", () => {
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });
  const chat = "chats.html?path=/admin/chats&session=chat-ploy&scenario=reply-taps";
  const box = (page: Page) => page.locator("#admin-reply-desktop, #admin-reply-mobile").locator("visible=true");

  test("Insert › Coupon… › SONGKRAN15 adds the code and its link to the reply", async ({ page }) => {
    await scenario(page, chat, { plays: false });
    await page.getByTestId("reply-insert").tap();
    await page.getByRole("menuitem", { name: /Coupon…/ }).tap();
    await page.getByRole("menuitem", { name: /SONGKRAN15/ }).tap();
    await expect(box(page)).toHaveValue(/SONGKRAN15 https?:\/\/[^/]+\/songkran$/);
    await expect(page.getByTestId("reply-insert-note")).toContainText("Added SONGKRAN15");
    await expect(page.getByTestId("reply-insert-menu")).toHaveCount(0);
    expect(await sentCalls(page)).not.toContain("messaging/adminChat:sendReply");
    await fits(page, PHONE.width);
  });

  test("Insert › Answer… › a fact goes after what was typed, ready to edit", async ({ page }) => {
    await scenario(page, chat, { plays: false });
    await box(page).fill("Hi Ploy! ");
    await page.getByTestId("reply-insert").tap();
    await page.getByRole("menuitem", { name: "Answer…" }).tap();
    const picker = page.getByRole("dialog", { name: "Answer" });
    await picker.getByRole("searchbox", { name: "Search approved facts" }).fill("warm");
    await expect(picker.getByRole("button", { name: /Breakfast/ })).toHaveCount(0);
    await fits(page, PHONE.width);
    await picker.getByRole("button", { name: /Pool heating/ }).tap();
    await expect(picker).toHaveCount(0);
    await expect(box(page)).toHaveValue("Hi Ploy! The pool is heated from November to February.");
    await expect(box(page)).toBeFocused();
    expect(await sentCalls(page)).not.toContain("messaging/adminChat:sendReply");
  });

  test("Insert › Tracked link… › /line-menu adds the link to the reply", async ({ page }) => {
    await scenario(page, chat, { plays: false });
    await page.getByTestId("reply-insert").tap();
    await page.getByRole("menuitem", { name: /Tracked link…/ }).tap();
    await page.getByRole("menuitem", { name: /\/line-menu/ }).tap();
    await expect(box(page)).toHaveValue(/^https?:\/\/[^/]+\/line-menu$/);
    await expect(page.getByTestId("reply-insert-note")).toContainText("Added /line-menu");
    await fits(page, PHONE.width);
  });
});

for (const [device, viewport] of [["desktop", DESKTOP], ["phone", PHONE]] as const) {
  // Phones open a chat by its id; the desktop opens the newest (Ploy's) on its own.
  const chat = (name: string) => `chats.html?path=/admin/chats&scenario=${name}${device === "phone" ? "&session=chat-ploy" : ""}`;

  test.describe(device, () => {
    test.use({ viewport });

    test("the reply box's Insert menu lists coupons a guest can use, with their link", async ({ page }) => {
      await scenario(page, chat("reply-insert-menu"));
      const menu = page.getByTestId("reply-insert-menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /Coupon…/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /Tracked link…/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /Google review link/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /SONGKRAN15/ })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: /WELCOME500.*code only/ })).toBeVisible();
      await fits(page, viewport.width);
    });

    test("Tracked link… puts this chat's LINE links first", async ({ page }) => {
      await scenario(page, chat("reply-link-menu"));
      await expect(page.getByText("For LINE", { exact: true })).toBeVisible();
      const links = await page.getByRole("menuitem").filter({ hasText: /^\// }).allTextContents();
      expect(links.slice(0, 2).every((text) => /\/(songkran|line-menu)/.test(text))).toBe(true);
      await fits(page, viewport.width);
    });

    test("a picked coupon is added to the reply at the cursor and never sent", async ({ page }) => {
      await scenario(page, chat("reply-coupon-inserted"));
      const box = page.locator("#admin-reply-desktop, #admin-reply-mobile").first();
      await expect(box).toHaveValue(/^Yes! Book by 16 April with this code for 15% off: SONGKRAN15 https?:\/\/[^/]+\/songkran$/);
      await expect(page.getByTestId("reply-insert-note")).toContainText("Added SONGKRAN15");
      await expect(box).toBeFocused();
      // The reply box's gold edge fades once (0.8s) and stays faded.
      const flash = page.getByTestId("reply-insert-flash");
      await expect(flash).toBeAttached();
      await expect.poll(() => flash.evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(0);
      expect(await sentCalls(page)).not.toContain("messaging/adminChat:sendReply");
      await fits(page, viewport.width);
    });

    test("with reduced motion the coupon goes in with no flash", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await scenario(page, chat("reply-coupon-inserted"));
      const box = page.locator("#admin-reply-desktop, #admin-reply-mobile").first();
      await expect(box).toHaveValue(/SONGKRAN15 https?:\/\/[^/]+\/songkran$/);
      await expect(page.getByTestId("reply-insert-note")).toContainText("Added SONGKRAN15");
      await expect(page.getByTestId("reply-insert-flash")).toHaveCount(0);
    });

    test("To chase copies the review link and an offer's link in one click", async ({ page }) => {
      await scenario(page, "customer-profile.html?scenario=chase-review", { plays: false });
      const review = page.getByTestId("chase-copy-review");
      await expect(review).toBeVisible();
      await review.click();
      await expect(page.getByText("Review link copied. Paste it in your message.")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("https://g.page/r/CaUrAlIsCoVe/review");
      await expect(page.getByTestId("chase-copy-offer")).toBeVisible();
      await fits(page, viewport.width);
    });

    test("Copy offer link lists only coupons with a live link", async ({ page }) => {
      await scenario(page, "customer-profile.html?scenario=chase-offer");
      const menu = page.getByTestId("chase-offer-menu");
      await expect(menu).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /SONGKRAN15/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /COMEBACK10/ })).toBeVisible();
      await expect(menu.getByRole("menuitem", { name: /WELCOME500/ })).toHaveCount(0);
      await menu.getByRole("menuitem", { name: /COMEBACK10/ }).click();
      await expect(page.getByText("COMEBACK10 link copied. Paste it in your message.")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:\/\/[^/]+\/welcome-back$/);
      await fits(page, viewport.width);
    });

    test("the coupon copied on one To chase row is one tap on the next, and can be changed", async ({ page }) => {
      await scenario(page, "customer-profile.html?scenario=chase-two", { plays: false });
      const birthday = page.getByRole("button", { name: /^Copy offer link for/ }).first();
      await birthday.click();
      await page.getByTestId("chase-offer-menu").getByRole("menuitem", { name: /COMEBACK10/ }).click();
      // Both offer rows now name it; one tap copies it, the arrow picks another.
      const again = page.getByTestId("chase-copy-last");
      await expect(again).toHaveCount(2);
      await page.evaluate(() => navigator.clipboard.writeText(""));
      await again.nth(1).click();
      await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/\/welcome-back$/);
      await page.getByRole("button", { name: /^Another offer for/ }).first().click();
      await page.getByTestId("chase-offer-menu").getByRole("menuitem", { name: /SONGKRAN15/ }).click();
      await expect(again.first()).toHaveText(/Copy SONGKRAN15 link/);
      await fits(page, viewport.width);
    });

    test("Invites shows the guest's own link with Copy and QR", async ({ page }) => {
      await scenario(page, "customer-profile.html?scenario=invites", { plays: false });
      const share = page.getByTestId("invite-share");
      await expect(share).toContainText("/i/NICHA7K");
      await share.getByRole("button", { name: "Copy", exact: true }).click();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:\/\/[^/]+\/i\/NICHA7K$/);
      await expect(share.getByRole("button", { name: /^Show QR code/ })).toBeVisible();
      await fits(page, viewport.width);
    });

    test("the invite QR opens in a dialog to show or save", async ({ page }) => {
      await scenario(page, "customer-profile.html?scenario=invite-qr");
      const dialog = page.getByRole("dialog", { name: /invite QR/ });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole("img", { name: /QR code for/ })).toBeVisible();
      await expect(dialog.getByRole("button", { name: /Save PNG/ })).toBeVisible();
      await expect(dialog).toBeInViewport({ ratio: 1 });
    });

    test("sidebar search finds a coupon and offers New coupon and New link", async ({ page }) => {
      await scenario(page, "admin-shell.html?role=owner&path=/admin/chats&pending=0&scenario=marketing-search");
      const coupon = page.getByRole("link", { name: /NEWYEAR27/ });
      await expect(coupon).toBeVisible();
      await expect(coupon).toHaveAttribute("href", /\/admin\/marketing\/coupons\/fxcpn000010$/);
      await expect(page.getByRole("link", { name: /NEWYEAR26.*Archived/ })).toBeVisible();
      await expect(page.getByRole("link", { name: /\/new-year/ })).toHaveAttribute("href", "/admin/marketing/links?q=new-year");
      await expect(page.getByRole("link", { name: /New Year 2027/ })).toHaveAttribute("href", "/admin/marketing/dashboard?breakdown=campaign&campaign=fxcmp000010");
      await expect(page.getByRole("link", { name: "New coupon", exact: true })).toHaveAttribute("href", "/admin/marketing/coupons/new");
      await expect(page.getByRole("link", { name: "New link", exact: true })).toHaveAttribute("href", "/admin/marketing/links?new=1");
    });

    test("Today lists the referrals and coupons that wait, each with its link", async ({ page }) => {
      await scenario(page, "admin-rows.html?part=today&scenario=today-marketing", { plays: false });
      const line = page.getByRole("region", { name: "Waiting for you" });
      await expect(line).toBeVisible();
      await expect(line.getByRole("link", { name: "2 referrals to decide" })).toHaveAttribute("href", "/admin/marketing/affiliates?tab=review");
      await expect(line.getByRole("link", { name: "1 coupon ends within 2 days" })).toHaveAttribute("href", "/admin/marketing/coupons");
      await fits(page, viewport.width);
    });
  });
}

test("Today says nothing of marketing when nothing needs a look", async ({ page }) => {
  await page.goto("/tests/browser/admin-rows.html?part=today");
  await page.locator("[data-fixture-ready]").waitFor({ state: "attached" });
  await expect(page.getByText("Ken Tanaka").first()).toBeVisible();
  await expect(page.getByRole("link", { name: /referrals? to decide|coupons? ends?/ })).toHaveCount(0);
});
