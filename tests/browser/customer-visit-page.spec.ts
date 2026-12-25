import { expect, test } from "@playwright/test";
import { goToStep, step } from "./customer-visit/steps";

/* The visit page in the fixture (customer-visit.html), with the app's real functions and invented people. */
const open = (query: string) => `/tests/browser/customer-visit.html?switches=on&${query}`;

// All in the real admin shell: the therapist, nurse and doctor are Visit team (no till), the front desk has a till.
const PEOPLE = [
  { as: "therapist", query: "path=/admin/customers/nicha", name: "Nicha Sutham", step: "Body map" },
  { as: "nurse", query: "path=/admin/customers/somchai", name: "Somchai Wattana", step: "Questions" },
  { as: "doctor", query: "path=/admin/customers/somchai", name: "Somchai Wattana", step: "Questions" },
  { as: "frontdesk", query: "path=/admin/customers/nicha", name: "Nicha Sutham", step: "Body map" },
];

for (const width of [390, 1280]) {
  for (const person of PEOPLE) {
    test(`the visit page opens for the ${person.as} at ${width} px`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.setViewportSize({ width, height: 900 });
      await page.goto(open(`as=${person.as}&${person.query}`));
      // The first load compiles the page.
      await expect(page.getByRole("heading", { name: person.name, level: 1 })).toBeVisible({ timeout: 20_000 });
      await expect(step(page, new RegExp(person.step))).toBeVisible();
      await expect(page.getByRole("region", { name: /./ }).first()).toBeVisible();
      await expect(page.getByText(/Couldn.t (show|open)/)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }
}

/* The page with the other parts' pieces in it: the Files card, the health cards, and a consent form step. */
for (const width of [390, 1280]) {
  test.describe(`with a finger at ${width} px`, () => {
    test.use({ hasTouch: true, viewport: { width, height: 900 } });

    test("the nurse keeps a photo, sees the health cards and signs the blood test consent in the page", async ({ page }, info) => {
      test.setTimeout(120_000);
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
      await page.goto("/tests/browser/customer-visit.html?switches=health&as=nurse&path=/admin/customers/somchai");
      await expect(page.getByRole("heading", { name: "Somchai Wattana", level: 1 })).toBeVisible({ timeout: 20_000 });
      // Gone if the page ever loads again.
      await page.evaluate(() => Object.assign(window, { __samePage: true }));
      // Without the agreement there is one notice and no empty health card.
      const notice = page.getByRole("region", { name: "Health records agreement" });
      await expect(notice).toBeVisible();
      await expect(page.getByRole("region", { name: "Numbers over time", exact: true })).toHaveCount(0);
      await notice.getByRole("button", { name: "Ask the customer" }).tap();
      const ask = page.getByRole("dialog", { name: "Agreement to keep health records" });
      await ask.getByRole("button", { name: "English" }).tap();
      await ask.getByRole("button", { name: "Customer agreed in person" }).tap();
      await expect(ask).toBeHidden();
      for (const name of ["Numbers over time", "Doctor’s plan", "Blood test", "Photos and files"]) {
        await expect(page.getByRole("region", { name, exact: true }).last()).toBeVisible();
      }
      // Nothing in it and nothing to add there: gone as soon as that is known.
      await expect(page.getByRole("region", { name: "Muscle by body part", exact: true })).toHaveCount(0);

      const files = page.getByRole("region", { name: "Photos and files", exact: true });
      await files.getByRole("button", { name: "Take photos" }).tap();
      const camera = page.getByRole("dialog", { name: "Take photos" });
      const data = await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 480; canvas.height = 640;
        const context = canvas.getContext("2d")!;
        context.fillStyle = "#9bc"; context.fillRect(0, 0, 480, 640);
        context.fillStyle = "#356"; context.beginPath(); context.arc(240, 320, 140, 0, 7); context.fill();
        return canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
      });
      await camera.locator("input[type=file]").setInputFiles({ name: "one.jpg", mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") });
      await camera.getByRole("button", { name: "Save photo" }).tap();
      await expect(camera).toBeHidden();
      await expect(files.locator("img")).toHaveCount(1);

      const blood = step(page, /Blood test/);
      await expect(blood).not.toContainText("Done");
      await goToStep(page, /Blood test/);
      const panel = page.locator("section[aria-label='Blood test']").filter({ has: page.locator("canvas") });
      const pad = panel.locator("canvas");
      await pad.scrollIntoViewIfNeeded();
      const box = (await pad.boundingBox())!;
      await page.mouse.move(box.x + 30, box.y + 50);
      await page.mouse.down();
      await page.mouse.move(box.x + 180, box.y + 90, { steps: 8 });
      await page.mouse.up();
      await page.locator("[data-step-foot]:visible, [data-visit-dock]").getByRole("button", { name: "Save", exact: true }).tap();
      await expect(blood).toContainText("Done");
      // The signature is in the Files card too, and nothing was loaded again.
      await expect(files.getByRole("button", { name: /Signature/ })).toBeVisible();
      await files.scrollIntoViewIfNeeded();
      await expect(files.locator("img")).toHaveCount(2);
      expect(await page.evaluate(() => (window as unknown as { __samePage?: boolean }).__samePage)).toBe(true);
      await expect(page.getByText(/Couldn.t (show|open|load)/)).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
      await page.screenshot({ path: info.outputPath(`visit-${width}.png`), fullPage: true });
      expect(errors).toEqual([]);
    });
  });
}
