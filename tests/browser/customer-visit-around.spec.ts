import { expect, test, type Page } from "@playwright/test";

/* Around the visit page: the ways into it from the desk pages, the settings link, and erasing a customer. */
const URL = "/tests/browser/customer-visit.html";
const at = (path: string, more = "switches=on&as=owner") => `${URL}?${more}&path=${encodeURIComponent(path)}`;
const noSideScroll = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

for (const width of [390, 1280]) {
  test.describe(`around the page at ${width} px`, () => {
    test.use({ hasTouch: true, viewport: { width, height: 900 } });

    test("Today and the calendar open the visit; off, they are as before", async ({ page }, info) => {
      test.setTimeout(90_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.goto(at("/admin/today"));
      const visit = page.getByRole("link", { name: /^Open visit:/ }).first();
      await expect(visit).toBeVisible({ timeout: 30_000 });
      expect((await visit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`today-${width}.png`), fullPage: true });
      await visit.tap();
      await expect(page.getByRole("list", { name: "Steps" })).toBeVisible();

      // The calendar's appointment sheet and the hotel's booking sheet, from the rows that open them.
      for (const [from, sheetName] of [['a[href*="appointment="]', /Appointment/], ['a[href*="booking="]', /.+/]] as const) {
        await page.goto(at("/admin/today"));
        await page.locator(`main ${from}`).first().tap({ timeout: 30_000 });
        const sheet = page.getByRole("dialog", { name: sheetName });
        await expect(sheet.getByRole("link", { name: "Open visit" })).toBeVisible({ timeout: 30_000 });
        await noSideScroll(page);
        await page.screenshot({ path: info.outputPath(`${from.includes("appointment") ? "appointment" : "booking"}-${width}.png`) });
      }

      await page.goto(at("/admin/today", "switches=off&as=owner"));
      await expect(page.getByRole("heading", { name: "Upcoming spa appointments" }).or(page.getByRole("heading", { name: "Arrivals today" })).first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByRole("link", { name: /^Open visit/ })).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("Customer settings from the list, and erasing by the owner", async ({ page }, info) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto(at("/admin/customers?scope=today"));
      const settings = page.getByRole("main").getByRole("link", { name: "Customer settings" });
      await expect(settings).toBeVisible({ timeout: 30_000 });
      expect((await settings.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`list-${width}.png`) });

      await page.goto(at("/admin/customers/anna?tab=profile", "switches=erase&as=owner"));
      await page.getByRole("button", { name: /More actions|More customer actions/i }).first().tap({ timeout: 30_000 });
      await page.getByRole("menuitem", { name: "Erase customer…" }).tap();
      const dialog = page.getByRole("dialog", { name: "Erase customer" });
      // A stay or a bill still open is named, with what to do and the way to it.
      await expect(dialog.getByText("Finish these first")).toBeVisible();
      expect(await dialog.getByRole("link").count()).toBeGreaterThan(0);
      await expect(dialog.getByText(/^Points:/)).toBeVisible();
      await noSideScroll(page);
      await page.screenshot({ path: info.outputPath(`erase-${width}.png`) });
      // Looking is allowed; erasing is not while something is open.
      await dialog.getByRole("button", { name: "Look for their records" }).tap();
      await dialog.getByRole("button", { name: /^Next/ }).tap({ timeout: 60_000 });
      await dialog.getByRole("textbox").fill((await page.locator("h1").first().textContent())!.trim());
      await expect(dialog.getByRole("button", { name: "Erase customer" })).toBeDisabled();
      await expect(dialog.getByText("Finish these first")).toBeVisible();
      await dialog.getByRole("button", { name: "Back to the list" }).tap();
      await expect(dialog.getByRole("button", { name: "Look again" })).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await page.getByRole("button", { name: /More actions|More customer actions/i }).first().tap();
      await page.getByRole("menuitem", { name: "Erase customer…" }).tap();
      // The list is kept: closing lost nothing.
      await expect(dialog.getByRole("button", { name: /^Next/ })).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();

      // Nobody but the owner is offered it.
      await page.goto(at("/admin/customers/anna?tab=profile", "switches=erase&as=manager"));
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 30_000 });
      const more = page.getByRole("button", { name: /More actions|More customer actions/i }).first();
      if (await more.count()) {
        await more.tap();
        await expect(page.getByRole("menuitem", { name: "Erase customer…" })).toHaveCount(0);
      }
      expect(errors).toEqual([]);
    });
  });
}

