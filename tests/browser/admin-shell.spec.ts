import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectAtMostSentences } from "./helpers/sentence-budget";

/*
 * P1 · Shell and approvals, on the real admin frame (admin-shell-fixture.tsx). Taps are counted the
 * following the admin UX conventions (docs/guides/admin-ux.md):
 *   approve from Chats   before: 3 taps + a page change (Checkout, N approvals, Approve) → 2, same page
 *                        (3 on a phone, where Approvals sits in Menu: the admin has no top bar)
 *   Checkout on a phone  before: 2 taps (Menu, Checkout) → 1
 */
const IPAD = { width: 1180, height: 820 };
const PHONE = { width: 390, height: 844 };
const DRAFT = "Yes, 10:00 tomorrow works. Shall I book it?";

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/admin-shell.html${query}`);
  await heading(page).waitFor({ state: "attached" });
}

/** The page heading: for screen readers only, as the admin has no top bar. */
const heading = (page: Page) => page.locator("main h1");

/** Counts taps like the audit: one per click. */
function tapper() {
  const counter = { taps: 0, tap: async (target: Locator) => { await target.click(); counter.taps += 1; } };
  return counter;
}

/** Approvals: on the iPad rail, or in the phone's Menu (open it first, with `openMenu`). */
const approvalsButton = (page: Page) => page.getByTestId("approvals-button");
const menuButton = (page: Page) => page.locator("[data-admin-menu]");
const panel = (page: Page) => page.getByRole("dialog", { name: "Approvals" });
const sections = (page: Page) => page.getByRole("navigation", { name: "Admin sections" });

test("long account and branch names fit the compact access screens", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  const email = "a".repeat(63) + "@example.com";
  for (const { gate, heading, action } of [
    { gate: "desk", heading: "Activate your access", action: "Activate access" },
    { gate: "marketing", heading: "Activate your Marketing invitation", action: "Activate Marketing access" },
    { gate: "none", heading: "No access", action: "Sign out" },
    { gate: "choose", heading: "Choose a branch to start", action: /PhuketReservationOffice/ },
  ]) {
    const path = gate === "choose" ? "/admin/today" : "/admin/chats";
    await page.goto(`/tests/browser/admin-shell.html?path=${path}&gate=${gate}`);
    await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    await expect(page.getByText(email, { exact: false })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
    const button = page.getByRole("button", { name: action });
    await button.scrollIntoViewIfNeeded();
    await expect(button).toBeInViewport({ ratio: 1 });
  }
});

test("Skip to content is the first Tab, shows only then, and goes past the menu", async ({ page, browserName }) => {
  test.skip(browserName === "webkit", "Safari reaches buttons with Tab only when macOS keyboard navigation is on");
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "?role=manager&path=/admin/chats");
  const tabsToContent = async () => {
    for (let tabs = 1; tabs <= 80; tabs++) {
      await page.keyboard.press("Tab");
      if (await page.evaluate(() => document.activeElement!.closest("main") !== null)) return tabs;
    }
    return Infinity;
  };
  const skip = page.getByRole("button", { name: "Skip to content" });
  expect((await skip.boundingBox())!.width).toBeLessThanOrEqual(1);
  const steps = await page.evaluate(() => history.length);
  await page.keyboard.press("Tab");
  await expect(skip).toBeFocused();
  expect((await skip.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Enter");
  await expect(heading(page)).toBeFocused();
  expect(await tabsToContent()).toBe(1);
  expect(await page.evaluate(() => history.length)).toBe(steps);
  // Without it: every stop of the menu first.
  await open(page, "?role=manager&path=/admin/chats");
  const without = await tabsToContent();
  expect(without).toBeGreaterThan(10);
});

for (const [device, viewport] of [["iPad", IPAD], ["phone", PHONE]] as const) {
  test.describe(`manager on ${device}`, () => {
    test.use({ viewport });

    test("approves from Chats in 2 taps without leaving the page or losing the reply draft", async ({ page }) => {
      await open(page, "?role=manager&path=/admin/chats&pending=1");
      await expect(heading(page)).toHaveText("Chats");
      // One bell with the count: on the rail, or floating above Menu on a phone.
      await expect(page.locator("[data-approval-count]")).toHaveCount(1);
      const reply = page.getByRole("textbox", { name: "Type an admin reply" });
      await reply.fill(DRAFT);

      const count = tapper();
      await expect(approvalsButton(page)).toHaveText("Approvals1 waiting");
      await count.tap(approvalsButton(page));
      await expect(panel(page).getByTestId("approval-request")).toContainText("Mint asks for a ฿180 discount (15%)");
      await expectAtMostSentences(panel(page), 1);
      await count.tap(panel(page).getByRole("button", { name: "Approve" }));

      // The last decision closes the panel and says what happened.
      await expect(panel(page)).toHaveCount(0);
      await expect(page.getByTestId("toast")).toHaveText("Approved 15% discount on #1043");
      expect(count.taps).toBe(2);
      // Same page: no navigation, and the draft is still there.
      expect(await page.locator("body").getAttribute("data-navigation")).toBeNull();
      await expect(heading(page)).toHaveText("Chats");
      await expect(reply).toHaveValue(DRAFT);
      if (device === "phone") {
        // Nothing waits, so the floating bell is gone; focus came back to Menu.
        await expect(menuButton(page)).toBeFocused();
        await expect(approvalsButton(page)).toHaveCount(0);
      } else await expect(approvalsButton(page)).toHaveText("Approvals");
    });

    test("the approvals panel keeps to one sentence and stays open while others wait", async ({ page }) => {
      await open(page, "?role=manager&path=/admin/chats&pending=2");
      await approvalsButton(page).click();
      const requests = panel(page).getByTestId("approval-request");
      await expect(requests).toHaveCount(2);
      await expectAtMostSentences(panel(page), 1);
      await requests.filter({ hasText: "Guest waited 40 minutes" }).getByRole("button", { name: "Decline" }).click();
      await expect(panel(page).getByRole("status").first()).toHaveText("Declined 15% discount on #1043");
      await expect(requests).toHaveCount(1);
      await expectAtMostSentences(panel(page), 1);
      await requests.getByRole("button", { name: "Approve" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect(page.getByTestId("toast")).toHaveText("Approved ฿100 discount on #1044");
    });

    test("over a slow line the panel waits for the answer, and never closes with the one before", async ({ page }) => {
      await page.addInitScript(() => {
        const said: string[] = (window as unknown as { toastSaid: string[] }).toastSaid = [];
        new MutationObserver(() => { const text = document.querySelector("[data-testid=toast]")?.textContent; if (text && text !== said.at(-1)) said.push(text); }).observe(document, { childList: true, subtree: true, characterData: true });
      });
      await open(page, "?role=manager&path=/admin/chats&pending=2&slowAnswer=800");
      await approvalsButton(page).click();
      const requests = panel(page).getByTestId("approval-request");
      await requests.filter({ hasText: "Guest waited 40 minutes" }).getByRole("button", { name: "Decline" }).click();
      await expect(panel(page).getByRole("status").first()).toHaveText("Declined 15% discount on #1043");
      await requests.getByRole("button", { name: "Approve" }).click();
      await expect(requests).toHaveCount(0);
      await expect(page.getByTestId("toast")).toHaveText("Approved ฿100 discount on #1044");
      expect(await page.evaluate(() => (window as unknown as { toastSaid: string[] }).toastSaid)).toEqual(["Approved ฿100 discount on #1044"]);
    });
  });
}

test.describe("manager on a phone", () => {
  test.use({ viewport: PHONE });

  test("Menu groups permitted pages without moving the daily shortcuts", async ({ page }) => {
    await open(page, "?role=manager&path=/admin/chats&pending=0");
    const tabBar = sections(page);
    await tabBar.getByRole("button", { name: "Menu", exact: true }).click();
    const groupedLink = (group: string, link: string) => page.getByText(group, { exact: true })
      .locator("xpath=..").getByRole("link", { name: link, exact: true });
    await expect(groupedLink("Daily", "Hotel bookings")).toBeVisible();
    await expect(groupedLink("Grow", "Leads")).toBeVisible();
    await expect(groupedLink("Manage", "Properties")).toBeVisible();
    await expect(groupedLink("Configure", "Settings")).toBeVisible();
  });

  test("opens Checkout from any page in 1 tap: Checkout replaces Search on the tab bar", async ({ page }) => {
    await open(page, "?role=manager&path=/admin/chats&pending=0");
    const tabBar = sections(page);
    await expect(tabBar.locator("a, button")).toHaveText(["Menu", "Chats", "Hotel (Hotel bookings)", "Spa (Staff bookings)", "Checkout"]);
    const count = tapper();
    await count.tap(tabBar.getByRole("link", { name: "Checkout" }));
    await expect(page).toHaveURL(/\/admin\/checkout$/);
    expect(count.taps).toBe(1);
  });

  test("a manager outside the resort keeps one-tap Checkout without resort desk links", async ({ page }) => {
    await open(page, "?role=manager&scope=other&path=/admin/staff/calendar&pending=0");
    const tabBar = sections(page);
    await expect(tabBar.locator("a, button")).toHaveText(["Menu", "Spa (Staff bookings)", "Checkout"]);
    await expect(tabBar.getByRole("link", { name: /Chats|Hotel/ })).toHaveCount(0);
    const count = tapper();
    await count.tap(tabBar.getByRole("link", { name: "Checkout" }));
    await expect(page).toHaveURL(/\/admin\/checkout$/);
    expect(count.taps).toBe(1);
  });

  test("the order sheet approves its own order's request in 1 tap", async ({ page }) => {
    await open(page, "?role=manager&path=/admin/checkout&pending=1");
    await page.getByRole("button", { name: /^View order/ }).click();
    const sheet = page.getByRole("dialog", { name: "Order #1043" });
    await expect(sheet).toBeVisible();

    const count = tapper();
    await count.tap(sheet.getByRole("button", { name: "Approve" }));
    expect(count.taps).toBe(1);
    // The order stayed open, with the discount applied.
    await expect(sheet).toBeVisible();
    await expect(sheet.locator('[data-approval-status="applied"]')).toHaveText("Approved by Ploy");
    await expect(sheet.getByTestId("order-due")).toHaveText("฿1,020");
  });
});

for (const [device, viewport] of [["iPad", IPAD], ["phone", PHONE]] as const) {
  test.describe(`cashier on ${device}`, () => {
    test.use({ viewport });

    test("gets the till alone, with the account menu in the till's bar", async ({ page }) => {
      await open(page, "?role=cashier&therapist=1&path=/admin/checkout");
      await expect(heading(page)).toHaveText("Checkout");
      await expect(page.locator("header[data-admin-chrome]")).toHaveCount(0);
      await expect(sections(page)).toHaveCount(0);
      await expect(page.locator('[data-sidebar="sidebar"]')).toHaveCount(0);
      await expect(page.getByTestId("approvals-button")).toHaveCount(0);
      const account = page.getByRole("button", { name: "Account menu", exact: true });
      await expect(account).toBeInViewport();
      await account.click();
      await expect(page.getByTestId("cashier-badge")).toHaveText("Cashier");
      await expect(page.getByRole("menuitem", { name: "My services", exact: true })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Sign out", exact: true })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByText("Concierge operations")).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Thai massage 60" }).first()).toBeVisible();
    });
  });
}

test.describe("phone tab bar pill", () => {
  for (const width of [320, 390]) {
    for (const path of ["/admin/checkout", "/admin/chats", "/admin/settings"]) {
      test(`the current tab's pill fits its column and the bell sits over Menu at ${width}px (${path})`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await open(page, `?role=owner&path=${path}&pending=1`);
        const tabs = sections(page).locator("> a, > button");
        await expect(tabs).toHaveCount(5);
        // Let the 320ms grow settle before measuring.
        await page.waitForTimeout(500);
        const boxes = await tabs.evaluateAll((els) =>
          els.map((el) => {
            const tab = el.getBoundingClientRect();
            const pill = el.querySelector("[data-pill]")?.getBoundingClientRect();
            const label = el.querySelector("[data-pill] > span:last-child > span")?.getBoundingClientRect();
            const text = el.querySelector<HTMLElement>("[data-pill] > span:last-child > span");
            return { left: tab.left, right: tab.right, pill: pill ? { left: pill.left, right: pill.right } : null, label: label?.width ?? 0, clipped: text ? text.scrollWidth > text.clientWidth : false };
          }),
        );
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
        const withPill = boxes.filter((box) => box.pill);
        expect(withPill).toHaveLength(1);
        for (const box of withPill) {
          expect(box.pill!.left).toBeGreaterThanOrEqual(box.left - 0.5);
          expect(box.pill!.right).toBeLessThanOrEqual(box.right + 0.5);
          expect(box.label).toBeGreaterThan(20);
          // The label shows whole: no truncation on a narrow phone.
          expect(box.clipped).toBe(false);
        }
        for (const box of boxes) if (!box.pill) expect(box.label).toBe(0);
        // Every tab keeps a 56px-tall tap target, and the bell is centred over Menu's column.
        await expect(tabs.first()).toHaveJSProperty("offsetHeight", 56);
        const menu = boxes[0]!;
        const bell = (await approvalsButton(page).boundingBox())!;
        expect(Math.abs(bell.x + bell.width / 2 - (menu.left + menu.right) / 2)).toBeLessThan(1.5);
      });
    }
  }
});
