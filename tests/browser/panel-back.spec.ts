import { expect, test, type Page } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };

/*
 * Back closes the top panel and nothing else (panel-back-fixture.tsx): the real sheet, dialog, router and browser
 * history. After every case the way out is counted: each Back leads to the page before, none is dead.
 */
const FIXTURE = "/tests/browser/panel-back.html";
type AppWindow = Window & { app: { router: { navigate: (to: { href: string }) => Promise<void>; state: { location: { href: string } } } }; paid: string[] };

test.use({ viewport: { width: 390, height: 844 } });

/** History: Start, Hotel, then `path`. */
async function open(page: Page, path = "/desk") {
  // The app's own addresses serve the fixture, so refresh and opening a link are the browser's own.
  await page.route(/\/(start|hotel|desk|menu|experiences)(\?.*)?$/, async (route) => route.fulfill({ response: await route.fetch({ url: new URL(FIXTURE, route.request().url()).href }) }));
  await page.goto("/start");
  await expect(heading(page)).toHaveText("Start");
  for (const href of ["/hotel", path]) await page.evaluate((to) => (window as unknown as AppWindow).app.router.navigate({ href: to }), href);
  await expect(heading(page)).toHaveText(path === "/menu" ? "Menu" : path === "/experiences" ? en.Experiences.title : "Desk");
}
const heading = (page: Page) => page.locator("main h1");
const panel = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const question = (page: Page, name = "Discard unsaved changes?") => page.getByRole("alertdialog", { name });
const press = (page: Page, name: string) => page.getByRole("button", { name, exact: true }).click();
/** Presses Back (or Forward) `presses` times, faster than anyone can. Closer still, WebKit makes two into one. */
async function back(page: Page, presses = 1, delta = -1) {
  // Past the moment a step is made in after a panel opens or closes, as any real press is.
  await page.waitForTimeout(150);
  await page.evaluate(([times, by]) => { for (let i = 0; i < times; i++) setTimeout(() => History.prototype.go.call(history, by), i * 25); }, [presses, delta]);
}
async function at(page: Page, href: string) {
  const where = () => page.evaluate(() => ({ browser: location.pathname + location.search, router: (window as unknown as AppWindow).app.router.state.location.href }));
  await expect.poll(where).toEqual({ browser: href, router: href });
  // A move still on its way would show.
  await page.waitForTimeout(250);
  expect(await where()).toEqual({ browser: href, router: href });
}
/** One Back leads to Hotel, one more to Start: no dead step is left. */
async function noDeadStep(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await back(page);
  await at(page, "/hotel");
  await expect(heading(page)).toHaveText("Hotel");
  await back(page);
  await at(page, "/start");
}

