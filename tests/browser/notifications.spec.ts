import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Settings › Notifications and the desk's message lists on their fixture (notifications-fixture.tsx), whose
 * in-memory server refuses the way convex/notifications does. NOTIFICATION_SCREENS=<folder> also saves the
 * screens for the owner's report.
 */
const SCREENS = process.env.NOTIFICATION_SCREENS;
const DESKTOP = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };

// With a fixed clock the browser formats resort times in its own zone, so the zone is the resort's.
test.use({ timezoneId: "Asia/Bangkok" });

async function open(page: Page, query = "") {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
  await page.goto(`/tests/browser/notifications.html?path=/admin/settings&tab=notifications${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const card = (page: Page) => page.getByTestId("notification-state");
const saveBar = (page: Page) => page.getByTestId("settings-save-bar");
const messageRow = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} `) });
const server = (page: Page) => page.evaluate(() => (window as unknown as { fixture: { server(): unknown } }).fixture.server()) as Promise<{
  on: boolean; paused: unknown; revision: number; bookingRules: { preArrivalDaysBefore: number };
  config: { waitMinutes: number; usual: { guest: { order: string[] } }; messages: Record<string, { on: boolean; times?: { n: number }[]; plan?: { order: string[] } }> }; tests: unknown[];
}>;
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("off: the emails guests get now, look first, then Start asks once with real numbers", async ({ page }) => {
    await open(page);
    await expect(card(page)).toContainText("Guest messages are off");
    await expect(page.getByRole("region", { name: "Emails guests get now" })).toBeVisible();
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
    await expect(card(page)).toContainText("Messages due now wait here.");
    await expect(waiting).toContainText("To send them, resume first.");
    await card(page).getByRole("button", { name: "See what goes out next" }).click();
    await expect(page.getByRole("region", { name: "Next 7 days" })).toContainText("waits until you resume");
    await card(page).getByRole("button", { name: "Hide what goes out next" }).click();

    // Resume asks first, with how many wait.
    await card(page).getByRole("button", { name: "Resume sending" }).click();
    await expect(page.getByRole("alertdialog")).toContainText("2 messages waiting.");
    await page.getByRole("button", { name: "Stay paused" }).click();
    expect((await server(page)).paused).not.toBeNull();
    await card(page).getByRole("button", { name: "Resume sending" }).click();
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(card(page).getByRole("heading", { level: 3 })).toBeFocused();

    // Both for-all buttons ask first, with the number.
    for (const [name, question] of [["Send all 2", "Send 2 messages?"], ["Don't send any", "Don't send 2 messages?"]]) {
      await waiting.getByRole("button", { name }).click();
      await expect(page.getByRole("alertdialog")).toContainText(question);
      await page.getByRole("button", { name: /^(Not now|Keep them)$/ }).click();
      await expect(waiting).toContainText("2 messages waiting");
    }
    await waiting.getByRole("button", { name: "Send now: Before arrival for Nora Field" }).click();
    await expect(waiting).toContainText("1 message waiting");
    // The keyboard goes to the next row, not to the top of the page and not onto its button.
    await expect(waiting.getByRole("listitem")).toBeFocused();
    await waiting.getByRole("button", { name: "Don't send any" }).click();
    await page.getByRole("button", { name: "Don't send 1" }).click();
    await expect(waiting).toHaveCount(0);
    await card(page).getByRole("button", { name: "Stop and go back to the old emails" }).click();
    await page.getByRole("button", { name: "Stop sending" }).click();
    await expect(card(page)).toContainText("Guest messages are off");
  });

  test("a second press on Pause does not resume", async ({ page }) => {
    await open(page, "&state=on");
    await card(page).getByRole("button", { name: "Pause guest messages" }).dblclick();
    await expect(card(page)).toContainText("Guest messages are paused");
    expect((await server(page)).paused).not.toBeNull();
  });

  for (const viewport of [DESKTOP, PHONE]) {
    test(`can't start yet at ${viewport.width}: says why and what is missing, asks nothing, and learns of the set-up by itself`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await open(page, "&email=unset");
      const start = card(page).getByRole("button", { name: "Start sending" });
      await expect(card(page)).toContainText("Guest messages can't start yet: no app is ready, so nothing would reach your guests.");
      await expect(card(page)).toContainText("Email is missing the email key and the sender address.");
      await expect(card(page)).toContainText("Returned emails can't be noticed yet: not set up.");
      // The keyboard reaches the button, a screen reader hears why, and pressing it asks nothing.
      await expect(start).toHaveAttribute("aria-disabled", "true");
      await expect(start).toHaveAccessibleDescription(/can't start yet.*the sender address/);
      await start.focus();
      await expect(start).toBeFocused();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await noSidewaysScroll(page);
      if (SCREENS) {
        mkdirSync(SCREENS, { recursive: true });
        await page.screenshot({ path: `${SCREENS}/12-cannot-start-yet-${viewport.width}.png`, animations: "disabled" });
      }
      await page.evaluate(() => (window as unknown as { fixture: { setUpEmail(): void } }).fixture.setUpEmail());
      await expect(card(page)).not.toContainText("can't start yet");
      await start.click();
      await expect(page.getByRole("dialog")).toContainText("Start sending guest messages?");
    });
  }

  test("LINE alone can't start: it says to set up email or WhatsApp, and why", async ({ page }) => {
    await open(page, "&email=unset&line=on");
    const start = card(page).getByRole("button", { name: "Start sending" });
    await expect(card(page)).toContainText("Guest messages can't start yet: set up email or WhatsApp first.");
    await expect(card(page)).toContainText("LINE only reaches guests who linked it.");
    await expect(card(page)).toContainText("Email is missing the email key");
    await expect(start).toHaveAttribute("aria-disabled", "true");
    await expect(card(page).getByTestId("email-missing")).toHaveCount(0);
  });

  for (const state of ["off", "on"] as const) {
    test(`email missing with WhatsApp ready, sending ${state}: it can go on, and says who gets nothing`, async ({ page }) => {
      await page.setViewportSize(PHONE);
      await open(page, `&state=${state}&email=unset&whatsapp=on`);
      const warning = card(page).getByTestId("email-missing");
      await expect(warning).toContainText("Email is missing the email key and the sender address.");
      await expect(warning).toContainText("Guests who can't be reached on another app are only put on the contact list.");
      await expect(card(page)).not.toContainText("can't start yet");
      if (state === "off") await expect(card(page).getByRole("button", { name: "Start sending" })).not.toHaveAttribute("aria-disabled");
      await noSidewaysScroll(page);
      if (SCREENS) {
        mkdirSync(SCREENS, { recursive: true });
        await page.screenshot({ path: `${SCREENS}/email-missing-${state}-390.png`, animations: "disabled" });
      }
      await page.evaluate(() => (window as unknown as { fixture: { setUpEmail(): void } }).fixture.setUpEmail());
      await expect(warning).toHaveCount(0);
    });
  }

  test("your own Pause, Resume and Stop keep what is not saved yet", async ({ page }) => {
    await open(page, "&state=on");
    await page.getByRole("switch", { name: "Send Before arrival" }).click();
    const save = page.getByTestId("settings-save-bar").getByRole("button", { name: "Save" });
    const kept = async () => {
      await expect(page.getByTestId("stale-notifications")).toHaveCount(0);
      await expect(save).toBeEnabled();
    };
    await card(page).getByRole("button", { name: "Pause guest messages" }).click();
    await expect(card(page)).toContainText("Guest messages are paused");
    await kept();
    await card(page).getByRole("button", { name: "Resume sending" }).click();
    await page.getByRole("button", { name: "Resume", exact: true }).click();
    await expect(card(page)).toContainText("Guest messages are on");
    await kept();
    await card(page).getByRole("button", { name: "Stop and go back to the old emails" }).click();
    await page.getByRole("button", { name: "Stop sending" }).click();
    await expect(card(page)).toContainText("Guest messages are off");
    await kept();
    await save.click();
    await expect.poll(async () => (await server(page)).config?.messages.before.on).toBe(false);
  });

  test("your own press after someone else's change still says the settings changed", async ({ page }) => {
    await open(page, "&state=on");
    await page.getByRole("switch", { name: "Send Before arrival" }).click();
    await page.evaluate(() => (window as unknown as { fixture: { otherScreen: () => void } }).fixture.otherScreen());
    await card(page).getByRole("button", { name: "Pause guest messages" }).click();
    await expect(card(page)).toContainText("Guest messages are paused");
    await expect(page.getByTestId("stale-notifications")).toBeVisible();
  });

  for (const gap of [120, 300]) {
    test(`a second press ${gap} ms later does not decide on the next guest`, async ({ page }) => {
      await open(page, "&state=on");
      await card(page).getByRole("button", { name: "Pause guest messages" }).click();
      const waiting = page.getByRole("region", { name: "Waiting messages" });
      const twice = async (button: Locator) => {
        await button.scrollIntoViewIfNeeded();
        const box = (await button.boundingBox())!;
        // Both presses are made inside the page, so a slow machine can't stretch the gap between them. The second
        // one presses whatever is at that spot by then.
        await page.evaluate(async ({ x, y, wait }) => {
          const press = () => (document.elementFromPoint(x, y)?.closest("button") as HTMLButtonElement | null)?.click();
          press();
          await new Promise((done) => setTimeout(done, wait));
          press();
        }, { x: box.x + box.width / 2, y: box.y + box.height / 2, wait: gap });
      };
      await twice(waiting.getByRole("button", { name: "Don't send: Before arrival for Nora Field" }));
      await expect(waiting).toContainText("1 message waiting");
      // A moment later the row can be pressed again.
      await page.waitForTimeout(600);
      await waiting.getByRole("button", { name: /^Don't send:/ }).click();
      await expect(waiting).toHaveCount(0);

      await open(page, "&view=bookings&state=on");
      const contacts = page.getByRole("region", { name: "Contact these guests" });
      await twice(contacts.getByRole("button", { name: "I contacted Sam Porter" }));
      await page.waitForTimeout(600);
      await expect(contacts.getByRole("listitem")).toHaveCount(3);
    });
  }

  test("Enter twice decides on one guest only", async ({ page }) => {
    await open(page, "&state=on");
    await card(page).getByRole("button", { name: "Pause guest messages" }).click();
    const waiting = page.getByRole("region", { name: "Waiting messages" });
    await waiting.getByRole("button", { name: "Don't send: Before arrival for Nora Field" }).press("Enter");
    await expect(waiting.getByRole("listitem")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(waiting).toContainText("1 message waiting");

    await open(page, "&view=bookings&state=on");
    const contacts = page.getByRole("region", { name: "Contact these guests" });
    await contacts.getByRole("button", { name: "I contacted Sam Porter" }).press("Enter");
    await page.keyboard.press("Enter");
    await expect(contacts.getByRole("listitem")).toHaveCount(3);
    const emails = page.getByRole("region", { name: "Emails that can be sent again" });
    // The other list moved up with it, so it waits the same moment.
    await page.waitForTimeout(600);
    await emails.getByRole("button", { name: "Send again" }).press("Enter");
    await expect(emails).toHaveCount(0);
    // It was the last row, so the keyboard goes to the row above, again not onto its button.
    await expect(contacts.getByRole("listitem").last()).toBeFocused();
  });

  test("Start can't be closed away while it is being sent", async ({ page }) => {
    await open(page, "&hang=start");
    await card(page).getByRole("button", { name: "Start sending" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Start sending" }).click();
    await expect(dialog).toContainText("Still trying to start.");
    await expect(dialog.getByRole("button", { name: "Not now" })).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Close" })).toHaveCount(0);
  });

  test("guests are counted by who they are, not by name", async ({ page }) => {
    await open(page, "&twins=1");
    await card(page).getByRole("button", { name: "Start sending" }).click();
    await expect(page.getByRole("dialog")).toContainText("to 3 guests");
  });

  test("messages about the arrival set to one moment are pointed out; an edited time too", async ({ page }) => {
    await open(page, "&times=crowded");
    await messageRow(page, "Before arrival").click();
    await expect(page.getByTestId("crowded")).toHaveText("At the same time as “Before they fly”, so only one of the two goes.");
    await expect(page.getByText("don't get it again")).toHaveCount(0);
    await page.getByRole("textbox", { name: "How long" }).fill("2");
    await expect(page.getByTestId("crowded")).toHaveCount(0);
    await expect(page.getByText("Guests who already got it don't get it again at the new time.")).toBeVisible();
    await page.getByRole("textbox", { name: "How long" }).fill("");
    await expect(messageRow(page, "Before arrival")).not.toContainText("NaN");
  });

  test("someone who does not see bookings is told so, and gets no test send", async ({ page }) => {
    await open(page, "&state=on&desk=no");
    await expect(card(page)).toContainText("You can't see bookings here.");
    await expect(card(page).getByRole("button", { name: /goes out next/ })).toHaveCount(0);
    await messageRow(page, "Before arrival").click();
    await expect(page.getByRole("button", { name: "Send me a test" })).toHaveCount(0);
  });

  test("a change that goes back to the usual value still counts who it touches", async ({ page }) => {
    await open(page);
    await messageRow(page, "Before arrival").click();
    await page.getByRole("textbox", { name: "How long" }).fill("5");
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(saveBar(page)).toHaveCount(0);
    await page.getByRole("textbox", { name: "How long" }).fill("3");
    await expect(page.getByTestId("touched")).toBeVisible();
  });

  test("an appointment message can be tried too", async ({ page }) => {
    await open(page);
    await page.getByRole("tab", { name: "Appointments" }).click();
    await messageRow(page, "Reminder").click();
    await page.getByRole("button", { name: "Send me a test" }).click();
    await expect(page.getByText("Sent to owner@example.com.")).toBeVisible();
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
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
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
    await expect(saveBar(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await page.getByRole("textbox", { name: "How long 3" }).fill("5");
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(saveBar(page)).toContainText("Could not save settings.");

    // Leaving the tab asks first.
    await page.getByRole("tab", { name: "Business" }).click();
    await page.getByRole("button", { name: /keep editing|cancel/i }).click();
    await expect(saveBar(page)).toBeVisible();

    await page.evaluate(() => (window as unknown as { fixture: { otherScreen(): void } }).fixture.otherScreen());
    await expect(page.getByTestId("stale-notifications")).toContainText("Someone else changed these settings.");
    await expect(saveBar(page).getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Discard mine and show theirs" }).click();
    await expect(saveBar(page)).toHaveCount(0);
  });

  test("keyboard only: switch a message on and reorder the apps", async ({ page }) => {
    await open(page);
    await page.getByRole("switch", { name: "Send Before they fly" }).focus();
    await page.keyboard.press("Space");
    await expect(page.getByRole("switch", { name: "Send Before they fly" })).toBeChecked();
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
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(saveBar(page)).toHaveCount(0);
    const saved = (await server(page)).config;
    expect([saved.usual.guest.order, saved.messages.trip.on]).toEqual([["whatsapp", "line", "email"], true]);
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

  test("today's two emails keep their days above the messages until Start, on the page's one Save", async ({ page }) => {
    await open(page);
    const today = page.getByRole("region", { name: "Emails guests get now" });
    const messages = page.getByRole("heading", { name: "Messages", exact: true });
    expect((await today.boundingBox())!.y).toBeLessThan((await messages.boundingBox())!.y);
    await expect(page.getByText("These start when you press Start.")).toBeVisible();

    // Unsaved days keep Start waiting; a message and the days save together, with nothing called someone else's.
    await today.getByRole("textbox", { name: "Pre-arrival email" }).fill("5");
    await expect(card(page).getByRole("button", { name: "Start sending" })).toBeDisabled();
    await page.getByRole("switch", { name: "Send Arrival day" }).click();
    await expect(saveBar(page)).toHaveCount(1);
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(saveBar(page)).toHaveCount(0);
    await expect(page.getByTestId("stale-notifications")).toHaveCount(0);
    const saved = await server(page);
    // The message not touched took the new days with it.
    expect([saved.bookingRules.preArrivalDaysBefore, saved.config.messages.arrive.on, saved.config.messages.before.times?.[0].n]).toEqual([5, false, 5]);

    await open(page, "&state=on");
    await expect(today).toHaveCount(0);
    await page.goto("/tests/browser/notifications.html?path=/admin/settings&tab=bookingRules");
    await expect(page.getByRole("heading", { name: "Stay limits" })).toBeVisible();
    await expect(page.getByText("Pre-arrival email")).toHaveCount(0);
  });

  test("Discard drops the message changes and the days together", async ({ page }) => {
    await open(page);
    await page.getByRole("switch", { name: "Send Arrival day" }).click();
    await page.getByRole("textbox", { name: "Pre-arrival email" }).fill("6");
    await saveBar(page).getByRole("button", { name: "Discard" }).click();
    await expect(page.getByRole("switch", { name: "Send Arrival day" })).toBeChecked();
    await expect(page.getByRole("textbox", { name: "Pre-arrival email" })).toHaveValue("3");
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
    await expect(contacts.getByRole("listitem")).toHaveCount(4);
    await expect(contacts).toContainText("1 message is stuck and still being tried.");
    await expect(contacts).toContainText("Contact by 4 Jan, 15:00");
    await expect(page.getByRole("alert")).toContainText("Email is not getting through: 3 guests");
    await expect(page.getByRole("region", { name: "Emails that can be sent again" }).getByRole("listitem")).toHaveCount(1);
    await contacts.getByRole("button", { name: "I contacted Sam Porter" }).click();
    await expect(contacts.getByRole("listitem")).toHaveCount(3);
    // Their email is not offered again under "Other emails", and the keyboard goes to the next row.
    await expect(page.getByRole("region", { name: "Emails that can be sent again" })).not.toContainText("Sam Porter");
    await expect(contacts.getByRole("listitem").filter({ hasText: "Lee Marsh" })).toBeFocused();

    await open(page, "&view=sheet&state=on");
    const lists = page.getByRole("region", { name: "Messages" });
    await expect(lists.first()).toContainText("Email did not arrive 4 Jan, 09:00");
    await expect(lists.first()).toContainText("Email sent 3 Jan, 09:00");
    await expect(lists.last()).toContainText("Reminder");
    await expect(lists.first()).toContainText("Won't be sent: nothing to say to this guest");
  });

  test("an appointment on again that no message will say, and a guest who knew of it", async ({ page }) => {
    await open(page, "&view=bookings&state=on&news=1");
    await expect(page.getByRole("listitem").filter({ hasText: "Mika Dale" }))
      .toContainText("message is switched off, but they last heard it is cancelled. Tell them it is on again.");
    await open(page, "&view=sheet&state=on&news=1");
    await expect(page.getByRole("region", { name: "Messages" }).last()).toContainText("They knew about it already");
  });
});

test.describe("LINE", () => {
  const line = (page: Page) => page.getByRole("region", { name: "LINE", exact: true });

  test.use({ viewport: DESKTOP });

  test("says what is missing, what is left this month and what guests do", async ({ page }) => {
    await open(page, "&state=on");
    await expect(line(page)).toContainText("Not set up yet. Our LINE account is not connected.");
    await expect(line(page).getByTestId("line-quota")).toHaveCount(0);
    await open(page, "&state=on&line=noid");
    await expect(line(page)).toContainText("Add the resort’s LINE ID under Settings › Business profile.");
    await open(page, "&state=on&line=on");
    await expect(line(page)).toContainText("On. Guests can get booking messages on LINE.");
    await expect(line(page).getByTestId("line-quota")).toHaveText("212 of 300 free messages left this month.");
    await expect(line(page)).toContainText("Get updates on LINE");
    await open(page, "&state=on&line=low");
    await expect(line(page).getByTestId("line-quota")).toHaveText("Only 12 of 300 free messages left this month.");
    await open(page, "&state=on&line=out");
    await expect(line(page).getByTestId("line-quota")).toHaveText("No free messages left this month. Messages go by the next app.");
  });

  test("a message shows as the card LINE draws, and as plain text without a picture of the villa", async ({ page }) => {
    const preview = page.getByTestId("message-preview");
    await open(page, "&state=on&line=on");
    await messageRow(page, "Before arrival").click();
    await page.getByRole("tab", { name: "LINE", exact: true }).click();
    await expect(preview.getByTestId("line-card")).toContainText("Fri 8 Jan – Wed 13 Jan");
    await expect(preview).not.toContainText("https://");
    // A drawing: nothing in it can be pressed.
    await expect(preview.getByRole("button")).toHaveCount(0);
    await open(page, "&state=on&line=on&nophoto=1");
    await messageRow(page, "Before arrival").click();
    await page.getByRole("tab", { name: "LINE", exact: true }).click();
    await expect(preview).toContainText("https://resort.example/trip/sample");
    await expect(preview.getByTestId("line-card")).toHaveCount(0);
  });

  test("its switch is in General rules, and the card follows the page's one Save", async ({ page }) => {
    await open(page, "&state=on&line=ready");
    await expect(line(page)).toContainText("Set up, turned off.");
    await page.locator("summary", { hasText: "General rules" }).click();
    const use = page.getByRole("switch", { name: "Use LINE" });
    await use.click();
    await expect(use).toBeFocused();
    await saveBar(page).getByRole("button", { name: "Save", exact: true }).click();
    await expect(line(page)).toContainText("On.");
  });

  test("says it is paused instead of on while everything is paused", async ({ page }) => {
    await open(page, "&state=paused&line=on");
    await expect(line(page)).toContainText("Paused. Nothing goes out until you resume.");
    await expect(line(page)).not.toContainText("On.");
  });

  test("a booking says when its LINE updates ended", async ({ page }) => {
    await open(page, "&view=sheet&state=on&ended=1");
    await expect(page.getByRole("region", { name: "Messages" }).first()).toContainText("LINE updates ended: the contact changed.");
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
    await page.getByRole("tab", { name: "Different for this message" }).tap();
    await page.getByRole("button", { name: "Move Email earlier" }).tap();
    // The save bar sits above the tab bar, not under it.
    await page.getByRole("button", { name: "Save", exact: true }).tap({ trial: true });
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

/* The pictures of the LINE card and the booking line. */
test.describe("LINE screens", () => {
  const folder = process.env.LINE_SHOTS;
  test.skip(!folder, "Set LINE_SHOTS to save them.");
  for (const [size, viewport] of [["1280", DESKTOP], ["390", PHONE]] as const) {
    test(`${size}`, async ({ browser }) => {
      mkdirSync(folder!, { recursive: true });
      const context = await browser.newContext({ viewport, hasTouch: size === "390", isMobile: size === "390", baseURL: test.info().project.use.baseURL });
      const page = await context.newPage();
      for (const [name, query] of [["card-not-set-up", ""], ["card-ready", "&line=on"], ["card-quota-nearly-used", "&line=low"]]) {
        await open(page, `&state=on${query}`);
        const card = page.getByRole("region", { name: "LINE", exact: true });
        await card.evaluate((element) => element.scrollIntoView({ block: "center", behavior: "instant" }));
        await expect(card.getByTestId("line-state")).toBeVisible();
        if (query) await expect(card.getByTestId("line-quota")).toBeVisible();
        await noSidewaysScroll(page);
        await page.screenshot({ path: `${folder}/${name}-${size}.png`, animations: "disabled" });
      }
      await open(page, "&view=sheet&state=on&ended=1");
      await expect(page.getByText("LINE updates ended: the contact changed.")).toBeVisible();
      await page.screenshot({ path: `${folder}/booking-line-ended-${size}.png`, animations: "disabled" });
      await context.close();
    });
  }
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
      await shot("05-paused-with-waiting-messages");
      await page.getByRole("button", { name: "Resume sending" }).click();
      await page.getByRole("button", { name: "Resume", exact: true }).click();
      await page.getByRole("button", { name: "Don't send any" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await view("11-question-before-dropping-waiting-messages");
      await open(page);
      await messageRow(page, "Before arrival").click();
      await expect(page.getByTestId("message-preview")).toBeVisible();
      await shot("06-a-message-opened");
      await page.getByRole("tab", { name: "Different for this message" }).click();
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