for (const width of [390, 1280]) {
  test(`customer links in chats, on the guest card and in Checkout's quick view lead to the page at ${width} px`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    type Fixture = { customers: Record<string, string>; addChat: (id: string) => Promise<string>; as: (person: string, href: string) => void };
    await page.goto(at("/admin/today"));
    await expect(page.getByRole("link", { name: /^Open visit:/ }).first()).toBeVisible({ timeout: 30_000 });
    const { chat, anna } = await page.evaluate(async () => {
      const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
      return { chat: await fixture.addChat(fixture.customers.anna), anna: fixture.customers.anna };
    });
    const open = (href: string) => page.evaluate((to) => (window as unknown as { visitFixture: Fixture }).visitFixture.as("owner", to), href);

    await open(`/admin/chats?session=${chat}`);
    const inChat = page.getByRole("link", { name: /^View customer:/ }).first();
    if (!(await inChat.isVisible())) await page.getByRole("button", { name: /details|guest info|info/i }).first().click({ timeout: 30_000 });
    await expect(inChat).toBeVisible({ timeout: 30_000 });
    await expect(inChat).toHaveAttribute("href", `/admin/customers/${anna}`);
    await page.screenshot({ path: info.outputPath(`chat-${width}.png`) });

    await open("/admin/today");
    await page.locator('main a[href*="booking="]').first().click({ timeout: 30_000 });
    const guest = page.getByRole("dialog").getByRole("link", { name: /^View .+ \(opens in a new tab\)$|^View customer/ }).first();
    await guest.scrollIntoViewIfNeeded({ timeout: 30_000 });
    await expect(guest).toHaveAttribute("href", /^\/admin\/customers\/[^?]+$/);
    await page.screenshot({ path: info.outputPath(`guest-${width}.png`) });

    await open(`/admin/customers/${anna}?tab=money`);
    await page.getByRole("button", { name: "Take payment" }).first().click({ timeout: 30_000 });
    await expect(page.getByRole("link", { name: /^Back to / })).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: /Anna/ }).first().click();
    await page.getByRole("button", { name: "Quick view" }).click();
    const full = page.getByRole("link", { name: "Open full profile" });
    await expect(full).toBeVisible({ timeout: 30_000 });
    await full.scrollIntoViewIfNeeded();
    await noSideScroll(page);
    await page.screenshot({ path: info.outputPath(`quick-view-${width}.png`) });
    await full.click();
    await expect(page.getByRole("list", { name: "Steps" })).toBeVisible({ timeout: 30_000 });
    expect(errors).toEqual([]);
  });
}

for (const [width, theme] of [[390, "light"], [390, "dark"], [768, "light"], [768, "dark"], [1280, "light"], [1280, "dark"]] as const) {
  test(`the owner looks, ticks, erases and sees what they left at ${width} px, ${theme}`, async ({ page }, info) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width, height: 900 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${width}-${theme}.png`) });
    const fits = async () => {
      await noSideScroll(page);
      const box = page.getByRole("dialog");
      if (await box.count()) expect(await box.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);
    };
    type Fixture = { extra: (method: string, ...args: unknown[]) => Promise<string>; as: (person: string, href: string) => void };
    await page.goto(at("/admin/today", "switches=erase&as=owner"));
    await expect(page.getByRole("link", { name: /^Open visit:/ }).first()).toBeVisible({ timeout: 30_000 });
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.evaluate(async () => {
      const fixture = (window as unknown as { visitFixture: Fixture }).visitFixture;
      fixture.as("owner", `/admin/customers/${await fixture.extra("addErasable", 60)}?tab=profile`);
    });
    await page.getByRole("button", { name: /More actions|More customer actions/i }).first().click({ timeout: 30_000 });
    await page.getByRole("menuitem", { name: "Erase customer…" }).click();
    const dialog = page.getByRole("dialog", { name: "Erase customer" });
    await expect(dialog.getByText("Issued tax papers keep what they say.")).toBeVisible();
    await expect(dialog.getByText("Finish these first")).toHaveCount(0);
    await fits();
    await shot("1-before");

    await dialog.getByRole("button", { name: "Look for their records" }).click();
    await expect(dialog.getByRole("heading", { name: "Chats" })).toBeVisible({ timeout: 60_000 });
    // Nothing is ticked in advance.
    await expect(dialog.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Next: nothing ticked" })).toBeVisible();
    await expect(dialog.getByText(/Wilhelmina/)).toBeVisible();
    await fits();
    await shot("2-list");
    for (const target of [dialog.getByRole("link", { name: /^Open / }).first(), dialog.getByRole("button", { name: /^Tick all/ })]) expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);

    await dialog.getByRole("button", { name: /^Tick all with their number now/ }).click();
    await expect(dialog.getByRole("checkbox", { name: /Wilhelmina/ })).toBeChecked();
    // A stay still to come is left for its own tick.
    await expect(dialog.getByRole("checkbox", { name: /Nils Later/ })).not.toBeChecked();
    // The friend's stay is not theirs.
    await dialog.getByRole("checkbox", { name: /Wilhelmina/ }).click();
    await expect(dialog.getByRole("checkbox", { name: /Wilhelmina/ })).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: /Swap 7 / })).toHaveCount(1);
    await dialog.getByRole("button", { name: "Show more" }).click();
    await expect(dialog.getByRole("button", { name: "Show more" })).toBeHidden();
    await shot("3-ticked");
    await dialog.getByRole("button", { name: /^Next: 3 records ticked/ }).click();
    await expect(dialog.getByText("Erase Pim Testcase for good?")).toBeVisible();
    await expect(dialog.getByText("This can’t be undone.")).toBeVisible();
    const erase = dialog.getByRole("button", { name: "Erase customer" });
    await expect(erase).toBeDisabled();
    await dialog.getByRole("textbox").fill("Pim Testcase");
    await fits();
    await shot("4-confirm");
    await erase.click();

    const left = page.getByRole("region", { name: "Erasing" });
    await expect(left.getByRole("heading", { name: "Erased. You left these: 63 records" })).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/Pim Testcase|Wilhelmina|Nils|9090/)).toHaveCount(0);
    // A record without a page says what it is, and offers nothing to press.
    const logged = left.getByRole("listitem").filter({ hasText: "Message log entry" });
    await expect(logged).toContainText("Can’t be opened");
    await expect(logged.getByRole("link")).toHaveCount(0);
    await fits();
    await page.screenshot({ path: info.outputPath(`5-erased-${width}-${theme}.png`), fullPage: true });
    await left.getByRole("button", { name: "Look again" }).click();
    await expect(left.getByRole("heading", { name: "Erased. You left these: 63 records" })).toBeVisible({ timeout: 60_000 });
    expect(errors).toEqual([]);
  });
}
