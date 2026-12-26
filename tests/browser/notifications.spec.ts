import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";

/*
 * Settings › Notifications and the desk's message lists on their fixture (notifications-fixture.tsx), whose
 * in-memory server refuses the way convex/notifications does. NOTIFICATION_SCREENS=<folder> also saves the
 * screens for the owner's report.
 */
const SCREENS = process.env.NOTIFICATION_SCREENS;
const DESKTOP = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };

async function open(page: Page, query = "") {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
  await page.goto(`/tests/browser/notifications.html?path=/admin/settings&tab=notifications${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const card = (page: Page) => page.getByTestId("notification-state");
const saveBar = (page: Page) => page.getByTestId("notifications-save-bar");
const messageRow = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} `) });
const server = (page: Page) => page.evaluate(() => (window as unknown as { fixture: { server(): unknown } }).fixture.server()) as Promise<{
  on: boolean; paused: unknown; revision: number; bookingRules: { preArrivalDaysBefore: number };
  config: { waitMinutes: number; usual: { guest: { order: string[] } }; messages: Record<string, { on: boolean; times?: { n: number }[]; plan?: { order: string[] } }> }; tests: unknown[];
}>;
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("off: today's emails only, look first, then Start asks once with real numbers", async ({ page }) => {
    await open(page);
    await expect(card(page)).toContainText("Guest messages are off");
    await expect(card(page)).toContainText("Guests get today's emails only.");
    await card(page).getByRole("button", { name: "See what would go out" }).click();
    const coming = page.getByRole("region", { name: "Next 7 days" });
    await expect(coming.getByRole("heading")).toContainText("message");
    await expect(coming).toContainText("Nora Field");
    await card(page).getByRole("button", { name: "Start sending" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(/In the next 7 days: \d+ messages to 3 guests\. Nothing from before now is sent\./);
    await dialog.getByRole("button", { name: "Not now" }).click();
    expect((await server(page)).on).toBe(false);
    await card(page).getByRole("button", { name: "Start sending" }).click();
    await dialog.getByRole("button", { name: "Start sending" }).click();
    await expect(card(page)).toContainText("Guest messages are on");
    expect((await server(page)).on).toBe(true);
  });

  test("pause holds messages; resume, then send or skip each or all; stop goes back", async ({ page }) => {
    await open(page, "&state=on");
    await card(page).getByRole("button", { name: "Pause guest messages" }).click();
    await expect(card(page)).toContainText("Guest messages are paused");
    const waiting = page.getByRole("region", { name: "Waiting messages" });
    await expect(waiting).toContainText("2 messages waiting");
    await expect(waiting.getByRole("button", { name: /^Send now/ })).toHaveCount(0);
    await card(page).getByRole("button", { name: "Resume sending" }).click();
    await waiting.getByRole("button", { name: "Send now: Before arrival for Nora Field" }).click();
    await expect(waiting).toContainText("1 message waiting");
    await waiting.getByRole("button", { name: "Don't send any" }).click();
    await expect(waiting).toHaveCount(0);
    await card(page).getByRole("button", { name: "Stop and use today's emails" }).click();
    await page.getByRole("button", { name: "Stop sending" }).click();
    await expect(card(page)).toContainText("Guest messages are off");
  });

  test("a message opens: change a time, see who it touches, save", async ({ page }) => {
    await open(page);
    await expect(messageRow(page, "Before arrival")).toContainText("3 days before arrival, 09:00");
    await messageRow(page, "Before arrival").click();
    await expect(page.getByTestId("result-line")).toHaveText("Email only.");
    await expect(page.getByTestId("message-preview")).toContainText("Sample Guest");
    await page.getByRole("combobox", { name: "Preview language" }).click();
    await page.getByRole("option", { name: "Deutsch" }).click();
    await expect(page.getByTestId("message-preview")).toContainText("Bis bald");
    await page.getByRole("button", { name: "Send me a test" }).click();
    await expect(page.getByText("Sent to owner@example.com.")).toBeVisible();
    expect((await server(page)).tests).toEqual([{ message: "before", locale: "de" }]);

    await page.getByRole("button", { name: "Add another time" }).click();
    await page.getByRole("textbox", { name: "How long 2" }).fill("3");
    await page.getByRole("button", { name: "Time of day 2" }).waitFor();
    await page.getByRole("textbox", { name: "How long 2" }).fill("1");
    await expect(saveBar(page)).toContainText("Unsaved changes");
    await expect(page.getByTestId("touched")).toContainText(/Changes what \d+ guests? gets? in the next 7 days\./);
    await saveBar(page).getByRole("button", { name: "Save messages" }).click();
    await expect(saveBar(page)).toHaveCount(0);
    expect((await server(page)).config.messages.before.times?.map((time) => time.n)).toEqual([3, 1]);
  });

  test("two equal times, a save that fails, leaving with changes, and a change made elsewhere", async ({ page }) => {
    await open(page, "&fail=save");
    await messageRow(page, "Reminder").count();
    await page.getByRole("tab", { name: "Appointments" }).click();
    await messageRow(page, "Reminder").click();
    await page.getByRole("button", { name: "Add another time" }).click();
    await page.getByRole("textbox", { name: "How long 3" }).fill("1");
    await expect(saveBar(page)).toContainText("Two times are the same.");
    await expect(saveBar(page).getByRole("button", { name: "Save messages" })).toBeDisabled();
    await page.getByRole("textbox", { name: "How long 3" }).fill("5");
    await saveBar(page).getByRole("button", { name: "Save messages" }).click();
    await expect(saveBar(page)).toContainText("Could not save. Try again.");

    // Leaving the tab asks first.
    await page.getByRole("tab", { name: "Business" }).click();
    await page.getByRole("button", { name: /keep editing|cancel/i }).click();
    await expect(saveBar(page)).toBeVisible();

    await page.evaluate(() => (window as unknown as { fixture: { otherScreen(): void } }).fixture.otherScreen());
    await expect(page.getByTestId("stale-notifications")).toContainText("Someone else changed these settings.");
    await expect(saveBar(page).getByRole("button", { name: "Save messages" })).toBeDisabled();
    await page.getByRole("button", { name: "Discard mine and show theirs" }).click();
    await expect(saveBar(page)).toHaveCount(0);
  });

  test("keyboard only: switch a message off and reorder the apps", async ({ page }) => {
    await open(page);
    await page.getByRole("switch", { name: "Send Before they fly" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("switch", { name: "Send Before they fly" })).not.toBeChecked();
    await page.locator("summary", { hasText: "General rules" }).focus();
    await page.keyboard.press("Enter");
    const order = page.getByRole("list", { name: "Usual app order for guests" });
    await order.getByRole("button", { name: "Move Email earlier" }).focus();
    await page.keyboard.press("Enter");
    await expect(order.getByRole("listitem").first()).toContainText("Email");
    // The keyboard stays with the app that moved, on the arrow that still works.
    await expect(order.getByRole("button", { name: "Move Email later" })).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(order.getByRole("listitem").last()).toContainText("Email");
    await expect(order.getByRole("button", { name: "Move Email earlier" })).toBeFocused();
    await expect(order.getByRole("listitem").filter({ hasText: "WhatsApp" })).toContainText("Not set up yet");
    await expect(page.getByRole("switch", { name: "Use WhatsApp" })).toHaveCount(0);
    await saveBar(page).getByRole("button", { name: "Save messages" }).focus();
    await page.keyboard.press("Enter");
    await expect(saveBar(page)).toHaveCount(0);
    const saved = (await server(page)).config;
    expect([saved.usual.guest.order, saved.messages.trip.on]).toEqual([["whatsapp", "line", "email"], false]);
  });

  test("apps can be dragged into another order", async ({ page }) => {
    await open(page);
    // Tall enough for the whole list: the mouse only reaches what is on screen.
    await page.setViewportSize({ width: 1280, height: 2200 });
    await page.getByText("General rules").click();
    const order = page.getByRole("list", { name: "Usual app order for guests" });
    const from = await order.getByTestId("drag-line").boundingBox(), to = await order.getByTestId("drag-whatsapp").boundingBox();
    await page.mouse.move(from!.x + 20, from!.y + 20);
    await page.mouse.down();
    await page.mouse.move(to!.x + 20, to!.y + 20, { steps: 8 });
    await page.mouse.up();
    await expect(order.getByRole("listitem").first()).toContainText("LINE");
  });

  test("today's two emails keep their days here until Start, and saving them changes only those", async ({ page }) => {
    await open(page);
    const today = page.getByRole("region", { name: "Today's emails" });
    await today.getByRole("textbox", { name: "Pre-arrival email" }).fill("5");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await server(page)).bookingRules.preArrivalDaysBefore).toBe(5);
    await expect(messageRow(page, "Before arrival")).toContainText("5 days before arrival, 09:00");
    await open(page, "&state=on");
    await expect(today).toHaveCount(0);
    await page.goto("/tests/browser/notifications.html?path=/admin/settings&tab=bookingRules");
    await expect(page.getByRole("heading", { name: "Stay limits" })).toBeVisible();
    await expect(page.getByText("Pre-arrival email")).toHaveCount(0);
  });

  test("an old link to the Email tab opens Notifications; someone who may not change sees no buttons", async ({ page }) => {
    await page.goto("/tests/browser/notifications.html?path=/admin/settings&tab=email&role=manager");
    await expect(page.getByRole("tab", { name: "Notifications" })).toHaveAttribute("aria-selected", "true");
    await expect(card(page)).toContainText("Only the owner can start, pause or stop.");
    await expect(card(page).getByRole("button", { name: "Start sending" })).toHaveCount(0);
    await expect(page.getByRole("switch", { name: "Send Before arrival" })).toBeDisabled();
  });

  test("loading says so", async ({ page }) => {
    await open(page, "&loading=1");
    await expect(page.getByLabel("Loading guest messages")).toBeVisible();
  });

  test("messages that did not arrive, and what went out on a booking", async ({ page }) => {
    await open(page, "&view=bookings&state=on");
    const contacts = page.getByRole("region", { name: "Contact these guests" });
    await expect(contacts.getByRole("listitem")).toHaveCount(3);
    await expect(contacts).toContainText("Contact by 4 Jan, 15:00");
    await expect(page.getByRole("alert")).toContainText("Email is not getting through: 3 guests");
    await expect(page.getByRole("region", { name: "Emails that can be sent again" }).getByRole("listitem")).toHaveCount(1);
    await contacts.getByRole("button", { name: "I contacted Sam Porter" }).click();
    await expect(contacts.getByRole("listitem")).toHaveCount(2);

    await open(page, "&view=sheet&state=on");
    const lists = page.getByRole("region", { name: "Messages" });
    await expect(lists.first()).toContainText("Email did not arrive 4 Jan, 09:00");
    await expect(lists.first()).toContainText("Email sent 3 Jan, 09:00");
    await expect(lists.last()).toContainText("Reminder");
  });
});

