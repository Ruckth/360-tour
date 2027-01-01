import { expect, test, type Page } from "@playwright/test";
import de from "../../messages/de.json" with { type: "json" };
import en from "../../messages/en.json" with { type: "json" };
import th from "../../messages/th.json" with { type: "json" };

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

// The stay starts for two adults (fewer when the villa sleeps fewer), so Continue goes straight on.
async function toDetails(page: Page) {
  await actions(page).getByRole("button", { name: en.Booking.continue, exact: true }).click();
}

async function fillContact(page: Page) {
  await page.getByLabel(en.Booking.fullName).fill("Mali Somchai");
  await page.getByLabel(en.Booking.email).fill("mali@example.com");
  await page.getByLabel(en.Booking.phone).fill("081 234 5678");
  await page.locator("#booking-terms-agree").check();
}

test("one visible price breakdown follows the review across phone, tablet and desktop", async ({ page }) => {
  await open(page);
  await toDetails(page);
  for (const width of [390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(page.locator('[aria-live="polite"] [data-testid="price-direct-line"]:visible')).toHaveCount(1);
    await expect(page.locator('[data-testid="price-total"]:visible')).toHaveText(total);
    await expect(page.getByTestId("booking-actions-total")).toContainText(total);
  }
});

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
      // The total sits beside the action at every size.
      const barTotal = page.getByTestId("booking-actions-total");
      await expect(barTotal).toContainText(en.Booking.nightsSelected.replace("{count}", "2"));
      await expect(barTotal).toContainText(`${en.Booking.total} ${total}`);
      await expect(barTotal).not.toContainText(en.Villa.perNight);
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
      await expect(pay).toBeEnabled();
      await expect(page.getByTestId("booking-review-property")).toHaveText("Tideglass Pool Residence");
      await expect(page.getByTestId("booking-review-guests")).toHaveText("2 guests");
      // What follows Pay, in order, with the resort's own hold length and the amount due.
      await expect(page.getByTestId("booking-pay-steps").getByRole("listitem")).toHaveText([/Dates held for \d+ (minutes|hours)$/, /Pay ฿14,450$/, new RegExp(`${en.Booking.stepConfirmed}$`)]);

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
      await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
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

    test("Pay with something missing goes to it and says what to do", async ({ page }) => {
      await open(page);
      await toDetails(page);
      const pay = actions(page).getByRole("button", { name: en.Booking.continueToPay });
      await pay.click();
      const name = page.getByLabel(en.Booking.fullName);
      await expect(name).toBeFocused();
      await expect(name).toHaveAttribute("aria-invalid", "true");
      await expect(name).toBeInViewport({ ratio: 1 });
      await name.fill("Mali Somchai");
      await page.getByLabel(en.Booking.email).fill("mali@example.com");
      await page.getByLabel(en.Booking.phone).fill("081 234 5678");
      await pay.click();
      const box = page.locator("#booking-terms-agree");
      await expect(box).toBeFocused();
      const [said, bar] = await Promise.all([page.getByText(en.Booking.agreeFirst).boundingBox(), actions(page).boundingBox()]);
      expect(said!.y + said!.height).toBeLessThanOrEqual(bar!.y);
      await expect(page.locator("body")).not.toHaveAttribute("data-writes");
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await box.check();
      await expect(page.getByText(en.Booking.agreeFirst)).toHaveCount(0);
    });

    test("a refresh keeps the step, the stay and the contact, and Back goes to the stay", async ({ page }) => {
      await open(page);
      await page.getByRole("button", { name: en.Booking.addChild }).click();
      await toDetails(page);
      await fillContact(page);
      await page.reload();
      await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Mali Somchai");
      await expect(page.getByLabel(en.Booking.email)).toHaveValue("mali@example.com");
      await expect(page.getByLabel(en.Booking.phone)).toHaveValue("081 234 5678");
      await expect(page.getByTestId("booking-review-guests")).toHaveText("3 guests");
      // Agreeing is never remembered.
      await expect(page.locator("#booking-terms-agree")).not.toBeChecked();
      await page.goBack();
      await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
      await page.goForward();
      await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Mali Somchai");
      // The page's own Back is the same step: nothing piles up in history.
      const entries = await page.evaluate(() => history.length);
      await actions(page).getByRole("button", { name: en.Booking.back }).click();
      await expect(page.getByRole("button", { name: en.Booking.villaDates, exact: true })).toHaveAttribute("aria-current", "step");
      await toDetails(page);
      await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Mali Somchai");
      expect(await page.evaluate(() => history.length)).toBe(entries);
    });

    test("a mistyped mail domain is one tap to put right", async ({ page }) => {
      await open(page);
      await toDetails(page);
      await page.getByLabel(en.Booking.email).fill("mali@gmail.con");
      const offer = page.getByRole("button", { name: en.Booking.emailSlip.replace("{domain}", "gmail.com") });
      expect((await offer.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await offer.click();
      await expect(page.getByLabel(en.Booking.email)).toHaveValue("mali@gmail.com");
      await expect(offer).toHaveCount(0);
    });

    test("a signed-in guest finds their own details filled in", async ({ page }) => {
      await open(page, "?signedIn");
      await toDetails(page);
      await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Nok Dee");
      await expect(page.getByLabel(en.Booking.email)).toHaveValue("nok@example.com");
      await expect(page.getByLabel(en.Booking.phone)).toHaveValue("+66 81 234 5678");
    });

    test("on a shared browser the next guest starts empty", async ({ page }) => {
      const kept = () => page.evaluate(() => sessionStorage.getItem("booking-draft:v1") ?? "");
      const contact = async (name: string, email: string, phone: string) => {
        await expect(page.getByLabel(en.Booking.fullName)).toHaveValue(name);
        await expect(page.getByLabel(en.Booking.email)).toHaveValue(email);
        await expect(page.getByLabel(en.Booking.phone)).toHaveValue(phone);
      };
      const signIn = (who: string) => page.evaluate(detail => window.dispatchEvent(new CustomEvent("fixture-sign-in", { detail })), who);
      await open(page, "?signedIn");
      await toDetails(page);
      await contact("Nok Dee", "nok@example.com", "+66 81 234 5678");
      // Their own refresh keeps what they changed next to their account's details, which are never stored.
      await page.getByLabel(en.Booking.fullName).fill("Nok D. Dee");
      await expect.poll(kept).toContain("Nok D. Dee");
      expect(await kept()).not.toMatch(/nok@|234/i);
      await page.reload();
      await contact("Nok D. Dee", "nok@example.com", "+66 81 234 5678");
      // Another account on the same page, before and after a refresh; then nobody.
      await signIn("ada");
      await contact("Ada Lind", "ada@example.com", "+66 89 999 9999");
      await page.getByLabel(en.Booking.fullName).fill("Ada L.");
      await expect.poll(kept).toContain("Ada L.");
      await page.evaluate(() => sessionStorage.setItem("fixture-account", "nok"));
      await page.reload();
      await contact("Nok Dee", "nok@example.com", "+66 81 234 5678");
      expect(await kept()).not.toContain("Ada");
      await signIn("none");
      await contact("", "", "");
      // What a guest typed signed out belongs to that visit of the form, not to the tab.
      await fillContact(page);
      await expect.poll(kept).toContain("Mali Somchai");
      await open(page);
      await toDetails(page);
      await contact("", "", "");
    });
  });
}

