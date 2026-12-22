import { expect, test, type Locator, type Page } from "@playwright/test";
import { DESK_NOW } from "./helpers/desk-taps";

/*
 * The menus, pickers and chips that marketing quick tasks (briefs A–G) added or changed, on a 390px
 * phone with real taps: no force, no dispatchEvent, no click from page script. A modal dialog or sheet
 * turns off pointer events on <body>, so a popup portaled there opens but takes no taps, which a DOM
 * click never notices. Each case opens its fixture, opens the control and taps one item.
 */
test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, permissions: ["clipboard-read", "clipboard-write"] });

let pageErrors: string[] = [];
test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
});
test.afterEach(() => expect(pageErrors).toEqual([]));

const visible = (locator: Locator) => locator.locator("visible=true").first();
const dataset = async (page: Page, key: string) => JSON.parse((await page.locator("body").getAttribute(`data-${key}`)) ?? "null");

/** Taps a select open and taps an option other than the current one (and other than "+ New campaign"). */
async function pickAnother(page: Page, combobox: Locator) {
  await combobox.tap();
  const option = page.locator('[role="option"]:not([aria-selected="true"])').filter({ hasNotText: "New campaign" }).first();
  await expect(option).toBeVisible();
  const label = (await option.innerText()).split("\n")[0]!.trim();
  await option.tap();
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await expect(combobox).toContainText(label);
}

test.describe("A · coupons", () => {
  test("a list row's ⋯ menu: Pause", async ({ page }) => {
    await page.goto("/tests/browser/marketing-coupons.html?scenario=list");
    await page.locator("[data-fixture-ready]").waitFor();
    await visible(page.getByRole("button", { name: "More actions for SONGKRAN-15" })).tap();
    await page.locator("[data-radix-popper-content-wrapper]").getByRole("button", { name: "Pause", exact: true }).tap();
    await expect.poll(async () => (await dataset(page, "calls"))?.map((call: { args: unknown }) => call.args)).toContainEqual(
      expect.objectContaining({ couponId: "songkran15", status: "paused" }),
    );
  });
});

test.describe("B · links and campaigns", () => {
  const open = async (page: Page, scenario: string) => {
    await page.goto(`/tests/browser/marketing-links.html?scenario=${scenario}`);
  };

  test("New link sheet: the Campaign picker and Opens", async ({ page }) => {
    await open(page, "new-link");
    const sheet = page.getByRole("dialog", { name: "New link" });
    await pickAnother(page, sheet.getByRole("combobox", { name: "Campaign" }));
    await pickAnother(page, sheet.getByRole("combobox", { name: "Opens" }));
  });

  test("a campaign row's menu: Add spend, then a date chip in the dialog", async ({ page }) => {
    await open(page, "campaign-menu");
    await page.getByRole("button", { name: "Add spend" }).tap();
    const dialog = page.getByRole("dialog", { name: "Add spend" });
    await dialog.getByRole("radio", { name: "Last week" }).tap();
    await expect(dialog.getByRole("radio", { name: "Last week" })).toHaveAttribute("aria-checked", "true");
  });

  test("New campaign sheet: a preset chip", async ({ page }) => {
    await open(page, "new-campaign");
    const preset = page.getByRole("dialog", { name: "New campaign" }).getByRole("button", { name: "LINE · Rich menu" });
    await preset.tap();
    await expect(preset).toHaveAttribute("aria-pressed", "true");
  });
});

test.describe("C · profitability", () => {
  test("Identify customer: another match, then Confirm", async ({ page }) => {
    await page.goto("/tests/browser/profitability.html?scenario=identify");
    await expect(page.locator("body[data-scenario-ready]")).toBeAttached();
    const editor = page.locator('[data-slot="customer-assignment"]');
    const second = editor.getByRole("radio").nth(1);
    await second.tap();
    await expect(second).toBeChecked();
    await editor.getByRole("button", { name: "Confirm customer" }).tap();
    await expect.poll(() => dataset(page, "identify-customer")).toMatchObject({ appointmentId: "appt-2611-0142" });
  });
});

