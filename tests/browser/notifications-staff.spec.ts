import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { expectAtMostSentences } from "./helpers/sentence-budget";

/*
 * Settings › Notifications › Staff (notifications-fixture.tsx) and Link LINE in Team (staff-roles-fixture.tsx).
 * NOTIFICATION_SCREENS=<folder> also saves the screens for the owner's report.
 */
const SCREENS = process.env.NOTIFICATION_SCREENS;
const DESKTOP = { width: 1280, height: 900 }, TABLET = { width: 768, height: 1024 }, PHONE = { width: 390, height: 844 };

// With a fixed clock the browser formats resort times in its own zone, so the zone is the resort's.
test.use({ timezoneId: "Asia/Bangkok" });

async function open(page: Page, query = "") {
  await page.clock.setFixedTime(new Date("2027-01-04T10:00:00+07:00"));
  await page.goto(`/tests/browser/notifications.html?path=/admin/settings&tab=notifications&state=on&line=ready${query}`);
  await page.locator("[data-fixture-ready]").waitFor();
}
const staffTab = (page: Page) => page.getByRole("tab", { name: "Staff" }).click();
const messageRow = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(`^${name} `) });
const saveBar = (page: Page) => page.getByTestId("settings-save-bar");
const saved = (page: Page) => page.evaluate(() => (window as unknown as { fixture: { server(): unknown } }).fixture.server()) as Promise<{
  config: { messages: Record<string, { on: boolean; people?: string[]; times?: { id?: string; at?: string }[]; plan?: { order: string[] } }> };
}>;
const noSidewaysScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
async function bigEnough(page: Page, scope: string) {
  const small = await page.locator(`${scope} button:visible, ${scope} input[type=checkbox]:visible, ${scope} a[href]:visible`)
    .evaluateAll((items) => items.map((item) => ({ label: item.getAttribute("aria-label") ?? item.textContent, box: item.getBoundingClientRect() }))
      .filter(({ box }) => box.width < 44 || box.height < 44).map(({ label, box }) => `${label} ${box.width}x${box.height}`));
  expect(small).toEqual([]);
}
async function shoot(page: Page, name: string) {
  if (!SCREENS) return;
  mkdirSync(SCREENS, { recursive: true });
  await page.screenshot({ path: `${SCREENS}/${name}.png`, fullPage: false });
}

test("LINE linked but turned off goes by email, until it is switched on", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page);
  await staffTab(page);
  await messageRow(page, "New booking").click();
  const ben = page.getByRole("list", { name: "Who gets New booking" }).getByRole("listitem").filter({ hasText: "Ben Sample" });
  await expect(ben).toContainText("Email, while LINE is off");
  await expect(messageRow(page, "New booking")).not.toContainText("LINE");
  await page.locator("summary", { hasText: "General rules" }).click();
  await page.getByRole("switch", { name: "Use LINE" }).click();
  await expect(ben).toContainText("LINE linked");
  await expect(ben).not.toContainText("LINE is off");
  await expect(messageRow(page, "New booking")).toContainText("LINE");
});

test("the staff messages, who gets each, and one Save bar", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page);
  await staffTab(page);
  for (const name of ["New booking", "Guest needs help in chat", "Your appointment changed", "Your work tomorrow", "A month is ready to close"]) await expect(messageRow(page, name)).toBeVisible();
  await expect(messageRow(page, "Your work tomorrow")).toContainText("The day before, at 18:00");
  // Asked for beside Mark paid, so it has no switch here.
  await expect(messageRow(page, "Your pay was sent")).toHaveCount(0);
  await messageRow(page, "A month is ready to close").click();
  await expect(page.getByRole("list", { name: "Who gets A month is ready to close" }).getByRole("listitem")).toHaveText([/Owner Sample/]);
  await expect(page.getByRole("region", { name: "These staff messages didn't arrive" })).toHaveCount(0);

  await messageRow(page, "New booking").click();
  const people = page.getByRole("list", { name: "Who gets New booking" });
  await expect(people.getByRole("listitem")).toHaveText([/Ben Sample.*Email, while LINE is off/, /Dao Sample.*Can't be reached/, /Mali Sample.*Email, while LINE is off/, /Owner Sample.*Email only/]);
  await expect(page.getByText("Your ‘New direct booking’ email still comes, unless an owner you choose here gets it.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Apps for New booking" }).getByRole("listitem")).toHaveCount(2);
  // The rule about the owner's email, and what the choice does. Nothing else explains.
  await expectAtMostSentences(page.locator("#message-newb"), 2);
  const ben = people.getByRole("switch", { name: "New booking for Ben Sample" });
  await ben.click();
  await expect(ben).toBeFocused();
  await expect(messageRow(page, "New booking")).toContainText("1 person");
  await expect(saveBar(page)).toHaveCount(1);
  await expect(page.getByText(/guest.?s messages change/i)).toHaveCount(0);
  await saveBar(page).getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await saved(page)).config.messages.newb.people).toEqual(["staffGrant:desk"]);
});