test.describe("short desktop window (1280×600)", () => {
  test.use({ viewport: { width: 1280, height: 600 } });

  test("keyboard focus never lands behind the sticky action bar", async ({ page }) => {
    await open(page);
    await toDetails(page);
    await page.getByLabel(en.Booking.fullName).focus();
    for (let step = 0; step < 8; step++) {
      await page.keyboard.press("Tab");
      // How far the focused control reaches under the bar (0 when clear, or when it is in the bar).
      const overlap = () => page.evaluate(() => {
        const focused = document.activeElement as HTMLElement;
        const bar = document.querySelector('[data-testid="booking-actions"]')!;
        if (bar.contains(focused)) return 0;
        return Math.max(0, focused.getBoundingClientRect().bottom - bar.getBoundingClientRect().top);
      });
      const name = await page.evaluate(() => document.activeElement?.getAttribute("aria-label") || document.activeElement?.textContent?.trim() || document.activeElement?.id);
      await expect.poll(overlap, { message: `${name} is covered by the action bar`, timeout: 1000 }).toBe(0);
    }
  });

  test("the total stays beside Pay while the coupon form scrolls", async ({ page }) => {
    await open(page);
    await toDetails(page);
    await page.getByRole("button", { name: en.Coupon.haveCode }).click();
    await page.mouse.wheel(0, 2000);
    const barTotal = page.getByTestId("booking-actions-total");
    await expect(barTotal).toBeInViewport({ ratio: 1 });
    await expect(barTotal).toContainText(`${en.Booking.total} ${total}`);
    await expect(actions(page).getByRole("button", { name: en.Booking.continueToPay })).toBeInViewport({ ratio: 1 });
  });
});

