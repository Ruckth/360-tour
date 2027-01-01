import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page } from "@playwright/test";

/*
 * Settings › Notifications › WhatsApp on the notifications fixture: how far it is set up, our texts at Meta, a test to
 * a typed number, and the messages nobody can tell the fate of. WHATSAPP_SCREENS=<folder> also saves the screens for
 * the owner's report. Nothing here reaches Meta: the fixture's Meta is in the page.
 */
const SCREENS = process.env.WHATSAPP_SCREENS;
const DESKTOP = { width: 1280, height: 900 }, PHONE = { width: 390, height: 844 };

// With a fixed clock the browser formats resort times in its own zone, so the zone is the resort's.
test.use({ timezoneId: "Asia/Bangkok" });

async function open(page: Page, query = "") {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
  await page.goto(`/tests/browser/notifications.html?path=/admin/settings&tab=notifications${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const card = (page: Page) => page.getByRole("region", { name: "WhatsApp", exact: true });
const state = (page: Page) => page.getByTestId("whatsapp-state");
const title = (page: Page) => card(page).getByRole("heading", { name: "WhatsApp", exact: true });
const text = (page: Page, name: string) => card(page).getByRole("button", { name: new RegExp(`^${name}`) });
const server = (page: Page) => page.evaluate(() => (window as unknown as { fixture: { server(): unknown } }).fixture.server()) as Promise<{ askedAt: number | null; revision: number; whatsappTests: unknown[]; config: { allowed: { whatsapp: boolean }; messages: { before: { on: boolean } } } }>;
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

/** A row that needs nothing is closed: one press opens it. */
const unfold = (page: Page) => card(page).locator("summary").filter({ has: page.getByRole("heading", { name: "WhatsApp" }) }).click();

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP });

  test("not set up: says what is missing, offers nothing to press", async ({ page }) => {
    await open(page);
    await expect(state(page)).toContainText("Not connected yet. The person who looks after your website adds the WhatsApp key and phone number on the server.");
    await expect(card(page).getByRole("button")).toHaveCount(0);
    await expect(card(page).getByText("Texts", { exact: false })).toHaveCount(0);
  });

  test("sending the texts asks first, says how many, happens once, and shows how far it is", async ({ page }) => {
    await open(page, "&whatsapp=connected");
    await expect(state(page)).toContainText("Connected. Meta has to approve our texts before a guest can get one.");
    // Nothing to check before anything was sent.
    await expect(card(page).getByRole("button", { name: "Check with Meta now" })).toHaveCount(0);
    const send = card(page).getByRole("button", { name: "Send texts to Meta" }), question = page.getByRole("alertdialog");
    await send.click();
    await expect(question).toContainText("Send 104 texts to Meta?");
    await expect(question).toContainText("Meta checks them, up to 24 hours. Nothing goes to a guest.");
    await question.getByRole("button", { name: "Not now" }).click();
    expect((await server(page)).askedAt).toBeNull();
    await expect(send).toBeFocused();
    await send.click();
    await question.getByRole("button", { name: "Send 104 texts" }).click();
    await expect(card(page)).toContainText(/Sending the texts to Meta: \d+ of 104 done\./);
    // The button is gone, so a second press can't land on another one; the title has the keyboard.
    await expect(send).toHaveCount(0);
    await expect(title(page)).toBeFocused();
    await expect(state(page)).toContainText("Waiting for Meta. Meta checks the texts, up to 24 hours.");
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("104 waiting for Meta");
    await expect(send).toHaveCount(0);

    // Meta's answer: on demand, with the keyboard still on the button.
    const check = card(page).getByRole("button", { name: "Check with Meta now" });
    await check.click();
    await expect(state(page)).toContainText("Ready, but not turned on. Turn it on in General rules, under Apps we may use.");
    await expect(card(page)).toContainText("Checked 4 Jan, 10:00");
    await expect(check).toBeFocused();
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("104 approved");
  });

  test("ready: the switch is in General rules and goes with the page's one Save", async ({ page }) => {
    await open(page, "&state=on&whatsapp=ready");
    await page.locator("summary", { hasText: "General rules" }).click();
    await page.getByRole("switch", { name: "Use WhatsApp" }).click();
    await expect(page.getByTestId("settings-save-bar")).toHaveCount(1);
    // Until it is saved, it is not on.
    await expect(state(page)).toContainText("Ready, but not turned on.");
    await page.getByTestId("settings-save-bar").getByRole("button", { name: "Save", exact: true }).click();
    await expect(state(page)).toContainText("On. For guests who said yes to it and read English, German, French or Thai. For everyone else the next app is used.");
    await page.getByRole("button", { name: /^Before arrival / }).click();
    await expect(page.getByTestId("result-line")).toHaveText("WhatsApp (if the guest said yes) first. If it does not arrive in 30 minutes, Email. A guest who booked from WhatsApp gets it there first.");
    await expect(page.getByRole("tab", { name: "WhatsApp" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("message-preview")).toContainText("Reply STOP to stop WhatsApp updates");
    await expect(page.getByTestId("preview-when")).toHaveText("3 days before arrival, 09:00");
  });

  test("a refused and a changed text come first, with the reason in words and Meta's code", async ({ page }) => {
    await open(page, "&state=on&whatsapp=refused");
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("1 refused · 1 different at Meta · 102 approved");
    // Open by itself: there is something to look at.
    const rows = card(page).getByRole("listitem");
    await expect(rows.nth(0)).toContainText("Different at Meta: Français");
    await expect(rows.nth(1)).toContainText("Refused: Deutsch");
    await text(page, "After the stay").click();
    await expect(card(page).getByRole("tab", { name: "Deutsch" })).toHaveAttribute("aria-selected", "true");
    await expect(card(page)).toContainText("Meta takes it for advertising. Meta's code: PROMOTIONAL. The next app is used instead.");
    await expect(page.getByTestId("whatsapp-text")).toContainText("Hallo Anna");
    // Only an approved text can be tried.
    await expect(card(page).getByRole("button", { name: "Send test" })).toHaveCount(0);
    await card(page).getByRole("tab", { name: "English" }).click();
    await expect(card(page).getByRole("button", { name: "Send test" })).toBeVisible();
  });

  test("a test goes to the typed number after a question, also with Enter, and saves nothing", async ({ page }) => {
    await open(page, "&state=on&whatsapp=on");
    const before = await server(page);
    await unfold(page);
    await card(page).locator("summary").filter({ hasText: "Texts" }).click();
    await text(page, "Booking confirmed, with the trip page").click();
    const phone = card(page).getByRole("textbox", { name: "Try it on a phone" }), send = card(page).getByRole("button", { name: "Send test" }), question = page.getByRole("alertdialog");
    await send.click();
    await expect(card(page).getByRole("alert")).toHaveText("Type a phone number first.");
    await phone.fill("+66 81 000 0001");
    await phone.press("Enter");
    await expect(question).toContainText("Send this text to +66 81 000 0001?");
    await question.getByRole("button", { name: "Not now" }).click();
    expect((await server(page)).whatsappTests).toEqual([]);
    await send.click();
    await question.getByRole("button", { name: "Send test" }).click();
    await expect(card(page)).toContainText("Sent to WhatsApp. Check the phone.");
    await expect(send).toBeFocused();
    const after = await server(page);
    expect([after.whatsappTests, after.revision]).toEqual([[{ phone: "+66 81 000 0001", text: "stay_confirmed_link_v1", language: "en" }], before.revision]);
    // A number is not a change of the settings.
    await expect(page.getByTestId("settings-save-bar")).toHaveCount(0);

    // The number stays for the next text; what went wrong is said in words.
    await text(page, "Reminder$|Reminder Approved").click();
    await expect(phone).toHaveValue("+66 81 000 0001");
    for (const [number, words] of [["12", "That is not a full phone number."], ["+66 81 000 0099", "This number can't be reached on WhatsApp."]]) {
      await phone.fill(number);
      await send.click();
      await question.getByRole("button", { name: "Send test" }).click();
      await expect(card(page).getByRole("alert")).toContainText(words);
    }
  });

  test("texts Meta did not take go again: it shows how far it is, and no button waits to be refused", async ({ page }) => {
    await open(page, "&state=on&whatsapp=nottaken");
    const send = card(page).getByRole("button", { name: "Send texts to Meta" });
    await send.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Send 2 texts" }).click();
    await expect(card(page)).toContainText(/Sending the texts to Meta: 10[23] of 104 done\./);
    await expect(send).toHaveCount(0);
    await expect(title(page)).toBeFocused();
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("2 waiting for Meta · 102 approved");
    await expect(card(page)).not.toContainText("You can send");

    // Not taken once more: done, not still sending, and it says when they can go again.
    await open(page, "&state=on&whatsapp=nottaken&meta=refuses");
    await send.click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Send 2 texts" }).click();
    await expect(card(page)).toContainText("You can send 2 texts again at 10:05.");
    await expect(card(page)).not.toContainText("Sending the texts");
    await expect(send).toHaveCount(0);
  });

  test("Meta refused the key on the first press: nothing is known yet, and it can be sent again", async ({ page }) => {
    await open(page, "&whatsapp=unknown");
    await expect(state(page)).toHaveText("Not ready. Meta has not told us yet where the texts stand. Until then the next app is used.");
    await expect(card(page).getByRole("alert")).toContainText("Last time we asked: Meta refused our key.");
    await expect(card(page).getByRole("button", { name: "Send texts to Meta" })).toBeVisible();
  });

  test("on names only the languages guests can get, and says when it is paused", async ({ page }) => {
    await open(page, "&state=on&whatsapp=some");
    await expect(state(page)).toHaveText("On. For guests who said yes to it and read English. Some texts are still missing. For those, and for everyone else, the next app is used.");
    await open(page, "&state=paused&whatsapp=on");
    await expect(state(page)).toContainText("On, but paused. For guests who said yes to it");
    await open(page, "&state=paused&whatsapp=on&role=manager");
    await expect(card(page)).toContainText("On, but paused. Only the owner can set it up.");
  });

  test("no answer from Meta for days: it says so, and the owner can still turn WhatsApp off", async ({ page }) => {
    await open(page, "&state=on&whatsapp=stale");
    await expect(state(page)).toContainText("Not used for now. We could not check our texts with Meta for 2 days");
    await page.locator("summary", { hasText: "General rules" }).click();
    const apps = page.getByRole("group", { name: "Apps we may use" }), use = apps.getByRole("switch", { name: "Use WhatsApp" }), bar = page.getByTestId("settings-save-bar");
    await expect(use).toBeChecked();
    await expect(use).toHaveAccessibleDescription("Not ready now");
    await expect(page.getByRole("list", { name: "Usual app order for guests" }).getByRole("listitem").filter({ hasText: "WhatsApp" })).toContainText("Not ready now");
    // It stays under the finger, so a slip can be undone before it is saved.
    await use.click();
    await expect(use).not.toBeChecked();
    await use.click();
    await expect(bar).toHaveCount(0);
    await use.click();
    await bar.getByRole("button", { name: "Save", exact: true }).click();
    await expect(use).toHaveCount(0);
    expect((await server(page)).config.allowed.whatsapp).toBe(false);

    // While Meta checks the texts there is nothing to turn on, but it is set up.
    await open(page, "&whatsapp=waiting");
    await page.locator("summary", { hasText: "General rules" }).click();
    await expect(apps).toContainText("WhatsAppNot ready now");
    await expect(use).toHaveCount(0);
  });

  test("Meta can't be asked, or does not answer", async ({ page }) => {
    await open(page, "&state=on&whatsapp=unread");
    await expect(card(page).getByRole("alert")).toContainText("Last time we asked: Meta refused our key.");
    await card(page).getByRole("button", { name: "Check with Meta now" }).click();
    await expect(card(page).getByRole("alert")).toHaveCount(0);
  });

  test("a check Meta does not answer stops saying it checks", async ({ page }) => {
    await page.clock.install({ time: new Date("2027-01-04T10:00:00+07:00") });
    await page.goto("/tests/browser/notifications.html?path=/admin/settings&tab=notifications&state=on&whatsapp=waiting&meta=silent");
    await unfold(page);
    await card(page).getByRole("button", { name: "Check with Meta now" }).click();
    await expect(card(page)).toContainText("Checking…");
    await page.clock.fastForward(31_000);
    await expect(card(page)).toContainText("Meta has not answered yet. This page changes by itself when it does.");
  });

  test("the yes on a booking: removed and written down only after a question", async ({ page }) => {
    await page.goto("/tests/browser/index.html?mode=edit&whatsappUpdates=1");
    const sheet = page.getByRole("dialog").first(), question = page.getByRole("alertdialog"), remove = sheet.getByRole("button", { name: "Remove yes" }), record = sheet.getByRole("button", { name: "Record yes" });
    await expect(sheet).toContainText("Yes, from the guest 8 Jan 2025");
    await remove.click();
    await question.getByRole("button", { name: "Keep it" }).click();
    await expect(remove).toBeFocused();
    await remove.click();
    await question.getByRole("button", { name: "Remove yes" }).click();
    await expect(sheet).toContainText("No, yes removed by staff 9 Jan 2025");
    await expect(record).toBeFocused();
    // The button now says the opposite in the same place, so it asks too: a second press writes no yes.
    await record.click();
    await expect(question).toContainText("Record it only if they want booking messages on WhatsApp.");
    await question.getByRole("button", { name: "Not now" }).click();
    await expect(sheet).toContainText("No, yes removed by staff");
    await record.click();
    await question.getByRole("button", { name: "Record yes" }).click();
    await expect(sheet).toContainText("Yes, recorded by staff 9 Jan 2025");
  });

  test("without the website's address: which texts can't go, and only the others are counted", async ({ page }) => {
    await open(page, "&whatsapp=sitemissing");
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText(/\d+ can't be sent to Meta · \d+ not sent to Meta/);
    await card(page).getByRole("button", { name: "Send texts to Meta" }).click();
    await expect(page.getByRole("alertdialog")).not.toContainText("Send 104 texts");
  });

  test("someone who is not the owner sees where it stands, and no buttons", async ({ page }) => {
    await open(page, "&state=on&whatsapp=waiting&role=manager");
    await expect(card(page)).toContainText("Waiting for Meta. Only the owner can set it up.");
    await expect(card(page).getByRole("button")).toHaveCount(0);
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toHaveCount(0);
  });

  test("loading says so", async ({ page }) => {
    await open(page, "&meta=loading");
    await expect(card(page)).toContainText("Loading how WhatsApp is set up…");
  });

  for (const gap of [120, 300]) {
    test(`a second press ${gap} ms later does not mark the next guest as contacted, nor one of the next list`, async ({ page }) => {
      await open(page, "&view=bookings&state=on&whatsapp=on&unsure=1");
      const contacts = page.getByRole("region", { name: "Contact these guests" }), unsure = page.getByRole("region", { name: "We can't tell if this arrived" });
      /** Both presses are made in the page, so a slow machine can't stretch the time between them. The second one is on the next guest's own button, wherever that is by then. */
      const thenOn = async (button: Locator, next: Locator) => {
        await button.evaluate(async (first, { second, wait }) => {
          (first as HTMLButtonElement).click();
          await new Promise((done) => setTimeout(done, wait));
          (second as HTMLButtonElement).click();
        }, { second: await next.elementHandle(), wait: gap });
        await page.waitForTimeout(600);
      };
      const mia = unsure.getByRole("button", { name: "I contacted Mia Laurent" }), jonas = unsure.getByRole("button", { name: "I contacted Jonas Berg" });
      await thenOn(contacts.getByRole("button", { name: "I contacted Ari Lane" }), mia);
      expect([await contacts.getByRole("listitem").count(), await unsure.getByRole("listitem").count()]).toEqual([3, 2]);
      await thenOn(mia, jonas);
      await expect(unsure.getByRole("listitem")).toHaveCount(1);
      await jonas.click();
      await expect(unsure).toHaveCount(0);
    });
  }

  test("Enter twice marks one guest only", async ({ page }) => {
    await open(page, "&view=bookings&state=on&whatsapp=on&unsure=only");
    const rows = page.getByRole("region", { name: "We can't tell if this arrived" }).getByRole("listitem");
    await page.getByRole("button", { name: "I contacted Mia Laurent" }).press("Enter");
    await expect(rows).toBeFocused();
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
    await page.keyboard.press("Enter");
    await expect(rows).toHaveCount(1);
    await expect(rows).toContainText("Jonas Berg");
  });

  test("presses on the WhatsApp card keep what is not saved yet, and don't save it", async ({ page }) => {
    await open(page, "&state=on&whatsapp=nottaken");
    await page.getByRole("switch", { name: "Send Before arrival" }).click();
    const save = page.getByTestId("settings-save-bar").getByRole("button", { name: "Save", exact: true }), question = page.getByRole("alertdialog");
    const kept = async () => {
      await expect(page.getByTestId("stale-notifications")).toHaveCount(0);
      await expect(save).toBeEnabled();
      expect((await server(page)).config.messages.before.on).toBe(true);
    };
    await card(page).getByRole("button", { name: "Send texts to Meta" }).click();
    await question.getByRole("button", { name: "Send 2 texts" }).click();
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("2 waiting for Meta");
    await kept();
    await card(page).getByRole("button", { name: "Check with Meta now" }).click();
    await expect(card(page).locator("summary").filter({ hasText: "Texts" })).toContainText("104 approved");
    await kept();
    // The list opened by itself for the two texts; it does not close under someone reading, now that nothing is wrong.
    await text(page, "Before check-out Approved").click();
    await card(page).getByRole("textbox", { name: "Try it on a phone" }).fill("+66 81 000 0001");
    await card(page).getByRole("button", { name: "Send test" }).click();
    await question.getByRole("button", { name: "Send test" }).click();
    await expect(card(page)).toContainText("Sent to WhatsApp. Check the phone.");
    await kept();
    await save.click();
    await expect.poll(async () => (await server(page)).config.messages.before.on).toBe(false);
  });

  test("messages nobody can tell the fate of have their own list, for staff to ask", async ({ page }) => {
    await open(page, "&view=bookings&state=on&whatsapp=on&unsure=1");
    const unsure = page.getByRole("region", { name: "We can't tell if this arrived" });
    await expect(unsure.getByRole("listitem")).toHaveCount(2);
    await expect(unsure).toContainText("No answer came back, so we don't send it again.");
    await expect(unsure).toContainText("WhatsApp may have arrived 4 Jan, 09:00");
    await expect(page.getByRole("region", { name: "Contact these guests" }).getByRole("listitem")).toHaveCount(4);
    await unsure.getByRole("button", { name: "I contacted Mia Laurent" }).click();
    await expect(unsure.getByRole("listitem")).toHaveCount(1);
    // The keyboard goes to the next row, not onto its button.
    await expect(unsure.getByRole("listitem")).toBeFocused();
    await page.waitForTimeout(600);
    await unsure.getByRole("button", { name: "I contacted Jonas Berg" }).click();
    await expect(unsure).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Emails that can be sent again" }).getByRole("listitem")).toBeFocused();

    // Alone, they are not called messages that did not arrive.
    await open(page, "&view=bookings&state=on&whatsapp=on&unsure=only");
    await expect(page.getByRole("heading", { name: "We can't tell if this arrived" })).toHaveCount(1);
    await expect(page.getByText("Messages that did not arrive")).toHaveCount(0);

    await open(page, "&view=sheet&state=on&whatsapp=on");
    await expect(page.getByRole("region", { name: "Messages" }).first()).toContainText("WhatsApp did not arrive 3 Jan, 09:00: the number can't be reached there");
  });
});

for (const [name, use] of [["phone", { viewport: PHONE, hasTouch: true, isMobile: true }], ["tablet", { viewport: { width: 768, height: 1024 }, hasTouch: true }]] as const) {
  test.describe(name, () => {
    test.use(use);
    test("44 px targets and no sideways scroll", async ({ page }) => {
      await open(page, "&state=on&whatsapp=refused");
      await text(page, "After the stay").tap();
      await card(page).getByRole("tab", { name: "Français" }).tap();
      await card(page).getByRole("textbox", { name: "Try it on a phone" }).fill("12");
      await card(page).getByRole("button", { name: "Send test" }).tap();
      await page.getByRole("alertdialog").getByRole("button", { name: "Send test" }).tap();
      await expect(card(page).getByRole("alert")).toBeVisible();
      await noSidewaysScroll(page);
      const small = await card(page).locator("button:visible, input:visible, summary:visible").evaluateAll((elements) =>
        elements.map((element) => ({ name: element.getAttribute("aria-label") || element.textContent?.trim().slice(0, 40), height: element.getBoundingClientRect().height })).filter((item) => item.height < 44));
      expect(small).toEqual([]);
      await open(page, "&view=bookings&state=on&whatsapp=on&unsure=1");
      await expect(page.getByRole("region", { name: "We can't tell if this arrived" })).toBeVisible();
      await noSidewaysScroll(page);
    });
  });
}

/* The pictures for the report. */
test.describe("screens", () => {
  test.skip(!SCREENS, "Set WHATSAPP_SCREENS to save them.");
  for (const [size, viewport] of [["1280", DESKTOP], ["390", PHONE]] as const) {
    test(`${size}`, async ({ browser }) => {
      test.setTimeout(180_000);
      mkdirSync(SCREENS!, { recursive: true });
      const context = await browser.newContext({ viewport, hasTouch: size === "390", isMobile: size === "390", baseURL: test.info().project.use.baseURL });
      const page = await context.newPage();
      const view = async (name: string) => { await page.screenshot({ path: `${SCREENS}/${name}-${size}.png`, animations: "disabled" }); };
      /** The WhatsApp card alone, whole. */
      const only = async (name: string) => {
        await page.setViewportSize({ width: viewport.width, height: 3600 });
        await card(page).screenshot({ path: `${SCREENS}/${name}-${size}.png`, animations: "disabled" });
        await page.setViewportSize(viewport);
      };
      await open(page);
      await expect(state(page)).toBeVisible();
      await only("01-not-set-up");
      await title(page).scrollIntoViewIfNeeded();
      await open(page, "&whatsapp=connected");
      await only("02-connected-texts-not-sent");
      await card(page).getByRole("button", { name: "Send texts to Meta" }).click();
      await expect(page.getByRole("alertdialog")).toBeVisible();
      await view("03-question-before-sending-texts");
      await open(page, "&whatsapp=waiting");
      await card(page).locator("summary").filter({ hasText: "Texts" }).click();
      await only("04-texts-waiting-for-meta");
      await open(page, "&state=on&whatsapp=ready");
      await card(page).locator("summary").filter({ hasText: "Texts" }).click();
      await text(page, "Booking confirmed, with the trip page").click();
      await card(page).getByRole("textbox", { name: "Try it on a phone" }).fill("+66 81 000 0001");
      await only("05-ready-and-a-test");
      await open(page, "&state=on&whatsapp=refused");
      await text(page, "After the stay").click();
      await only("06-one-text-refused");
      await open(page, "&state=on&whatsapp=on");
      await card(page).scrollIntoViewIfNeeded();
      await view("07-on");
      await open(page, "&state=on&whatsapp=stale");
      await expect(state(page)).toBeVisible();
      await only("11-no-answer-from-meta-for-days");
      await open(page, "&view=bookings&state=on&whatsapp=on&unsure=1");
      await page.setViewportSize({ width: viewport.width, height: 1900 });
      await expect(page.getByRole("region", { name: "We can't tell if this arrived" })).toBeVisible();
      await view("08-cannot-tell-if-it-arrived");
      await page.setViewportSize(viewport);

      await page.goto("/tests/browser/guest-booking.html?whatsappUpdates=1");
      await page.getByTestId("booking-actions").getByRole("button", { name: "Continue", exact: true }).click();
      const tick = page.getByRole("checkbox", { name: /WhatsApp/ });
      await expect(tick).not.toBeChecked();
      await tick.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await view("09-tick-box-on-the-booking-page");
      await page.goto("/tests/browser/index.html?mode=edit&whatsappUpdates=1");
      await page.evaluate(() => document.documentElement.classList.remove("dark"));
      const row = page.getByText(/^Yes, from the guest/);
      await expect(row).toBeVisible();
      await row.evaluate((element) => element.scrollIntoView({ block: "center" }));
      await view("10-yes-row-in-the-booking");
      await context.close();
    });
  }
});