test("therapist messages list therapists; tomorrow has one time and keeps its id", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page);
  await staffTab(page);
  await messageRow(page, "Your appointment changed").click();
  await expect(page.getByText("Each goes only to the therapist concerned.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Who gets Your appointment changed" }).getByRole("listitem")).toHaveText([/Dao Sample/, /Mali Sample/]);
  await expectAtMostSentences(page.locator("#message-smoved"), 2);
  await messageRow(page, "Your work tomorrow").click();
  const before = (await saved(page)).config.messages.tomorrow.times!;
  await expect(page.getByRole("button", { name: "Add another time" })).toHaveCount(0);
  await page.getByRole("button", { name: /^Time of day/ }).click();
  await page.getByRole("combobox", { name: "Time of day hour" }).click();
  await page.getByRole("option", { name: "17" }).click();
  await page.keyboard.press("Escape");
  await saveBar(page).getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => (await saved(page)).config.messages.tomorrow.times).toEqual([{ ...before[0], at: "17:00" }]);
});

test("a manager has no Staff tab", async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await open(page, "&role=manager");
  await expect(page.getByRole("tab", { name: "Stays" })).toBeVisible();
  await expect(page.getByRole("tab", { name: "Staff" })).toHaveCount(0);
});

for (const [size, viewport] of [["1280", DESKTOP], ["768", TABLET], ["390", PHONE]] as const) {
  test(`${size}: nothing cut off, 44 px targets, and what didn't arrive`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await open(page, "&staff=failed");
    await staffTab(page);
    await noSidewaysScroll(page);
    await page.getByRole("tab", { name: "Staff" }).evaluate((tab) => tab.scrollIntoView({ block: "start", behavior: "instant" }));
    await shoot(page, `staff-tab-${size}`);
    const failed = page.getByRole("region", { name: "These staff messages didn't arrive" });
    await expect(failed.getByRole("listitem")).toHaveCount(3);
    await expect(failed).toContainText("no free LINE messages were left");
    await failed.evaluate((section) => section.scrollIntoView({ block: "center", behavior: "instant" }));
    await shoot(page, `staff-not-arrived-${size}`);
    await messageRow(page, "New booking").click();
    await expect(page.getByRole("list", { name: "Who gets New booking" })).toBeVisible();
    await noSidewaysScroll(page);
    await bigEnough(page, "#message-newb");
    await page.getByRole("list", { name: "Who gets New booking" }).evaluate((list) => list.scrollIntoView({ block: "center", behavior: "instant" }));
    await shoot(page, `staff-people-${size}`);
  });

  test(`${size}: Link LINE in Team, linked and unlinked`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/tests/browser/staff-roles.html?view=settings&tab=team&line=unlinked");
    await page.locator("[data-fixture-ready]").waitFor();
    await page.getByRole("button", { name: "Link LINE for Mint" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Link LINE" }).click();
    await expect(dialog.getByRole("img", { name: "QR code to link LINE" })).toBeVisible();
    await expect(dialog.getByText("Scan with their phone, then press send in LINE.")).toBeFocused();
    await noSidewaysScroll(page);
    await bigEnough(page, "[role=dialog]");
    await shoot(page, `link-line-code-${size}`);

    await page.goto("/tests/browser/staff-roles.html?view=settings&tab=team&line=linked");
    await page.locator("[data-fixture-ready]").waitFor();
    await page.getByRole("button", { name: "Link LINE for Mint" }).click();
    await expect(dialog).toContainText("LINE linked");
    await shoot(page, `link-line-linked-${size}`);
    const box = async () => (await dialog.boundingBox())!;
    const before = await box();
    await dialog.getByRole("button", { name: "Unlink LINE" }).click();
    await expect(dialog.getByText("LINE unlinked.")).toBeFocused();
    // Nothing moved, and there is no button a second tap could hit.
    expect(await box()).toEqual(before);
    await expect(dialog.getByRole("button", { name: /Link LINE/ })).toHaveCount(0);
  });
}