test.describe("submit", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("a stay refused at the final check explains itself beside Pay and writes nothing", async ({ page }) => {
    await open(page, "?unavailable=1");
    await toDetails(page);
    await fillContact(page);
    const pay = actions(page).getByRole("button", { name: en.Booking.continueToPay });
    await pay.click();
    const alert = actions(page).getByRole("alert");
    await expect(alert).toHaveText(en.Booking.datesNoLongerAvailable);
    await expect(alert).toBeInViewport({ ratio: 1 });
    await expect(pay).toBeInViewport({ ratio: 1 });
    await expect(page.locator("body")).not.toHaveAttribute("data-writes");
    await expect(page.locator("body")).not.toHaveAttribute("data-navigation");
  });

  test("details and stay navigation stay locked while the booking is written", async ({ page }) => {
    await open(page, "?holdAvailability=1");
    await toDetails(page);
    await fillContact(page);
    const pay = actions(page).getByRole("button", { name: en.Booking.continueToPay });
    await pay.click();
    await expect(actions(page).getByRole("button", { name: en.Booking.checking })).toBeDisabled();
    for (const field of [en.Booking.fullName, en.Booking.email, en.Booking.phone]) await expect(page.getByLabel(field)).toBeDisabled();
    await expect(page.getByRole("button", { name: en.Booking.editStay })).toBeDisabled();
    await expect(actions(page).getByRole("button", { name: en.Booking.back })).toBeDisabled();
    await expect(page.getByRole("button", { name: `${en.Booking.stepCompleted} ${en.Booking.villaDates}` })).toBeDisabled();

    await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-availability")));
    await expect(page.locator("body")).toHaveAttribute("data-navigation", /\/booking\/pay\?bookingId=fixture-booking/);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
    expect(JSON.parse((await page.locator("body").getAttribute("data-submission"))!)).toMatchObject({ guestEmail: "mali@example.com" });
    // Still locked until the pay page replaces the funnel.
    await expect(actions(page).getByRole("button", { name: en.Booking.checking })).toBeDisabled();
    await expect(page.getByLabel(en.Booking.email)).toBeDisabled();
  });

  test("Back while the booking is written stays on the details, and nothing is written twice", async ({ page }) => {
    await open(page, "?holdAvailability=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    await expect(actions(page).getByRole("button", { name: en.Booking.checking })).toBeDisabled();
    await page.evaluate(() => history.back());
    await expect.poll(() => page.evaluate(() => (history.state as { guestBookingStep?: { step: string } }).guestBookingStep?.step)).toBe("info");
    await expect(page.getByLabel(en.Booking.email)).toBeDisabled();
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-release-availability")));
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
  });
});