test.describe("D · chats and customers", () => {
  // The chat's own real-tap cases (Insert › Coupon… and Tracked link…) are in marketing-touchpoints.spec.ts.
  for (const view of ["page", "quick"] as const)
    test(`To chase › Copy offer link in the ${view === "quick" ? "quick view dialog" : "profile page"}`, async ({ page }) => {
      await page.goto(`/tests/browser/customer-profile.html?scenario=chase-review${view === "quick" ? "&view=quick" : ""}`);
      await page.locator("[data-fixture-ready]").first().waitFor({ state: "attached" });
      // The quick view opens on its first tab.
      if (view === "quick") await page.getByRole("dialog").getByRole("tab", { name: "Activity" }).tap();
      await visible(page.getByTestId("chase-copy-offer")).tap();
      await page.getByRole("menuitem", { name: /COMEBACK10/ }).tap();
      await expect(page.getByText("COMEBACK10 link copied. Paste it in your message.")).toBeVisible();
      expect(await page.evaluate(() => navigator.clipboard.readText())).toMatch(/^https?:\/\/[^/]+\/welcome-back$/);
    });
});

test.describe("E · desk Heard from", () => {
  const openDesk = async (page: Page, scenario: string) => {
    await page.clock.setFixedTime(DESK_NOW);
    await page.goto(`/tests/browser/booking-desk.html?scenario=${scenario}`);
    await expect(page.locator("body")).toHaveAttribute("data-scenario-ready", scenario, { timeout: 15_000 });
  };

  test("New booking dialog: a Heard from chip", async ({ page }) => {
    await openDesk(page, "new-booking-heard-from");
    const chips = page.getByRole("dialog", { name: "New booking" }).getByRole("group", { name: "Heard from (optional)" });
    await chips.getByRole("button", { name: "LINE" }).tap();
    await expect(chips.getByRole("button", { pressed: true })).toHaveText(["LINE"]);
  });

  test("the stay's sheet: a Heard from chip saves", async ({ page }) => {
    await openDesk(page, "stay-heard-from");
    const source = page.getByRole("dialog", { name: "Ken Tanaka", exact: true }).getByTestId("booking-heard-from");
    await source.getByRole("group", { name: "Heard from" }).getByRole("button", { name: "Walk-in" }).tap();
    await expect(source.getByRole("status")).toHaveText("Saved: Walk-in.");
  });
});

test.describe("G · affiliates", () => {
  const open = async (page: Page, scenario: string) => {
    await page.goto(`/tests/browser/marketing-affiliates.html?scenario=${scenario}`);
    await expect(page.locator("body")).toHaveAttribute("data-scenario-ready", scenario);
  };

  test("Review: who gets the credit", async ({ page }) => {
    await open(page, "review-badge");
    // The open row may have one claimant; the two-claim row BK-24130 has a choice.
    const groups = page.getByRole("radiogroup", { name: "Who gets the credit" }).locator("visible=true");
    if ((await groups.count()) === 0) await page.getByRole("button", { name: /BK-24130/ }).tap();
    const group = groups.first();
    const name = (await group.getByRole("radio", { checked: false }).first().innerText()).trim();
    await group.getByRole("radio", { name, exact: true }).tap();
    await expect(group.getByRole("radio", { name, exact: true })).toHaveAttribute("aria-checked", "true");
  });

  test("Invite partner sheet: the Campaign picker's + New campaign", async ({ page }) => {
    await open(page, "invite");
    const sheet = page.getByRole("dialog");
    // The fixture has one campaign, already chosen: the other item is + New campaign.
    await sheet.getByRole("combobox", { name: "Campaign" }).tap();
    await page.getByRole("option", { name: "+ New campaign" }).tap();
    await expect(sheet.getByRole("textbox", { name: /New campaign name/ })).toBeVisible();
  });
});
