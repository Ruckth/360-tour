import { expect, test, type Page } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };

// "Get updates on LINE" on the booking success page and My trip: a phone opens LINE, a computer shows a
// QR code, and a booking that offers nothing keeps the page as it was.
const t = en.Stay.line;
const pages = ["success", "trip"] as const;
/** Screenshots for the handoff, when asked for. */
const shots = process.env.LINE_SHOTS;

async function open(page: Page, query: string) {
  await page.goto(`/tests/browser/line-updates.html?${query}`);
  await expect(page.getByTestId(query.includes("page=trip") ? "trip-stay" : "booking-success")).toBeVisible();
}
const card = (page: Page) => page.getByTestId("line-updates");
const overflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

for (const size of [{ width: 390, height: 844, phone: true }, { width: 768, height: 1024, phone: true }, { width: 1280, height: 900, phone: false }]) {
  test.describe(`LINE updates at ${size.width}px`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, hasTouch: size.phone, isMobile: size.phone });

    for (const name of pages) {
      test(`${name}: the button, then ${size.phone ? "the link" : "the QR code"}, then linked`, async ({ page }) => {
        await open(page, `page=${name}`);
        const button = card(page).getByRole("button", { name: t.button });
        await expect(button).toBeVisible();
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
        if (shots) await card(page).screenshot({ path: `${shots}/${name}-button-${size.width}.png` });
        // By keyboard: what replaces the button takes the focus, and says what it is.
        await button.focus();
        await page.keyboard.press("Enter");
        const code = card(page).getByText("LINK-SAMPLE2345", { exact: true });
        await expect(code).toBeVisible();
        await expect(card(page).getByRole("group", { name: t.title })).toBeFocused();
        // On one line, also on a phone.
        expect(await code.evaluate((node) => node.getClientRects().length)).toBe(1);
        const link = card(page).getByRole("link", { name: t.open });
        const qr = card(page).getByRole("img", { name: t.qrLabel });
        if (size.phone) {
          await expect(link).toHaveAttribute("href", /^https:\/\/line\.me\/R\/oaMessage\//);
          expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
          await expect(qr).toBeHidden();
        } else {
          await expect(qr).toBeVisible();
          await expect(link).toBeHidden();
        }
        expect(await overflow(page)).toBeLessThanOrEqual(0);
        if (shots) {
          await card(page).screenshot({ path: `${shots}/${name}-panel-${size.width}.png` });
          // The window only: a full-page capture drops the touch emulation and shows the computer's panel.
          await card(page).scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${shots}/${name}-page-${size.width}.png` });
        }
        await page.evaluate(() => window.dispatchEvent(new Event("fixture-linked")));
        await expect(card(page)).toHaveAttribute("data-linked", "true");
        await expect(card(page).getByText(t.linked)).toBeVisible();
        await expect(code).toBeHidden();
        await expect(card(page).getByRole("button", { name: t.another })).toBeVisible();
      });
    }

    test("loading, then an error that can be tried again", async ({ page }) => {
      await open(page, "page=trip&slow&fail");
      const button = card(page).getByRole("button", { name: t.button });
      await button.focus();
      await page.keyboard.press("Enter");
      await expect(button).toHaveAttribute("aria-disabled", "true");
      await expect(button).toBeFocused();
      await page.evaluate(() => window.dispatchEvent(new Event("fixture-release")));
      await expect(card(page).getByRole("alert")).toHaveText(t.failed);
      await expect(button).not.toHaveAttribute("aria-disabled");
    });

    test("no more codes today: says when to try again", async ({ page }) => {
      await open(page, "page=trip&limit");
      await card(page).getByRole("button", { name: t.button }).click();
      await expect(card(page).getByRole("alert")).toHaveText(t.limit);
    });

    test("another LINE: the code goes once it has arrived, and the page says so", async ({ page }) => {
      await open(page, "page=trip&linked");
      await card(page).getByRole("button", { name: t.another }).click();
      const code = card(page).getByText("LINK-SAMPLE2345", { exact: true });
      await expect(code).toBeVisible();
      await page.evaluate(() => window.dispatchEvent(new Event("fixture-linked")));
      await expect(card(page).getByRole("status")).toHaveText(t.switched);
      await expect(code).toBeHidden();
    });

    for (const offer of ["none", "broken"]) {
      test(`offer ${offer}: the page is as it was`, async ({ page }) => {
        for (const name of pages) {
          await open(page, `page=${name}&offer=${offer}`);
          await expect(card(page)).toHaveCount(0);
          await expect(page.getByRole("alert")).toHaveCount(0);
        }
      });
    }
  });
}