test.describe("after submit", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("reloading a written hold recovers its original pay link", async ({ page }) => {
    await open(page);
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    await expect(page.locator("body")).toHaveAttribute("data-navigation", /bookingId=fixture-booking/);
    await page.reload();
    await expect(page.getByTestId("booking-pay-link")).toHaveAttribute("href", "/booking/pay?bookingId=fixture-booking&token=fixture-token&quoted=1445000");
    await expect(page.locator("[data-booking-continue]")).toHaveCount(0);
  });

  test("a written booking whose pay page never arrives offers its pay link, without booking again", async ({ page }) => {
    // The fixture router records navigation but never performs it: the pay page stalls.
    await open(page);
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    const link = page.getByTestId("booking-pay-link");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "/booking/pay?bookingId=fixture-booking&token=fixture-token&quoted=1445000");
    await expect(link).toHaveAccessibleName(en.Booking.continueToPay);
    await expect(page.getByTestId("booking-pay-link-status")).toHaveText(en.Booking.payLinkReady);
    await expect(page.locator("[data-booking-continue]")).toHaveCount(0);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");

    // Clicking it loads the pay page as a real document, not through the router that stalled.
    const request = page.waitForRequest((sent) => sent.isNavigationRequest() && new URL(sent.url()).pathname === "/booking/pay");
    await link.click();
    expect(new URL((await request).url()).searchParams.get("bookingId")).toBe("fixture-booking");
    await expect(page).toHaveURL(/\/booking\/pay\?bookingId=fixture-booking&token=fixture-token&quoted=1445000$/);
  });

  test("an empty catalog after the write keeps the saved booking's pay link", async ({ page }) => {
    // Staff archive every villa right after the write: the catalog guard must not discard the booking.
    await open(page, "?archiveAllAfterWrite=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    const saved = page.getByTestId("booking-saved");
    await expect(saved).toBeVisible();
    await expect(saved.getByTestId("booking-pay-link")).toHaveAttribute("href", "/booking/pay?bookingId=fixture-booking&token=fixture-token&quoted=1445000");
    await expect(page.getByText(en.Booking.liveBookingUnavailable)).toHaveCount(0);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
  });

  test("archiving the chosen villa never books another one in its place", async ({ page }) => {
    await open(page, "?unit=garden-suite");
    await toDetails(page);
    await fillContact(page);
    await expect(actions(page).getByRole("button", { name: en.Booking.continueToPay })).toBeEnabled();

    // Staff archive Mossbell while the guest is on Details & pay.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent("fixture-archive", { detail: "garden-suite" })));
    await expect(actions(page).getByTestId("booking-villa-missing")).toHaveText(en.Booking.villaNoLongerAvailable);
    await expect(actions(page).getByRole("button", { name: en.Booking.continueToPay })).toHaveCount(0);
    await expect(actions(page).getByRole("button", { name: en.Booking.continue, exact: true })).toBeDisabled();
    await expect(page.getByRole("button", { name: /Tideglass Pool Residence/, pressed: true })).toHaveCount(0);
    await expect(page.locator("body")).not.toHaveAttribute("data-writes");

    // Choosing another villa on purpose re-enables the way to Pay, with the details kept.
    await page.getByRole("button", { name: /Tideglass Pool Residence/ }).first().click();
    await expect(actions(page).getByTestId("booking-villa-missing")).toHaveCount(0);
    await actions(page).getByRole("button", { name: en.Booking.continue, exact: true }).click();
    await expect(page.getByLabel(en.Booking.fullName)).toHaveValue("Mali Somchai");
    const pay = actions(page).getByRole("button", { name: en.Booking.continueToPay });
    await expect(pay).toBeEnabled();
    await pay.click();
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
    expect(JSON.parse((await page.locator("body").getAttribute("data-submission"))!)).toMatchObject({ propertySlug: "pool-villa" });
  });

  test("a live catalog update after the write can't hide the saved booking's pay link", async ({ page }) => {
    // Right after the write, Tideglass drops to one guest: the form (two guests) is no longer valid.
    await open(page, "?shrinkAfterWrite=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    const saved = page.getByTestId("booking-saved");
    await expect(saved).toBeVisible();
    await expect(saved.getByTestId("booking-pay-link-status")).toHaveText(en.Booking.payLinkReady);
    await expect(saved.getByTestId("booking-pay-link")).toHaveAttribute("href", "/booking/pay?bookingId=fixture-booking&token=fixture-token&quoted=1445000");
    await expect(page.getByTestId("booking-actions")).toHaveCount(0);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
  });

  test("a coded refusal from the write tells the guest what to change", async ({ page }) => {
    await open(page, "?minNightsRefusal=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    await expect(actions(page).getByRole("alert")).toHaveText(en.Booking.minStayRefused.replace("{count}", "3"));
    await expect(page.locator("body")).not.toHaveAttribute("data-writes");
  });

  test("an unexpected failure shows short localized copy in a readable, unclipped alert", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 320 });
    await open(page, "?createError=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    const alert = actions(page).getByRole("alert");
    await expect(alert).toHaveText(en.Booking.unableToCreate);
    // The whole bar, alert included, fits on screen; the alert box itself is capped.
    const [bar, box] = await Promise.all([actions(page).boundingBox(), alert.boundingBox()]);
    expect(bar!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(320);
    expect(box!.height).toBeLessThanOrEqual(112);
    // WCAG AA: the message text against its tint as drawn over the bar.
    const ratio = await alert.locator("p").evaluate((text) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const context = canvas.getContext("2d", { willReadFrequently: true })!;
      const paint = (...colors: string[]) => {
        context.clearRect(0, 0, 1, 1);
        for (const color of colors) { context.fillStyle = color; context.fillRect(0, 0, 1, 1); }
        return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
      };
      const bar = getComputedStyle(document.querySelector('[data-testid="booking-actions"]')!).backgroundColor;
      const tint = getComputedStyle(text.closest('[role="alert"]')!).backgroundColor;
      const background = paint(bar, tint);
      const foreground = paint(`rgb(${background.join(",")})`, getComputedStyle(text).color);
      const luminance = (rgb: number[]) => {
        const [r, g, b] = rgb.map((v) => { const c = v / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      const [light, dark] = [luminance(background), luminance(foreground)].sort((a, b) => b - a);
      return (light + 0.05) / (dark + 0.05);
    });
    expect(ratio).toBeGreaterThanOrEqual(4.5);
  });

  test("focusing a page control beside the bar does not scroll the page", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 600 });
    await open(page, "?fixedControl=1");
    await toDetails(page);
    await page.evaluate(() => window.scrollTo({ top: 150, behavior: "instant" }));
    await page.waitForTimeout(150);
    const before = await page.evaluate(() => window.scrollY);
    await page.getByRole("button", { name: "Fixed control" }).focus();
    await page.waitForTimeout(150);
    expect(await page.evaluate(() => window.scrollY)).toBe(before);
  });
});

