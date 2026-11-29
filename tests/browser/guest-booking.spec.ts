import { expect, test, type Page } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };

// The guest funnel is two steps: the stay (villa, dates, party), then contact details with the
// price and Continue to Pay. Its one primary action sits in a sticky bar at every size.
const viewports = [{ width: 390, height: 844 }, { width: 1280, height: 800 }];
const total = "฿14,450"; // Tideglass 2 × ฿8,500 less the 15% direct discount.

async function open(page: Page, query = "") {
  await page.goto(`/tests/browser/guest-booking.html${query}`);
  await expect(page.getByRole("heading", { name: en.Booking.reserveTitle })).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).not.toHaveAttribute("data-selected-date", "");
}

const actions = (page: Page) => page.getByTestId("booking-actions");

async function toDetails(page: Page) {
  await page.getByRole("button", { name: en.Booking.addAdult, exact: true }).click();
  await actions(page).getByRole("button", { name: en.Booking.continue, exact: true }).click();
}

async function fillContact(page: Page) {
  await page.getByLabel(en.Booking.fullName).fill("Mali Somchai");
  await page.getByLabel(en.Booking.email).fill("mali@example.com");
  await page.getByLabel(en.Booking.phone).fill("081 234 5678");
}

for (const viewport of viewports) {
  test.describe(`guest booking at ${viewport.width}px`, () => {
    test.use({ viewport });

    test("the first step holds villa, dates and party, with Continue in reach and no Back", async ({ page }) => {
      await open(page);
      const next = actions(page).getByRole("button", { name: en.Booking.continue, exact: true });
      await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
      await expect(page.getByRole("heading", { name: en.Booking.guests, exact: true })).toBeVisible();
      await expect(actions(page)).toHaveCSS("position", "sticky");
      await expect(next).toBeEnabled();
      // Reachable without scrolling, and the only action: there is nothing to go back to.
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await expect(next).toBeInViewport({ ratio: 1 });
      await expect(actions(page).getByRole("button")).toHaveCount(1);
      // Phones and tablets see the total beside the action; desktop has the summary card.
      const barTotal = page.getByTestId("booking-actions-total");
      if (viewport.width < 1024) {
        await expect(barTotal).toContainText(en.Booking.nightsSelected.replace("{count}", "2"));
        await expect(barTotal).toContainText(`${en.Booking.total} ${total}`);
        await expect(barTotal).not.toContainText(en.Villa.perNight);
      } else {
        await expect(barTotal).toBeHidden();
      }
      await page.getByRole("button", { name: en.Booking.addAdult, exact: true }).click();
      await expect(page.getByRole("status").filter({ hasText: "Total guests" })).toHaveText("Total guests: 2.");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    });

    test("one details step takes contact, shows the stay and price, and pays from the sticky bar", async ({ page }) => {
      await open(page);
      await toDetails(page);
      const current = page.getByRole("button", { name: en.Booking.detailsPay, exact: true });
      await expect(current).toHaveAttribute("aria-current", "step");
      await expect(current).toBeFocused();
      const pay = actions(page).getByRole("button", { name: en.Booking.continueToPay });
      const back = actions(page).getByRole("button", { name: en.Booking.back });
      await expect(pay).toBeDisabled();
      await expect(page.getByTestId("booking-review-property")).toHaveText("Tideglass Pool Residence");
      await expect(page.getByTestId("booking-review-guests")).toHaveText("2 guests");
      await expect(page.getByText(en.Booking.livePaymentNote)).toBeAttached();

      await fillContact(page);
      await expect(page.getByTestId("booking-phone-hint")).toHaveText(en.Booking.phoneConfirm.replace("{phone}", "+66 81 234 5678"));
      await expect(pay).toBeEnabled();
      // All three fields fit above the sticky bar once the step opens, and Pay never needs a scroll.
      await page.getByLabel(en.Booking.phone).blur();
      await page.evaluate(() => window.scrollTo(0, 0));
      await current.scrollIntoViewIfNeeded();
      await expect(pay).toBeInViewport({ ratio: 1 });
      const [phoneBox, barBox] = await Promise.all([page.getByLabel(en.Booking.phone).boundingBox(), actions(page).boundingBox()]);
      expect(phoneBox!.y + phoneBox!.height).toBeLessThanOrEqual(barBox!.y);
      // Back is visibly quieter than the primary action.
      const fill = (button: typeof pay) => button.evaluate((node) => getComputedStyle(node).backgroundColor);
      expect(await fill(back)).not.toBe(await fill(pay));

      await pay.click();
      await expect(page.locator("body")).toHaveAttribute("data-navigation", `/booking/pay?bookingId=fixture-booking&token=fixture-token&quoted=1445000`);
      const submission = JSON.parse((await page.locator("body").getAttribute("data-submission"))!);
      expect(submission).toMatchObject({ propertySlug: "pool-villa", guests: 2, guestName: "Mali Somchai", guestPhone: "+66812345678" });
    });

    test("Change stay returns to the first step and keeps the typed details", async ({ page }) => {
      await open(page);
      await toDetails(page);
      await fillContact(page);
      await page.getByRole("button", { name: en.Booking.editStay }).click();
      await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
      await expect(page.getByRole("status").filter({ hasText: "Total guests" })).toHaveText("Total guests: 2.");
      await actions(page).getByRole("button", { name: en.Booking.continue, exact: true }).click();
      await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Mali Somchai");
      await expect(actions(page).getByRole("button", { name: en.Booking.continueToPay })).toBeEnabled();
    });
  });
}

test("Book in the header keeps the villa of a villa page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/browser/guest-booking.html?header=1&path=/rooms/pool-villa");
  const book = page.getByRole("banner").getByRole("link", { name: "Book", exact: true }).first();
  await expect(book).toHaveAttribute("href", "/booking?unit=pool-villa");
  await page.goto("/tests/browser/guest-booking.html?header=1&path=/services");
  await expect(page.getByRole("banner").getByRole("link", { name: "Book", exact: true }).first()).toHaveAttribute("href", "/booking");
});