for (const browserKeys of [true, false]) {
  test.describe(browserKeys ? "history" : "history without the Navigation API", () => {
    test.beforeEach(async ({ page }) => {
      if (!browserKeys) await page.addInitScript(() => Object.defineProperty(window, "navigation", { value: undefined }));
    });

    test("Back closes the sheet and keeps the page, its scroll and its place in history", async ({ page, browserName }) => {
      await open(page);
      await page.getByRole("button", { name: "Open stay below" }).scrollIntoViewIfNeeded();
      const scroll = await page.evaluate(() => scrollY);
      expect(scroll).toBeGreaterThan(200);
      await press(page, "Open stay below");
      await expect(panel(page, "Stay")).toBeVisible();
      await back(page);
      await expect(panel(page, "Stay")).toBeHidden();
      await at(page, "/desk");
      expect(await page.evaluate(() => scrollY)).toBe(scroll);
      // Safari doesn't focus a pressed button, so there it has nothing to give focus back to.
      if (browserName !== "webkit") await expect(page.getByRole("button", { name: "Open stay below" })).toBeFocused();
      await noDeadStep(page);
    });

    test("a dialog inside a sheet: Back closes one at a time, two quick Backs close both", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await press(page, "Take payment");
      await back(page);
      await expect(panel(page, "Payment")).toBeHidden();
      await expect(panel(page, "Stay")).toBeVisible();
      await at(page, "/desk");
      await press(page, "Take payment");
      await expect(panel(page, "Payment")).toBeVisible();
      await back(page, 2);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await at(page, "/desk");
      await noDeadStep(page);
    });

    for (const [how, close] of [
      ["×", (page: Page) => page.getByRole("button", { name: "Close" }).click()],
      ["Escape", (page: Page) => page.keyboard.press("Escape")],
      ["a press outside", (page: Page) => page.mouse.click(5, 300)],
    ] as const) {
      test(`closing with ${how} leaves no dead step, and Forward opens nothing`, async ({ page }) => {
        await open(page);
        for (let i = 0; i < 3; i++) {
          await press(page, "Open stay");
          await expect(panel(page, "Stay")).toBeVisible();
          // A sheet hears a press outside it only from the task after it opened.
          await page.waitForTimeout(50);
          await close(page);
          await expect(panel(page, "Stay")).toBeHidden();
        }
        await at(page, "/desk");
        await back(page, 1, 1);
        await at(page, "/desk");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await noDeadStep(page);
      });
    }

    test("two panels closed by one press", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await press(page, "Take payment");
      await press(page, "Close both");
      await noDeadStep(page);
    });

    for (const later of [false, true]) {
      test(`a panel that opens another as it closes${later ? ", a moment later" : ""}: Back closes the new one`, async ({ page }) => {
        await open(page);
        await press(page, "Open stay");
        await press(page, later ? "Book spa later" : "Book spa");
        await expect(panel(page, "Book spa")).toBeVisible();
        await back(page);
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await at(page, "/desk");
        await noDeadStep(page);
      });
    }

    for (const [from, link] of [["Open stay", "Hotel"], ["Open stay, Take payment", "Hotel from payment"]] as const) {
      test(`a link in a panel (${from}): Back returns to the page, then leaves it`, async ({ page }) => {
        await open(page);
        for (const name of from.split(", ")) await press(page, name);
        await page.waitForTimeout(150);
        await page.getByRole("link", { name: link, exact: true }).click();
        await expect(heading(page)).toHaveText("Hotel");
        await at(page, "/hotel");
        await back(page);
        await at(page, "/desk");
        await expect(heading(page)).toHaveText("Desk");
        await noDeadStep(page);
      });
    }

    test("a save that closes the panel and goes to another page", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await page.waitForTimeout(150);
      await press(page, "Save and go");
      await at(page, "/hotel");
      await back(page);
      await at(page, "/desk");
      await noDeadStep(page);
    });

    test("the page's address changes under an open panel, by replace and by push", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await page.waitForTimeout(150);
      await press(page, "Spa tab");
      await at(page, "/desk?tab=spa");
      await back(page);
      await expect(panel(page, "Stay")).toBeHidden();
      await at(page, "/desk?tab=spa");
      await press(page, "Open stay");
      await page.waitForTimeout(150);
      await press(page, "Money tab");
      await at(page, "/desk?tab=money");
      await expect(panel(page, "Stay")).toBeVisible();
      await back(page);
      await expect(panel(page, "Stay")).toBeHidden();
      await at(page, "/desk?tab=money");
      await back(page);
      await at(page, "/desk?tab=spa");
      await noDeadStep(page);
    });

    for (const how of ["Back", "Escape"]) {
      test(`a panel in the address: ${how} closes it, Forward opens it again`, async ({ page }) => {
        await open(page);
        const close = () => how === "Back" ? back(page) : page.keyboard.press("Escape");
        await press(page, "Compare");
        await expect(panel(page, "Compare")).toBeVisible();
        await at(page, "/desk?compare=1");
        await close();
        await expect(panel(page, "Compare")).toBeHidden();
        await at(page, "/desk");
        await back(page, 1, 1);
        await expect(panel(page, "Compare")).toBeVisible();
        await at(page, "/desk?compare=1");
        await page.waitForTimeout(150);
        await close();
        await expect(panel(page, "Compare")).toBeHidden();
        await at(page, "/desk");
      });
    }

    test("a page opened directly on a panel: Back closes the panel, then leaves", async ({ page }) => {
      await open(page, "/desk?compare=1");
      await expect(panel(page, "Compare")).toBeVisible();
      await back(page);
      await expect(panel(page, "Compare")).toBeHidden();
      await at(page, "/desk");
      await noDeadStep(page);
    });

    test("typed work: Back asks, Keep keeps the panel and the text, Discard closes only the panel", async ({ page }) => {
      await open(page);
      await press(page, "Open form");
      await page.getByRole("textbox", { name: "Note" }).fill("Late arrival");
      await back(page);
      await question(page).getByRole("button", { name: "Keep editing" }).click();
      await expect(question(page)).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Late arrival");
      await at(page, "/desk");
      // Back on the question is No.
      await back(page);
      await expect(question(page)).toBeVisible();
      await back(page);
      await expect(question(page)).toBeHidden();
      await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Late arrival");
      await back(page);
      await question(page).getByRole("button", { name: "Discard" }).click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await at(page, "/desk");
      await noDeadStep(page);
    });

    for (const presses of [2, 3, 4]) {
      test(`typed work survives ${presses} quick Backs`, async ({ page }) => {
        await open(page);
        await press(page, "Open form");
        await page.getByRole("textbox", { name: "Note" }).fill("Late arrival");
        await back(page, presses);
        await page.waitForTimeout(400);
        await at(page, "/desk");
        // Behind the question, or not: the browser may merge quick presses, so either can be on top.
        await expect(page.locator("textarea")).toHaveValue("Late arrival");
        if (await question(page).isVisible()) await question(page).getByRole("button", { name: "Keep editing" }).click();
        await back(page);
        await question(page).getByRole("button", { name: "Discard" }).click();
        await at(page, "/desk");
        await noDeadStep(page);
      });
    }

    for (const answer of ["Keep editing", "Discard"] as const) {
      test(`a link in a panel with typed work: ${answer}`, async ({ page }) => {
        await open(page);
        await press(page, "Open form");
        await page.getByRole("textbox", { name: "Note" }).fill("Late arrival");
        await page.getByRole("link", { name: "Hotel from form" }).click();
        await expect(question(page)).toBeVisible();
        await page.waitForTimeout(150);
        await question(page).getByRole("button", { name: answer }).click();
        if (answer === "Discard") {
          await at(page, "/hotel");
          await back(page);
          await at(page, "/desk");
          return noDeadStep(page);
        }
        await at(page, "/desk");
        await expect(page.getByRole("textbox", { name: "Note" })).toHaveValue("Late arrival");
        await page.getByRole("textbox", { name: "Note" }).fill("");
        await back(page);
        await noDeadStep(page);
      });
    }

    test("Back on a refund question means No", async ({ page }) => {
      await open(page);
      await press(page, "Refund");
      await expect(question(page, "Refund the guest?")).toBeVisible();
      await back(page);
      await expect(question(page, "Refund the guest?")).toBeHidden();
      expect(await page.evaluate(() => (window as unknown as AppWindow).paid)).toEqual(["kept"]);
      await noDeadStep(page);
    });

    test("a panel that won't close yet stays, and so does the page", async ({ page }) => {
      await open(page);
      await press(page, "Open saving");
      await back(page, 3);
      await page.waitForTimeout(400);
      await expect(panel(page, "Saving")).toBeVisible();
      await at(page, "/desk");
      await press(page, "Done");
      await noDeadStep(page);
    });

    test("a clean panel and two quick Backs: the panel closes, then the page", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await back(page, 2);
      await at(page, "/hotel");
      await expect(heading(page)).toHaveText("Hotel");
      await back(page);
      await at(page, "/start");
    });

    test("the phone's Menu: Back closes it, even with a search typed", async ({ page }) => {
      await open(page, "/menu");
      await press(page, "Toggle Sidebar");
      await page.getByRole("textbox", { name: "Search pages" }).fill("stock");
      await back(page);
      await expect(page.getByRole("dialog")).toHaveCount(0);
      await at(page, "/menu");
      await noDeadStep(page);
    });

    test("the guest site's Experiences: Back closes the details popup", async ({ page }) => {
      await open(page, "/experiences");
      const row = page.getByRole("button", { name: en.Experiences.items.wellness.title });
      await row.click();
      await expect(panel(page, en.Experiences.items.wellness.title)).toBeVisible();
      await back(page);
      await expect(row).toBeInViewport();
      await at(page, "/experiences");
      await noDeadStep(page);
    });

    test("a dialog with its own trigger, and one that leaves Back to the page", async ({ page }) => {
      await open(page);
      await press(page, "Details");
      await back(page);
      await expect(panel(page, "Details")).toBeHidden();
      await at(page, "/desk");
      await press(page, "Open own Back");
      await back(page);
      await at(page, "/hotel");
    });

    test("refresh with panels open: they are gone and leave no dead step", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await press(page, "Take payment");
      await page.waitForTimeout(150);
      await page.reload();
      await expect(heading(page)).toHaveText("Desk");
      await at(page, "/desk");
      await noDeadStep(page);
    });

    test("refresh after the address changed under an open panel keeps the new address", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await page.waitForTimeout(150);
      await press(page, "Spa tab");
      await at(page, "/desk?tab=spa");
      await page.reload();
      await expect(heading(page)).toHaveText("Desk");
      await at(page, "/desk?tab=spa");
      await noDeadStep(page);
    });

    test("another site opened from a panel: Back returns to the page, not to a dead step", async ({ page }) => {
      await open(page);
      await press(page, "Open stay");
      await page.waitForTimeout(150);
      await page.goto("/tests/browser/index.html");
      await page.goBack();
      await expect(heading(page)).toHaveText("Desk");
      await page.waitForTimeout(300);
      if (await panel(page, "Stay").isVisible()) await back(page);
      await noDeadStep(page);
    });
  });
}

test("the router never hears a panel open or close: nothing loads again", async ({ page }) => {
  await open(page);
  const loads = await page.evaluateHandle(() => {
    const heard: string[] = [];
    (window as unknown as { app: { router: { subscribe: (event: string, listener: () => void) => void } } }).app.router.subscribe("onBeforeNavigate", () => heard.push("navigate"));
    return heard;
  });
  for (const how of ["Back", "Escape"]) {
    await press(page, "Open stay");
    await expect(panel(page, "Stay")).toBeVisible();
    if (how === "Back") await back(page);
    else await page.keyboard.press("Escape");
    await expect(panel(page, "Stay")).toBeHidden();
  }
  await page.waitForTimeout(300);
  expect(await loads.jsonValue()).toEqual([]);
});