test.describe("phone", () => {
  test.use({ viewport: PHONE, hasTouch: true, isMobile: true });

  test("390 px: taps, 44 px targets and no sideways scroll", async ({ page }) => {
    await open(page, "&state=on");
    await expect(card(page)).toContainText("Guest messages are on");
    await noSidewaysScroll(page);
    await messageRow(page, "Booking confirmed").tap();
    await messageRow(page, "Before arrival").tap();
    await page.getByRole("tab", { name: "Its own order" }).tap();
    await page.getByRole("button", { name: "Move Email earlier" }).tap();
    // The save bar sits above the tab bar, not under it.
    await page.getByRole("button", { name: "Save messages" }).tap({ trial: true });
    await page.getByText("General rules").tap();
    await noSidewaysScroll(page);
    const small = await page.locator("#settings-panel-notifications").locator("button:visible, input[role=switch]:visible, summary:visible").evaluateAll((elements) =>
      elements.map((element) => ({ name: element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 40), height: element.getBoundingClientRect().height }))
        .filter((item) => item.height < 44 && !item.name?.startsWith("About ")));
    expect(small).toEqual([]);
    for (const query of ["&view=bookings&state=on", "&view=sheet&state=on"]) {
      await open(page, query);
      await expect(page.getByRole("region", { name: /Contact these guests|Messages/ }).first()).toBeVisible();
      await noSidewaysScroll(page);
    }
  });
});