test.describe("coupon refused at submit on a small phone (390×568)", () => {
  test.use({ viewport: { width: 390, height: 568 } });

  test("the new total and the reason appear beside Pay, and Pay names the new total", async ({ page }) => {
    await open(page, "?coupon=SPRING&couponSoldOut=1");
    const barTotal = page.getByTestId("booking-actions-total");
    await expect(barTotal).toContainText(`${en.Booking.total} ฿12,000`);
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay, exact: true }).click();

    const alert = actions(page).getByRole("alert");
    await expect(alert).toContainText(en.Coupon.ranOutTitle.replace("{code}", "SPRING"));
    await expect(alert).toContainText(en.Coupon.totalChanged.replace("{total}", `฿${(14450).toLocaleString("en-US")}`));
    await expect(alert).toBeInViewport();
    await expect(barTotal).toContainText(`${en.Booking.total} ${total}`);
    const pay = actions(page).getByRole("button", { name: `${en.Booking.continueToPay} · ${total}` });
    await expect(pay).toBeEnabled();
    await expect(pay).toBeInViewport({ ratio: 1 });
    await expect(page.locator("body")).not.toHaveAttribute("data-writes");
  });

  test("a failed retry after the price rise keeps the new total explained beside Pay", async ({ page }) => {
    // The first write refuses the code; the retry (no code) then fails unexpectedly.
    await open(page, "?coupon=SPRING&couponSoldOut=1&createError=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay, exact: true }).click();
    const raisedPay = actions(page).getByRole("button", { name: `${en.Booking.continueToPay} · ${total}` });
    await raisedPay.click();

    const alert = actions(page).getByRole("alert");
    await expect(alert).toContainText(en.Booking.unableToCreate);
    await expect(alert.getByTestId("booking-price-notice")).toContainText(en.Coupon.totalChanged.replace("{total}", total));
    await expect(raisedPay).toBeEnabled();
    await expect(page.locator("body")).not.toHaveAttribute("data-writes");
  });

  test("a live rate change keeps the price warning, quoting the current total", async ({ page }) => {
    await open(page, "?coupon=SPRING&couponSoldOut=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay, exact: true }).click();
    await expect(actions(page).getByTestId("booking-price-notice")).toBeVisible();
    // Tideglass goes from ฿8,500 to ฿9,000 a night: two nights less 15% is ฿15,300.
    await page.evaluate(() => window.dispatchEvent(new Event("fixture-reprice")));
    const notice = actions(page).getByTestId("booking-price-notice");
    await expect(notice).toContainText(en.Coupon.totalChanged.replace("{total}", "฿15,300"));
    await expect(page.getByTestId("booking-actions-total")).toContainText(`${en.Booking.total} ฿15,300`);
    await expect(actions(page).getByRole("button", { name: `${en.Booking.continueToPay} · ฿15,300` })).toBeEnabled();
  });

  test("a blank Apply keeps the price warning; a successful retry leaves only the saved booking", async ({ page }) => {
    await open(page, "?coupon=SPRING&couponSoldOut=1");
    await toDetails(page);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay, exact: true }).click();
    const notice = actions(page).getByTestId("booking-price-notice");
    await expect(notice).toBeVisible();

    // Opening "Have a code?" and applying nothing changes no price, so the warning stays.
    await page.getByRole("button", { name: en.Coupon.haveCode }).click();
    await page.getByRole("button", { name: en.Coupon.apply, exact: true }).click();
    await expect(notice).toBeVisible();
    const raisedPay = actions(page).getByRole("button", { name: `${en.Booking.continueToPay} · ${total}` });
    await expect(raisedPay).toBeEnabled();

    // The retry (no code) is written; with navigation stalled, only the saved booking remains.
    await raisedPay.click();
    await expect(page.getByTestId("booking-saved")).toBeVisible();
    await expect(page.getByTestId("booking-price-notice")).toHaveCount(0);
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
  });
});

