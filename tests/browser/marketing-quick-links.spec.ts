import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

// Marketing "frequent tasks, fewer clicks" on Links & QR and Campaigns (marketing-links.html).
const open = (page: Page, scenario: string, theme = "light") => page.goto(`/tests/browser/marketing-links.html?scenario=${scenario}&theme=${theme}`);
// The fixture records calls on document.body.dataset (so `saveLink` is the data-save-link attribute).
const recorded = async (page: Page, key: string) => JSON.parse((await page.evaluate((name) => document.body.dataset[name], key)) ?? "null");

async function audit(page: Page, width: number, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth), "no sideways scroll").toBeLessThanOrEqual(width);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  if (process.env.CAPTURE_SCREENSHOTS === "1") await page.screenshot({ path: test.info().outputPath(`${name}.png`), fullPage: false });
}

const SCENARIOS = ["new-link", "link-live", "picker-new", "new-campaign", "campaign-menu", "spend-chips", "links-results", "links-partial"] as const;
/** The column's own 30 days (fixture today 2026-11-09), as every Results link names them. */
const DAYS = "preset=last30&from=2026-10-10&to=2026-11-08";
const SHOWS: Record<(typeof SCENARIOS)[number], (page: Page, width: number) => Promise<void>> = {
  "new-link": async (page) => {
    const sheet = page.getByRole("dialog", { name: "New link" });
    await expect(sheet.getByRole("textbox", { name: "Name" })).toHaveValue("Instagram story · Songkran");
    await expect(sheet.getByText("auraliscove.co/instagram-story-songkran")).toBeVisible();
    await expect(sheet.getByRole("combobox", { name: "Campaign" })).toContainText("Songkran 2027 · Instagram");
    await expect(sheet.getByRole("combobox", { name: "Opens" })).toBeVisible();
    // Slug edit, language, coupon and entry wait under More.
    await expect(sheet.getByRole("textbox", { name: "Short link" })).toHaveCount(0);
    await expect(sheet.getByRole("button", { name: "Create & copy" })).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Save draft" })).toBeVisible();
  },
  "link-live": async (page) => {
    await expect(page.getByText("Link live · Copied")).toBeVisible();
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  },
  "picker-new": async (page) => {
    const sheet = page.getByRole("dialog", { name: "New link" });
    await expect(sheet.getByText("New campaign name · reports as other · referral")).toBeVisible();
    await expect(sheet.getByRole("button", { name: "Create", exact: true })).toBeVisible();
    // Shown from the start, the campaign field doesn't take focus from the link form.
    await expect(sheet.getByRole("textbox", { name: /^New campaign name/ })).not.toBeFocused();
  },
  "new-campaign": async (page) => {
    const sheet = page.getByRole("dialog", { name: "New campaign" });
    const presets = sheet.getByRole("group", { name: "Presets" }).getByRole("button");
    await expect(presets).toHaveText(["Facebook · Always on", "Google Maps · Profile", "Instagram · Always on", "LINE · Rich menu"]);
    await expect(sheet.getByRole("button", { name: "Create & start" })).toBeVisible();
  },
  "campaign-menu": async (page) => {
    await expect(page.getByRole("button", { name: "Add spend" })).toBeVisible();
  },
  "spend-chips": async (page) => {
    const dialog = page.getByRole("dialog", { name: "Add spend" });
    await expect(dialog.getByRole("radiogroup", { name: "Quick dates" })).toBeVisible();
    await expect(dialog.getByRole("radio", { name: "This month" })).toHaveAttribute("aria-checked", "true");
  },
  "links-results": async (page, width) => {
    // A table column on wide screens; on phones and tablets each card links its own results.
    if (width >= 1024) await expect(page.getByRole("columnheader", { name: /Bookings · Net · 30 d/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^Results for \/f: 4 bookings/ })).toHaveAttribute("href", `/admin/marketing/dashboard?breakdown=link&link=l-f&${DAYS}`);
    await expect(page.getByRole("button", { name: "Publish /spa-week first" }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Copy auraliscove.co/spa-week" })).toHaveCount(0);
    await expect(page.getByText("Partial")).toHaveCount(0);
  },
  "links-partial": async (page) => {
    await expect(page.getByText("Partial").filter({ visible: true })).toHaveCount(1);
    await expect(page.getByRole("button", { name: "Why the figures are partial" }).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Results for /f: at least 4 bookings, at least ฿86,400 net, last 30 days" }).filter({ visible: true })).toHaveCount(1);
    await expect(page.getByRole("link", { name: "Results for /songkran-reel: not counted, the read stopped early" }).filter({ visible: true })).toHaveCount(1);
  },
};

for (const theme of ["light", "dark"]) for (const width of [390, 1280]) for (const scenario of SCENARIOS) {
  test(`${scenario} ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await open(page, scenario, theme);
    await SHOWS[scenario](page, width);
    await audit(page, width, `${scenario}-${width}-${theme}`);
  });
}

test("Create & copy saves the link live, copies it and offers Undo back to draft", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  // The whole list, so the sheet closes and the list shows its toast, as on the real page.
  await open(page, "links-results");
  await page.getByRole("button", { name: "New link" }).click();
  const sheet = page.getByRole("dialog", { name: "New link" });
  await sheet.getByRole("textbox", { name: "Name" }).fill("Instagram story · Songkran");
  // Three campaigns are active and this device has none remembered, so choose one.
  await sheet.getByRole("combobox", { name: "Campaign" }).click();
  await page.getByRole("option", { name: "Songkran 2027 · Instagram" }).click();
  await sheet.getByRole("button", { name: "Create & copy" }).click();
  await expect(page.getByText("Link live · Copied")).toBeVisible();
  await expect(sheet).toBeHidden();
  expect(await recorded(page, "saveLink")).toMatchObject({ slug: "instagram-story-songkran", campaignId: "c-sk", publish: true });
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("https://auraliscove.co/instagram-story-songkran");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => recorded(page, "setStatus")).toEqual({ linkId: "l-new", status: "draft", expectedStatus: "active" });
  // The next new link starts on the campaign this one used.
  await page.getByRole("button", { name: "New link" }).click();
  await expect(page.getByRole("dialog", { name: "New link" }).getByRole("combobox", { name: "Campaign" })).toContainText("Songkran 2027 · Instagram");
});

test("Create & copy starts a campaign made in the form along with the link", async ({ page, context, baseURL }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: baseURL });
  await open(page, "picker-new");
  const sheet = page.getByRole("dialog", { name: "New link" });
  await sheet.getByRole("textbox", { name: "Name", exact: true }).fill("LINE broadcast · Songkran");
  await expect(sheet.getByRole("textbox", { name: /^New campaign name/ })).toHaveValue("LINE broadcast · Songkran");
  await sheet.getByRole("button", { name: "Create", exact: true }).click();
  await expect(sheet.getByText("New draft. Create & copy starts it too.")).toBeVisible();
  await sheet.getByRole("button", { name: "Create & copy" }).click();
  await expect.poll(() => recorded(page, "saveLink")).toMatchObject({ campaignId: "c-new", publish: true, startCampaign: true });
  await expect.poll(() => recorded(page, "done")).toMatchObject({ made: { live: true, campaignStarted: true } });
});

test("a slug that follows the name skips one already used", async ({ page }) => {
  await open(page, "new-link");
  const sheet = page.getByRole("dialog", { name: "New link" });
  await sheet.getByRole("textbox", { name: "Name" }).fill("Spa week");
  await expect(sheet.getByText("auraliscove.co/spa-week-2")).toBeVisible();
  await expect(sheet.getByText("is free")).toBeVisible();
});

test("a slug typed by hand stops following the name", async ({ page }) => {
  await open(page, "new-link");
  const sheet = page.getByRole("dialog", { name: "New link" });
  await sheet.getByRole("button", { name: "Edit", exact: true }).click();
  const slug = sheet.getByRole("textbox", { name: "Short link" });
  await expect(slug).toBeFocused();
  await slug.fill("sk-story");
  await sheet.getByRole("textbox", { name: "Name" }).fill("Instagram story · Songkran week");
  await expect(slug).toHaveValue("sk-story");
  await sheet.getByRole("button", { name: "Save draft" }).click();
  expect(await recorded(page, "saveLink")).toMatchObject({ slug: "sk-story", name: "Instagram story · Songkran week" });
  expect(await recorded(page, "saveLink")).not.toHaveProperty("publish");
});

test("a preset chip fills the campaign and Create & start starts it", async ({ page }) => {
  await open(page, "new-campaign");
  const sheet = page.getByRole("dialog", { name: "New campaign" });
  await sheet.getByRole("button", { name: "LINE · Rich menu" }).click();
  await expect(sheet.getByRole("button", { name: "LINE · Rich menu" })).toHaveAttribute("aria-pressed", "true");
  await sheet.getByRole("textbox", { name: "Name" }).fill("LINE · Songkran broadcast");
  await sheet.getByRole("button", { name: "Create & start" }).click();
  expect(await recorded(page, "saveCampaign")).toMatchObject({ name: "LINE · Songkran broadcast", source: "line", medium: "messaging", start: true });
});

test("last week's spend from the campaign row: menu, Add spend, chip, amount, save", async ({ page }) => {
  await open(page, "campaign-menu");
  await page.getByRole("button", { name: "Add spend" }).click();
  const dialog = page.getByRole("dialog", { name: "Add spend" });
  await expect(dialog).toContainText("Enter what Songkran 2027 · Instagram cost.");
  await dialog.getByRole("radio", { name: "Last week" }).click();
  await dialog.getByPlaceholder("12,000").fill("4,500");
  await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
  await expect(dialog).toBeHidden();
  const spend = await recorded(page, "spend");
  expect(spend).toMatchObject({ campaignId: "c-sk", amount: 450000 });
  // Monday to Sunday before this week, whatever day the spec runs.
  expect(new Date(`${spend.from}T00:00:00Z`).getUTCDay()).toBe(1);
  expect(new Date(`${spend.to}T00:00:00Z`).getUTCDay()).toBe(0);
});

test("the spend dialog remembers the last chip on this device", async ({ page }) => {
  await open(page, "spend-chips");
  const dialog = page.getByRole("dialog", { name: "Add spend" });
  await dialog.getByRole("radio", { name: "Yesterday" }).click();
  await dialog.getByPlaceholder("12,000").fill("900");
  await dialog.getByRole("button", { name: "Add spend", exact: true }).click();
  expect(await recorded(page, "spend")).toMatchObject({ from: "2026-11-08", to: "2026-11-08" });
  await open(page, "spend-chips");
  await expect(page.getByRole("dialog", { name: "Add spend" }).getByRole("radio", { name: "Yesterday" })).toHaveAttribute("aria-checked", "true");
});

for (const width of [320, 390]) for (const size of [16, 24]) {
  test(`${width}px, ${size}px text: a create sheet's main button takes the width and nothing is cut (86)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 });
    for (const [scenario, title, main] of [["new-link", "New link", "Create & copy"], ["new-campaign", "New campaign", "Create & start"]] as const) {
      await open(page, scenario);
      await page.addStyleTag({ content: `html { font-size: ${size}px; }` });
      const sheet = page.getByRole("dialog", { name: title });
      const buttons = [main, "Cancel", "Save draft"].map((name) => sheet.getByRole("button", { name, exact: true }));
      for (const button of buttons) {
        await expect(button).toBeVisible();
        expect(await button.evaluate((element) => element.scrollWidth <= element.clientWidth + 1 && element.getBoundingClientRect().right <= innerWidth)).toBe(true);
      }
      const [first, cancel, draft] = await Promise.all(buttons.map(async (button) => (await button.boundingBox())!));
      // The footer is inset by 1.25rem a side.
      expect(first!.width).toBeGreaterThan(width - size * 2.5 - 2);
      expect(Math.min(cancel!.y, draft!.y)).toBeGreaterThanOrEqual(first!.y + first!.height);
    }
  });
}
