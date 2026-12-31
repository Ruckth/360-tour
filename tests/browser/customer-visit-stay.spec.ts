import { expect, test, type Page } from "@playwright/test";
import { goToStep, step } from "./customer-visit/steps";

/* A guest arrives, on the visit page: the airport car on the stay, the villa's register, the balance, the key. */
const URL = "/tests/browser/customer-visit.html?switches=on&as=owner&path=/admin/customers/james";

for (const width of [390, 1280]) {
  test.describe(`the arrival of a stay at ${width} px`, () => {
    test.use({ hasTouch: true, viewport: { width, height: 900 } });

    test("car, registration, balance and key", async ({ page }, info) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      const noSideScroll = async () => expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      let taps = 0;
      const tap = async (target: ReturnType<Page["getByRole"]>) => { taps++; await target.tap(); };

      await page.goto(URL);
      await expect(page.getByRole("heading", { name: "James Porter", level: 1 })).toBeVisible({ timeout: 30_000 });
      // The ride is James's first visit of the day; the stay is one tap away.
      await page.getByRole("link", { name: "Stay today" }).tap();
      const stay = page.getByRole("region", { name: "Stay details" });
      await expect(stay).toContainText("Airport car");
      await expect(stay).toContainText("12:45");
      await expect(stay.getByRole("link", { name: "Change villa or dates" })).toBeVisible();
      await noSideScroll();
      await page.screenshot({ path: info.outputPath(`stay-${width}.png`), fullPage: true });
      // The ride opens, and the stay is where Back leads.
      await stay.getByRole("link", { name: /Open the ride/ }).tap();
      await expect(stay).toBeHidden();
      await page.goBack();
      await expect(stay).toBeVisible();

      // The register: two guests, typed by hand in the app's own form.
      taps = 0;
      await goToStep(page, /Registration/);
      const panel = page.locator("section[aria-label='Registration']");
      await expect(panel).toContainText("0 of 2 registered");
      for (const [index, name] of ["James Porter", "Rose Porter"].entries()) {
        const before = taps;
        await tap(panel.getByRole("button", { name: `Register Guest ${index + 1}` }));
        const dialog = page.getByRole("dialog", { name: "Guest registration" });
        const legal = dialog.getByLabel(/Legal name/);
        await tap(legal);
        await legal.fill(name);
        await tap(dialog.getByRole("combobox", { name: /Document type/ }));
        await tap(page.getByRole("option", { name: "Passport" }));
        const number = dialog.getByLabel(/Document number/);
        await tap(number);
        await number.fill(`X000000${index + 4}`);
        if (index === 0) {
          // Leaving with typed details asks first, and nothing is lost.
          await page.evaluate(() => { void (window as unknown as { fixtureRouter: { push: (href: string) => unknown } }).fixtureRouter.push("/admin/today"); });
          const leave = page.getByRole("alertdialog");
          await expect(leave).toBeVisible();
          await leave.getByRole("button", { name: /Keep editing/i }).tap();
          await expect(number).toHaveValue("X0000004");
        }
        if (index === 0) await page.screenshot({ path: info.outputPath(`register-${width}.png`) });
        await tap(dialog.getByRole("button", { name: "Confirm registration" }));
        await expect(dialog).toBeHidden();
        expect(taps - before).toBe(6);
      }
      await expect(step(page, /Registration/)).toContainText("Done");
      // The form is gone; the keyboard is on the step that is open now.
      await expect(page.getByRole("heading", { level: 2 }).and(page.locator(":focus"))).toBeVisible();
      await expect(page.getByRole("heading", { name: "James Porter", level: 1 })).toBeVisible();
      await noSideScroll();

      // The balance: the booking page's figure, through Checkout and back.
      const balance = page.getByRole("region", { name: "Balance" });
      await expect(balance).toContainText("฿29,400");
      await balance.scrollIntoViewIfNeeded();
      await page.screenshot({ path: info.outputPath(`balance-${width}.png`) });
      taps = 0;
      // Reachable above the bottom bar by scrolling.
      await balance.getByRole("button", { name: "Collect ฿29,400" }).tap({ trial: true });
      await tap(balance.getByRole("button", { name: "Collect ฿29,400" }));
      await tap(page.getByRole("button", { name: /^Cash/ }).first());
      await tap(page.getByRole("button", { name: /cash received/i }));
      // Plus the tap that opened the visit, as in the recording of today.
      expect(taps + 1).toBe(4);
      await expect(page.getByRole("button", { name: /New sale/ })).toBeVisible({ timeout: 20_000 });
      // The one way back from Checkout, as from the Money tab.
      await expect(page.getByRole("link", { name: /^Back to / })).toBeVisible();
      await page.goBack();
      await expect(page.getByRole("heading", { name: "James Porter", level: 1 })).toBeVisible();
      await expect(balance).toContainText("Paid in full");
      await expect(step(page, /Balance/)).toContainText("Done");

      // The key.
      await goToStep(page, /Key/);
      const handOver = page.locator("section[aria-label='Key']").getByRole("button", { name: "Hand over key" });
      // To the middle, as a hand scrolls: at the top edge the page's slim header slides in over it.
      await handOver.evaluate((button) => button.scrollIntoView({ block: "center", behavior: "instant" }));
      await handOver.tap();
      await expect(step(page, /Key/)).toContainText("Done");
      await expect(page.getByRole("heading", { level: 2 }).and(page.locator(":focus"))).toBeVisible();
      await noSideScroll();
      await page.screenshot({ path: info.outputPath(`done-${width}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  });
}