test("the comparison card says the total beside it, with the coupon and what it includes", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await open(page, "?coupon=SPRING&compare&allIn");
  await toDetails(page);
  const card = page.getByRole("region", { name: en.Pricing.compareTitle });
  await expect(page.getByTestId("price-total").last()).toHaveText("฿12,000");
  await expect(card).toContainText(`${en.Pricing.directLabel}฿12,000`);
  await expect(card).toContainText("฿7,000");
  await expect(page.getByText(en.Booking.includesTax).last()).toBeVisible();
});

test("the villa picker shows the direct price with the full one struck through", async ({ page }) => {
  await open(page, "?unit=");
  const villa = page.getByRole("button", { name: /Tideglass Pool Residence/ });
  await expect(villa.locator("s")).toHaveText("฿8,500");
  await expect(villa).toContainText("฿7,225");
});

for (const [lang, copy] of Object.entries({ th, de })) test(`the prices read right on a phone in ${lang}`, async ({ page }) => {
  await page.setViewportSize(viewports[0]);
  // Germans write ฿8.500.
  const baht = (amount: string) => `฿${lang === "de" ? amount.replace(",", ".") : amount}`;
  const fits = () => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  const next = () => actions(page).getByRole("button", { name: copy.Booking.continue, exact: true }).click();
  const shot = async (name: string) => { if (process.env.SCREENS) await page.screenshot({ path: `${process.env.SCREENS}/${name}-${lang}-390.png`, fullPage: true }); };
  await page.goto(`/tests/browser/guest-booking.html?lang=${lang}&compare&allIn&unit=`);
  const villa = page.getByRole("button", { name: /Tideglass Pool Residence/ });
  await expect(villa.locator("s")).toHaveText(baht("8,500"));
  await expect(villa).toContainText(baht("7,225"));
  await fits();
  await shot("villa-picker");
  await next();
  await expect(page.getByTestId("price-total").last()).toHaveText(baht("14,450"));
  await expect(page.getByText(copy.Booking.includesTax).locator("visible=true").first()).toBeVisible();
  await fits();
  await shot("total-vat");
  await page.goto(`/tests/browser/guest-booking.html?lang=${lang}&ranged&unit=garden-suite&coupon=SPRING`);
  await next();
  await expect(page.getByTestId("coupon-attached")).toContainText(copy.Booking.stayCouponLater.replace("{code}", "SPRING"));
  await fits();
  await shot("range-code");
});