test.describe("tablet", () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true });

  test("768 px: no sideways scroll", async ({ page }) => {
    await open(page, "&state=on");
    await messageRow(page, "Before arrival").tap();
    await page.getByText("General rules").tap();
    await noSidewaysScroll(page);
    for (const query of ["&view=bookings&state=on", "&view=sheet&state=on"]) {
      await open(page, query);
      await expect(page.getByRole("region", { name: /Contact these guests|Messages/ }).first()).toBeVisible();
      await noSidewaysScroll(page);
    }
  });
});

/* The pictures for the report. */
test.describe("screens", () => {
  test.skip(!SCREENS, "Set NOTIFICATION_SCREENS to save them.");
  for (const [size, viewport] of [["1280", DESKTOP], ["390", PHONE]] as const) {
    test(`${size}`, async ({ browser }) => {
      test.setTimeout(180_000);
      mkdirSync(SCREENS!, { recursive: true });
      const context = await browser.newContext({ viewport, hasTouch: size === "390", isMobile: size === "390", baseURL: test.info().project.use.baseURL });
      const page = await context.newPage();
      // The whole page in one picture: a tall window keeps the sticky bars at its end.
      const shot = async (name: string) => {
        const height = await page.evaluate(() => Math.max(document.documentElement.scrollHeight, ...[...document.querySelectorAll("*")].map((element) => element.scrollHeight)));
        await page.setViewportSize({ width: viewport.width, height: Math.min(Math.max(height, viewport.height), 7000) });
        await page.screenshot({ path: `${SCREENS}/${name}-${size}.png`, animations: "disabled" });
        await page.setViewportSize(viewport);
      };
      const view = async (name: string) => { await page.screenshot({ path: `${SCREENS}/${name}-${size}.png`, animations: "disabled" }); };
      await open(page);
      await expect(card(page)).toBeVisible();
      await shot("01-off");
      await card(page).getByRole("button", { name: "See what would go out" }).click();
      await expect(page.getByRole("region", { name: "Next 7 days" })).toBeVisible();
      await view("02-what-would-go-out");
      await card(page).getByRole("button", { name: "Start sending" }).click();
      await expect(page.getByRole("dialog")).toContainText("In the next 7 days");
      await view("03-start-question");
      await page.getByRole("dialog").getByRole("button", { name: "Start sending" }).click();
      await card(page).getByRole("button", { name: "Hide what goes out next" }).count();
      await open(page, "&state=on");
      await view("04-on");
      await card(page).getByRole("button", { name: "Pause guest messages" }).click();
      await expect(page.getByRole("region", { name: "Waiting messages" })).toBeVisible();
      await view("05-paused-with-waiting-messages");
      await open(page);
      await messageRow(page, "Before arrival").click();
      await expect(page.getByTestId("message-preview")).toBeVisible();
      await shot("06-a-message-opened");
      await page.getByRole("tab", { name: "Its own order" }).click();
      await page.getByRole("button", { name: "Move Email earlier" }).click();
      await page.getByTestId("result-line").scrollIntoViewIfNeeded();
      await view("07-app-order-and-save-bar");
      await open(page);
      await page.getByText("General rules").click();
      await expect(page.getByText("Usual app order", { exact: true })).toBeVisible();
      await shot("08-general-rules");
      await open(page, "&view=bookings&state=on");
      await expect(page.getByRole("region", { name: "Contact these guests" })).toBeVisible();
      await shot("09-messages-that-did-not-arrive");
      await open(page, "&view=sheet&state=on");
      await expect(page.getByRole("region", { name: "Messages" }).first()).toBeVisible();
      await shot("10-booking-and-appointment-messages");
      await context.close();
    });
  }
});
