import { expect, test } from "./fixtures";


test("@smoke villa detail page renders gallery, 360 entry, and chat trigger", async ({ page }) => {
  await page.goto("/rooms/pool-villa");

  await expect(page.getByRole("heading", { name: "Tideglass Pool Residence" })).toBeVisible();
  await expect(page.getByText("Private paradise with infinity pool")).toBeVisible();
  await expect(page.getByRole("button", { name: /Explore 360|Explore in 360/i }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Explore in 360" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Open concierge chat" })).toBeVisible();
});

test("@smoke home villa 360 opens the tour overlay without leaving home", async ({ page }) => {
  await page.goto("/");

  const poolCard = page
    .getByRole("article")
    .filter({ has: page.getByRole("heading", { name: "Tideglass Pool Residence" }) });
  await poolCard.getByRole("button", { name: "Explore 360" }).click();

  await expect(page).toHaveURL((url) => url.pathname === "/");
  await expect(page.getByTestId("tour-viewer")).toContainText("Tideglass Pool Residence");
  await expect(page.getByRole("button", { name: "Close" })).toBeVisible();

  const viewerBox = await page.getByTestId("tour-viewer").boundingBox();
  const viewport = page.viewportSize();
  expect(viewerBox).toMatchObject({
    x: 0,
    y: 0,
    width: viewport?.width,
    height: viewport?.height,
  });
});

test("a home villa opens its page in the guest's language, and booking from there keeps it", async ({ page }) => {
  await page.goto("/th");
  const card = page.getByRole("article").filter({ has: page.locator('a[href="/th/rooms/pool-villa"]') });
  const villaName = await card.getByRole("heading").innerText();
  await card.locator('a[href="/th/rooms/pool-villa"]').click();
  await expect(page).toHaveURL(/\/th\/rooms\/pool-villa$/);
  await page.locator('aside a[href^="/th/booking?unit=pool-villa"]').click();
  await expect(page).toHaveURL((url) => url.pathname === "/th/booking");
  await expect(page.getByTestId("booking-villa-row")).toContainText(villaName);
});

test("mobile villa chat trigger targets the property chat page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await page.goto("/rooms/pool-villa");

  const chatLink = page.getByRole("link", { name: "Open concierge chat" });
  await expect(chatLink).toBeVisible();
  await expect(chatLink).toHaveAttribute(
    "href",
    "/chat?property=pool-villa&returnTo=%2Frooms%2Fpool-villa",
  );

  await page.goto("/chat?property=pool-villa&returnTo=%2Frooms%2Fpool-villa");
  await expect(page).toHaveURL((url) => {
    expect(url.pathname).toBe("/chat");
    expect(url.searchParams.get("property")).toBe("pool-villa");
    expect(url.searchParams.get("returnTo")).toBe("/rooms/pool-villa");
    return true;
  });
  await expect(page.getByRole("button", { name: /Restart chat - Tideglass Pool Residence concierge/i })).toBeVisible();
});


// The name takes two or three lines on phones, and large text puts the buttons below it.
for (const [width, text] of [[320, 100], [360, 100], [390, 100], [390, 150], [390, 200], [320, 200], [1280, 200]]) {
  test(`the header leaves room above the first line of guest pages at ${width}px with ${text}% text`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["/rooms/pool-villa", "/services", "/experiences", "/booking", "/trip", "/privacy", "/account"]) {
      await page.goto(path);
      await page.addStyleTag({ content: `html { font-size: ${text}% !important }` });
      const room = () => page.evaluate(() => {
        const main = document.querySelector("main")!, words = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
        const tops: number[] = [];
        while (words.nextNode()) {
          const range = document.createRange();
          range.selectNodeContents(words.currentNode);
          const { top, width, height } = range.getBoundingClientRect();
          if (words.currentNode.textContent!.trim() && width > 1 && height > 1) tops.push(top);
        }
        return Math.min(...tops) - document.querySelector("header")!.getBoundingClientRect().bottom;
      });
      await expect.poll(room, { message: path }).toBeGreaterThanOrEqual(4);
      await expect.poll(room, { message: path }).toBeLessThan(400);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${path} scrolls sideways`).toBeLessThanOrEqual(0);
    }
  });
}

test("opening the menu on a phone moves nothing on the page", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/rooms/pool-villa");
  const title = page.getByRole("heading", { level: 1 });
  const before = (await title.boundingBox())!.y;
  await page.getByRole("banner").getByRole("button", { name: "Toggle menu" }).click();
  await expect(page.getByRole("banner").getByRole("link", { name: "Experiences", exact: true })).toBeVisible();
  expect((await title.boundingBox())!.y).toBe(before);
});

for (const width of [390, 1280]) {
  test.describe(`tour controls at ${width}px`, () => {
    test.use({ viewport: { width, height: 844 }, hasTouch: width === 390 });

    test(`room tour keeps one gallery action and restores focus at ${width}px`, async ({ page }) => {
      await page.goto("/rooms/pool-villa");

      const opener = page.getByRole("button", { name: /^Explore (in )?360$/ });
      await expect(opener).toHaveCount(1);
      await opener.evaluate((element) => element.addEventListener("mousedown", (event) => event.preventDefault()));
      await opener.click();

      const dialog = page.getByRole("dialog", { name: "Tideglass Pool Residence 360 tour" });
      await expect(dialog).toBeVisible();
      await expect(dialog).toHaveAttribute("aria-modal", "true");
      await expect(dialog.getByRole("button", { name: "Close tour" })).toBeVisible({ timeout: 20_000 });
      const scenes = dialog.getByRole("combobox", { name: "Scene" });
      const menu = dialog.getByRole("listbox");
      await expect(dialog).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
      const initial = await scenes.innerText();
      if (width === 390) await scenes.tap();
      else await scenes.press("Enter");
      await expect(menu).toBeVisible();
      const other = menu.getByRole("option").filter({ hasNot: page.getByText(initial, { exact: true }) }).first();
      const chosen = await other.innerText();
      if (width === 390) await other.tap();
      else await other.click();
      await expect(scenes).toHaveText(chosen);
      await expect(dialog).toHaveAttribute("aria-busy", "false", { timeout: 20_000 });
      await scenes.press("Enter");
      await expect(menu).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      await expect(scenes).toBeFocused();
      await expect(dialog.getByRole("button", { name: "Book", exact: true })).toBeVisible();
      for (const key of ["Tab", "Shift+Tab"]) {
        await page.keyboard.press(key);
        await expect(dialog.locator(":focus")).toHaveCount(1);
      }
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(opener).toBeFocused();
    });
  });
}

test("a direct tour keeps Escape available without an opener", async ({ page }) => {
  await page.goto("/rooms/pool-villa?tour=1");
  const dialog = page.getByRole("dialog", { name: "Tideglass Pool Residence 360 tour" });
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/rooms\/pool-villa$/);
});


test("an unavailable tour keeps keyboard focus inside its recovery dialog", async ({ page }) => {
  // Neither viewer arrives: the lighter one and the older one it falls back to.
  await page.route(/\/assets\/(?:Pannellum)?TourViewer-[^/]+\.js$/, (route) => route.abort());
  await page.goto("/rooms/pool-villa?tour=1");

  const dialog = page.getByRole("dialog", { name: "Tideglass Pool Residence 360 tour" });
  const retry = dialog.getByRole("button", { name: "Try again" });
  const close = dialog.getByRole("button", { name: "Close" });
  await expect(dialog.getByRole("alert")).toHaveText("This room could not be loaded.");
  await expect(retry).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(retry).toBeFocused();

  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/rooms\/pool-villa$/);
});