test.describe("a code on a price-range villa", () => {
  test.use({ viewport: viewports[0] });

  test("is accepted with what happens next, and sent", async ({ page }) => {
    await open(page, "?ranged&unit=garden-suite&coupon=SPRING");
    await toDetails(page);
    await expect(page.getByTestId("coupon-attached")).toContainText(en.Booking.stayCouponLater.replace("{code}", "SPRING"));
    await expect(page.getByTestId("coupon-attached")).not.toContainText("฿");
    await expect(page.getByTestId("coupon-attached").getByText(en.Coupon.applied, { exact: true })).toHaveCount(0);
    await fillContact(page);
    await actions(page).getByRole("button", { name: en.Booking.continueToPay }).click();
    await expect(page.locator("body")).toHaveAttribute("data-writes", "1");
    expect(JSON.parse((await page.locator("body").getAttribute("data-submission"))!)).toMatchObject({ propertySlug: "garden-suite", couponCode: "SPRING" });
  });

  test("is refused with the reason when it can't be used", async ({ page }) => {
    await open(page, "?ranged&unit=garden-suite&coupon=SPRING&couponProblem=expired");
    await toDetails(page);
    await expect(page.getByTestId("booking-details")).toContainText("This code ended on");
    await expect(page.getByTestId("coupon-attached")).toHaveCount(0);
  });
});

for (const width of [390, 1280]) test(`a guest who came for a villa sees one row, and Change shows the others at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await open(page, "?unit=garden-suite");
  const row = page.getByTestId("booking-villa-row");
  await expect(row).toContainText("Mossbell Garden Suite");
  await expect(page.locator("button[aria-pressed]")).toHaveCount(0);
  await row.getByRole("button", { name: en.Booking.changeVilla }).click();
  await expect(page.getByRole("button", { name: /Mossbell Garden Suite/ })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: /Tideglass Pool Residence/ }).click();
  await expect(page.getByRole("button", { name: /Tideglass Pool Residence/ })).toHaveAttribute("aria-pressed", "true");
});

test("a villa page's link without dates shows the one row too", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tests/browser/guest-booking.html?unit=garden-suite&noDates");
  await expect(page.getByTestId("booking-check-in")).toBeVisible();
  await expect(page.getByTestId("booking-villa-row")).toContainText("Mossbell Garden Suite");
});

test("Book in the header keeps the villa of a villa page", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/tests/browser/guest-booking.html?header=1&path=/rooms/pool-villa");
  const book = page.getByRole("banner").getByRole("link", { name: "Book", exact: true }).first();
  await expect(book).toHaveAttribute("href", "/booking?unit=pool-villa");
  await page.goto("/tests/browser/guest-booking.html?header=1&path=/services");
  await expect(page.getByRole("banner").getByRole("link", { name: "Book", exact: true }).first()).toHaveAttribute("href", "/booking");
});

for (const width of [390, 1280]) test(`the villas show before the live list answers, and one tapped then stays chosen at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 800 });
  await page.goto("/tests/browser/guest-booking.html?opening&unit=");
  const garden = page.getByRole("button", { name: /Mossbell Garden Suite/ }).filter({ visible: true });
  await expect(page.getByRole("button", { name: /Tideglass Pool Residence/ }).filter({ visible: true })).toBeVisible();
  await expect(page.getByTestId("booking-check-in")).toHaveCount(0);
  await garden.click();
  await expect(garden).toHaveAttribute("aria-pressed", "true");
  const before = await garden.boundingBox();
  await page.evaluate(() => window.dispatchEvent(new Event("fixture-villas-live")));
  // The live page has the date fields; the opening one only their outline.
  await expect(page.getByTestId("booking-check-in")).toBeVisible();
  await expect(garden).toHaveAttribute("aria-pressed", "true");
  await expect(garden).toBeFocused();
  // Nothing under the guest's finger moved.
  const after = await garden.boundingBox();
  expect(Math.abs(after!.x - before!.x)).toBeLessThanOrEqual(2);
  expect(Math.abs(after!.y - before!.y)).toBeLessThanOrEqual(2);
});

test.describe("a villa tapped before the live list", () => {
  const villa = (page: Page, name: string) => page.getByRole("button", { name: new RegExp(name) }).filter({ visible: true });
  const tell = (page: Page, event: string, detail = "") => page.evaluate(([name, value]) => window.dispatchEvent(new CustomEvent(name, { detail: value })), [event, detail]);
  const open = async (page: Page, unit: string) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto(`/tests/browser/guest-booking.html?opening&unit=${unit}`);
  };

  test("that has just been taken off sale is not swapped for another", async ({ page }) => {
    await open(page, "");
    await villa(page, "Mossbell").click();
    await tell(page, "fixture-archive", "garden-suite");
    await tell(page, "fixture-villas-live");
    await expect(page.getByTestId("booking-check-in")).toBeVisible();
    await expect(page.locator("button[aria-pressed=true]")).toHaveCount(0);
    await expect(page.getByTestId("booking-villa-missing")).toHaveText(en.Booking.villaNoLongerAvailable);
    await expect(page.getByTestId("booking-actions").getByRole("button", { name: en.Booking.continue, exact: true })).toBeDisabled();
    await villa(page, "Tideglass").click();
    await expect(villa(page, "Tideglass")).toHaveAttribute("aria-pressed", "true");
  });

  test("counts once: the guest's later choice and a link come before it", async ({ page }) => {
    await open(page, "pool-villa");
    await page.getByRole("button", { name: en.Booking.changeVilla, exact: true }).click();
    await villa(page, "Mossbell").click();
    await tell(page, "fixture-villas-live");
    await expect(page.getByTestId("booking-check-in")).toBeVisible();
    await expect(villa(page, "Mossbell")).toHaveAttribute("aria-pressed", "true");
    await villa(page, "Tideglass").click();
    await tell(page, "fixture-follow");
    await tell(page, "fixture-follow", "pool-villa");
    await expect(page.getByTestId("booking-villa-row")).toContainText("Tideglass");
  });

  test("is still chosen after a refresh", async ({ page }) => {
    await open(page, "pool-villa");
    await page.getByRole("button", { name: en.Booking.changeVilla, exact: true }).click();
    await villa(page, "Mossbell").click();
    await tell(page, "fixture-villas-live");
    await expect(page.getByTestId("booking-check-in")).toBeVisible();
    await page.reload();
    await expect(villa(page, "Mossbell")).toHaveAttribute("aria-pressed", "true");
    await tell(page, "fixture-villas-live");
    await expect(page.getByTestId("booking-check-in")).toBeVisible();
    await expect(villa(page, "Mossbell")).toHaveAttribute("aria-pressed", "true");
  });

  test("is not asked of a guest who refreshes on their details", async ({ page }) => {
    await open(page, "pool-villa");
    await tell(page, "fixture-villas-live");
    await page.locator("button[data-booking-continue]").filter({ visible: true }).first().click();
    await page.locator("[data-testid=booking-details] input").first().fill("Nok Dee");
    await page.reload();
    await expect(page.getByRole("status").filter({ hasText: /./ }).first()).toBeAttached();
    await expect(villa(page, "Mossbell")).toHaveCount(0);
    await tell(page, "fixture-villas-live");
    await expect(page.locator("[data-testid=booking-details] input").first()).toHaveValue("Nok Dee");
  });
});
